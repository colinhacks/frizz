import { test } from "node:test"
import assert from "node:assert/strict"
import { mergePresence, settlePresence, type PresenceEntry } from "./presence.ts"

const id = (s: string) => s
const rows = (entries: readonly PresenceEntry<string>[]) => entries.map((e) => `${e.key}:${e.phase}`)

test("every row on the first render is static, so a card opening with a pick staged replays nothing", () => {
  assert.deepEqual(rows(mergePresence(null, ["a", "b"], id)), ["a:static", "b:static"])
})

test("a row that arrives later is entering, and settles to static", () => {
  const shown = mergePresence(null, ["a"], id)
  const next = mergePresence(shown, ["a", "b"], id)
  assert.deepEqual(rows(next), ["a:static", "b:entering"])
  assert.deepEqual(rows(settlePresence(next, "b")), ["a:static", "b:static"])
})

test("a row that leaves stays drawn after the row it followed until it settles", () => {
  const shown = mergePresence(null, ["a", "b", "c"], id)
  const next = mergePresence(shown, ["a", "c"], id)
  assert.deepEqual(rows(next), ["a:static", "b:leaving", "c:static"])
  assert.deepEqual(rows(settlePresence(next, "b")), ["a:static", "c:static"])
})

test("switching a branch collapses the old rows where they were while the new ones open below", () => {
  const shown = mergePresence(null, ["yes.0", "yes.1"], id)
  assert.deepEqual(rows(mergePresence(shown, ["no.0"], id)), ["yes.0:leaving", "yes.1:leaving", "no.0:entering"])
})

test("a nested row that leaves with its parent keeps its place under it", () => {
  const shown = mergePresence(null, ["a", "a/0", "b"], id)
  assert.deepEqual(rows(mergePresence(shown, ["b"], id)), ["a:leaving", "a/0:leaving", "b:static"])
})

test("a row that comes back while it is leaving is entering again, in its own place", () => {
  const shown = mergePresence(mergePresence(null, ["a", "b"], id), ["a"], id)
  assert.deepEqual(rows(mergePresence(shown, ["a", "b"], id)), ["a:static", "b:entering"])
})

test("merging is idempotent, and a leaving row keeps the item it was last drawn with", () => {
  type Row = { key: string; v: number }
  const shown = mergePresence<Row>(null, [{ key: "a", v: 1 }, { key: "b", v: 1 }], (r) => r.key)
  const once = mergePresence(shown, [{ key: "a", v: 2 }], (r) => r.key)
  const twice = mergePresence(once, [{ key: "a", v: 3 }], (r) => r.key)
  assert.deepEqual(twice.map((e) => [e.key, e.phase, e.item.v]), [["a", "static", 3], ["b", "leaving", 1]])
})

test("settling a static or unknown row changes nothing", () => {
  const shown = mergePresence(null, ["a"], id)
  assert.equal(settlePresence(shown, "a"), shown)
  assert.equal(settlePresence(shown, "zz"), shown)
})
