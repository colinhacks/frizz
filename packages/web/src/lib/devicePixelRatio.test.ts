import assert from "node:assert/strict"
import test from "node:test"
import { subscribeDevicePixelRatio } from "./devicePixelRatio.ts"
import { resetMediaQueriesForTest } from "./mediaQuery.ts"

// A window whose media queries can be told their answer changed, as one is when the window moves to
// another display or the page is zoomed. A headless browser's emulated ratio fires no such change.
function fakeWindow(ratio: number) {
  const handlers = new Map<string, Set<() => void>>()
  const win = {
    devicePixelRatio: ratio,
    matchMedia: (query: string) => {
      const set = handlers.get(query) ?? new Set<() => void>()
      handlers.set(query, set)
      return { matches: true, addEventListener: (_: string, handler: () => void) => set.add(handler), removeEventListener: (_: string, handler: () => void) => set.delete(handler) }
    },
  }
  const change = (query: string) => [...(handlers.get(query) ?? [])].forEach((handler) => handler())
  return { win, change }
}

function withWindow(win: object, run: () => void) {
  const previous = globalThis.window
  resetMediaQueriesForTest()
  globalThis.window = win as unknown as Window & typeof globalThis
  try {
    run()
  } finally {
    globalThis.window = previous
    resetMediaQueriesForTest()
  }
}

test("a ratio change notifies once and re-arms at the new ratio, until unsubscribed", () => {
  const { win, change } = fakeWindow(1)
  withWindow(win, () => {
    let changes = 0
    const stop = subscribeDevicePixelRatio(() => changes++)
    win.devicePixelRatio = 2
    change("(resolution: 1dppx)")
    assert.equal(changes, 1)
    change("(resolution: 1dppx)")
    assert.equal(changes, 1, "the old ratio's query no longer reaches it")
    win.devicePixelRatio = 1.5
    change("(resolution: 2dppx)")
    assert.equal(changes, 2)
    stop()
    change("(resolution: 1.5dppx)")
    assert.equal(changes, 2, "nothing after unsubscribing")
  })
})

// A window dragged to another display and back, twice. The browser tells every query whose answer
// moved, oldest query first (HTML's "evaluate media queries and report changes"), so on the way back the
// ratio it left answers again after the one it is leaving has re-armed onto it. Until 2026-12-03 that
// re-armed listener, notified from inside its own query's dispatch, re-armed onto the same query again,
// and every page on the board spun at 100% CPU with nothing drawn (frizz-server 0.15.67 to 0.15.70).
test("a window returning to a ratio it showed before notifies once per change", () => {
  const { win, change } = fakeWindow(1)
  withWindow(win, () => {
    let changes = 0
    subscribeDevicePixelRatio(() => {
      if (++changes > 10) throw new Error("notified without end")
    })
    const move = (ratio: number, ...answered: string[]) => {
      win.devicePixelRatio = ratio
      for (const query of answered) change(query)
    }
    move(2, "(resolution: 1dppx)")
    move(1, "(resolution: 1dppx)", "(resolution: 2dppx)")
    move(2, "(resolution: 1dppx)", "(resolution: 2dppx)")
    move(1, "(resolution: 1dppx)", "(resolution: 2dppx)")
    assert.equal(changes, 4)
  })
})

test("with no matchMedia, subscribing neither throws nor notifies", () => {
  withWindow({ devicePixelRatio: 2 }, () => {
    const stop = subscribeDevicePixelRatio(() => assert.fail("nothing can report a change"))
    stop()
  })
})
