import { spawn as spawnChild } from "node:child_process"
import { win32 } from "node:path"
import { findOnPath } from "./find-on-path.ts"
import { log as frizzLog } from "./logging.ts"

// ── Keep the machine awake while agents work ───────────────────────────────────────────────────────
// A laptop left alone mid-turn idle-sleeps, and a sleeping machine stops every worker on it: the turn
// stalls where it was, and the human comes back to nothing done. So while ANY thread on this server,
// in any project, has work moving, the server holds the operating system's idle-sleep assertion, and
// lets it go once the last of it ends.
//
// IDLE sleep only. A closed lid on battery, the Sleep menu item and a low battery still sleep the
// machine: those are a person deciding, and a background tool must not overrule them. Each platform's
// mechanism is a CHILD PROCESS holding the assertion for as long as it lives, so releasing it is killing
// that process, and each is told to exit on its own once the server is gone, so a server killed outright
// cannot leave the machine held:
//
//   macOS    `caffeinate -i -w <pid>`: -i is PreventUserIdleSystemSleep (`pmset -g assertions` lists it,
//            owned by caffeinate), -w ends it when the server's pid does.
//   Linux    `systemd-inhibit --what=idle … sh -c 'while kill -0 <pid>; do sleep 30; done'`: the lock is
//            held while systemd-inhibit lives, and the loop ends with the server. On GNOME the loop also
//            runs under `gnome-session-inhibit --inhibit suspend` (linuxHoldScript says why). A machine
//            without systemd-inhibit on PATH gets nothing, said once in the log.
//   Windows  PowerShell calling SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED), which holds
//            for as long as its thread lives, waiting on the server's process handle. Not a poll of the
//            pid as on Linux: Windows hands a freed pid out again within seconds, and a poll that found
//            another process under it would hold the machine until that one ended.
//
// THE SIGNAL is the board's own reading of each thread (board.ts `threadWorking`): a turn running, or a
// rest with work still out, a live sub-agent or a `working` park the board believed. Each project's
// board reports how many of its threads read that way on every build (`BoardManagerDeps.threadsWorking`),
// and this module adds the projects up, so the singleton holds one assertion for the whole machine.
//
// Acquired at once, released after a grace (RELEASE_GRACE_MS), so a turn that ends with another about
// to start (a wake, a follow-up, the next queued steer) does not cost a process per turn.
//
// `FRIZZ_KEEP_AWAKE=0` switches it off. There is deliberately no setting and no control for it.

export const KEEP_AWAKE_ENV = "FRIZZ_KEEP_AWAKE"
export function keepAwakeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[KEEP_AWAKE_ENV] !== "0"
}

/** How long the assertion outlives the last thread with work moving. */
export const RELEASE_GRACE_MS = 60_000

/** ES_CONTINUOUS | ES_SYSTEM_REQUIRED: keep the system out of idle sleep until this thread says otherwise
 *  or ends. Not ES_DISPLAY_REQUIRED: the screen may sleep, only the machine must not. */
export const WINDOWS_EXECUTION_STATE = 0x80000001

/** The command that holds the assertion while it runs, or why this machine has none. */
export type KeepAwakePlan =
  | { command: string; args: string[] }
  | { unavailable: string }

/** The PowerShell that holds the Windows assertion until the server's pid is gone. Sent as
 *  -EncodedCommand rather than -Command: the P/Invoke signature needs double quotes, and a double quote
 *  inside a -Command argument survives Windows' command-line quoting differently across PowerShell 5
 *  and 7. Base64 of UTF-16LE has no quoting at all. */
export function windowsKeepAwakeScript(pid: number): string {
  return [
    `$signature = '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'`,
    `$kernel = Add-Type -MemberDefinition $signature -Name 'KeepAwake' -Namespace 'Frizz' -PassThru`,
    `$null = $kernel::SetThreadExecutionState([uint32]${WINDOWS_EXECUTION_STATE})`,
    `(Get-Process -Id ${pid} -ErrorAction Stop).WaitForExit()`,
  ].join("\n")
}

const LOGIND_IDLE = ["--what=idle", "--who=Frizz", "--why=Frizz agents are working", "--mode=block"]

/**
 * What runs inside the logind lock on Linux. logind's idle lock is what systemd's own IdleAction and KDE
 * honor, but GNOME's automatic suspend is its settings daemon's timer, which asks GNOME's SESSION for
 * inhibitors and never logind's idle ones. So where `gnome-session-inhibit` exists, the wait also runs
 * under a session inhibitor for `suspend`, which stops that timer and not a Suspend someone chooses. It
 * needs the session's bus, which a board started at boot before anyone logs in does not have: then it
 * fails at once and the plain wait runs, still inside the logind lock. The wait's own end (the server
 * gone) exits 0, so it never falls through to a second wait.
 */
export function linuxHoldScript(pid: number, gnomeSessionInhibit: string | undefined): string {
  const wait = `while kill -0 ${pid} 2>/dev/null; do sleep 30; done`
  if (!gnomeSessionInhibit) return wait
  const quoted = `'${gnomeSessionInhibit.replace(/'/g, `'\\''`)}'`
  return `${quoted} --app-id Frizz --reason 'Frizz agents are working' --inhibit suspend sh -c '${wait}' 2>/dev/null || ${wait}`
}

export function keepAwakePlan(
  platform: NodeJS.Platform,
  pid: number,
  which: (command: string) => string | undefined = (command) => findOnPath(command),
  env: NodeJS.ProcessEnv = process.env,
): KeepAwakePlan {
  if (!Number.isInteger(pid) || pid <= 0) return { unavailable: `no server pid to watch (${pid})` }
  if (platform === "darwin") return { command: "caffeinate", args: ["-i", "-w", String(pid)] }
  if (platform === "linux") {
    const inhibit = which("systemd-inhibit")
    if (!inhibit) return { unavailable: "systemd-inhibit is not on PATH" }
    return { command: inhibit, args: [...LOGIND_IDLE, "sh", "-c", linuxHoldScript(pid, which("gnome-session-inhibit"))] }
  }
  if (platform === "win32") {
    return {
      // By its full path, as tailer.ts runs it: a board the login service started has the installing
      // shell's PATH, which need not name PowerShell's folder.
      command: win32.join(env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-EncodedCommand",
        Buffer.from(windowsKeepAwakeScript(pid), "utf16le").toString("base64"),
      ],
    }
  }
  return { unavailable: `nothing holds the machine awake on ${platform}` }
}

/** The part of a ChildProcess this needs, so a test can hand in a fake. */
export interface KeepAwakeChild {
  kill(): unknown
  once(event: "error", listener: (error: Error) => void): unknown
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
}

export interface KeepAwakeDeps {
  plan: { command: string; args: string[] }
  spawn?: (command: string, args: string[]) => KeepAwakeChild
  log?: { info(message: string): void; warn(message: string): void }
  graceMs?: number
  setTimer?: (callback: () => void, ms: number) => unknown
  clearTimer?: (timer: unknown) => void
}

export interface KeepAwake {
  /** How many threads one board (`key`, its project id) has working now. 0 forgets the board. */
  report(key: string, running: number): void
  /** Let go now and ignore every later report: the server is stopping. */
  stop(): void
  /** Whether a process holds the assertion right now. */
  readonly held: boolean
}

function defaultSpawn(command: string, args: string[]): KeepAwakeChild {
  // No output to read, and no console window on Windows. Each holder is told to end with the server (the
  // pid it watches); what lets it go while the server lives is the kill below.
  //
  // On Linux the holder is a TREE: systemd-inhibit, its shell, and gnome-session-inhibit under that, each
  // holding a lock of its own. systemd-inhibit does not pass a SIGTERM on to its child, so killing it alone
  // left GNOME's inhibitor held until the server exited. The holder gets its own process group instead,
  // and releasing signals the whole group.
  const group = process.platform !== "win32"
  const child = spawnChild(command, args, { stdio: "ignore", windowsHide: true, detached: group })
  return {
    kill: () => {
      if (group && child.pid) {
        try { return process.kill(-child.pid, "SIGTERM") } catch { /* already gone: fall through */ }
      }
      return child.kill()
    },
    once: (event: "error" | "exit", listener: (...args: any[]) => void) => child.once(event, listener),
  } as KeepAwakeChild
}

export function createKeepAwake(deps: KeepAwakeDeps): KeepAwake {
  const spawn = deps.spawn ?? defaultSpawn
  const log = deps.log ?? { info: (m: string) => frizzLog.info("keep-awake", m), warn: (m: string) => frizzLog.warn("keep-awake", m) }
  const graceMs = deps.graceMs ?? RELEASE_GRACE_MS
  const setTimer = deps.setTimer ?? ((callback: () => void, ms: number) => {
    const timer = setTimeout(callback, ms)
    timer.unref?.()
    return timer
  })
  const clearTimer = deps.clearTimer ?? ((timer: unknown) => clearTimeout(timer as NodeJS.Timeout))

  const running = new Map<string, number>()
  let child: KeepAwakeChild | undefined
  let releaseTimer: unknown
  let stopped = false
  // A spawn that failed (the binary is missing, or refused to start) is not tried again: every board
  // build reports, so a retry here would be a retry per second.
  let broken = false
  // A holder that ended on its own is not replaced until the hold it belonged to is over, for the same
  // reason. The next turn after a release tries again.
  let lostThisHold = false
  let warnedExit = false

  const total = (): number => {
    let sum = 0
    for (const n of running.values()) sum += n
    return sum
  }

  function release(reason: string): void {
    if (releaseTimer !== undefined) clearTimer(releaseTimer)
    releaseTimer = undefined
    lostThisHold = false
    const holder = child
    if (!holder) return
    child = undefined
    try {
      holder.kill()
    } catch {}
    log.info(`released the idle-sleep assertion (${reason})`)
  }

  function acquire(): void {
    let holder: KeepAwakeChild
    try {
      holder = spawn(deps.plan.command, deps.plan.args)
    } catch (error) {
      broken = true
      log.warn(`could not keep the machine awake: ${deps.plan.command} did not start (${error instanceof Error ? error.message : String(error)})`)
      return
    }
    child = holder
    holder.once("error", (error) => {
      if (child === holder) child = undefined
      if (broken) return
      broken = true
      log.warn(`could not keep the machine awake: ${deps.plan.command} failed (${error.message})`)
    })
    holder.once("exit", (code, signal) => {
      if (child !== holder) return // released by us, or already reported through "error"
      child = undefined
      lostThisHold = true
      if (warnedExit) return
      warnedExit = true
      log.warn(`${deps.plan.command} exited on its own (${signal ?? `code ${code}`}); the machine may idle-sleep until the next thread starts working`)
    })
    const threads = total()
    log.info(`holding the machine awake: ${threads} ${threads === 1 ? "thread" : "threads"} working across ${running.size} ${running.size === 1 ? "project" : "projects"}`)
  }

  function settle(): void {
    if (total() > 0) {
      if (releaseTimer !== undefined) clearTimer(releaseTimer)
      releaseTimer = undefined
      if (!child && !broken && !lostThisHold) acquire()
      return
    }
    if ((child || lostThisHold) && releaseTimer === undefined) {
      releaseTimer = setTimer(() => {
        releaseTimer = undefined
        if (!stopped && total() === 0) release("nothing working")
      }, graceMs)
    }
  }

  return {
    report(key, count) {
      if (stopped) return
      if (count > 0) running.set(key, count)
      else running.delete(key)
      settle()
    },
    stop() {
      if (stopped) return
      stopped = true
      running.clear()
      release("the server is stopping")
    },
    get held() {
      return child !== undefined
    },
  }
}

/** The server's keep-awake, or undefined when it is switched off or this machine has no way to hold
 *  one (each said once, here). */
export function startKeepAwake(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  pid: number = process.pid,
): KeepAwake | undefined {
  if (!keepAwakeEnabled(env)) {
    frizzLog.info("keep-awake", `${KEEP_AWAKE_ENV}=0: the machine may idle-sleep while agents work`)
    return undefined
  }
  const plan = keepAwakePlan(platform, pid, (command) => findOnPath(command, env), env)
  if ("unavailable" in plan) {
    frizzLog.info("keep-awake", `the machine may idle-sleep while agents work: ${plan.unavailable}`)
    return undefined
  }
  return createKeepAwake({ plan })
}
