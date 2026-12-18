import assert from "node:assert/strict"
import test from "node:test"
import { heldCallback, heldKey } from "./heldCallback.ts"

test("a held callback is one function per key, and runs the one handed in last", () => {
  const calls: string[] = []
  const key = heldKey("open-agent", "thread-a", "toolu_1")
  const first = heldCallback(key, () => calls.push("old label"))
  const second = heldCallback(key, () => calls.push("new label"))
  assert.equal(second, first, "the same function for the same key, so a memoized row is handed nothing new")
  first()
  assert.deepEqual(calls, ["new label"], "a row handed the function earlier still acts on what the list read last")
  const other = heldCallback(heldKey("open-agent", "thread-a", "toolu_2"), () => calls.push("other"))
  assert.notEqual(other, first, "another item has its own")
  other()
  assert.deepEqual(calls, ["new label", "other"])
})
