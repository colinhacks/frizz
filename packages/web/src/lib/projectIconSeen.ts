// WHICH PROJECT ICONS THIS BROWSER HAS ALREADY DRAWN — so a square that mounts again draws its icon
// at once instead of fading it in or waiting on the network.
//
// A square starts transparent and fades its icon in on `load`, which is right the first time a picture
// arrives and wrong every time after: the grid and the phone's Projects tab remount squares as you
// move around, and a reload remounts all of them. Even with `opacity-100`, an `<img src="/_frizz/…">`
// over the relay (`Cache-Control: no-cache`, relay/src/visitor-headers.ts) or across a browser reload
// revalidates over the network before painting, and `decoding="async"` paints the empty tile for a
// frame while decoding off-thread.
//
// Keyed by project id and `iconVersion` (the picture's content hash), each entry remembers both
// whether the picture fills its tile (`fills`, lib/projectIconFit.ts) and the sized `data:` URLs it
// has already loaded, pinned as decoded `HTMLImageElement`s in memory and persisted in localStorage.
// A remounted or reloaded square renders that `data:` URL with `decoding="sync"` on its first frame
// and verifies the route once per session in the background so the server's lazy rescan still runs.

import type { ProjectCard, ProjectRailCounts } from "@frizz/shared"
import { iconCornerAlphas, iconFillsTile } from "./projectIconFit.ts"

// `-v2`: the fit rule changed (lib/projectIconFit.ts), so a transparent mark remembered as filling
// would draw cropped for a frame before its load corrected it.
const KEY = "frizz-project-icons-seen-v2"
const PROJECTS_LIST_KEY = "frizz-projects-list-v1"
const PROJECT_COUNTS_KEY = "frizz-projects-counts-v1"
const LIMIT = 200
const MAX_SIZES_PER_ICON = 4
const MAX_SINGLE_DATA_URL_CHARS = 64_000
const MAX_TOTAL_DATA_URL_CHARS = 1_500_000

export interface SeenProjectIconEntry {
  fills: boolean
  /** A vector icon (`data:image/svg+xml;base64,…`), exact at every pixel size. */
  svg?: string
  /** Sized raster renditions (`px` -> `data:image/…;base64,…`). */
  sizes?: Record<number, string>
}

export interface SeenProjectIconLookup {
  fills: boolean
  dataUrl?: string
  exact: boolean
}

let seen: Map<string, SeenProjectIconEntry> | undefined
const pinnedImages = new Map<string, HTMLImageElement>()
const verifiedInSession = new Set<string>()
const inFlight = new Set<string>()
const failedInSession = new Set<string>()
const listeners = new Map<string, Set<() => void>>()

async function pinDecodedImageAsync(dataUrl: string): Promise<void> {
  if (!dataUrl || typeof Image === "undefined") return
  const existing = pinnedImages.get(dataUrl)
  if (existing) {
    await existing.decode?.().catch(() => {})
    return
  }
  try {
    const img = new Image()
    img.decoding = "sync"
    img.src = dataUrl
    pinnedImages.set(dataUrl, img)
    while (pinnedImages.size > LIMIT * 2) {
      const oldest = pinnedImages.keys().next().value
      if (!oldest) break
      pinnedImages.delete(oldest)
    }
    await img.decode?.().catch(() => {})
  } catch {
    // Environments without Image constructor keep the string alone.
  }
}

function notify(key: string): void {
  const set = listeners.get(key)
  if (!set) return
  for (const fn of [...set]) fn()
}

export function subscribeProjectIcon(key: string, listener: () => void): () => void {
  let set = listeners.get(key)
  if (!set) {
    set = new Set()
    listeners.set(key, set)
  }
  set.add(listener)
  return () => {
    set.delete(listener)
    if (set.size === 0 && listeners.get(key) === set) listeners.delete(key)
  }
}

function parseEntry(raw: unknown): SeenProjectIconEntry | undefined {
  if (typeof raw === "boolean") return { fills: raw }
  if (!raw || typeof raw !== "object") return undefined
  const record = raw as { fills?: unknown; svg?: unknown; sizes?: unknown }
  if (typeof record.fills !== "boolean") return undefined
  const entry: SeenProjectIconEntry = { fills: record.fills }
  if (typeof record.svg === "string" && record.svg.startsWith("data:image/")) {
    entry.svg = record.svg
    void pinDecodedImageAsync(entry.svg)
  }
  if (record.sizes && typeof record.sizes === "object") {
    const sizes: Record<number, string> = {}
    for (const [k, v] of Object.entries(record.sizes as Record<string, unknown>)) {
      const px = Number(k)
      if (Number.isFinite(px) && px > 0 && typeof v === "string" && v.startsWith("data:image/")) {
        sizes[px] = v
        void pinDecodedImageAsync(v)
      }
    }
    if (Object.keys(sizes).length > 0) entry.sizes = sizes
  }
  return entry
}

function load(): Map<string, SeenProjectIconEntry> {
  if (seen) return seen
  seen = new Map()
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>
    for (const [key, value] of Object.entries(stored)) {
      const parsed = parseEntry(value)
      if (parsed) seen.set(key, parsed)
    }
    // The key before `-v2`, which nothing reads any more.
    localStorage.removeItem("frizz-project-icons-seen")
  } catch {
    // Unreadable or absent: every square fades in once, as it always did.
  }
  return seen
}

function entryDataChars(entry: SeenProjectIconEntry): number {
  let chars = entry.svg?.length ?? 0
  if (entry.sizes) {
    for (const url of Object.values(entry.sizes)) chars += url.length
  }
  return chars
}

function persist(map: Map<string, SeenProjectIconEntry>): void {
  while (map.size > LIMIT) map.delete(map.keys().next().value!)
  try {
    // Keep newest entries' data URLs within budget; older entries past the byte cap still keep `fills`.
    const entries = [...map.entries()]
    let budget = MAX_TOTAL_DATA_URL_CHARS
    const serialized: Record<string, SeenProjectIconEntry | boolean> = {}
    for (let i = entries.length - 1; i >= 0; i--) {
      const [key, entry] = entries[i]!
      const cost = entryDataChars(entry)
      if (cost > 0 && cost <= budget) {
        budget -= cost
        serialized[key] = entry
      } else {
        serialized[key] = entry.fills
      }
    }
    // Preserve insertion order (oldest -> newest) in the stored object.
    const ordered: Record<string, SeenProjectIconEntry | boolean> = {}
    for (const [key] of entries) ordered[key] = serialized[key]!
    localStorage.setItem(KEY, JSON.stringify(ordered))
  } catch {
    // Storage full or off: remembered for this page only.
  }
}

/** The key a project's CURRENT icon is remembered by. */
export function projectIconKey(project: { id: string; iconVersion?: string }): string {
  return `${project.id}:${project.iconVersion ?? ""}`
}

/** Whether this picture has been drawn here before, and if so whether it fills its tile. */
export function seenProjectIcon(key: string): boolean | undefined {
  const map = load()
  const direct = map.get(key)
  if (direct) return direct.fills
  const colon = key.indexOf(":")
  if (colon > 0 && colon < key.length - 1) {
    const unversioned = map.get(key.slice(0, colon + 1))
    if (unversioned) {
      map.delete(key.slice(0, colon + 1))
      map.set(key, unversioned)
      persist(map)
      return unversioned.fills
    }
  }
  return undefined
}

/**
 * Look up both the remembered fit and any cached `data:` URL for `key` at `px` device pixels.
 *
 * An SVG entry is exact at every size. A raster entry answers with the exact `px` rendition when cached,
 * or with the closest cached rendition (`exact: false`) as a zero-flash stand-in while the exact size
 * warms in the background.
 */
export function seenProjectIconData(key: string, px: number): SeenProjectIconLookup | undefined {
  const map = load()
  let entry = map.get(key)
  if (!entry) {
    const colon = key.indexOf(":")
    if (colon > 0 && colon < key.length - 1) {
      const unversionedKey = key.slice(0, colon + 1)
      entry = map.get(unversionedKey)
      if (entry) {
        map.delete(unversionedKey)
        map.set(key, entry)
        persist(map)
      }
    }
  }
  if (!entry) return undefined
  if (entry.svg) return { fills: entry.fills, dataUrl: entry.svg, exact: true }
  const sizes = entry.sizes
  if (!sizes) return { fills: entry.fills, exact: false }
  if (sizes[px]) return { fills: entry.fills, dataUrl: sizes[px], exact: true }
  let bestPx = 0
  let bestUrl: string | undefined
  for (const [k, url] of Object.entries(sizes)) {
    const candidate = Number(k)
    if (!bestUrl || (candidate >= px && (bestPx < px || candidate < bestPx)) || (bestPx < px && candidate > bestPx)) {
      bestPx = candidate
      bestUrl = url
    }
  }
  return bestUrl ? { fills: entry.fills, dataUrl: bestUrl, exact: false } : { fills: entry.fills, exact: false }
}

export function rememberProjectIcon(key: string, fills: boolean): void {
  const map = load()
  const existing = map.get(key)
  if (existing && existing.fills === fills && !existing.svg && !existing.sizes) return
  const next: SeenProjectIconEntry = existing ? { ...existing, fills } : { fills }
  map.delete(key)
  map.set(key, next)
  failedInSession.delete(key)
  persist(map)
}

export function rememberProjectIconData(key: string, px: number, fills: boolean, dataUrl: string): void {
  if (!dataUrl.startsWith("data:image/")) {
    rememberProjectIcon(key, fills)
    return
  }
  void pinDecodedImageAsync(dataUrl)
  const map = load()
  const existing = map.get(key)
  const isSvg = dataUrl.startsWith("data:image/svg+xml")
  const keepInStorage = dataUrl.length <= MAX_SINGLE_DATA_URL_CHARS
  let next: SeenProjectIconEntry
  if (isSvg) {
    if (existing?.fills === fills && existing.svg === dataUrl) return
    next = { fills, ...(keepInStorage ? { svg: dataUrl } : {}) }
  } else {
    if (existing?.fills === fills && existing.sizes?.[px] === dataUrl) return
    const prevSizes = { ...existing?.sizes }
    if (keepInStorage) {
      delete prevSizes[px]
      prevSizes[px] = dataUrl
      const keys = Object.keys(prevSizes).map(Number)
      while (keys.length > MAX_SIZES_PER_ICON) {
        const drop = keys.shift()!
        delete prevSizes[drop]
      }
    }
    next = {
      fills,
      ...(existing?.svg ? { svg: existing.svg } : {}),
      ...(Object.keys(prevSizes).length > 0 ? { sizes: prevSizes } : {}),
    }
  }
  map.delete(key)
  map.set(key, next)
  failedInSession.delete(key)
  persist(map)
  notify(key)
}

export function failedProjectIcon(key: string): boolean {
  return failedInSession.has(key)
}

export function rememberFailedProjectIcon(key: string, projectId?: string): void {
  failedInSession.add(key)
  if (projectId) {
    const list = readProjectsListMirror()
    if (list?.some((p) => p.id === projectId && p.iconStatus === "unknown")) {
      writeProjectsListMirror(
        list.map((p) => (p.id === projectId && p.iconStatus === "unknown" ? { ...p, iconStatus: "none" } : p)),
      )
    }
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  }
  return btoa(binary)
}

function canvasDataUrl(img: HTMLImageElement): string | undefined {
  try {
    const w = img.naturalWidth
    const h = img.naturalHeight
    if (!(w > 0 && h > 0 && w <= 256 && h <= 256)) return undefined
    const canvas = document.createElement("canvas")
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext("2d")
    if (!ctx) return undefined
    ctx.drawImage(img, 0, 0, w, h)
    return canvas.toDataURL("image/png")
  } catch {
    return undefined
  }
}

function hashFromEtag(etag: string | null): string | undefined {
  if (!etag) return undefined
  const match = /^(?:W\/)?"(?:[^."]+\.)?([0-9a-f]{16})(?:-\d+\.v\d+)?"$/i.exec(etag.trim())
  return match?.[1]
}

/**
 * Store the bytes of an icon that an `<img>` just finished loading, reading from the browser's HTTP
 * cache (`force-cache`) so no second request goes out on the wire.
 */
export function captureProjectIcon(
  key: string,
  px: number,
  src: string,
  fills: boolean,
  img?: HTMLImageElement,
): void {
  const token = `${key}@${px}`
  verifiedInSession.add(token)
  if (typeof window === "undefined" || typeof fetch === "undefined") return
  if (seenProjectIconData(key, px)?.exact || inFlight.has(token)) return
  inFlight.add(token)
  void fetch(src, { cache: "force-cache", credentials: "same-origin" })
    .then(async (res) => {
      if (res.status !== 200) return undefined
      const contentType = res.headers.get("content-type")?.split(";")[0]?.trim() ?? ""
      if (!contentType.startsWith("image/")) return undefined
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (bytes.byteLength === 0) return undefined
      const etagHash = hashFromEtag(res.headers.get("etag"))
      if (contentType === "image/svg+xml") verifiedInSession.add(`${key}@svg`)
      return { dataUrl: `data:${contentType};base64,${bytesToBase64(bytes)}`, etagHash, isSvg: contentType === "image/svg+xml" }
    })
    .catch(() => undefined)
    .then(async (fetched) => {
      const resolved = fetched?.dataUrl ?? (img ? canvasDataUrl(img) : undefined)
      if (!resolved) return
      await pinDecodedImageAsync(resolved)
      rememberProjectIconData(key, px, fills, resolved)
      if (key.endsWith(":") && fetched?.etagHash) {
        const projectId = key.slice(0, -1)
        const versionedKey = `${projectId}:${fetched.etagHash}`
        verifiedInSession.add(`${versionedKey}@${px}`)
        if (fetched.isSvg) verifiedInSession.add(`${versionedKey}@svg`)
        rememberProjectIconData(versionedKey, px, fills, resolved)
        const list = readProjectsListMirror()
        if (list?.some((p) => p.id === projectId && (p.iconStatus !== "icon" || p.iconVersion !== fetched.etagHash))) {
          writeProjectsListMirror(
            list.map((p) => (p.id === projectId ? { ...p, iconStatus: "icon", iconVersion: fetched.etagHash } : p)),
          )
        }
      }
    })
    .finally(() => {
      inFlight.delete(token)
    })
}

/**
 * Verify a cached icon once per page session in the background (or fetch its exact `px` rendition when
 * currently displaying another size's cached copy), decoding offscreen before notifying the square.
 */
export function warmProjectIconSize(key: string, px: number, src: string): void {
  if (typeof window === "undefined" || typeof fetch === "undefined") return
  const token = `${key}@${px}`
  if (verifiedInSession.has(token) || verifiedInSession.has(`${key}@svg`) || inFlight.has(token)) return
  verifiedInSession.add(token)
  inFlight.add(token)
  void fetch(src, { credentials: "same-origin" })
    .then(async (res) => {
      if (res.status === 404) {
        const map = load()
        if (map.delete(key)) persist(map)
        rememberFailedProjectIcon(key)
        notify(key)
        return
      }
      if (res.status !== 200) return
      const contentType = res.headers.get("content-type")?.split(";")[0]?.trim() ?? ""
      if (!contentType.startsWith("image/")) return
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (bytes.byteLength === 0) return
      if (contentType === "image/svg+xml") verifiedInSession.add(`${key}@svg`)
      const dataUrl = `data:${contentType};base64,${bytesToBase64(bytes)}`
      let filling = seenProjectIcon(key) ?? false
      if (typeof Image !== "undefined") {
        try {
          const img = new Image()
          img.decoding = "sync"
          img.src = dataUrl
          await img.decode?.().catch(() => {})
          if (img.naturalWidth > 0 && img.naturalHeight > 0) {
            filling = iconFillsTile(img.naturalWidth, img.naturalHeight, iconCornerAlphas(img))
          }
          pinnedImages.set(dataUrl, img)
        } catch {
          // Keep existing fit when Image decoding is unavailable.
        }
      }
      rememberProjectIconData(key, px, filling, dataUrl)
    })
    .catch(() => {
      // Transient failure: keep the cached data URL in place.
    })
    .finally(() => {
      inFlight.delete(token)
    })
}

let projectsListMirror: ProjectCard[] | undefined
let projectCountsMirror: Record<string, ProjectRailCounts> | undefined

/** Last `projectsList` answer in this browser, so a reload draws the rail and the Projects tab on frame 1. */
export function readProjectsListMirror(): ProjectCard[] | undefined {
  if (projectsListMirror) return projectsListMirror
  try {
    const raw = localStorage.getItem(PROJECTS_LIST_KEY)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as unknown
    if (Array.isArray(parsed)) {
      projectsListMirror = parsed as ProjectCard[]
      return projectsListMirror
    }
  } catch {
    // Storage unavailable or corrupt.
  }
  return undefined
}

export function writeProjectsListMirror(projects: readonly ProjectCard[]): void {
  projectsListMirror = [...projects]
  try {
    localStorage.setItem(PROJECTS_LIST_KEY, JSON.stringify(projectsListMirror))
  } catch {
    // Storage full or disabled.
  }
}

/** Last `projectsRailCounts` answer in this browser, so `All projects` orders its folder icons on frame 1. */
export function readProjectCountsMirror(): Record<string, ProjectRailCounts> | undefined {
  if (projectCountsMirror) return projectCountsMirror
  try {
    const raw = localStorage.getItem(PROJECT_COUNTS_KEY)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      projectCountsMirror = parsed as Record<string, ProjectRailCounts>
      return projectCountsMirror
    }
  } catch {
    // Storage unavailable or corrupt.
  }
  return undefined
}

export function writeProjectCountsMirror(counts: Record<string, ProjectRailCounts>): void {
  projectCountsMirror = { ...counts }
  try {
    localStorage.setItem(PROJECT_COUNTS_KEY, JSON.stringify(projectCountsMirror))
  } catch {
    // Storage full or disabled.
  }
}

export function resetProjectIconSeenForTests(): void {
  seen = undefined
  pinnedImages.clear()
  verifiedInSession.clear()
  inFlight.clear()
  failedInSession.clear()
  listeners.clear()
  projectsListMirror = undefined
  projectCountsMirror = undefined
}
