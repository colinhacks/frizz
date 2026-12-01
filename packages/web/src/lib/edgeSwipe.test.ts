import { test } from "node:test"
import assert from "node:assert/strict"
import { claimsSidewaysDrag, EDGE_PX, edgeSwipeTracker, isEdgeSwipe } from "./edgeSwipe.ts"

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

test("a drag is kept from the page only while it still reads as the swipe, and never taken back", () => {
  const drag = edgeSwipeTracker()
  drag.start(3, 400, WIDTH, 1)
  assert.equal(drag.move(3, 400, 1), false, "no movement yet")
  assert.equal(drag.move(5, 400, 1), true, "a first pixel inward")
  assert.equal(drag.move(30, 410, 1), true)
  assert.equal(drag.move(34, 460, 1), false, "it turned down: the page's from here")
  assert.equal(drag.move(80, 462, 1), false, "and it stays the page's")
})

test("a drag that does not start at an edge, or with one finger, is the page's throughout", () => {
  const drag = edgeSwipeTracker()
  drag.start(WIDTH / 2, 400, WIDTH, 1)
  assert.equal(drag.move(WIDTH / 2 + 40, 400, 1), false)
  drag.start(3, 400, WIDTH, 2)
  assert.equal(drag.move(40, 400, 2), false, "a pinch that starts at the edge")
  drag.start(3, 400, WIDTH, 1)
  assert.equal(drag.move(40, 400, 2), false, "a second finger lands mid-swipe")
  assert.equal(drag.move(60, 400, 1), false)
})

test("a lifted finger ends the drag", () => {
  const drag = edgeSwipeTracker()
  drag.start(3, 400, WIDTH, 1)
  drag.end(0)
  assert.equal(drag.move(40, 400, 1), false)
})
