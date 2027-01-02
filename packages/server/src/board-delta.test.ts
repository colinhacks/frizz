import { test } from "node:test"
import assert from "node:assert/strict"
import type { BoardSnapshot, ThreadView } from "@frizz/shared"
import { BoardDiffer, BoardSnapshot as BoardSnapshotSchema, applyBoardDelta, deltaAction, bootReloadDecision } from "@frizz/shared"

// ---- fixtures ----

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
    runtime: "running",
    unread: false,
    archived: false,
    hasPlan: false,
    subAgents: [],
    bgShells: [],
    watches: [],
    questions: [],
    pendingQuestion: false,
    ...over,
  }
}

function board(threads: ThreadView[], over: Partial<BoardSnapshot> = {}): BoardSnapshot {
  return { projectDir: "/p", projectName: "p", projectLabel: "o/p", threads, errors: [], warnings: [], ...over }
}

// Per-thread content equivalence, ORDER-INDEPENDENT (the client re-sorts every render, so array
// position is immaterial — the contract is "same thread content by id + same board meta").
function assertBoardEquiv(actual: BoardSnapshot, expected: BoardSnapshot) {
  const byId = (b: BoardSnapshot) => new Map(b.threads.map((t) => [t.id, JSON.stringify(t)]))
  assert.deepEqual(byId(actual), byId(expected), "per-thread content diverged")
  assert.equal(actual.projectDir, expected.projectDir)
  assert.equal(actual.projectName, expected.projectName)
  assert.equal(actual.projectLabel, expected.projectLabel)
  assert.deepEqual(actual.errors, expected.errors)
  assert.deepEqual(actual.warnings, expected.warnings)
}

// ---- BoardDiffer.diff ----

test("differ: first snapshot upserts every thread and starts seq at 1", () => {
  const d = new BoardDiffer()
  assert.equal(d.currentSeq(), 0)
  const out = d.diff(board([thread("a"), thread("b")]))
  assert.ok(out)
  assert.equal(out!.seq, 1)
  assert.equal(d.currentSeq(), 1)
  assert.deepEqual(out!.upserts.map((t) => t.id).sort(), ["a", "b"])
  assert.deepEqual(out!.removed, [])
  assert.ok(out!.meta, "first diff carries meta")
})

test("differ: a view object it has already serialized is not serialized again", () => {
  // The server board hands back the SAME object for an unchanged archived thread (board.ts
  // archivedViewMemo); the differ must take that identity as "unchanged" without a stringify, and must
  // still catch a NEW object for the same id, equal or not.
  let serialized = 0
  const counted = (id: string, over: Partial<ThreadView> = {}) => {
    const t = thread(id, over)
    Object.defineProperty(t, "toJSON", { enumerable: false, value() { serialized++; const { ...plain } = this as ThreadView; return plain } })
    return t
  }
  const d = new BoardDiffer()
  const a = counted("a")
  const b = counted("b")
  d.diff(board([a, b]))
  assert.equal(serialized, 2)
  assert.equal(d.diff(board([a, b])), null, "same objects: nothing to send")
  assert.equal(serialized, 2, "…and nothing re-serialized")

  const bEqual = counted("b")
  assert.equal(d.diff(board([a, bEqual])), null, "a new object with the same content is still no change")
  assert.equal(serialized, 3, "only the new object was serialized")
  assert.equal(d.diff(board([a, bEqual])), null)
  assert.equal(serialized, 3, "and having been compared once, it is held by identity too")

  const bChanged = counted("b", { title: "renamed" })
  const out = d.diff(board([a, bChanged]))
  assert.deepEqual(out?.upserts.map((t) => t.title), ["renamed"])
})

test("differ: an unchanged snapshot dedupes to null (no publish, no seq bump)", () => {
  const d = new BoardDiffer()
  const snap = board([thread("a"), thread("b")])
  d.diff(snap)
  assert.equal(d.diff(board([thread("a"), thread("b")])), null)
  assert.equal(d.currentSeq(), 1, "seq did not advance on a no-op")
})

test("differ: a single-thread field change emits ONLY that thread", () => {
  const d = new BoardDiffer()
  d.diff(board([thread("a"), thread("b"), thread("c")]))
  const out = d.diff(board([thread("a"), thread("b", { status: "blocked", humanBlocked: true }), thread("c")]))
  assert.ok(out)
  assert.equal(out!.seq, 2)
  assert.deepEqual(out!.upserts.map((t) => t.id), ["b"])
  assert.deepEqual(out!.removed, [])
  assert.equal(out!.meta, undefined, "board meta unchanged → no meta on the delta")
})

test("differ: reorder-only (same content, different array order) is a no-op", () => {
  const d = new BoardDiffer()
  d.diff(board([thread("a"), thread("b")]))
  assert.equal(d.diff(board([thread("b"), thread("a")])), null, "content-keyed diff ignores order")
})

test("differ: removed and added threads surface in removed/upserts", () => {
  const d = new BoardDiffer()
  d.diff(board([thread("a"), thread("b")]))
  const out = d.diff(board([thread("a"), thread("c")])) // b gone, c new
  assert.ok(out)
  assert.deepEqual(out!.upserts.map((t) => t.id), ["c"])
  assert.deepEqual(out!.removed, ["b"])
})

test("differ: a removal is found by the ids a diff saw, not by the snapshot's length", () => {
  const d = new BoardDiffer()
  const a = thread("a")
  d.diff(board([a, thread("b")]))
  // Two entries for one id: the length says nothing was removed, and b still was.
  const out = d.diff(board([a, a]))
  assert.ok(out)
  assert.deepEqual(out!.removed, ["b"])
  assert.equal(d.diff(board([a])), null, "and it is gone from the differ's state")
})

test("differ: a board-level (meta) change alone still emits a delta carrying meta", () => {
  const d = new BoardDiffer()
  d.diff(board([thread("a")]))
  const out = d.diff(board([thread("a")], { errors: ["boom"] }))
  assert.ok(out)
  assert.deepEqual(out!.upserts, [])
  assert.deepEqual(out!.removed, [])
  assert.deepEqual(out!.meta?.errors, ["boom"])
})

// Every board-level field of a snapshot reaches an open page through a delta, not only through the next
// keyframe. BoardMeta was a hand-kept list until 2026-11-30, and the fields the snapshot gained after it
// never joined: a project renamed in place changed `projectSlug`, and no open page heard. The table
// below must name every field, so a new one fails here until someone has said what it changes to.
test("round-trip: a change to ANY board-level field reaches a page through a delta", () => {
  const changes: { [K in Exclude<keyof BoardSnapshot, "threads">]-?: [BoardSnapshot[K], BoardSnapshot[K]] } = {
    projectDir: ["/p", "/q"],
    projectName: ["p", "Renamed"],
    projectLabel: ["o/p", "o/q"],
    githubRepo: ["o/p", "o/q"],
    projectSlug: ["p", "renamed"],
    projectId: ["id-1", "id-2"],
    homeDir: ["/Users/a", "/Users/b"],
    errors: [[], ["boom"]],
    warnings: [[], ["careful"]],
    errorItems: [[], [{ file: "x.md", kind: "other", message: "bad" }]],
    doneCount: [3, 4],
    // Never on the server's own board (board-window.ts sets it on a page's copy), but a field all the same.
    olderDone: [{ before: { at: 1, id: "x" }, count: 2 }, { before: { at: 2, id: "y" }, count: 3 }],
    restingChildren: [1, 2],
    labels: [[{ name: "bug", count: 1 }], [{ name: "bug", count: 2 }, { name: "ui", count: 1 }]],
  }
  const boardLevel = Object.keys(BoardSnapshotSchema.shape).filter((key) => key !== "threads").sort()
  assert.deepEqual(Object.keys(changes).sort(), boardLevel, "every board-level field of BoardSnapshot is in the table")
  for (const [key, [from, to]] of Object.entries(changes)) {
    const d = new BoardDiffer()
    const before = board([thread("a")], { [key]: from })
    d.diff(before)
    const client = structuredClone(before)
    const delta = d.diff(board([thread("a")], { [key]: to }))
    assert.ok(delta?.meta, `a change to ${key} alone emits a meta delta`)
    applyBoardDelta(client, delta)
    assert.deepEqual(client[key as keyof BoardSnapshot], to, `${key} reached the page`)
  }
})

// ---- applyBoardDelta round-trip: a client that applies deltas in order matches the server exactly ----

test("round-trip: applying deltas reproduces server state across a sequence of changes", () => {
  const d = new BoardDiffer()
  let server = board([thread("a"), thread("b"), thread("c")])
  d.diff(server) // baseline (seq 1) — the state captured by the client's connect keyframe
  const client = structuredClone(server) // the keyframe

  const changes: BoardSnapshot[] = [
    // one field change
    board([thread("a", { statusText: "working" }), thread("b"), thread("c")]),
    // add a thread
    board([thread("a", { statusText: "working" }), thread("b"), thread("c"), thread("d")]),
    // remove a thread
    board([thread("a", { statusText: "working" }), thread("c"), thread("d")]),
    // CONCURRENT: change two threads, add one, remove one, all in one tick
    board([
      thread("a", { statusText: "working", runtime: "turn-idle" }),
      thread("c", { status: "done", runtime: "exited" }),
      thread("e"),
    ]),
    // board-level change (warnings) with no thread change
    board([
      thread("a", { statusText: "working", runtime: "turn-idle" }),
      thread("c", { status: "done", runtime: "exited" }),
      thread("e"),
    ], { warnings: ["heads up"] }),
  ]

  for (const next of changes) {
    const out = d.diff(next)
    if (out) applyBoardDelta(client, out)
    assertBoardEquiv(client, next)
    server = next
  }
})

// ---- BoardDiffer.since: the catch-up a resume sends ----
// A client that held the board at ANY earlier seq of this boot, applying the one catch-up, must hold the
// board as it is now. Checked from every seq of a run that changes, adds, removes and brings back threads
// and moves the meta, and against a client a few seqs AHEAD of the catch-up's `from` (a read that landed
// after the resume was named), since deltaAction applies a catch-up to either.
test("since: a catch-up from every earlier seq reproduces the board, and from a board a little newer too", () => {
  const d = new BoardDiffer()
  const states: BoardSnapshot[] = [
    board([thread("a"), thread("b"), thread("c")]),
    board([thread("a", { statusText: "working" }), thread("b"), thread("c")]),
    board([thread("a", { statusText: "working" }), thread("b"), thread("c"), thread("d")]),
    board([thread("a", { statusText: "working" }), thread("c"), thread("d")]), // b removed
    board([thread("a", { statusText: "still" }), thread("c"), thread("d")], { warnings: ["heads up"] }),
    board([thread("a", { statusText: "still" }), thread("b", { title: "back" }), thread("d")]), // b back, c gone
    board([thread("a", { statusText: "done" }), thread("b", { title: "back" }), thread("d")]),
  ]
  const held: BoardSnapshot[] = [] // held[seq] = the board a client reading at that seq holds
  for (const next of states) {
    assert.ok(d.diff(next))
    held[d.currentSeq()] = structuredClone(next)
  }
  const now = states.at(-1)!
  for (let from = 1; from <= d.currentSeq(); from++) {
    const out = d.since(from)
    assert.ok(out, `a catch-up from ${from}`)
    assert.equal(out!.from, from)
    assert.equal(out!.seq, d.currentSeq())
    for (let at = from; at <= d.currentSeq(); at++) {
      assert.equal(deltaAction(at, out!.seq, out!.from), at === d.currentSeq() ? "ignore" : "apply")
      const client = structuredClone(held[at]!)
      applyBoardDelta(client, out!)
      assertBoardEquiv(client, now)
    }
  }
  // Each thread once, as it stands now, and only the ones that moved.
  const fromFour = d.since(4)!
  assert.deepEqual(fromFour.upserts.map((t) => t.id).sort(), ["a", "b"])
  assert.deepEqual(fromFour.removed, ["c"])
  assert.equal(fromFour.meta?.warnings.length, 0, "the meta moved back after seq 5, so it comes as it is now")
  assert.deepEqual(d.since(d.currentSeq())!.upserts, [])
  assert.equal(d.since(d.currentSeq() + 1), null, "a seq never published")
  assert.equal(d.since(-1), null)
})

test("since: tombstones are bounded by count and age, and a catch-up from before one forgotten is refused", () => {
  let now = 1_000_000
  const d = new BoardDiffer(() => now, 60_000, 2)
  const ids = ["a", "b", "c", "d"]
  d.diff(board(ids.map((id) => thread(id)))) // 1
  d.diff(board(ids.slice(1).map((id) => thread(id)))) // 2: a removed
  d.diff(board(ids.slice(2).map((id) => thread(id)))) // 3: b removed
  assert.equal(d.tombstoneCount, 2)
  assert.deepEqual(d.since(1)!.removed, ["a", "b"])
  d.diff(board(ids.slice(3).map((id) => thread(id)))) // 4: c removed, a's tombstone goes over the count
  assert.equal(d.tombstoneCount, 2)
  assert.equal(d.since(1), null, "a board held at 1 still holds a, and nothing remembers it went")
  assert.deepEqual(d.since(2)!.removed, ["b", "c"])
  now += 60_001
  d.prune()
  assert.equal(d.tombstoneCount, 0, "and by age, from the reconcile, with nothing else happening")
  assert.equal(d.since(3), null)
  assert.ok(d.since(4), "the current seq still resumes")
  // A thread that comes back loses its tombstone: a catch-up across both edges upserts it, never removes it.
  d.diff(board([thread("d"), thread("e")])) // 5
  d.diff(board([thread("e")])) // 6: d removed
  d.diff(board([thread("d", { title: "back" }), thread("e")])) // 7: d back
  const out = d.since(5)!
  assert.deepEqual(out.removed, [])
  assert.deepEqual(out.upserts.map((t) => t.id), ["d"])
})

test("since: control — a clock that does not move and a count not reached keep every tombstone", () => {
  const d = new BoardDiffer(() => 0)
  d.diff(board([thread("a"), thread("b")]))
  d.diff(board([]))
  d.prune()
  assert.equal(d.tombstoneCount, 2)
  assert.deepEqual(d.since(1)!.removed.sort(), ["a", "b"])
})

test("applyBoardDelta: re-applying the same delta is idempotent (buffered-duplicate safety)", () => {
  const d = new BoardDiffer()
  d.diff(board([thread("a"), thread("b")]))
  const client = board([thread("a"), thread("b")])
  const out = d.diff(board([thread("a", { status: "blocked" }), thread("c")])) // b removed, c added, a changed
  assert.ok(out)
  applyBoardDelta(client, out!)
  const once = structuredClone(client)
  applyBoardDelta(client, out!) // apply again — must not corrupt
  assertBoardEquiv(client, once)
})

test("applyBoardDelta: a kept position table is used, kept current, and never trusted past what checks out", () => {
  const ids = (b: BoardSnapshot) => b.threads.map((t) => `${t.id}:${t.status}`)
  const client = board([thread("a"), thread("b"), thread("c")])
  const positions = new Map<string, number>()
  applyBoardDelta(client, { upserts: [thread("b", { status: "blocked" })], removed: [] }, positions)
  assert.deepEqual([...positions], [["a", 0], ["b", 1], ["c", 2]], "the first delta fills an empty table")
  applyBoardDelta(client, { upserts: [thread("d")], removed: [] }, positions)
  assert.equal(positions.get("d"), 3, "an added thread is entered where it was pushed")
  applyBoardDelta(client, { upserts: [], removed: ["a"] }, positions)
  assert.deepEqual([...positions], [["b", 0], ["c", 1], ["d", 2]], "a removal rebuilds it")
  // A table that DRIFTED from the board (the same size, the wrong slots): it must cost a walk, not
  // land the upsert on another thread's slot.
  positions.set("c", 0).set("b", 1)
  applyBoardDelta(client, { upserts: [thread("c", { status: "blocked" })], removed: [] }, positions)
  assert.deepEqual(ids(client), ["b:blocked", "c:blocked", "d:active"])
  // A table describing ANOTHER board of the same size, lacking an id this one holds: trusting the
  // miss would push a second "d".
  positions.clear()
  positions.set("x", 0).set("y", 1).set("z", 2)
  applyBoardDelta(client, { upserts: [thread("d", { status: "blocked" })], removed: [] }, positions)
  assert.deepEqual(ids(client), ["b:blocked", "c:blocked", "d:blocked"])
  assert.deepEqual([...positions], [["b", 0], ["c", 1], ["d", 2]])
})

test("applyBoardDelta: with a kept table, a replace reads ONE slot of a long board", () => {
  const client = board(Array.from({ length: 1000 }, (_, i) => thread(`done-${i}`)))
  const positions = new Map<string, number>()
  applyBoardDelta(client, { upserts: [thread("done-999", { status: "blocked" })], removed: [] }, positions)
  let reads = 0
  const raw = client.threads
  client.threads = new Proxy(raw, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) reads++
      return Reflect.get(target, key, receiver)
    },
  })
  applyBoardDelta(client, { upserts: [thread("done-500", { status: "blocked" })], removed: [] }, positions)
  assert.equal(raw[500].status, "blocked")
  assert.equal(reads, 1, "without the table every one of the 1,000 slots is read")
})

// ---- deltaAction (client seq-gap decision) ----

test("deltaAction: ignore ≤ current, apply exactly next, resync on gap or no-keyframe", () => {
  assert.equal(deltaAction(-1, 1), "resync") // no keyframe adopted yet
  assert.equal(deltaAction(5, 5), "ignore") // buffered duplicate the keyframe already covers
  assert.equal(deltaAction(5, 4), "ignore") // stale duplicate
  assert.equal(deltaAction(5, 6), "apply") // the exact next delta
  assert.equal(deltaAction(5, 7), "resync") // one dropped
  assert.equal(deltaAction(5, 99), "resync") // many dropped
  // A catch-up (`from`): applies to a board held anywhere from its `from` up, never to an older one.
  assert.equal(deltaAction(5, 99, 5), "apply")
  assert.equal(deltaAction(5, 99, 2), "apply") // a read newer than the seq the resume named
  assert.equal(deltaAction(5, 99, 6), "resync") // made for a board this one has not reached
  assert.equal(deltaAction(5, 5, 2), "ignore") // the held board already includes it
  assert.equal(deltaAction(-1, 99, 0), "resync")
})

// ---- bootReloadDecision (client restart detection) ----

test("bootReloadDecision: record first, adopt a new server without navigation, noop on match/absent id", () => {
  assert.equal(bootReloadDecision(null, "boot-1"), "record") // first sight
  assert.equal(bootReloadDecision("boot-1", "boot-1"), "noop") // unchanged
  assert.equal(bootReloadDecision("boot-1", "boot-2"), "adopt") // server restarted; preserve client drafts
  assert.equal(bootReloadDecision("boot-1", undefined), "noop") // pre-restart server / unknown
  assert.equal(bootReloadDecision("boot-1", null), "noop")
  assert.equal(bootReloadDecision(null, undefined), "noop") // nothing to record
  // The caller records the adopted id, so its next frame is stable.
  assert.equal(bootReloadDecision("boot-2", "boot-2"), "noop")
})
