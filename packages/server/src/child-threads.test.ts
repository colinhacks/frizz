import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { boardQueuedThread, childHeldOnHuman, childThreadFooter, sectionOf, type BoardSnapshot, type DispatchInput, type ThreadMessageSender, type ThreadView } from "@frizz/shared"
import type { AuditRecord } from "./audit.ts"
import { createAntigravityBackend, antigravityTranscriptPath } from "./backend/antigravity-transcript.ts"
import { createClaudeBackend } from "./backend/claude.ts"
import { createCodexBackend } from "./backend/codex.ts"
import { createOpencodeBackend, opencodeTranscriptPath } from "./backend/opencode-transcript.ts"
import type { AgentBackend } from "./backend/types.ts"
import { createBoard, deriveChildHandoff, liftParentsOfHeldChildren, type BoardManager } from "./board.ts"
import { Bus, Emitter } from "./bus.ts"
import { liveChildThreads } from "./child-threads.ts"
import type { AppContext } from "./context.ts"
import type { DispatchOptions } from "./dispatch.ts"
import type { Project } from "./project.ts"
import { parentTimeline, syncQuestionFences } from "./question-fences.ts"
import { createRouter } from "./router.ts"
import { createLimitWallBook, createScheduler } from "./scheduler.ts"
import { createStorage, type SessionRow, type Storage } from "./storage.ts"
import { createTailer, type SessionTelemetry, type Tailer } from "./tailer.ts"
import { buildWorkerPrompt } from "./workerPrompt.ts"

// CHILD THREADS (Settings.childThreads, 2026-11-04): a thread spawned with `frizzctl spawn-child` reports to
// the thread that spawned it. Each rule is pinned at the level it lives — the queue verdict in the board,
// the liveness a `threads:` park reads, the spawn in the router, the refusal at the fence — and one case
// runs the real board and the real scheduler together, because the seam between the board's verdict and
// the scheduler's delivery is where this feature could quietly do nothing.

const T0 = "2026-11-04T10:00:00.000Z"
const T1 = "2026-11-04T10:05:00.000Z"
const T2 = "2026-11-04T10:20:00.000Z"

function row(slug: string, over: Partial<SessionRow> = {}): SessionRow {
  return {
    slug, session_id: `sid-${slug}`, thread_name: `frizz-${slug}`, spawned_at: T0, last_read_at: null,
    unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0, title: slug,
    state: "open", meta: null, seen_at: null, transcript_id: null, ...over,
  }
}

function tele(over: Partial<SessionTelemetry> = {}): SessionTelemetry {
  return { turn: "idle", permPrompt: false, subAgents: [], bgShells: [], pendingQuestion: false, ...over }
}

function tailerOf(map: Map<string, SessionTelemetry>): Tailer {
  return {
    get: (slug: string) => map.get(slug),
    foreignIds: () => [], subAgent: () => undefined, forget: () => {}, start: () => {}, stop: () => {}, tick: () => {},
  } as unknown as Tailer
}

function sandbox(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "frizz-child-threads-"))
  const storage = createStorage(join(dir, "ui.db"), "p")
  t.after(() => {
    storage.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const project: Project = { dir, id: "p", name: "fixture", label: "fixture", stateDir: dir, cwdSlug: "fixture" }
  return { dir, storage, project }
}

test("a child's rest that would have queued is its parent's; approvals, asks, secrets, sign-in failures and network blocks stay with the human", () => {
  const base = {
    parentSlug: "parent", queuesForParent: true, runtime: "turn-idle" as const, actionableInteraction: false,
    pendingAsk: false, authFault: false, networkBlock: false, secretStanding: false,
  }
  assert.equal(deriveChildHandoff(base), true)
  assert.equal(deriveChildHandoff({ ...base, parentSlug: undefined }), false, "an orphan, or no child at all, queues as any thread does")
  assert.equal(deriveChildHandoff({ ...base, queuesForParent: false }), false, "a quiet park tells nobody anything")
  for (const gate of [
    { runtime: "perm-prompt" as const }, { actionableInteraction: true }, { pendingAsk: true }, { authFault: true }, { networkBlock: true }, { secretStanding: true },
  ]) assert.equal(deriveChildHandoff({ ...base, ...gate }), false, JSON.stringify(gate))
})

test("a parent waits on a child until its latest rest is reported, and while a reported limit pause has auto-resume armed", () => {
  const nowMs = Date.parse(T2)
  const resetAt = "2026-11-04T12:00:00.000Z"
  const children = [
    row("working"),
    row("parked"),
    row("reported", { child_reported_at: T1 }),
    row("rested-again", { child_reported_at: T1 }),
    row("archived", { state: "archived", archived: 1 }),
    row("claude-limited", { backend: "claude", child_reported_at: T1 }),
    row("codex-limited", { backend: "codex", child_reported_at: T1 }),
    row("opencode-limited", { backend: "opencode", child_reported_at: T1 }),
    row("agy-armed", { backend: "antigravity", child_reported_at: T1 }),
    row("agy-unarmed", { backend: "antigravity", child_reported_at: T1 }),
    row("agy-stopped", { backend: "antigravity", exited: 1, child_reported_at: T1 }),
    row("stale-limited", { backend: "claude", child_reported_at: T1 }),
    row("archived-limited", { backend: "claude", state: "archived", archived: 1, child_reported_at: T1 }),
  ]
  const map = new Map<string, SessionTelemetry>([
    ["working", tele({ turn: "in-flight", lastAssistantAt: T1 })],
    ["parked", tele({ lastAssistantAt: T1 })],
    ["reported", tele({ lastAssistantAt: T1 })],
    ["rested-again", tele({ lastAssistantAt: T2 })],
    ["archived", tele({ lastAssistantAt: T1 })],
    ["claude-limited", tele({ lastAssistantAt: T1, limitFault: { window: "session", at: T1, resetClock: { hour: 12, minute: 0, timeZone: "UTC" } } })],
    ["codex-limited", tele({ lastAssistantAt: T1, limitFault: { window: "unknown", at: T1, codex: "usage" } })],
    ["opencode-limited", tele({ lastAssistantAt: T1, limitFault: { window: "weekly", at: T1, resetAt } })],
    ["agy-armed", tele({ lastAssistantAt: T1, limitFault: { window: "unknown", at: T1, resetAt } })],
    ["agy-unarmed", tele({ lastAssistantAt: T1, limitFault: { window: "unknown", at: T1 } })],
    ["agy-stopped", tele({ lastAssistantAt: T1, limitFault: { window: "unknown", at: T1, resetAt } })],
    ["stale-limited", tele({ lastAssistantAt: T1, limitFault: { window: "session", at: "2026-10-01T00:00:00.000Z" } })],
    ["archived-limited", tele({ lastAssistantAt: T1, limitFault: { window: "session", at: T1 } })],
  ])
  assert.deepEqual(
    [...liveChildThreads(children, (slug) => map.get(slug), nowMs)].sort(),
    ["agy-armed", "claude-limited", "codex-limited", "opencode-limited", "parked", "rested-again", "working"],
  )
})

test("a child's done reaches its parent once, through the board's own verdict, and never enters the human's queue", async (t) => {
  const { storage, project } = sandbox(t)
  storage.upsertSession(row("parent"))
  storage.upsertSession(row("child"))
  storage.setParentSlug("child", "parent")
  const map = new Map<string, SessionTelemetry>([
    ["parent", tele({ turn: "in-flight", lastUserAt: T0 })],
    ["child", tele({ lastUserAt: T0, lastAssistantAt: T1, lastFence: { kind: "done", body: "- Fixed the resolver.", hints: [] } })],
  ])
  const tailer = tailerOf(map)
  const board: BoardManager = createBoard(project, storage, new Bus(), tailer, "boot")
  const viewOf = async (slug: string) => (await board.rebuild()).threads.find((v) => v.id === slug)!

  const child = await viewOf("child")
  assert.equal(child.parentSlug, "parent")
  assert.equal(child.needsYou, false, "a child handing off is out of the queue")
  assert.equal(child.handoffToParent, true)
  assert.equal(child.handoffRestAt, T1)

  const delivered: { from: ThreadMessageSender; to: string; message: string }[] = []
  const corrected: string[] = []
  const scheduler = createScheduler({
    storage, tailer, resume: (slug) => void corrected.push(slug), log: () => {}, wakeQuietWindowMs: 0,
    now: () => Date.parse(T2),
    boardThreads: async () => (await board.rebuild()).threads,
    lastAssistantText: () => "Fixed the resolver; `npm test` green.",
    deliverToThread: async (sent) => void delivered.push(sent),
  })
  await scheduler.tick()
  assert.equal(delivered.length, 1)
  assert.equal(delivered[0]!.to, "parent")
  assert.equal(delivered[0]!.from.slug, "child")
  assert.match(delivered[0]!.message, /came to rest: it signed off as done/)
  assert.match(delivered[0]!.message, /Fixed the resolver; `npm test` green\./)
  assert.equal(storage.getSession("child")!.child_reported_at, T1, "the reported rest is remembered on the row")

  await scheduler.tick()
  assert.equal(delivered.length, 1, "the same rest is never reported twice")

  // A later rest is a new handoff.
  map.set("child", tele({ lastUserAt: T1, lastAssistantAt: T2, lastFence: { kind: "awaiting", body: "Which name should the flag take?", hints: [{ kind: "status", value: "needs_input" }] } }))
  await scheduler.tick()
  assert.equal(delivered.length, 2, "a child's needs_input names its parent, so it is a handoff and not a fence to correct")
  assert.match(delivered[1]!.message, /it is waiting on you/)
  assert.deepEqual(corrected, [], "nothing was sent back to the child")
  await scheduler.stop()
})

// A child never keeps a sign-off file, but a thread adopted as one may. Its parent gets what the child told it at
// this rest, and the sign-off the human was reading.
test("an adopted child hands over what it said and its sign-off file", async (t) => {
  const { storage, project } = sandbox(t)
  storage.upsertSession(row("parent"))
  storage.upsertSession(row("child"))
  storage.setParentSlug("child", "parent")
  storage.setSignOffFile("child")
  storage.saveSignOff("child", { atMs: Date.parse(T1), note: "Fixed", text: "The resolver keys on the normalized id.\n" })
  const tailer = tailerOf(new Map([
    ["parent", tele({ turn: "in-flight", lastUserAt: T0 })],
    ["child", tele({ lastUserAt: T0, lastAssistantAt: T1, lastFence: { kind: "awaiting", body: "", hints: [{ kind: "status", value: "needs_input" }, { kind: "title", value: "Fixed" }] } })],
  ]))
  const board = createBoard(project, storage, new Bus(), tailer, "boot")
  const delivered: string[] = []
  const scheduler = createScheduler({
    storage, tailer, resume: () => {}, log: () => {}, wakeQuietWindowMs: 0, now: () => Date.parse(T2),
    boardThreads: async () => (await board.rebuild()).threads,
    lastAssistantText: () => "Yes, both callers are covered.",
    deliverToThread: async (sent) => void delivered.push(sent.message),
  })
  await scheduler.tick()
  await scheduler.stop()
  assert.equal(delivered.length, 1)
  assert.ok(delivered[0]!.includes("Yes, both callers are covered.") && delivered[0]!.includes("The resolver keys on the normalized id."), delivered[0])
})

// A parent a usage limit stopped would be restarted by the handoff into another refusal (scheduler.ts THE
// WALL HOLD). The rest waits unreported, and goes once the parent's wall is down.
test("a child's handoff waits while its parent is stopped by a usage limit, then goes once", async (t) => {
  const { storage, project } = sandbox(t)
  storage.upsertSession(row("parent"))
  storage.upsertSession(row("child"))
  storage.setParentSlug("child", "parent")
  const fault = { window: "session" as const, at: T1, resetClock: { hour: 12, minute: 0, timeZone: "UTC" } }
  const map = new Map<string, SessionTelemetry>([
    ["parent", tele({ lastUserAt: T0, lastAssistantAt: T1, limitFault: fault })],
    ["child", tele({ lastUserAt: T0, lastAssistantAt: T1, lastFence: { kind: "done", body: "- Fixed the resolver.", hints: [] } })],
  ])
  const tailer = tailerOf(map)
  const board: BoardManager = createBoard(project, storage, new Bus(), tailer, "boot")
  const delivered: { to: string }[] = []
  const scheduler = createScheduler({
    storage, tailer, resume: () => {}, log: () => {}, wakeQuietWindowMs: 0,
    now: () => Date.parse(T2),
    boardThreads: async () => (await board.rebuild()).threads,
    lastAssistantText: () => "Fixed the resolver.",
    deliverToThread: async (sent) => void delivered.push(sent),
  })
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(delivered.length, 0)
  assert.equal(storage.getSession("child")!.child_reported_at, null, "the rest is still owed")
  // The parent's recovery reached it: its next input cleared the fault.
  map.set("parent", tele({ turn: "in-flight", lastUserAt: T2, lastAssistantAt: T1 }))
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(delivered.length, 1)
  assert.equal(delivered[0]!.to, "parent")
  await scheduler.stop()
})

test("a child held on the human stays under its parent, and its parent queues for it on the real board", async (t) => {
  const { storage, project } = sandbox(t)
  storage.upsertSession(row("parent"))
  storage.upsertSession(row("child"))
  storage.upsertSession(row("busy-child"))
  storage.setParentSlug("child", "parent")
  storage.setParentSlug("busy-child", "parent")
  // A live broker worker at rest, so its park is honored (refused-park.test.ts has the same shape).
  for (const slug of ["parent", "child", "busy-child"]) {
    storage.setBackend(slug, "claude")
    storage.setClaudeRuntime(slug, "broker")
  }
  const clock = Date.parse(T2)
  const ago = (ms: number) => new Date(clock - ms).toISOString()
  storage.setRestedAt("parent", ago(60_000))
  const map = new Map<string, SessionTelemetry>([
    // The parent parked on its children: a quiet `working` rest, out of the queue on its own.
    ["parent", tele({ lastUserAt: ago(120_000), lastAssistantAt: ago(60_000), lastFence: { kind: "awaiting", body: "", hints: [{ kind: "thread", value: "child" }, { kind: "status", value: "working" }, { kind: "for", value: "1d" }] } })],
    ["busy-child", tele({ turn: "in-flight", lastUserAt: T0 })],
    ["child", tele({ turn: "in-flight", lastUserAt: T0 })],
  ])
  const bus = new Bus()
  const notified: string[] = []
  bus.subscribe((e) => { if (e.type === "notify") notified.push(e.slug) })
  const board: BoardManager = createBoard(project, storage, bus, tailerOf(map), "boot", { now: () => clock, claudeBrokerDaemonAlive: () => true })
  const views = async () => new Map((await board.rebuild()).threads.map((v) => [v.id, v]))

  let now = await views()
  assert.equal(now.get("parent")!.needsYou, false, "a parent resting on working children waits on nobody")
  assert.equal(now.get("parent")!.queuedByChild, undefined)

  // The child stops on a permission prompt: a gate only the human can settle.
  map.set("child", tele({ turn: "in-flight", permPrompt: true, lastUserAt: T0 }))
  now = await views()
  const child = now.get("child")!
  const parent = now.get("parent")!
  assert.equal(child.needsYou, true, "the child is held on the human")
  assert.equal(child.handoffToParent, undefined, "and nothing goes to its parent")
  assert.equal(sectionOf(child), null, "still no row of its own")
  assert.equal(boardQueuedThread(child), false)
  assert.equal(parent.needsYou, true, "its parent queues for it")
  assert.equal(parent.queuedByChild, true)
  assert.equal(boardQueuedThread(parent), true)
  assert.equal(now.get("busy-child")!.needsYou, false, "a working sibling is untouched")
  assert.deepEqual(notified, ["child"], "the human hears of the gate once, from the child that holds it")

  // The prompt answered, the child is working again, and the parent goes back to its park.
  map.set("child", tele({ turn: "in-flight", lastUserAt: ago(1_000) }))
  now = await views()
  assert.equal(now.get("parent")!.needsYou, false)
  assert.equal(now.get("parent")!.queuedByChild, undefined)
})

test("liftParentsOfHeldChildren leaves an archived, snoozed or already queued parent as it is", () => {
  const NOW = Date.parse(T1)
  const view = (id: string, over: Partial<ThreadView> = {}) => ({ id, kind: "session", state: "open", runtime: "turn-idle", needsYou: false, ...over }) as ThreadView
  const heldUnder = (parent: string) => view(`${parent}-child`, { parentSlug: parent, needsYou: true })
  const threads = [
    view("open", { deliveryInFlight: true }), heldUnder("open"),
    view("archived", { state: "archived" }), heldUnder("archived"),
    view("snoozed", { snooze: { kind: "until", until: T2 } }), heldUnder("snoozed"),
    view("queued", { needsYou: true }), heldUnder("queued"),
    view("unheld"), view("unheld-child", { parentSlug: "unheld", needsYou: true, state: "archived" }),
  ]
  const before = threads.slice()
  liftParentsOfHeldChildren(threads, NOW, true)
  const byId = new Map(threads.map((v) => [v.id, v]))
  assert.deepEqual(
    { needsYou: byId.get("open")!.needsYou, queuedByChild: byId.get("open")!.queuedByChild, queuePinnedThreads: byId.get("open")!.queuePinnedThreads, deliveryInFlight: byId.get("open")!.deliveryInFlight },
    { needsYou: true, queuedByChild: true, queuePinnedThreads: true, deliveryInFlight: undefined },
  )
  assert.equal(before[0]!.needsYou, false, "the lift replaces a view and never mutates it (the archived-view memo may hold it)")
  for (const id of ["archived", "snoozed", "queued", "unheld"]) assert.equal(byId.get(id), before[threads.findIndex((v) => v.id === id)], `${id} is untouched`)
  assert.equal(byId.get("queued")!.queuedByChild, undefined, "a parent queued for its own rest is not marked as queued for its child")
})

test("a child that comes to its gate after its parent was snoozed until activity brings the parent back; one already held does not", () => {
  const snooze = { kind: "activity", since: T1 } as const
  const view = (id: string, over: Partial<ThreadView> = {}) => ({ id, kind: "session", state: "open", runtime: "turn-idle", needsYou: false, ...over }) as ThreadView
  const threads = [
    view("old-gate", { snooze }), view("old-gate-child", { parentSlug: "old-gate", needsYou: true, lastActivityAt: T0 }),
    view("new-gate", { snooze }), view("new-gate-child", { parentSlug: "new-gate", needsYou: true, lastActivityAt: T2 }),
  ]
  liftParentsOfHeldChildren(threads, Date.parse(T2) + 1_000)
  const read = (id: string) => (({ needsYou, snooze: held }) => ({ needsYou, held }))(threads.find((v) => v.id === id)!)
  assert.deepEqual(read("old-gate"), { needsYou: false, held: snooze })
  assert.deepEqual(read("new-gate"), { needsYou: true, held: undefined })
})

test("a child's last words are waited for, and a child that spoke again meanwhile is reported at its new rest", async (t) => {
  const { storage, project } = sandbox(t)
  const needsInput = { kind: "awaiting" as const, body: "Which name should the flag take?", hints: [{ kind: "status" as const, value: "needs_input" }] }
  storage.upsertSession(row("parent"))
  storage.upsertSession(row("child"))
  storage.setParentSlug("child", "parent")
  const map = new Map<string, SessionTelemetry>([
    ["parent", tele({ turn: "in-flight", lastUserAt: T0 })],
    ["child", tele({ lastUserAt: T0, lastAssistantAt: T1, lastAssistant: "a preview of", lastFence: needsInput })],
  ])
  const tailer = tailerOf(map)
  const board: BoardManager = createBoard(project, storage, new Bus(), tailer, "boot")
  const delivered: { from: ThreadMessageSender; to: string; message: string }[] = []
  let reads = 0
  // The read of the child's transcript takes a while (it folds the file in slices), and what happens to
  // the child while it does is this test's to say.
  let whileReading = (): void => {}
  let said = "The whole of what the child said, far past the 200 characters the tailer keeps."
  const scheduler = createScheduler({
    storage, tailer, resume: () => {}, log: () => {}, wakeQuietWindowMs: 0,
    now: () => Date.parse(T2),
    boardThreads: async () => (await board.rebuild()).threads,
    lastAssistantText: async () => {
      reads++
      await new Promise((resolve) => setImmediate(resolve))
      whileReading()
      return said
    },
    deliverToThread: async (sent) => void delivered.push(sent),
  })

  // The child starts a new turn during the read: what was read may be the middle of that turn.
  whileReading = () => map.set("child", tele({ turn: "in-flight", lastUserAt: T1, lastAssistantAt: T1 }))
  await scheduler.tick()
  assert.equal(reads, 1, "the rest was a handoff, and its words were read")
  assert.equal(delivered.length, 0, "a rest the child has already left is not handed on")
  assert.equal(storage.getSession("child")!.child_reported_at ?? null, null, "and is not remembered as reported")

  // It comes to rest again, and nothing moves during the read: this rest is the handoff, in full.
  map.set("child", tele({ lastUserAt: T1, lastAssistantAt: T2, lastAssistant: "a preview of", lastFence: needsInput }))
  whileReading = () => {}
  said = "The second rest, whole."
  await scheduler.tick()
  assert.equal(delivered.length, 1)
  assert.match(delivered[0]!.message, /The second rest, whole\./)
  assert.equal(storage.getSession("child")!.child_reported_at, T2)
  await scheduler.stop()
})

test("a child rest Frizz is still nudging is not reported until the child has answered", async (t) => {
  const { storage, project } = sandbox(t)
  // Dispatched after the cut that requires a `status:` answer, so a bare rest earns the sign-off nudge.
  storage.upsertSession(row("parent", { spawned_at: new Date().toISOString() }))
  storage.upsertSession(row("child", { spawned_at: new Date().toISOString() }))
  storage.setParentSlug("child", "parent")
  const now = Date.now()
  const map = new Map<string, SessionTelemetry>([
    ["parent", tele({ turn: "in-flight" })],
    ["child", tele({ lastUserAt: new Date(now - 120_000).toISOString(), lastAssistantAt: new Date(now - 60_000).toISOString(), lastAssistant: "Looked into it." })],
  ])
  const tailer = tailerOf(map)
  const board = createBoard(project, storage, new Bus(), tailer, "boot")
  const delivered: unknown[] = []
  const resumes: string[] = []
  const scheduler = createScheduler({
    storage, tailer, log: () => {}, wakeQuietWindowMs: 0, now: () => now,
    resume: (slug) => void resumes.push(slug),
    boardThreads: async () => (await board.rebuild()).threads,
    lastAssistantText: () => "Looked into it.",
    deliverToThread: async (sent) => void delivered.push(sent),
  })
  await scheduler.tick()
  assert.deepEqual(resumes, ["child"], "the child is nudged to sign off")
  assert.equal(delivered.length, 0, "and its parent hears nothing while that nudge is out")
  await scheduler.stop()
})

// "UNTIL ACTIVITY" ON A PARENT WAITING ON ITS CHILD (2026-11-24). The real board and the real RPC together. The
// child's report is the parent's own news to have: the parent wakes on it, and the snooze ends only when what
// the parent then says needs the human.
test("a parent resting on a working child can be snoozed until activity, and the snooze lasts through the child's report", async (t) => {
  const { storage, project } = sandbox(t)
  storage.upsertSession(row("parent"))
  storage.setBackend("parent", "claude")
  storage.setClaudeRuntime("parent", "broker")
  storage.setRestedAt("parent", T1)
  storage.upsertSession(row("child"))
  storage.setParentSlug("child", "parent")
  const map = new Map<string, SessionTelemetry>([
    // A sign-off with no fence, the shape the human snoozed.
    ["parent", tele({ lastUserAt: T0, lastAssistantAt: T1 })],
    ["child", tele({ turn: "in-flight", lastUserAt: T0 })],
  ])
  const tailer = tailerOf(map)
  const board = createBoard(project, storage, new Bus(), tailer, "boot", { claudeBrokerDaemonAlive: () => true })
  const router = createRouter({ project, storage, board, tailer, bus: new Bus(), audit: { append: () => {} } } as unknown as AppContext)
  const parent = async () => (await board.rebuild()).threads.find((v) => v.id === "parent")!

  const before = await parent()
  assert.equal(before.runtime, "turn-idle")
  assert.equal(before.wakesOnItsOwn, true, "the child's handoff will wake it")
  assert.equal(before.needsYou, true, "its sign-off queues")

  await router.snoozeAwaitingBackground.handler({ input: { slug: "parent", sessionId: "sid-parent" } })
  const snoozed = await parent()
  assert.equal(snoozed.snooze?.kind, "activity")
  assert.equal(snoozed.needsYou, false, "out of the queue while the child works")

  // The child rests and its handoff is reported, and nothing of the parent's is out any more.
  map.set("child", tele({ lastUserAt: T0, lastAssistantAt: T2 }))
  storage.setChildReportedAt("child", T2)
  const reported = await parent()
  assert.deepEqual([reported.wakesOnItsOwn, reported.needsYou], [undefined, false])

  // The parent reads it and reports in turn.
  const after = new Date(Date.now() + 1_000).toISOString()
  map.set("parent", tele({ lastUserAt: T0, lastAssistantAt: after, lastActivityAt: after, lastNewsRestAt: after }))
  const answered = await parent()
  assert.deepEqual([answered.snooze, answered.needsYou], [undefined, true])
})

/** A router over one real storage whose dispatcher records what it is asked to start. */
function routerHarness(t: { after: (fn: () => void) => void }, childThreads: boolean, over: Partial<AppContext> = {}) {
  const { storage, project } = sandbox(t)
  const snapshot = { threads: [] } as unknown as BoardSnapshot
  const dispatched: { input: DispatchInput; opts: DispatchOptions | undefined }[] = []
  const ctx = {
    project, storage,
    board: { refresh: () => snapshot, snapshot: async () => snapshot } as unknown as BoardManager,
    tailer: tailerOf(new Map()),
    transcriptChange: new Emitter<string[]>(),
    bus: new Bus(),
    getSettings: () => ({ childThreads }),
    dispatcher: {
      dispatch: async (input: DispatchInput, opts?: DispatchOptions) => {
        dispatched.push({ input, opts })
        return { slug: "new-child", sessionId: "sid-new-child" }
      },
    },
    audit: { append: (_record: AuditRecord) => {} },
    ...over,
  } as unknown as AppContext
  return { storage, router: createRouter(ctx), dispatched }
}

const ask = { model: "opus", effort: "high" as const, prompt: "Fix the resolver and shepherd its PR." }

test("spawn-child is refused while the experiment is off", async (t) => {
  const h = routerHarness(t, false)
  h.storage.upsertSession(row("parent"))
  const made = await h.router.spawnChild.handler({ input: { ...ask, from: "parent" } })
  assert.ok("refused" in made)
  assert.match(made.refused, /switched off/)
  assert.equal(h.dispatched.length, 0)
})

test("spawn-child links the child, tells it whose it is, and starts it in its parent's mode on the same harness only", async (t) => {
  const h = routerHarness(t, true)
  h.storage.upsertSession(row("parent", { title: "Triage the issues", permission_mode: "auto" }))

  const made = await h.router.spawnChild.handler({ input: { ...ask, from: "parent" } })
  assert.deepEqual(made, { slug: "new-child", sessionId: "sid-new-child" })
  const [same] = h.dispatched
  assert.deepEqual(same!.opts, { backend: "claude", parentSlug: "parent", permissionMode: "auto" })
  assert.equal(same!.input.prompt, ask.prompt + childThreadFooter({ slug: "parent", title: "Triage the issues" }))

  await h.router.spawnChild.handler({ input: { ...ask, model: "gpt-5.6-sol", backend: "codex", from: "parent" } })
  assert.deepEqual(h.dispatched[1]!.opts, { backend: "codex", parentSlug: "parent" }, "a mode does not cross harnesses")

  await h.router.spawnChild.handler({ input: { prompt: "Review with Gemini", model: "gemini-4-neon", effort: "high", backend: "antigravity", from: "parent" } })
  assert.deepEqual(h.dispatched[2]!.opts, { backend: "antigravity", parentSlug: "parent" }, "an Antigravity child starts in Antigravity's dispatch default")
  assert.equal(h.dispatched[2]!.input.model, "antigravity:gemini-4-neon", "bare Antigravity model id is normalized to `antigravity:<id>`")

  await h.router.spawnChild.handler({ input: { prompt: "Check with OpenCode", model: "opencode:anthropic/claude-opus-4", from: "parent" } })
  assert.deepEqual(h.dispatched[3]!.opts, { backend: "opencode", parentSlug: "parent" }, "prefixed `opencode:` infers OpenCode backend")
  assert.equal(h.dispatched[3]!.input.model, "opencode:anthropic/claude-opus-4")
})

test("spawn-child reads the quota of the account the child would run on: its parent's, or the one named for it", async (t) => {
  const read: (string | undefined)[] = []
  const accounts: Record<string, { id: string; name: string }> = { work: { id: "a", name: "work@example.com" } }
  const h = routerHarness(t, true, {
    accountHelper: { threadAccount: async (named: string) => accounts[named] ?? Promise.reject(new Error(`No account is called ${named}`)) } as never,
    spawnQuota: { walls: createLimitWallBook(), read: async (_backend, account) => { read.push(account?.id); return undefined } },
  })
  h.storage.upsertSession(row("parent"))
  h.storage.setAccount("parent", { id: "b", name: "research@example.com" })
  h.storage.upsertSession(row("plain"))

  await h.router.spawnChild.handler({ input: { ...ask, from: "parent" } })
  await h.router.spawnChild.handler({ input: { ...ask, from: "parent", account: "work" } })
  await h.router.spawnChild.handler({ input: { ...ask, from: "plain" } })
  assert.deepEqual(read, ["b", "a", undefined])
  assert.deepEqual(h.dispatched.map((d) => d.input.account), [undefined, "work", undefined], "a name is passed on; the parent's is the dispatcher's to inherit")

  await assert.rejects(async () => h.router.spawnChild.handler({ input: { ...ask, from: "parent", account: "nobody" } }), /No account is called nobody/)
  await assert.rejects(async () => h.router.spawnChild.handler({ input: { ...ask, model: "gpt-5.6-sol", backend: "codex", from: "parent", account: "work" } }), /Claude/)
  assert.equal(h.dispatched.length, 3)
})

test("a child cannot start children of its own", async (t) => {
  const h = routerHarness(t, true)
  h.storage.upsertSession(row("parent"))
  h.storage.upsertSession(row("child"))
  h.storage.setParentSlug("child", "parent")
  const made = await h.router.spawnChild.handler({ input: { ...ask, from: "child" } })
  assert.ok("refused" in made)
  assert.match(made.refused, /children cannot start children/)
  assert.equal(h.dispatched.length, 0)
})

test("a child's question fence is refused toward its parent, and only a secret still reaches the human", (t) => {
  const { storage } = sandbox(t)
  storage.upsertSession(row("parent", { title: "Triage the issues" }))
  storage.upsertSession(row("child"))
  storage.setParentSlug("child", "parent")
  const at = new Date(Date.now() + 7 * 86_400_000).toISOString()
  const fence = (body: string) => `\`\`\`question\n${body}\n\`\`\``
  const sightings = [{
    at,
    text: [
      fence("id: flag-name\nkind: choice\nquestion: Which name should the flag take?\noptions:\n  - label: --child\n    recommended: true\n  - label: --report-to"),
      fence("id: npm-otp\nkind: secret\nquestion: The npm one-time code"),
    ].join("\n\n"),
  }]
  const out = syncQuestionFences(storage, { slug: "child", spawnedAt: T0, sightings, childOf: parentTimeline(storage, storage.getSession("child")!) })
  assert.deepEqual(out.faults.map((f) => f.id), ["flag-name"])
  assert.match(out.faults[0]!.faults[0]!, /child thread of «Triage the issues»/)
  assert.deepEqual(storage.listThreadQuestions("child").map((q) => q.handle), ["npm-otp"])
})

test("the contract teaches child threads only while the experiment is on", () => {
  for (const kind of ["claude", "codex", "acp"] as const) {
    assert.doesNotMatch(buildWorkerPrompt(kind), /## Child threads/, kind)
    const prompt = buildWorkerPrompt(kind, { childThreads: true })
    assert.match(prompt, /## Child threads \(an experiment the operator switched on\)/, kind)
    assert.match(prompt, /a usage-limit stop, a stop or a crash — comes to YOU instead/, kind)
    assert.match(prompt, /Only a permission approval, a secret it needs, a sign-in failure and a network block still reach the human directly\./, kind)
  }
})

test("child usage-limit stops across all four backends notify the parent without queuing it, while network blocks still hold on the human", async (t) => {
  const { storage, project } = sandbox(t)
  // Parent runs on Codex so a Claude child's limit never hits a shared Claude account wall.
  storage.upsertSession(row("parent"))
  storage.setBackend("parent", "codex")
  storage.setCodexRuntime("parent", "app-server")
  const children = [
    ["c-claude", "claude"],
    ["c-opencode", "opencode"],
    ["c-codex", "codex"],
    ["c-codex-credits", "codex"],
    ["c-agy-armed", "antigravity"],
    ["c-agy-unarmed", "antigravity"],
    ["c-done-then-limit", "claude"],
    ["c-netblock", "claude"],
  ] as const
  for (const [slug, backend] of children) {
    storage.upsertSession(row(slug))
    storage.setBackend(slug, backend)
    storage.setParentSlug(slug, "parent")
  }
  // Turn 1 registered `done`, then Turn 2 hit a Claude usage limit: the older done must never mask the limit.
  storage.markThreadDone("c-done-then-limit", "- Finished turn 1.", Date.parse(T0))

  const resetAt = "2026-11-04T12:00:00.000Z"
  const map = new Map<string, SessionTelemetry>([
    ["parent", tele({ turn: "in-flight", lastUserAt: T0, lastActivityAt: T2 })],
    ["c-claude", tele({
      lastUserAt: T0, lastAssistantAt: T1, apiFault: true,
      lastAssistant: "You've hit your 5-hour limit · resets 12pm (UTC)",
      limitFault: { window: "session", at: T1, resetClock: { hour: 12, minute: 0, timeZone: "UTC" } },
    })],
    ["c-opencode", tele({
      lastUserAt: T0, lastAssistantAt: T1, apiFault: true,
      providerError: { code: "provider.quota", message: "OpenCode Go usage limit reached (weekly, resets in 1h 55m)." },
      limitFault: { window: "weekly", at: T1, resetAt },
    })],
    ["c-codex", tele({
      lastUserAt: T0, lastAssistantAt: T1, apiFault: true,
      providerError: { code: "usage_limit_exceeded", message: "You've hit your usage limit." },
      limitFault: { window: "unknown", at: T1, codex: "usage" },
    })],
    ["c-codex-credits", tele({
      lastUserAt: T0, lastAssistantAt: T1, apiFault: true,
      providerError: { code: "usage_limit_exceeded", message: "Your workspace is out of credits." },
      limitFault: { window: "unknown", at: T1, codex: "credits" },
    })],
    ["c-agy-armed", tele({
      lastUserAt: T0, lastAssistantAt: T1,
      lastAssistant: "⚠️ Individual quota reached. Resets in 1h 55m.",
      limitFault: { window: "unknown", at: T1, resetAt, antigravityProfile: "default" },
    })],
    ["c-agy-unarmed", tele({
      lastUserAt: T0, lastAssistantAt: T1, apiFault: true,
      providerError: { message: "Quota exhausted" },
      limitFault: { window: "unknown", at: T1, antigravityProfile: "default" },
    })],
    ["c-done-then-limit", tele({
      lastUserAt: T0, restFromAt: T0, lastAssistantAt: T1, apiFault: true,
      lastAssistant: "You've hit your weekly limit.",
      limitFault: { window: "weekly", at: T1 },
    })],
    ["c-netblock", tele({
      lastUserAt: T0, lastAssistantAt: T1, apiFault: true,
      networkBlock: { cause: "blocked", at: T1, since: T1, bounces: 0 },
    })],
  ])

  const bus = new Bus()
  const notified: string[] = []
  bus.subscribe((e) => { if (e.type === "notify") notified.push(e.slug) })
  const tailer = tailerOf(map)
  const board = createBoard(project, storage, bus, tailer, "boot", { now: () => Date.parse(T2) })
  const snap = await board.rebuild()
  const byId = new Map(snap.threads.map((v) => [v.id, v]))

  for (const slug of ["c-claude", "c-opencode", "c-codex", "c-codex-credits", "c-agy-armed", "c-agy-unarmed", "c-done-then-limit"]) {
    const view = byId.get(slug)!
    assert.equal(view.needsYou, false, `${slug} does not hold on the human`)
    assert.equal(childHeldOnHuman(view), false, `${slug} wears no ! mark`)
    assert.equal(view.handoffToParent, true, `${slug} hands off to its parent`)
  }
  assert.equal(byId.get("c-agy-armed")!.limitPause?.backend, "antigravity")
  assert.equal(byId.get("c-agy-armed")!.limitPause?.autoResume, true)
  assert.equal(byId.get("c-agy-unarmed")!.limitPause?.backend, "antigravity")
  assert.equal(byId.get("c-agy-unarmed")!.limitPause?.autoResume, false)
  assert.equal(byId.get("c-done-then-limit")!.lastFence, undefined, "older registered done is suppressed while a limit fault stands")

  // Network block stays held on the human and lifts the parent, as before.
  assert.equal(byId.get("c-netblock")!.needsYou, true)
  assert.equal(byId.get("c-netblock")!.handoffToParent, undefined)
  assert.equal(byId.get("parent")!.queuedByChild, true, "lifted ONLY because of c-netblock")
  assert.deepEqual(notified, [], "prime build does not fire notifications")

  // Drop the network-blocked child to confirm none of the 7 limited children lift the parent.
  storage.setState("c-netblock", "archived")
  const snapNoNet = await board.rebuild()
  const parentNoNet = snapNoNet.threads.find((v) => v.id === "parent")!
  assert.equal(parentNoNet.needsYou, false, "no limited child lifts the parent into the human queue")
  assert.equal(parentNoNet.queuedByChild, undefined)

  const delivered: { from: ThreadMessageSender; to: string; message: string }[] = []
  const scheduler = createScheduler({
    storage, tailer, resume: () => {}, log: () => {}, wakeQuietWindowMs: 0,
    now: () => Date.parse(T2),
    boardThreads: async () => (await board.rebuild()).threads,
    // Deliberately return an unrelated older assistant message to prove limit stops never leak it.
    lastAssistantText: () => "STALE OLDER ASSISTANT MESSAGE",
    deliverToThread: async (sent) => void delivered.push(sent),
  })
  await scheduler.tick()
  const msgOf = (slug: string) => {
    const hits = delivered.filter((d) => d.from.slug === slug)
    assert.equal(hits.length, 1, `expected 1 delivery for ${slug}, got ${hits.length}`)
    assert.equal(hits[0]!.to, "parent")
    assert.doesNotMatch(hits[0]!.message, /STALE OLDER ASSISTANT MESSAGE/, `${slug} uses the limit text, not an older bubble`)
    return hits[0]!.message
  }

  assert.match(msgOf("c-claude"), /stopped on its Claude 5-hour usage limit; Frizz auto-resume is armed for 2026-11-04 12:00 UTC/)
  assert.match(msgOf("c-claude"), /park on `threads: \[c-claude\]` with `status: watching`/)
  assert.match(msgOf("c-claude"), /frizzctl takeover c-claude/)
  assert.match(msgOf("c-claude"), /You've hit your 5-hour limit/)

  assert.match(msgOf("c-opencode"), /stopped on its OpenCode weekly usage limit; Frizz auto-resume is armed for 2026-11-04 12:00 UTC/)
  assert.match(msgOf("c-opencode"), /OpenCode Go usage limit reached/)

  assert.match(msgOf("c-codex"), /stopped on its Codex usage limit; Frizz auto-resume is armed once Codex capacity recovers/)
  assert.match(msgOf("c-codex"), /You've hit your usage limit\./)

  assert.match(msgOf("c-codex-credits"), /stopped on its Codex workspace credit limit; Frizz auto-resume is armed once Codex capacity recovers/)

  assert.match(msgOf("c-agy-armed"), /stopped on its Antigravity usage limit; Frizz auto-resume is armed for 2026-11-04 12:00 UTC/)
  assert.match(msgOf("c-agy-armed"), /Individual quota reached/)

  assert.match(msgOf("c-agy-unarmed"), /stopped on its Antigravity usage limit; Frizz auto-resume is not armed/)
  assert.doesNotMatch(msgOf("c-agy-unarmed"), /Wait for Frizz to auto-resume/)
  assert.match(msgOf("c-agy-unarmed"), /Quota exhausted/)

  assert.match(msgOf("c-done-then-limit"), /stopped on its Claude weekly usage limit; Frizz auto-resume is armed once the window resets/)

  // A second tick never double-delivers.
  await scheduler.tick()
  assert.equal(delivered.length, 7)

  // Now the parent chooses to park on `c-claude` (auto-resume armed): both board and evalParkIntegrity accept it.
  const nowMs = Date.parse(T2)
  storage.setBackend("parent", "claude")
  storage.setClaudeRuntime("parent", "broker")
  storage.setRestedAt("parent", new Date(nowMs - 5_000).toISOString())
  const parkFence = (slug: string) => ({
    kind: "awaiting" as const, body: "",
    hints: [{ kind: "thread" as const, value: slug }, { kind: "status" as const, value: "watching" }, { kind: "for" as const, value: "6h" }],
  })
  map.set("parent", tele({ lastUserAt: T1, lastAssistantAt: new Date(nowMs - 5_000).toISOString(), lastFence: parkFence("c-claude") }))
  const parkCorrections: string[] = []
  const boardBroker = createBoard(project, storage, new Bus(), tailer, "boot2", { now: () => nowMs, claudeBrokerDaemonAlive: () => true })
  const parkParent = (await boardBroker.rebuild()).threads.find((v) => v.id === "parent")!
  assert.equal(parkParent.needsYou, false, "parent parked on auto-resuming limited child stays out of the queue")
  assert.equal(parkParent.waitStatus, "watching")

  const parkScheduler = createScheduler({
    storage, tailer, log: () => {}, wakeQuietWindowMs: 0, now: () => nowMs,
    resume: (slug) => void parkCorrections.push(slug),
    boardThreads: async () => (await boardBroker.rebuild()).threads,
    deliverToThread: async () => {},
  })
  await parkScheduler.tick()
  assert.deepEqual(parkCorrections, [], "evalParkIntegrity accepts parking on a limited child with auto-resume armed")

  // Contrast: parking on `c-agy-unarmed` (auto-resume NOT armed) IS refused so the parent never hangs.
  map.set("parent", tele({ lastUserAt: T1, lastAssistantAt: new Date(nowMs - 4_000).toISOString(), lastFence: parkFence("c-agy-unarmed") }))
  const deadParent = (await boardBroker.rebuild()).threads.find((v) => v.id === "parent")!
  assert.equal(deadParent.needsYou, false, "park in correction spins while Frizz wakes it")
  await parkScheduler.tick()
  assert.deepEqual(parkCorrections, ["parent"], "evalParkIntegrity refuses parking on a limited child without auto-resume")

  await parkScheduler.stop()
  await scheduler.stop()
})

test("immediate limit recovery (Claude model step-down) in the same tick suppresses the redundant parent limit notice", async (t) => {
  const { storage, project } = sandbox(t)
  storage.upsertSession(row("parent"))
  storage.setBackend("parent", "codex")
  storage.upsertSession(row("child"))
  storage.setBackend("child", "claude")
  storage.setClaudeRuntime("child", "broker")
  storage.setProfile("child", "fable", "high")
  storage.setParentSlug("child", "parent")
  const map = new Map<string, SessionTelemetry>([
    ["parent", tele({ turn: "in-flight", lastUserAt: T0 })],
    ["child", tele({
      lastUserAt: T0, lastAssistantAt: T1, apiFault: true, model: "claude-fable-5",
      lastAssistant: "You've reached your Fable 5 limit. Switch to another model to continue.",
      limitFault: { window: "model", at: T1, model: "Fable 5" },
    })],
  ])
  const tailer = tailerOf(map)
  const board = createBoard(project, storage, new Bus(), tailer, "boot", { now: () => Date.parse(T2) })
  const delivered: unknown[] = []
  const resumed: string[] = []
  const scheduler = createScheduler({
    storage, tailer, log: () => {}, wakeQuietWindowMs: 0, now: () => Date.parse(T2),
    resume: (slug) => void resumed.push(slug),
    boardThreads: async () => (await board.rebuild()).threads,
    deliverToThread: async (sent) => void delivered.push(sent),
  })
  await scheduler.tick()
  assert.deepEqual(resumed, ["child"], "evalLimits steps Fable down to Opus immediately")
  assert.equal(delivered.length, 0, "parent is not nagged when the child is already resuming on a fallback model")
  await scheduler.stop()
})

test("real-transcript end-to-end: Claude, OpenCode, Codex, and Antigravity limit stops fold, notify parent, and takeover cancels auto-resume", async (t) => {
  const { dir, storage, project } = sandbox(t)
  const logDir = join(dir, "claude-logs")
  const codexHome = join(dir, "codex-home")
  const codexDay = join(codexHome, "sessions", "2026", "11", "04")
  mkdirSync(logDir, { recursive: true })
  mkdirSync(codexDay, { recursive: true })
  mkdirSync(join(dir, "opencode"), { recursive: true })
  mkdirSync(join(dir, "antigravity"), { recursive: true })

  const claudeBackend = createClaudeBackend({ logDir })
  const codexBackend = createCodexBackend({ codexHome })
  const opencodeBackend = createOpencodeBackend({ stateDir: dir })
  const antigravityBackend = createAntigravityBackend({ stateDir: dir })
  const backendFor = (kind?: string): AgentBackend =>
    kind === "codex" ? codexBackend : kind === "opencode" ? opencodeBackend : kind === "antigravity" ? antigravityBackend : claudeBackend

  const atLimit = "2026-11-04T10:05:00.000Z"
  let clockMs = Date.parse("2026-11-04T10:06:00.000Z") // >5s after stop_sequence so Claude turn settles idle

  storage.upsertSession(row("parent"))
  storage.setBackend("parent", "codex")
  storage.setCodexRuntime("parent", "app-server")
  storage.upsertSession(row("replacement"))
  storage.setBackend("replacement", "codex")
  storage.setCodexRuntime("replacement", "app-server")
  storage.setParentSlug("replacement", "parent")

  // 1. Real Claude synthetic rate_limit transcript
  storage.upsertSession(row("c-claude", { session_id: "sid-claude" }))
  storage.setBackend("c-claude", "claude")
  storage.setClaudeRuntime("c-claude", "broker")
  storage.setParentSlug("c-claude", "parent")
  writeFileSync(join(logDir, "sid-claude.jsonl"), [
    { type: "user", timestamp: T0, message: { role: "user", content: "Fix the resolver" } },
    {
      type: "assistant", timestamp: atLimit, isApiErrorMessage: true, error: "rate_limit", apiErrorStatus: 429,
      message: { model: "<synthetic>", stop_reason: "stop_sequence", content: [{ type: "text", text: "You've hit your 5-hour limit · resets 12pm (UTC)" }] },
    },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n")

  // 2. Real OpenCode Go provider.quota transcript
  storage.upsertSession(row("c-opencode", { session_id: "sid-opencode" }))
  storage.setBackend("c-opencode", "opencode")
  storage.setParentSlug("c-opencode", "parent")
  writeFileSync(opencodeTranscriptPath(dir, "sid-opencode"), [
    { kind: "opencode-session", at: T0, opencodeSessionId: "ses_1" },
    { kind: "user-message", at: T0, text: "Port the parser" },
    { kind: "provider-error", at: atLimit, error: { code: "provider.quota", message: "OpenCode Go usage limit reached (weekly, resets in 2h 0m). To keep going now, turn on Extra Usage." } },
    { kind: "turn-end", at: atLimit, successful: false },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n")

  // 3. Real Codex rollout usage_limit_exceeded transcript
  const codexSid = "11111111-2222-4333-8444-555555555555"
  storage.upsertSession(row("c-codex", { session_id: codexSid }))
  storage.setBackend("c-codex", "codex")
  storage.setCodexRuntime("c-codex", "app-server")
  storage.setParentSlug("c-codex", "parent")
  writeFileSync(join(codexDay, `rollout-2026-11-04T10-00-00-${codexSid}.jsonl`), [
    { timestamp: T0, type: "event_msg", payload: { type: "user_message", message: "Audit the schema" } },
    { timestamp: atLimit, type: "event_msg", payload: { type: "task_complete", last_agent_message: null, error: { message: "You've hit your usage limit.", codex_error_info: "usage_limit_exceeded" } } },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n")

  // 4. Real Antigravity standalone quota warning transcript
  storage.upsertSession(row("c-agy", { session_id: "sid-agy" }))
  storage.setBackend("c-agy", "antigravity")
  storage.setParentSlug("c-agy", "parent")
  writeFileSync(antigravityTranscriptPath(dir, "sid-agy"), [
    { kind: "acp-session", at: T0, acpSessionId: "agy_1", accountDir: "default" },
    { kind: "user-message", at: T0, text: "Check the docs" },
    { kind: "turn-end", at: atLimit, finalText: "⚠️ Individual quota reached. Resets in 1h 30m." },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n")

  const bus = new Bus()
  const tailer = createTailer({
    project, storage, bus, backendFor, sessionLogDir: logDir,
    onChange: () => {}, paneDead: () => false, now: () => clockMs,
  })
  tailer.tick()

  const board = createBoard(project, storage, bus, tailer, "boot", { now: () => clockMs, claudeBrokerDaemonAlive: () => true })
  const snap = await board.rebuild()
  const byId = new Map(snap.threads.map((v) => [v.id, v]))
  for (const slug of ["c-claude", "c-opencode", "c-codex", "c-agy"]) {
    assert.equal(byId.get(slug)?.needsYou, false, `${slug} out of human queue`)
    assert.equal(byId.get(slug)?.handoffToParent, true, `${slug} hands off to parent`)
  }
  assert.equal(byId.get("parent")?.queuedByChild, undefined, "parent is not queued for any limited child")
  assert.equal(byId.get("replacement")?.runtime, "running", "fresh Codex app-server child without transcript stays running")
  assert.equal(byId.get("replacement")?.handoffToParent, undefined, "running Codex app-server child does not hand off")

  const delivered: { from: ThreadMessageSender; to: string; message: string }[] = []
  const resumes: string[] = []
  const scheduler = createScheduler({
    storage, tailer, log: () => {}, wakeQuietWindowMs: 0, now: () => clockMs,
    resume: (slug) => void resumes.push(slug),
    boardThreads: async () => (await board.rebuild()).threads,
    deliverToThread: async (sent) => void delivered.push(sent),
  })
  await scheduler.tick()
  const bySlug = new Map(delivered.map((d) => [d.from.slug, d.message]))
  assert.deepEqual([...bySlug.keys()].sort(), ["c-agy", "c-claude", "c-codex", "c-opencode"])
  assert.match(bySlug.get("c-claude")!, /Claude 5-hour usage limit; Frizz auto-resume is armed for 2026-11-04 12:00 UTC/)
  assert.match(bySlug.get("c-opencode")!, /OpenCode weekly usage limit; Frizz auto-resume is armed for 2026-11-04 12:06 UTC/)
  assert.match(bySlug.get("c-codex")!, /Codex usage limit; Frizz auto-resume is armed once Codex capacity recovers/)
  assert.match(bySlug.get("c-agy")!, /Antigravity usage limit; Frizz auto-resume is armed for 2026-11-04 11:35 UTC/)

  // Replacement child takes over the paused OpenCode child: archives it, clears limitPause, and cancels auto-resume.
  const router = createRouter({
    project, storage, board, tailer, bus, backendFor,
    audit: { append: () => {} },
    transcriptChange: new Emitter<string[]>(),
    getSettings: () => ({ childThreads: true }),
  } as unknown as AppContext)
  const taken = await router.takeoverThread.handler({ input: { from: "replacement", source: "c-opencode" } })
  assert.equal(taken.slug, "c-opencode")
  assert.equal(storage.getSession("c-opencode")?.state, "archived")
  const afterTakeover = await board.rebuild()
  assert.equal(afterTakeover.threads.find((v) => v.id === "c-opencode")?.limitPause, undefined)
  assert.equal(liveChildThreads(storage.allSessions().filter((r) => r.parent_slug === "parent"), (s) => tailer.get(s), clockMs).has("c-opencode"), false)

  // Advance past all stated reset instants: the taken-over child must NOT auto-resume, while c-claude and c-agy do.
  clockMs = Date.parse("2026-11-04T12:15:00.000Z")
  await scheduler.tick()
  assert.equal(resumes.includes("c-opencode"), false, "taken-over child never auto-resumes")
  assert.equal(resumes.includes("c-claude"), true, "un-taken-over Claude child still auto-resumes on reset")
  assert.equal(resumes.includes("c-agy"), true, "un-taken-over Antigravity child still auto-resumes on reset")
  await scheduler.stop()
})

test("mid-turn child crashes (turn 1, turn 2, boot noTranscript) notify the parent once and leave liveChildThreads after reporting", async (t) => {
  const { storage, project } = sandbox(t)
  const T3 = "2026-11-04T10:25:00.000Z"
  const T4 = "2026-11-04T10:30:00.000Z"
  const nowMs = Date.parse(T4)
  storage.upsertSession(row("parent"))
  storage.setBackend("parent", "claude")
  storage.setClaudeRuntime("parent", "broker")

  const kids = ["turn1-crash", "turn2-crash-quiet", "turn2-crash-spoke", "boot-stall", "unread-rest"] as const
  for (const slug of kids) {
    storage.upsertSession(row(slug, slug === "unread-rest" ? { rested_at: T1 } : {}))
    storage.setBackend(slug, "claude")
    storage.setClaudeRuntime(slug, "broker")
    storage.setParentSlug(slug, "parent")
  }
  // Turn 2 crash had already reported Turn 1's done at T1; Turn 2 crashed before writing any prose.
  storage.markThreadDone("turn2-crash-quiet", "- Finished turn 1.", Date.parse(T1))
  storage.setChildReportedAt("turn2-crash-quiet", T1)
  storage.setChildReportedAt("turn2-crash-spoke", T1)

  const alive = new Set(["parent"])
  const map = new Map<string, SessionTelemetry>([
    ["parent", tele({ turn: "in-flight", lastUserAt: T0, lastActivityAt: T3 })],
    ["turn1-crash", tele({ turn: "in-flight", lastUserAt: T0, lastActivityAt: T1 })],
    ["turn2-crash-quiet", tele({ turn: "in-flight", lastUserAt: T2, lastAssistantAt: T1, lastActivityAt: T3, lastAssistant: "Finished turn 1." })],
    ["turn2-crash-spoke", tele({ turn: "in-flight", lastUserAt: T2, lastAssistantAt: "2026-11-04T10:22:00.000Z", lastActivityAt: T3, lastAssistant: "Working on part 2..." })],
    ["boot-stall", tele({ turn: "in-flight", noTranscript: true })],
    // unread-rest intentionally absent from `map` (server restart before tailer primed it)
  ])
  const tailer = tailerOf(map)
  const board = createBoard(project, storage, new Bus(), tailer, "boot", {
    now: () => nowMs,
    claudeBrokerDaemonAlive: (sid) => alive.has(sid.replace(/^sid-/, "")),
  })
  const snap = await board.rebuild()
  const byId = new Map(snap.threads.map((v) => [v.id, v]))

  assert.equal(byId.get("turn1-crash")?.crashed, true)
  assert.equal(byId.get("turn1-crash")?.handoffToParent, true)
  assert.equal(byId.get("turn1-crash")?.handoffRestAt, T1)
  assert.equal(byId.get("turn1-crash")?.needsYou, false)

  assert.equal(byId.get("turn2-crash-quiet")?.crashed, true)
  assert.equal(byId.get("turn2-crash-quiet")?.handoffToParent, true)
  assert.equal(byId.get("turn2-crash-quiet")?.handoffRestAt, T3)

  assert.equal(byId.get("turn2-crash-spoke")?.handoffRestAt, T3)

  assert.equal(byId.get("boot-stall")?.crashed, true)
  assert.equal(byId.get("boot-stall")?.handoffToParent, true)
  assert.equal(byId.get("boot-stall")?.handoffRestAt, T0)

  // Unread rest at server restart must NEVER fabricate a crash handoff.
  assert.equal(byId.get("unread-rest")?.handoffRestAt, undefined)
  assert.equal(byId.get("parent")?.queuedByChild, undefined)

  const delivered: { from: ThreadMessageSender; to: string; message: string }[] = []
  const scheduler = createScheduler({
    storage, tailer, log: () => {}, wakeQuietWindowMs: 0, now: () => nowMs,
    resume: () => {},
    wakeRuntimeState: (slug) => (alive.has(slug) ? "alive" : "dead"),
    boardThreads: async () => (await board.rebuild()).threads,
    lastAssistantText: (slug) => slug === "turn2-crash-spoke" ? "Working on part 2, full text." : "OLD TURN 1 TEXT",
    deliverToThread: async (sent) => void delivered.push(sent),
  })
  await scheduler.tick()
  const msgOf = (slug: string) => {
    const hits = delivered.filter((d) => d.from.slug === slug)
    assert.equal(hits.length, 1, `expected 1 delivery for ${slug}, got ${hits.length}`)
    assert.equal(hits[0]!.to, "parent")
    return hits[0]!.message
  }

  assert.match(msgOf("turn1-crash"), /its worker stopped mid-turn without signing off/)
  assert.match(msgOf("turn1-crash"), /\(It wrote nothing\.\)/)

  const quietMsg = msgOf("turn2-crash-quiet")
  assert.match(quietMsg, /its worker stopped mid-turn without signing off/)
  assert.doesNotMatch(quietMsg, /OLD TURN 1 TEXT|Finished turn 1|signed off as done/)

  const spokeMsg = msgOf("turn2-crash-spoke")
  assert.match(spokeMsg, /its worker stopped mid-turn without signing off/)
  assert.match(spokeMsg, /Working on part 2, full text\./)

  assert.match(msgOf("boot-stall"), /its worker stopped mid-turn without signing off/)
  assert.equal(delivered.some((d) => d.from.slug === "unread-rest"), false)

  // Second tick never double-delivers.
  await scheduler.tick()
  assert.equal(delivered.length, 4)

  // Once the crash has been reported, parking the parent on the dead child is rejected by both board and evalParkIntegrity.
  const parkedAt = new Date(nowMs - 5_000).toISOString()
  storage.setRestedAt("parent", parkedAt)
  map.set("parent", tele({
    lastUserAt: T1, lastAssistantAt: parkedAt,
    lastFence: { kind: "awaiting", body: "", hints: [{ kind: "thread", value: "turn1-crash" }, { kind: "status", value: "working" }, { kind: "for", value: "1h" }] },
  }))
  const corrections: string[] = []
  const parkScheduler = createScheduler({
    storage, tailer, log: () => {}, wakeQuietWindowMs: 0, now: () => nowMs,
    resume: (slug) => void corrections.push(slug),
    wakeRuntimeState: (slug) => (alive.has(slug) ? "alive" : "dead"),
    boardThreads: async () => (await board.rebuild()).threads,
    deliverToThread: async () => {},
  })
  await parkScheduler.tick()
  assert.deepEqual(corrections, ["parent"], "evalParkIntegrity refuses parking on an already-reported crashed child")

  await parkScheduler.stop()
  await scheduler.stop()
})

test("a mid-turn child cut off by a machine reboot (evalCutOffs resuming it) does not falsely notify its parent of a crash", async (t) => {
  const { storage, project } = sandbox(t)
  const bootedAt = Date.parse(T2)
  const nowMs = bootedAt + 10_000
  storage.upsertSession(row("parent"))
  storage.setBackend("parent", "claude")
  storage.setClaudeRuntime("parent", "broker")
  storage.upsertSession(row("rebooted"))
  storage.setBackend("rebooted", "claude")
  storage.setClaudeRuntime("rebooted", "broker")
  storage.setParentSlug("rebooted", "parent")

  const map = new Map<string, SessionTelemetry>([
    ["parent", tele({ turn: "in-flight", lastUserAt: T0, lastActivityAt: T2 })],
    ["rebooted", tele({ turn: "in-flight", lastUserAt: T0, lastActivityAt: T1 })],
  ])
  const tailer = tailerOf(map)
  const board = createBoard(project, storage, new Bus(), tailer, "boot", {
    now: () => nowMs,
    claudeBrokerDaemonAlive: (sid) => sid === "sid-parent",
  })
  const delivered: unknown[] = []
  const resumed: string[] = []
  const scheduler = createScheduler({
    storage, tailer, log: () => {}, wakeQuietWindowMs: 0, now: () => nowMs,
    machineBootedAtMs: () => bootedAt,
    wakeRuntimeState: (slug) => (slug === "parent" ? "alive" : "dead"),
    resume: (slug) => void resumed.push(slug),
    boardThreads: async () => (await board.rebuild()).threads,
    deliverToThread: async (sent) => void delivered.push(sent),
  })
  await scheduler.tick()
  assert.deepEqual(resumed, ["rebooted"], "evalCutOffs auto-resumes the pre-boot cut-off")
  assert.equal(delivered.length, 0, "parent is not sent a false crash notice while restart resume is queued")
  await scheduler.stop()
})

test("Codex bridge-only nativeFailure (policy error and usage limit, with lagging or absent rollout) notifies the parent once", async (t) => {
  const { storage, project } = sandbox(t)
  const nowMs = Date.parse(T2)
  storage.upsertSession(row("parent"))
  storage.setBackend("parent", "claude")
  storage.setClaudeRuntime("parent", "broker")

  for (const slug of ["codex-policy", "codex-turn1", "codex-limit"]) {
    storage.upsertSession(row(slug))
    storage.setBackend(slug, "codex")
    storage.setCodexRuntime(slug, "app-server")
    storage.setParentSlug(slug, "parent")
  }
  const map = new Map<string, SessionTelemetry>([
    ["parent", tele({ turn: "in-flight", lastUserAt: T0, lastActivityAt: T2 })],
    // Rollout still reads in-flight with no error record yet.
    ["codex-policy", tele({ turn: "in-flight", lastUserAt: T0, lastActivityAt: T0 })],
    // codex-turn1 deliberately has NO rollout telemetry yet at all.
    ["codex-limit", tele({ turn: "in-flight", lastUserAt: T0, lastActivityAt: T0 })],
  ])
  const liveness = (slug: string) => {
    if (slug === "codex-policy") return { bridgeTurn: false, ownedSince: T0, providerError: { code: "cyber_policy", message: "Blocked by cyber policy", details: "Request filtered.", at: T1 } }
    if (slug === "codex-turn1") return { bridgeTurn: false, ownedSince: T0, providerError: { code: "sandbox_error", message: "Sandbox failed to start", at: T1 } }
    if (slug === "codex-limit") return { bridgeTurn: false, ownedSince: T0, providerError: { code: "usage_limit_exceeded", message: "You've hit your usage limit.", at: T1 } }
    return undefined
  }
  const tailer = tailerOf(map)
  const board = createBoard(project, storage, new Bus(), tailer, "boot", {
    now: () => nowMs,
    claudeBrokerDaemonAlive: () => true,
    codexTurnLiveness: liveness,
  })
  const delivered: { from: ThreadMessageSender; to: string; message: string }[] = []
  const scheduler = createScheduler({
    storage, tailer, log: () => {}, wakeQuietWindowMs: 0, now: () => nowMs,
    resume: () => {},
    codexTurnLiveness: liveness,
    boardThreads: async () => (await board.rebuild()).threads,
    lastAssistantText: () => "STALE EARLIER BUBBLE",
    deliverToThread: async (sent) => void delivered.push(sent),
  })
  await scheduler.tick()
  const msgOf = (slug: string) => {
    const hits = delivered.filter((d) => d.from.slug === slug)
    assert.equal(hits.length, 1, `expected 1 delivery for ${slug}, got ${hits.length}`)
    assert.equal(hits[0]!.to, "parent")
    assert.doesNotMatch(hits[0]!.message, /STALE EARLIER BUBBLE/)
    return hits[0]!.message
  }

  assert.match(msgOf("codex-policy"), /it stopped on a provider error \(Blocked by cyber policy\)/)
  assert.match(msgOf("codex-policy"), /Request filtered\./)
  assert.match(msgOf("codex-turn1"), /it stopped on a provider error \(Sandbox failed to start\)/)
  assert.match(msgOf("codex-limit"), /stopped on its Codex usage limit; Frizz auto-resume is armed once Codex capacity recovers/)

  // Once the rollout catches up with the identical error (at an earlier/equal journal timestamp), never double-deliver.
  map.set("codex-policy", tele({ turn: "idle", lastUserAt: T0, lastActivityAt: T0, lastAssistantAt: T0, apiFault: true, providerError: { code: "cyber_policy", message: "Blocked by cyber policy", details: "Request filtered.", at: T0 } }))
  await scheduler.tick()
  assert.equal(delivered.length, 3)

  // Bridge-only non-limit error drops from liveChildThreads once reported, while bridge-only Codex limit stays live for auto-resume.
  const parkedAt = new Date(nowMs - 5_000).toISOString()
  storage.setRestedAt("parent", parkedAt)
  const parkFence = (slug: string) => ({
    kind: "awaiting" as const, body: "",
    hints: [{ kind: "thread" as const, value: slug }, { kind: "status" as const, value: "watching" }, { kind: "for" as const, value: "6h" }],
  })
  const corrections: string[] = []
  const parkScheduler = createScheduler({
    storage, tailer, log: () => {}, wakeQuietWindowMs: 0, now: () => nowMs,
    resume: (slug) => void corrections.push(slug),
    codexTurnLiveness: liveness,
    boardThreads: async () => (await board.rebuild()).threads,
    deliverToThread: async () => {},
  })
  map.set("parent", tele({ lastUserAt: T1, lastAssistantAt: parkedAt, lastFence: parkFence("codex-limit") }))
  await parkScheduler.tick()
  assert.deepEqual(corrections, [], "bridge-only Codex limit stays parkable while auto-resume is armed")

  map.set("parent", tele({ lastUserAt: T1, lastAssistantAt: new Date(nowMs - 4_000).toISOString(), lastFence: parkFence("codex-turn1") }))
  await parkScheduler.tick()
  assert.deepEqual(corrections, ["parent"], "reported bridge-only non-limit failure is no longer live")

  await parkScheduler.stop()
  await scheduler.stop()
})

test("real-transcript Claude authFault stays held on the human and lifts parent, while non-auth apiFault reports as a provider error to parent", async (t) => {
  const { dir, storage, project } = sandbox(t)
  const logDir = join(dir, "claude-logs")
  mkdirSync(logDir, { recursive: true })
  const claudeBackend = createClaudeBackend({ logDir })

  const atErr = "2026-11-04T10:05:00.000Z"
  const clockMs = Date.parse("2026-11-04T10:06:00.000Z")

  storage.upsertSession(row("parent"))
  storage.setBackend("parent", "codex")
  storage.setCodexRuntime("parent", "app-server")

  // 1. Claude expired sign-in (authFault) answering a peer steer from parent.
  storage.upsertSession(row("c-auth", { session_id: "sid-auth" }))
  storage.setBackend("c-auth", "claude")
  storage.setClaudeRuntime("c-auth", "broker")
  storage.setParentSlug("c-auth", "parent")
  writeFileSync(join(logDir, "sid-auth.jsonl"), [
    { type: "user", timestamp: T0, message: { role: "user", content: '<thread-message from-thread="parent" from-title="Parent">Continue</thread-message>' } },
    {
      type: "assistant", timestamp: atErr, isApiErrorMessage: true, error: "authentication_failed", apiErrorStatus: 401,
      message: { model: "<synthetic>", stop_reason: "stop_sequence", content: [{ type: "text", text: "Invalid API key · Please run /login" }] },
    },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n")

  // 2. Claude non-auth API failure (apiFault) answering a peer steer after a prior Turn-1 registered done.
  storage.upsertSession(row("c-api", { session_id: "sid-api" }))
  storage.setBackend("c-api", "claude")
  storage.setClaudeRuntime("c-api", "broker")
  storage.setParentSlug("c-api", "parent")
  storage.markThreadDone("c-api", "- Finished turn 1.", Date.parse(T0))
  writeFileSync(join(logDir, "sid-api.jsonl"), [
    { type: "user", timestamp: T0, message: { role: "user", content: '<thread-message from-thread="parent" from-title="Parent">Now do part 2</thread-message>' } },
    {
      type: "assistant", timestamp: atErr, isApiErrorMessage: true, error: "server_error", apiErrorStatus: 500,
      message: { model: "<synthetic>", stop_reason: "stop_sequence", content: [{ type: "text", text: "API Error: 500 Internal server error" }] },
    },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n")

  const bus = new Bus()
  const tailer = createTailer({
    project, storage, bus, backendFor: () => claudeBackend, sessionLogDir: logDir,
    onChange: () => {}, paneDead: () => false, now: () => clockMs,
  })
  tailer.tick()

  const board = createBoard(project, storage, bus, tailer, "boot", {
    now: () => clockMs,
    claudeBrokerDaemonAlive: () => true,
    codexTurnLiveness: (slug) => slug === "parent" ? { bridgeTurn: true, ownedSince: T0 } : undefined,
  })
  const snap = await board.rebuild()
  const byId = new Map(snap.threads.map((v) => [v.id, v]))

  // authFault stays held on the human and lifts the parent row (even on a peer-steered turn).
  assert.equal(byId.get("c-auth")?.needsYou, true, "expired Claude login stays held on the human")
  assert.equal(childHeldOnHuman(byId.get("c-auth")!), true, "expired login wears ! under parent")
  assert.equal(byId.get("c-auth")?.handoffToParent, undefined)
  assert.equal(byId.get("parent")?.needsYou, true)
  assert.equal(byId.get("parent")?.queuedByChild, true, "parent lifts into the human queue for child's authFault")

  // Non-auth apiFault hands off to the parent (even on a peer-steered turn with an older registered done).
  assert.equal(byId.get("c-api")?.needsYou, false)
  assert.equal(byId.get("c-api")?.handoffToParent, true)
  assert.equal(byId.get("c-api")?.lastFence, undefined, "stale Turn-1 done is suppressed by Turn-2 apiFault")

  const delivered: { from: ThreadMessageSender; to: string; message: string }[] = []
  const scheduler = createScheduler({
    storage, tailer, log: () => {}, wakeQuietWindowMs: 0, now: () => clockMs,
    resume: () => {},
    boardThreads: async () => (await board.rebuild()).threads,
    lastAssistantText: () => "STALE OLDER BUBBLE",
    deliverToThread: async (sent) => void delivered.push(sent),
  })
  await scheduler.tick()
  assert.deepEqual(delivered.map((d) => d.from.slug), ["c-api"], "only c-api hands off to parent; c-auth stays with the human")
  assert.match(delivered[0]!.message, /it stopped on a provider error \(API Error: 500 Internal server error\)/)
  assert.doesNotMatch(delivered[0]!.message, /came to rest without a sign-off|signed off as done|STALE OLDER BUBBLE/)
  await scheduler.stop()
})

// Keep the type import honest: the harness's storage is the real one.
void (null as unknown as Storage)
