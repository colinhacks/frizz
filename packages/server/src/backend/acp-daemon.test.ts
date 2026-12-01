// The ACP daemon's socket ownership, driven against the REAL daemon process over its REAL socket with
// the fake agent standing in for `opencode acp`. The rest of the daemon's wire (reattach, adopt,
// replay) is exercised through the bridge in acp-bridge.test.ts, except the detach itself, which the last
// test here pins. The first two are about which socket FILE a daemon may consider its own — the question
// that lost a Claude thread's messages on 2026-09-30 (socket-ownership.ts). The end-to-end reproduction,
// for codex and ACP both, is scripts/verify-daemon-socket-takeover.mjs.
import assert from "node:assert/strict"
import { test } from "node:test"
import { existsSync, mkdtempSync, readFileSync, unlinkSync } from "node:fs"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { acpDaemonRecordPath, acpDaemonSocketPath, daemonAcpHost, liveAcpDaemonRecord, stopAcpDaemon, type AcpHostOptions } from "./acp-host.ts"
import { forkArmedToCrash } from "./daemon.fixtures/crash-on-cue.ts"

const FAKE = fileURLToPath(new URL("./acp.fixtures/fake-acp-agent.mjs", import.meta.url))
const SESSION = "s1"
const NO_UNIX_SOCKET = process.platform === "win32" && "a named pipe has no file to lose and no inode to compare"

function options(stateDir: string, extra: Partial<AcpHostOptions> = {}): AcpHostOptions {
  return { stateDir, threadSlug: "t1", sessionId: SESSION, command: process.execPath, args: [FAKE], cwd: stateDir, env: process.env, timeoutMs: 15_000, ...extra }
}

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }

async function waitForExit(pid: number, withinMs: number, what: string): Promise<void> {
  const deadline = Date.now() + withinMs
  for (;;) {
    if (!alive(pid)) return
    if (Date.now() > deadline) assert.fail(`${what} (pid ${pid}) was still alive after ${withinMs}ms`)
    await delay(25)
  }
}

/** The generation in the `hello` a fresh connection to `socketPath` is greeted with, or null. */
function helloGeneration(socketPath: string): Promise<string | null> {
  return new Promise((resolve) => {
    const sock = connect(socketPath)
    let buf = ""
    const done = (value: string | null): void => { sock.destroy(); resolve(value) }
    sock.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8")
      const i = buf.indexOf("\n")
      if (i < 0) return
      try { done((JSON.parse(buf.slice(0, i)) as { generation?: string }).generation ?? null) } catch { done(null) }
    })
    sock.on("error", () => done(null))
  })
}

// Discoverable takes BOTH halves: the record naming the daemon and the socket path it names still
// leading there. Negative control: against the pre-fix daemon it never exits here.
test("acp daemon: a recorded daemon whose socket file is gone collects itself as socket-lost", { skip: NO_UNIX_SOCKET }, async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-daemon-test-"))
  const attachment = await daemonAcpHost(options(stateDir, { reachabilityCheckMs: 150 }))
  const record = liveAcpDaemonRecord(stateDir, SESSION)!
  try {
    attachment.process.kill() // detach, the way a recycled runtime does
    await delay(200)
    assert.ok(alive(record.daemonPid), "alive while record and socket both lead to it")

    unlinkSync(acpDaemonSocketPath(stateDir, SESSION))

    await waitForExit(record.daemonPid, 5_000, "the daemon nobody can reach")
    await waitForExit(record.childPid, 5_000, "its agent")
    const exit = JSON.parse(readFileSync(`${acpDaemonRecordPath(stateDir, SESSION)}.exit`, "utf8")) as { reason: string }
    assert.equal(exit.reason, "self-collected-socket-lost")
    assert.equal(existsSync(acpDaemonRecordPath(stateDir, SESSION)), false, "it removed its own record, so the next open forks at once")
  } finally {
    await stopAcpDaemon(stateDir, SESSION)
  }
})

// Two daemons for one session bind ONE socket path. A loser dying while the record is ABSENT — which
// forkDaemon makes it on purpose right before it spawns — took "no owner" for "mine" and unlinked the
// successor's socket file. Negative control: against the pre-fix daemon the existsSync below fails.
test("acp daemon: a loser dying while the record is absent leaves its successor's socket alone", { skip: NO_UNIX_SOCKET }, async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-daemon-test-"))
  const recordFile = acpDaemonRecordPath(stateDir, SESSION)
  const socketPath = acpDaemonSocketPath(stateDir, SESSION)
  // Default reachability interval (30s): neither daemon may collect itself while the test runs.
  const first = await daemonAcpHost(options(stateDir))
  const loser = liveAcpDaemonRecord(stateDir, SESSION)!
  first.process.kill()
  unlinkSync(recordFile)
  const second = await daemonAcpHost(options(stateDir))
  const survivor = liveAcpDaemonRecord(stateDir, SESSION)!
  try {
    assert.equal(second.reattached, false)
    assert.notEqual(survivor.daemonPid, loser.daemonPid, "two daemons for one session, one socket path")

    unlinkSync(recordFile) // the window: a host about to fork has removed the record
    process.kill(loser.daemonPid, "SIGTERM")
    await waitForExit(loser.daemonPid, 5_000, "the loser")

    assert.ok(existsSync(socketPath), "the survivor's socket file outlived the loser's teardown")
    second.process.kill()
    assert.equal(await helloGeneration(socketPath), survivor.generation, "and a new connection reaches the survivor")
  } finally {
    for (const pid of [loser.daemonPid, survivor.daemonPid]) { try { process.kill(pid, "SIGTERM") } catch {} }
    await waitForExit(survivor.daemonPid, 5_000, "the survivor, at teardown")
  }
})

// AN ERROR NOBODY CAUGHT USED TO LEAVE NOTHING. The daemon has no stdio, so node's own answer (print a
// stack, exit 1) printed to nowhere: no breadcrumb, a record still naming the dead pid, and the agent
// left running under a parent that was gone. Negative control: without the daemon's two handlers there
// is no `.exit` file to read here, and the record is still on disk.
for (const [kind, reason, what] of [
  ["throw", "uncaught-exception", "an error nobody caught"],
  ["reject", "unhandled-rejection", "a rejection nobody handled"],
] as const) {
  test(`acp daemon: ${what} is recorded with its stack, and takes the agent and the record with it`, async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "acp-daemon-test-"))
    const { forked, crash } = await forkArmedToCrash(stateDir, (env) => daemonAcpHost(options(stateDir, { env })))
    const record = liveAcpDaemonRecord(stateDir, SESSION)!
    try {
      forked.process.kill()
      await delay(100)
      assert.ok(alive(record.daemonPid), "armed is not crashed: alive until the cue")

      crash(kind)

      await waitForExit(record.daemonPid, 5_000, "the crashed daemon")
      await waitForExit(record.childPid, 5_000, "its agent")
      const exit = JSON.parse(readFileSync(`${acpDaemonRecordPath(stateDir, SESSION)}.exit`, "utf8")) as { reason: string; detail?: string; generation: string }
      assert.equal(exit.reason, reason)
      assert.equal(exit.generation, record.generation, "keyed to the daemon that died")
      assert.match(exit.detail ?? "", /on cue[\s\S]*crash-on-cue\.mjs/u, "the message and where it was thrown")
      assert.equal(existsSync(acpDaemonRecordPath(stateDir, SESSION)), false, "it removed its own record, so the next open forks at once")
    } finally {
      await stopAcpDaemon(stateDir, SESSION)
    }
  })
}

type Attachment = Awaited<ReturnType<typeof daemonAcpHost>>

/** Every line an attachment's stdout carries, parsed, and a promise that settles when the attachment
 *  reports its connection gone (the bridge reads that as the agent's exit). */
function collect(attachment: Attachment): { frames: Array<Record<string, unknown>>; gone: Promise<void> } {
  const frames: Array<Record<string, unknown>> = []
  let buf = ""
  attachment.process.stdout!.on("data", (chunk: Buffer | string) => {
    buf += String(chunk)
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      if (line.trim()) frames.push(JSON.parse(line) as Record<string, unknown>)
    }
  })
  const gone = new Promise<void>((resolve) => attachment.process.on("exit", () => resolve()))
  return { frames, gone }
}

const send = (attachment: Attachment, frame: Record<string, unknown>): void => {
  attachment.process.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`)
}

const said = (frames: Array<Record<string, unknown>>): number[] =>
  frames.flatMap((f) => {
    const update = (f.params as { update?: { sessionUpdate?: string; content?: { text?: string } } } | undefined)?.update
    return f.method === "session/update" && update?.sessionUpdate === "agent_message_chunk" ? [Number(update.content?.text)] : []
  })

/** Block this thread without spinning: a runtime too busy to read its socket. */
const busy = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }

// WHAT THE AGENT SAYS WHILE A RUNTIME DETACHES REACHES THE NEXT ONE. The bridge detaches by ending its
// half of the socket, and with node's default `allowHalfOpen: false` the daemon's socket then fails every
// `write` ASYNCHRONOUSLY until its `close` arrives, and the first such write destroys it with whatever was
// still buffered for the client: lines neither delivered nor queued. On CI a tool call vanished from a
// turn adopted across a restart ("59 !== 60", acp-bridge.test.ts, 2026-11-30). Each detach here comes
// after 30ms of not reading, as from a runtime busy shutting down, so the daemon holds a backlog when the
// FIN lands and the agent is still talking. Without both of the relay's rules (daemon-relay.ts: let go at
// `end`, write only while `writable`), numbers went missing on 20 runs of 20 (macOS, 2026-11-30), and a
// client that read promptly caught it on 15 of 20. Either one alone passes (macOS and Linux, 2026-12-01).
test("acp daemon: every line the agent says while clients detach and reattach reaches one of them, once and in order", { skip: NO_UNIX_SOCKET }, async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-daemon-test-"))
  const COUNT = 15_000
  const heard: number[] = []
  // Every client's frames: the prompt's answer goes to whichever client holds the socket when it is said.
  const everyone: Array<Array<Record<string, unknown>>> = []
  try {
    let client = await daemonAcpHost(options(stateDir))
    let c = collect(client)
    everyone.push(c.frames)
    send(client, { id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } })
    send(client, { id: 2, method: "session/new", params: { cwd: stateDir, mcpServers: [] } })
    for (let i = 0; i < 200 && !c.frames.some((f) => f.id === 2); i++) await delay(10)
    const sessionId = (c.frames.find((f) => f.id === 2)?.result as { sessionId?: string } | undefined)?.sessionId
    assert.ok(sessionId, "the session opened")
    send(client, { id: 3, method: "session/prompt", params: { sessionId, prompt: [{ type: "text", text: `FLOOD${COUNT}` }] } })
    const answered = (): boolean => everyone.some((frames) => frames.some((f) => f.id === 3 && (f.result as { stopReason?: string } | undefined)?.stopReason !== undefined))
    // Detach and reattach over and over while the agent talks, each time the way the bridge's close()
    // does it: end our half, and read on until the daemon closes the rest. Each time the client first
    // stops reading as soon as the agent is talking to it, so the daemon still has lines to send when
    // the FIN lands: a flood that finished first would have nothing left to lose.
    for (let round = 0; round < 8 && !answered(); round++) {
      for (let i = 0; i < 500 && said(c.frames).length === 0 && !answered(); i++) await delay(2)
      busy(30)
      client.process.stdin!.end()
      await c.gone
      heard.push(...said(c.frames))
      client = await daemonAcpHost(options(stateDir))
      assert.equal(client.reattached, true)
      c = collect(client)
      everyone.push(c.frames)
    }
    for (let i = 0; i < 1_000 && !answered(); i++) await delay(10)
    assert.ok(answered(), "the prompt's answer reached a client")
    client.process.kill()
    heard.push(...said(c.frames))
    const reached = new Set(heard)
    const missing = Array.from({ length: COUNT }, (_, i) => i + 1).filter((n) => !reached.has(n))
    assert.deepEqual(missing.slice(0, 20), [], `${missing.length} of ${COUNT} lines reached no client`)
    assert.equal(heard.length, COUNT, "and none reached two")
    // Each client's lines, in the order the clients attached, are the agent's own order.
    const outOfOrder = heard.findIndex((n, i) => n !== i + 1)
    assert.equal(outOfOrder, -1, `line ${heard[outOfOrder]} arrived where line ${outOfOrder + 1} belonged`)
  } finally {
    await stopAcpDaemon(stateDir, SESSION)
  }
})
