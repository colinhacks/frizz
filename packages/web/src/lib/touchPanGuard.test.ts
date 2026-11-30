import { test } from "node:test"
import assert from "node:assert/strict"
import { boxTakesScroll, type ScrollBox } from "./touchPanGuard.ts"

const box = (over: Partial<ScrollBox> = {}): ScrollBox => ({
  overflowX: "visible",
  overflowY: "auto",
  scrollTop: 0,
  scrollLeft: 0,
  scrollHeight: 600,
  scrollWidth: 390,
  clientHeight: 600,
  clientWidth: 390,
  ...over,
})

test("a scroller with nothing past its edges takes no drag, so the drag is cancelled", () => {
  assert.equal(boxTakesScroll(box(), 0, 12), false)
  assert.equal(boxTakesScroll(box(), 0, -12), false)
})

test("a long prompt scrolls toward whichever end it has room at", () => {
  const top = box({ scrollHeight: 1400 })
  assert.equal(boxTakesScroll(top, 0, 12), true)
  assert.equal(boxTakesScroll(top, 0, -12), false, "at the top, a pull down has nowhere to go")
  const end = box({ scrollHeight: 1400, scrollTop: 800 })
  assert.equal(boxTakesScroll(end, 0, 12), false, "at the end, a push up has nowhere to go")
  assert.equal(boxTakesScroll(end, 0, -12), true)
})

test("a sub-pixel remainder at the end is the end", () => {
  assert.equal(boxTakesScroll(box({ scrollHeight: 1400, scrollTop: 799.5 }), 0, 12), false)
})

test("an element that does not scroll on the drag's axis takes nothing, whatever its overflow", () => {
  assert.equal(boxTakesScroll(box({ overflowY: "visible", scrollHeight: 1400 }), 0, 12), false)
  assert.equal(boxTakesScroll(box({ overflowY: "hidden", scrollHeight: 1400 }), 0, 12), false)
  assert.equal(boxTakesScroll(box({ overflowX: "auto", scrollWidth: 800 }), 20, 0), true)
  assert.equal(boxTakesScroll(box({ overflowX: "hidden", scrollWidth: 800 }), 20, 0), false)
})

test("a mostly sideways drag on a long prompt is still taken by its vertical component", () => {
  // `overflow-y: auto` computes `overflow-x: auto` too, with nothing to scroll sideways.
  const long = box({ overflowX: "auto", scrollHeight: 1400 })
  assert.equal(boxTakesScroll(long, 20, 4), true)
  assert.equal(boxTakesScroll(long, 20, -4), false, "at the top, its vertical component has nowhere to go")
  assert.equal(boxTakesScroll(long, 20, 0), false)
})
