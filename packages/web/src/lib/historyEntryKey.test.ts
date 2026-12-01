import { test } from "node:test"
import assert from "node:assert/strict"
import { stampEntryKey } from "./historyEntryKey.ts"

function fakeHistory(state: unknown) {
  const h = { state, replaceState(next: unknown) { h.state = next } }
  return h
}

test("an entry loaded with no key gets its own, kept beside what the state already holds", () => {
  const a = fakeHistory({ idx: 0, usr: null })
  const key = stampEntryKey(a)
  assert.notEqual(key, "default")
  assert.deepEqual(a.state, { idx: 0, usr: null, key })
  // A second cold load in the same tab is a different entry with a different key.
  assert.notEqual(stampEntryKey(fakeHistory(null)), key)
})

test("an entry that has a key keeps it, so a reload finds the same one", () => {
  const h = fakeHistory({ idx: 2, key: "abc123" })
  assert.equal(stampEntryKey(h), "abc123")
  assert.deepEqual(h.state, { idx: 2, key: "abc123" })
})

test("a refused write leaves the entry as react-router reads it", () => {
  const h = { state: null, replaceState() { throw new Error("denied") } }
  assert.equal(stampEntryKey(h), "default")
})
