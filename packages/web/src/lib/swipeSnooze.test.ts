import assert from "node:assert/strict"
import test from "node:test"
import { SNOOZE_PRESETS } from "./snooze.ts"
import {
  SWIPE_ACTION_W,
  SWIPE_OPEN,
  SWIPE_SNOOZE_STEPS,
  SWIPE_STEP_PX,
  SWIPE_STEP_START,
  swipeDragOffset,
  swipeSnoozeAnchor,
  swipeSnoozeStep,
  swipeSnoozeWashPercent,
  swipeSnoozeWidth,
} from "./swipeSnooze.ts"

test("swipe snooze steps mirror SNOOZE_PRESETS one-for-one in sentence case", () => {
  assert.deepEqual(
    SWIPE_SNOOZE_STEPS.map((s) => s.value),
    SNOOZE_PRESETS.map((p) => p.value),
  )
  assert.deepEqual(
    SWIPE_SNOOZE_STEPS.map((s) => s.label),
    ["1h", "Tomorrow", "1d", "3d", "1w"],
  )
})

test("swipeSnoozeStep holds 1h through a normal open swipe and steps monotonically further left", () => {
  assert.equal(swipeSnoozeStep(0), 0)
  assert.equal(swipeSnoozeStep(SWIPE_OPEN), 0)
  assert.equal(swipeSnoozeStep(SWIPE_STEP_START - 1), 0)
  assert.equal(swipeSnoozeStep(SWIPE_STEP_START), 1)
  assert.equal(swipeSnoozeStep(SWIPE_STEP_START + SWIPE_STEP_PX - 1), 1)
  assert.equal(swipeSnoozeStep(SWIPE_STEP_START + SWIPE_STEP_PX), 2)
  assert.equal(swipeSnoozeStep(SWIPE_STEP_START + SWIPE_STEP_PX * 2), 3)
  assert.equal(swipeSnoozeStep(SWIPE_STEP_START + SWIPE_STEP_PX * 3), 4)
  assert.equal(swipeSnoozeStep(600), 4, "clamps at the longest preset")
})

test("dragging further left from an already-open row increments from its held step instead of jumping down", () => {
  for (let step = 0; step < SWIPE_SNOOZE_STEPS.length; step++) {
    const anchor = swipeSnoozeAnchor(step)
    assert.equal(swipeSnoozeStep(anchor), step, `anchor for step ${step} stays on step ${step}`)
    if (step < SWIPE_SNOOZE_STEPS.length - 1) {
      assert.equal(swipeSnoozeStep(anchor + SWIPE_STEP_PX), step + 1, `dragging left one step from ${step} advances`)
    }
    if (step > 0) {
      assert.equal(swipeSnoozeStep(anchor - SWIPE_STEP_PX), step - 1, `dragging right one step from ${step} steps back`)
    }
  }
})

test("swipeDragOffset tracks 1:1 through every detent, rubber-bands past max, and never moves right of zero", () => {
  assert.equal(swipeDragOffset(20), 0)
  assert.equal(swipeDragOffset(0), 0)
  assert.equal(swipeDragOffset(-SWIPE_OPEN), -SWIPE_OPEN)
  const finalDetent = SWIPE_STEP_START + (SWIPE_SNOOZE_STEPS.length - 2) * SWIPE_STEP_PX
  assert.equal(swipeDragOffset(-finalDetent), -finalDetent, "1:1 tracking reaches the last preset without resistance")
  const over = swipeDragOffset(-(finalDetent + 100))
  assert.ok(over < -finalDetent && over > -(finalDetent + 100), "rubber-bands past the final preset")
  assert.equal(swipeDragOffset(-1000, 320), -(320 - 56), "leaves part of a narrow row on screen")
})

test("swipeSnoozeWidth stays at the resting action width until pulled past SWIPE_OPEN", () => {
  assert.equal(swipeSnoozeWidth(-240, false), SWIPE_ACTION_W, "resting tile width when not dragging")
  assert.equal(swipeSnoozeWidth(-100, true), SWIPE_ACTION_W)
  assert.equal(swipeSnoozeWidth(-SWIPE_OPEN, true), SWIPE_ACTION_W)
  assert.equal(swipeSnoozeWidth(-220, true), 220 - SWIPE_ACTION_W, "stretches flush with the row past SWIPE_OPEN")
})

test("swipeSnoozeWashPercent stays neutral on 1h and warms monotonically on stepped presets", () => {
  assert.equal(swipeSnoozeWashPercent(0), 0)
  const stepped = [1, 2, 3, 4].map(swipeSnoozeWashPercent)
  for (let i = 1; i < stepped.length; i++) assert.ok(stepped[i]! > stepped[i - 1]!, "warms with each increment")
})
