import assert from "node:assert/strict"
import test from "node:test"
import { GLIDE_MS, cubicBezier, glideAt } from "./glide.ts"

test("the glide's curve matches CSS's cubic-bezier at its ends and its known points", () => {
  const linear = cubicBezier(0, 0, 1, 1)
  for (const x of [0, 0.25, 0.5, 0.75, 1]) assert.ok(Math.abs(linear(x) - x) < 1e-4, `linear at ${x}`)
  // CSS `ease` (0.25, 0.1, 0.25, 1) is 0.8024 halfway, the value browsers resolve.
  assert.ok(Math.abs(cubicBezier(0.25, 0.1, 0.25, 1)(0.5) - 0.8024) < 1e-3)
  const sheet = cubicBezier(0.32, 0.72, 0, 1)
  assert.equal(sheet(-1), 0)
  assert.equal(sheet(2), 1)
})

test("a glide starts where the reading stood, ends on the new one, and never passes it", () => {
  assert.equal(glideAt(71, 54, 0), 71)
  assert.equal(glideAt(71, 54, GLIDE_MS), 54)
  let last = 71
  for (let t = 0; t <= GLIDE_MS; t += 10) {
    const v = glideAt(71, 54, t)
    assert.ok(v <= last && v >= 54, `${v} at ${t}ms`)
    last = v
  }
  // A refill rises the same way.
  assert.equal(glideAt(6, 100, GLIDE_MS), 100)
  assert.ok(glideAt(6, 100, GLIDE_MS / 2) > 53)
})
