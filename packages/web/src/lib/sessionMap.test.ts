import { test } from "node:test"
import assert from "node:assert/strict"
import { sessionMap } from "./sessionMap.ts"

function fakeStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (key) => void map.delete(key),
    setItem: (key, value) => void map.set(key, String(value)),
  }
}

const isNumber = (value: unknown): value is number => typeof value === "number"

test("what is saved outlives a reload, and nothing is written until it is saved", () => {
  const storage = fakeStorage()
  const before = sessionMap("k", 10, isNumber, () => storage)
  before.set("a", 1)
  assert.equal(sessionMap("k", 10, isNumber, () => storage).get("a"), undefined)
  before.save()
  // A reload is a new module over the same sessionStorage.
  assert.equal(sessionMap("k", 10, isNumber, () => storage).get("a"), 1)
})

test("past the bound the least recently set entry goes first, through a reload too", () => {
  const storage = fakeStorage()
  const map = sessionMap("k", 3, isNumber, () => storage)
  map.set("a", 1)
  map.set("b", 2)
  map.set("c", 3)
  map.set("a", 4) // set again: now the newest, so b is the oldest
  map.set("d", 5)
  assert.equal(map.get("b"), undefined)
  assert.equal(map.get("a"), 4)
  map.save()
  const after = sessionMap("k", 3, isNumber, () => storage)
  after.set("e", 6)
  assert.deepEqual(["a", "c", "d", "e"].map(k => after.get(k)), [4, undefined, 5, 6])
})

test("a refused or corrupt store reads as empty and still remembers for the page", () => {
  const refusing = { getItem: () => { throw new Error("denied") }, setItem: () => { throw new Error("denied") } } as unknown as Storage
  const map = sessionMap("k", 10, isNumber, () => refusing)
  map.set("a", 1)
  map.save()
  assert.equal(map.get("a"), 1)

  const corrupt = fakeStorage()
  corrupt.setItem("k", JSON.stringify([["a", "x"], ["b", 2], 7, [3, 3]]))
  const read = sessionMap("k", 10, isNumber, () => corrupt)
  assert.deepEqual([read.get("a"), read.get("b")], [undefined, 2])
  corrupt.setItem("k", "{not json")
  assert.equal(sessionMap("k", 10, isNumber, () => corrupt).get("b"), undefined)
  // No sessionStorage at all (a server render, a test): empty.
  assert.equal(sessionMap("k", 10, isNumber, () => undefined).get("b"), undefined)
})

test("two tabs sharing one store each write only what they changed, so neither erases the other's", () => {
  const storage = fakeStorage()
  const seeded = sessionMap("k", 10, isNumber, () => storage)
  seeded.set("old", 0)
  seeded.save()
  // Both tabs load the store, then each sets its own key and saves in turn.
  const a = sessionMap("k", 10, isNumber, () => storage)
  const b = sessionMap("k", 10, isNumber, () => storage)
  a.set("a", 1)
  a.save()
  b.set("b", 2)
  b.delete("old")
  b.save()
  const reloaded = sessionMap("k", 10, isNumber, () => storage)
  assert.deepEqual([reloaded.get("old"), reloaded.get("a"), reloaded.get("b")], [undefined, 1, 2])
  // The bound still holds over the merged store, oldest out.
  const c = sessionMap("k", 2, isNumber, () => storage)
  c.set("c", 3)
  c.save()
  const bounded = sessionMap("k", 10, isNumber, () => storage)
  assert.deepEqual([bounded.get("a"), bounded.get("b"), bounded.get("c")], [undefined, 2, 3])
})
