import { test } from "node:test"
import assert from "node:assert/strict"
import { EDGE_PX, isEdgeSwipe } from "./edgeSwipe.ts"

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
