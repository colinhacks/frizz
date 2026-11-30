import assert from "node:assert/strict"
import { test } from "node:test"
import { setTimeoutAt, type TimeoutAtClock } from "./timeout-at.ts"

// A clock whose timers fire when told to, at whatever wall time the test has set — so a timer can be made
// to fire EARLY, which a real loop does only now and then.
function fakeClock(start: number) {
  let wall = start
  const pending: { fn: () => void; ms: number }[] = []
  const clock: TimeoutAtClock = {
    now: () => wall,
    setTimer: (fn, ms) => { const t = { fn, ms }; pending.push(t); return t },
    clearTimer: (t) => { const i = pending.indexOf(t as never); if (i >= 0) pending.splice(i, 1) },
  }
  return {
    clock,
    pending,
    setWall: (ms: number) => { wall = ms },
    fireNext: () => { const t = pending.shift(); assert.ok(t, "a timer is armed"); t.fn() },
  }
}

test("a timer that fires before its instant re-arms for what is left, and runs once the instant has passed", () => {
  const c = fakeClock(1_000)
  let ran = 0
  setTimeoutAt(2_500, () => ran++, c.clock)
  assert.equal(c.pending[0]?.ms, 1_500)

  c.setWall(2_499) // the loop's clock is a millisecond ahead of the wall's
  c.fireNext()
  assert.equal(ran, 0, "nothing runs before the instant")
  assert.equal(c.pending.length, 1, "and a timer is left to try again")
  assert.equal(c.pending[0]?.ms, 1)

  c.setWall(2_500)
  c.fireNext()
  assert.equal(ran, 1)
  assert.equal(c.pending.length, 0, "and it runs once")
})

test("a timer that fires on time or late runs at once", () => {
  for (const wall of [2_500, 9_000]) {
    const c = fakeClock(1_000)
    let ran = 0
    setTimeoutAt(2_500, () => ran++, c.clock)
    c.setWall(wall)
    c.fireNext()
    assert.equal(ran, 1)
    assert.equal(c.pending.length, 0)
  }
})

test("an instant already past still waits for the next turn of the loop", () => {
  const c = fakeClock(5_000)
  let ran = 0
  setTimeoutAt(1_000, () => ran++, c.clock)
  assert.equal(ran, 0)
  assert.equal(c.pending[0]?.ms, 1)
  c.fireNext()
  assert.equal(ran, 1)
})

test("cancel stops it, including after an early fire has re-armed it", () => {
  const c = fakeClock(1_000)
  let ran = 0
  const t = setTimeoutAt(2_500, () => ran++, c.clock)
  c.setWall(2_400)
  c.fireNext()
  t.cancel()
  assert.equal(c.pending.length, 0, "the re-armed timer is cleared")
  assert.equal(ran, 0)
})

test("on the real clock, the callback never sees a wall time before its instant", async () => {
  const runs = await Promise.all(Array.from({ length: 200 }, (_, i) => new Promise<number>((resolve) => {
    const due = Date.now() + 5 + (i % 15)
    setTimeoutAt(due, () => resolve(Date.now() - due))
  })))
  assert.ok(runs.every((late) => late >= 0), `ran early by ${Math.min(...runs)}ms`)
})
