// PALETTE PRESETS: an optional second axis beside System / Light / Dark (lib/theme.ts).
//
// A preset recolors the app's neutrals (and, in some, the accent) in BOTH appearances, so the
// appearance choice and the palette choice never constrain each other. "Default" is theme.css as it is:
// no override, no stylesheet, nothing fetched. This module is all of the feature the entry carries: the
// catalog the settings control draws (ids, names, three swatch colors each), the snapshot it reads, and
// the few lines that look for a stored preset at boot and find none. Everything that applies a preset
// lives in lib/themePresetRuntime.ts and each palette in lib/themePresets/<id>.ts, all reached only
// through `import()`; entryChunk.guard.test.ts fails if anything below main.tsx imports one statically.
//
// NO FLASH ON RELOAD. Choosing a preset stores its id AND its compiled stylesheet in localStorage;
// index.html's first-paint script replays that stylesheet into <style id="frizz-theme-preset"> before
// anything paints and points `theme-color` at its canvas. After boot the runtime loads the preset's module
// in an idle moment and rewrites the stored copy if this build's palette differs, so a palette changed in
// an update arrives on the reload after the one that fetched it.
import { setThemeCanvas } from "./theme.ts"

export const THEME_PRESET_STORAGE_KEY = "frizz-theme-preset"
export const THEME_PRESET_CACHE_KEY = "frizz-theme-preset-css"
export const THEME_PRESET_STYLE_ID = "frizz-theme-preset"

/** `[canvas, text, accent]` per appearance: what the settings control draws for each preset. */
type Swatch = readonly [string, string, string]
export interface ThemePresetOption {
  id: string
  label: string
  swatch: { dark: Swatch; light: Swatch }
}

// The swatches restate each module's bg, fg and accent; themePresets.guard.test.ts holds them to it.
export const THEME_PRESETS = [
  { id: "default", label: "Default", swatch: { dark: ["#0d0e10", "#e6e7e9", "#e8b923"], light: ["#f7f7f7", "#292929", "#416896"] } },
  { id: "slate", label: "Slate", swatch: { dark: ["#0c1218", "#e6eaef", "#eac93b"], light: ["#f1f5f9", "#202730", "#435295"] } },
  { id: "sand", label: "Sand", swatch: { dark: ["#120f0d", "#ebe7df", "#e8b923"], light: ["#f6f2ea", "#2f2924", "#416896"] } },
  { id: "contrast", label: "High contrast", swatch: { dark: ["#050506", "#fcfcfc", "#f8cf33"], light: ["#ffffff", "#000000", "#204c96"] } },
] as const satisfies readonly ThemePresetOption[]

export type ThemePresetId = (typeof THEME_PRESETS)[number]["id"]

export function isThemePresetId(value: unknown): value is ThemePresetId {
  return THEME_PRESETS.some((p) => p.id === value)
}

export interface ThemePresetSnapshot {
  /** What the control shows as chosen: set the moment it is clicked. */
  selected: ThemePresetId
  /** The palette the page is painted in now: set once its stylesheet is in. Readers of computed colors
   *  (Mermaid, inline visualizations) key on this one. */
  applied: ThemePresetId
}

let snapshot: ThemePresetSnapshot = { selected: "default", applied: "default" }
const listeners = new Set<() => void>()
let dispose: (() => void) | undefined

/** For lib/themePresetRuntime.ts, the one writer. */
export function publishThemePreset(next: ThemePresetSnapshot) {
  if (next.selected === snapshot.selected && next.applied === snapshot.applied) return
  snapshot = next
  for (const listener of listeners) listener()
}

export function getThemePresetSnapshot(): ThemePresetSnapshot {
  return snapshot
}

export function subscribeThemePreset(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// Not lib/lazyModule: a failed load is the runtime's to answer (it reverts the choice), and the next
// call simply asks again.
const runtime = () => import("./themePresetRuntime.ts")

export function setThemePreset(id: ThemePresetId) {
  publishThemePreset({ ...snapshot, selected: id })
  void runtime().then((r) => r.activate(id, true), () => publishThemePreset({ ...snapshot, selected: snapshot.applied }))
}

/** Adopts the preset index.html already painted, and follows another tab's choice. Call after initTheme. */
export function initThemePreset() {
  if (dispose || typeof window === "undefined") return dispose
  let stored: string | null = null
  try {
    stored = localStorage.getItem(THEME_PRESET_STORAGE_KEY)
    // The chrome's canvas now, before the runtime arrives: initTheme just pointed it at the default's.
    const cached = stored && JSON.parse(localStorage.getItem(THEME_PRESET_CACHE_KEY) ?? "null")
    if (isThemePresetId(stored) && stored !== "default" && cached?.id === stored && typeof cached.canvas?.dark === "string") {
      setThemeCanvas(cached.canvas)
      publishThemePreset({ selected: stored, applied: stored })
    }
  } catch {
    // Unreadable storage: the default palette, as if none were chosen.
  }
  if (stored !== null) void runtime().then((r) => r.boot(stored))
  const storageChange = (event: StorageEvent) => {
    try { if (event.storageArea && event.storageArea !== localStorage) return } catch { return }
    if (event.key !== THEME_PRESET_STORAGE_KEY && event.key !== null) return
    const next = event.key === null ? null : event.newValue
    void runtime().then((r) => r.activate(isThemePresetId(next) ? next : "default", false))
  }
  window.addEventListener("storage", storageChange)
  dispose = () => {
    window.removeEventListener("storage", storageChange)
    dispose = undefined
  }
  import.meta.hot?.dispose(dispose)
  return dispose
}
