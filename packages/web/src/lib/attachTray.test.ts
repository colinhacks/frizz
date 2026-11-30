import { test } from "node:test"
import assert from "node:assert/strict"
import { attachTrayHeight, keyboardSlot, latchKeyboard, yieldDelay, YIELD_SETTLE_MS, YIELD_TIMEOUT_MS } from "./attachTray.ts"

test("the latch keeps the last keyboard through a reading of 0, and takes a new one", () => {
  const first = latchKeyboard(null, 336, 390)
  assert.deepEqual(first, { height: 336, width: 390 })
  assert.equal(latchKeyboard(first, 0, 390), first, "the keyboard going down is not a new height")
  assert.deepEqual(latchKeyboard(first, 291, 390), { height: 291, width: 390 }, "a keyboard without its suggestion strip")
  assert.equal(latchKeyboard(null, 0, 390), null, "nothing measured yet")
})

test("the tray is the latched keyboard's height at the width it was measured at", () => {
  assert.equal(attachTrayHeight({ height: 336, width: 390 }, { width: 390, height: 844 }), 336)
  // Measured in another orientation: that keyboard says nothing about this one.
  assert.equal(attachTrayHeight({ height: 200, width: 844 }, { width: 390, height: 844 }), 338)
})

test("with no keyboard measured, the tray guesses 40% of the screen, clamped", () => {
  assert.equal(attachTrayHeight(null, { width: 390, height: 844 }), 338)
  assert.equal(attachTrayHeight(null, { width: 375, height: 667 }), 267)
  assert.equal(attachTrayHeight(null, { width: 430, height: 932 }), 373)
  assert.equal(attachTrayHeight(null, { width: 400, height: 1200 }), 380, "never over 380px")
  assert.equal(attachTrayHeight(null, { width: 375, height: 520 }), 240, "never under the 240px four rows need")
  assert.equal(attachTrayHeight(null, { width: 375, height: 400 }), 200, "and never over half a short screen")
})

test("the slot under the tool row: the keyboard, the tray, and the larger of the two while the tray yields", () => {
  assert.equal(keyboardSlot("closed", 336, 0), 0)
  assert.equal(keyboardSlot("closed", 336, 336), 336)
  assert.equal(keyboardSlot("open", 336, 0), 336, "the keyboard went down behind the tray")
  assert.equal(keyboardSlot("open", 336, 336), 336, "the swap itself moves nothing")
  assert.equal(keyboardSlot("yielding", 336, 0), 336, "the keyboard has not arrived yet")
  assert.equal(keyboardSlot("yielding", 336, 120), 336, "a keyboard halfway up does not pull the row down")
  assert.equal(keyboardSlot("yielding", 300, 336), 336, "a taller keyboard than the guess pushes the row up once")
})

test("a yielding tray waits for a keyboard, and for it to settle", () => {
  assert.equal(yieldDelay(0), YIELD_TIMEOUT_MS)
  assert.equal(yieldDelay(336), YIELD_SETTLE_MS)
  assert.ok(YIELD_SETTLE_MS < YIELD_TIMEOUT_MS)
})
