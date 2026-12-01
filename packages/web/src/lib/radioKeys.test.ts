import assert from "node:assert/strict"
import test from "node:test"
import { nextRadioIndex, radioTabIndex } from "./radioKeys.ts"

test("the arrows step through a radio group and wrap at both ends", () => {
  assert.equal(nextRadioIndex("ArrowRight", 0, 3), 1)
  assert.equal(nextRadioIndex("ArrowDown", 2, 3), 0)
  assert.equal(nextRadioIndex("ArrowLeft", 0, 3), 2)
  assert.equal(nextRadioIndex("ArrowUp", 2, 3), 1)
})

test("Home and End jump to the ends, and any other key is ignored", () => {
  assert.equal(nextRadioIndex("Home", 2, 3), 0)
  assert.equal(nextRadioIndex("End", 0, 3), 2)
  assert.equal(nextRadioIndex("Tab", 1, 3), -1)
  assert.equal(nextRadioIndex(" ", 1, 3), -1)
  assert.equal(nextRadioIndex("ArrowRight", 0, 0), -1)
})

test("only the chosen option is a Tab stop, or the first when nothing is chosen", () => {
  assert.deepEqual([0, 1, 2].map((i) => radioTabIndex(i, 1)), [-1, 0, -1])
  assert.deepEqual([0, 1, 2].map((i) => radioTabIndex(i, -1)), [0, -1, -1])
})
