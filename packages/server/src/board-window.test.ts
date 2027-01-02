import { test } from "node:test"
import assert from "node:assert/strict"
import type { BoardDelta, BoardSnapshot, DoneCursor, ThreadView } from "@frizz/shared"
import { compareDone, doneBandThread, doneCursorOf } from "@frizz/shared"
import { countOpenChildren, doneAfter, doneMatching, pageDelta, patchedBoardDelta, restingChildrenNamed, restingChildrenOf, threadsBySlug, threadsNamed, windowBoard } from "./board-window.ts"

// The board a page reads: every thread that can move, and the newest Done ones (board-window.ts).

function thread(id: string, over: Partial<ThreadView> = {}): ThreadView {
  return {
    id,
    title: id,
    status: "active",
    mechanism: null,
    humanBlocked: false,
    ready: false,
    dependsOn: [],
    externalDeps: [],
    agents: [],
    errors: [],
    warnings: [],
    runtime: "exited",
    unread: false,
    archived: false,
    hasPlan: false,
    subAgents: [],
    bgShells: [],
    watches: [],
    questions: [],
    pendingQuestion: false,
    kind: "session",
    ...over,
  }
}

/** A Done thread marked done `minute` minutes past the hour (higher is newer). */
function done(id: string, minute: number, over: Partial<ThreadView> = {}): ThreadView {
  return thread(id, { state: "archived", archivedAt: new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString(), ...over })
}

function board(threads: ThreadView[]): BoardSnapshot {
  return { projectDir: "/p", projectName: "p", projectLabel: "o/p", threads, errors: [], warnings: [] }
}

const ids = (threads: readonly ThreadView[]) => threads.map((t) => t.id)

test("a board with no more Done threads than the window is shipped as it is", () => {
  const b = board([thread("live", { state: "open" }), done("d1", 1), done("d2", 2)])
  assert.equal(windowBoard(b, 2), b)
})

test("the window keeps every open thread and the newest N Done ones, and says where it stopped", () => {
  const live = thread("live", { state: "open", runtime: "running" })
  const b = board([done("d1", 1), live, done("d4", 4), done("d2", 2), done("d3", 3)])
  const w = windowBoard(b, 2)
  assert.deepEqual(ids(w.threads).sort(), ["d3", "d4", "live"])
  assert.deepEqual(w.olderDone, { before: doneCursorOf(b.threads[4]!), count: 2 })
  // The server's own board is untouched.
  assert.equal(b.threads.length, 5)
  assert.equal(b.olderDone, undefined)
})

test("only a settled Done thread is left out: a pinned, running or delivering one stays", () => {
  const b = board([
    done("new", 50),
    done("pinned", 1, { pinnedAt: "2026-12-01T00:00:00Z" }),
    done("running", 2, { runtime: "running" }),
    done("delivering", 3, { deliveryInFlight: true }),
    done("old", 4),
  ])
  assert.deepEqual(ids(windowBoard(b, 1).threads).sort(), ["delivering", "new", "pinned", "running"])
})

test("a kept child keeps the Done parent it is drawn under, up the chain", () => {
  const b = board([
    done("new", 50),
    done("grand", 1),
    done("parent", 2, { parentSlug: "grand" }),
    thread("child", { state: "open", runtime: "running", parentSlug: "parent" }),
    done("unrelated", 3),
  ])
  const w = windowBoard(b, 1)
  assert.deepEqual(ids(w.threads).sort(), ["child", "grand", "new", "parent"])
  assert.equal(w.olderDone?.count, 1)
})

// Marking a thread done leaves the children it started open. Most of a big board was these, and each kept its
// old Done parent in the window besides.
test("a Done thread's resting children are left out and counted, and no longer keep their parent", () => {
  const b = board([
    done("new", 50),
    done("old", 1),
    thread("rested", { state: "open", parentSlug: "old" }),
    thread("nested", { state: "open", parentSlug: "rested" }),
    thread("parent", { state: "open" }),
    thread("kept", { state: "open", parentSlug: "parent" }),
  ])
  const w = windowBoard(b, 1)
  assert.deepEqual(ids(w.threads).sort(), ["kept", "new", "parent"])
  assert.deepEqual([w.olderDone?.count, w.restingChildren], [1, 2])
  // With every Done thread inside the window, only the children are missing.
  const whole = windowBoard(b, 50)
  assert.deepEqual([ids(whole.threads).sort(), whole.olderDone, whole.restingChildren], [["kept", "new", "old", "parent"], undefined, 2])
  assert.deepEqual(ids(restingChildrenOf(b, ["old"])), ["rested"])
  assert.deepEqual(ids(restingChildrenNamed(b, "nest", 10).threads), ["nested", "rested", "old"], "a match comes with the threads it is under")
})

const busy: Record<string, Partial<ThreadView>> = {
  running: { runtime: "running" },
  held: { needsYou: true },
  crashed: { crashed: true },
  waiting: { runtime: "turn-idle", waitStatus: "watching", watches: [] },
  asking: { questions: [{}] as unknown as ThreadView["questions"] },
  delivering: { deliveryInFlight: true },
}
for (const [what, over] of Object.entries(busy)) {
  test(`a Done thread's child that is ${what} is sent at once, and its parent with it`, () => {
    const child = thread("child", { state: "open", parentSlug: "old", ...over })
    const b = board([done("new", 50), done("old", 1), child])
    assert.deepEqual(ids(windowBoard(b, 1).threads).sort(), ["child", "new", "old"])
    const event: BoardDelta = { type: "board-delta", seq: 1, bootId: "b", upserts: [child], removed: [] }
    assert.equal(pageDelta(event, b.threads), event)
  })
}

test("a delta names a left-out child instead of sending it, and the next one sends it whole", () => {
  const rested = thread("child", { state: "open", parentSlug: "old" })
  const live = thread("live", { state: "open" })
  const event: BoardDelta = { type: "board-delta", seq: 1, bootId: "b", upserts: [live, rested], removed: [] }
  const sent = pageDelta(event, [done("old", 1), rested, live])
  assert.deepEqual([ids(sent.upserts), sent.resting], [["live"], { old: ["child"] }])
  const running = { ...rested, runtime: "running" as const }
  assert.equal(patchedBoardDelta({ ...event, upserts: [running] }, () => rested), null, "no page is known to hold the view a patch would edit")
  // Under an open parent it is sent as it always was.
  assert.deepEqual(ids(pageDelta(event, [thread("old", { state: "open" }), rested, live]).upserts), ["live", "child"])
})

// How a page knows its board left some out, and draws their count before it has read them.
test("a parent says how many children it lists, and a count that stays the same keeps its view", () => {
  const threads = [done("old", 1), ...["a", "b"].map((id) => thread(id, { state: "open", parentSlug: "old" })), done("finished", 2, { parentSlug: "old" }), thread("alone", { state: "open" })]
  const first = [...threads]
  countOpenChildren(first, (t) => t)
  assert.deepEqual(first.map((t) => t.openChildren), [2, undefined, undefined, undefined, undefined])
  assert.equal(threads[0]!.openChildren, undefined, "the view it was given is left as it was")
  const again = [...threads]
  countOpenChildren(again, (t) => (t.openChildren === first[0]!.openChildren ? first[0]! : t))
  assert.equal(again[0], first[0])
})

test("a search for left-out children pages through every match, once each", () => {
  const children = Array.from({ length: 7 }, (_, i) => thread(`helper-${i}`, { state: "open", parentSlug: "old", spawnedAt: new Date(Date.UTC(2026, 11, 1, 10, i >> 1)).toISOString() }))
  const b = board([done("old", 1), ...children])
  const found: string[] = []
  let before: DoneCursor | undefined
  for (let guard = 0; guard < 10; guard++) {
    const page = restingChildrenNamed(b, "helper", 3, before)
    found.push(...ids(page.threads).filter((id) => id !== "old"))
    if (!(before = page.next)) break
  }
  assert.deepEqual([found.length, [...found].sort()], [7, ids(children)])
})

// An object's own keys are not the only names it answers to.
test("a parent named like an Object method is named in a delta like any other", () => {
  const child = thread("child", { state: "open", parentSlug: "constructor" })
  const event: BoardDelta = { type: "board-delta", seq: 1, bootId: "b", upserts: [child], removed: [] }
  assert.deepEqual(pageDelta(event, [done("constructor", 1), child]).resting, { constructor: ["child"] })
})

test("a finished child is left out with the rest: it is drawn nowhere", () => {
  const b = board([thread("parent", { state: "open" }), done("child", 1, { parentSlug: "parent" }), done("new", 50)])
  assert.deepEqual(ids(windowBoard(b, 1).threads).sort(), ["new", "parent"])
})

test("pages walk every left-out Done thread once, in the Done band's order, ties broken by id", () => {
  const threads = [
    ...Array.from({ length: 23 }, (_, i) => done(`t${String(i).padStart(2, "0")}`, i)),
    done("tie-b", 5),
    done("tie-a", 5),
    thread("live", { state: "open" }),
  ]
  const b = board(threads)
  const w = windowBoard(b, 4)
  const byDone = (x: ThreadView, y: ThreadView) => compareDone(doneCursorOf(x), doneCursorOf(y))
  // The window keeps the board's own order; the client sorts (groups.ts orderDone).
  const seen = ids(w.threads.filter((t) => t.state === "archived").sort(byDone))
  let before = w.olderDone?.before
  for (let guard = 0; before && guard < 20; guard++) {
    const page = doneAfter(b, before, 3)
    seen.push(...ids(page.threads))
    before = page.next
  }
  const all = threads.filter((t) => t.state === "archived").sort(byDone)
  assert.deepEqual(seen, ids(all), "the window then the pages are the whole Done band, in order, each once")
  assert.ok(seen.indexOf("tie-a") === seen.indexOf("tie-b") - 1, "a tie breaks on the id, ascending")
})

test("a cursor naming a thread that has since left still places the next page", () => {
  const b = board([done("a", 4), done("b", 3), done("c", 2), done("d", 1)])
  const gone = doneCursorOf(done("gone", 3)) // between b and c, by id after b
  assert.deepEqual(ids(doneAfter(b, gone, 10).threads), ["c", "d"])
  assert.equal(doneAfter(b, gone, 10).next, undefined, "the last page says so")
})

test("a search finds Done threads by title or slug, newest first", () => {
  const b = board([done("fix-auth", 1, { title: "Fix the sign-in" }), done("other", 2), done("auth-cache", 3, { title: "Cache" })])
  assert.deepEqual(ids(doneMatching(b, "AUTH", 10).threads), ["auth-cache", "fix-auth"])
  assert.deepEqual(ids(doneMatching(b, "sign-in", 10).threads), ["fix-auth"])
})

// Pullfrog on #224, its own case: 101 Done threads match, the newest 50 are the window. Searched from the
// newest, the palette got back only those 50, which it already had, and the other 51 never appeared.
test("a search pages its matches from the window's edge, so every older match is reachable", () => {
  const threads = Array.from({ length: 101 }, (_, i) => done(`deploy-${String(i).padStart(3, "0")}`, i % 60, { title: "Deployment check", archivedAt: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString() }))
  const b = board([...threads, done("other", 59, { title: "Something else", archivedAt: new Date(Date.UTC(2026, 11, 1, 0, 50)).toISOString() })])
  const w = windowBoard(b, 50)
  const held = new Set(ids(w.threads))
  const found: string[] = []
  let before = w.olderDone?.before
  for (let guard = 0; guard < 10; guard++) {
    const page = doneMatching(b, "deployment", 20, before)
    found.push(...ids(page.threads))
    if (!page.next) break
    before = page.next
  }
  assert.equal(found.length + [...held].filter((id) => id.startsWith("deploy-")).length, 101, "the window and the search pages are every match")
  assert.ok(found.every((id) => !held.has(id)), "the search reads only what the window left out")
  assert.equal(new Set(found).size, found.length, "each once")
})

test("a search of several boards finds every band's threads in one order, a page at a time", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString()
  const boards = [
    { project: "alpha", threads: [thread("auth-open", { lastAssistantAt: at(10) }), done("auth-done", 1, { lastAssistantAt: at(30) }), thread("other")] },
    { project: "beta", threads: [thread("sign-in", { title: "Fix the auth redirect", lastAssistantAt: at(20) }), thread("auth-asks", { runtime: "perm-prompt", lastAssistantAt: at(1) })] },
  ]
  const names = (page: ReturnType<typeof threadsNamed>) => page.threads.map((t) => `${t.project}/${t.thread.id}`)
  const all = ["beta/auth-asks", "alpha/auth-done", "beta/sign-in", "alpha/auth-open"]
  assert.deepEqual(names(threadsNamed(boards, "AUTH", 10)), all, "the one waiting on the human first, then the most recently active")
  const first = threadsNamed(boards, "auth", 3)
  assert.deepEqual([names(first), first.next], [all.slice(0, 3), 3])
  const rest = threadsNamed(boards, "auth", 3, first.next)
  assert.deepEqual([names(rest), rest.next], [all.slice(3), undefined])
})

test("a lookup by slug brings the thread and its parents, and skips a slug the board has not", () => {
  const b = board([done("grand", 1), done("parent", 2, { parentSlug: "grand" }), done("child", 3, { parentSlug: "parent" }), done("x", 4)])
  assert.deepEqual(ids(threadsBySlug(b, ["child", "nope"])), ["child", "parent", "grand"])
})

test("the Done count counts the band the sidebar draws: not a pin, not a child, not a running thread", () => {
  const counted = [
    done("a", 1),
    done("pinned", 2, { pinnedAt: "2026-12-01T00:00:00Z" }),
    done("child", 3, { parentSlug: "p" }),
    done("running", 4, { runtime: "running" }),
    done("foreign", 5, { foreign: true }),
    thread("open", { state: "open" }),
  ].filter(doneBandThread)
  assert.deepEqual(ids(counted), ["a"])
})

test("a search from the page's edge finds the matches the page lacks, even when its newest matches are all held", () => {
  // 60 Done threads match; the window keeps the newest 50 of them. A search from the newest would answer
  // with matches the page holds and stop at its limit; from the window's edge it reaches the other ten.
  const threads = Array.from({ length: 60 }, (_, i) => done(`deploy-${String(i).padStart(2, "0")}`, i, { title: `Deployment ${i}` }))
  const b = board(threads)
  const w = windowBoard(b, 50)
  const held = new Set(ids(w.threads))
  const found = doneMatching(b, "deployment", 50, w.olderDone!.before).threads
  assert.equal(found.length, 10)
  assert.ok(found.every((t) => !held.has(t.id)), "every match is one the page lacks")
  assert.equal(doneMatching(b, "deployment", 50).threads.filter((t) => !held.has(t.id)).length, 0, "the newest 50 matches are all held")
})

test("the window counts rows of the Done band: a finished child is kept where it falls, not counted", () => {
  const b = board([done("new", 50), done("kid-a", 49, { parentSlug: "new" }), done("kid-b", 48, { parentSlug: "new" }), done("mid", 40), done("old", 1)])
  const w = windowBoard(b, 2)
  assert.deepEqual(ids(w.threads).sort(), ["kid-a", "kid-b", "mid", "new"], "two band rows, and the children between them")
  assert.deepEqual(w.olderDone, { before: doneCursorOf(b.threads[3]!), count: 1 })
})

test("the window stops at its ceiling of threads, however few band rows it has reached", () => {
  const kids = Array.from({ length: 30 }, (_, i) => done(`kid-${i}`, 49 - i, { parentSlug: "new" }))
  const b = board([done("new", 50), ...kids, done("old", 1)])
  const w = windowBoard(b, 2, 8)
  assert.equal(w.threads.length, 8, "two band rows were never reached; eight threads, and no more")
  assert.equal(w.olderDone?.count, b.threads.length - 8)
  assert.deepEqual(w.olderDone?.before, doneCursorOf(w.threads.at(-1)!), "and the page reads on from the last one kept")
})
