import { useEffect, useSyncExternalStore } from "react"
import type { ProjectCard } from "@frizz/shared"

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

// `-v3`: the corner-inset sample moved from 3px to 4px (lib/projectIconFit.ts) after <32px renditions of
// inset rounded plates like Frizz's `icon-512.png` were cached as non-filling (`false`) and padded.
const KEY = "frizz-project-icons-seen-v3"
const LIMIT = 200

let seen: Map<string, boolean> | undefined

function load(): Map<string, boolean> {
  if (seen) return seen
  seen = new Map()
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>
    for (const [key, fills] of Object.entries(stored)) if (typeof fills === "boolean") seen.set(key, fills)
    // Keys retired by earlier fit rules, which nothing reads any more.
    localStorage.removeItem("frizz-project-icons-seen")
    localStorage.removeItem("frizz-project-icons-seen-v2")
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
// there is no object URL to revoke. In memory only, and the fetch itself revalidates like the <img> did:
// what outlives the page is the content-addressed bytes below, never a URL the relay marked `no-cache`.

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

// ── THE PICTURES THEMSELVES ───────────────────────────────────────────────────────────────────────
//
// Remembering that a picture was drawn is not enough to draw it in the first frame of a reload. Every
// answer through the relay is `no-cache` (relay/src/visitor-headers.ts, which revalidates everything on
// purpose: a relay name can change hands), and Safari revalidates on a reload whatever the header says,
// so a fresh `<img>` waits a round trip for its 304 before it paints. Measured 2026-11-30 on iOS 27
// Safari through the relay's own header rules with 150ms of latency: a reload drew every row of the
// Projects page with empty tiles for 190-480ms, and a restarted Safari for about 530ms. From the bytes
// kept here, it is one frame. (colinhacks/frizz#97.)
//
// CONTENT-ADDRESSED. Bytes are kept only when the answer's ETag names the very hash the card's
// `iconVersion` carries, so a kept picture is drawn under the version whose bytes it is and no other,
// and never needs invalidating: a changed icon is a new key with nothing kept for it. A card whose
// version is not a hash (a project not scanned since its last miss) keeps nothing.
//
// One localStorage entry per picture and device-pixel size, so keeping one never rewrites the rest;
// one per SVG, which is the same bytes at every size. Pruned by the project list each time it is read
// (projectsQueries.ts): a project that is gone, or wears another icon, takes its bytes with it. Capped
// per picture and in total, so a repository's icon can never fill the storage the app's own settings
// live in. Removed when this device signs out (api/signOut.ts). Nothing here names a project or a path:
// the entry is a project id, a hash, a size and the picture.

const BYTES_PREFIX = "frizz-project-icon:"
/** One picture, as a data URL. A 45 KB SVG logo, the largest on the maintainer's machine, is 61K. */
const MAX_PICTURE_CHARS = 64_000
/** Every kept picture together: about 1 MB of a 5 MB origin, as WebKit counts it (UTF-16). */
const MAX_TOTAL_CHARS = 512_000

/** What has been read out of storage this page, so a square's render reads memory and not storage. */
const kept = new Map<string, string | null>()
const capturing = new Set<string>()
const touched = new Set<string>()

const entryKey = (key: string, size: number | "svg") => `${BYTES_PREFIX}${key}@${size}`

function readEntry(name: string): string | null {
  if (kept.has(name)) return kept.get(name)!
  let url: string | null = null
  try {
    const raw = localStorage.getItem(name)
    // `<when it was kept> <data URL>`: the time orders the eviction below.
    const space = raw ? raw.indexOf(" ") : -1
    url = raw && space > 0 && raw.startsWith("data:image/", space + 1) ? raw.slice(space + 1) : null
  } catch {
    // Storage off: nothing kept.
  }
  kept.set(name, url)
  return url
}

/** The kept picture for this icon at `px` device pixels, as a data URL, or undefined. */
export function storedProjectIcon(key: string, px: number): string | undefined {
  return readEntry(entryKey(key, px)) ?? readEntry(entryKey(key, "svg")) ?? undefined
}

/** A kept picture the browser would not draw: forgotten, so the square asks the network instead. */
export function forgetStoredProjectIcon(key: string, px: number): void {
  for (const name of [entryKey(key, px), entryKey(key, "svg")]) removeEntry(name)
}

function removeEntry(name: string): void {
  kept.set(name, null)
  try {
    localStorage.removeItem(name)
  } catch {
    // Storage off.
  }
}

/** Every kept entry: its storage key, its id:version, when it was kept and its size in characters. */
function entries(): { name: string; key: string; at: number; chars: number }[] {
  const out: { name: string; key: string; at: number; chars: number }[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i)
      if (!name?.startsWith(BYTES_PREFIX)) continue
      const raw = localStorage.getItem(name) ?? ""
      out.push({ name, key: name.slice(BYTES_PREFIX.length, name.lastIndexOf("@")), at: Number(raw.slice(0, raw.indexOf(" "))) || 0, chars: raw.length })
    }
  } catch {
    // Storage off.
  }
  return out
}

function writeEntry(name: string, url: string): void {
  const value = `${Date.now()} ${url}`
  const others = entries().filter((entry) => entry.name !== name).sort((a, b) => a.at - b.at)
  let total = others.reduce((sum, entry) => sum + entry.chars, value.length)
  // Oldest first, so what goes is what was kept longest ago.
  while (total > MAX_TOTAL_CHARS && others.length) {
    const oldest = others.shift()!
    removeEntry(oldest.name)
    total -= oldest.chars
  }
  try {
    localStorage.setItem(name, value)
    kept.set(name, url)
  } catch {
    // The origin's storage is full of something else: the picture is fetched as it always was.
  }
}

/** The hash an icon answer's ETag names: the server's `W/"<hash>"` or `W/"<hash>-<px>.v<n>"`, behind the relay's key tag. */
export function etagIconHash(etag: string | null): string | undefined {
  return etag ? /^(?:W\/)?"(?:[^."]+\.)?([0-9a-f]{16})(?:-\d+\.v\d+)?"$/i.exec(etag.trim())?.[1] : undefined
}

function base64(bytes: Uint8Array): string {
  let binary = ""
  // Chunked: spreading a large array into one call overruns the argument limit.
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}

/**
 * Keep the picture an `<img>` just loaded from `src`. Read back out of the HTTP cache (`force-cache`),
 * so it goes out on the wire only if the browser kept nothing; refused unless it is an image from this
 * origin's icon route whose ETag names the card's version.
 */
export function captureProjectIcon(project: Pick<ProjectCard, "id" | "iconVersion">, px: number, src: string): Promise<void> {
  const key = projectIconKey(project)
  const token = `${key}@${px}`
  if (!project.iconVersion || storedProjectIcon(key, px) || capturing.has(token) || typeof fetch === "undefined") return Promise.resolve()
  capturing.add(token)
  return fetch(src, { cache: "force-cache", credentials: "same-origin" })
    .then(async (res) => {
      const type = res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? ""
      if (res.status !== 200 || !type.startsWith("image/") || etagIconHash(res.headers.get("etag")) !== project.iconVersion) return
      const bytes = new Uint8Array(await res.arrayBuffer())
      // Base64 is 4/3 of the bytes; checked before encoding anything that could not be kept.
      if (bytes.byteLength === 0 || Math.ceil(bytes.byteLength / 3) * 4 + type.length + 13 > MAX_PICTURE_CHARS) return
      writeEntry(entryKey(key, type === "image/svg+xml" ? "svg" : px), `data:${type};base64,${base64(bytes)}`)
    })
    .catch(() => {
      // Not kept: the next load asks the network, as before.
    })
    .finally(() => {
      capturing.delete(token)
    })
}

/**
 * Ask the icon route once a page for a square drawn from kept bytes. Nothing is read from the answer:
 * the REQUEST is what runs the server's lazy rescan (server/project-icon.ts), so an icon committed to
 * the repository later is still found, and the card that announces it moves the square to a new key.
 *
 * A couple of seconds after the square asks, so a page's first paint is not queued behind them: on
 * one connection, six of them sent at once held a picture that was NOT kept 300ms longer (2026-11-30).
 */
export function touchProjectIcon(src: string): void {
  if (touched.has(src) || typeof fetch === "undefined") return
  touched.add(src)
  setTimeout(() => void fetch(src, { credentials: "same-origin" }).then((res) => res.body?.cancel()).catch(() => {}), TOUCH_AFTER_MS)
}

const TOUCH_AFTER_MS = 2_000

/** Drop every kept picture no card in `projects` still wears. Called with each fresh project list. */
export function pruneProjectIcons(projects: readonly Pick<ProjectCard, "id" | "iconVersion" | "iconStatus">[]): void {
  const current = new Set(projects.filter((project) => project.iconStatus === "icon").map(projectIconKey))
  for (const entry of entries()) if (!current.has(entry.key)) removeEntry(entry.name)
}

/** Drop every kept picture. A device signing out keeps nothing of the machine's projects. */
export function forgetProjectIcons(): void {
  for (const entry of entries()) removeEntry(entry.name)
  kept.clear()
}

export function resetProjectIconSeenForTests(): void {
  seen = undefined
  held.clear()
  heldOrder.clear()
  fetching.clear()
  kept.clear()
  capturing.clear()
  touched.clear()
}
