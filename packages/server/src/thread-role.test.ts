import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { boardQueuedThread, childHeldOnHuman, type ThreadMessageSender, type ThreadView } from "@frizz/shared"
import { createBoard } from "./board.ts"
import { Bus, Emitter } from "./bus.ts"
import { childAwaitsAnswer, liveChildThreads, parentSlugAt } from "./child-threads.ts"
import type { AppContext } from "./context.ts"
import { humanStepId } from "./human-todos.ts"
import type { Project } from "./project.ts"
import { parentTimeline, syncQuestionFences } from "./question-fences.ts"
import { createRouter } from "./router.ts"
import { createScheduler } from "./scheduler.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import { applyEvent, newTailState, type SessionTelemetry, type Tailer } from "./tailer.ts"
import { createWakeDeliveryStore } from "./wake-store.ts"

// WHOSE CHILD A THREAD IS CAN CHANGE WHILE IT LIVES (`frizzctl adopt`, `frizzctl promote`, 2026-12-22). One
// project here is a real store, board, router and scheduler over a hand-fed tail, because what matters is the
// seam: the router moves one link, and the queue, the handoffs and the question rules must all follow it.

const BASE = Date.now() - 48 * 3_600_000
const at = (minutes: number) => new Date(BASE + minutes * 60_000).toISOString()
const tele = (over: Partial<SessionTelemetry> = {}): SessionTelemetry =>
  ({ turn: "idle", permPrompt: false, subAgents: [], bgShells: [], pendingQuestion: false, lastUserAt: at(0), lastAssistantAt: at(5), ...over })
const awaiting = (value: string) => ({ kind: "awaiting" as const, body: "", hints: [{ kind: "status" as const, value }] })

function world(t: { after: (fn: () => void) => void }, childThreads = true) {
  const dir = mkdtempSync(join(tmpdir(), "frizz-thread-role-"))
  const storage = createStorage(join(dir, "ui.db"), "p")
  const project: Project = { dir, id: "p", name: "fixture", label: "fixture", stateDir: dir, cwdSlug: "fixture" }
  const tails = new Map<string, SessionTelemetry>()
  const tailer = {
    get: (slug: string) => tails.get(slug), foreignIds: () => [], subAgent: () => undefined,
    forget: () => {}, start: () => {}, stop: () => {}, tick: () => {},
  } as unknown as Tailer
  const bus = new Bus()
  const board = createBoard(project, storage, bus, tailer, "boot")
  const told: { slug: string; text: string }[] = []
  let refuseDelivery = false
  const enders: (() => void)[] = []
  const router = createRouter({
    project, storage, board, tailer, bus, interactions: storage.interactions, transcriptChange: new Emitter<string[]>(),
    endWithContext: (fn: () => void) => void enders.push(fn),
    getSettings: () => ({ permissionMode: "bypassPermissions", childThreads }),
    scheduler: { kick: () => {}, handOffChildRest: (slug: string) => scheduler.handOffChildRest!(slug) }, audit: { append: () => {} }, activeTenants: () => [],
    codexAppServer: {
      binding: (slug: string) => ({ state: "active", currentTurnId: tails.get(slug)?.turn === "in-flight" ? "turn-1" : null }), turnLiveness: () => undefined, resumeOwnedSession: async () => {},
      followUp: async (input: { threadSlug: string; text?: string; message?: string; prompt?: string }) => {
        if (refuseDelivery) throw new Error("the worker is gone")
        told.push({ slug: input.threadSlug, text: JSON.stringify(input) })
      },
      interrupt: async () => {},
    },
    antigravityBridge: {
      isEnding: () => false, accountSwitchHold: () => undefined, commands: () => [],
      followUp: async (input: { threadSlug: string; text: string }) => {
        told.push({ slug: input.threadSlug, text: input.text })
        return { agySessionId: "agy-1" }
      },
    },
  } as unknown as AppContext)
  const handed: { from: ThreadMessageSender; to: string; message: string }[] = []
  const woken: string[] = []
  const scheduler = createScheduler({
    storage, tailer, resume: (slug) => void woken.push(slug), log: () => {}, wakeQuietWindowMs: 0, wakeRuntimeState: () => "alive",
    boardThreads: async () => (await board.rebuild()).threads,
    lastAssistantText: () => "The resolver is fixed.",
    deliverToThread: async (sent) => void handed.push(sent),
  })
  t.after(async () => {
    await scheduler.stop()
    for (const end of enders) end()
    storage.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = (slug: string, tail: Partial<SessionTelemetry> = {}, over: Partial<SessionRow> = {}) => {
    storage.upsertSession({
      slug, session_id: `sid-${slug}`, thread_name: `frizz-${slug}`, spawned_at: at(0), last_read_at: null, unread: 0, exited: 0,
      archived: 0, rested_at: null, title_auto: 0, title: `The ${slug}`, state: "open", meta: null, seen_at: null, transcript_id: null, ...over,
    })
    storage.setBackend(slug, "codex")
    storage.setCodexRuntime(slug, "app-server")
    tails.set(slug, tele(tail))
  }
  const view = async (slug: string): Promise<ThreadView> => (await board.rebuild()).threads.find((v) => v.id === slug)!
  const input = (from: string, thread: string, humanAsked?: true) => ({ input: { from, thread, ...(humanAsked ? { humanAsked } : {}) } })
  /** The worker read what Frizz sent it and came to rest again. */
  const restAgain = (slug: string, over: Partial<SessionTelemetry> = {}) => {
    storage.setDeliveryLedger(slug, null)
    tails.set(slug, { ...tails.get(slug)!, lastUserAt: new Date(Date.now() - 1000).toISOString(), lastAssistantAt: new Date().toISOString(), ...over })
  }
  return {
    storage, tails, scheduler, router, told, handed, woken, thread, view, restAgain,
    adopt: (from: string, target: string, humanAsked?: true) => router.adoptChildThread.handler(input(from, target, humanAsked)),
    promote: (from: string, target: string, humanAsked?: true) => router.promoteChildThread.handler(input(from, target, humanAsked)),
    refuseDelivery: () => { refuseDelivery = true },
  }
}

const question = (id: string) => JSON.stringify({ question: "Which store?", kind: "question", handle: id, options: [{ label: "SQLite" }, { label: "JSON" }] })

test("adopting a running thread moves its parent link alone, and tells it once what being a child means", async (t) => {
  const w = world(t)
  w.thread("lead")
  w.thread("worker", { turn: "in-flight" })
  w.storage.armThreadTimer({ id: "tmr_1", slug: "worker", prompt: "Look again", fireAtMs: Date.now() + 3_600_000, createdAtMs: BASE })
  w.storage.armPrWatch({ id: "prw_1", slug: "worker", owner: "acme", repo: "app", number: 391, createdAtMs: BASE, expiresAtMs: Date.now() + 86_400_000 })
  w.storage.upsertThreadWorktree({ id: "wtr_1", slug: "worker", path: "/Users/me/app", base: "main", createdAtMs: BASE })
  const before = w.storage.getSession("worker")!
  const { slug, delivery, questions, steps, why } = await w.adopt("lead", "worker")
  assert.deepEqual({ slug, delivery, questions, steps, why }, { why: undefined, slug: "worker", delivery: "running", questions: [], steps: 0 })

  const { parent_slug, parent_changes, ...after } = w.storage.getSession("worker")!
  assert.equal(parent_slug, "lead")
  for (const key of ["session_id", "exited", "state", "spawned_at", "permission_mode"] as const) assert.equal(after[key], before[key], key)
  assert.deepEqual(w.storage.listThreadTimers("worker", { armedOnly: true }).map((r) => r.id), ["tmr_1"])
  assert.deepEqual(w.storage.listPrWatches("worker", { armedOnly: true }).map((r) => r.id), ["prw_1"])
  assert.equal((await w.view("worker")).parentSlug, "lead")
  assert.deepEqual(w.told.map((m) => m.slug), ["worker"])
  assert.match(w.told[0]!.text, /from-thread=.{0,2}lead/)
  assert.match(w.told[0]!.text, /never in a ```question fence/)
  assert.doesNotMatch(w.told[0]!.text, /rest on plain prose/, "it is told to sign off, and nothing in the same message says not to")
})

test("what a thread had put to the human stays with them once it is adopted, while its rests go to its parent", async (t) => {
  const w = world(t)
  const step = { id: humanStepId("Approve the deploy"), text: "Approve the deploy", listedAt: BASE, listed: true }
  w.thread("lead", { turn: "in-flight" })
  w.thread("worker", { humanSteps: [step], humanStepsAt: BASE, restFromAt: at(0), restFromSpawner: true })
  w.storage.askThreadQuestion({ id: "qst_1", slug: "worker", spec: question("store"), askedAtMs: BASE + 60_000, handle: "store" })
  const adopted = await w.adopt("lead", "worker")
  assert.deepEqual([adopted.questions, adopted.steps], [["store"], 1])
  assert.match(w.told[0]!.text, /open question \(`store`\) and the step you handed over/)
  assert.equal(w.storage.listThreadQuestions("worker", { openOnly: true }).length, 1, "the card is not withdrawn")

  w.restAgain("worker", { lastFence: awaiting("needs_input") })
  const worker = await w.view("worker")
  assert.equal(childHeldOnHuman(worker), true, "the human still sees it needs them")
  assert.equal(worker.handoffToParent, true, "and its parent hears of the rest as well")
  assert.equal(boardQueuedThread(worker), false)
  const lead = await w.view("lead")
  assert.deepEqual([lead.needsYou, lead.queuedByChild], [true, true])

  await w.scheduler.tick()
  assert.equal(w.handed.length, 1)
  assert.match(w.handed[0]!.message, /Already with the human, from before it was your child: its question `store` and 1 step\./)
  // Its answer will wake it, so a parent parked on it is waiting on something.
  const live = () => [...liveChildThreads([w.storage.getSession("worker")!], (s) => w.tails.get(s), Date.now(), undefined, childAwaitsAnswer(w.storage))]
  assert.deepEqual(live(), ["worker"])
  w.storage.answerThreadQuestion("qst_1", JSON.stringify({ q: "SQLite" }), Date.now())
  assert.deepEqual(live(), [])
})

// What a child put to the human stays owed by the human, and the board read that as "this rest is a handoff" at
// EVERY later rest: an adopted thread waiting on its question woke its parent for each note it wrote a sibling, and
// for each quiet wait (2026-12-23). A rest is judged for the parent on what it says to the parent.
const APPROVE = { id: humanStepId("Approve the deploy"), text: "Approve the deploy", listedAt: BASE, listed: true }
const OWED_BY_HUMAN: Record<string, { adopted: boolean; before: Partial<SessionTelemetry> }> = {
  "a question it asked before it was adopted": { adopted: true, before: { handoffAt: at(5) } },
  "steps it listed before it was adopted": { adopted: true, before: { handoffAt: at(5), humanSteps: [APPROVE], humanStepsAt: BASE } },
  "steps it handed its parent": { adopted: false, before: {} },
}
for (const [what, { adopted, before }] of Object.entries(OWED_BY_HUMAN)) {
  test(`a child's quiet rests are its own while the human owes it ${what}`, async (t) => {
    const w = world(t)
    w.thread("lead", { turn: "in-flight" })
    w.thread("worker", { restFromAt: at(0), restFromSpawner: true, ...before })
    if (adopted) {
      if (!before.humanSteps) w.storage.askThreadQuestion({ id: "qst_1", slug: "worker", spec: question("store"), askedAtMs: Date.parse(at(5)), handle: "store" })
      await w.adopt("lead", "worker")
    } else w.storage.setParentSlug("worker", "lead")
    const rest = async (over: Partial<SessionTelemetry>) => {
      w.restAgain("worker", { peerTurn: false, lastFence: undefined, ...over })
      assert.equal(childHeldOnHuman(await w.view("worker")), adopted, "only what the human was asked holds it on them, whatever it rests on")
      await w.scheduler.tick()
      return w.handed.length
    }
    const handsOver = () => {
      const now = new Date().toISOString()
      return { lastFence: awaiting("needs_input"), handoffAt: now, lastAssistantAt: now }
    }
    assert.equal(await rest(handsOver()), 1, "its handoff goes to its parent")
    assert.equal(await rest({ peerTurn: true }), 1, "a reply to a sibling is the sibling's")
    w.storage.armThreadTimer({ id: "tmr_1", slug: "worker", prompt: "Look again", fireAtMs: Date.now() + 3_600_000, createdAtMs: Date.now() })
    const wait = { kind: "awaiting" as const, body: "", hints: [{ kind: "timer" as const, value: "tmr_1" }, { kind: "status" as const, value: "watching" }, { kind: "for" as const, value: "2h" }] }
    assert.equal(await rest({ lastFence: wait }), 1, "a wait of its own tells its parent nothing")
    assert.equal(await rest(handsOver()), 2, "and its next handoff does again")
  })
}

test("a promoted child queues for the human again, and is told so", async (t) => {
  const w = world(t)
  w.thread("lead", { turn: "in-flight" })
  w.thread("worker", { lastFence: awaiting("needs_input") })
  w.storage.setParentSlug("worker", "lead")
  assert.equal((await w.view("worker")).needsYou, false)
  const promoted = await w.promote("lead", "worker")
  assert.deepEqual([promoted.delivery, promoted.parent.slug], ["resting", "lead"])
  w.restAgain("worker")
  const view = await w.view("worker")
  assert.equal(view.parentSlug, undefined)
  assert.equal(view.handoffToParent, undefined)
  assert.equal(boardQueuedThread(view), true)
  assert.deepEqual(w.told.map((m) => m.slug), ["worker"], "the parent did it, so nobody else is told")
  assert.match(w.told[0]!.text, /NO LONGER A CHILD THREAD of this one/)
  assert.doesNotMatch(w.told[0]!.text, /rest on plain prose/)
  await w.scheduler.tick()
  assert.equal(w.handed.length, 0, "a former parent hears nothing more")
})

test("a child cannot leave by itself; when the human asked, it goes and its parent is told", async (t) => {
  const w = world(t)
  for (const slug of ["lead", "worker", "other"]) w.thread(slug)
  w.storage.setParentSlug("worker", "lead")
  for (const by of ["worker", "other"]) await assert.rejects(w.promote(by, "worker"), /which decides that: ask it with `frizzctl steer lead`/)
  assert.equal(w.storage.getSession("worker")!.parent_slug, "lead")
  assert.equal((await w.promote("worker", "worker", true)).delivery, "self")
  assert.deepEqual(w.told.map((m) => m.slug), ["lead"])
  assert.match(w.told[0]!.text, /NO LONGER YOUR CHILD THREAD, as the human asked/)
  assert.match(w.told[0]!.text, /rest on plain prose/, "the parent's own role is what it was")
  await assert.rejects(w.promote("lead", "worker"), /is not a child thread/)
})

test("every adoption that makes no sense is refused with its reason, and changes nothing", async (t) => {
  const w = world(t)
  for (const slug of ["lead", "mine", "theirs", "boss", "grown", "kid", "finished", "free"]) w.thread(slug)
  w.storage.setParentSlug("mine", "lead")
  w.storage.setParentSlug("theirs", "boss")
  w.storage.setParentSlug("kid", "grown")
  w.storage.setState("finished", "archived")
  const refused: [string, string, RegExp][] = [
    ["lead", "lead", /cannot be its own child/],
    ["lead", "mine", /already your child thread/],
    ["lead", "theirs", /already a child thread, of «The boss»/],
    ["lead", "grown", /has a child thread of its own \(`kid`\)/],
    ["lead", "finished", /is marked done/],
    ["mine", "free", /itself a child thread, of «The lead»/],
    ["lead", "nobody", /no thread `nobody`/],
  ]
  const links = () => ["lead", "mine", "theirs", "boss", "grown", "kid", "finished", "free"].map((s) => w.storage.getSession(s)!.parent_slug ?? null)
  const before = links()
  for (const [from, target, why] of refused) await assert.rejects(w.adopt(from, target, true), why, `${from} → ${target}`)
  assert.deepEqual(links(), before)
  assert.deepEqual(w.told, [])
  // A child that has finished is no reason to refuse its parent.
  w.storage.setState("kid", "archived")
  assert.equal((await w.adopt("lead", "grown")).slug, "grown")

  const off = world(t, false)
  off.thread("lead")
  off.thread("free")
  await assert.rejects(off.adopt("lead", "free"), /switched off/)
})

test("a thread the human is using is adopted only when they asked for it", async (t) => {
  const w = world(t)
  const recent = new Date(Date.now() - 600_000).toISOString()
  w.thread("lead")
  w.thread("typed", { restFromAt: recent })
  w.thread("pinned", {}, {})
  w.storage.setPinnedAt("pinned", at(1))
  w.thread("answered")
  w.storage.askThreadQuestion({ id: "qst_a", slug: "answered", spec: question("store"), askedAtMs: BASE, handle: "store" })
  w.storage.answerThreadQuestion("qst_a", JSON.stringify({ q: "SQLite" }), Date.now() - 600_000)
  w.thread("replied", { restFromAt: at(0), lastFence: awaiting("needs_input") })
  w.thread("spawned", { restFromAt: recent, restFromSpawner: true, lastFence: awaiting("needs_input") })
  w.thread("quiet", { turn: "in-flight", restFromAt: at(0) })
  for (const [slug, why] of [["typed", /last wrote to it 10m ago/], ["pinned", /pinned it/], ["answered", /last wrote to it 10m ago/], ["replied", /in the human's queue/]] as const) {
    await assert.rejects(w.adopt("lead", slug), why, slug)
    assert.equal(w.storage.getSession(slug)!.parent_slug ?? null, null)
  }
  for (const slug of ["spawned", "quiet"]) assert.equal((await w.adopt("lead", slug)).slug, slug)
  await w.adopt("lead", "typed", true)
  assert.match(w.told.at(-1)!.text, /as the human asked/)
})

test("a thread that cannot be told is still adopted, and the caller hears that it was not told", async (t) => {
  const w = world(t)
  w.thread("lead")
  w.thread("worker")
  w.refuseDelivery()
  const adopted = await w.adopt("lead", "worker")
  assert.equal(adopted.delivery, "untold")
  assert.match(adopted.why ?? "", /worker is gone/)
  assert.equal(w.storage.getSession("worker")!.parent_slug, "lead")
})

test("a question is judged by whose child the thread was when it wrote it, however often that changed", (t) => {
  const { storage, thread } = world(t)
  thread("lead")
  thread("worker")
  const ask = (m: number, id: string) => ({ at: at(m), text: `\`\`\`question\nid: ${id}\nkind: text\nquestion: What about ${id}?\n\`\`\`` })
  const sightings = [ask(1, "free-1"), ask(3, "child-1"), ask(5, "free-2"), ask(7, "child-2")]
  const sync = (upTo: number) => {
    const row = storage.getSession("worker")!
    return syncQuestionFences(storage, { slug: "worker", spawnedAt: row.spawned_at, sightings: sightings.slice(0, upTo), childOf: parentTimeline(storage, row) }).faults
  }
  const asked = () => storage.listThreadQuestions("worker").map((q) => q.handle).sort()
  assert.deepEqual(sync(1), [])
  storage.changeParent("worker", "lead", at(2))
  assert.deepEqual(sync(2).map((f) => f.id), ["child-1"])
  assert.match(sync(2)[0]!.faults[0]!, /goes to your PARENT/)
  storage.changeParent("worker", null, at(4))
  assert.deepEqual(sync(3).map((f) => f.id), ["child-1"], "a refused question does not come alive when the child is promoted")
  assert.match(sync(3)[0]!.faults[0]!, /you no longer report to that thread/)
  storage.changeParent("worker", "lead", at(6))
  assert.deepEqual(sync(4).map((f) => f.id), ["child-1", "child-2"])
  assert.deepEqual(asked(), ["free-1", "free-2"])
  // A parent that is forgotten lets its children go the same way: on the record.
  storage.forgetSession("lead")
  const orphan = storage.getSession("worker")!
  assert.equal(orphan.parent_slug, null)
  assert.equal(parentSlugAt(orphan, Date.parse(at(3))), "lead")
  sync(4)
  assert.deepEqual(asked(), ["free-1", "free-2"])
})

// A parent may run its work through one long-lived child that nudges the others, each on the harness that suits it.
test("children of one parent message, ask and watch each other on any harness, and their parent hears none of it", async (t) => {
  const w = world(t)
  w.thread("lead", { turn: "in-flight" })
  w.thread("orchestrator", { lastFence: awaiting("watching") })
  w.thread("issues", { lastFence: awaiting("watching") })
  w.storage.setBackend("issues", "antigravity")
  for (const slug of ["orchestrator", "issues"]) {
    await w.adopt("lead", slug)
    // Each read that it is a child now, and parked again on its own watch.
    w.restAgain(slug)
  }
  w.told.length = 0

  await w.router.steerThread.handler({ input: { from: "orchestrator", to: "issues", message: "Take the crash report first." } })
  const asked = await w.router.askThread.handler({ input: { from: "issues", to: "orchestrator", question: "Is the parser yours?" } })
  await w.router.replyThreadAsk.handler({ input: { from: "orchestrator", id: asked.id, answer: "Yes." } })
  assert.deepEqual(w.told.map((m) => m.slug), ["issues", "orchestrator", "issues"], "each message wakes the one it is for")
  const watch = await w.router.addOwnThreadWatch.handler({ input: { slug: "orchestrator", target: "issues", for: "1d" } })
  assert.equal(watch.watches.length, 1)
  await w.router.addOwnBoardWatch.handler({ input: { slug: "orchestrator", for: "1d" } })
  const { threads } = await w.router.listThreads.handler({ input: {} })
  assert.deepEqual(threads.find((row) => row.slug === "lead")?.children?.map((c) => c.slug).sort(), ["issues", "orchestrator"])

  // Each settles what it was told and rests: in plain words, or on its own watch again.
  w.restAgain("issues", { peerTurn: true, lastFence: undefined })
  w.restAgain("orchestrator", { peerTurn: true })
  await w.scheduler.tick()
  assert.equal(w.handed.length, 0)
  // Work it finished for a sibling is still its parent's to hear, even when another message for it arrives
  // before Frizz's next sweep: that message moves it on to an answer nobody hands anyone.
  w.restAgain("issues", { peerTurn: true, lastFence: { kind: "done", body: "- Fixed the crash.", hints: [] } })
  await w.router.steerThread.handler({ input: { from: "orchestrator", to: "issues", message: "Take the next one." } })
  assert.deepEqual(w.handed.map((h) => [h.from.slug, h.to]), [["issues", "lead"]])
  await w.scheduler.tick()
  w.restAgain("issues", { peerTurn: true, lastFence: undefined })
  await w.scheduler.tick()
  assert.equal(w.handed.length, 1)
})

// A CI watcher rested on a run; the run ended, and the report was waiting out the spacing between wakes when a
// sibling wrote. Handing the rest over ahead of that message sent the parent a bare fence (2026-12-23).
test("a child's quiet wait is not a handoff while a wake of its own is coming, whoever writes to it", async (t) => {
  const w = world(t)
  const quietWait = {
    kind: "awaiting" as const, body: "",
    hints: [{ kind: "run" as const, value: "acme/app/actions/runs/77" }, { kind: "status" as const, value: "working" }, { kind: "for" as const, value: "2h" }],
  }
  w.thread("lead", { turn: "in-flight" })
  for (const slug of ["watcher", "sibling"]) {
    w.thread(slug)
    w.storage.setParentSlug(slug, "lead")
  }
  const restedAt = Date.now() - 4 * 60_000
  w.tails.set("sibling", tele({ turn: "in-flight" }))
  w.tails.set("watcher", tele({ lastUserAt: new Date(restedAt - 1000).toISOString(), lastAssistantAt: new Date(restedAt).toISOString(), lastFence: quietWait }))
  const outbox = createWakeDeliveryStore(w.storage.scope)
  const wakeAt = (n: number, atMs: number) => outbox.enqueue({
    id: `wake-${n}`, slug: "watcher", sessionId: "sid-watcher", fenceId: `prwatch:rnw_${n}:1`, hintKey: `prwatch:rnw_${n}`, message: "PASSED", reason: "run passed",
  }, atMs).delivery
  wakeAt(1, restedAt - 10_000)
  outbox.claim("test", restedAt - 10_000, restedAt, 5)
  outbox.acknowledge("wake-1", "test", restedAt - 10_000)
  const wake = wakeAt(2, restedAt + 60_000)
  await w.router.steerThread.handler({ input: { from: "sibling", to: "watcher", message: "Watch main's next run too." } })
  assert.equal(w.handed.length, 0)

  // Nothing is coming and it still has not settled: now its parent hears, and hears why.
  outbox.supersede(wake.id, Date.now(), "test")
  w.storage.setDeliveryLedger("watcher", null)
  await w.router.steerThread.handler({ input: { from: "sibling", to: "watcher", message: "And the one after." } })
  assert.equal(w.handed.length, 1)
  assert.match(w.handed[0]!.message, /it says it is still waiting, but nothing live answers to `runs: \[acme\/app\/actions\/runs\/77\]`/)
})

// The usual advice under another thread's message is to steer the answer back and rest on plain prose. A child
// whose sign-off already goes to its parent then sent one result twice (2026-12-23).
test("only its parent's message tells a child that its sign-off is the answer", async (t) => {
  const w = world(t)
  for (const slug of ["lead", "sibling", "worker"]) w.thread(slug)
  for (const slug of ["sibling", "worker"]) w.storage.setParentSlug(slug, "lead")
  const answersBySigningOff = async (from: string, to: string) => {
    w.told.length = 0
    await w.router.steerThread.handler({ input: { from, to, message: "Fix the resolver too." } })
    assert.deepEqual(w.told.map((m) => m.slug), [to])
    const signOff = /your sign-off already goes to it/.test(w.told[0]!.text)
    assert.equal(/To answer it, or to send that thread anything/.test(w.told[0]!.text), !signOff, "never both")
    return signOff
  }
  assert.equal(await answersBySigningOff("lead", "worker"), true)
  assert.equal(await answersBySigningOff("sibling", "worker"), false)
  assert.equal(await answersBySigningOff("worker", "lead"), false)
  await w.promote("lead", "worker")
  assert.equal(await answersBySigningOff("lead", "worker"), false, "it reports to the human now")
})

test("a child's rest is handed over at the next sweep, however lately a wake of its own started the turn", async (t) => {
  const w = world(t)
  w.thread("lead", { turn: "in-flight" })
  w.thread("worker", { turn: "in-flight" })
  w.storage.setParentSlug("worker", "lead")
  w.storage.setBackend("worker", "claude")
  w.storage.setClaudeRuntime("worker", "broker")
  // The timer that woke it: sent, and open until its delivery is confirmed a minute later.
  w.storage.armThreadTimer({ id: "tmr_1", slug: "worker", prompt: "Look again.", fireAtMs: Date.now() - 5_000, createdAtMs: Date.now() - 6_000 })
  await w.scheduler.tick()
  assert.deepEqual(w.woken, ["worker"])
  const open = () => w.storage.db.prepare("SELECT state FROM wake_delivery WHERE project_id = ? AND thread_slug = ?").all(w.storage.projectId, "worker")
  assert.deepEqual(open(), [{ state: "leased" }])
  w.restAgain("worker", { turn: "idle", lastFence: { kind: "done", body: "- Looked again.", hints: [] } })
  await w.scheduler.tick()
  assert.deepEqual(w.handed.map((h) => h.from.slug), ["worker"])
})

// A child that signed off and is woken by its own watcher used to send its parent the same handoff at every wake.
const NO_NEWS: Record<string, { first: Partial<SessionTelemetry>; again: Partial<SessionTelemetry>; done?: true }> = {
  "a done that still stands": { done: true, first: { restFromAt: at(0) }, again: { restFromAt: at(0) } },
  "the fence of a handoff alone": { first: { lastFence: awaiting("needs_input"), lastNewsRestAt: at(5) }, again: { lastFence: awaiting("needs_input"), lastAssistantFenceAlone: true, lastNewsRestAt: at(5) } },
}
for (const [what, shape] of Object.entries(NO_NEWS)) {
  test(`a parent is not sent ${what} again when its child wakes with nothing new`, async (t) => {
    const w = world(t)
    w.thread("lead", { turn: "in-flight" })
    w.thread("worker", shape.first)
    w.storage.setParentSlug("worker", "lead")
    if (shape.done) w.storage.markThreadDone("worker", "- Fixed the resolver.", Date.parse(at(4)))
    const rest = async (minute: number, over: Partial<SessionTelemetry>) => {
      w.tails.set("worker", tele({ lastUserAt: at(minute - 1), lastAssistantAt: at(minute), ...over }))
      await w.scheduler.tick()
      return w.handed.length
    }
    // A stop reported before the handoff ever was does not count as having told it.
    const fault = { apiFault: true, lastAssistant: "API Error: 500", lastNewsRestAt: at(4) }
    assert.equal(await rest(4.5, fault), 1)
    assert.equal(await rest(5, shape.first), 2)
    for (const minute of [10, 20, 30]) assert.equal(await rest(minute, shape.again), 2, "nothing new")
    const row = w.storage.getSession("worker")!
    assert.equal(row.child_reported_at, at(30), "the rest counts as told, so a park on the child does not wait on it")
    // A sibling's message is not the parent's; what the parent sends is owed an answer, however short.
    const fenceAlone = { lastFence: awaiting("needs_input"), lastAssistantFenceAlone: true, lastNewsRestAt: at(5) }
    assert.equal(await rest(33, { ...fenceAlone, peerTurn: true }), 2, "a sibling's nudge brought nothing new")
    w.storage.recordThreadSteer({ slug: "lead", toProject: "p", toSlug: "worker", sentAtMs: Date.parse(at(35)) })
    assert.equal(await rest(36, { ...fenceAlone, peerTurn: true }), 3, "the parent wrote to it")
    assert.equal(await rest(38, fenceAlone), 3, "and has its answer")
    assert.equal(await rest(40, { ...shape.again, ...fault }), 4, "a stop is always news")
    // Another parent has heard none of it.
    w.thread("next", { turn: "in-flight" })
    w.storage.changeParent("worker", "next", at(45))
    assert.equal(await rest(50, shape.again), 5)
    assert.equal(w.handed.at(-1)!.to, "next")
  })
}

test("the fold remembers the newest rest that said something, past the rests on a fence alone", () => {
  const state = newTailState("t", "sid", "/x")
  const turn = (minute: number, finalText: string) => {
    applyEvent(state, { kind: "user-message", text: "wake", synthetic: true, at: at(minute - 1) })
    applyEvent(state, { kind: "turn-end", finalText, at: at(minute) })
    return state.lastNewsRestAt
  }
  const alone = "```awaiting\nstatus: needs_input\n```"
  assert.equal(turn(5, `The draft is ready to read.\n\n${alone}`), at(5))
  assert.equal(turn(10, alone), at(5))
  assert.equal(turn(15, "The second draft is ready."), at(15))
})
