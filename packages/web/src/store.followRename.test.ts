import assert from "node:assert/strict"
import { test } from "node:test"
import type { BoardDelta, BoardSnapshot } from "@frizz/shared"

// A PAGE FOLLOWS ITS PROJECT THROUGH A RENAME (store.ts followRename). Renaming a project in place gives
// it a new slug and retires the old address. Until 2026-11-30 only the tab that renamed it moved: every
// other tab and phone on the board refused the rebuilt board as another project's, and kept drawing the
// old one over an API that answered 404. The folder is the evidence it is the same project, so a board
// from the project just left still goes nowhere.

function board(slug: string, dir: string): BoardSnapshot {
  return { projectDir: dir, projectName: slug, projectLabel: slug, projectSlug: slug, threads: [], errors: [], warnings: [] }
}
function metaDelta(seq: number, slug: string, dir: string): BoardDelta {
  const { threads: _threads, ...meta } = board(slug, dir)
  return { type: "board-delta", seq, bootId: "b", upserts: [], removed: [], meta: { ...meta, errorItems: [] } }
}

test("a board renamed under this page moves the address to the new slug, and nothing else does", async () => {
  const here = { pathname: "/project/alpha/thread/fix", search: "?artifacts=1", hash: "", origin: "http://127.0.0.1:1" }
  const moves: { to: string | null; replace?: boolean }[] = []
  const saved = { location: Object.getOwnPropertyDescriptor(globalThis, "location"), window: Object.getOwnPropertyDescriptor(globalThis, "window") }
  Object.defineProperty(globalThis, "location", { configurable: true, writable: true, value: here })
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: { frizzNavigate: (to: string | null, options: { replace?: boolean }) => (moves.push({ to, replace: options.replace }), true) },
  })
  try {
    const { applyDelta, setBoard, store } = await import("./store.ts")
    assert.equal(setBoard(board("alpha", "/code/alpha")), true)

    // The rebuilt keyframe a new connection gets: same folder, new slug.
    assert.equal(setBoard(board("alpha-two", "/code/alpha")), false, "refused here: this address no longer names it")
    assert.deepEqual(moves, [{ to: "/project/alpha-two/thread/fix?artifacts=1", replace: true }])
    assert.equal(store.board?.projectSlug, "alpha", "the board is left for the binding to replace at the new address")

    // Another project's board, as one in flight across a switch: refused, and the page stays.
    moves.length = 0
    assert.equal(setBoard(board("beta", "/code/beta")), false)
    assert.deepEqual(moves, [])

    // An open page hears the rename as a delta: the meta now carries the slug (shared BoardMeta).
    assert.equal(applyDelta(metaDelta(1, "alpha", "/code/alpha")), true)
    assert.deepEqual(moves, [], "an unchanged slug moves nothing")
    assert.equal(applyDelta(metaDelta(2, "alpha-two", "/code/alpha")), true)
    assert.deepEqual(moves, [{ to: "/project/alpha-two/thread/fix?artifacts=1", replace: true }])

    // A page whose address names no project (the launching project's unprefixed board) has nothing to move.
    moves.length = 0
    store.board = board("launch", "/code/launch")
    here.pathname = "/thread/fix"
    applyDelta(metaDelta(3, "launch-two", "/code/launch"))
    assert.deepEqual(moves, [])
  } finally {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

// The id is the project's identity where the board carries one: a rename that also moved the folder is
// still this page's project, and another project that took this folder is not.
test("a board with an id is matched by its id, not its folder", async () => {
  const here = { pathname: "/project/alpha", search: "", hash: "#top", origin: "http://127.0.0.1:1" }
  const moves: { to: string | null; replace?: boolean }[] = []
  const saved = { location: Object.getOwnPropertyDescriptor(globalThis, "location"), window: Object.getOwnPropertyDescriptor(globalThis, "window") }
  Object.defineProperty(globalThis, "location", { configurable: true, writable: true, value: here })
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: { frizzNavigate: (to: string | null, options: { replace?: boolean }) => (moves.push({ to, replace: options.replace }), true) },
  })
  const withId = (slug: string, dir: string, projectId: string): BoardSnapshot => ({ ...board(slug, dir), projectId })
  try {
    const { setBoard, store } = await import("./store.ts")
    store.board = null
    assert.equal(setBoard(withId("alpha", "/code/alpha", "id-a")), true)
    assert.equal(setBoard(withId("alpha-two", "/code/alpha-two", "id-a")), false)
    assert.deepEqual(moves, [{ to: "/project/alpha-two#top", replace: true }], "the same id in a moved folder is followed")
    moves.length = 0
    assert.equal(setBoard(withId("other", "/code/alpha", "id-b")), false)
    assert.deepEqual(moves, [], "another id in the same folder is another project")
  } finally {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
