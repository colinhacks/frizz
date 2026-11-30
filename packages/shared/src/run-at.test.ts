import assert from "node:assert/strict"
import test from "node:test"
import { runAt } from "./run-at.ts"

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test("a timer that wakes before the clock reads the instant re-arms, and runs once when it does", async () => {
  // The clock lags the timer for its first reads: the early wake every caller of runAt was written for.
  const at = 1_000
  let reads = 0
  const now = () => (++reads <= 3 ? at - 1 : at)
  const seen: number[] = []
  runAt(at, () => seen.push(now()), now)
  await sleep(30)
  assert.equal(seen.length, 1, "fn runs once")
  assert.ok(seen[0]! >= at, "and only once the clock has reached the instant")
  assert.ok(reads > 3, "the early wakes asked the clock again")
})

test("on the real clock, the callback never sees a wall time before its instant", async () => {
  const runs = await Promise.all(Array.from({ length: 200 }, (_, i) => new Promise<number>((resolve) => {
    const due = Date.now() + 5 + (i % 15)
    runAt(due, () => resolve(Date.now() - due))
  })))
  assert.ok(runs.every((late) => late >= 0), `ran early by ${Math.min(...runs)}ms`)
})

test("an instant already past runs at once", async () => {
  let ran = 0
  runAt(Date.now() - 5_000, () => ran++)
  await sleep(10)
  assert.equal(ran, 1)
})

test("a cancel stops it before the first wake and between re-arms", async () => {
  let ran = 0
  const cancel = runAt(Date.now() + 20, () => ran++)
  cancel()
  // A clock that never reaches the instant keeps it re-arming; the cancel lands between two of those.
  let reads = 0
  const stuck = runAt(10, () => ran++, () => { reads++; return 0 })
  await sleep(15)
  assert.ok(reads > 1, "it was re-arming")
  stuck()
  const at = reads
  await sleep(15)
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
