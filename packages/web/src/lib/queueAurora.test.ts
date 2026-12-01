import { test } from "node:test"
import assert from "node:assert/strict"
import { copyOpacity, stepSpring, type Spring } from "./queueAurora.ts"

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

test("the words show only near the top of the curve", () => {
  assert.equal(copyOpacity(0), 0)
  assert.equal(copyOpacity(0.5), 0)
  assert.equal(copyOpacity(1), 1)
  assert.ok(copyOpacity(0.75) > 0 && copyOpacity(0.75) < 1)
})
