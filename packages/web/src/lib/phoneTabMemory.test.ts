import { test } from "node:test"
import assert from "node:assert/strict"
import { phoneTabMemory } from "./phoneTabMemory.ts"

const TABS = ["queue", "working", "pinned", "projects"] as const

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

test("a reload keeps the tab of each history entry and of each scope", () => {
  const storage = fakeStorage()
  const before = phoneTabMemory(TABS, () => storage)
  before.remember("board", "frizz", "working")
  // The thread drawer's entry, with the Working board still under it.
  before.remember("thread", "frizz", "working")
  before.remember("other-board", "acme", "pinned")

  // A reload is a new module over the same sessionStorage.
  const after = phoneTabMemory(TABS, () => storage)
  assert.equal(after.initial("thread", "frizz"), "working")
  assert.equal(after.initial("board", "frizz"), "working")
  // An entry it never saw falls back to the scope's last tab, and only for that scope.
  assert.equal(after.initial("new-entry", "acme"), "pinned")
  assert.equal(after.initial("new-entry", "frizz"), null)
})

test("a cold-loaded entry's shared key is remembered for its document alone", () => {
  const storage = fakeStorage()
  const first = phoneTabMemory(TABS, () => storage)
  first.remember("default", "a", "working")
  assert.equal(first.initial("default", "b"), "working", "within the document, Back to the entry keeps its tab")

  // Another document loaded cold into the same browser tab: project b's board, also keyed "default".
  const second = phoneTabMemory(TABS, () => storage)
  assert.equal(second.initial("default", "b"), null, "project b does not inherit project a's tab")
  // A reload of project a's cold entry still has its scope's tab.
  assert.equal(second.initial("default", "a"), "working")

  // A "default" saved by an earlier build is ignored too.
  storage.setItem("frizz:phone-tabs", JSON.stringify({ kept: null, entries: [["default", "pinned"]] }))
  assert.equal(phoneTabMemory(TABS, () => storage).initial("default", "b"), null)
})

test("a new browser tab, with nothing stored, opens on no remembered tab", () => {
  assert.equal(phoneTabMemory(TABS, () => fakeStorage()).initial("board", "frizz"), null)
})

test("refused or corrupt storage still remembers within the document", () => {
  const refusing = { getItem: () => { throw new Error("denied") }, setItem: () => { throw new Error("denied") } } as unknown as Storage
  const memory = phoneTabMemory(TABS, () => refusing)
  memory.remember("board", "frizz", "pinned")
  assert.equal(memory.initial("board", "frizz"), "pinned")

  const corrupt = fakeStorage()
  corrupt.setItem("frizz:phone-tabs", JSON.stringify({ kept: { scope: "frizz", tab: "nope" }, entries: [["a", "done"], ["b", "working"], 7] }))
  const read = phoneTabMemory(TABS, () => corrupt)
  assert.equal(read.initial("a", "frizz"), null)
  assert.equal(read.initial("b", null), "working")

  corrupt.setItem("frizz:phone-tabs", "{not json")
  assert.equal(phoneTabMemory(TABS, () => corrupt).initial("b", null), null)
})

test("the entries are trimmed to the 100 most recently used", () => {
  const storage = fakeStorage()
  const memory = phoneTabMemory(TABS, () => storage)
  memory.remember("first", null, "pinned")
  for (let i = 0; i < 99; i++) memory.remember(`e${i}`, null, "working")
  // Touching the first entry again makes it the newest, so the next one drops e0 instead.
  memory.remember("first", null, "pinned")
  memory.remember("last", null, "projects")
  const after = phoneTabMemory(TABS, () => storage)
  assert.equal(after.initial("first", null), "pinned")
  assert.equal(after.initial("e0", null), null)
  assert.equal(after.initial("e1", null), "working")
  assert.equal(after.initial("last", null), "projects")
})
