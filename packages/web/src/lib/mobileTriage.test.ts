import { test } from "node:test"
import assert from "node:assert/strict"
import type { ThreadView } from "@frizz/shared"
import { sectionThreads } from "../groups.ts"
import { nextThreadNeedingYou, phoneBands, phoneQueue } from "./mobileTriage.ts"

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

test("opted-in pins stay on the shelf but take one turn in queue order", () => {
  const first = rested("first", "2026-10-18T09:00:00Z")
  const report = row("report", { pinnedAt: "2026-10-02", queuePinnedThreads: true, plainReport: true, lastAssistantAt: "2026-10-18T10:00:00Z" })
  const question = row("question", { pinnedAt: "2026-10-01", queuePinnedThreads: true, pendingAsk, lastAssistantAt: "2026-10-18T11:00:00Z" })
  const threads = [question, first, report]
  const bands = phoneBands(sectionThreads(threads), "fifo")
  assert.deepEqual(bands.pinned, [question, report])
  assert.deepEqual(bands.queue, [first, report, question])
  assert.deepEqual(phoneQueue(threads, "lifo"), [question, report, first])
  assert.equal(nextThreadNeedingYou(threads, first.id, "fifo", {}, "all"), report)
  assert.equal(nextThreadNeedingYou(threads, report.id, "fifo", {}, "all"), question)
  assert.equal(nextThreadNeedingYou(threads, first.id, "fifo", {}, "asks"), question)
})

test("a pinned thread is on the Pinned shelf alone, and the triage loop reaches its ask only from the shelf", () => {
  const pinnedAsk = row("project-b~pinned-ask", { pendingAsk, lastAssistantAt: "2026-11-18T10:00:00Z", pinnedAt: "2026-10-15T09:00:00Z" })
  const pinnedWorker = row("project-a~pinned-running", { runtime: "running", needsYou: false, pinnedAt: "2026-10-16T09:00:00Z" })
  const handoff = rested("project-a~handoff", "2026-11-18T09:00:00Z")
  const worker = running("project-a~running")
  const threads = [handoff, pinnedWorker, worker, pinnedAsk]
  const bands = phoneBands(sectionThreads(threads, "lifo"), "lifo")
  assert.deepEqual(bands.pinned, [pinnedAsk, pinnedWorker], "the shelf's own order, oldest pin first")
  assert.deepEqual(bands.queue, [handoff], "no pin in the Queue, not even one that is asking")
  assert.deepEqual(bands.running, [worker], "nor in Running")
  assert.deepEqual(phoneQueue(threads, "lifo"), [pinnedAsk, pinnedWorker, handoff], "the Queue tab's order, shelf first")
  assert.equal(nextThreadNeedingYou(threads, "elsewhere", "lifo", {})?.id, "project-a~handoff", "off the shelf, the loop passes over the pinned ask")
  assert.equal(nextThreadNeedingYou(threads, "project-b~pinned-ask", "lifo", {})?.id, "project-a~handoff", "from a pin, on to the Queue, past the running pin")
})

test("Done on a Queue row never lands on a pin; Done on a pin walks on down the shelf, then the Queue", () => {
  const pin = (id: string, pinnedAt: string) => row(id, { pendingAsk, lastAssistantAt: "2026-11-18T10:00:00Z", pinnedAt })
  const first = pin("pinned-first", "2026-10-15T09:00:00Z")
  const second = pin("pinned-second", "2026-10-16T09:00:00Z")
  const current = rested("current", "2026-11-18T08:00:00Z")
  const later = rested("later", "2026-11-18T09:00:00Z")
  const threads = [current, later, first, second]
  assert.equal(nextThreadNeedingYou(threads, "current", "fifo", {})?.id, "later")
  assert.equal(nextThreadNeedingYou([current, first, second], "current", "fifo", {}), undefined, "the last Queue row goes back to the board, not to a pin")
  assert.equal(nextThreadNeedingYou(threads, "pinned-first", "fifo", {})?.id, "pinned-second")
  assert.equal(nextThreadNeedingYou(threads, "pinned-second", "fifo", {})?.id, "current", "the row below the last pin")
  assert.equal(nextThreadNeedingYou([current, first], "pinned-first", "fifo", {})?.id, "current")
})

test("Done moves on to the row below the one filed, and reaches the rows above it last", () => {
  const rows = ["one", "two", "three", "four", "five"].map((id, i) => rested(id, `2026-11-18T0${i + 1}:00:00Z`))
  const next = (from: string, threads = rows, archivingAt: Record<string, number> = {}) => nextThreadNeedingYou(threads, from, "fifo", archivingAt)?.id
  assert.equal(next("three"), "four", "not the top row the operator passed over")
  assert.equal(next("four", rows, { three: Date.now() }), "five", "past a row filed a moment ago")
  assert.equal(next("five", rows, { three: Date.now(), four: Date.now() }), "one", "then wraps to the top")
  assert.equal(next("three", rows, { three: Date.now() }), "four", "the filed row's own optimistic Done keeps its place")
  const movedOut = rows.filter((t) => t.id !== "three").concat({ ...rows[2]!, state: "archived" } as ThreadView)
  assert.equal(nextThreadNeedingYou(movedOut, "three", "fifo", {}, "all", true)?.id, "four", "a Queue row the board already moved out goes back by its time")
  assert.equal(nextThreadNeedingYou(movedOut, "three", "fifo", {}, "all", false)?.id, "one", "one opened from Snoozed or Running had no place: the top row")
  assert.equal(nextThreadNeedingYou(rows, "three", "lifo", {})?.id, "two", "Newest first walks the other way")
})

test("while the Queue lists the asks alone, the triage loop passes over the handoffs it hid", () => {
  const handoff = rested("project-a~handoff", "2026-11-18T08:00:00Z")
  const question = ask("project-a~question", "2026-11-18T09:00:00Z")
  const threads = [handoff, question]
  assert.equal(nextThreadNeedingYou(threads, "elsewhere", "fifo", {}, "all")?.id, "project-a~handoff", "control: every waiting row takes its turn")
  assert.equal(nextThreadNeedingYou(threads, "elsewhere", "fifo", {}, "asks")?.id, "project-a~question")
  assert.equal(nextThreadNeedingYou(threads, "project-a~question", "fifo", {}, "asks"), undefined, "back to the board when no ask is left")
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
