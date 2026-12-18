import { test } from "node:test"
import assert from "node:assert/strict"
import { attachTrayDrawn, attachTrayHeight, keyboardHeightFrom, keyboardSlot, latchKeyboard, yieldDelay, YIELD_SETTLE_MS, YIELD_TIMEOUT_MS } from "./attachTray.ts"

test("the latch keeps the last keyboard through a reading of 0, and takes a new one", () => {
  const first = latchKeyboard(null, 336, 390)
  assert.deepEqual(first, { height: 336, width: 390 })
  assert.equal(latchKeyboard(first, 0, 390), first, "the keyboard going down is not a new height")
  assert.deepEqual(latchKeyboard(first, 291, 390), { height: 291, width: 390 }, "a keyboard without its suggestion strip")
  assert.equal(latchKeyboard(null, 0, 390), null, "nothing measured yet")
})

test("the latch takes the keyboard's own height: a viewport panned to the caret hides part of it from the inset", () => {
  assert.equal(keyboardHeightFrom(336, 0), 336, "no pan: the inset is the keyboard")
  // A 336px keyboard with the viewport panned 90px: the layout strip it covers reads 246.
  assert.equal(keyboardHeightFrom(246, 90), 336)
  assert.deepEqual(latchKeyboard(null, keyboardHeightFrom(246, 90), 390), { height: 336, width: 390 }, "a reading with a pan latches the full keyboard")
  assert.equal(keyboardHeightFrom(0, 90), 0, "no inset is no keyboard, whatever the pan")
  assert.equal(keyboardHeightFrom(336, -4), 336, "an overscroll's negative offset is not a pan")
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
  assert.equal(attachTrayHeight(null, { width: 375, height: 520 }), 240, "never under 240px, shorter than any phone keyboard")
  assert.equal(attachTrayHeight(null, { width: 375, height: 400 }), 200, "and never over half a short screen")
})

test("the tray is drawn at the keyboard's height, but never shorter than its rows", () => {
  assert.equal(attachTrayDrawn(336, 197), 336, "a keyboard taller than the rows: the keyboard's height")
  assert.equal(attachTrayDrawn(120, 197), 197, "a keyboard measured short only makes the tray taller, never clips it")
  assert.equal(attachTrayDrawn(336, 0), 336, "the rows not measured yet")
  // The slot under the tool row is that drawn height, so the row and the tray agree.
  assert.equal(keyboardSlot("open", attachTrayDrawn(120, 197), 0), 197)
  assert.equal(keyboardSlot("yielding", attachTrayDrawn(120, 197), 150), 197, "a returning keyboard shorter than the tray does not pull the row onto it")
  assert.equal(keyboardSlot("yielding", attachTrayDrawn(120, 197), 336), 336)
})

test("the slot under the tool row: the keyboard, the tray, and the larger of the two while the tray yields", () => {
  assert.equal(keyboardSlot("closed", 336, 0), 0)
  assert.equal(keyboardSlot("closed", 336, 336), 336)
  assert.equal(keyboardSlot("open", 336, 0), 336, "the keyboard went down behind the tray")
  assert.equal(keyboardSlot("open", 336, 336), 336, "the swap itself moves nothing")
  assert.equal(keyboardSlot("yielding", 336, 0), 336, "the keyboard has not arrived yet")
  assert.equal(keyboardSlot("yielding", 336, 120), 336, "a keyboard halfway up does not pull the row down")
  assert.equal(keyboardSlot("yielding", 300, 336), 336, "a taller keyboard than the guess pushes the row up once")
  assert.equal(keyboardSlot("rising", 336, 0), 0, "a rising tray is out of the layout until it is up")
  assert.equal(keyboardSlot("leaving", 336, 0), 0, "and so is a falling one")
})

test("a yielding tray waits for a keyboard, and for it to settle", () => {
  assert.equal(yieldDelay(0), YIELD_TIMEOUT_MS)
  assert.equal(yieldDelay(336), YIELD_SETTLE_MS)
  assert.ok(YIELD_SETTLE_MS < YIELD_TIMEOUT_MS)
})
