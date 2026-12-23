import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import type { ThreadView } from "@frizz/shared"
import { orderByInteraction, sectionThreads, type QueueDirection } from "../groups.ts"
import { PHONE_COLUMNS, phoneColumnOrder, phoneColumnReading, phoneLineReading, phoneLists, rowInMotion, type PhoneList } from "./phoneLists.ts"

// EVERY PHONE LIST'S COLUMN READS IN ITS LIST'S ORDER. A list sorted by one instant and showing another in
// its right-hand column reads out of order, and the phone did that twice (lib/phoneLists.ts has the two
// cases). This walks every list PHONE_COLUMNS defines, so a new list has to declare what its order says
// about its column, and is held to it here.

const now = Date.now()
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString()
const ahead = (minutes: number) => new Date(now + minutes * 60_000).toISOString()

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

const pendingAsk = { questions: [{ question: "?", options: [] }] } as ThreadView["pendingAsk"]

// A board whose bands each arrive in an order their column does NOT read, so a list that forgot to order
// by its column fails below. Snoozed in activity order wakes 2d, 40m, 15h; Done in rest order was
// finished in the opposite order.
const board: ThreadView[] = [
  row("handoff-old", { lastAssistantAt: ago(300) }),
  row("ask", { pendingAsk, lastAssistantAt: ago(120) }),
  row("handoff-new", { lastAssistantAt: ago(10) }),
  row("running", { runtime: "running", needsYou: false, lastActivityAt: ago(1) }),
  row("snooze-2d", { needsYou: false, lastAssistantAt: ago(5), snooze: { kind: "until", until: ahead(2 * 24 * 60) } }),
  row("snooze-40m", { needsYou: false, lastAssistantAt: ago(50), snooze: { kind: "until", until: ahead(40) } }),
  row("snooze-15h", { needsYou: false, lastAssistantAt: ago(90), snooze: { kind: "until", until: ahead(15 * 60) } }),
  // A worker's own park on a PR: no clock, so it reads nothing and sits after every timed row.
  row("watching-pr", { needsYou: false, lastAssistantAt: ago(2), lastFence: { kind: "awaiting", hints: {} } as ThreadView["lastFence"] }),
  row("done-quiet-for-days", { state: "archived", needsYou: false, lastAssistantAt: ago(3 * 24 * 60), archivedAt: ago(5) }),
  row("done-an-hour-ago", { state: "archived", needsYou: false, lastAssistantAt: ago(70), archivedAt: ago(60) }),
  row("done-legacy", { state: "archived", needsYou: false, lastAssistantAt: ago(600) }),
]

const instants = (list: PhoneList, rows: readonly ThreadView[]) =>
  rows.map((t) => PHONE_COLUMNS[list].at(t, now, rowInMotion(t)))

function assertMonotonic(list: PhoneList, rows: readonly ThreadView[], direction: "up" | "down") {
  const read = instants(list, rows)
  const timed = read.filter((at): at is number => at !== undefined)
  assert.ok(timed.length >= 2, `${list}: the fixture gives the list at least two readings to compare`)
  const sorted = [...timed].sort((a, b) => (direction === "up" ? a - b : b - a))
  assert.deepEqual(timed, sorted, `${list}: the column reads in the list's order (${rows.map((t) => t.id).join(", ")})`)
  if (PHONE_COLUMNS[list].order === "soonest") {
    const firstBlank = read.indexOf(undefined)
    assert.ok(firstBlank === -1 || read.slice(firstBlank).every((at) => at === undefined), `${list}: rows with no reading come last`)
  }
}

for (const direction of ["fifo", "lifo"] as QueueDirection[]) {
  test(`every phone list's column reads in its order (queue ${direction})`, () => {
    const lists = phoneLists(sectionThreads(board, direction), direction, now)
    for (const list of Object.keys(PHONE_COLUMNS) as PhoneList[]) {
      const order = phoneColumnOrder(list)
      if (order === "own") continue
      if (order === "soonest") assertMonotonic(list, lists[list], "up")
      if (order === "newest") assertMonotonic(list, lists[list], "down")
      if (order === "queue") assertMonotonic(list, lists[list], direction === "fifo" ? "up" : "down")
    }
  })
}

// The fixture can fail: read the old way, both lists come out of order.
test("the fixture catches the two lists that read out of order before", () => {
  const sections = sectionThreads(board, "fifo")
  const wakes = orderByInteraction(sections.snoozed).map((t) => PHONE_COLUMNS.snoozed.at(t, now, false)).filter((at) => at !== undefined)
  assert.notDeepEqual(wakes, [...wakes].sort((a, b) => a - b), "Snoozed by last activity reads its wakes out of order")
  const rests = sections.inactive.map((t) => Date.parse(t.lastAssistantAt ?? ""))
  assert.notDeepEqual(rests, [...rests].sort((a, b) => b - a), "Done by finish time reads rest times out of order")
})

test("Snoozed reads soonest first, its no-clock park last", () => {
  const lists = phoneLists(sectionThreads(board, "fifo"), "fifo", now)
  assert.deepEqual(lists.snoozed.map((t) => t.id), ["snooze-40m", "snooze-15h", "snooze-2d", "watching-pr"])
})

// "INDEFINITELY" (2026-12-23) is the human's own to-do list, so it leads the soonest wake, latest first.
test("threads snoozed indefinitely lead Snoozed, the most recently snoozed first", () => {
  const someday = [
    row("someday-old", { needsYou: false, lastAssistantAt: ago(1), snooze: { kind: "indefinite", since: ago(600) } }),
    row("someday-new", { needsYou: false, lastAssistantAt: ago(900), snooze: { kind: "indefinite", since: ago(30) } }),
  ]
  const lists = phoneLists(sectionThreads([...board, ...someday], "fifo"), "fifo", now)
  assert.deepEqual(lists.snoozed.map((t) => t.id), ["someday-new", "someday-old", "snooze-40m", "snooze-15h", "snooze-2d", "watching-pr"])
})

// The board draws every row's right-hand reading through PHONE_COLUMNS. A reading computed beside it in the
// component is how the column and the order came apart the first time.
test("MobileBoard reads its rows' column only through PHONE_COLUMNS", () => {
  const source = readFileSync(new URL("../components/MobileBoard.tsx", import.meta.url), "utf8")
  for (const reading of ["ageSpan(", "spanUntil(", "wakeReading(", "lastActiveLabelAt("]) {
    assert.ok(!source.includes(reading), `MobileBoard calls ${reading}…) itself; read the column through phoneColumnReading`)
  }
})

// THE WAKE IS ON THE LINE, NOT IN THE COLUMN (2026-12-02): the title takes the row's width, and the order
// still follows the instant the rows read.
test("Snoozed reads its wake on the row's line and leaves the column empty", () => {
  const lists = phoneLists(sectionThreads(board, "fifo"), "fifo", now)
  for (const t of lists.snoozed) assert.equal(phoneColumnReading("snoozed", t, now, false), null, `${t.id}: no right-hand column`)
  assert.equal(phoneLineReading("snoozed", lists.snoozed[0]!, now, false), "wakes in 40m")
  assert.match(phoneLineReading("snoozed", lists.snoozed[2]!, now, false)!, /^wakes \S/, "past a day, a wall clock")
  assert.equal(phoneLineReading("snoozed", lists.snoozed.at(-1)!, now, false), null, "a park with no clock reads nothing")
  // Every other list keeps its column, and puts nothing on the line.
  const ask = lists.queue[0]!
  assert.equal(phoneLineReading("queue", ask, now, false), null)
  assert.notEqual(phoneColumnReading("queue", ask, now, false), null)
})
