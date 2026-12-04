import assert from "node:assert/strict"
import test from "node:test"
import { getThemePresetSnapshot, initThemePreset, setThemePreset, subscribeThemePreset, THEME_PRESET_CACHE_KEY, THEME_PRESET_STORAGE_KEY } from "./themePreset.ts"
import { initTheme } from "./theme.ts"
import sunset from "./themePresets/sunset.ts"
import contrast from "./themePresets/contrast.ts"

// A document with just enough DOM for the preset runtime: a head that holds <style> elements, the
// theme-color meta, and the root the theme runtime writes to.
function fakePage(store: Map<string, string>) {
  const styles: { id: string; textContent: string; remove(): void }[] = []
  const meta = { content: "", setAttribute(_: string, value: string) { this.content = value } }
  const events = new Map<string, (event: unknown) => void>()
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  }
  const document = {
    documentElement: { dataset: {} as Record<string, string>, style: {} as Record<string, string> },
    querySelector: () => meta,
    getElementById: (id: string) => styles.find((s) => s.id === id) ?? null,
    createElement: () => {
      const el = { id: "", textContent: "", remove: () => { styles.splice(styles.indexOf(el), 1) } }
      return el
    },
    head: { append: (el: (typeof styles)[number]) => void styles.push(el) },
  }
  const window = {
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    addEventListener: (name: string, fn: (event: unknown) => void) => void events.set(name, fn),
    removeEventListener: (name: string) => void events.delete(name),
    requestIdleCallback: (run: () => void) => { run(); return 0 },
  }
  return { styles, meta, events, storage, document, window }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

test("a preset is painted, cached, synced across tabs and cleared back to the default", async () => {
  const keys = ["window", "document", "localStorage"] as const
  const previous = keys.map((key) => Object.getOwnPropertyDescriptor(globalThis, key))
  const store = new Map<string, string>([["frizz-theme", "dark"], [THEME_PRESET_STORAGE_KEY, "retired-palette"]])
  const page = fakePage(store)
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: page.window },
    document: { configurable: true, value: page.document },
    localStorage: { configurable: true, value: page.storage },
  })
  const disposers: (() => void)[] = []
  let notified = 0
  const unsubscribe = subscribeThemePreset(() => notified++)
  try {
    disposers.push(initTheme()!)
    disposers.push(initThemePreset()!)
    await settle()
    // An id this build does not know is dropped, not kept half-applied.
    assert.equal(store.has(THEME_PRESET_STORAGE_KEY), false)
    assert.deepEqual(getThemePresetSnapshot(), { selected: "default", applied: "default" })
    assert.equal(page.meta.content, "#0d0e10")

    setThemePreset("sunset")
    assert.equal(getThemePresetSnapshot().selected, "sunset", "the control answers the click at once")
    await settle()
    assert.deepEqual(getThemePresetSnapshot(), { selected: "sunset", applied: "sunset" })
    assert.equal(page.styles.length, 1)
    assert.equal(page.styles[0]!.textContent, sunset.css)
    assert.equal(page.meta.content, sunset.canvas.dark, "theme-color follows the preset's canvas")
    assert.equal(store.get(THEME_PRESET_STORAGE_KEY), "sunset")
    assert.deepEqual(JSON.parse(store.get(THEME_PRESET_CACHE_KEY)!), { id: "sunset", css: sunset.css, canvas: sunset.canvas })

    // Another tab chose high contrast: it wrote the storage, this tab only follows.
    store.set(THEME_PRESET_STORAGE_KEY, "contrast")
    page.events.get("storage")!({ key: THEME_PRESET_STORAGE_KEY, newValue: "contrast", storageArea: page.storage })
    await settle()
    assert.deepEqual(getThemePresetSnapshot(), { selected: "contrast", applied: "contrast" })
    assert.equal(page.styles.length, 1)
    assert.equal(page.styles[0]!.textContent, contrast.css)

    setThemePreset("default")
    await settle()
    assert.deepEqual(getThemePresetSnapshot(), { selected: "default", applied: "default" })
    assert.equal(page.styles.length, 0)
    assert.equal(page.meta.content, "#0d0e10")
    assert.equal(store.has(THEME_PRESET_STORAGE_KEY), false)
    assert.equal(store.has(THEME_PRESET_CACHE_KEY), false)
    assert.ok(notified >= 4)
  } finally {
    unsubscribe()
    for (const dispose of disposers) dispose()
    keys.forEach((key, i) => { if (previous[i]) Object.defineProperty(globalThis, key, previous[i]!); else Reflect.deleteProperty(globalThis, key) })
  }
})
