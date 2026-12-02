import { test } from "node:test"
import assert from "node:assert/strict"
import { createLoaderClock, HANDOFF_MS, loaderClockFor } from "./loaderClock.ts"

test("a loader with none before it starts its wait from nothing", () => {
  const clock = createLoaderClock()
  assert.equal(clock.elapsed(1000), 0)
  clock.enter(1000)
  assert.equal(clock.elapsed(1250), 250)
})

test("a loader that takes over in the same commit continues the wait", () => {
  const clock = createLoaderClock()
  clock.enter(1000)
  // React renders the next loader, and runs its effect, before the previous one's cleanup.
  assert.equal(clock.elapsed(1600), 600)
  clock.enter(1600)
  clock.leave(1600)
  assert.equal(clock.elapsed(2400), 1400)
})

test("a loader that follows a short gap continues the wait, and one after a longer gap starts a new one", () => {
  const clock = createLoaderClock()
  clock.enter(1000)
  clock.leave(1500)
  assert.equal(clock.elapsed(1500 + HANDOFF_MS), 700)
  clock.enter(1500 + HANDOFF_MS)
  clock.leave(2000)
  const later = 2000 + HANDOFF_MS + 1
  assert.equal(clock.elapsed(later), 0)
  clock.enter(later)
  assert.equal(clock.elapsed(later + 50), 50)
})

test("an effect that runs twice (strict mode) does not hold the wait open", () => {
  const clock = createLoaderClock()
  clock.enter(0)
  clock.leave(0)
  clock.enter(0)
  clock.leave(100)
  assert.equal(clock.elapsed(100 + HANDOFF_MS + 1), 0)
})

test("the wait lasts while any loader is still on screen", () => {
  const clock = createLoaderClock()
  clock.enter(0)
  clock.enter(100)
  clock.leave(5000)
  assert.equal(clock.elapsed(9000), 9000)
})

test("a wait of one kind does not carry into another: the board's loader hands nothing to a thread's", () => {
  const board = loaderClockFor("test board")
  const thread = loaderClockFor("test thread")
  assert.equal(loaderClockFor("test board"), board)
  board.enter(0)
  assert.equal(thread.elapsed(2000), 0)
  thread.enter(2000)
  board.leave(2000)
  assert.equal(thread.elapsed(2100), 100)
})
