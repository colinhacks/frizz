import assert from "node:assert/strict"
import { test } from "node:test"
import type { ThreadView } from "@frizz/shared"
import { boardWatchBaseline, boardWatchWakeMessage, diffBoard, parseBoardWatchCursor } from "./board-watch.ts"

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
