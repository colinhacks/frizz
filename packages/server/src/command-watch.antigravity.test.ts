// MONITORS ON AN ANTIGRAVITY THREAD IN BYPASS (2026-12-10), end to end in one process: the wait a monitor
// exists for is a thread that rests on it, gives its agent back, and is brought back by what it printed.
//
// Everything is the production piece except the agent itself, which is the fake `agy` the bridge tests
// speak to (antigravity.fixtures/fake-agy.mjs, the dialect measured on agy 1.5.12), run inside the REAL
// detached ACP daemon:
//   - registration through the real router (`addOwnMonitor` / `addOwnCommandWatch`, what `frizzctl monitor
//     add` calls), against the real command-watch service and its real gate;
//   - the real tailer folding the transcript the real bridge writes;
//   - hibernation through the real sweep and the same Antigravity port context.ts gives it
//     (antigravityHibernationPort), which stops the daemon and its agent;
//   - the real scheduler (SOURCE 13) running the real script and check, and delivering through the same
//     function context.ts's `resume` calls for an Antigravity row (deliverAntigravityWake), which reopens
//     the agent and `session/resume`s the pinned session.
// What it does not drive: the HTTP/RPC transport between `frizzctl` and the router, and a live `agy`.
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { BoardSnapshot, Settings } from "@frizz/shared"
import { Bus } from "./bus.ts"
import { createCommandWatchService } from "./command-watch.ts"
import { antigravityHibernationPort, deliverAntigravityWake, type AppContext } from "./context.ts"
import { antigravityContractOptions, antigravityWorkerContract } from "./dispatch.ts"
import { createInteractionStore } from "./interaction-store.ts"
import { createRouter } from "./router.ts"
import { createScheduler } from "./scheduler.ts"
import Database from "./sqlite.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import { createTailer } from "./tailer.ts"
import { sweepHibernationOnce } from "./thread-hibernation.ts"
import type { BoardManager } from "./board.ts"
import type { Project } from "./project.ts"
import { daemonAcpHost, liveAcpDaemonRecord, liveAcpDaemonSessionIds, stopAcpDaemon } from "./backend/acp-host.ts"
import { createAntigravityBridge } from "./backend/antigravity-bridge.ts"
import { antigravityTranscriptPath, createAntigravityBackend } from "./backend/antigravity-transcript.ts"

const FAKE = fileURLToPath(new URL("./backend/antigravity.fixtures/fake-agy.mjs", import.meta.url))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

function harness() {
  const dir = mkdtempSync(join(tmpdir(), "agy-monitor-"))
  const projectDir = join(dir, "project")
  const stateDir = join(dir, "state")
  mkdirSync(projectDir, { recursive: true })
  mkdirSync(stateDir, { recursive: true })
  const log = join(dir, "agy-frames.jsonl")
  const project: Project = { dir: projectDir, id: "agy-mon", name: "test", label: "test", stateDir, cwdSlug: "agy-mon" }
  const storage = createStorage(join(dir, "ui.db"), "p")
  // The fake agent never signs off with a fence, so the reminder for that would ride every wake, and its
  // prose ("TASK") reads to the fake as its ASK script. This file is about monitors: switch it off.
  storage.setSetting("signoffNudge", "off")
  const asNode = <T extends { command: string; args: readonly string[] }>(o: T): T => ({ ...o, command: process.execPath, args: [FAKE, ...o.args] })
  const contracts: string[] = []
  const bridge = createAntigravityBridge({
    projectId: project.id,
    stateDir,
    interactions: createInteractionStore(new Database(":memory:"), { projectId: project.id }),
    env: { ...process.env, FAKE_AGY_LOG: log },
    bin: () => "/fake/bin/agy",
    host: (o) => daemonAcpHost(asNode(o)),
    // context.ts's contract, built from the mode the session opens on.
    contractFor: (_slug, sessionId, profile) => {
      const contract = antigravityWorkerContract(sessionId, projectDir, antigravityContractOptions(profile.permissionMode, {}, false))
      contracts.push(contract)
      return contract
    },
    flushMs: 20,
    quietMs: 150,
    initializeTimeoutMs: 5_000,
  })
  const tailer = createTailer({
    project, storage, bus: new Bus(), tailCache: null, onChange: () => {}, paneDead: () => false,
    backendFor: () => createAntigravityBackend({ stateDir }),
  })
  // The real gate, kept off this machine's own Claude Code settings (they decide only a Claude row).
  const commandWatches = createCommandWatchService({
    cwd: projectDir, env: () => process.env, monitorBatchMs: 50, monitorOutputDir: join(stateDir, "monitors"),
    gate: { home: join(dir, "home"), env: {}, managedPaths: [], managedPreferencePaths: [] },
  })
  // The scheduler's clock follows real time — the script prints in real time — and the test moves it
  // forward past a check's cadence and the gate's re-check.
  const clock = { offset: 0, now() { return Date.now() + this.offset } }
  const delivered: { slug: string; message: string }[] = []
  const logs: string[] = []
  const failures: string[] = []
  const scheduler = createScheduler({
    storage, tailer, now: () => clock.now(), log: (m) => { logs.push(m) }, wakeQuietWindowMs: 0,
    fetchPr: async () => undefined, fetchGithubReview: async () => [], commandWatches,
    // context.ts's `resume` for an Antigravity row, minus the token it appends for the delivery ledger.
    resume: async (slug, message, deliveryId) => {
      const row = storage.getSession(slug)
      if (row?.backend !== "antigravity") throw new Error(`${slug} is not an Antigravity row`)
      delivered.push({ slug, message })
      try {
        await deliverAntigravityWake({ bridge, storage, cwd: projectDir, row, slug, deliveryMessage: message, deliveryId: deliveryId ?? "d" })
      } catch (err) {
        failures.push((err as Error).message)
        throw err
      }
    },
  })
  const threads: BoardSnapshot["threads"] = []
  const snapshot = (): BoardSnapshot => ({ projectDir, projectName: "test", projectLabel: "test", threads, errors: [], warnings: [] })
  const board = {
    snapshot: async () => snapshot(), currentSeq: () => 0, deltasSince: () => null,
    snapshotState: async () => ({ board: ({}) as never, seq: 0 }),
    rebuild: async () => snapshot(), refresh: () => snapshot(), start: async () => {}, stop: async () => {},
  } as unknown as BoardManager
  const ctx = {
    project, storage, board, tailer, commandWatches, scheduler, antigravityBridge: bridge,
    getSettings: () => ({ permissionMode: "auto" }) as unknown as Settings,
  } as unknown as AppContext
  const router = createRouter(ctx)
  const frames = (): any[] => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [])

  /** A thread as dispatch.ts makes one: the agent first, then the row with its pinned session. */
  async function dispatch(slug: string, permissionMode: SessionRow["permission_mode"]) {
    const sessionId = `sid-${slug}`
    const spawned = await bridge.spawnDispatch({ threadSlug: slug, sessionId, cwd: projectDir, permissionMode: permissionMode as never, prompt: "ECHO ready", userText: "go" })
    storage.upsertSession({
      slug, session_id: sessionId, thread_name: `frizz-${slug}`, spawned_at: new Date().toISOString(), last_read_at: null,
      unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0, title_locked: 0, title: slug, state: "open",
      meta: null, seen_at: null, transcript_id: null, model: "antigravity:", effort: null, permission_mode: permissionMode,
    })
    storage.setBackend(slug, "antigravity")
    storage.setAgentSession(slug, spawned.agySessionId)
    threads.push({ id: slug, kind: "session" } as never)
    await until(`${slug}'s first turn to end`, () => bridge.turnLiveness(slug, sessionId)?.turnActive !== true)
    return { sessionId, agySessionId: spawned.agySessionId }
  }

  async function until(what: string, check: () => boolean, timeoutMs = 10_000): Promise<void> {
    const t0 = Date.now()
    while (!check()) {
      // The failure signal ends the wait at once: a delivery that threw will not succeed by waiting.
      if (failures.length) throw new Error(`waiting for ${what}, a delivery failed: ${failures.join("; ")}`)
      if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`)
      await sleep(20)
    }
  }

  async function close() {
    await scheduler.stop()
    await bridge.shutdown()
    for (const sessionId of liveAcpDaemonSessionIds(stateDir)) await stopAcpDaemon(stateDir, sessionId)
    for (const w of storage.listCommandWatches("agy")) if (w.pid) try { process.kill(-w.pid, "SIGKILL") } catch {}
    tailer.stop()
    storage.close()
    rmSync(dir, { recursive: true, force: true })
  }

  return { logs, dir, projectDir, stateDir, storage, bridge, tailer, scheduler, router, clock, delivered, contracts, frames, dispatch, until, close }
}

test("a hibernated Antigravity thread in Bypass is woken by its monitor's line and by its check passing", async () => {
  const h = harness()
  try {
    const { sessionId, agySessionId } = await h.dispatch("agy", "bypassPermissions")
    // The contract its session was created with teaches monitors, because it opened in Bypass.
    assert.match(h.contracts[0]!, /`frizzctl monitor add "<check that exits 0 once it holds>"/)

    // REGISTER, the way `frizzctl monitor add` does: a persistent script and a polling check.
    const go = join(h.dir, "deploy-finished")
    const ready = join(h.dir, "release-served")
    const monitor = await h.router.addOwnMonitor.handler({ input: {
      slug: "agy", command: `while [ ! -f '${go}' ]; do sleep 0.1; done; echo 'deploy finished on prod'; exec sleep 600`,
      description: "Deploy to prod", for: "1h",
    } })
    assert.equal(monitor.refused, undefined, monitor.refused)
    assert.equal(monitor.running, true)
    const check = await h.router.addOwnCommandWatch.handler({ input: { slug: "agy", command: `test -f '${ready}'`, description: "Release served", every: "1m", for: "1h" } })
    assert.equal(check.refused, undefined, check.refused)
    assert.equal(check.passed, false, "the condition does not hold yet, so the check is armed")
    const monitorPid = h.storage.getCommandWatch(monitor.id!)!.pid!
    assert.ok(alive(monitorPid))

    // HIBERNATE through the real sweep, on what the real tailer folded from the bridge's transcript.
    h.tailer.tick()
    assert.equal(h.tailer.get("agy")?.turn, "idle")
    const agentPid = liveAcpDaemonRecord(h.stateDir, sessionId)!.childPid
    const swept = sweepHibernationOnce({
      backends: { claude: null, antigravity: antigravityHibernationPort({ stateDir: h.stateDir, cwd: h.stateDir, bridge: h.bridge, storage: h.storage }) },
      rows: () => h.storage.allSessions(), telemetry: (slug) => h.tailer.get(slug),
      pendingInteractions: () => 0, idleMs: 0, minDaemonAgeMs: 0,
    })
    assert.deepEqual(swept.hibernated.map((x) => x.slug), ["agy"], `blocked: ${JSON.stringify(swept.blocked)}`)
    await h.until("the agent and its daemon to stop", () => liveAcpDaemonRecord(h.stateDir, sessionId) === null && !alive(agentPid))
    assert.ok(alive(monitorPid), "the server runs the script, so hibernating the thread leaves it running")
    const promptsBefore = h.frames().filter((f) => f.method === "session/prompt").length

    // (a) THE MONITOR PRINTS A LINE.
    writeFileSync(go, "")
    await h.until("the monitor's event", () => h.storage.getCommandWatch(monitor.id!)!.events >= 1)
    await h.scheduler.tick()
    await h.until("the wake to reach the agent", () => h.frames().filter((f) => f.method === "session/prompt").length > promptsBefore)
    const resumed = h.frames().filter((f) => f.method === "session/resume")
    assert.equal(resumed.at(-1)?.params.sessionId, agySessionId, "the reopened agent resumed the pinned session")
    assert.equal(h.frames().filter((f) => f.method === "session/new").length, 1, "no fresh session: the conversation came back")
    const first = h.frames().filter((f) => f.method === "session/prompt").at(-1)!.params.prompt.map((p: { text: string }) => p.text).join("")
    assert.match(first, /deploy finished on prod/)
    assert.match(first, new RegExp(monitor.id!))
    assert.ok(liveAcpDaemonRecord(h.stateDir, sessionId), "the wake reopened the thread's agent")
    assert.ok(alive(monitorPid), "and the script is still the same process")
    assert.equal(h.delivered.every((d) => d.slug === "agy"), true)

    // HIBERNATE AGAIN, then (b) THE CHECK PASSES.
    await h.until("the woken turn to end", () => h.bridge.turnLiveness("agy", sessionId)?.turnActive !== true)
    h.tailer.tick()
    const again = sweepHibernationOnce({
      backends: { claude: null, antigravity: antigravityHibernationPort({ stateDir: h.stateDir, cwd: h.stateDir, bridge: h.bridge, storage: h.storage }) },
      rows: () => h.storage.allSessions(), telemetry: (slug) => h.tailer.get(slug),
      pendingInteractions: () => 0, idleMs: 0, minDaemonAgeMs: 0,
    })
    assert.deepEqual(again.hibernated.map((x) => x.slug), ["agy"], `blocked: ${JSON.stringify(again.blocked)}`)
    await h.until("the agent to stop again", () => liveAcpDaemonRecord(h.stateDir, sessionId) === null)
    const promptsMid = h.frames().filter((f) => f.method === "session/prompt").length
    writeFileSync(ready, "")
    h.clock.offset += 61_000 // past the check's 1m cadence
    await h.scheduler.tick()
    await h.until("the check to pass", () => h.storage.getCommandWatch(check.id!)!.state === "passed")
    await h.scheduler.tick()
    await h.until("the pass to reach the agent", () => h.frames().filter((f) => f.method === "session/prompt").length > promptsMid)
    const second = h.frames().filter((f) => f.method === "session/prompt").at(-1)!.params.prompt.map((p: { text: string }) => p.text).join("")
    assert.match(second, new RegExp(check.id!))
    assert.match(second, /test -f/)
    assert.equal(h.frames().filter((f) => f.method === "session/resume").at(-1)?.params.sessionId, agySessionId)
    assert.equal(h.storage.getCommandWatch(monitor.id!)!.state, "armed", "the monitor is still armed")
    assert.ok(alive(monitorPid), "and still running")
  } finally { await h.close() }
})

test("an Antigravity thread outside Bypass is refused a monitor, and one leaving Bypass loses its monitor", async () => {
  const h = harness()
  try {
    // NEGATIVE CONTROL: the same registration on a thread in `default` is refused and stores nothing, and
    // its contract never taught it.
    await h.dispatch("plain", "default")
    assert.doesNotMatch(h.contracts[0]!, /frizzctl monitor|monitors:/)
    const refused = await h.router.addOwnMonitor.handler({ input: { slug: "plain", command: "echo hi; sleep 600", description: "Greetings", for: "1h" } })
    assert.match(refused.refused ?? "", /^Frizz will not run a persistent monitor for this thread: this thread runs in `default` permission mode/)
    const refusedCheck = await h.router.addOwnCommandWatch.handler({ input: { slug: "plain", command: "true", every: "1m", for: "1h" } })
    assert.match(refusedCheck.refused ?? "", /bypassPermissions/)
    assert.deepEqual(h.storage.listCommandWatches("plain"), [])

    // A Bypass thread's monitor, cancelled when the human moves the thread to `auto` (the shell is
    // sandboxed there, and the server would be running a command outside it).
    await h.dispatch("agy", "bypassPermissions")
    const monitor = await h.router.addOwnMonitor.handler({ input: { slug: "agy", command: "exec sleep 600", description: "Waiting", for: "1h" } })
    assert.equal(monitor.running, true, monitor.refused)
    const pid = h.storage.getCommandWatch(monitor.id!)!.pid!
    await h.router.setThreadPermission.handler({ input: { slug: "agy", permissionMode: "auto" } })
    h.clock.offset += 61_000 // past the running monitor's gate re-check
    h.tailer.tick() // the server's tailer runs all along; the wake waits for it to read the thread as resting
    await h.scheduler.tick()
    assert.equal(h.storage.getCommandWatch(monitor.id!)!.state, "cancelled")
    await h.until("the script to be killed", () => !alive(pid))
    // The cancellation's wake goes out on a later pass.
    const isTold = (d: { slug: string; message: string }) => d.slug === "agy" && d.message.includes(monitor.id!)
    for (let i = 0; i < 50 && !h.delivered.some(isTold); i++) { await h.scheduler.tick(); await sleep(50) }
    const told = h.delivered.find(isTold)
    assert.ok(told, `the worker is told: ${h.logs.join("\n")}`)
    assert.match(told.message, /`auto` permission mode/)
  } finally { await h.close() }
})
