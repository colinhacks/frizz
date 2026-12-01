import { test } from "node:test"
import assert from "node:assert/strict"
import { afterBack, stepOffStaleLayerEntries } from "./backDismiss.ts"

// A history whose entries are just states, with a real popstate dispatch on every move, and the Navigation
// API beside it unless `navigation` is false (Safari before 26.2). Enough to watch the walk off a stale
// layer entry; live layers and the browser half are mobileThreadBack.e2e.test.ts.
function fakeHistory(entries: unknown[], { at = entries.length - 1, navigation = true } = {}) {
  const globals = globalThis as typeof globalThis & { history?: History; window?: Window }
  const previous = { history: globals.history, window: globals.window }
  let index = at
  const listeners = { popstate: new Set<(event: unknown) => void>(), currententrychange: new Set<(event: unknown) => void>() }
  const on = (type: string, fn: () => void) => listeners[type as keyof typeof listeners]?.add(fn)
  const moves: string[] = []
  const move = (by: number, name: string) => {
    moves.push(name)
    // Async, as in a browser: the pop lands a task later.
    setTimeout(() => {
      const from = { index }
      const to = Math.min(entries.length - 1, Math.max(0, index + by))
      if (to === index) return
      index = to
      for (const fn of [...listeners.currententrychange]) fn({ navigationType: "traverse", from })
      for (const fn of [...listeners.popstate]) fn({})
    }, 0)
  }
  globals.window = {
    addEventListener: on,
    removeEventListener: (type: string, fn: () => void) => listeners[type as keyof typeof listeners]?.delete(fn),
    ...(navigation ? { navigation: { addEventListener: on, get canGoForward() { return index < entries.length - 1 }, get currentEntry() { return { index } } } } : {}),
  } as unknown as typeof window
  globals.history = { get state() { return entries[index] }, back: () => move(-1, "back"), forward: () => move(1, "forward") } as unknown as History
  return {
    get index() { return index },
    moves,
    restore: () => Object.assign(globals, previous),
  }
}

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 0)) }
const router = (idx: number) => ({ usr: null, key: `k${idx}`, idx })
const layer = (idx: number, frizzLayer: number) => ({ ...router(idx), frizzLayer })

test("a document that boots on a stale layer entry steps off it, and off every stale one under it", async () => {
  // board, thread, then two layers a previous document pushed (a reader over a reader).
  const h = fakeHistory([router(0), router(1), layer(1, 5), layer(1, 6)])
  try {
    stepOffStaleLayerEntries()
    await settle()
    assert.equal(h.index, 1, "lands on the router's own thread entry")
    assert.deepEqual(h.moves, ["back", "back"])
  } finally {
    h.restore()
  }
})

test("a document that boots on the router's own entry does nothing", async () => {
  const h = fakeHistory([router(0), router(1)])
  try {
    stepOffStaleLayerEntries()
    await settle()
    assert.equal(h.index, 1)
    assert.deepEqual(h.moves, [])
  } finally {
    h.restore()
  }
})

// board, thread A, two layers left behind over it, and thread B that a link in the top one opened.
const leftBehind = [router(0), router(1), layer(1, 5), layer(1, 6), router(2)]

test("Back goes past the entries a layer left behind, and Forward goes past them again", async () => {
  const h = fakeHistory(leftBehind)
  try {
    stepOffStaleLayerEntries()
    history.back()
    await settle()
    assert.equal(h.index, 1, "Back from B lands on A itself")
    history.forward()
    await settle()
    assert.equal(h.index, 4, "Forward from A lands on B")
  } finally {
    h.restore()
  }
})

test("Forward with nothing past a stale entry stays on the page under it", async () => {
  const h = fakeHistory([router(0), router(1), layer(1, 5), layer(1, 6)], { at: 1 })
  try {
    stepOffStaleLayerEntries()
    history.forward()
    await settle()
    assert.equal(h.index, 1)
    assert.deepEqual(h.moves, ["forward", "forward", "back", "back"])
  } finally {
    h.restore()
  }
})

test("without the Navigation API Back still gets past, and Forward returns to the page", async () => {
  const h = fakeHistory(leftBehind, { navigation: false })
  try {
    stepOffStaleLayerEntries()
    history.back()
    await settle()
    assert.equal(h.index, 1)
    history.forward()
    await settle()
    assert.equal(h.index, 1)
  } finally {
    h.restore()
  }
})

test("afterBack waits for the entry the Back ends on, and runs once", async () => {
  const h = fakeHistory(leftBehind)
  try {
    stepOffStaleLayerEntries()
    const landed: number[] = []
    afterBack(() => landed.push(h.index))
    history.back()
    await settle()
    history.back()
    await settle()
    assert.deepEqual(landed, [1])
    assert.equal(h.index, 0)
  } finally {
    h.restore()
  }
})
