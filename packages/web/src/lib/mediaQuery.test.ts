import assert from "node:assert/strict"
import test from "node:test"
import { resetMediaQueriesForTest, subscribeMedia } from "./mediaQuery.ts"

// One query whose answer can be told it changed, the way a browser tells a MediaQueryList.
function withQuery(run: (change: () => void) => void) {
  const handlers = new Set<() => void>()
  const previous = globalThis.window
  resetMediaQueriesForTest()
  globalThis.window = {
    matchMedia: () => ({ matches: true, addEventListener: (_: string, handler: () => void) => handlers.add(handler) }),
  } as unknown as Window & typeof globalThis
  try {
    run(() => handlers.forEach((handler) => handler()))
  } finally {
    globalThis.window = previous
    resetMediaQueriesForTest()
  }
}

test("a listener that subscribes again from its own callback is told once per change", () => {
  withQuery((change) => {
    let told = 0
    const listen = () => {
      const stop = subscribeMedia("(q)", () => {
        if (++told > 10) throw new Error("told without end")
        stop()
        listen()
      })
    }
    listen()
    change()
    assert.equal(told, 1)
    change()
    assert.equal(told, 2, "the listener it added is told the next change")
  })
})

test("a listener removed while a change is being told is not told it", () => {
  withQuery((change) => {
    const told: string[] = []
    let stopSecond = () => {}
    subscribeMedia("(q)", () => {
      told.push("first")
      stopSecond()
    })
    stopSecond = subscribeMedia("(q)", () => told.push("second"))
    change()
    assert.deepEqual(told, ["first"])
  })
})
