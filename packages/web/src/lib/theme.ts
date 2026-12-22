import { recolorBrowserEdges } from "./browserEdgeColor.ts"
import { createListeners } from "./listeners.ts"
export type ThemePreference = "system" | "light" | "dark"
export type ResolvedTheme = "light" | "dark"

export interface ThemeSnapshot {
  preference: ThemePreference
  resolved: ResolvedTheme
}

export const THEME_STORAGE_KEY = "frizz-theme"

const DARK_CANVAS = "#0d0e10"
const LIGHT_CANVAS = "#f7f7f7"
/** A palette preset's own canvases (lib/themePreset.ts), or null for the default palette above. */
export interface ThemeCanvas { dark: string; light: string }
let canvas: ThemeCanvas | null = null
const listeners = createListeners()
let snapshot: ThemeSnapshot = { preference: "system", resolved: "dark" }
let media: MediaQueryList | undefined
let dispose: (() => void) | undefined
/** The canvas last applied, so only a change of it asks the browser to look again. */
let appliedColor: string | undefined

export function parseThemePreference(value: unknown): ThemePreference {
  return value === "light" || value === "dark" || value === "system" ? value : "system"
}

export function resolveTheme(preference: ThemePreference, dark = systemPrefersDark()): ResolvedTheme {
  return preference === "system" ? (dark ? "dark" : "light") : preference
}

function systemPrefersDark(): boolean {
  try { return media?.matches ?? window.matchMedia("(prefers-color-scheme: dark)").matches } catch { return false }
}

function storedPreference(): ThemePreference {
  try {
    return parseThemePreference(localStorage.getItem(THEME_STORAGE_KEY))
  } catch {
    return "system"
  }
}

function apply(next: ThemeSnapshot) {
  const root = document.documentElement
  root.dataset.theme = next.resolved
  root.style.colorScheme = next.resolved
  const color = canvas?.[next.resolved] ?? (next.resolved === "dark" ? DARK_CANVAS : LIGHT_CANVAS)
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", color)
  if (appliedColor !== undefined && appliedColor !== color) recolorBrowserEdges(color)
  appliedColor = color
}

/** The browser chrome follows the active palette preset's canvas; null returns it to the default's. */
export function setThemeCanvas(next: ThemeCanvas | null) {
  canvas = next
  // Before initTheme the snapshot is a placeholder, and applying it would overwrite the resolved theme.
  if (dispose) apply(snapshot)
}

function publish(preference: ThemePreference, dark = systemPrefersDark()) {
  const next = { preference, resolved: resolveTheme(preference, dark) }
  const changed = next.preference !== snapshot.preference || next.resolved !== snapshot.resolved
  if (changed) snapshot = next
  apply(next)
  if (changed) listeners.notify()
}

export function getThemeSnapshot(): ThemeSnapshot {
  return snapshot
}

export function setThemePreference(preference: ThemePreference) {
  publish(parseThemePreference(preference))
  try {
    localStorage.setItem(THEME_STORAGE_KEY, snapshot.preference)
  } catch {
    // A private or quota-limited browser still retains the selected theme for this document.
  }
}

export function subscribeTheme(listener: () => void): () => void {
  return listeners.subscribe(listener)
}

export function initTheme() {
  if (dispose || typeof window === "undefined") return dispose
  try { media = window.matchMedia("(prefers-color-scheme: dark)") } catch { media = undefined }
  publish(storedPreference())
  const mediaChange = (event: MediaQueryListEvent) => { if (snapshot.preference === "system") publish("system", event.matches) }
  media?.addEventListener("change", mediaChange)
  const storageChange = (event: StorageEvent) => {
    try { if (event.storageArea && event.storageArea !== localStorage) return } catch { return }
    if (event.key === THEME_STORAGE_KEY) publish(parseThemePreference(event.newValue))
    else if (event.key === null) publish("system")
  }
  window.addEventListener("storage", storageChange)
  dispose = () => {
    media?.removeEventListener("change", mediaChange)
    window.removeEventListener("storage", storageChange)
    dispose = undefined
    media = undefined
  }
  import.meta.hot?.dispose(dispose)
  return dispose
}
