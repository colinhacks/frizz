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

test("the shared draft store holds no more than a browser does, forgetting the stalest key first", () => {
  const store = new SharedDraftStore()
  for (let i = 0; i < 90; i++) store.set(`followup:p:t${i}:s`, "x", "o")
  const keys = store.list().map((d) => d.key)
  assert.equal(keys.length, 80)
  assert.equal(keys.includes("followup:p:t9:s"), false)
  assert.equal(keys.includes("followup:p:t89:s"), true)

  // And no more characters than a browser keeps, though never the draft just written.
  const big = new SharedDraftStore()
  for (let i = 0; i < 12; i++) big.set(`followup:p:t${i}:s`, "y".repeat(190_000), "o")
  assert.ok(big.list().reduce((sum, d) => sum + d.value.length, 0) <= 2_000_000)
  assert.equal(big.list().at(-1)?.key, "followup:p:t11:s")
  big.set("followup:p:t11:s", "", "o") // a clear frees its characters
  big.set("followup:p:t0:s", "z".repeat(190_000), "o")
  assert.equal(big.list().some((d) => d.key === "followup:p:t11:s"), true)

  // A clear is never what the character budget drops: its record is what keeps a sent prompt from coming back.
  const clears = new SharedDraftStore()
  clears.set("followup:p:sent:s", "", "phone") // the stalest key of all, and a clear
  for (let i = 0; i < 12; i++) clears.set(`followup:p:t${i}:s`, "y".repeat(190_000), "o")
  assert.equal(clears.list().some((d) => d.key === "followup:p:sent:s"), true)
})
