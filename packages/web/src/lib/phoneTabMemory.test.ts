import { test } from "node:test"
import assert from "node:assert/strict"
import { phoneTabMemory } from "./phoneTabMemory.ts"

const TABS = ["queue", "working", "pinned", "projects"] as const
const LISTS = ["queue", "working", "pinned"] as const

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
  const before = phoneTabMemory(TABS, LISTS, () => storage)
  before.remember("board", "frizz", "working")
  // The thread drawer's entry, with the Working board still under it.
  before.remember("thread", "frizz", "working")
  before.remember("other-board", "acme", "pinned")

  // A reload is a new module over the same sessionStorage.
  const after = phoneTabMemory(TABS, LISTS, () => storage)
  assert.equal(after.initial("thread", "frizz"), "working")
  assert.equal(after.initial("board", "frizz"), "working")
  // An entry it never saw falls back to the scope's last tab, and only for that scope: another scope
  // gets the last list tab shown anywhere.
  assert.equal(after.initial("new-entry", "acme"), "pinned")
  assert.equal(after.initial("new-entry", "frizz"), "pinned")
})

test("a new browser tab, with nothing stored, opens on no remembered tab", () => {
  assert.equal(phoneTabMemory(TABS, LISTS, () => fakeStorage()).initial("board", "frizz"), null)
})

test("refused or corrupt storage still remembers within the document", () => {
  const refusing = { getItem: () => { throw new Error("denied") }, setItem: () => { throw new Error("denied") } } as unknown as Storage
  const memory = phoneTabMemory(TABS, LISTS, () => refusing)
  memory.remember("board", "frizz", "pinned")
  assert.equal(memory.initial("board", "frizz"), "pinned")

  const corrupt = fakeStorage()
  corrupt.setItem("frizz.phoneTab.scope", JSON.stringify([["frizz", "nope"]]))
  corrupt.setItem("frizz.phoneTab.entries", JSON.stringify([["a", "done"], ["b", "working"], 7]))
  const read = phoneTabMemory(TABS, LISTS, () => corrupt)
  assert.equal(read.initial("a", "frizz"), null)
  assert.equal(read.initial("b", null), "working")

  corrupt.setItem("frizz.phoneTab.entries", "{not json")
  assert.equal(phoneTabMemory(TABS, LISTS, () => corrupt).initial("b", null), null)
})

test("the scope's tab is the last scope's alone", () => {
  const storage = fakeStorage()
  const memory = phoneTabMemory(TABS, LISTS, () => storage)
  memory.remember("a-board", "acme", "projects")
  // Another project's board is a new entry, and acme's Projects tab is forgotten: acme opens on the list.
  memory.remember("b-board", "frizz", "queue")
  assert.equal(phoneTabMemory(TABS, LISTS, () => storage).initial("new-entry", "acme"), "queue")
})

test("a project picked in the Projects tab opens on the list tab open before it", () => {
  const storage = fakeStorage()
  const memory = phoneTabMemory(TABS, LISTS, () => storage)
  memory.remember("a-board", "acme", "working")
  memory.remember("a-board", "acme", "projects")
  // The Projects tab is not carried: the pick lands on Working, on a new entry of another scope.
  assert.equal(memory.carried(), "working")
  assert.equal(memory.initial("b-board", "frizz"), "working")
  // And it outlives a reload.
  assert.equal(phoneTabMemory(TABS, LISTS, () => storage).initial("b-board", "frizz"), "working")
  // Back to acme's Projects tab entry still finds Projects there.
  assert.equal(memory.initial("a-board", "acme"), "projects")
  // Nothing but the Projects tab shown yet: nothing to carry.
  const fresh = phoneTabMemory(TABS, LISTS, () => fakeStorage())
  fresh.remember("a-board", "acme", "projects")
  assert.equal(fresh.carried(), null)
  assert.equal(fresh.initial("b-board", "frizz"), null)
})

test("the entries are trimmed to the 100 most recently used", () => {
  const storage = fakeStorage()
  const memory = phoneTabMemory(TABS, LISTS, () => storage)
  memory.remember("first", null, "pinned")
  for (let i = 0; i < 99; i++) memory.remember(`e${i}`, null, "working")
  // Touching the first entry again makes it the newest, so the next one drops e0 instead.
  memory.remember("first", null, "pinned")
  memory.remember("last", null, "projects")
  const after = phoneTabMemory(TABS, LISTS, () => storage)
  assert.equal(after.initial("first", null), "pinned")
  // Trimmed: e0 falls through to the carried tab, the last list shown, not its own Working.
  assert.equal(after.initial("e0", null), "pinned")
  assert.equal(after.initial("e1", null), "working")
  assert.equal(after.initial("last", null), "projects")
})
