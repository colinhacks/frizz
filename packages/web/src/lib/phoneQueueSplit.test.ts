import { test } from "node:test"
import assert from "node:assert/strict"
import type { ThreadView } from "@frizz/shared"
import { sectionThreads } from "../groups.ts"
import { firstQueueView, phoneLists, QUEUE_VIEWS, queueViewOf, settledView, splitQueue } from "./phoneLists.ts"

// THE QUEUE TAB'S THREE SEGMENTS (lib/phoneLists.ts QueueView): Needs you is the badge's predicate, Finished
// is a rest on a ```done fence, Resting is the rest; each keeps the Queue's order.

const now = Date.now()
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString()

const row = (id: string, over: Partial<ThreadView> = {}) => ({
  id,
  kind: "session",
  state: "open",
  runtime: "turn-idle",
  needsYou: true,
  subAgents: [],
  bgShells: [],
  watches: [],
  ...over,
} as unknown as ThreadView)

const ask = (id: string, minutes: number) => row(id, { pendingAsk: { questions: [{ question: "?", options: [] }] } as ThreadView["pendingAsk"], lastAssistantAt: ago(minutes) })
const finished = (id: string, minutes: number) => row(id, { lastFence: { kind: "done", body: "- Fixed it.", hints: [] } as unknown as ThreadView["lastFence"], lastAssistantAt: ago(minutes) })
const resting = (id: string, minutes: number) => row(id, { lastAssistant: "I looked into it.", lastAssistantAt: ago(minutes) })

test("each Queue row falls in exactly one segment", () => {
  assert.equal(queueViewOf(ask("a", 1)), "needs-you")
  assert.equal(queueViewOf(finished("f", 1)), "finished")
  assert.equal(queueViewOf(resting("r", 1)), "resting")
  // A done fence with a question standing at the same rest is an ask first: it needs an answer.
  assert.equal(queueViewOf(row("both", { ...finished("x", 1), pendingAsk: ask("y", 1).pendingAsk })), "needs-you")
})

test("the segments split the Queue in its own order, in both directions", () => {
  const board = [ask("a-old", 300), finished("f-old", 250), resting("r-old", 200), ask("a-new", 30), finished("f-new", 20), resting("r-new", 10)]
  for (const direction of ["fifo", "lifo"] as const) {
    const { queue } = phoneLists(sectionThreads(board, direction), direction, now)
    const split = splitQueue(queue)
    const expectFifo = { "needs-you": ["a-old", "a-new"], finished: ["f-old", "f-new"], resting: ["r-old", "r-new"] }
    for (const view of ["needs-you", "finished", "resting"] as const) {
      const want = direction === "fifo" ? expectFifo[view] : [...expectFifo[view]].reverse()
      assert.deepEqual(split[view].map((t) => t.id), want, `${direction} ${view}`)
      // A filter of the Queue, never a re-sort: the segment is the Queue's subsequence.
      const positions = split[view].map((t) => queue.indexOf(t))
      assert.deepEqual(positions, [...positions].sort((x, y) => x - y), `${direction} ${view} keeps the Queue's order`)
    }
    assert.equal(split["needs-you"].length + split.finished.length + split.resting.length, queue.length, "every row once")
  }
})

test("the Queue tab opens on the first segment with rows", () => {
  const t = row("x")
  assert.equal(firstQueueView({ "needs-you": [t], finished: [t], resting: [t] }), "needs-you")
  assert.equal(firstQueueView({ "needs-you": [], finished: [t], resting: [t] }), "finished")
  assert.equal(firstQueueView({ "needs-you": [], finished: [], resting: [t] }), "resting")
  assert.equal(firstQueueView({ "needs-you": [], finished: [], resting: [] }), "needs-you")
})

test("a switch shows its pick unless that list is empty while another has rows", () => {
  const counts = (c: Record<string, number>) => (view: string) => c[view] ?? 0
  // A pick with rows stays, even when an ask arrives in Needs you.
  assert.equal(settledView("resting", QUEUE_VIEWS, counts({ "needs-you": 1, resting: 2 })), "resting")
  // An emptied pick gives way to the first list with rows, in the switch's order.
  assert.equal(settledView("resting", QUEUE_VIEWS, counts({ "needs-you": 1 })), "needs-you")
  assert.equal(settledView("needs-you", QUEUE_VIEWS, counts({ resting: 3, finished: 1 })), "finished")
  // …but not while its last row is still folding away on screen.
  assert.equal(settledView("resting", QUEUE_VIEWS, counts({ "needs-you": 1 }), false), "resting")
  // With every list empty the pick stays, and the tab draws its empty state.
  assert.equal(settledView("finished", QUEUE_VIEWS, counts({})), "finished")
})
