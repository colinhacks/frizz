import assert from "node:assert/strict"
import { test } from "node:test"
import type { SharedDraft } from "@frizz/shared"
import { SharedDraftStore } from "./shared-drafts.ts"

test("the shared draft store dates each write after the last, keeps clears, and tells every listener", () => {
  const store = new SharedDraftStore(() => 100)
  const heard: SharedDraft[] = []
  const off = store.subscribe((draft) => heard.push(draft))
  const first = store.set("dispatch:a:new", "hello", "phone")
  const second = store.set("dispatch:a:new", "", "desktop")
  assert.equal(first.updatedAt, 100)
  assert.equal(second.updatedAt, 101) // the same clock reading still moves forward
  assert.deepEqual(store.list(), [second]) // a clear is kept, so a device holding the old words adopts it
  off()
  store.set("dispatch:a:new", "again", "phone")
  assert.equal(heard.length, 2)
})

test("a write made only if absent keeps a row another device wrote first", () => {
  const store = new SharedDraftStore(() => 100)
  const heard: SharedDraft[] = []
  store.subscribe((draft) => heard.push(draft))
  const restored = store.set("dispatch:a:new", "from the desktop", "desktop", true)
  assert.equal(restored.value, "from the desktop") // no row yet: it is written
  const cleared = store.set("dispatch:a:new", "", "phone")
  assert.deepEqual(store.set("dispatch:a:new", "late restore", "desktop", true), cleared)
  assert.equal(heard.length, 2, "a refused restore tells nobody")
})

test("the shared draft store forgets the stalest key past its cap", () => {
  const store = new SharedDraftStore()
  for (let i = 0; i < 70; i++) store.set(`dispatch:p${i}:new`, "x", "o")
  const keys = store.list().map((d) => d.key)
  assert.equal(keys.length, 64)
  assert.equal(keys.includes("dispatch:p0:new"), false)
  assert.equal(keys.includes("dispatch:p69:new"), true)
})
