import assert from "node:assert/strict"
import test from "node:test"
import { placeBubble } from "./Tooltip.tsx"

// Where the tap-to-open help bubble stands. It once held itself off the screen's edges by a guessed size, so a
// paragraph opened low on a tablet ran 180px off the bottom (tooltipRenders.e2e drives that in a browser).
const bubble = { width: 352, height: 286 }

test("a help bubble with room stands to the trigger's right, level with it", () => {
  assert.deepEqual(placeBubble({ left: 100, right: 116, top: 200 }, bubble, 1024, 768), { left: 124, top: 194 })
})

test("a help bubble opened low is lifted until its foot is 12px above the screen's edge", () => {
  const { top } = placeBubble({ left: 100, right: 116, top: 680 }, bubble, 1024, 768)
  assert.equal(top + bubble.height, 768 - 12)
})

test("a help bubble with no room on the right stands to the trigger's left, clear of it", () => {
  assert.deepEqual(placeBubble({ left: 996, right: 1012, top: 200 }, bubble, 1024, 768), { left: 996 - 8 - 352, top: 194 })
})

test("on a phone, where neither side has room, it keeps 12px from both edges", () => {
  const wide = { width: 366, height: 400 }
  const place = placeBubble({ left: 360, right: 376, top: 800 }, wide, 390, 844)
  assert.deepEqual(place, { left: 12, top: 844 - 12 - 400 })
})

test("a bubble taller than the screen starts at the top edge", () => {
  assert.equal(placeBubble({ left: 100, right: 116, top: 500 }, { width: 300, height: 900 }, 1024, 768).top, 12)
})
