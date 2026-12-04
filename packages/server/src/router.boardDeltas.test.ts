import { test } from "node:test"
import assert from "node:assert/strict"
import type { BoardDelta, BoardSnapshot, ThreadView } from "@frizz/shared"
import { BoardDeltasResult, BoardDiffer } from "@frizz/shared"
import type { AppContext } from "./context.ts"
import { createRouter } from "./router.ts"

// THE BOARD'S DELTAS OVER HTTP (`boardDeltas`): what the Console polls for a project whose /ws never
// opened (web api/consoleFeed.ts). It answers with the catch-up a socket's resume sends (BoardDiffer.since
// through board.ts deltasSince), so it promises what that resume promises: one delta carrying every
// change after the seq named, or a resync — never one with a hole in it, and never another boot's.

function harness(tombstoneMax?: number) {
  const differ = new BoardDiffer(Date.now, undefined, tombstoneMax)
  const threads = new Map<string, ThreadView>()
  const board = (): BoardSnapshot => ({ projectDir: "/p", projectName: "p", projectLabel: "p", threads: [...threads.values()], errors: [], warnings: [] }) as unknown as BoardSnapshot
  // The board.ts adapter, as it is there.
  const deltasSince = (seq: number): BoardDelta[] | null => {
    const d = differ.since(seq)
    if (!d) return null
    if (!d.upserts.length && !d.removed.length && !d.meta) return []
    return [{ type: "board-delta", seq: d.seq, from: seq, bootId: "boot-1", upserts: d.upserts, removed: d.removed, ...(d.meta ? { meta: d.meta } : {}) }]
  }
  const ctx = {
    project: { dir: "/p", stateDir: "/p", id: "own" },
    storage: {},
    tailer: {},
    bootId: "boot-1",
    board: { deltasSince, currentSeq: () => differ.currentSeq() },
  } as unknown as AppContext
  const router = createRouter(ctx)
  return {
    publish(id: string, title = id) {
      threads.set(id, { id, title } as unknown as ThreadView)
      differ.diff(board())
    },
    remove(id: string) {
      threads.delete(id)
      differ.diff(board())
    },
    ask: async (input: { bootId: string; seq: number }) => {
      const out = await router.boardDeltas.handler({ input })
      // A resync is checked against the schema the client parses by; a delta's threads here are stubs.
      if ("resync" in out) BoardDeltasResult.parse(out)
      return out
    },
  }
}

test("boardDeltas: what changed after the seq held, as one catch-up; none when it is current", async () => {
  const h = harness()
  h.publish("a") // 1
  h.publish("b") // 2
  h.publish("a", "a again") // 3
  h.publish("c") // 4
  const out = await h.ask({ bootId: "boot-1", seq: 1 })
  assert.ok("deltas" in out)
  assert.equal(out.deltas.length, 1)
  const [caught] = out.deltas
  assert.equal(caught!.from, 1)
  assert.equal(caught!.seq, 4)
  assert.deepEqual(caught!.upserts.map((t) => [t.id, t.title]).sort(), [["a", "a again"], ["b", "b"], ["c", "c"]])
  assert.equal(out.bootId, "boot-1")
  const current = await h.ask({ bootId: "boot-1", seq: 4 })
  assert.ok("deltas" in current)
  assert.deepEqual(current.deltas, [])
})

test("boardDeltas: a board it cannot carry forward is told to read the board again, and why", async () => {
  const h = harness(1)
  for (const id of ["a", "b", "c"]) h.publish(id) // 1..3
  h.remove("a") // 4
  h.remove("b") // 5: the tombstone for "a" is pruned
  assert.deepEqual(await h.ask({ bootId: "boot-0", seq: 5 }), { bootId: "boot-1", resync: "boot" }, "another boot's seq means nothing here")
  assert.deepEqual(await h.ask({ bootId: "boot-1", seq: 3 }), { bootId: "boot-1", resync: "expired" }, "from before a removal it no longer remembers")
  assert.deepEqual(await h.ask({ bootId: "boot-1", seq: 9 }), { bootId: "boot-1", resync: "ahead" }, "newer than anything published")
  const edge = await h.ask({ bootId: "boot-1", seq: 4 })
  assert.ok("deltas" in edge && edge.deltas.length === 1 && edge.deltas[0]!.removed.join() === "b", "the oldest seq it still covers")
})
