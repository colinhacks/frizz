import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { boardQueuedThread, childHeldOnHuman, stripHumanGapNote, stripWakeDeliveryToken, stripWakeTimeHeader, type ThreadMessageSender, type ThreadView } from "@frizz/shared"
import { createBoard } from "./board.ts"
import { Bus, Emitter } from "./bus.ts"
import { childAwaitsAnswer, liveChildThreads, parentSlugAt } from "./child-threads.ts"
import type { AppContext } from "./context.ts"
import { humanStepId } from "./human-todos.ts"
import type { Project } from "./project.ts"
import { parentTimeline, syncQuestionFences } from "./question-fences.ts"
import { createRouter } from "./router.ts"
import { createScheduler, type HeldThreadMessage } from "./scheduler.ts"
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
  let clockOffsetMs = 0
  const nowMs = () => Date.now() + clockOffsetMs
  const board = createBoard(project, storage, bus, tailer, "boot", { now: nowMs, claudeBrokerDaemonAlive: () => true })
  const told: { slug: string; text: string }[] = []
  let refuseDelivery = false
  const enders: (() => void)[] = []
  const router = createRouter({
    project, storage, board, tailer, bus, interactions: storage.interactions, transcriptChange: new Emitter<string[]>(),
    endWithContext: (fn: () => void) => void enders.push(fn),
    getSettings: () => ({ permissionMode: "bypassPermissions", childThreads }),
    scheduler: {
      kick: () => {},
      handOffChildRest: (slug: string) => scheduler.handOffChildRest!(slug),
      holdThreadMessage: (msg: HeldThreadMessage) => scheduler.holdThreadMessage!(msg),
    },
    audit: { append: () => {} }, activeTenants: () => [],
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
  const woken: { slug: string; message: string }[] = []
  let handoffsFail = false
  const scheduler = createScheduler({
    storage, tailer, now: nowMs, resume: (slug, message) => void woken.push({ slug, message }), log: () => {}, wakeQuietWindowMs: 0, wakeRuntimeState: () => "alive",
    boardThreads: async () => (await board.rebuild()).threads,
    lastAssistantText: () => "The resolver is fixed.",
    deliverToThread: async (sent) => {
      if (handoffsFail) throw new Error("the worker is gone")
      handed.push(sent)
    },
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
    tails.set(slug, { ...tails.get(slug)!, lastUserAt: new Date(nowMs() - 1000).toISOString(), lastAssistantAt: new Date(nowMs()).toISOString(), ...over })
  }
  return {
    storage, tails, scheduler, router, told, handed, woken, thread, view, restAgain,
    advance: (ms: number) => { clockOffsetMs += ms },
    nowMs,
    adopt: (from: string, target: string, humanAsked?: true) => router.adoptChildThread.handler(input(from, target, humanAsked)),
    promote: (from: string, target: string, humanAsked?: true) => router.promoteChildThread.handler(input(from, target, humanAsked)),
    refuseDelivery: () => { refuseDelivery = true },
    failHandoffs: (fail: boolean) => { handoffsFail = fail },
    open: (slug: string) => storage.listThreadQuestions(slug, { openOnly: true }).map((q) => q.handle),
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

test("a thread's open question becomes its parent's once it is adopted, and its steps stay with the human", async (t) => {
  const w = world(t)
  const step = { id: humanStepId("Approve the deploy"), text: "Approve the deploy", listedAt: BASE, listed: true }
  w.thread("lead", { turn: "in-flight" })
  w.thread("worker", { humanSteps: [step], humanStepsAt: BASE, restFromAt: at(0), restFromSpawner: true })
  w.storage.markThreadDone("lead", "- **Shipped** the resolver.", BASE, false)
  w.storage.askThreadQuestion({ id: "qst_1", slug: "worker", spec: question("store"), askedAtMs: BASE + 60_000, handle: "store" })
  const adopted = await w.adopt("lead", "worker")
  assert.deepEqual([adopted.questions, adopted.steps], [[{ id: "store", was: "store", spec: JSON.parse(question("store")) }], 1])
  assert.deepEqual(w.open("worker"), [], "the human is asked it once")
  assert.deepEqual(w.open("lead"), ["store"])
  assert.equal(w.storage.getThreadDone("lead"), undefined, "a thread with something to ask is not done")
  assert.match(w.told[0]!.text, /Your open question to the human \(`store`\) moved to your parent/)
  assert.match(w.told[0]!.text, /The step you handed the human stays with them/)

  w.restAgain("worker", { lastFence: awaiting("needs_input") })
  w.restAgain("lead", { lastFence: awaiting("watching") })
  const worker = await w.view("worker")
  assert.deepEqual(worker.closedQuestions?.map((q) => [q.handle, q.movedTo]), [["store", "lead"]])
  assert.equal(worker.handoffToParent, true, "its parent hears of the rest")
  assert.equal(boardQueuedThread(worker), false)
  const lead = await w.view("lead")
  assert.deepEqual([lead.needsYou, lead.questions?.map((q) => q.spec.handle)], [true, ["store"]])

  await w.scheduler.tick()
  assert.equal(w.handed.length, 1, "`adopt` printed the question, so the sweep says nothing of it")
  assert.match(w.handed[0]!.message, /You have its question `store` open with the human/)
  assert.match(w.handed[0]!.message, /Already with the human, from before it was your child: its step\./)
})

// Adopted before the rule, or its fence registered a moment after the adoption: nobody ran a command that could say so.
test("a question a child already holds moves to its parent at the next sweep, which tells the parent once", async (t) => {
  const w = world(t)
  w.thread("lead", { lastFence: awaiting("watching") })
  w.thread("worker", { restFromAt: at(0), restFromSpawner: true, handoffAt: at(5) })
  w.storage.askThreadQuestion({ id: "qst_0", slug: "lead", spec: question("store"), askedAtMs: BASE, handle: "store" })
  w.storage.answerThreadQuestion("qst_0", JSON.stringify({ questionId: "qst_0", question: "Which store?", chosen: ["JSON"] }), BASE)
  w.storage.markSettlementDelivered("qst_0")
  w.storage.askThreadQuestion({ id: "qst_1", slug: "worker", spec: question("store"), askedAtMs: Date.parse(at(5)), handle: "store" })
  w.storage.askThreadQuestion({ id: "qst_2", slug: "worker", spec: JSON.stringify({ question: "The code?", secret: true, handle: "otp" }), askedAtMs: Date.parse(at(5)), handle: "otp" })
  w.storage.setParentSlug("worker", "lead")
  w.failHandoffs(true)
  await w.scheduler.tick()
  assert.deepEqual([w.open("worker"), w.open("lead")], [["otp"], ["store-2"]], "a secret is served to the thread that asked, and a name already used gives way")
  w.failHandoffs(false)
  await w.scheduler.tick()
  await w.scheduler.tick()
  const about = w.handed.filter((sent) => /had a question open with the human/.test(sent.message))
  assert.deepEqual(about.map((sent) => [sent.from.slug, sent.to]), [["worker", "lead"]], "told once, though the first try failed")
  assert.match(about[0]!.message, /- `store-2`: Which store\? \(SQLite \| JSON\)/)
  assert.equal(boardQueuedThread(await w.view("lead")), true, "and the human is asked on the parent's thread")
  // The secret's answer will wake the child, so a parent parked on it is waiting on something.
  const live = () => [...liveChildThreads([w.storage.getSession("worker")!], (slug) => w.tails.get(slug), Date.now(), undefined, childAwaitsAnswer(w.storage))]
  assert.deepEqual(live(), ["worker"])
  w.storage.answerThreadQuestion("qst_2", JSON.stringify({ q: "sent" }), Date.now())
  assert.deepEqual(live(), [])
})

test("a child whose parent is marked done keeps its question until the parent is back", async (t) => {
  const w = world(t)
  w.thread("lead")
  w.thread("worker")
  w.storage.setParentSlug("worker", "lead")
  w.storage.setState("lead", "archived")
  w.storage.askThreadQuestion({ id: "qst_1", slug: "worker", spec: question("store"), askedAtMs: BASE, handle: "store" })
  await w.scheduler.tick()
  assert.deepEqual(w.open("worker"), ["store"])
  w.storage.setState("lead", "open")
  await w.scheduler.tick()
  assert.deepEqual([w.open("worker"), w.open("lead")], [[], ["store"]])
})

// Two paths carry an answer to a worker: the scheduler's wake (a card's own Send) and the prompt box's send.
for (const by of ["the card", "the prompt box"] as const) {
  test(`the parent hears whose question it was when ${by} sends the answer, and the human's message shows only theirs`, async (t) => {
    const w = world(t)
    w.thread("lead")
    w.thread("worker")
    w.storage.askThreadQuestion({ id: "qst_1", slug: "worker", spec: question("store"), askedAtMs: BASE, handle: "store" })
    await w.adopt("lead", "worker")
    w.told.length = 0
    const [moved] = w.storage.listThreadQuestions("lead", { openOnly: true })
    const answers = [{ questionId: moved!.id, question: "Which store?", chosen: ["SQLite"] }]
    if (by === "the card") {
      await w.router.answerQuestions.handler({ input: { slug: "lead", answers } })
      await w.scheduler.tick()
    } else {
      await w.router.followUp.handler({ input: { slug: "lead", sessionId: "sid-lead", message: "Keep it small.", answers, deliveryId: randomUUID() } })
    }
    const sent = by === "the card" ? w.woken.find((wake) => wake.slug === "lead")!.message : (JSON.parse(w.told[0]!.text) as { text: string }).text
    assert.match(sent, /`store` “Which store\?” → SQLite/)
    assert.match(sent, /«The worker» \(`worker`\) asked `store` and is waiting on the outcome\. Send it on: `frizzctl steer worker /)
    assert.doesNotMatch(stripHumanGapNote(stripWakeTimeHeader(stripWakeDeliveryToken(sent))), /waiting on the outcome/)
  })
}

// What a child put to the human stays owed by the human, and the board read that as "this rest is a handoff" at
// EVERY later rest: an adopted thread waiting on the human woke its parent for each note it wrote a sibling, and
// for each quiet wait (2026-12-23). A rest is judged for the parent on what it says to the parent.
const APPROVE = { id: humanStepId("Approve the deploy"), text: "Approve the deploy", listedAt: BASE, listed: true }
const OWED_BY_HUMAN: Record<string, { adopted: boolean; before: Partial<SessionTelemetry> }> = {
  "steps it listed before it was adopted": { adopted: true, before: { handoffAt: at(5), humanSteps: [APPROVE], humanStepsAt: BASE } },
  "steps it handed its parent": { adopted: false, before: {} },
}
for (const [what, { adopted, before }] of Object.entries(OWED_BY_HUMAN)) {
  test(`a child's quiet rests are its own while the human owes it ${what}`, async (t) => {
    const w = world(t)
    w.thread("lead", { turn: "in-flight" })
    w.thread("worker", { restFromAt: at(0), restFromSpawner: true, ...before })
    if (adopted) await w.adopt("lead", "worker")
    else w.storage.setParentSlug("worker", "lead")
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
  assert.deepEqual(w.woken.map((wake) => wake.slug), ["worker"])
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

test("a parent steering its snoozed child clears the snooze so the child's handoff reaches it; a sibling or adoption does not", async (t) => {
  const w = world(t)
  w.thread("lead", { turn: "in-flight" })
  w.thread("sibling")
  w.thread("docs")
  w.thread("stray")
  w.storage.setParentSlug("sibling", "lead")
  w.storage.setParentSlug("docs", "lead")

  const until = new Date(Date.now() + 30 * 86_400_000).toISOString()
  w.storage.setSnooze("docs", { kind: "until", until, prompt: "Check back later." })
  w.storage.setSnooze("stray", { kind: "until", until })

  // A sibling's note leaves the snooze alone, as any colleague's message does.
  await w.router.steerThread.handler({ input: { from: "sibling", to: "docs", message: "FYI the PR landed." } })
  assert.equal(w.storage.getSession("docs")?.snoozed_until, until, "sibling steer leaves snooze intact")
  assert.equal(w.storage.getSession("docs")?.snooze_prompt, "Check back later.")

  // Adopting a snoozed thread (roleChange: true) preserves its standing snooze until the parent sends work.
  await w.adopt("lead", "stray")
  assert.equal(w.storage.getSession("stray")?.snoozed_until, until, "adoption does not clear a standing snooze")

  // Parent steers its snoozed child with work: the snooze clears without handing off the old snoozed rest.
  w.storage.setDeliveryLedger("docs", null)
  await w.router.steerThread.handler({ input: { from: "lead", to: "docs", message: "Update the guide for the new flag." } })
  assert.equal(w.storage.getSession("docs")?.snoozed_until, null, "parent steer clears dated snooze")
  assert.equal(w.storage.getSession("docs")?.snooze_prompt, null, "parent steer clears scheduled snooze prompt")
  assert.equal(w.handed.length, 0, "old snoozed rest is not handed off")
  assert.equal((await w.view("docs")).handoffToParent, undefined, "delivery in flight suppresses handoff until child rests")

  // Child finishes the parent's task and signs off with status: needs_input -> handoff reaches parent.
  w.restAgain("docs", { peerTurn: true, lastFence: awaiting("needs_input") })
  await w.scheduler.tick()
  assert.deepEqual(w.handed.map((h) => [h.from.slug, h.to]), [["docs", "lead"]])

  // Same for an "until activity" snooze, and a plain-prose acknowledgement after a parent steer stays quiet.
  w.storage.setSnooze("docs", { kind: "activity", since: new Date(w.nowMs()).toISOString(), crashed: false, byAgent: false })
  await w.router.steerThread.handler({ input: { from: "lead", to: "docs", message: "Noted, thanks." } })
  assert.equal(w.storage.getSession("docs")?.indefinite_snooze_at, null, "parent steer clears until-activity snooze")
  w.advance(2_000)
  w.restAgain("docs", { peerTurn: true, lastFence: undefined })
  await w.scheduler.tick()
  assert.equal(w.handed.length, 1, "plain-prose reply still stays quiet under peerReplyRest")
})

test("a parent steer held behind a usage limit clears the child's snooze when it delivers, not while held", async (t) => {
  const w = world(t)
  w.thread("lead", { turn: "in-flight" })
  w.thread("sibling", { turn: "in-flight" })
  const limitFault = () => ({ window: "session" as const, at: new Date(w.nowMs() - 60_000).toISOString(), resetAt: new Date(w.nowMs() + 3_600_000).toISOString() })
  w.thread("docs", { turn: "idle", limitFault: limitFault() })
  w.storage.setBackend("docs", "claude")
  w.storage.setClaudeRuntime("docs", "broker")
  w.storage.setParentSlug("sibling", "lead")
  w.storage.setParentSlug("docs", "lead")

  const until = new Date(w.nowMs() + 30 * 86_400_000).toISOString()
  w.storage.setSnooze("docs", { kind: "until", until })

  // Start the scheduler so holdThreadMessage is active, then hold the parent's steer behind the usage limit.
  w.scheduler.start()
  const parentReceipt = await w.router.steerThread.handler({ input: { from: "lead", to: "docs", message: "Write the migration guide." } })
  assert.equal(parentReceipt.delivery, "held")
  assert.equal(w.storage.getSession("docs")?.snoozed_until, until, "snooze stays put while the steer is still held")
  await w.scheduler.tick()
  assert.equal(w.woken.length, 0)
  assert.equal(w.handed.length, 0, "old snoozed rest does not leak while held")

  // Once the usage limit resets, the held parent steer rides the recovery frame and clears the child's snooze.
  w.advance(3_600_000 + 70_000)
  await w.scheduler.tick()
  assert.deepEqual(w.woken.map((x) => x.slug), ["docs"])
  assert.match(w.woken[0]!.message, /Write the migration guide\./)
  assert.equal(w.storage.getSession("docs")?.snoozed_until, null, "delivering the held parent steer clears the snooze")

  w.advance(2_000)
  w.restAgain("docs", { peerTurn: true, limitFault: undefined, lastFence: awaiting("needs_input") })
  await w.scheduler.tick()
  assert.deepEqual(w.handed.map((h) => [h.from.slug, h.to]), [["docs", "lead"]])

  // Negative control: a sibling steer held behind a usage limit does NOT clear the child's snooze on delivery.
  const until2 = new Date(w.nowMs() + 30 * 86_400_000).toISOString()
  w.storage.setSnooze("docs", { kind: "until", until: until2 })
  w.tails.set("docs", tele({ turn: "idle", limitFault: limitFault() }))
  const sibReceipt = await w.router.steerThread.handler({ input: { from: "sibling", to: "docs", message: "Quick heads-up." } })
  assert.equal(sibReceipt.delivery, "held")
  w.tails.set("docs", tele({ turn: "idle" }))
  w.advance(70_000)
  await w.scheduler.tick()
  assert.equal(w.woken.length, 2)
  assert.equal(w.storage.getSession("docs")?.snoozed_until, until2, "sibling steer never clears the snooze")
})
