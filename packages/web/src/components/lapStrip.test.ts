import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { LAP_FRAMES, lapSegment, lapStripPath, type LapShape } from "./LapStrip.tsx"
import { SHIMMER_FRAMES } from "./ShimmerText.tsx"

// The strip is the lap the dash drew, frame by frame: these pin that each frame starts where the dash stood
// at that instant, is as long as the dash, follows the shape's lines and corners, and that the stylesheet
// steps through exactly as many frames as the strip has. A count off by one slides the strip a frame short
// or long per lap, and the segment would jump once a lap.

const BOX: LapShape = { x: 0.5, y: 0.5, width: 14, height: 14, r: 3.5 }
const subpaths = (d: string) => d.split("M").filter(Boolean)
const start = (d: string) => subpaths(d)[0].split(/[LA]/)[0].trim().split(" ").map(Number)
const end = (d: string) => d.trim().split(/\s+/).slice(-2).map(Number)

test("the stylesheet steps through exactly each strip's frames", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8")
  const steps = css.match(/\.frizz-box-spinner-lap \{\s*animation: frizz-box-spinner-lap [\d.]+s steps\((\d+)\) infinite;/)?.[1]
  assert.equal(Number(steps), LAP_FRAMES)
  // The working shimmer's strip is lines of text (ShimmerText.tsx): a wrong count draws the label off its line.
  assert.equal(Number(css.match(/animation: shimmer-strip [\d.]+s steps\((\d+)\)/)?.[1]), SHIMMER_FRAMES)
})

test("frame 0 is the dash at offset 50: from the top edge's left end, along the top, into the corner", () => {
  const d = lapSegment(BOX, 0)
  assert.deepEqual(start(d), [4, 0.5], "a <rect>'s path starts at (x + r, y)")
  assert.match(d, /^M4 0\.5L11 0\.5A3\.5 3\.5 0 0 1 /, "the straight run, then the corner as an arc, clockwise")
  // 11 of the 50 units: the 7-unit top edge, then 4 units round the 5.5-unit corner (scaled to the real
  // perimeter, 49.99).
  const [x, y] = end(d)
  const angle = -Math.PI / 2 + (11 * (49.991 / 50) - 7) / 3.5
  assert.ok(Math.abs(x - (11 + 3.5 * Math.cos(angle))) < 0.01 && Math.abs(y - (4 + 3.5 * Math.sin(angle))) < 0.01, `ends at ${x},${y}`)
})

test("a dash that runs past the path's end carries on round the start, as a dash does on a closed shape", () => {
  const d = lapSegment(BOX, 45)
  assert.equal(subpaths(d).length, 1, "one unbroken segment")
  assert.match(d, /A3\.5 3\.5 0 0 1 4 0\.5L/, "round the last corner to the start point, and on along the top edge")
})

test("a circle's lap starts at twelve o'clock, where the rings round a badge start theirs", () => {
  const circle: LapShape = { x: 2.625, y: 2.625, width: 10.75, height: 10.75, r: 5.375 }
  assert.deepEqual(start(lapSegment(circle, 0)), [8, 2.625])
})

test("the strip holds every frame, each a frame's width to the right and a lap's share further on", () => {
  const d = lapStripPath(BOX, 15)
  const frames = subpaths(d).map((s) => `M${s}`)
  assert.equal(frames.length, LAP_FRAMES)
  for (const k of [1, 17, LAP_FRAMES - 1]) {
    const [x, y] = start(frames[k])
    const [x0, y0] = start(lapSegment(BOX, (k * 50) / LAP_FRAMES))
    assert.ok(Math.abs(x - (x0 + 15 * k)) < 0.002 && Math.abs(y - y0) < 0.002, `frame ${k}`)
  }
})
