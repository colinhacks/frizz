import assert from "node:assert/strict"
import { test } from "node:test"
import { DISPATCH_PROJECT_DRAFT_KEY, type SharedDraft } from "@frizz/shared"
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

test("a copy handed back after a restart stands only if it is newer than what the store holds", () => {
  let now = 1_000
  const store = new SharedDraftStore(() => now)
  const heard: SharedDraft[] = []
  store.subscribe((draft) => heard.push(draft))
  // The first copy back after a restart is taken, dated when it was current.
  const old = store.set("dispatch:a:new", "days old", "phone", 200)
  assert.equal(old.updatedAt, 200)
  // A newer one replaces it; an older one is refused, and the answer is what the store kept.
  now = 1_100
  const newer = store.set("dispatch:a:new", "ten minutes old", "desktop", 900)
  assert.equal(newer.updatedAt, 900)
  assert.deepEqual(store.set("dispatch:a:new", "days old", "phone", 200), newer)
  assert.deepEqual(heard.map((d) => d.value), ["days old", "ten minutes old"])
  // A copy dated past the server's clock is dated now, so it cannot outrank the edits after it.
  const ahead = store.set("dispatch:b:new", "fast clock", "phone", 5_000)
  assert.equal(ahead.updatedAt, 1_100)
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

  // Stalest by date, not by arrival: a copy handed back after a restart comes in late with an old date.
  let now = 1_000
  const dated = new SharedDraftStore(() => now)
  for (let i = 0; i < 79; i++) dated.set(`followup:p:t${i}:s`, "x", "o")
  dated.set("followup:p:restored:s", "days old", "phone", 10)
  now = 2_000
  dated.set("followup:p:typed:s", "just now", "o")
  const kept = dated.list().map((d) => d.key)
  assert.equal(kept.includes("followup:p:restored:s"), false)
  assert.equal(kept.includes("followup:p:t0:s"), true)
})

test("cleared boxes are counted apart, so a day of sends and answers never pushes out a draft still being written", () => {
  let now = 1_000
  const store = new SharedDraftStore(() => now)
  store.set("followup:p:writing:s", "half a reply", "desktop") // the stalest row of all
  for (let i = 0; i < 250; i++) {
    now++
    store.set(`question:p:t:q${i}:root`, "", "phone")
  }
  const rows = store.list()
  assert.equal(rows.find((d) => d.key === "followup:p:writing:s")?.value, "half a reply")
  assert.equal(rows.filter((d) => !d.value).length, 200)
  assert.equal(rows.some((d) => d.key === "question:p:t:q49:root"), false, "the stalest clears go")
  assert.equal(rows.some((d) => d.key === "question:p:t:q50:root"), true)
  // A clear that gets words again counts as a draft once more.
  store.set("question:p:t:q249:root", "typed again", "phone")
  for (let i = 0; i < 80; i++) {
    now++
    store.set(`followup:p:t${i}:s`, "x", "o")
  }
  assert.equal(store.list().filter((d) => d.value).length, 80)
  assert.equal(store.list().some((d) => d.key === "followup:p:writing:s"), false, "past 80 drafts with words, the stalest goes")
})

test("the new-thread box's project is never what either cap drops, however old the pick", () => {
  let now = 1_000
  const store = new SharedDraftStore(() => now)
  store.set(DISPATCH_PROJECT_DRAFT_KEY, "billing", "phone")
  const pick = () => store.list().find((d) => d.key === DISPATCH_PROJECT_DRAFT_KEY)?.value
  for (let i = 0; i < 90; i++) {
    now++
    store.set(`followup:p:t${i}:s`, "x", "o")
  }
  assert.equal(pick(), "billing")
  assert.equal(store.list().length, 80)
  for (let i = 0; i < 12; i++) {
    now++
    store.set(`followup:p:long${i}:s`, "y".repeat(190_000), "o")
  }
  assert.equal(pick(), "billing")
})
