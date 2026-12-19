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
  const running: { name: string; finish: () => void; effect: unknown; playState: string; startTime: number | null }[] = []
  const timeline = { currentTime: 1000 }
  const finished: string[] = []
  globals.window = { addEventListener: (_: string, fn: (event: unknown) => void) => listeners.push(fn) }
  globals.document = { timeline, getAnimations: () => [...running] }
  globals.requestAnimationFrame = (fn: () => void) => frames.push(fn)
  return {
    finished,
    animate(name: string, endTime = 300) {
      const animation = { name, playState: "running", startTime: null as number | null, effect: { getComputedTiming: () => ({ endTime }) }, finish: () => {
        if (!Number.isFinite(endTime)) throw new Error("InvalidStateError")
        finished.push(name)
        running.splice(running.indexOf(animation), 1)
      } }
      running.push(animation)
    },
    pop: (hasUAVisualTransition: boolean) => { for (const fn of listeners) fn({ hasUAVisualTransition }) },
    // A frame moves the clock on, runs what asked for it, and then starts what is waiting to.
    frame: () => {
      timeline.currentTime += 16
      const due = frames
      frames = []
      for (const fn of due) fn()
      for (const animation of running) animation.startTime ??= timeline.currentTime
    },
    restore: () => Object.assign(globals, previous),
  }
}

test("motion a swiped Back sets off is finished before it paints, and nothing else is", () => {
  const page = fakePage()
  try {
    skipMotionAfterSwipeBack()
    page.animate("already moving")
    page.frame()
    page.frame()
    // The router's listener runs ahead of this one, so a thread's drawer is leaving before it hears of the pop.
    page.animate("drawer leaving")
    page.pop(true)
    page.animate("sheet leaving")
    page.animate("spinner", Number.POSITIVE_INFINITY)
    page.frame()
    assert.deepEqual(page.finished, ["drawer leaving", "sheet leaving"])
    page.animate("started by an effect a frame later")
    page.frame()
    assert.deepEqual(page.finished, ["drawer leaving", "sheet leaving", "started by an effect a frame later"])
    page.frame()
    page.animate("the next tap's")
    page.frame()
    assert.equal(page.finished.length, 3, "a few frames on, motion is the page's own again")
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
