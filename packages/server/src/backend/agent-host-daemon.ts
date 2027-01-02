// THE AGENT HOST: one detached Node process that runs the Frizz side of EVERY thread's agent on this
// machine. A Claude thread's session (claude-agent-broker.ts) and an ACP or Antigravity thread's relay
// (acp-daemon.ts) are each a SESSION in here: it starts the agent's own program, talks to it over pipes, and
// serves it to Frizz on a socket of its own. It is detached, so a running turn outlives a Frizz restart.
//
// Until 2026-12-22 each of those was a Node process of its own, one per loaded thread. Seventy of them held
// about 3 GB on the maintainer's machine to relay lines and otherwise wait, nearly all of it a second, third
// and seventieth copy of the same program. The agents are still a process each: `claude` and `agy` are, and
// nothing here changes that. Only what Frizz runs beside them is shared.
//
// WHAT A PROCESS EACH USED TO GIVE FOR FREE, AND WHERE IT COMES FROM NOW
//
//  - Ending one thread ends one thread. A session's record names the AGENT'S pid as its `daemonPid`, never
//    this process's, so Stop, sleep, the liveness probe and the Windows tree kill act on that thread and no
//    other, including from a Frizz older than this file. The agent exiting is what ends its session here.
//  - An error in one thread ends that thread. Every session runs in an async context of its own, so an error
//    nobody caught is traced to the session it came from and ends that one (`failSession`). Callbacks on an
//    accepted socket carry no such context (measured on Node 22 to 26: none, or the last error's), so those
//    go through `guard`. An error that belongs to no session is written to the log and survived, and a
//    process that keeps throwing them ends itself (UNOWNED_LIMIT).
//  - A new Frizz runs new code. The host's address is derived from the code it was started from
//    (agent-host.ts), so an updated Frizz starts its own host beside this one. This one takes no new threads,
//    keeps the ones it has until they sleep or end, and exits once it is empty.
//  - A thread started after a logout is in the new login session. Being detached, this process outlives the one
//    it was started in, and then nothing it starts has DNS or the keychain (login-session.ts). It asks before
//    each start, and once cut off it does as it would for an update: lets go of its address, takes no new threads.
//  - Queued output is bounded. A thread's cap is its own (daemon-relay.ts), and `backlog` bounds all of them
//    together, for the moment every thread is talking and no Frizz is attached to hear any of it.
//
// What it does not give back: a death of this process itself (a SIGKILL, the heap's limit) ends every thread
// in it. Their conversations are on disk and resume, and each agent ends with it: its record names this
// process too (`hostPid`), so Frizz reads the thread as gone at once and ends an agent left running alone.
//
// Launched by startHostedSession() in agent-host.ts with its configuration as JSON in FRIZZ_AGENT_HOST. It
// has no stdio; its interfaces are the control socket below, each session's own socket and record, and its log.
//
// Control socket, newline-delimited JSON, one request per connection:
//   frizz -> host:  {t:"start", kind:"claude" | "acp", config}
//   host -> frizz:  {t:"started", record} | {t:"failed", error} | {t:"cut-off"}
import { AsyncLocalStorage } from "node:async_hooks"
import { appendFileSync, mkdirSync, realpathSync, renameSync, statSync, unlinkSync } from "node:fs"
import { createServer, connect } from "node:net"
import { dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { runAcpAgent } from "./acp-daemon.ts"
import type { AgentHostConfig, AgentHostStart } from "./agent-host.ts"
import { runClaudeBroker, type ClaudeBrokerConfig } from "./claude-agent-broker.ts"
import { createRelayBudget } from "./daemon-relay.ts"
import { frizzIpcPath } from "./ipc-path.ts"
import { lazyMcpEnabled, startLazyMcpHost } from "./lazy-mcp-host.ts"
import { frizzRoots } from "../frizz-paths.ts"
import { LOGIN_PROBE_MS, MACOS_SERVICE_PROBE, probeLoginSession } from "./login-session.ts"
import { socketPathOwnership } from "./socket-ownership.ts"
import { sweepStaleSockets } from "./stale-socket-sweep.ts"

/** What every session gives the host, whichever agent it runs. */
export interface HostedSession {
  /** Settles once the session's record is on disk and its socket is listening; rejects if it never gets there. */
  ready: Promise<object>
  /** Settles once the session is over: its agent ended, its socket and record gone. Never rejects. */
  ended: Promise<void>
  /** End it now. `reason` is written to the session's own log. Resolves with `ended`. */
  end(reason: string, detail?: string): Promise<void>
  /** The process is about to exit: say why in the session's log, let go of its record, and signal its agent.
   *  Synchronous, because nothing runs after it. */
  abandon(reason: string, detail?: string): void
}

/** What the host gives a session. */
export interface SessionHost {
  /** The process that hosts the session, for its record. */
  hostPid: number
  backlog: ReturnType<typeof createRelayBudget>
  /** Wrap a callback the runtime calls outside the session's context, so an error in it ends this session. */
  guard: <A extends unknown[]>(fn: (...args: A) => void) => (...args: A) => void
}

// Every session's queued output together, while no Frizz is attached. One session's own cap is 64 MB, and a
// hundred sessions at that would be more than the heap holds.
const BACKLOG_BYTES = 512 * 1024 * 1024
// How long an empty host waits for the next thread. Long enough that a board whose threads all sleep and
// wake through the day does not start one each time.
const LINGER_MS = 10 * 60_000
// Errors that belong to no session, within a minute, before the process is taken for broken.
const UNOWNED_LIMIT = 20
// How long a thread's last session gets to finish by itself when the thread is started again.
const CLOSING_MS = 3_000
const LOG_MAX_BYTES = 1024 * 1024

/** This process has no login session any more and its asker has one: the thread belongs in a new host. */
class CutOffError extends Error {}

function main(config: AgentHostConfig): void {
  const startedAt = Date.now()
  const log = (event: string, fields: Record<string, unknown> = {}): void => {
    try {
      mkdirSync(dirname(config.logPath), { recursive: true })
      try { if (statSync(config.logPath).size > LOG_MAX_BYTES) renameSync(config.logPath, `${config.logPath}.1`) } catch { /* first write */ }
      appendFileSync(config.logPath, `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, event, ...fields })}\n`)
    } catch { /* forensics never cost a session */ }
  }

  interface Entry { key: string; generation: string; session?: HostedSession }
  const context = new AsyncLocalStorage<Entry>()
  const backlog = createRelayBudget(BACKLOG_BYTES)
  /** By record path: one session per thread, whichever kind. */
  const sessions = new Map<string, Entry>()
  let starting = 0
  const loginProbe = config.loginProbe ?? (process.platform === "darwin" ? MACOS_SERVICE_PROBE : undefined)
  // For good: an ended login session does not come back. One answer for every start from then on, so two of one
  // thread, one of whose probes gave no verdict, are never split between this host and the next.
  let cutOff = false
  let lingerTimer: NodeJS.Timeout | undefined

  const failSession = (entry: Entry, reason: "uncaught-exception" | "unhandled-rejection", error: unknown): void => {
    const detail = (error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error)).slice(0, 2000)
    log("session-failed", { key: entry.key, reason, detail })
    void entry.session?.end(reason, detail)
  }

  // ---- starting a session -------------------------------------------------------------------------
  const start = async (request: AgentHostStart): Promise<object> => {
    if (Date.now() > request.by) throw new Error("the host got to this session after its asker had given up")
    const key = request.config.recordPath
    // Asked before the thread's last run is looked for, so nothing is awaited between that and `sessions.set`.
    if (request.loggedIn && loginProbe && !cutOff && await probeLoginSession(LOGIN_PROBE_MS, loginProbe) === false) cutOff = true
    // The same thread again while its last session is still closing: a resume right behind a stop. Two
    // sessions never write one transcript, so the new one waits for the old one's agent to be gone. Frizz has
    // nearly always signaled that agent already, and it is given a moment to go and say so in its own log
    // before this ends it as `replaced`.
    for (let previous = sessions.get(key); previous; previous = sessions.get(key)) {
      if (previous.generation === request.config.generation) throw new Error("this session is already running")
      const { session } = previous
      // Another start of it is still under way. Look again once that one is there: it is this one's to replace.
      if (!session) { await delay(20); continue }
      if (await Promise.race([session.ended.then(() => true), delay(CLOSING_MS, false, { ref: false })])) { /* it went by itself */ }
      else await session.end("replaced")
      if (sessions.get(key) === previous) sessions.delete(key)
    }
    if (request.loggedIn && cutOff) {
      letGoOfPath()
      throw new CutOffError("this host's login session is gone")
    }
    const entry: Entry = { key, generation: request.config.generation }
    sessions.set(key, entry)
    const guard: SessionHost["guard"] = (fn) => (...args) => context.run(entry, () => {
      try { fn(...args) } catch (error) { failSession(entry, "uncaught-exception", error) }
    })
    const host: SessionHost = { hostPid: process.pid, backlog, guard }
    try {
      return await context.run(entry, async () => {
        const session = request.kind === "claude" ? await startClaude(request.config, host) : runAcpAgent(request.config, host)
        entry.session = session
        void session.ended.then(() => {
          if (sessions.get(key) === entry) sessions.delete(key)
          armLinger()
        })
        const record = await session.ready
        // Its asker has given this host up for silent and gone to another, which has started the thread there.
        if (Date.now() > request.by) {
          await session.end("replaced", "the server that asked for it had stopped waiting")
          throw new Error("the session was ready after its asker had given up")
        }
        return record
      })
    } catch (error) {
      if (!entry.session && sessions.get(key) === entry) sessions.delete(key)
      throw error
    }
  }

  // The lazy MCP host has to be LISTENING before the CLI starts, because its port is in the CLI's config, and
  // a listen reports its port only on a later tick. One that fails to start costs the laziness, never the
  // session: the CLI then starts the project's servers itself.
  const startClaude = async (claude: ClaudeBrokerConfig, host: SessionHost): Promise<HostedSession> => {
    const lazyMcpHost = lazyMcpEnabled() ? await startLazyMcpHost({ cacheDir: join(frizzRoots().data, "mcp-cache") }).catch(() => undefined) : undefined
    try {
      return runClaudeBroker(claude, { lazyMcpHost, host })
    } catch (error) {
      await lazyMcpHost?.close().catch(() => {})
      throw error
    }
  }

  // ---- the control socket ---------------------------------------------------------------------------
  const server = createServer((sock) => {
    let buffer = ""
    sock.setEncoding("utf8")
    sock.on("error", () => {})
    const onData = (chunk: string): void => {
      buffer += chunk
      const end = buffer.indexOf("\n")
      if (end < 0) return
      sock.off("data", onData)
      let request: AgentHostStart
      try { request = JSON.parse(buffer.slice(0, end)) as AgentHostStart } catch { sock.destroy(); return }
      buffer = ""
      clearTimeout(lingerTimer)
      starting++
      const answer = (frame: object): void => { try { sock.end(`${JSON.stringify(frame)}\n`) } catch { /* the asker is gone */ } }
      start(request).then(
        (record) => answer({ t: "started", record }),
        (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error)
          log("start-failed", { key: request.config?.recordPath, error: message })
          answer(error instanceof CutOffError ? { t: "cut-off" } : { t: "failed", error: message })
        },
      ).finally(() => { starting--; armLinger() })
    }
    sock.on("data", onData)
  })

  // Whether the path still leads to this process. A $TMPDIR cleaner may delete it, and the next Frizz to find
  // nothing there puts a host of its own on it, whose file is not this one's to remove.
  //
  // The file goes and the server stays open: closing it drops every connection the kernel has taken and this
  // process has yet to read, and thirty threads woken together put a dozen there. Left open it answers those,
  // and nobody new finds it. It is never closed later either, since that unlinks the path by name, which may be
  // the next host's by then (socket-ownership.ts). A named pipe has no file, so on Windows closing is all there is.
  let pathIsOurs: () => boolean = () => false
  const letGoOfPath = (): void => {
    if (!pathIsOurs()) return
    if (process.platform === "win32") { server.close(); return }
    try { unlinkSync(config.socketPath) } catch { /* gone already */ }
  }

  const exit = (code: number, event: string): never => { log(event, { sessions: sessions.size, upMs: Date.now() - startedAt }); process.exit(code) }

  // Empty for long enough: go. The path is let go of FIRST, so a Frizz that asks from here on finds nothing
  // there and starts a host of its own, and one already connected is still answered.
  function armLinger(): void {
    clearTimeout(lingerTimer)
    if (sessions.size > 0 || starting > 0) return
    lingerTimer = setTimeout(() => {
      letGoOfPath()
      setTimeout(() => {
        if (sessions.size > 0 || starting > 0) return // asked in the last moment; armed again when that one ends
        exit(0, "exit-empty")
      }, 250)
    }, config.lingerMs ?? LINGER_MS)
  }

  /** The process is ending with sessions in it: each writes why, and its agent is signaled. */
  const abandonAll = (reason: string, detail?: string): void => {
    for (const { session } of sessions.values()) { try { session?.abandon(reason, detail) } catch { /* the next one still has to go */ } }
  }
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(signal, () => { abandonAll(`signal-${signal}`); letGoOfPath(); exit(0, `signal-${signal}`) })
  }

  let unowned: number[] = []
  const crash = (reason: "uncaught-exception" | "unhandled-rejection") => (error: unknown): void => {
    const entry = context.getStore()
    // Node 24 and later leave the failed callback's context in place, and the next one with none of its own
    // (an accepted socket's) would be blamed on this session.
    context.enterWith(undefined as never)
    if (entry && sessions.get(entry.key) === entry) { failSession(entry, reason, error); return }
    const detail = (error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error)).slice(0, 2000)
    log("unowned-error", { reason, detail })
    const now = Date.now()
    unowned = [...unowned.filter((at) => now - at < 60_000), now]
    if (unowned.length < UNOWNED_LIMIT) return
    abandonAll(reason, detail)
    letGoOfPath()
    exit(1, "exit-broken")
  }
  process.on("uncaughtException", crash("uncaught-exception"))
  process.on("unhandledRejection", crash("unhandled-rejection"))

  const listen = (): void => {
    server.listen(config.socketPath, () => {
      pathIsOurs = socketPathOwnership(config.socketPath)
      log("listening", { node: process.version })
      armLinger()
      // The socket files that daemons killed outright left behind. Each family has its own prefix, and a
      // path anything still holds is never touched (stale-socket-sweep.ts).
      setTimeout(() => {
        for (const prefix of ["frizz-acp-", "frizz-claude-", "frizz-agents-"]) for (const dir of new Set([dirname(config.socketPath), dirname(frizzIpcPath(prefix))])) sweepStaleSockets({ dir, prefix, keep: [config.socketPath] })
      }, 5_000).unref()
    })
  }
  // The path is taken: by a host that got there first, which serves everything this one would, or by the
  // file a killed one left.
  let retried = false
  server.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EADDRINUSE" || retried) exit(1, `listen-failed: ${error.message}`)
    retried = true
    const probe = connect(config.socketPath)
    probe.once("connect", () => { probe.destroy(); exit(0, "exit-second") })
    probe.once("error", () => { try { unlinkSync(config.socketPath) } catch {} ; listen() })
  })
  listen()
}

/** Was node pointed AT THIS FILE, rather than this module being imported by something else? Both sides go
 *  through realpath: node resolves a module's URL through the real path, and on macOS a daemon spawned under
 *  a temp dir arrives as `/var/folders/…` and reports itself as `/private/var/folders/…`. */
function startedAsProcessEntry(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry) } catch { return false }
}

if (startedAsProcessEntry()) {
  const raw = process.env.FRIZZ_AGENT_HOST
  if (!raw) throw new Error("agent host started without FRIZZ_AGENT_HOST")
  // Read once and dropped, so nothing this process starts inherits it.
  delete process.env.FRIZZ_AGENT_HOST
  main(JSON.parse(raw) as AgentHostConfig)
}
