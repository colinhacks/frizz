// The agent host: one process for every thread's agent. Driven against the REAL host over real sockets, with
// the stand-in `claude` and ACP agent. What is pinned here is what a process a thread used to give for free:
// ending one ends one, an error in one ends one, a new build runs new code, and a dead host reads as dead.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
// @ts-expect-error plain .mjs with no types
import { DAEMON_BUILD_OPTIONS } from "../../../../scripts/lib/package-build.mjs"
import { daemonAcpHost, liveAcpDaemonRecord, stopAcpDaemon } from "./acp-host.ts"
import type { AgentHostOptions } from "./agent-host.ts"
import type { BrokerRecord } from "./claude-agent-broker.ts"
import { connectClaudeBroker } from "./claude-broker-client.ts"
import { readClaudeBrokerExit } from "./claude-broker-diagnostics.ts"
import { claudeBrokerRecordPath, forkBroker, killBroker, liveBrokerRecord } from "./claude-broker-host.ts"
import { forkArmedToCrash } from "./daemon.fixtures/crash-on-cue.ts"
import { enumerateProcs } from "../orphan-reaper.ts"

const FAKE_CLAUDE = fileURLToPath(new URL("./claude-agent-sdk.fixtures/fake-claude-cli.mjs", import.meta.url))
const FAKE_ACP = fileURLToPath(new URL("./acp.fixtures/fake-acp-agent.mjs", import.meta.url))
const POSIX = process.platform === "win32" && "a signal runs no handler on Windows"

// A server started from an agent's shell carries that agent's mark, and so would every host it starts. The orphan
// reaper ends whatever carries the mark of a thread whose agent is gone.
process.env.FRIZZ_THREAD = "started-the-server"
// …and so does every key it was started with, which a later server may no longer have.
process.env.ARBITRARY_SECRET = "the-first-server's"

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
async function until(what: string, holds: () => boolean, withinMs = 15_000): Promise<void> {
  const deadline = Date.now() + withinMs
  while (!holds()) {
    if (Date.now() > deadline) assert.fail(`${what}: not within ${withinMs}ms`)
    await delay(20)
  }
}

/** A project's state directory, with threads to start in it and everything ended after the test. */
function project(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agent-host-")))
  const claudes: string[] = [], acps: string[] = []
  t.after(async () => {
    for (const id of claudes) killBroker(dir, id)
    await Promise.all(acps.map((id) => stopAcpDaemon(dir, id)))
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  })
  return {
    dir,
    record: (id: string) => liveBrokerRecord(claudeBrokerRecordPath(dir, id)),
    async claude(options: { id?: string; name?: string; env?: NodeJS.ProcessEnv; host?: AgentHostOptions } = {}): Promise<BrokerRecord> {
      const { id = randomUUID(), name = "basic", env = process.env, host } = options
      const executablePath = join(dir, `fake-claude--${name}.mjs`)
      if (!existsSync(executablePath)) { copyFileSync(FAKE_CLAUDE, executablePath); chmodSync(executablePath, 0o700) }
      claudes.push(id)
      return await forkBroker({ stateDir: dir, cwd: dir, sessionId: id, executablePath, env: { PATH: env.PATH ?? "", HOME: env.HOME ?? "", FRIZZ_FAKE_CLAUDE_SCENARIO: "basic" }, ...(host ? { host } : {}) })
    },
    async acp(id: string) {
      acps.push(id)
      const attachment = await daemonAcpHost({ stateDir: dir, threadSlug: id, sessionId: id, command: process.execPath, args: [FAKE_ACP], cwd: dir, env: process.env })
      attachment.process.kill() // detach
      return liveAcpDaemonRecord(dir, id)!
    },
  }
}

/** Does the thread still take a message and answer it? */
async function answers(record: BrokerRecord): Promise<boolean> {
  let result = false
  const client = connectClaudeBroker(record.socketPath, { onEvent: (event) => { if (event.kind === "result") result = true } })
  try {
    await client.deliverInput({ id: randomUUID(), text: "still there?" }, { acknowledged: true, timeoutMs: 5_000 })
    await until("an answer", () => result, 5_000)
    return true
  } catch { return false } finally { client.close() }
}

test("every thread's agent runs under one process, ending one ends one, and the process goes once it is empty", { timeout: 60_000 }, async (t) => {
  const p = project(t)
  const claudes = await Promise.all([p.claude(), p.claude(), p.claude()])
  const agents = [await p.acp("s1"), await p.acp("s2")]
  const records = [...claudes, ...agents]
  const host = claudes[0].hostPid!
  assert.deepEqual(records.map((r) => r.hostPid), records.map(() => host), "one host, whichever agent and however many asked at once")
  assert.equal(new Set(records.map((r) => r.daemonPid)).size, 5, "and an agent of its own for each thread")
  if (process.platform !== "win32") {
    const running = (await enumerateProcs()).find((proc) => proc.pid === host)
    assert.ok(running, "the host is running")
    assert.equal(running.slug, null, "and belongs to no thread, whichever shell the server was started from")
    // `kill 0` in one thread, which any script an agent or an MCP server runs may say, reaches its own group.
    const group = (pid: number): number => Number(execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }))
    const groups = [host, ...records.map((r) => r.daemonPid)].map(group)
    assert.equal(new Set(groups).size, groups.length, `the host and every agent in a process group of its own: ${groups}`)
  }
  const environments = readFileSync(join(p.dir, "capture.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.kind === "startup").map((r) => r.environment)
  assert.equal(environments.length, 3)
  assert.ok(environments.every((e) => e.pathPresent && !e.arbitrarySecretPresent), "an agent gets the environment its own start brought, and none of the host's")

  assert.equal(killBroker(p.dir, claudes[0].sessionId), true)
  await stopAcpDaemon(p.dir, "s1")
  await until("the two stopped agents to go", () => !alive(claudes[0].daemonPid) && !alive(agents[0].daemonPid))
  if (process.platform !== "win32") {
    await until("the reason in the stopped thread's own log", () => readClaudeBrokerExit(p.dir, claudes[0].sessionId, claudes[0].generation) !== null)
    assert.equal(readClaudeBrokerExit(p.dir, claudes[0].sessionId, claudes[0].generation)!.exit.reason, "signal-SIGTERM")
  }
  assert.ok(await answers(claudes[1]), "the thread beside it still answers")
  assert.ok(liveAcpDaemonRecord(p.dir, "s2"), "and the other agent still runs")

  for (const r of claudes.slice(1)) killBroker(p.dir, r.sessionId)
  await stopAcpDaemon(p.dir, "s2")
  await until("the empty host to exit", () => !alive(host), 20_000)
})

for (const kind of ["throw", "reject"] as const) {
  test(`an error nobody caught (${kind}) ends the thread it came from and no other`, { timeout: 60_000 }, async (t) => {
    const p = project(t)
    const { forked: [failing, other], crash } = await forkArmedToCrash(p.dir, async (env) => [
      await p.claude({ name: "doomed", env }), await p.claude({ env }),
    ], { in: "session", marker: "fake-claude--doomed" })
    assert.equal(failing.hostPid, other.hostPid)

    crash(kind)

    await until("the failing thread to end", () => !alive(failing.daemonPid))
    await until("its record to go", () => p.record(failing.sessionId) === null)
    const { exit } = readClaudeBrokerExit(p.dir, failing.sessionId, failing.generation)!
    assert.equal(exit.reason, kind === "throw" ? "uncaught-exception" : "unhandled-rejection")
    assert.match(exit.detail ?? "", /on cue[\s\S]*crash-on-cue\.mjs/u, "the message and where it was thrown")
    assert.ok(alive(other.hostPid!))
    assert.ok(await answers(other), "the thread beside it still answers")
  })
}

test("an error that belongs to no thread ends none", { timeout: 60_000 }, async (t) => {
  const p = project(t)
  const { forked: record, crash } = await forkArmedToCrash(p.dir, (env) => p.claude({ env }))
  crash("throw")
  await delay(300)
  assert.ok(await answers(record))
})

test("a host killed outright: its threads read as gone at once, their agents end with it, and the next message starts afresh", { timeout: 60_000 }, async (t) => {
  const p = project(t)
  const [one, two] = [await p.claude(), await p.claude()]
  process.kill(one.hostPid!, "SIGKILL")
  await until("the host to go", () => !alive(one.hostPid!))
  assert.equal(p.record(one.sessionId), null)
  assert.equal(p.record(two.sessionId), null)
  await until("the agents it left", () => !alive(one.daemonPid) && !alive(two.daemonPid))

  const again = await p.claude({ id: one.sessionId })
  assert.notEqual(again.hostPid, one.hostPid)
  assert.ok(await answers(again))
})

test("a host asked to end says so in every thread's log and leaves no record behind", { timeout: 60_000, skip: POSIX }, async (t) => {
  const p = project(t)
  const [one, two] = [await p.claude(), await p.claude()]
  process.kill(one.hostPid!, "SIGTERM")
  await until("everything to go", () => [one.hostPid!, one.daemonPid, two.daemonPid].every((pid) => !alive(pid)))
  for (const record of [one, two]) {
    assert.equal(existsSync(claudeBrokerRecordPath(p.dir, record.sessionId)), false)
    assert.equal(readClaudeBrokerExit(p.dir, record.sessionId, record.generation)?.exit.reason, "signal-SIGTERM")
  }
})

test("a thread started again while its last run is there replaces it: one agent on one conversation", { timeout: 60_000 }, async (t) => {
  const p = project(t)
  const first = await p.claude()
  const second = await p.claude({ id: first.sessionId })
  assert.ok(!alive(first.daemonPid), "the first agent was gone before the second started")
  assert.equal(p.record(first.sessionId)?.generation, second.generation, "and its closing left the second's record alone")
  assert.ok(await answers(second))
})

test("one thread started twice at once over a running one ends up with one agent", { timeout: 60_000 }, async (t) => {
  const p = project(t)
  const id = randomUUID()
  const first = await p.claude({ id })
  const both = await Promise.allSettled([p.claude({ id }), p.claude({ id })])
  const started = [first, ...both.flatMap((r) => r.status === "fulfilled" ? [r.value] : [])]
  await until("all but one to go", () => started.filter((r) => alive(r.daemonPid)).length === 1)
  assert.equal(started.find((r) => alive(r.daemonPid))!.daemonPid, p.record(id)?.daemonPid, "and it is the one the record names")
})

test("a host that stops answering is left alone, and the next thread starts beside it", { timeout: 60_000, skip: POSIX }, async (t) => {
  const p = project(t)
  const stuck = await p.claude()
  process.kill(stuck.hostPid!, "SIGSTOP")
  const late = randomUUID()
  try {
    await assert.rejects(p.claude({ id: late, host: { timeoutMs: 400 } }), /did not answer in time/u)
    const beside = await p.claude({ id: late })
    assert.notEqual(beside.hostPid, stuck.hostPid)
    process.kill(stuck.hostPid!, "SIGCONT")
    assert.ok(await answers(stuck), "it carries on with its own thread once it can")
    await delay(300)
    assert.equal(p.record(late)?.generation, beside.generation, "and never starts the one it was too late for")
    assert.ok(await answers(beside))
  } finally { process.kill(stuck.hostPid!, "SIGCONT") }
})

/** The bundled file, as a release ships it. A test that starts one has a host of its own. */
async function bundledHost(dir: string): Promise<string> {
  const entry = join(dir, "agent-host-daemon.js")
  await build({ ...DAEMON_BUILD_OPTIONS, entryPoints: [fileURLToPath(new URL("./agent-host-daemon.ts", import.meta.url))], outfile: entry })
  return entry
}

// A logout leaves the host running with no DNS and no keychain. Each host's probe here fails once the file
// named for the login session it belongs to is there; macOS's own needs a Mac, and a logout.
test("a host whose login session is gone keeps its threads, and the next ones start in a new host", { timeout: 60_000, skip: POSIX }, async (t) => {
  const p = project(t)
  const entry = await bundledHost(p.dir)
  const hosts = new Set<number>()
  t.after(() => { for (const pid of hosts) { try { process.kill(pid, "SIGTERM") } catch {} } })
  const loggedOut = join(p.dir, "logged-out"), serverLoggedOut = join(p.dir, "server-logged-out")
  const start = async (session: string, id?: string) => {
    const ended = `${loggedOut}-${session}`
    const record = await p.claude({ id, host: { entry, loginProbe: { server: ["/bin/sh", "-c", `test ! -e '${serverLoggedOut}'`], host: ["/bin/sh", "-c", `test ! -e '${ended}'`] } } })
    hosts.add(record.hostPid!)
    return record
  }
  const before = await start("first")
  assert.equal((await start("first")).hostPid, before.hostPid, "one host while the session lasts")

  appendFileSync(`${loggedOut}-first`, "")
  appendFileSync(serverLoggedOut, "")
  assert.equal((await start("first")).hostPid, before.hostPid, "a server that is cut off too would only start another like it")

  rmSync(serverLoggedOut)
  // As a server waking its threads does: a few milliseconds apart, so some reach the old host as it lets go.
  const many = await Promise.all(Array.from({ length: 24 }, async (_, i) => { await delay(i / 4); return start("second") }))
  const host = many[0].hostPid
  assert.notEqual(host, before.hostPid)
  assert.ok(many.every((r) => r.hostPid === host), "one new host, however many asked at once, and none of them refused")

  appendFileSync(`${loggedOut}-second`, "")
  const again = randomUUID()
  const twice = await Promise.allSettled([start("third", again), start("third", again)])
  const started = twice.flatMap((r) => r.status === "fulfilled" ? [r.value] : [])
  await until("one agent for the thread started twice", () => started.filter((r) => alive(r.daemonPid)).length === 1)
  assert.ok(await answers(before), "and the old host's threads carry on")

  assert.equal(killBroker(p.dir, before.sessionId), true)
  const moved = await start("third", before.sessionId)
  assert.equal(moved.hostPid, started[0].hostPid, "a thread that slept there wakes in the new one")
  assert.ok(await answers(moved))
})

// An update is a new file, and the threads running under the old one carry on there.
test("another build of Frizz starts a host of its own, and the old one keeps its threads", { timeout: 60_000 }, async (t) => {
  const p = project(t)
  const entry = await bundledHost(p.dir)
  const before = await p.claude({ host: { entry } })
  const beside = await p.claude({ host: { entry } })
  assert.equal(beside.hostPid, before.hostPid, "the same build shares")
  appendFileSync(entry, "\n// the next release\n")
  const after = await p.claude({ host: { entry } })
  t.after(() => { for (const pid of [before.hostPid!, after.hostPid!]) { try { process.kill(pid, "SIGTERM") } catch {} } })
  assert.notEqual(after.hostPid, before.hostPid)
  assert.ok(await answers(before))
  assert.ok(await answers(after))
  assert.match(readFileSync(entry, "utf8"), /the next release/u)
})
