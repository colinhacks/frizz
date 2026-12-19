import assert from "node:assert/strict"
import test from "node:test"
import { TAP_DRIFT_PX, tapDriftTracker } from "./tapDrift.ts"

test("a finger that stays near where it landed is kept from the page, whichever way it drifts", () => {
  const touch = tapDriftTracker()
  touch.start(100, 400, 1)
  for (const [dx, dy] of [[1, 0], [0, -1], [-5, 5], [0, TAP_DRIFT_PX], [0, 0]] as const) {
    assert.equal(touch.move(100 + dx, 400 + dy, 1), true, `${dx},${dy}`)
  }
})

test("a drag is the page's from the first move past the drift, and for good", () => {
  const touch = tapDriftTracker()
  touch.start(100, 400, 1)
  assert.equal(touch.move(100, 403, 1), true)
  assert.equal(touch.move(100, 400 + TAP_DRIFT_PX + 1, 1), false)
  assert.equal(touch.move(100, 400, 1), false, "back where it started, it is still the page's")
  touch.start(100, 400, 1)
  assert.equal(touch.move(100, 401, 1), true, "the next touch starts over")
})

test("a second finger is never held back, whether it lands first or midway", () => {
  const touch = tapDriftTracker()
  touch.start(100, 400, 2)
  assert.equal(touch.move(101, 400, 2), false)
  touch.start(100, 400, 1)
  assert.equal(touch.move(101, 400, 1), true)
  touch.start(100, 400, 2)
  assert.equal(touch.move(101, 400, 2), false)
  assert.equal(touch.move(101, 400, 1), false, "the finger left behind is not a tap")
})
