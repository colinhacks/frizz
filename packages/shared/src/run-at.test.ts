import assert from "node:assert/strict"
import test from "node:test"
import { runAt } from "./run-at.ts"

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Each test waits for the event it asserts on, never for a fixed time: on a loaded machine a 30ms sleep
// ended before three 1ms re-arms had run. A fixed sleep is only used where it can make a test pass
// wrongly, never fail wrongly (a callback that must NOT run has had at least that long to).

test("a timer that wakes before the clock reads the instant re-arms, and runs once when it does", { timeout: 5_000 }, async () => {
  // The clock lags the timer for its first reads: the early wake every caller of runAt was written for.
  const at = 1_000
  let reads = 0
  const now = () => (++reads <= 3 ? at - 1 : at)
  let runs = 0
  const seen = await new Promise<number>((resolve) => runAt(at, () => { runs++; resolve(now()) }, now))
  assert.ok(seen >= at, "it ran only once the clock had reached the instant")
  assert.ok(reads > 3, "the early wakes asked the clock again")
  await sleep(10)
  assert.equal(runs, 1, "and it ran once")
})

test("on the real clock, the callback never sees a wall time before its instant", { timeout: 5_000 }, async () => {
  const runs = await Promise.all(Array.from({ length: 200 }, (_, i) => new Promise<number>((resolve) => {
    const due = Date.now() + 5 + (i % 15)
    runAt(due, () => resolve(Date.now() - due))
  })))
  assert.ok(runs.every((late) => late >= 0), `ran early by ${Math.min(...runs)}ms`)
})

test("an instant already past runs on the next wake", { timeout: 5_000 }, async () => {
  await new Promise<void>((resolve) => runAt(Date.now() - 5_000, resolve))
})

test("a cancel stops it before the first wake and between re-arms", { timeout: 5_000 }, async () => {
  let ran = 0
  const cancel = runAt(Date.now() + 20, () => ran++)
  cancel()
  // A clock that never reaches the instant keeps it re-arming; the cancel lands between two of those.
  let reads = 0
  let rearmed!: () => void
  const secondWake = new Promise<void>((resolve) => { rearmed = resolve })
  const stuck = runAt(10, () => ran++, () => { if (++reads === 3) rearmed(); return 0 })
  await secondWake
  stuck()
  const at = reads
  await sleep(30)
  assert.equal(ran, 0)
  assert.ok(reads <= at + 1, "no wake after the cancel asks the clock again")
})

test("an instant past the longest timer delay re-arms rather than firing at once", async () => {
  let ran = 0
  const cancel = runAt(Date.now() + 3_000_000_000, () => ran++)
  await sleep(10)
  cancel()
  assert.equal(ran, 0)
})
