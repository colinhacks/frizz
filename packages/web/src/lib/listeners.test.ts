import assert from "node:assert/strict"
import test from "node:test"
import { createListeners } from "./listeners.ts"

test("a listener that subscribes again from its own callback is told once per change", () => {
  const listeners = createListeners()
  let told = 0
  const listen = () => {
    const stop = listeners.subscribe(() => {
      if (++told > 10) throw new Error("told without end")
      stop()
      listen()
    })
  }
  listen()
  listeners.notify()
  assert.equal(told, 1)
  listeners.notify()
  assert.equal(told, 2, "the listener it added is told the next change")
  assert.equal(listeners.size, 1)
})

test("a listener removed while a change is being told is not told it", () => {
  const listeners = createListeners()
  const told: string[] = []
  let stopSecond = () => {}
  listeners.subscribe(() => {
    told.push("first")
    stopSecond()
  })
  stopSecond = listeners.subscribe(() => told.push("second"))
  listeners.notify()
  assert.deepEqual(told, ["first"])
})
