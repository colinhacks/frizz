import { test } from "node:test"
import assert from "node:assert/strict"
import { claimsSidewaysDrag, EDGE_PX, isEdgeSwipe } from "./edgeSwipe.ts"

const WIDTH = 390

test("a drag in from the left edge, more across than down, is the browser's Back", () => {
  assert.equal(isEdgeSwipe(2, WIDTH, 12, 4), true)
  assert.equal(isEdgeSwipe(EDGE_PX, WIDTH, 12, 12), true, "a 45° drag still reads as across")
})

test("a drag in from the right edge is the browser's Forward", () => {
  assert.equal(isEdgeSwipe(WIDTH - 2, WIDTH, -12, 3), true)
})

test("an edge drag that heads up, down or outward stays the page's", () => {
  assert.equal(isEdgeSwipe(2, WIDTH, 3, 12), false, "a scroll that starts at the edge")
  assert.equal(isEdgeSwipe(2, WIDTH, -12, 0), false, "outward, off the left edge")
  assert.equal(isEdgeSwipe(WIDTH - 2, WIDTH, 12, 0), false, "outward, off the right edge")
  assert.equal(isEdgeSwipe(2, WIDTH, 0, 0), false)
})

test("a sideways drag away from the edges stays the page's", () => {
  assert.equal(isEdgeSwipe(EDGE_PX + 1, WIDTH, 12, 0), false)
  assert.equal(isEdgeSwipe(WIDTH / 2, WIDTH, -12, 0), false)
})

test("an element that keeps horizontal panning from the browser claims sideways drags", () => {
  assert.equal(claimsSidewaysDrag("none"), true, "the lightbox stage")
  assert.equal(claimsSidewaysDrag("pan-y"), true, "a swipeable board row")
  assert.equal(claimsSidewaysDrag("pinch-zoom"), true)
})

test("an element that lets the browser pan sideways claims nothing", () => {
  for (const value of ["auto", "manipulation", "pan-x", "pan-x pan-y", "pan-left", "pan-right pinch-zoom", ""]) {
    assert.equal(claimsSidewaysDrag(value), false, value)
  }
})
