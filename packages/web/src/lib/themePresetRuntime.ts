// APPLYING A PALETTE PRESET: a lazy chunk, loaded by lib/themePreset.ts only when someone has chosen a
// preset (at boot) or chooses one (in Settings). See that file for the design; this one paints, caches
// and fetches.
import { lazyModule } from "./lazyModule.ts"
import { setThemeCanvas, type ThemeCanvas } from "./theme.ts"
import {
  THEME_PRESET_CACHE_KEY,
  THEME_PRESET_STORAGE_KEY,
  THEME_PRESET_STYLE_ID,
  getThemePresetSnapshot,
  isThemePresetId,
  publishThemePreset,
  type ThemePresetId,
} from "./themePreset.ts"
import type { CompiledThemePreset } from "./themePresets/define.ts"

const load = (module: Promise<{ default: CompiledThemePreset }>) => module.then((m) => m.default)
// One `import()` per preset, spelled out, so each is its own chunk.
const LOADERS: Record<Exclude<ThemePresetId, "default">, () => Promise<CompiledThemePreset>> = {
  slate: lazyModule(() => load(import("./themePresets/slate.ts"))),
  sand: lazyModule(() => load(import("./themePresets/sand.ts"))),
  contrast: lazyModule(() => load(import("./themePresets/contrast.ts"))),
}

interface CachedPreset { id: string; css: string; canvas: ThemeCanvas }

function readCache(id: string): CachedPreset | null {
  try {
    const cached = JSON.parse(localStorage.getItem(THEME_PRESET_CACHE_KEY) ?? "null") as Partial<CachedPreset> | null
    if (cached?.id !== id || typeof cached.css !== "string" || typeof cached.canvas?.dark !== "string" || typeof cached.canvas.light !== "string") return null
    return cached as CachedPreset
  } catch {
    return null
  }
}

function writeStorage(id: ThemePresetId, compiled?: CompiledThemePreset) {
  try {
    if (id === "default") {
      localStorage.removeItem(THEME_PRESET_STORAGE_KEY)
      localStorage.removeItem(THEME_PRESET_CACHE_KEY)
      return
    }
    localStorage.setItem(THEME_PRESET_STORAGE_KEY, id)
    if (compiled) localStorage.setItem(THEME_PRESET_CACHE_KEY, JSON.stringify({ id, css: compiled.css, canvas: compiled.canvas }))
  } catch {
    // A private or quota-limited browser keeps the palette for this document only.
  }
}

function paint(css: string | null) {
  let style = document.getElementById(THEME_PRESET_STYLE_ID)
  if (css === null) {
    style?.remove()
    return
  }
  if (!style) {
    style = document.createElement("style")
    style.id = THEME_PRESET_STYLE_ID
    document.head.append(style)
  }
  if (style.textContent !== css) style.textContent = css
}

/** Paints `id`, fetching its module. `persist` is false when another tab chose it (that tab wrote the
 *  storage) and at boot (nothing changed but, perhaps, this build's palette). */
export async function activate(id: ThemePresetId, persist: boolean) {
  const snapshot = getThemePresetSnapshot()
  if (id === "default") {
    paint(null)
    setThemeCanvas(null)
    if (persist) writeStorage("default")
    publishThemePreset({ selected: "default", applied: "default" })
    return
  }
  publishThemePreset({ ...snapshot, selected: id })
  if (persist) writeStorage(id)
  const cached = readCache(id)
  if (cached) {
    paint(cached.css)
    setThemeCanvas(cached.canvas)
    publishThemePreset({ selected: id, applied: id })
  }
  let compiled: CompiledThemePreset
  try {
    compiled = await LOADERS[id]()
  } catch {
    // Not fetched, twice (lib/lazyModule): a stored copy stays painted; without one the choice reverts.
    const now = getThemePresetSnapshot()
    if (!cached && now.selected === id) {
      if (persist) writeStorage(now.applied)
      publishThemePreset({ ...now, selected: now.applied })
    }
    return
  }
  if (getThemePresetSnapshot().selected !== id) return // chosen past while it loaded
  paint(compiled.css)
  setThemeCanvas(compiled.canvas)
  if (persist || !cached || cached.css !== compiled.css || cached.canvas.dark !== compiled.canvas.dark || cached.canvas.light !== compiled.canvas.light) {
    writeStorage(id, compiled)
  }
  publishThemePreset({ selected: id, applied: id })
}

/** The stored choice at boot: dropped if this build does not know it, refreshed when idle if it does. */
export function boot(stored: string) {
  if (!isThemePresetId(stored) || stored === "default") {
    // Renamed or removed in an update: back to the default, cleanly.
    writeStorage("default")
    paint(null)
    setThemeCanvas(null)
    publishThemePreset({ selected: "default", applied: "default" })
    return
  }
  if (!readCache(stored)) {
    void activate(stored, false)
    return
  }
  // index.html painted it already, from the stored copy; check that copy against this build when idle.
  const refresh = () => { if (getThemePresetSnapshot().selected === stored) void activate(stored, false) }
  if ("requestIdleCallback" in window) window.requestIdleCallback(refresh, { timeout: 5000 })
  else setTimeout(refresh, 2000)
}
