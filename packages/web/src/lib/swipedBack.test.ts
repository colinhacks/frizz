import { test } from "node:test"
import assert from "node:assert/strict"
import { skipMotionAfterSwipeBack } from "./swipedBack.ts"

// The real thing is Safari's edge swipe, which no headless browser has: a pop it flags, and the page's frames
// after it. What each layer does with it is phoneSettingsBack.e2e.test.ts.
function fakePage() {
  const globals = globalThis as Record<string, unknown>
  const previous = { window: globals.window, document: globals.document, requestAnimationFrame: globals.requestAnimationFrame }
  const listeners: ((event: unknown) => void)[] = []
  let frames: (() => void)[] = []
  const running: { name: string; finish: () => void; effect: unknown }[] = []
  const finished: string[] = []
  globals.window = { addEventListener: (_: string, fn: (event: unknown) => void) => listeners.push(fn) }
  globals.document = { getAnimations: () => [...running] }
  globals.requestAnimationFrame = (fn: () => void) => frames.push(fn)
  return {
    finished,
    animate(name: string, endTime = 300) {
      const animation = { name, effect: { getComputedTiming: () => ({ endTime }) }, finish: () => {
        if (!Number.isFinite(endTime)) throw new Error("InvalidStateError")
        finished.push(name)
        running.splice(running.indexOf(animation), 1)
      } }
      running.push(animation)
    },
    pop: (hasUAVisualTransition: boolean) => { for (const fn of listeners) fn({ hasUAVisualTransition }) },
    frame: () => { const due = frames; frames = []; for (const fn of due) fn() },
    restore: () => Object.assign(globals, previous),
  }
}

test("motion a swiped Back sets off is finished before it paints, and nothing else is", () => {
  const page = fakePage()
  try {
    skipMotionAfterSwipeBack()
    page.animate("already moving")
    page.pop(true)
    page.animate("sheet leaving")
    page.animate("spinner", Number.POSITIVE_INFINITY)
    page.frame()
    assert.deepEqual(page.finished, ["sheet leaving"])
    page.animate("started by an effect a frame later")
    page.frame()
    assert.deepEqual(page.finished, ["sheet leaving", "started by an effect a frame later"])
    page.frame()
    page.animate("the next tap's")
    page.frame()
    assert.equal(page.finished.length, 2, "a few frames on, motion is the page's own again")
  } finally {
    page.restore()
  }
})

test("a Back the browser did not animate keeps its motion", () => {
  const page = fakePage()
  try {
    skipMotionAfterSwipeBack()
    page.pop(false)
    page.animate("sheet leaving")
    page.frame()
    assert.deepEqual(page.finished, [])
  } finally {
    page.restore()
  }
})
