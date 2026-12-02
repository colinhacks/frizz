import { test } from "node:test"
import assert from "node:assert/strict"
import type { ThreadView } from "@frizz/shared"
import { sectionThreads } from "../groups.ts"
import { carryWalk, eachAtMost, markAllDoneText, nextThreadNeedingYou, phoneBands, phoneQueue, walkWithin } from "./mobileTriage.ts"

// Rows the way the board sends them: `needsYou` means a queue card; `pendingAsk` also covers native asks.
const row = (id: string, over: Partial<ThreadView> = {}) => ({
  id,
  kind: "session",
  state: "open",
  runtime: "turn-idle",
  needsYou: true,
  lastActivityAt: "2026-09-30T10:00:00.000Z",
  subAgents: [],
  bgShells: [],
  ...over,
} as unknown as ThreadView)

const pendingAsk = { questions: [{ question: "?", options: [] }] } as ThreadView["pendingAsk"]
const ask = (id: string, at: string) => row(id, { pendingAsk, lastAssistantAt: at })
const rested = (id: string, at: string) => row(id, { lastAssistantAt: at })
const running = (id: string) => row(id, { runtime: "running", needsYou: false })

test("the phone Queue is one time-ordered list, asks and handoffs together, in either direction", () => {
  const oldAsk = ask("project-a~question", "2026-10-18T09:00:00Z")
  const older = rested("project-a~older-handoff", "2026-09-18T09:00:00Z")
  const newer = rested("project-b~recent-handoff", "2026-11-18T09:00:00Z")
  const worker = running("project-a~running")
  const threads = [older, oldAsk, worker, newer]
  const fifo = phoneBands(sectionThreads(threads, "fifo"), "fifo")
  const lifo = phoneBands(sectionThreads(threads, "lifo"), "lifo")
  assert.deepEqual(fifo.queue, [older, oldAsk, newer], "Oldest first: an older handoff stays above the ask")
  assert.deepEqual(lifo.queue, [newer, oldAsk, older])
  assert.deepEqual(lifo.running, [worker])
  assert.deepEqual(phoneQueue(threads, "lifo"), lifo.queue, "the triage loop walks the tab the board shows")
})

test("a pinned thread is on the Pinned tab alone, and the triage loop reaches its ask before the Queue", () => {
  const pinnedAsk = row("project-b~pinned-ask", { pendingAsk, lastAssistantAt: "2026-11-18T10:00:00Z", pinnedAt: "2026-10-15T09:00:00Z" })
  const pinnedWorker = row("project-a~pinned-running", { runtime: "running", needsYou: false, pinnedAt: "2026-10-16T09:00:00Z" })
  const handoff = rested("project-a~handoff", "2026-11-18T09:00:00Z")
  const worker = running("project-a~running")
  const threads = [handoff, pinnedWorker, worker, pinnedAsk]
  const bands = phoneBands(sectionThreads(threads, "lifo"), "lifo")
  assert.deepEqual(bands.pinned, [pinnedAsk, pinnedWorker], "the shelf's own order, oldest pin first")
  assert.deepEqual(bands.queue, [handoff], "no pin in the Queue, not even one that is asking")
  assert.deepEqual(bands.running, [worker], "nor in Running")
  assert.deepEqual(phoneQueue(threads, "lifo"), [pinnedAsk, pinnedWorker, handoff], "the tabs' order")
  assert.equal(nextThreadNeedingYou(threads, "elsewhere", "lifo", {})?.id, "project-b~pinned-ask", "as the desktop pane steps the pinned band first")
  assert.equal(nextThreadNeedingYou(threads, "project-b~pinned-ask", "lifo", {})?.id, "project-a~handoff", "then the Queue, past the running pin")
})

test("a native ask from Running appears in the Queue at its time, in either direction", () => {
  // A thread frozen at a native question dialog while its turn reads running: an ask by needsAction,
  // with no queue card from the server yet.
  const frozen = row("frozen", { runtime: "running", needsYou: false, pendingAsk, lastUserAt: "2026-09-30T09:00:00Z" })
  const older = rested("older", "2026-09-30T08:00:00Z")
  const newer = rested("newer", "2026-09-30T10:00:00Z")
  const threads = [older, newer, frozen, running("w1")]
  const lifo = phoneBands(sectionThreads(threads, "lifo"), "lifo")
  const fifo = phoneBands(sectionThreads(threads, "fifo"), "fifo")
  assert.deepEqual(lifo.queue, [newer, frozen, older])
  assert.deepEqual(fifo.queue, [older, frozen, newer])
  assert.deepEqual(lifo.running.map((t) => t.id), ["w1"])
  assert.deepEqual(fifo.running, lifo.running)
})

test("Done opens the next queue card in the tab's order", () => {
  const threads = [rested("r1", "2026-09-30T09:00:00.000Z"), ask("a1", "2026-09-30T09:30:00.000Z"), rested("current", "2026-09-30T08:00:00.000Z")]
  assert.equal(nextThreadNeedingYou(threads, "current", "fifo", {})?.id, "r1", "the older handoff before the newer ask")
  assert.equal(nextThreadNeedingYou(threads, "current", "lifo", {})?.id, "a1")
})

test("a running thread never needs you, so the loop skips it; with nothing left it is undefined", () => {
  const threads = [running("w1"), rested("current", "2026-09-30T08:00:00.000Z")]
  assert.equal(nextThreadNeedingYou(threads, "current", "fifo", {}), undefined)
})

test("the thread being filed is never its own next", () => {
  const threads = [ask("current", "2026-09-30T08:00:00.000Z"), rested("r1", "2026-09-30T09:00:00.000Z")]
  assert.equal(nextThreadNeedingYou(threads, "current", "fifo", {})?.id, "r1")
})

test("a thread marked done a moment ago, not yet echoed by the board, is not landed on again", () => {
  const threads = [ask("just-done", "2026-09-30T08:00:00.000Z"), rested("r1", "2026-09-30T09:00:00.000Z"), rested("current", "2026-09-30T07:00:00.000Z")]
  assert.equal(nextThreadNeedingYou(threads, "current", "fifo", {})?.id, "just-done", "control: without the overlay it would be next")
  assert.equal(nextThreadNeedingYou(threads, "current", "fifo", { "just-done": Date.now() })?.id, "r1")
})

// A thread opened from one of the Queue tab's lists walks on inside that list (lib/phoneLists QueueView):
// from Needs you, Done opens the next ask, past an older handoff and past the pinned shelf.
test("Done from a Queue list opens the next row of that list, and ends when it has none", async () => {
  const { queueViewOf } = await import("./phoneLists.ts")
  const pinnedAsk = row("pinned-ask", { pendingAsk, lastAssistantAt: "2026-09-30T07:00:00.000Z", pinnedAt: "2026-09-29T09:00:00Z" })
  const threads = [pinnedAsk, rested("r1", "2026-09-30T09:00:00.000Z"), ask("a1", "2026-09-30T09:30:00.000Z"), ask("current", "2026-09-30T08:00:00.000Z")]
  const asks = (t: ThreadView) => queueViewOf(t) === "needs-you"
  assert.equal(nextThreadNeedingYou(threads, "current", "fifo", {}, null)?.id, "pinned-ask", "the whole walk: the Pinned tab first")
  assert.equal(nextThreadNeedingYou(threads, "current", "fifo", {}, asks)?.id, "a1", "within Needs you: the next ask")
  assert.equal(nextThreadNeedingYou(threads, "a1", "fifo", { current: Date.now() }, asks), undefined, "the last ask: back to the board")
  const resting = (t: ThreadView) => queueViewOf(t) === "resting"
  assert.equal(nextThreadNeedingYou(threads, "current", "fifo", {}, resting)?.id, "r1")
})

// THE SEGMENT BELONGS TO THE THREAD IT WAS SET FOR (review of #176). Opening a row of a Queue list names the
// list for that thread; the walk carries it to each thread it opens; and a thread reached any other way (a
// toast's Open, a link in a transcript, a status list's row) walks the whole Queue, whatever was tapped last.
test("a Queue list's walk is the thread's it was set for, carried along the walk, and no other thread's", async () => {
  const { queueViewOf } = await import("./phoneLists.ts")
  const pinnedAsk = row("pinned-ask", { pendingAsk, lastAssistantAt: "2026-09-30T07:00:00.000Z", pinnedAt: "2026-09-29T09:00:00Z" })
  const threads = [pinnedAsk, rested("r1", "2026-09-30T09:00:00.000Z"), ask("a1", "2026-09-30T09:30:00.000Z"), ask("current", "2026-09-30T08:00:00.000Z"), rested("linked", "2026-09-30T10:00:00.000Z")]
  const asks = (t: ThreadView) => queueViewOf(t) === "needs-you"
  try {
    walkWithin("current", asks)
    assert.equal(nextThreadNeedingYou(threads, "current", "fifo", {})?.id, "a1", "opened from Needs you: the next ask")
    // A link in that thread's transcript opens another thread: no row named a list for it.
    assert.equal(nextThreadNeedingYou(threads, "linked", "fifo", {})?.id, "pinned-ask", "a thread opened any other way walks the whole Queue")
    // Done moves the walk on to a1, and the list goes with it: past the last ask the walk ends.
    carryWalk("current", "a1")
    assert.equal(nextThreadNeedingYou(threads, "a1", "fifo", { current: Date.now() }), undefined, "still within Needs you after one step")
    assert.equal(nextThreadNeedingYou(threads, "current", "fifo", {})?.id, "pinned-ask", "the thread it left keeps nothing")
    // A row opened from another tab names no list.
    walkWithin("a1", null)
    assert.equal(nextThreadNeedingYou(threads, "a1", "fifo", { current: Date.now() })?.id, "pinned-ask")
  } finally {
    walkWithin("", null)
  }
})

// Every row held (a turn still going, a cut-off worker) is not an error: the toast says why, as the row's own
// swipe does (Pullfrog on colinhacks/frizz#176).
test("Mark all done names held rows apart from failed ones", () => {
  assert.equal(markAllDoneText(0, 3, 0), "Still running — open each thread to finish it")
  assert.equal(markAllDoneText(0, 2, 1), "Couldn’t mark any done")
  assert.equal(markAllDoneText(4, 1, 1), "Marked 4 threads done · 2 still open")
  assert.equal(markAllDoneText(1, 0, 0), "Marked 1 thread done")
})

// "Mark all done" and its Undo each send one request per row, and each is a board write on the server, so
// both go through one pool that keeps at most N on the wire (review of #176: Undo sent all 60 at once).
test("the Mark all done pool keeps at most N requests in flight, runs every item once, and survives a failure", async () => {
  let inFlight = 0
  let peak = 0
  const ran: number[] = []
  const items = Array.from({ length: 20 }, (_, i) => i)
  await eachAtMost(items, 6, async (i) => {
    inFlight++
    peak = Math.max(peak, inFlight)
    await new Promise((resolve) => setTimeout(resolve, (i * 7) % 5))
    inFlight--
    ran.push(i)
    if (i === 3) throw new Error("one request failed")
  })
  assert.equal(peak, 6, "six at a time, never more")
  assert.deepEqual([...ran].sort((a, b) => a - b), items, "every item ran once, past the one that failed")
  let few = 0
  await eachAtMost(["a", "b"], 6, async () => { few++ })
  assert.equal(few, 2)
  await eachAtMost([], 6, async () => assert.fail("nothing to run"))
})
