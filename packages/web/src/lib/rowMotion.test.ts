import { test } from "node:test"
import assert from "node:assert/strict"
import { mergeShownRows, type ShownRow } from "./rowMotion.ts"

const id = (s: string) => s
const shown = (...keys: string[]): ShownRow<string>[] => keys.map((k) => ({ key: k.replace("~", ""), item: k.replace("~", ""), leaving: k.startsWith("~") }))
const read = (rows: ShownRow<string>[]) => rows.map((r) => (r.leaving ? `~${r.key}` : r.key))

test("a row that left stays where it was, after the row it followed", () => {
  assert.deepEqual(read(mergeShownRows(shown("a", "b", "c"), ["a", "c"], id)), ["a", "~b", "c"])
})

test("a row that left from the top stays at the top, and several in a run keep their order", () => {
  assert.deepEqual(read(mergeShownRows(shown("a", "b", "c", "d"), ["d"], id)), ["~a", "~b", "~c", "d"])
})

test("arrivals take their place in the new order, beside a row still leaving", () => {
  assert.deepEqual(read(mergeShownRows(shown("a", "~b", "c"), ["x", "a", "c"], id)), ["x", "a", "~b", "c"])
})

test("a leaving row that comes back is drawn as present again", () => {
  assert.deepEqual(read(mergeShownRows(shown("a", "~b", "c"), ["a", "b", "c"], id)), ["a", "b", "c"])
})

test("dropped rows go at once: a fold that finished, or a row that left above the reader", () => {
  assert.deepEqual(read(mergeShownRows(shown("a", "~b", "c"), ["c"], id, new Set(["b"]))), ["~a", "c"])
})

test("a leaving row follows the row it hung on when that row moves", () => {
  assert.deepEqual(read(mergeShownRows(shown("a", "b", "c"), ["c", "a"], id)), ["c", "a", "~b"])
})
