import { test } from "node:test"
import assert from "node:assert/strict"
import { pressCounts, pressStart, STEADY_SETTLE_MS } from "./steadyPress.ts"

// The rule behind every guarded control (the phone's approval bar and sheet); the e2e drives the races
// themselves in a browser (components/phoneApprovals.e2e.test.ts).

test("a press counts only once its target had been steady for the settle time when it began", () => {
  const steadySince = 10_000
  assert.equal(pressCounts({ pressAt: steadySince + STEADY_SETTLE_MS, steadySince }), true)
  assert.equal(pressCounts({ pressAt: steadySince + STEADY_SETTLE_MS - 1, steadySince }), false)
  // Began on what was there before: the target changed under a press already on its way.
  assert.equal(pressCounts({ pressAt: steadySince - 50, steadySince }), false)
})

test("a press begins at its pointerdown, or when it fires if no pointer started it", () => {
  const now = 20_000
  assert.equal(pressStart({ detail: 1 }, now, now - 120), now - 120, "a tap began when the finger went down")
  assert.equal(pressStart({ detail: 0 }, now, now - 120), now, "Enter or Space on a focused button began now")
  assert.equal(pressStart({ detail: 1 }, now, now - 5_000), now, "no recent pointerdown: began now")
})
