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
// goes to the network, and WebKit, which every iOS browser is, also revalidates a URL it HAS drawn when
// the response says `no-cache`, which the relay sends on everything (packages/relay/src/visitor-headers.ts).
// The square skips its fade for an icon it has seen (`seenProjectIcon`), so either wait drew an empty
// tile until the bytes arrived.
//
// A live `Image` holding the URL stopped the revalidation, but only in a page that was OPENED: in a page
// that was RELOADED, WebKit revalidates a `no-cache` image for every new <img> for the rest of the page's
// life, whatever else holds it, so every square that remounted (each switch to the phone's Working tab)
// went blank again until a 304 came back (2026-11-30, on an iPhone after a reload but not after a fresh
// launch). Reproduced in Playwright's WebKit behind a 300ms no-cache server: after a reload, a remount
// with the URL pinned sent a conditional request and drew 18 blank frames, every time; the same remount
// drawing a `data:` URL of the same bytes sent nothing and drew none, opened or reloaded.
//
// So each copy is held here as a `data:` URL of its bytes, fetched once the square's own <img> has
// loaded it, and a square draws the held copy instead of the network URL: its exact size when held, and
// otherwise the held copy of the SAME picture (same project and `iconVersion`) — resampled by the
// browser for the moment its exact copy takes to arrive, then swapped for it. A `data:` URL rather than
// a blob: it has an opaque origin, so an SVG held this way can never become a same-origin document, and
// there is no object URL to revoke. In memory only: the relay's `no-cache` is deliberate (an origin can
// change hands), so nothing here outlives the page, and the fetch itself revalidates like the <img> did.

/** A copy this page holds: the network URL it came from, its device-pixel size, and its bytes. */
type HeldCopy = { px: number; data: string }

/** Per icon key, the copies this page holds, by network URL. */
const held = new Map<string, Map<string, HeldCopy>>()
/** Every held network URL, oldest first, with the key it is held under, so the cap evicts the oldest. */
const heldOrder = new Map<string, string>()
const fetching = new Set<string>()
const listeners = new Set<() => void>()

/** Hold `data` as the copy of `key` at `src`. Exported for tests, which have no fetch to fill it. */
export function holdProjectIconData(key: string, src: string, px: number, data: string): void {
  let copies = held.get(key)
  if (copies?.get(src)?.data === data) return
  if (!copies) held.set(key, (copies = new Map()))
  copies.set(src, { px, data })
  heldOrder.delete(src)
  heldOrder.set(src, key)
  while (heldOrder.size > LIMIT * 2) {
    const [oldest, oldestKey] = heldOrder.entries().next().value!
    heldOrder.delete(oldest)
    held.get(oldestKey)?.delete(oldest)
    if (held.get(oldestKey)?.size === 0) held.delete(oldestKey)
  }
  for (const listener of listeners) listener()
}

function dataUrlOf(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => (typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("no data URL")))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

/**
 * Hold the copy of `key` at `src` (`px` device pixels across): fetch its bytes and keep them as a `data:`
 * URL, after which every square asking for it draws it with no request. Called once a square's <img> has
 * loaded `src`, so the fetch is answered from the browser's cache (a 304 behind the relay), and for an
 * exact copy a square is drawing a stand-in for. A copy that fails to arrive stays unheld; its squares
 * draw the network URL or their stand-in, and the next mount may retry it.
 */
export function holdProjectIconCopy(key: string, src: string, px: number): void {
  if (fetching.has(src) || holdsProjectIconCopy(key, src)) return
  if (typeof fetch === "undefined" || typeof FileReader === "undefined") return
  fetching.add(src)
  fetch(src)
    .then((response) => {
      if (!response.ok || !(response.headers.get("content-type") ?? "").startsWith("image/")) throw new Error(`project icon ${response.status}`)
      return response.blob()
    })
    .then(dataUrlOf)
    .then((data) => holdProjectIconData(key, src, px, data))
    .catch(() => {})
    .finally(() => fetching.delete(src))
}

/** Whether this page holds the copy at `src` for `key`. */
export function holdsProjectIconCopy(key: string, src: string): boolean {
  return held.get(key)?.has(src) ?? false
}

/**
 * The held copy of `key` to draw while the copy at `px` is on its way: the smallest one at least that
 * size (scaled down it stays sharp), else the largest smaller one. Undefined when none is held.
 */
export function projectIconStandIn(key: string, px: number): { src: string; px: number; data: string } | undefined {
  let best: { src: string; px: number; data: string } | undefined
  for (const [src, copy] of held.get(key) ?? []) {
    const size = copy.px
    if (!best) best = { src, ...copy }
    else if (size >= px && (best.px < px || size < best.px)) best = { src, ...copy }
    else if (size < px && best.px < px && size > best.px) best = { src, ...copy }
  }
  return best
}

export function subscribeProjectIconCopies(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * What a square draws for `key`, whose exact copy is `src` (`px` device pixels across): that copy's
 * `data:` URL once the page holds it, else a held copy of the same picture while the exact one is
 * fetched behind it, else `src` itself, the first time this page draws the picture at all. `held` says
 * whether the URL is a held copy; when it is not, the square holds `src` once its <img> has loaded it.
 * Every ProjectSquare goes through this, so no surface waits on the network for a picture another
 * surface already drew.
 */
export function useProjectIconCopy(key: string, src: string, px: number): { src: string; px: number; held: boolean } {
  // The snapshot is this square's own answer, a string React compares by value, so a copy of some other
  // picture arriving re-renders only the squares whose answer it changes.
  const pick = () => held.get(key)?.get(src)?.data ?? projectIconStandIn(key, px)?.data ?? ""
  const data = useSyncExternalStore(subscribeProjectIconCopies, pick, pick)
  const exact = holdsProjectIconCopy(key, src)
  useEffect(() => {
    if (data && !exact) holdProjectIconCopy(key, src, px)
  }, [data, exact, key, src, px])
  if (!data) return { src, px, held: false }
  return { src: data, px: exact ? px : (projectIconStandIn(key, px)?.px ?? px), held: true }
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
  held.clear()
  heldOrder.clear()
  fetching.clear()
  failedUnknownKeys.clear()
}
