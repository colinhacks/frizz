import assert from "node:assert/strict"
import { test } from "node:test"
import { parseBoardWatchWake, THREAD_WATCH_DEFAULT_EVENTS, type ThreadView, type WatchEventClass } from "@frizz/shared"
import { boardWatchBaseline, boardWatchWakeMessage, diffBoard, diffThreads, parseBoardWatchCursor, watchBaseline, type WatchEntry } from "./board-watch.ts"

// `frizzctl watch-board` (scheduler SOURCE 19) reports a board's changes for the human once each, after
// they have stood for the settle: a rest that draws a card in the queue, a new question, new steps. What
// was there at registration is no news, the watcher and child threads are never reported, and a pinned
// thread's plain report (which draws no card) is not a queue rest.

const NOW = Date.parse("2026-12-07T12:00:00.000Z")
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString()
const SETTLE = 2 * 60_000

function thread(id: string, over: Partial<ThreadView> = {}): ThreadView {
  return {
    id, title: id, status: "active", mechanism: null, humanBlocked: false, ready: false, dependsOn: [],
    externalDeps: [], agents: [], errors: [], warnings: [], runtime: "turn-idle", unread: false,
    archived: false, hasPlan: false, subAgents: [], bgShells: [], watches: [], questions: [],
    pendingQuestion: false, kind: "session", state: "open", ...over,
  } as ThreadView
}
const question = (id: string, handle: string, askedAt: string) =>
  ({ id, handle, askedAt, spec: { question: `Pick for ${handle}?`, kind: "question", options: [{ label: "A" }, { label: "B" }] } }) as ThreadView["questions"][number]
const queued = (id: string, restMsAgo: number, over: Partial<ThreadView> = {}) =>
  thread(id, { needsYou: true, lastAssistantAt: at(restMsAgo), lastAssistantLine: `${id} rested`, ...over })

test("what is waiting at registration is no news; a new rest is reported once it has stood for the settle", () => {
  const cursor = boardWatchBaseline([queued("old", 3600_000), thread("busy", { runtime: "running" })], "me")
  assert.deepEqual(Object.keys(cursor.threads), ["old"])

  // The old rest and a busy thread: nothing. A rest still inside the settle: nothing yet.
  const fresh = [queued("old", 3600_000), queued("busy", 30_000)]
  const early = diffBoard(fresh, cursor, { watcher: "me", nowMs: NOW, settleMs: SETTLE })
  assert.deepEqual(early.changes, [])

  // Past the settle, the same rest is reported, once.
  const later = diffBoard(fresh, early.cursor, { watcher: "me", nowMs: NOW + SETTLE, settleMs: SETTLE })
  assert.deepEqual(later.changes.map((c) => [c.slug, c.rested?.what]), [["busy", "handed off a report"]])
  assert.equal(later.changes[0]!.lastLine, "busy rested")
  assert.deepEqual(diffBoard(fresh, later.cursor, { watcher: "me", nowMs: NOW + 2 * SETTLE, settleMs: SETTLE }).changes, [])

  // A NEW rest of the same thread is news again.
  const again = [queued("old", 3600_000), queued("busy", 0)]
  const next = diffBoard(again, later.cursor, { watcher: "me", nowMs: NOW + SETTLE, settleMs: SETTLE })
  assert.deepEqual(next.changes.map((c) => c.slug), ["busy"])
})

test("a re-rest on the fence alone, held in the queue by a standing card, is no news; one with prose is", () => {
  const q = question("qst_1", "fix-it", at(3600_000))
  const cursor = boardWatchBaseline([queued("ci", 3600_000, { questions: [q] })], "me")
  // Each CI wake it handles quietly ends on a bare fence; the standing question keeps it in the queue.
  const quiet = diffBoard([queued("ci", 0, { questions: [q], restFenceAlone: true, lastAssistantLine: "```awaiting" })], cursor, { watcher: "me", nowMs: NOW + SETTLE, settleMs: SETTLE })
  assert.deepEqual(quiet.changes, [])
  assert.equal(quiet.cursor.threads.ci?.rest, at(0), "the cursor moves past it")
  const said = diffBoard([queued("ci", -60_000, { questions: [q] })], quiet.cursor, { watcher: "me", nowMs: NOW + 2 * SETTLE, settleMs: SETTLE })
  assert.deepEqual(said.changes.map((c) => [c.slug, c.rested?.what]), [["ci", "asks a question"]])
  // A NEW question on a fence-alone rest is still reported, as the question.
  const q2 = question("qst_2", "and-this", at(0))
  const asked = diffBoard([queued("ci", -120_000, { questions: [q, q2], restFenceAlone: true })], said.cursor, { watcher: "me", nowMs: NOW + 3 * SETTLE, settleMs: SETTLE })
  assert.deepEqual(asked.changes.map((c) => [c.rested, c.questions.map((x) => x.id)]), [[undefined, ["and-this"]]])
})

test("a rest that moves on inside the settle never wakes the watcher", () => {
  const cursor = boardWatchBaseline([], "me")
  const nudged = diffBoard([queued("t", 30_000)], cursor, { watcher: "me", nowMs: NOW, settleMs: SETTLE })
  assert.deepEqual(nudged.changes, [])
  // Frizz's reminder woke it and it is working again: out of the queue, so the old rest is never reported.
  const working = diffBoard([thread("t", { runtime: "running", lastAssistantAt: at(30_000) })], nudged.cursor, { watcher: "me", nowMs: NOW + SETTLE, settleMs: SETTLE })
  assert.deepEqual(working.changes, [])
})

test("a new question and new steps are reported with the card, by the worker's own ids", () => {
  const before = [thread("t", { runtime: "running" })]
  const cursor = boardWatchBaseline(before, "me")
  const after = [queued("t", 5 * 60_000, {
    questions: [question("qst_1", "merge-it", at(5 * 60_000))],
    humanTodos: [{ id: "s1", text: "Approve the sign-in", done: false, staged: false }, { id: "s2", text: "Already done", done: true, staged: false }],
  })]
  const { changes, cursor: next } = diffBoard(after, cursor, { watcher: "me", nowMs: NOW, settleMs: SETTLE })
  assert.equal(changes.length, 1)
  assert.equal(changes[0]!.rested?.what, "asks a question, hands over a step")
  assert.deepEqual(changes[0]!.questions, [{ id: "merge-it", question: "Pick for merge-it?" }])
  assert.deepEqual(changes[0]!.steps, ["Approve the sign-in"])
  assert.deepEqual(next.threads.t, { rest: at(5 * 60_000), questions: ["qst_1"], steps: ["s1"] })
})

test("a question asked mid-turn is news without a rest", () => {
  const cursor = boardWatchBaseline([thread("t", { runtime: "running" })], "me")
  const asking = [thread("t", { runtime: "running", questions: [question("qst_9", "which-store", at(3 * 60_000))] })]
  const { changes } = diffBoard(asking, cursor, { watcher: "me", nowMs: NOW, settleMs: SETTLE })
  assert.deepEqual(changes.map((c) => [c.slug, c.rested, c.questions.map((q) => q.id)]), [["t", undefined, ["which-store"]]])
})

test("the watcher, a child thread and a pinned thread's plain report are never reported", () => {
  const board = [
    queued("me", 600_000),
    queued("child", 600_000, { parentSlug: "parent", needsYou: false }),
    queued("pinned-report", 600_000, { pinnedAt: at(86400_000), plainReport: true }),
    queued("pinned-ask", 600_000, { pinnedAt: at(86400_000), questions: [question("qst_p", "pin-ask", at(600_000))] }),
    queued("archived", 600_000, { state: "archived" }),
  ]
  const { changes } = diffBoard(board, { threads: {} }, { watcher: "me", nowMs: NOW, settleMs: SETTLE })
  assert.deepEqual(changes.map((c) => c.slug), ["pinned-ask"])
})

// Children of one parent work beside each other, often under one of them that nudges the rest.
test("a child's board watch reports its siblings, by the handoffs their parent gets, and nobody else's children", () => {
  const board = (over: Partial<ThreadView> = {}) => [
    thread("lead", { runtime: "running" }),
    thread("orchestrator", { parentSlug: "lead", needsYou: false, handoffToParent: true, handoffRestAt: at(600_000), lastAssistantAt: at(600_000) }),
    thread("issues", { parentSlug: "lead", needsYou: false, handoffToParent: true, handoffRestAt: at(600_000), lastAssistantAt: at(600_000), lastFence: { kind: "done", body: "", hints: [] }, ...over }),
    thread("parked", { parentSlug: "lead", needsYou: false, waitStatus: "watching", lastAssistantAt: at(600_000) }),
    thread("held", { parentSlug: "lead", needsYou: true, runtime: "perm-prompt", lastAssistantAt: at(600_000) }),
    thread("elsewhere", { parentSlug: "other", needsYou: false, handoffToParent: true, handoffRestAt: at(600_000), lastAssistantAt: at(600_000) }),
    queued("plain", 600_000),
  ]
  const opts = { nowMs: NOW, settleMs: SETTLE }
  const seen = diffBoard(board(), { threads: {} }, { watcher: "orchestrator", ...opts })
  assert.deepEqual(seen.changes.map((c) => [c.slug, c.rested?.child, c.rested?.what]), [
    ["issues", "handoff", "signed off done"],
    ["held", "held", "waits on a permission prompt"],
    ["plain", undefined, "handed off a report"],
  ])
  const wake = boardWatchWakeMessage({ id: "bdw_1", board: "`atlas`", changes: seen.changes.slice(0, 1), nowMs: NOW })
  assert.match(wake, /^Board watch bdw_1 on the `atlas` board: a thread changed\.\n\n- «issues» \(`issues`\) handed off to its parent 10m ago: signed off done\./)
  assert.equal(parseBoardWatchWake(wake)?.kind, "changes", "the chat still reads it back")
  assert.deepEqual(diffBoard(board(), seen.cursor, { watcher: "orchestrator", ...opts }).changes, [])
  // To its parent, which gets the handoffs themselves, and to any other thread, no child is reported.
  for (const watcher of ["lead", "plain"]) {
    assert.deepEqual(diffBoard(board(), { threads: {} }, { watcher, ...opts }).changes.map((c) => c.slug).filter((s) => s !== "plain"), [])
  }
})

test("a rest under a done the watch has already reported is no news; a new done is", () => {
  const signedOff = (restMsAgo: number, doneMsAgo: number) =>
    [queued("t", restMsAgo, { lastFence: { kind: "done", body: "- x", hints: [], registered: true, registeredAt: at(doneMsAgo) } })]
  const events = new Set<WatchEventClass>(["queued", "done"])
  const pass = (views: ThreadView[], cursor: Parameters<typeof diffBoard>[1]) => diffBoard(views, cursor, { watcher: "me", nowMs: NOW, settleMs: 0, events })
  const first = pass(signedOff(600_000, 601_000), { threads: {} })
  assert.deepEqual(first.changes.map((c) => c.classes), [["queued", "done"]])
  const again = pass(signedOff(300_000, 601_000), first.cursor)
  assert.deepEqual(again.changes, [])
  assert.equal(again.cursor.threads.t?.rest, at(300_000), "the cursor moves past it")
  assert.deepEqual(pass(signedOff(60_000, 61_000), again.cursor).changes.map((c) => c.classes), [["queued", "done"]])
})

test("the cursor forgets threads that left the board, and a garbled one reads as empty", () => {
  const { cursor } = diffBoard([queued("t", 600_000)], { threads: { gone: { rest: at(1) } } }, { watcher: "me", nowMs: NOW, settleMs: 0 })
  assert.deepEqual(Object.keys(cursor.threads), ["t"])
  assert.deepEqual(parseBoardWatchCursor("not json"), { threads: {} })
  assert.deepEqual(parseBoardWatchCursor(null), { threads: {} })
})

test("the wake names each thread, what changed, and the commands to read and answer it", () => {
  const message = boardWatchWakeMessage({
    id: "bdw_1", board: "`reylo`", project: "reylo", nowMs: NOW,
    changes: [{ slug: "t", title: "Fix the cache", rested: { at: at(12 * 60_000), what: "asks a question" }, questions: [{ id: "merge-it", question: "Merge it?" }], steps: [], lastLine: "**Needs you** — pick one." }],
  })
  assert.match(message, /^Board watch bdw_1 on the `reylo` board: a thread changed for the human\./)
  assert.match(message, /«Fix the cache» \(`t`\) came to rest in the human's queue 12m ago: asks a question; new question `merge-it`: Merge it\?\./)
  assert.match(message, /> \*\*Needs you\*\* — pick one\./)
  assert.match(message, /`frizzctl thread <slug> --project reylo`/)
  assert.match(message, /`frizzctl watch-board drop bdw_1`/)
})

test("steps handed over at a rest are named once, after the rest's own count of them", () => {
  const steps = ["Sign in", "Approve it"]
  const rested = boardWatchWakeMessage({
    id: "bdw_1", board: "`reylo`", nowMs: NOW,
    changes: [{ slug: "t", title: "Release", rested: { at: at(60_000), what: "hands over 2 steps" }, questions: [], steps }],
  })
  assert.match(rested, /came to rest in the human's queue 1m ago: hands over 2 steps; the steps: “Sign in”, “Approve it”\./)
  const later = boardWatchWakeMessage({ id: "bdw_1", board: "`reylo`", nowMs: NOW, changes: [{ slug: "t", title: "Release", questions: [], steps: ["Sign in"] }] })
  assert.match(later, /«Release» \(`t`\) handed the human a step: “Sign in”\./)
})

// ---- THE EVENT CLASSES (2026-12-10) ------------------------------------------------------------------
// `--on` on a board watch, and every `frizzctl watch-thread`, read the same diff for more than the queue:
// any rest, a done sign-off, a stuck thread, what the human did, an archive or a reopen.

const on = (...events: WatchEventClass[]) => new Set<WatchEventClass>(events)
const one = (view: ThreadView, project?: string): WatchEntry[] => [{ key: project ? `${project}/${view.id}` : view.id, view, ...(project ? { project } : {}) }]
const pass = (entries: WatchEntry[], cursor: ReturnType<typeof watchBaseline>, events: Set<WatchEventClass>, nowMs = NOW, settleMs = SETTLE, urgentSettleMs = 30_000) =>
  diffThreads(entries, cursor, { nowMs, settleMs, urgentSettleMs, events })
const resting = (id: string, restMsAgo: number, over: Partial<ThreadView> = {}) =>
  thread(id, { runtime: "turn-idle", lastAssistantAt: at(restMsAgo), lastAssistantLine: `${id} rested`, ...over })

test("`rest` reports a rest out of the queue once, saying how it rested; the board's default never does", () => {
  const events = on("rest")
  const cursor = watchBaseline(one(thread("t", { runtime: "running" })), events)
  const parked = one(resting("t", 5 * 60_000, { waitStatus: "working" }))
  const first = pass(parked, cursor, events)
  assert.deepEqual(first.changes.map((c) => [c.slug, c.classes, c.turn?.what, c.rested]), [["t", ["rest"], "parked, waiting on work it started", undefined]])
  assert.equal(first.changes[0]!.lastLine, "t rested")
  assert.deepEqual(pass(parked, first.cursor, events).changes, [], "the same rest is not news twice")
  // A watch on the queue alone hears nothing of a rest that drew no card.
  assert.deepEqual(diffBoard([resting("t", 5 * 60_000, { waitStatus: "working" })], { threads: {} }, { watcher: "me", nowMs: NOW, settleMs: SETTLE }).changes, [])
})

test("`done` reports a done sign-off, queued or on a pinned row, and no other rest", () => {
  const events = on("done")
  const cursor = watchBaseline(one(thread("t", { runtime: "running" })), events)
  assert.deepEqual(pass(one(resting("t", 5 * 60_000)), cursor, events).changes, [], "a plain rest is not done")
  const done = { lastFence: { kind: "done", body: "", hints: [] } } as Partial<ThreadView>
  const queuedDone = pass(one(queued("t", 5 * 60_000, { runtime: "turn-idle", ...done })), cursor, events)
  assert.deepEqual(queuedDone.changes.map((c) => [c.classes, c.rested?.what]), [[["done"], "signed off done"]])
  const pinnedDone = pass(one(resting("t", 5 * 60_000, { pinnedAt: at(86400_000), ...done })), cursor, events)
  assert.deepEqual(pinnedDone.changes.map((c) => [c.classes, c.turn?.what]), [[["done"], "signed off done on its pinned row"]])
})

test("a stuck thread is news at the urgent settle, not the full one, and once per time it gets stuck", () => {
  // The board's default classes: a permission prompt draws a queue card, reported after 30s, not 2m.
  const prompt = queued("t", 40_000, { runtime: "perm-prompt", lastActivityAt: at(40_000) })
  const board = diffBoard([prompt], { threads: {} }, { watcher: "me", nowMs: NOW, settleMs: SETTLE, urgentSettleMs: 30_000 })
  assert.deepEqual(board.changes.map((c) => c.rested?.what), ["waits on a permission prompt"])
  assert.deepEqual(diffBoard([queued("t", 40_000)], { threads: {} }, { watcher: "me", nowMs: NOW, settleMs: SETTLE, urgentSettleMs: 30_000 }).changes, [], "a plain rest still waits the settle")

  // `stuck` alone, on a thread stopped mid-turn on a usage limit: the clause says how, and it is said once.
  const events = on("stuck")
  const cursor = watchBaseline(one(thread("t", { runtime: "running" })), events)
  const limit = { backend: "claude", window: "weekly", at: at(45_000), autoResume: false } as ThreadView["limitPause"]
  const stopped = one(thread("t", { runtime: "running", limitPause: limit }))
  assert.deepEqual(pass(stopped, cursor, events, NOW - 20_000).changes, [], "inside the urgent settle")
  const first = pass(stopped, cursor, events)
  assert.deepEqual(first.changes.map((c) => [c.classes, c.stuck]), [[["stuck"], "stopped on a usage limit"]])
  assert.deepEqual(pass(stopped, first.cursor, events).changes, [])
  const codex = one(thread("t", { codexLimit: { backend: "codex", window: "unknown", at: at(45_000), autoResume: true }, providerError: { message: "Request failed" } }))
  assert.equal(pass(codex, cursor, events).changes[0]?.stuck, "stopped on a usage limit")
  // Unstuck, then stuck on a NEW limit: news again.
  const freed = pass(one(thread("t", { runtime: "running" })), first.cursor, events)
  const again = pass(one(thread("t", { runtime: "running", limitPause: { ...limit!, at: at(31_000) } })), freed.cursor, events)
  assert.equal(again.changes.length, 1)
})

test("`human` reports what the human did to a thread the watch knew, at once and named", () => {
  const events = on("human")
  const asked = [question("qst_1", "merge-it", at(3600_000)), question("qst_2", "which-store", at(3600_000)), question("qst_3", "pin-it", at(3600_000))]
  const before = queued("t", 3600_000, {
    lastHumanAt: at(7200_000),
    questions: asked,
    humanTodos: [{ id: "s1", text: "Approve the sign-in", done: false, staged: false }],
  })
  const cursor = watchBaseline(one(before), events)
  const after = thread("t", {
    runtime: "running",
    lastHumanAt: at(1_000),
    questions: [],
    closedQuestions: [{ id: "qst_2", handle: "which-store", state: "dismissed", askedAt: at(3600_000) }, { id: "qst_3", handle: "pin-it", state: "withdrawn", askedAt: at(3600_000) }],
    humanTodos: [{ id: "s1", text: "Approve the sign-in", done: true, staged: false }],
  })
  const { changes, cursor: next } = pass(one(after), cursor, events)
  assert.deepEqual(changes.map((c) => [c.classes, c.human]), [[["human"], [
    "the human wrote to it",
    "the human answered question `merge-it`",
    "the human dismissed question `which-store`",
    "the human ticked the step “Approve the sign-in”",
  ]]], "a question the worker withdrew is not the human's doing")
  assert.deepEqual(pass(one(after), next, events).changes, [])

  // A snooze set, then lifted before its time.
  const until = new Date(NOW + 3600_000).toISOString()
  const snoozed = pass(one(thread("t", { runtime: "turn-idle", lastHumanAt: at(1_000), snooze: { kind: "until", until } })), next, events)
  assert.deepEqual(snoozed.changes.map((c) => c.human), [[`it was snoozed until ${until}`]])
  const woken = pass(one(thread("t", { runtime: "turn-idle", lastHumanAt: at(1_000) })), snoozed.cursor, events)
  assert.deepEqual(woken.changes.map((c) => c.human), [["its snooze was lifted early"]])

  // A thread the watch never knew is read, not reported: there is no "before" to say the human changed.
  assert.deepEqual(pass(one(after), { threads: {} }, events).changes, [])
})

test("`archived` reports an archive and a reopen, and an archived thread's old cards are not news", () => {
  const events = on("archived", "question")
  const cursor = watchBaseline(one(thread("t", { runtime: "running" })), events)
  const archived = pass(one(thread("t", { state: "archived", questions: [question("qst_1", "x", at(3600_000))] })), cursor, events)
  assert.deepEqual(archived.changes.map((c) => [c.classes, c.archived, c.questions]), [[["archived"], "archived", []]])
  assert.deepEqual(pass(one(thread("t", { state: "archived" })), archived.cursor, events).changes, [])
  const reopened = pass(one(thread("t", { runtime: "running" })), archived.cursor, events)
  assert.deepEqual(reopened.changes.map((c) => c.archived), ["reopened"])
  // A board watch reads archived threads only when it reports archives.
  const board = [thread("a", { state: "archived" })]
  assert.deepEqual(Object.keys(boardWatchBaseline(board, "me", on("archived")).threads), ["a"])
  assert.deepEqual(Object.keys(boardWatchBaseline(board, "me").threads), [])
})

test("only the news a watch asked for is said, and `--label` keeps only the threads carrying it", () => {
  // `queued` alone: a rest with a new question in the same pass says the rest, not the question.
  const t = queued("t", 5 * 60_000, { questions: [question("qst_1", "merge-it", at(5 * 60_000))] })
  const queuedOnly = pass(one(t), { threads: {} }, on("queued"))
  assert.deepEqual(queuedOnly.changes.map((c) => [c.classes, c.rested?.what, c.questions]), [[["queued"], "asks a question", []]])
  // `question` alone: the question, and no rest clause.
  const questionOnly = pass(one(t), { threads: {} }, on("question"))
  assert.deepEqual(questionOnly.changes.map((c) => [c.classes, c.rested, c.questions.map((q) => q.id)]), [[["question"], undefined, ["merge-it"]]])

  const board = [queued("ci", 5 * 60_000, { labels: ["ci"] }), queued("other", 5 * 60_000)]
  const labelled = diffBoard(board, { threads: {} }, { watcher: "me", nowMs: NOW, settleMs: SETTLE, label: "ci" })
  assert.deepEqual(labelled.changes.map((c) => c.slug), ["ci"])
})

test("a watch over every board keys its cursor by board, so one slug on two boards is two threads", () => {
  const entries = [...one(queued("fix", 5 * 60_000), "reylo"), ...one(queued("fix", 5 * 60_000), "frizz")]
  const { changes, cursor } = pass(entries, { threads: {} }, on("queued"))
  assert.deepEqual(changes.map((c) => [c.slug, c.project]), [["fix", "reylo"], ["fix", "frizz"]])
  assert.deepEqual(Object.keys(cursor.threads), ["reylo/fix", "frizz/fix"])
})

test("a thread watch's default classes hear every change but a quiet rest", () => {
  const events = new Set(THREAD_WATCH_DEFAULT_EVENTS)
  assert.equal(events.has("rest"), false)
  const cursor = watchBaseline(one(thread("t", { runtime: "running" })), events)
  assert.deepEqual(pass(one(resting("t", 5 * 60_000, { waitStatus: "working" })), cursor, events, NOW, 0).changes, [])
  const card = pass(one(queued("t", 5 * 60_000, { runtime: "turn-idle" })), cursor, events, NOW, 0)
  assert.deepEqual(card.changes.map((c) => [c.classes, c.rested?.what]), [[["queued"], "handed off a report"]])
  // A child thread has no queue to come to rest in: what it hands its parent is its `queued`.
  const child = pass(one(resting("t", 5 * 60_000, { parentSlug: "lead", handoffToParent: true, handoffRestAt: at(5 * 60_000) })), cursor, events, NOW, 0)
  assert.deepEqual(child.changes.map((c) => [c.classes, c.rested?.child]), [[["queued"], "handoff"]])
})
