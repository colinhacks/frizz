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


test("a reload keeps the tab of each history entry and the last list tab", () => {
  const storage = fakeStorage()
  const before = phoneTabMemory(TABS, LISTS, () => storage)
  before.remember("board", "working")
  // The thread drawer's entry, with the Working board still under it.
  before.remember("thread", "working")
  before.remember("other-board", "pinned")

  // A reload is a new module over the same sessionStorage.
  const after = phoneTabMemory(TABS, LISTS, () => storage)
  assert.equal(after.initial("thread"), "working")
  assert.equal(after.initial("board"), "working")
  // An entry it never saw opens on the last list tab shown.
  assert.equal(after.initial("new-entry"), "pinned")
  assert.equal(after.lastList(), "pinned")
})

test("a new browser tab, with nothing stored, opens on no remembered tab", () => {
  assert.equal(phoneTabMemory(TABS, LISTS, () => fakeStorage()).initial("board"), null)
})

test("refused or corrupt storage still remembers within the document", () => {
  const refusing = { getItem: () => { throw new Error("denied") }, setItem: () => { throw new Error("denied") } } as unknown as Storage
  const memory = phoneTabMemory(TABS, LISTS, () => refusing)
  memory.remember("board", "pinned")
  assert.equal(memory.initial("board"), "pinned")
  assert.equal(memory.initial("new-entry"), "pinned")

  const corrupt = fakeStorage()
  corrupt.setItem("frizz.phoneTab.lastList", JSON.stringify([["last", "projects"]]))
  corrupt.setItem("frizz.phoneTab.entries", JSON.stringify([["a", "done"], ["b", "working"], 7]))
  const read = phoneTabMemory(TABS, LISTS, () => corrupt)
  assert.equal(read.initial("a"), null)
  assert.equal(read.initial("b"), "working")
  assert.equal(read.lastList(), null)

  corrupt.setItem("frizz.phoneTab.entries", "{not json")
  assert.equal(phoneTabMemory(TABS, LISTS, () => corrupt).initial("b"), null)
})

test("a board on a new entry opens on the list tab open before the Projects tab", () => {
  const storage = fakeStorage()
  const memory = phoneTabMemory(TABS, LISTS, () => storage)
  memory.remember("a-board", "working")
  memory.remember("a-board", "projects")
  // The Projects tab is not carried: the pick lands on Working.
  assert.equal(memory.lastList(), "working")
  assert.equal(memory.initial("b-board"), "working")
  // And it outlives a reload.
  assert.equal(phoneTabMemory(TABS, LISTS, () => storage).initial("b-board"), "working")
  // Back to the entry the pick was made from still finds the Projects tab there.
  assert.equal(memory.initial("a-board"), "projects")
  // Nothing but the Projects tab shown yet: nothing to carry.
  const fresh = phoneTabMemory(TABS, LISTS, () => fakeStorage())
  fresh.remember("a-board", "projects")
  assert.equal(fresh.lastList(), null)
  assert.equal(fresh.initial("b-board"), null)
})

test("the entries are trimmed to the 100 most recently used", () => {
  const storage = fakeStorage()
  const memory = phoneTabMemory(TABS, LISTS, () => storage)
  memory.remember("first", "pinned")
  for (let i = 0; i < 99; i++) memory.remember(`e${i}`, "working")
  // Touching the first entry again makes it the newest, so the next one drops e0 instead.
  memory.remember("first", "pinned")
  memory.remember("last", "projects")
  const after = phoneTabMemory(TABS, LISTS, () => storage)
  assert.equal(after.initial("first"), "pinned")
  // Trimmed: e0 opens on the last list tab shown, not its own Working.
  assert.equal(after.initial("e0"), "pinned")
  assert.equal(after.initial("e1"), "working")
  assert.equal(after.initial("last"), "projects")
})

test("a board opened from a row showing asks lands on the Queue, once", () => {
  const memory = phoneTabMemory(TABS, LISTS, () => fakeStorage())
  memory.remember("a-board", "working")
  // The landing outranks the last list tab on a new entry, but never an entry's own tab.
  assert.equal(memory.initial("b-board", "queue"), "queue")
  memory.remember("b-board", "queue")
  memory.remember("b-board", "working")
  assert.equal(memory.initial("b-board", "queue"), "working")
})

test("two memories under different names keep their own answers in one storage", () => {
  const storage = fakeStorage()
  const VIEWS = ["running", "snoozed", "done"] as const
  const tabs = phoneTabMemory(TABS, LISTS, () => storage)
  const views = phoneTabMemory(VIEWS, VIEWS, () => storage, "phoneWorkingView")
  tabs.remember("board", "working")
  views.remember("board", "done")
  assert.equal(phoneTabMemory(TABS, LISTS, () => storage).initial("board"), "working")
  assert.equal(phoneTabMemory(VIEWS, VIEWS, () => storage, "phoneWorkingView").initial("board"), "done")
  // Each carries its own: another project opens on the Working tab, with Done picked.
  assert.equal(phoneTabMemory(TABS, LISTS, () => storage).initial("new-entry"), "working")
  assert.equal(phoneTabMemory(VIEWS, VIEWS, () => storage, "phoneWorkingView").initial("new-entry"), "done")
})
