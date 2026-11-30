import { useEffect, useSyncExternalStore } from "react"

// WHICH PROJECT ICONS THIS BROWSER HAS ALREADY DRAWN — so a square that mounts again draws its icon
// at once instead of fading it in.
//
// A square starts transparent and fades its icon in on `load`, which is right the first time a picture
// arrives and wrong every time after: the grid remounts every square when it is opened, and a reload
// remounts all of them, so a picture the browser held in its cache still took ~120ms to show (the load
// event, then the 150ms fade), measured 2026-10-21 on a 12-project grid. Remembering it here lets the
// square skip both, and the browser paints the cached picture in the first frame it can.
//
// Keyed by project id and `iconVersion`, which is the picture's hash, so a changed icon is a new key
// and fades in like any new picture. The value is whether the picture fills its tile (ProjectSquare's
// `fills`), so a remembered square starts with the right fit too, instead of jumping on load.
// Kept in localStorage so it outlives a reload, and capped so it cannot grow without bound.

// `-v2`: the fit rule changed (lib/projectIconFit.ts), so a transparent mark remembered as filling
// would draw cropped for a frame before its load corrected it.
const KEY = "frizz-project-icons-seen-v2"
const LIMIT = 200

let seen: Map<string, boolean> | undefined
const failedUnknownKeys = new Set<string>()

function load(): Map<string, boolean> {
  if (seen) return seen
  seen = new Map()
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>
    for (const [key, fills] of Object.entries(stored)) if (typeof fills === "boolean") seen.set(key, fills)
    // The key before `-v2`, which nothing reads any more.
    localStorage.removeItem("frizz-project-icons-seen")
  } catch {
    // Unreadable or absent: every square fades in once, as it always did.
  }
  return seen
}

/** The key a project's CURRENT icon is remembered by. */
export function projectIconKey(project: { id: string; iconVersion?: string }): string {
  return `${project.id}:${project.iconVersion ?? ""}`
}

/** Whether this picture has been drawn here before, and if so whether it fills its tile. */
export function seenProjectIcon(key: string): boolean | undefined {
  return load().get(key)
}

export function rememberProjectIcon(key: string, fills: boolean): void {
  failedUnknownKeys.delete(key)
  const map = load()
  if (map.get(key) === fills) return
  map.delete(key)
  map.set(key, fills)
  // Oldest first, so the ones past the limit are the ones not drawn for longest.
  while (map.size > LIMIT) map.delete(map.keys().next().value!)
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(map)))
  } catch {
    // Storage full or off: remembered for this page only.
  }
}

// WHICH SIZED COPIES THIS PAGE HOLDS — so a square that mounts never waits on the network for a picture
// the page already has, whichever surface drew it first.
//
// Every square asks for a copy at its own device-pixel size (ProjectRail.tsx projectIconSrc), so one
// icon is several URLs: the phone's Projects rows ask for `s=102`, a Working row, the new-thread chip
// and its menu for `s=48`, the desktop rail for `s=80`. A fresh <img> for a URL the page has not drawn
// goes to the network, and WebKit, which every iOS browser is, also revalidates a URL it HAS drawn once
// no live element holds it, when the response says `no-cache`, which the relay sends on everything
// (packages/relay/src/visitor-headers.ts). The square skips its fade for an icon it has seen
// (`seenProjectIcon`), so either wait drew an empty tile until the bytes arrived. Measured 2026-11-30 in
// WebKit behind a no-cache proxy: every remount re-requested, and was blank on its first frame, while a
// remount of a URL some live `Image` still held drew at once with no request.
//
// So each copy that loads is kept here by a live `Image`, and a square whose own size is not held yet
// draws the held copy of the SAME picture (same project and `iconVersion`) meanwhile — resampled by
// the browser for the moment it takes its exact copy to arrive, then swapped for it. In memory only:
// the relay's `no-cache` is deliberate (an origin can change hands), so nothing here outlives the page.

const pinnedImages = new Map<string, HTMLImageElement>()
/** Per icon key, the URLs this page holds and the device-pixel size each was drawn at. */
const held = new Map<string, Map<string, number>>()
const preloading = new Set<string>()
const listeners = new Set<() => void>()

function pin(src: string): HTMLImageElement | undefined {
  if (typeof Image === "undefined") return undefined
  const existing = pinnedImages.get(src)
  if (existing) return existing
  const img = new Image()
  img.decoding = "sync"
  pinnedImages.set(src, img)
  while (pinnedImages.size > LIMIT * 2) {
    const oldest = pinnedImages.keys().next().value!
    pinnedImages.delete(oldest)
    // Nothing keeps it alive any more, so it is no longer a copy a square can draw at once.
    for (const copies of held.values()) copies.delete(oldest)
  }
  img.src = src
  return img
}

function hold(key: string, src: string, px: number): void {
  let copies = held.get(key)
  if (copies?.get(src) === px) return
  if (!copies) held.set(key, (copies = new Map()))
  copies.set(src, px)
  for (const listener of listeners) listener()
}

/** A square's picture loaded: keep it alive for every later square that asks for the same URL. */
export function rememberDrawnProjectIcon(key: string, src: string, px: number): void {
  pin(src)
  hold(key, src, px)
}

/** Whether this page holds the copy at `src` for `key`. */
export function holdsProjectIconCopy(key: string, src: string): boolean {
  return held.get(key)?.has(src) ?? false
}

/**
 * The held copy of `key` to draw while the copy at `px` is on its way: the smallest one at least that
 * size (scaled down it stays sharp), else the largest smaller one. Undefined when none is held.
 */
export function projectIconStandIn(key: string, px: number): { src: string; px: number } | undefined {
  let best: { src: string; px: number } | undefined
  for (const [src, size] of held.get(key) ?? []) {
    if (!best) best = { src, px: size }
    else if (size >= px && (best.px < px || size < best.px)) best = { src, px: size }
    else if (size < px && best.px < px && size > best.px) best = { src, px: size }
  }
  return best
}

/** Fetch the copy at `src` behind a stand-in, and hold it once it loads, so the square swaps to it. */
export function preloadProjectIconCopy(key: string, src: string, px: number): void {
  if (preloading.has(src) || holdsProjectIconCopy(key, src)) return
  const img = pin(src)
  if (!img) return
  preloading.add(src)
  const done = () => {
    preloading.delete(src)
    if (img.naturalWidth > 0) hold(key, src, px)
    // A copy that failed stays unheld and its square keeps the stand-in; the next mount may retry it.
    else pinnedImages.delete(src)
  }
  if (img.complete) done()
  else {
    img.addEventListener("load", done, { once: true })
    img.addEventListener("error", done, { once: true })
  }
}

export function subscribeProjectIconCopies(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * The URL a square draws for `key`: its exact copy `src` (`px` device pixels across) once the page holds
 * it or when nothing else is held, and otherwise the held copy of the same picture while the exact one
 * loads behind it. Every ProjectSquare goes through this, so no surface waits on the network for a picture
 * another surface already drew.
 */
export function useProjectIconCopy(key: string, src: string, px: number): { src: string; px: number } {
  // The snapshot is this square's own answer, a string React compares by value, so a copy of some other
  // picture arriving re-renders only the squares whose answer it changes.
  const pick = () => (holdsProjectIconCopy(key, src) ? "" : (projectIconStandIn(key, px)?.src ?? ""))
  const standInSrc = useSyncExternalStore(subscribeProjectIconCopies, pick, pick)
  useEffect(() => {
    if (standInSrc) preloadProjectIconCopy(key, src, px)
  }, [standInSrc, key, src, px])
  return standInSrc ? { src: standInSrc, px: held.get(key)?.get(standInSrc) ?? px } : { src, px }
}

/**
 * Remember within this tab that an `iconStatus: "unknown"` probe returned no icon, so remounting a
 * square for the same scan timestamp does not re-probe and flash.
 */
export function failedUnknownProjectIcon(key: string): boolean {
  return failedUnknownKeys.has(key)
}

export function rememberFailedUnknownProjectIcon(key: string): void {
  failedUnknownKeys.add(key)
}

export function resetProjectIconSeenForTests(): void {
  seen = undefined
  pinnedImages.clear()
  held.clear()
  preloading.clear()
  failedUnknownKeys.clear()
}
