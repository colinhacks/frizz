import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { boardQueuedThread, childThreadFooter, sectionOf, type BoardSnapshot, type DispatchInput, type ThreadMessageSender, type ThreadView } from "@frizz/shared"
import type { AuditRecord } from "./audit.ts"
import { createBoard, deriveChildHandoff, liftParentsOfHeldChildren, type BoardManager } from "./board.ts"
import { Bus, Emitter } from "./bus.ts"
import { liveChildThreads } from "./child-threads.ts"
import type { AppContext } from "./context.ts"
import type { DispatchOptions } from "./dispatch.ts"
import type { Project } from "./project.ts"
import { syncQuestionFences } from "./question-fences.ts"
import { createRouter } from "./router.ts"
import { createScheduler } from "./scheduler.ts"
import { createStorage, type SessionRow, type Storage } from "./storage.ts"
import type { SessionTelemetry, Tailer } from "./tailer.ts"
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

test("a child's rest that would have queued is its parent's; approvals, asks, secrets and limit stops stay with the human", () => {
  const base = {
    parentSlug: "parent", queuesForHuman: true, runtime: "turn-idle" as const, actionableInteraction: false,
    pendingAsk: false, faultStop: false, secretStanding: false,
  }
  assert.equal(deriveChildHandoff(base), true)
  assert.equal(deriveChildHandoff({ ...base, parentSlug: undefined }), false, "an orphan, or no child at all, queues as any thread does")
  assert.equal(deriveChildHandoff({ ...base, queuesForHuman: false }), false, "a quiet park tells nobody anything")
  for (const gate of [
    { runtime: "perm-prompt" as const }, { actionableInteraction: true }, { pendingAsk: true }, { faultStop: true }, { secretStanding: true },
  ]) assert.equal(deriveChildHandoff({ ...base, ...gate }), false, JSON.stringify(gate))
})

test("a parent waits on a child until the child's latest rest has been reported to it", () => {
  const children = [
    row("working"),
    row("parked"),
    row("reported", { child_reported_at: T1 }),
    row("rested-again", { child_reported_at: T1 }),
    row("archived", { state: "archived", archived: 1 }),
  ]
  const map = new Map<string, SessionTelemetry>([
    ["working", tele({ turn: "in-flight", lastAssistantAt: T1 })],
    ["parked", tele({ lastAssistantAt: T1 })],
    ["reported", tele({ lastAssistantAt: T1 })],
    ["rested-again", tele({ lastAssistantAt: T2 })],
    ["archived", tele({ lastAssistantAt: T1 })],
  ])
  assert.deepEqual([...liveChildThreads(children, (slug) => map.get(slug))].sort(), ["parked", "rested-again", "working"])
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
    view("snoozed", { snoozedUntil: T2 as ThreadView["snoozedUntil"] }), heldUnder("snoozed"),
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

// "UNTIL ACTIVITY" ON A PARENT WAITING ON ITS CHILD (2026-11-24). A parent that signed off while its child
// worked read "Nothing can wake it", because board.wakesOnItsOwn did not count child threads, so the
// snooze menu greyed the row out and the RPC refused it (maintainer, to the worker). The real board and the real RPC together, since the menu, the refusal and the
// queue all read the one view field.
test("a parent resting on a working child can be snoozed until activity, and the snooze lasts until the child reports", async (t) => {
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
  assert.equal(snoozed.bgSnoozed, true)
  assert.equal(snoozed.needsYou, false, "out of the queue while the child works")

  // The child rests and its handoff is reported: nothing of the parent's is out any more, so the snooze
  // stops holding and the thread comes back rather than hiding until someone looks.
  map.set("child", tele({ lastUserAt: T0, lastAssistantAt: T2 }))
  storage.setChildReportedAt("child", T2)
  const reported = await parent()
  assert.equal(reported.wakesOnItsOwn, undefined)
  assert.equal(reported.needsYou, true)
})

/** A router over one real storage whose dispatcher records what it is asked to start. */
function routerHarness(t: { after: (fn: () => void) => void }, childThreads: boolean) {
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
  storage.upsertSession(row("child"))
  const at = new Date(Date.now() + 7 * 86_400_000).toISOString()
  const fence = (body: string) => `\`\`\`question\n${body}\n\`\`\``
  const sightings = [{
    at,
    text: [
      fence("id: flag-name\nkind: choice\nquestion: Which name should the flag take?\noptions:\n  - label: --child\n    recommended: true\n  - label: --report-to"),
      fence("id: npm-otp\nkind: secret\nquestion: The npm one-time code"),
    ].join("\n\n"),
  }]
  const out = syncQuestionFences(storage, { slug: "child", spawnedAt: T0, sightings, childOf: { slug: "parent", title: "Triage the issues" } })
  assert.deepEqual(out.faults.map((f) => f.id), ["flag-name"])
  assert.match(out.faults[0]!.faults[0]!, /child thread of «Triage the issues»/)
  assert.deepEqual(storage.listThreadQuestions("child").map((q) => q.handle), ["npm-otp"])
})

test("the contract teaches child threads only while the experiment is on", () => {
  for (const kind of ["claude", "codex", "acp"] as const) {
    assert.doesNotMatch(buildWorkerPrompt(kind), /## Child threads/, kind)
    assert.match(buildWorkerPrompt(kind, { childThreads: true }), /## Child threads \(an experiment the operator switched on\)/, kind)
  }
})

// Keep the type import honest: the harness's storage is the real one.
void (null as unknown as Storage)
