import { test } from "node:test"
import assert from "node:assert/strict"
import { auroraAtRest, auroraSettled, COPY_LAYER, copyProgress, DRIFT_EASE_S, DRIFT_HOLD_S, driftSpeed, hexRgb, LAYERS, stepAurora, stepSpring, type AuroraState, type Spring } from "./queueAurora.ts"

const FRAME = 1 / 60

function run(s: Spring, target: number, frames: number, trace: number[] = []): Spring {
  for (let i = 0; i < frames; i++) {
    s = stepSpring(s, target, FRAME)
    trace.push(s.level)
  }
  return s
}

test("the spring rises to rest without overshooting, and falls back the same way", () => {
  const trace: number[] = []
  const up = run({ level: 0, velocity: 0 }, 1, 120, trace)
  assert.deepEqual(up, { level: 1, velocity: 0 })
  assert.ok(Math.max(...trace) <= 1, "critically damped: never past the target")
  const down = run(up, 0, 120)
  assert.deepEqual(down, { level: 0, velocity: 0 })
})

test("an ask landing mid-entrance turns the level around from where it is, without a jump", () => {
  const trace: number[] = []
  const mid = run({ level: 0, velocity: 0 }, 1, 20, trace)
  assert.ok(mid.level > 0.2 && mid.level < 0.9, `mid-entrance: ${mid.level}`)
  run(mid, 0, 120, trace)
  const steps = trace.slice(1).map((v, i) => Math.abs(v - trace[i]!))
  assert.ok(Math.max(...steps) < 0.05, `largest frame-to-frame step ${Math.max(...steps)}`)
  const peak = trace.indexOf(Math.max(...trace))
  assert.ok(peak >= 19, "keeps its momentum for a moment rather than reversing on the spot")
  assert.equal(trace.at(-1), 0)
})

function runAurora(s: AuroraState, target: number, frames: number, trace: number[][] = []): AuroraState {
  for (let i = 0; i < frames; i++) {
    s = stepAurora(s, target, FRAME)
    trace.push(s.layers.map((l) => l.level))
  }
  return s
}

/** The first frame each layer moves off where it started. */
function firstMoves(trace: number[][], from: number): number[] {
  return trace[0]!.map((_, i) => trace.findIndex((frame) => Math.abs(frame[i]! - from) > 0.001))
}

test("the layers rise back to front, the words last, and leave in the opposite order", () => {
  const up: number[][] = []
  const shown = runAurora(auroraAtRest(), 1, 180, up)
  assert.ok(auroraSettled(shown), "at rest within 3s")
  const rising = firstMoves(up, 0)
  for (let i = 1; i < LAYERS; i++) assert.ok(rising[i]! > rising[i - 1]!, `layer ${i} starts after layer ${i - 1}: ${rising}`)
  assert.equal(rising[COPY_LAYER], Math.max(...rising))

  const down: number[][] = []
  const gone = runAurora(shown, 0, 120, down)
  assert.ok(auroraSettled(gone) && gone.layers.every((l) => l.level === 0), "gone within 2s")
  const falling = firstMoves(down, 1)
  assert.equal(falling[COPY_LAYER], 0, "the words leave on the first frame")
  assert.ok(falling[0]! > falling[1]! && falling[1]! > falling[2]!, `front ribbon first: ${falling}`)
})

test("a queue that refills mid-entrance turns each layer around where it is, without a jump", () => {
  const trace: number[][] = []
  const mid = runAurora(auroraAtRest(), 1, 25, trace)
  runAurora(mid, 0, 120, trace)
  for (let i = 0; i < LAYERS; i++) {
    const steps = trace.slice(1).map((frame, f) => Math.abs(frame[i]! - trace[f]![i]!))
    assert.ok(Math.max(...steps) < 0.05, `layer ${i}: largest frame-to-frame step ${Math.max(...steps)}`)
    assert.equal(trace.at(-1)![i], 0)
  }
})

test("the words arrive over their own layer's rise", () => {
  assert.equal(copyProgress(0), 0)
  assert.equal(copyProgress(1), 1)
  assert.ok(copyProgress(0.5) > 0 && copyProgress(0.5) < 1)
})

test("the drift slows to a stop after the sky has risen, so the loop can sleep on a still frame", () => {
  assert.equal(driftSpeed(0), 1)
  assert.equal(driftSpeed(DRIFT_HOLD_S), 1)
  const mid = driftSpeed(DRIFT_HOLD_S + DRIFT_EASE_S / 2)
  assert.ok(mid > 0 && mid < 1, `easing: ${mid}`)
  assert.equal(driftSpeed(DRIFT_HOLD_S + DRIFT_EASE_S), 0)
})

test("the ribbon colors parse from the canvas's normalized #rrggbb", () => {
  assert.deepEqual(hexRgb("#3ddc97"), [61, 220, 151])
  assert.equal(hexRgb("rgba(0, 0, 0, 0)"), null)
})
