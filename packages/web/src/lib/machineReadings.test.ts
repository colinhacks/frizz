import { test } from "node:test"
import assert from "node:assert/strict"
import { busyShare, busyTone, diskLine, diskTone, fillRate, formatBytes, keepReadings, processorLine, usedFraction } from "./machineReadings.ts"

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
  assert.equal(diskTone(reading(54, 0)), "accent")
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

test("the processor reads busy as load over cores, capped, in the same tones", () => {
  assert.equal(busyShare(6.8, 14).toFixed(2), "0.49")
  assert.equal(busyShare(20, 14), 1)
  assert.equal(busyShare(1, 0), 0)
  assert.equal(busyTone(0.49), undefined)
  assert.equal(busyTone(0.8), "accent")
  assert.equal(busyTone(0.95), "danger")
  assert.equal(processorLine(6.83, 14), "14 cores · load 6.8")
  assert.equal(processorLine(0.2, 1), "1 core · load 0.2")
  assert.equal(processorLine(null, 8), "8 cores · load isn't reported here")
})
