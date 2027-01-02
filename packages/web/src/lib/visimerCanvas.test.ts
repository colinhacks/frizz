import assert from "node:assert/strict"
import test from "node:test"
import { plusPlacement, type Box } from "./visimerCanvas.ts"

const plusAt = (middle: number): Box => ({ left: 91, right: 109, top: middle - 9, bottom: middle + 9 })
const words = (top: number, over: Partial<Box> = {}): Box => ({ left: 60, right: 140, top, bottom: top + 16, ...over })
const arrow = (y: number): Box => ({ left: 0, right: 200, top: y, bottom: y })

test("a plus over a crossing message's words moves into the gap above them, whole even while hovered", () => {
  const label = words(104)
  const place = plusPlacement(plusAt(108), [label], [label, arrow(80), arrow(124)])
  assert.ok(place && place !== "none")
  const reach = (place.size * 1.15) / 2
  assert.ok(place.middle + reach <= label.top + 0.01 && place.middle - reach >= 80 - 0.01, JSON.stringify(place))
  assert.ok(place.size > 17, "a gap it nearly fits barely shrinks it")
})

test("a tight gap shrinks it, and one with no room for it takes it away", () => {
  const label = words(94)
  const tight = plusPlacement(plusAt(100), [label], [label, arrow(80)])
  assert.ok(tight && tight !== "none" && Math.abs(tight.size * 1.15 - 14) < 0.01, JSON.stringify(tight))
  const close = words(86)
  assert.equal(plusPlacement(plusAt(92), [close], [close, arrow(80)]), "none")
})

test("a plus that covers no words is left where it is", () => {
  const beside = words(100, { left: 120, right: 180 })
  assert.equal(plusPlacement(plusAt(108), [beside], [beside, arrow(80)]), null)
})
