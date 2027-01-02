import assert from "node:assert/strict"
import { test } from "node:test"
import type { BoardDonePage, BoardSnapshot, ThreadView } from "@frizz/shared"
import { compareDone, doneCursorOf } from "@frizz/shared"
import { applyDelta, holdThreads, putThreads, resetProjectState, setBoard, store } from "../store.ts"
import { orderDone } from "../groups.ts"
import { doneHistory, doneListMore, doneRowsCounted, doneRowsShown, loadMoreDone, requestThread, requestRestingChildren, searchDone, setDoneSource, threadLookupState } from "./doneHistory.ts"

/** No Done thread of these boards has a resting child. */
const NO_CHILDREN = { boardChildren: async () => ({ threads: [] }), put: () => {}, threads: () => store.board?.threads ?? [] }

// A PAGE'S BOARD HOLDS ONLY THE NEWEST DONE THREADS (server board-window.ts), and lib/doneHistory.ts reads
// the rest as they are needed. These pin the client's half of that contract: the Done list never draws a
// row out of its true order, paging walks the whole band once, a thread named by its slug is read before
// it is called missing, and nothing read late overwrites, or brings back, what the board's stream has
// already said.

function done(id: string, minute: number): ThreadView {
  return {
    id,
    title: id,
    kind: "session",
    state: "archived",
    archived: false,
    runtime: "exited",
    archivedAt: new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString(),
    dependsOn: [],
  } as unknown as ThreadView
}

const ALL = Array.from({ length: 30 }, (_, i) => done(`t${String(i).padStart(2, "0")}`, i))
const NEWEST_FIRST = [...ALL].sort((a, b) => compareDone(doneCursorOf(a), doneCursorOf(b)))

/** The server's side, in miniature: the newest `n` as a board, the rest paged after a cursor. */
function serverBoard(n: number): BoardSnapshot {
  const window = NEWEST_FIRST.slice(0, n)
  return {
    projectDir: "/p",
    projectName: "p",
    projectLabel: "p",
    threads: window,
    errors: [],
    warnings: [],
    doneCount: ALL.length,
    olderDone: { before: doneCursorOf(window.at(-1)!), count: ALL.length - n },
  }
}
function page(before: { at: number; id: string } | undefined, limit: number): BoardDonePage {
  const from = before ? NEWEST_FIRST.findIndex((t) => compareDone(doneCursorOf(t), before) > 0) : 0
  const threads = from < 0 ? [] : NEWEST_FIRST.slice(from, from + limit)
  const more = from >= 0 && from + limit < NEWEST_FIRST.length
  return more ? { threads, next: doneCursorOf(threads.at(-1)!) } : { threads }
}

function source(pages: { calls: number }, limit = 7, slugRead?: (slugs: string[]) => ThreadView[]) {
  setDoneSource("", {
    ...NO_CHILDREN,
    boardDone: async ({ before }) => {
      pages.calls++
      return page(before, limit)
    },
    boardThreads: async ({ slugs }) => ({ threads: slugRead ? slugRead(slugs) : NEWEST_FIRST.filter((t) => slugs.includes(t.id)) }),
    hold: (threads) => void holdThreads(threads),
    key: (slug) => slug,
  })
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const shownNow = () => doneRowsShown(orderDone([...(store.board?.threads ?? [])] as ThreadView[]), doneHistory.scopes[""]?.boundary ?? null)

test("the Done list is drawn down to the window's edge, and paging walks the rest once, in order", async () => {
  resetProjectState()
  const pages = { calls: 0 }
  source(pages)
  assert.equal(setBoard(serverBoard(10)), true)
  assert.deepEqual(shownNow().map((t) => t.id), NEWEST_FIRST.slice(0, 10).map((t) => t.id))
  for (let guard = 0; doneHistory.scopes[""]!.before && guard < 10; guard++) {
    loadMoreDone()
    await settle()
  }
  assert.equal(pages.calls, 3, "20 older threads, 7 a page")
  assert.deepEqual(shownNow().map((t) => t.id), NEWEST_FIRST.map((t) => t.id), "every Done thread, in the band's order")
  assert.equal(store.board!.threads.length, ALL.length, "each once")
})

test("a Done thread past the window that reaches the board early waits for the pages to reach it", () => {
  resetProjectState()
  source({ calls: 0 })
  setBoard(serverBoard(10))
  // An old Done thread a delta carried (something about it changed): it is on the board, so lookups find
  // it, but drawn now it would sit above rows the list has not read yet.
  const stray = NEWEST_FIRST[25]!
  applyDelta({ type: "board-delta", seq: 1, bootId: "b", upserts: [stray], removed: [] })
  assert.ok(store.board!.threads.some((t) => t.id === stray.id))
  assert.ok(!shownNow().some((t) => t.id === stray.id))
})

test("a thread named by its slug is pending until the server answers, then found or missing", async () => {
  resetProjectState()
  source({ calls: 0 })
  setBoard(serverBoard(10))
  const old = NEWEST_FIRST[20]!
  assert.equal(threadLookupState(old.id), "pending", "not on the board, but the board left threads out")
  requestThread(old.id)
  await settle()
  assert.ok(store.board!.threads.some((t) => t.id === old.id), "read onto the board")
  requestThread("no-such-thread")
  await settle()
  assert.equal(threadLookupState("no-such-thread"), "missing")
})

test("a board that left nothing out answers a lookup itself: absent is missing", () => {
  resetProjectState()
  source({ calls: 0 })
  const whole = { ...serverBoard(30), olderDone: undefined }
  setBoard(whole)
  assert.equal(threadLookupState("no-such-thread"), undefined)
})

test("a read that raced the stream never overwrites a thread the board holds, nor brings back a removed one", async () => {
  resetProjectState()
  const old = NEWEST_FIRST[20]!
  const removed = NEWEST_FIRST[21]!
  // The read answers with a stale copy of `old` and with `removed`, which a delta deleted meanwhile.
  source({ calls: 0 }, 7, () => [{ ...old, title: "stale" }, removed])
  setBoard(serverBoard(10))
  requestThread(old.id)
  requestThread(removed.id)
  applyDelta({ type: "board-delta", seq: 1, bootId: "b", upserts: [{ ...old, title: "fresh" }], removed: [removed.id] })
  await settle()
  assert.equal(store.board!.threads.find((t) => t.id === old.id)?.title, "fresh")
  assert.ok(!store.board!.threads.some((t) => t.id === removed.id))
  assert.equal(threadLookupState(removed.id), "missing")
})

test("the Done count is the server's, and a delta moves it", () => {
  resetProjectState()
  source({ calls: 0 })
  setBoard(serverBoard(10))
  assert.equal(doneHistory.scopes[""]!.doneCount, 30)
  const { threads: _threads, ...meta } = { ...serverBoard(10), doneCount: 31 }
  applyDelta({ type: "board-delta", seq: 1, bootId: "b", upserts: [], removed: [], meta: { ...meta, errorItems: [] } })
  assert.equal(doneHistory.scopes[""]!.doneCount, 31)
})

test("a new board read starts the window over, and a page read for the old one is dropped", async () => {
  resetProjectState()
  source({ calls: 0 })
  setBoard(serverBoard(10))
  loadMoreDone()
  setBoard(serverBoard(10)) // a resync lands while the page is on its way
  await settle()
  assert.equal(store.board!.threads.length, 10)
  assert.deepEqual(doneHistory.scopes[""]!.before, serverBoard(10).olderDone!.before)
})

test("a lookup that fails in transit is not an answer: it stays pending, and its askers wait through the retries", async (t) => {
  resetProjectState()
  let fail = true
  let asks = 0
  const old = NEWEST_FIRST[20]!
  source({ calls: 0 }, 7, (slugs) => {
    asks++
    if (fail) throw new Error("network")
    return NEWEST_FIRST.filter((x) => slugs.includes(x.id))
  })
  setBoard(serverBoard(10))
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
  let answered = false
  void requestThread(old.id).then(() => (answered = true))
  await flush()
  assert.equal(threadLookupState(old.id), "pending", "a dropped read never says missing")
  assert.equal(answered, false, "a failure is not an answer: whoever waits keeps waiting")
  // A parked route or a Console click asks again as soon as its wait ends: it must get the same lookup.
  void requestThread(old.id)
  await flush()
  t.mock.timers.tick(1_999)
  await flush()
  assert.equal(asks, 1, "nothing asks again before the wait is up")
  t.mock.timers.tick(1)
  await flush()
  assert.equal(asks, 2, "then once")
  assert.equal(answered, false)
  fail = false
  t.mock.timers.tick(3_999)
  await flush()
  assert.equal(asks, 2, "the wait doubles")
  t.mock.timers.tick(1)
  await flush()
  t.mock.timers.reset()
  assert.equal(asks, 3)
  assert.equal(answered, true, "the answer settles it")
  assert.ok(store.board!.threads.some((x) => x.id === old.id), "found")
  assert.equal(doneHistory.lookups[old.id], undefined, "settled")
})

test("a new board read ends a failed lookup's wait, and the same id is asked of the new read", async (t) => {
  resetProjectState()
  let fail = true
  let asks = 0
  const old = NEWEST_FIRST[20]!
  source({ calls: 0 }, 7, (slugs) => {
    asks++
    if (fail) throw new Error("network")
    return NEWEST_FIRST.filter((x) => slugs.includes(x.id))
  })
  setBoard(serverBoard(10))
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let answered = false
  void requestThread(old.id).then(() => (answered = true))
  for (let i = 0; i < 10; i++) await Promise.resolve()
  fail = false
  setBoard(serverBoard(10)) // the network is back: a resync lands while the lookup waits
  for (let i = 0; i < 10; i++) await Promise.resolve()
  assert.equal(answered, true, "the wait ends with the read it was waiting on")
  assert.equal(asks, 1, "and the old read's retry never runs")
  await requestThread(old.id)
  t.mock.timers.reset()
  assert.equal(asks, 2)
  assert.ok(store.board!.threads.some((x) => x.id === old.id))
})

test("a new board read drops a lookup in flight, and the same id is asked of the new read", async () => {
  resetProjectState()
  const calls: string[][] = []
  const old = NEWEST_FIRST[20]!
  setDoneSource("", {
    ...NO_CHILDREN,
    boardDone: async () => ({ threads: [] }),
    boardThreads: async ({ slugs }) => (calls.push(slugs), { threads: [old] }),
    hold: (threads) => void holdThreads(threads),
    key: (slug) => slug,
  })
  setBoard(serverBoard(10))
  const first = requestThread(old.id)
  setBoard(serverBoard(10)) // a resync lands while it is on its way
  await first
  assert.ok(!store.board!.threads.some((t) => t.id === old.id), "the outdated answer is dropped")
  assert.equal(threadLookupState(old.id), "pending", "and the thread is still to be asked for")
  await requestThread(old.id)
  assert.equal(calls.length, 2)
  assert.ok(store.board!.threads.some((t) => t.id === old.id))
})

test("a palette search reads one page from the window's edge, then each next page only when asked", async () => {
  resetProjectState()
  const asked: { before?: string; query?: string }[] = []
  setDoneSource("", {
    ...NO_CHILDREN,
    // Every thread matches the query: the window holds the newest 10, and the search must reach the other 20.
    boardDone: async ({ before, query, limit }) => {
      asked.push({ before: before?.id, query })
      return page(before, Math.min(limit, 7))
    },
    boardThreads: async () => ({ threads: [] }),
    hold: (threads) => void holdThreads(threads),
    key: (slug) => slug,
  })
  setBoard(serverBoard(10))
  let landed = 0
  const search = searchDone("t", () => landed++)
  search.more() // a read is already out: not a second one
  for (let i = 0; i < 5; i++) await settle()
  assert.equal(asked.length, 1, "one page, until the palette asks for more")
  assert.equal(asked[0]!.before, NEWEST_FIRST[9]!.id, "read from the window's edge")
  assert.equal(store.board!.threads.length, 17)
  assert.equal(landed, 1)
  for (let guard = 0; search.hasMore() && guard < 10; guard++) {
    search.more()
    for (let i = 0; i < 3; i++) await settle()
  }
  assert.equal(store.board!.threads.length, ALL.length, "every match is on the board")
  assert.equal(asked.length, 3)
  assert.ok(asked.every((a) => a.query === "t"))
  search.more()
  await settle()
  assert.equal(asked.length, 3, "nothing past the last page")
})

// Pullfrog on #224, its case: 551 Done threads with one title. The palette read every page up front until a
// cap of 500, so the window's 50 and 500 more were found and the last server page was never read.
test("a palette search reaches every match of a query broader than any cap", async () => {
  resetProjectState()
  const many = Array.from({ length: 551 }, (_, i) => ({ ...done(`deploy-${String(i).padStart(3, "0")}`, i), title: "Deployment check" }) as ThreadView)
  const newest = [...many].sort((a, b) => compareDone(doneCursorOf(a), doneCursorOf(b)))
  let reads = 0
  setDoneSource("", {
    ...NO_CHILDREN,
    boardDone: async ({ before, limit }) => {
      reads++
      const from = before ? newest.findIndex((t) => compareDone(doneCursorOf(t), before) > 0) : 0
      const threads = newest.slice(from, from + Math.min(limit, 100))
      return from + threads.length < newest.length ? { threads, next: doneCursorOf(threads.at(-1)!) } : { threads }
    },
    boardThreads: async () => ({ threads: [] }),
    hold: (threads) => void holdThreads(threads),
    key: (slug) => slug,
  })
  const window = newest.slice(0, 50)
  setBoard({ ...serverBoard(10), threads: window, doneCount: 551, olderDone: { before: doneCursorOf(window.at(-1)!), count: 501 } })
  const search = searchDone("deployment")
  for (let guard = 0; search.hasMore() && guard < 20; guard++) {
    await settle()
    search.more()
  }
  assert.equal(store.board!.threads.length, 551, "the window's 50 and all 501 older matches")
  assert.equal(reads, 6, "five full pages and the last one")
})

// Pullfrog on #224: a resync while a palette query stood replaced the board, which dropped the older matches
// the search had read, and the search, tied to the old board read, read no more. In Chrome the list fell
// from 150 rows to 50 and scrolling to its end asked nothing.
test("a palette search starts over from the new edge when its board is read again", async () => {
  resetProjectState()
  const asked: (string | undefined)[] = []
  setDoneSource("", {
    ...NO_CHILDREN,
    boardDone: async ({ before, limit }) => (asked.push(before?.id), page(before, Math.min(limit, 7))),
    boardThreads: async () => ({ threads: [] }),
    hold: (threads) => void holdThreads(threads),
    key: (slug) => slug,
  })
  setBoard(serverBoard(10))
  let landed = 0
  const search = searchDone("t", () => landed++)
  await settle()
  assert.equal(store.board!.threads.length, 17, "the first page")
  setBoard(serverBoard(10)) // the resync: a new board, without the matches read so far
  assert.equal(store.board!.threads.length, 10)
  for (let i = 0; i < 3; i++) await settle()
  assert.equal(store.board!.threads.length, 17, "read again from the new board's edge, with no scroll")
  assert.deepEqual(asked, [NEWEST_FIRST[9]!.id, NEWEST_FIRST[9]!.id])
  assert.equal(landed, 2)
  for (let guard = 0; search.hasMore() && guard < 10; guard++) {
    search.more()
    for (let i = 0; i < 3; i++) await settle()
  }
  assert.equal(store.board!.threads.length, ALL.length, "and on to the end")
  search.cancel()
  setBoard(serverBoard(10))
  for (let i = 0; i < 3; i++) await settle()
  assert.equal(asked.length, 4, "a cancelled search does not start over")
})

test("a palette query typed over stops reading its pages", async () => {
  resetProjectState()
  let reads = 0
  setDoneSource("", {
    ...NO_CHILDREN,
    boardDone: async ({ before }) => (reads++, page(before, 3)),
    boardThreads: async () => ({ threads: [] }),
    hold: (threads) => void holdThreads(threads),
    key: (slug) => slug,
  })
  setBoard(serverBoard(10))
  const search = searchDone("t")
  search.cancel()
  for (let i = 0; i < 10; i++) {
    search.more()
    await settle()
  }
  assert.equal(reads, 1, "the read already on its way, and no more")
  assert.equal(search.hasMore(), false)
  assert.equal(store.board!.threads.length, 10, "and what it read is not held")
})

// Pullfrog on #224: a resync while a lookup was on its way made the surface ask again, and the ask got
// the OLD read's promise back, whose answer is discarded on landing, so the surface sat on its loader.
test("a lookup asked again after a new board read, while the old read is still on its way, makes a read of its own", async () => {
  resetProjectState()
  const old = NEWEST_FIRST[20]!
  const pending: (() => void)[] = []
  setDoneSource("", {
    ...NO_CHILDREN,
    boardDone: async () => ({ threads: [] }),
    boardThreads: () => new Promise((resolve) => pending.push(() => resolve({ threads: [old] }))),
    hold: (threads) => void holdThreads(threads),
    key: (slug) => slug,
  })
  setBoard(serverBoard(10))
  const first = requestThread(old.id)
  setBoard(serverBoard(10)) // the resync, with the first read still out
  const second = requestThread(old.id)
  assert.notEqual(second, first, "not the outdated read")
  assert.equal(pending.length, 2, "a read of the new board's own")
  pending[1]!() // the new read lands first, then the old one
  await second
  pending[0]!()
  await first
  assert.ok(store.board!.threads.some((t) => t.id === old.id), "found")
  assert.equal(doneHistory.lookups[old.id], undefined, "settled, not pending")
})

// The pages past a window can be nothing but finished children, which no Done list draws. A list that
// draws every row the servers count has nothing left to read, however much history is behind it
// (Pullfrog on #224, a58ef3a: one newest parent over 450 older children read 251 of them for no row).
test("a Done list that draws every counted row reads no further", () => {
  resetProjectState()
  source({ calls: 0 })
  setBoard({ ...serverBoard(10), doneCount: 10 }) // the 20 older threads are children: none of them is counted
  const scopes = doneHistory.scopes
  assert.ok(scopes[""]!.before, "the window stopped short of the board's oldest thread")
  assert.equal(doneListMore(scopes, 10), false, "all ten counted rows drawn")
  assert.equal(doneListMore(scopes, 9), true, "a counted row still unread")
  assert.equal(doneListMore({ "": { ...scopes[""]!, doneCount: undefined } }, 10), true, "no count: read to the end")
  assert.equal(doneListMore({ "": { ...scopes[""]!, before: null } }, 0), false, "nothing past the window")
})

// A row this page has just marked done is drawn before any server counts it. Counted, it would end the
// list one row early, with a counted row still unread (Pullfrog on #224, 9b0b6b2).
test("a row only this page has marked done does not count toward the list's end", () => {
  const held = NEWEST_FIRST.slice(0, 3)
  const justMarked = { ...done("fresh", 59), id: "fresh" } as ThreadView
  const heldAsRunning = { ...justMarked, state: "running" } as unknown as ThreadView
  assert.equal(doneRowsCounted([justMarked, ...held], [heldAsRunning, ...held]), 3)
})

// THE RESTING CHILDREN OF FINISHED THREADS, which a page's board counts (ThreadView.openChildren) and leaves out.

const FINISHED = { ...done("finished", 40), openChildren: 2 } as ThreadView
const child = (id: string, over: Partial<ThreadView> = {}) =>
  ({ ...done(id, 0), state: "open", archivedAt: undefined, runtime: "turn-idle", parentSlug: FINISHED.id, spawnedAt: "2026-12-01T09:00:00.000Z", ...over }) as ThreadView
// A new one each time: the store writes into the board it is given.
const childless = (): BoardSnapshot => ({ ...serverBoard(30), olderDone: undefined, threads: [{ ...FINISHED }], restingChildren: 2 })
const held = (id: string) => store.board!.threads.find((t) => t.id === id)

function childSource(boardChildren: Parameters<typeof setDoneSource>[1]["boardChildren"]) {
  setDoneSource("", {
    boardDone: async () => ({ threads: [] }),
    boardThreads: async () => ({ threads: [] }),
    boardChildren,
    hold: (threads) => void holdThreads(threads),
    put: (threads) => void putThreads(threads),
    threads: () => store.board?.threads ?? [],
    key: (slug) => slug,
  })
}

// Pullfrog on #366: the read compared the finished thread's children alone, so a child a delta had made an
// ordinary thread meanwhile looked like one the page had never had, and the older answer put it back.
test("a read of a finished thread's children never undoes what a delta said of one meanwhile", async () => {
  resetProjectState()
  let answer = () => {}
  childSource(() => new Promise((resolve) => (answer = () => resolve({ threads: [child("a"), child("b")] }))))
  setBoard(childless())
  requestRestingChildren(FINISHED.id)
  applyDelta({ type: "board-delta", seq: 1, bootId: "b", upserts: [child("a", { parentSlug: undefined, title: "promoted" })], removed: [] })
  answer()
  await settle()
  assert.equal(held("a")?.title, "promoted")
  assert.equal(held("a")?.parentSlug, undefined)
  assert.ok(held("b"), "the other child is read")
})

// Pullfrog on #366: a slow read of a finished thread put a renamed child's old title over the one a search had
// brought since, until the parent was read again.
test("an older read never lands over a child a later one brought", async () => {
  resetProjectState()
  const answers: ((threads: ThreadView[]) => void)[] = []
  childSource((input) =>
    "parents" in input
      ? new Promise((resolve) => answers.push((threads) => resolve({ threads })))
      : Promise.resolve({ threads: [child("a", { title: "renamed" })] }))
  setBoard(childless())
  requestRestingChildren(FINISHED.id)
  applyDelta({ type: "board-delta", seq: 1, bootId: "b", upserts: [], removed: [], resting: { [FINISHED.id]: ["a"] } })
  searchDone("renamed")
  await settle()
  answers[0]!([child("a", { title: "before" }), child("b")])
  await settle()
  assert.equal(held("a")?.title, "renamed")
  assert.ok(held("b"), "the other child is read")
  answers[1]!([child("a", { title: "renamed again" }), child("b")])
  await settle()
  assert.equal(held("a")?.title, "renamed again", "the read after the delta")
})

// Pullfrog on #366: a search that matched more children than one answer holds lost the rest.
test("a palette search reads every page of the resting children that match", async () => {
  resetProjectState()
  const all = Array.from({ length: 5 }, (_, i) => child(`kid-${i}`))
  const asked: (string | undefined)[] = []
  childSource(async (input) => {
    if (!("query" in input)) return { threads: [] }
    asked.push(input.before?.id)
    const from = input.before ? all.findIndex((t) => t.id === input.before!.id) + 1 : 0
    const threads = all.slice(from, from + 2)
    return from + 2 < all.length ? { threads, next: { at: 0, id: threads.at(-1)!.id } } : { threads }
  })
  setBoard(childless())
  const search = searchDone("kid")
  for (let guard = 0; search.hasMore() && guard < 10; guard++) {
    await settle()
    search.more()
  }
  assert.deepEqual(asked, [undefined, "kid-1", "kid-3"])
  assert.ok(all.every((t) => held(t.id)))
})

// A delta names each resting child that speaks. Read again for every match a delta had ever named, one typed
// word cost a read of every finished parent whose children the search had just brought.
test("a palette search reads a child again only when a delta named it while the search was out", async () => {
  resetProjectState()
  const all = Array.from({ length: 4 }, (_, i) => child(`kid-${i}`, { parentSlug: `finished-${i}` }))
  const board = (): BoardSnapshot => ({ ...childless(), threads: all.map((t) => ({ ...FINISHED, id: t.parentSlug!, slug: t.parentSlug! }) as ThreadView) })
  const named = (seq: number, threads: ThreadView[]) =>
    applyDelta({ type: "board-delta", seq, bootId: "b", upserts: [], removed: [], resting: Object.fromEntries(threads.map((t) => [t.parentSlug!, [t.id]])) })
  const read: string[] = []
  childSource(async (input) => {
    if ("parents" in input) return (read.push(...input.parents), { threads: all.filter((t) => input.parents.includes(t.parentSlug!)) })
    return { threads: all }
  })
  setBoard(board())
  named(1, all)
  const search = searchDone("kid")
  await settle()
  assert.ok(all.every((t) => held(t.id)), "every match is on the board")
  assert.deepEqual(read, [], "read after they were named")
  search.cancel()
  setBoard(board())
  searchDone("kid")
  named(2, [all[2]!])
  for (let i = 0; i < 3; i++) await settle()
  assert.deepEqual(read, ["finished-2"])
})
