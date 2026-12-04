import assert from "node:assert/strict"
import test from "node:test"
import { ASIDE_HISTORY_LIMIT, keepAside, parseKeptAsides, type KeptAside } from "./asideHistory.ts"

const aside = (id: string, over: Partial<KeptAside> = {}): KeptAside => ({ id, question: `q ${id}`, at: "2026-12-04T10:00:00.000Z", status: "running", ...over })

test("a new aside goes first, an update keeps its place, and only the newest few are kept", () => {
  let list = keepAside([], aside("a"))
  list = keepAside(list, aside("b"))
  assert.deepEqual(list.map((a) => a.id), ["b", "a"])
  list = keepAside(list, aside("a", { status: "done", answer: "42" }))
  assert.deepEqual(list.map((a) => [a.id, a.status]), [["b", "running"], ["a", "done"]], "an answer arriving does not reorder the list")
  for (let i = 0; i < ASIDE_HISTORY_LIMIT + 3; i++) list = keepAside(list, aside(`n${i}`))
  assert.equal(list.length, ASIDE_HISTORY_LIMIT)
  assert.equal(list[0].id, `n${ASIDE_HISTORY_LIMIT + 2}`)
})

test("a stored list that is not one reads as empty, and a malformed entry is dropped", () => {
  assert.deepEqual(parseKeptAsides(""), [])
  assert.deepEqual(parseKeptAsides("{nope"), [])
  assert.deepEqual(parseKeptAsides(JSON.stringify([aside("a"), { id: 3 }, aside("b", { status: "weird" as KeptAside["status"] })])).map((a) => a.id), ["a"])
})
