import assert from "node:assert/strict"
import test from "node:test"
import {
  SWIPE_ACTION_W,
  SWIPE_OPEN,
  SWIPE_SNOOZE_STEPS,
  SWIPE_STEP_PX,
  SWIPE_STEP_START,
  swipeDragOffset,
  swipeSnoozeAnchor,
  swipeSnoozeInstant,
  swipeSnoozeProgress,
  swipeSnoozeStep,
  swipeSnoozeWashPercent,
  swipeSnoozeWidth,
} from "./swipeSnooze.ts"

test("swipe snooze ladder cuts through every hour 1h..23h and each day 1d..6d through 1w", () => {
  assert.equal(SWIPE_SNOOZE_STEPS.length, 30)
  assert.deepEqual(
    SWIPE_SNOOZE_STEPS.map((s) => s.label),
    [
      "1h", "2h", "3h", "4h", "5h", "6h", "7h", "8h", "9h", "10h", "11h", "12h",
      "13h", "14h", "15h", "16h", "17h", "18h", "19h", "20h", "21h", "22h", "23h",
      "1d", "2d", "3d", "4d", "5d", "6d", "1w",
    ],
  )
  for (let i = 1; i < SWIPE_SNOOZE_STEPS.length; i++) {
    assert.ok(SWIPE_SNOOZE_STEPS[i]!.durationMs > SWIPE_SNOOZE_STEPS[i - 1]!.durationMs, "strictly increasing durations")
  }
  const now = Date.parse("2026-12-21T18:00:00.000Z")
  assert.equal(Date.parse(swipeSnoozeInstant(SWIPE_SNOOZE_STEPS[4]!, now)) - now, 5 * 60 * 60 * 1000)
  assert.equal(Date.parse(swipeSnoozeInstant(SWIPE_SNOOZE_STEPS[23]!, now)) - now, 24 * 60 * 60 * 1000)
  assert.equal(Date.parse(swipeSnoozeInstant(SWIPE_SNOOZE_STEPS[29]!, now)) - now, 7 * 24 * 60 * 60 * 1000)
})

test("swipeSnoozeStep holds 1h through a normal open swipe and steps across every hour and day", () => {
  assert.equal(swipeSnoozeStep(0), 0)
  assert.equal(swipeSnoozeStep(SWIPE_OPEN), 0)
  assert.equal(swipeSnoozeStep(SWIPE_STEP_START - 1), 0)
  for (let step = 1; step < SWIPE_SNOOZE_STEPS.length; step++) {
    const start = SWIPE_STEP_START + (step - 1) * SWIPE_STEP_PX
    assert.equal(swipeSnoozeStep(start), step, `step ${step} starts at ${start}px`)
    assert.equal(swipeSnoozeStep(start + SWIPE_STEP_PX - 1), step, `step ${step} holds through band`)
  }
  assert.equal(swipeSnoozeStep(800), SWIPE_SNOOZE_STEPS.length - 1, "clamps at 1w")
})

test("dragging left or right from an already-open row nudges by one step per SWIPE_STEP_PX", () => {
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

test("swipeDragOffset tracks 1:1 through 1w, rubber-bands past max, and never moves right of zero", () => {
  assert.equal(swipeDragOffset(20), 0)
  assert.equal(swipeDragOffset(0), 0)
  assert.equal(swipeDragOffset(-SWIPE_OPEN), -SWIPE_OPEN)
  const finalDetent = SWIPE_STEP_START + (SWIPE_SNOOZE_STEPS.length - 2) * SWIPE_STEP_PX
  assert.equal(swipeDragOffset(-finalDetent, 390), -finalDetent, "1:1 tracking reaches 1w without resistance on 390px")
  assert.equal(swipeDragOffset(-finalDetent, 360), -finalDetent, "1:1 tracking reaches 1w without resistance on 360px")
  const over = swipeDragOffset(-(finalDetent + 100), 390)
  assert.ok(over < -finalDetent && over > -(finalDetent + 100), "rubber-bands past 1w")
  assert.equal(swipeDragOffset(-1000, 320), -(320 - 52), "leaves part of a narrow row on screen")
})

test("swipeSnoozeWidth stays at the resting action width until pulled past SWIPE_OPEN", () => {
  assert.equal(swipeSnoozeWidth(-240, false), SWIPE_ACTION_W, "resting tile width when not dragging")
  assert.equal(swipeSnoozeWidth(-100, true), SWIPE_ACTION_W)
  assert.equal(swipeSnoozeWidth(-SWIPE_OPEN, true), SWIPE_ACTION_W)
  assert.equal(swipeSnoozeWidth(-220, true), 220 - SWIPE_ACTION_W, "stretches flush with the row past SWIPE_OPEN")
})

test("swipeSnoozeProgress and swipeSnoozeWashPercent stay monotonic from 1h through 1w", () => {
  assert.equal(swipeSnoozeProgress(0), 10)
  assert.equal(swipeSnoozeProgress(SWIPE_SNOOZE_STEPS.length - 1), 100)
  assert.equal(swipeSnoozeWashPercent(0), 0)
  assert.ok(swipeSnoozeWashPercent(1) >= 10)
  assert.ok(swipeSnoozeWashPercent(SWIPE_SNOOZE_STEPS.length - 1) > swipeSnoozeWashPercent(1))
  for (let i = 1; i < SWIPE_SNOOZE_STEPS.length; i++) {
    assert.ok(swipeSnoozeProgress(i) >= swipeSnoozeProgress(i - 1))
    assert.ok(swipeSnoozeWashPercent(i) >= swipeSnoozeWashPercent(i - 1))
  }
})
