import { test } from "node:test"
import assert from "node:assert/strict"
import { batteryLine, batteryTone, busyTone, diskLine, diskTone, fillRate, formatBytes, keepReadings, usedFraction } from "./machineReadings.ts"

const GB = 1e9
const reading = (freeGb: number, atSec: number, totalGb = 494.4) => ({ totalBytes: totalGb * GB, freeBytes: freeGb * GB, readAt: atSec * 1000 })

test("formatBytes counts in decimal units, three significant figures", () => {
  assert.equal(formatBytes(494.4 * GB), "494 GB")
  assert.equal(formatBytes(54.23 * GB), "54.2 GB")
  assert.equal(formatBytes(1.214e12), "1.21 TB")
  assert.equal(formatBytes(820e6), "820 MB")
  assert.equal(formatBytes(512), "512 B")
})

test("the bar turns amber with 15% left and red with 5%", () => {
  assert.equal(diskTone(reading(100, 0, 400)), undefined)
  assert.equal(diskTone(reading(54, 0)), "attention")
  assert.equal(diskTone(reading(20, 0, 400)), "danger")
  assert.equal(Math.round(usedFraction(reading(54.4, 0)) * 100), 89)
})

test("no rate until the readings span 15s, then use per minute over the last minute", () => {
  let kept = keepReadings([], reading(54, 0))
  kept = keepReadings(kept, reading(53.99, 3))
  assert.equal(fillRate(kept), undefined)
  for (let s = 6; s <= 90; s += 3) kept = keepReadings(kept, reading(54 - s * 0.002, s))
  // Only the last minute is kept: 30s → 90s, 2 MB a second.
  assert.equal(kept[0]?.readAt, 30_000)
  assert.equal(Math.round(fillRate(kept)! / 1e6), 120)
})

test("a repeated reading is not kept twice", () => {
  const kept = keepReadings([reading(54, 0)], reading(54, 0))
  assert.equal(kept.length, 1)
})

test("the line names a trend only past 10 MB a minute, in the total's place", () => {
  const d = reading(54.23, 0)
  assert.equal(diskLine(d, undefined), "54.2 GB free of 494 GB")
  assert.equal(diskLine(d, 4e6), "54.2 GB free of 494 GB")
  assert.equal(diskLine(d, 120e6), "54.2 GB free · using 120 MB a minute")
  assert.equal(diskLine(d, 2.304 * GB), "54.2 GB free · using 2.3 GB a minute")
  assert.equal(diskLine(d, -1.5 * GB), "54.2 GB free · freeing 1.5 GB a minute")
})

test("the processor ring turns amber from three quarters busy and red from nine tenths", () => {
  assert.equal(busyTone(0.49), undefined)
  assert.equal(busyTone(0.8), "attention")
  assert.equal(busyTone(0.95), "danger")
})

test("the battery line says whether it drains or fills, and how long until it is empty or full", () => {
  assert.equal(batteryLine({ share: 0.98, state: "discharging", minutesLeft: 237 }), "On battery · 3h 57m left")
  assert.equal(batteryLine({ share: 0.64, state: "discharging" }), "On battery")
  assert.equal(batteryLine({ share: 0.41, state: "charging", minutesLeft: 80 }), "Charging · 1h 20m to full")
  assert.equal(batteryLine({ share: 0.8, state: "plugged" }), "Plugged in, not charging")
  assert.equal(batteryLine({ share: 1, state: "charged" }), "Fully charged")
})

test("the battery ring turns amber with a fifth left and red with a tenth, only while it drains", () => {
  assert.equal(batteryTone({ share: 0.5, state: "discharging" }), undefined)
  assert.equal(batteryTone({ share: 0.2, state: "discharging" }), "attention")
  assert.equal(batteryTone({ share: 0.08, state: "discharging" }), "danger")
  assert.equal(batteryTone({ share: 0.08, state: "charging" }), undefined)
})
