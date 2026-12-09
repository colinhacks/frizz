import { test } from "node:test"
import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { execFileSync } from "node:child_process"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createKeepAwake, keepAwakeEnabled, keepAwakePlan, linuxHoldScript, windowsKeepAwakeScript, RELEASE_GRACE_MS, type KeepAwakeChild } from "./keep-awake.ts"

test("macOS holds idle sleep off with caffeinate, tied to the server's pid", () => {
  assert.deepEqual(keepAwakePlan("darwin", 4242), { command: "caffeinate", args: ["-i", "-w", "4242"] })
})

test("Linux inhibits idle only, through systemd-inhibit, and its loop ends with the server", () => {
  const plan = keepAwakePlan("linux", 4242, (command) => command === "systemd-inhibit" ? "/usr/bin/systemd-inhibit" : undefined)
  assert.deepEqual(plan, {
    command: "/usr/bin/systemd-inhibit",
    args: ["--what=idle", "--who=Frizz", "--why=Frizz agents are working", "--mode=block", "sh", "-c", "while kill -0 4242 2>/dev/null; do sleep 30; done"],
  })
})

test("on GNOME the wait also runs under a session inhibitor for suspend, and falls back to the plain wait without a session", { skip: process.platform === "win32" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-gsi-"))
  try {
    const calls = join(dir, "calls")
    // A pid that is surely gone, so each wait returns at once.
    const dead = 2 ** 22 + 1
    const fake = (name: string, body: string) => {
      const path = join(dir, name)
      writeFileSync(path, `#!/bin/sh\necho "$0 $*" >> '${calls}'\n${body}\n`)
      chmodSync(path, 0o755)
      return path
    }
    // A session answers: the inhibitor runs the wait, which ends 0, so the fallback wait never runs.
    const working = fake("gnome session inhibit", 'while [ "$1" != sh ]; do shift; done; exec "$@"')
    execFileSync("sh", ["-c", linuxHoldScript(dead, working)])
    assert.match(readFileSync(calls, "utf8"), /--app-id Frizz --reason Frizz agents are working --inhibit suspend sh -c while kill -0 4194305/)
    // No session bus: the inhibitor fails at once and the plain wait still runs, exiting 0 with the server gone.
    const failing = fake("gsi-no-session", "exit 1")
    execFileSync("sh", ["-c", linuxHoldScript(dead, failing)])
    assert.equal(linuxHoldScript(dead, undefined), `while kill -0 ${dead} 2>/dev/null; do sleep 30; done`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("Linux without systemd-inhibit holds nothing and says why", () => {
  const plan = keepAwakePlan("linux", 4242, () => undefined)
  assert.ok("unavailable" in plan && /systemd-inhibit/.test(plan.unavailable))
})

test("Windows runs a hidden PowerShell that sets ES_CONTINUOUS | ES_SYSTEM_REQUIRED and waits on the server's process", () => {
  const plan = keepAwakePlan("win32", 4242, () => undefined, { SystemRoot: "D:\\Win" })
  assert.ok("command" in plan)
  assert.equal(plan.command, "D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe")
  assert.deepEqual(plan.args.slice(0, 5), ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand"])
  assert.equal(plan.args.length, 6)
  // -EncodedCommand is base64 of the script's UTF-16LE bytes, which is what PowerShell decodes.
  const script = Buffer.from(plan.args[5]!, "base64").toString("utf16le")
  assert.equal(script, windowsKeepAwakeScript(4242))
  assert.match(script, /\[DllImport\("kernel32\.dll"\)\] public static extern uint SetThreadExecutionState\(uint esFlags\);/)
  assert.match(script, /SetThreadExecutionState\(\[uint32\]2147483649\)/) // 0x80000000 | 0x00000001
  assert.doesNotMatch(script, /0x80000003|2147483651/) // never ES_DISPLAY_REQUIRED: the screen may sleep
  assert.match(script, /\(Get-Process -Id 4242 -ErrorAction Stop\)\.WaitForExit\(\)/)
})

test("an unknown platform, or no pid, holds nothing", () => {
  assert.ok("unavailable" in keepAwakePlan("freebsd", 4242))
  assert.ok("unavailable" in keepAwakePlan("darwin", 0))
})

test("FRIZZ_KEEP_AWAKE=0 switches it off, and anything else leaves it on", () => {
  assert.equal(keepAwakeEnabled({ FRIZZ_KEEP_AWAKE: "0" }), false)
  assert.equal(keepAwakeEnabled({}), true)
  assert.equal(keepAwakeEnabled({ FRIZZ_KEEP_AWAKE: "1" }), true)
})

class FakeChild extends EventEmitter implements KeepAwakeChild {
  killed = false
  kill(): boolean {
    this.killed = true
    return true
  }
}

function harness() {
  const children: FakeChild[] = []
  const timers = new Map<number, { at: number; callback: () => void }>()
  let clock = 0
  let nextTimer = 1
  const logs: string[] = []
  let spawnThrows: Error | undefined
  const keepAwake = createKeepAwake({
    plan: { command: "caffeinate", args: ["-i", "-w", "1"] },
    spawn: () => {
      if (spawnThrows) throw spawnThrows
      const child = new FakeChild()
      children.push(child)
      return child
    },
    log: { info: (m) => logs.push(`info ${m}`), warn: (m) => logs.push(`warn ${m}`) },
    setTimer: (callback, ms) => {
      const id = nextTimer++
      timers.set(id, { at: clock + ms, callback })
      return id
    },
    clearTimer: (id) => timers.delete(id as number),
  })
  const advance = (ms: number) => {
    clock += ms
    for (const [id, timer] of [...timers]) {
      if (timer.at <= clock) {
        timers.delete(id)
        timer.callback()
      }
    }
  }
  return { keepAwake, children, timers, logs, advance, failSpawn: (error: Error) => { spawnThrows = error } }
}

test("the first running turn acquires at once, and more turns or boards add no process", () => {
  const h = harness()
  assert.equal(h.keepAwake.held, false)
  h.keepAwake.report("a", 1)
  assert.equal(h.children.length, 1)
  assert.equal(h.keepAwake.held, true)
  h.keepAwake.report("a", 3)
  h.keepAwake.report("b", 2)
  h.keepAwake.report("a", 3) // every board build reports, most of them unchanged
  assert.equal(h.children.length, 1)
  assert.deepEqual(h.logs, ["info holding the machine awake: 1 thread working across 1 project"])
})

test("the last turn ending releases only after the grace, aggregated across projects", () => {
  const h = harness()
  h.keepAwake.report("a", 1)
  h.keepAwake.report("b", 1)
  h.keepAwake.report("a", 0)
  assert.equal(h.timers.size, 0, "project b still runs a turn")
  h.keepAwake.report("b", 0)
  assert.equal(h.timers.size, 1)
  h.advance(RELEASE_GRACE_MS - 1)
  assert.equal(h.children[0]!.killed, false)
  h.advance(1)
  assert.equal(h.children[0]!.killed, true)
  assert.equal(h.keepAwake.held, false)
  assert.equal(h.logs.at(-1), "info released the idle-sleep assertion (nothing working)")
})

test("a turn starting inside the grace keeps the same process", () => {
  const h = harness()
  h.keepAwake.report("a", 1)
  h.keepAwake.report("a", 0)
  h.advance(RELEASE_GRACE_MS / 2)
  h.keepAwake.report("a", 1)
  assert.equal(h.timers.size, 0, "the pending release is cancelled")
  h.advance(RELEASE_GRACE_MS * 2)
  assert.equal(h.children.length, 1)
  assert.equal(h.children[0]!.killed, false)
  // And the next idle edge starts a fresh grace.
  h.keepAwake.report("a", 0)
  h.advance(RELEASE_GRACE_MS)
  assert.equal(h.children[0]!.killed, true)
  h.keepAwake.report("a", 1)
  assert.equal(h.children.length, 2, "a turn after a release acquires again")
})

test("a stop lets go at once and ignores every later report", () => {
  const h = harness()
  h.keepAwake.report("a", 2)
  h.keepAwake.stop()
  assert.equal(h.children[0]!.killed, true)
  assert.equal(h.logs.at(-1), "info released the idle-sleep assertion (the server is stopping)")
  h.keepAwake.report("a", 1) // a board still building after the stop
  assert.equal(h.children.length, 1)
  assert.equal(h.keepAwake.held, false)
})

test("a stop while idle with nothing held spawns and logs nothing", () => {
  const h = harness()
  h.keepAwake.report("a", 0)
  h.keepAwake.stop()
  assert.equal(h.children.length, 0)
  assert.deepEqual(h.logs, [])
})

test("a spawn error is logged once and never retried, however often boards report", () => {
  const h = harness()
  h.keepAwake.report("a", 1)
  h.children[0]!.emit("error", Object.assign(new Error("spawn caffeinate ENOENT"), { code: "ENOENT" }))
  for (let i = 0; i < 5; i++) h.keepAwake.report("a", 1)
  h.keepAwake.report("a", 0)
  h.advance(RELEASE_GRACE_MS)
  h.keepAwake.report("a", 1)
  assert.equal(h.children.length, 1)
  assert.equal(h.logs.filter((l) => l.startsWith("warn")).length, 1)
  assert.match(h.logs.find((l) => l.startsWith("warn"))!, /ENOENT/)
})

test("a spawn that throws is logged once and never retried", () => {
  const h = harness()
  h.failSpawn(new Error("EPERM"))
  h.keepAwake.report("a", 1)
  h.keepAwake.report("a", 1)
  assert.equal(h.logs.filter((l) => l.startsWith("warn")).length, 1)
  assert.equal(h.keepAwake.held, false)
})

test("a holder that exits on its own is not replaced within that hold, and is after a release", () => {
  const h = harness()
  h.keepAwake.report("a", 1)
  h.children[0]!.emit("exit", 1, null)
  assert.equal(h.keepAwake.held, false)
  for (let i = 0; i < 5; i++) h.keepAwake.report("a", 1)
  assert.equal(h.children.length, 1, "no respawn per board build")
  h.keepAwake.report("a", 0)
  h.advance(RELEASE_GRACE_MS)
  h.keepAwake.report("a", 1)
  assert.equal(h.children.length, 2, "the next hold tries again")
  h.children[1]!.emit("exit", null, "SIGTERM")
  assert.equal(h.logs.filter((l) => l.startsWith("warn")).length, 1, "the exit is logged once per process")
})

test("our own kill's exit is not mistaken for the holder dying", () => {
  const h = harness()
  h.keepAwake.report("a", 1)
  h.keepAwake.report("a", 0)
  h.advance(RELEASE_GRACE_MS)
  h.children[0]!.emit("exit", null, "SIGTERM")
  assert.equal(h.logs.filter((l) => l.startsWith("warn")).length, 0)
  h.keepAwake.report("a", 1)
  assert.equal(h.children.length, 2)
})

test("releasing ends the holder's whole tree, not only its first process", { skip: process.platform === "win32" }, async () => {
  // The shape of the Linux holder: an outer process whose child holds a lock of its own, and which does
  // not pass a SIGTERM on (systemd-inhibit with gnome-session-inhibit under it). `sleep 3017` stands for
  // the inner holder; a kill of the outer process alone leaves it running.
  const marker = `sleep ${3000 + (process.pid % 1000)}`
  const alive = () => {
    try { return execFileSync("pgrep", ["-f", `^${marker}$`], { encoding: "utf8" }).trim() !== "" } catch { return false }
  }
  const keepAwake = createKeepAwake({ plan: { command: "sh", args: ["-c", `${marker} & wait`] }, log: { info() {}, warn() {} } })
  keepAwake.report("p", 1)
  for (let i = 0; i < 50 && !alive(); i++) await new Promise((r) => setTimeout(r, 20))
  assert.equal(alive(), true, "the inner holder started")
  keepAwake.stop()
  for (let i = 0; i < 50 && alive(); i++) await new Promise((r) => setTimeout(r, 20))
  assert.equal(alive(), false, "the inner holder is gone once released")
})
