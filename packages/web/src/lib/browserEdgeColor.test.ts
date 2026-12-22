import assert from "node:assert/strict"
import test from "node:test"
import { setThemeCanvas, setThemePreference, initTheme } from "./theme.ts"

type Strip = { style: Record<string, string>; setAttribute(): void; remove(): void }

test("a change of the page's color shows the browser one strip per edge in it, for two frames", () => {
  const onPage: Strip[] = []
  let frames: (() => void)[] = []
  const nextFrame = () => {
    const due = frames
    frames = []
    for (const run of due) run?.()
  }
  const globals = {
    document: {
      documentElement: { dataset: {}, style: {} },
      querySelector: () => null,
      createElement: (): Strip => {
        const strip: Strip = { style: {}, setAttribute() {}, remove: () => void onPage.splice(onPage.indexOf(strip), 1) }
        return strip
      },
      body: { append: (...strips: Strip[]) => void onPage.push(...strips) },
    },
    window: { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {} },
    localStorage: { getItem: () => "light", setItem() {} },
    requestAnimationFrame: (run: () => void) => frames.push(run),
    cancelAnimationFrame: (id: number) => void delete frames[id - 1],
  }
  const before = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  const shown = () => onPage.map((strip) => ["top" in strip.style ? "top" : "bottom", strip.style.background])
  const dispose = initTheme()
  try {
    assert.deepEqual(shown(), [], "the page boots in its color, with nothing to correct")
    setThemePreference("dark")
    assert.deepEqual(shown(), [["top", "#0d0e10"], ["bottom", "#0d0e10"]])
    // Switched back before the browser looked: only the last color is left to read.
    setThemePreference("light")
    assert.deepEqual(shown(), [["top", "#f7f7f7"], ["bottom", "#f7f7f7"]])
    nextFrame()
    assert.equal(onPage.length, 2)
    nextFrame()
    assert.equal(onPage.length, 0)
    // The same color again asks nothing; a palette's own canvas does.
    setThemePreference("system")
    assert.equal(onPage.length, 0)
    setThemeCanvas({ dark: "#101010", light: "#fefefe" })
    assert.deepEqual(shown(), [["top", "#fefefe"], ["bottom", "#fefefe"]])
  } finally {
    setThemeCanvas(null)
    dispose?.()
    for (const [key, descriptor] of before) descriptor ? Object.defineProperty(globalThis, key, descriptor) : Reflect.deleteProperty(globalThis, key)
  }
})
