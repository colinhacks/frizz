// A PAGE RUNNING A BUILD THE SERVER NO LONGER HAS, and the reload that ends it.
//
// Every build names its chunks by content hash, and a server serves the one build it was started on.
// A page whose shell came from an earlier build keeps asking for that build's chunks, and the server
// has none of them: the thread's chunk failed with "'text/html' is not a valid JavaScript MIME type"
// (the server answered with its SPA shell, 2026-12-18), on every thread opened, until a reload.
//
// The shell is `no-cache`, so a reload or a new visit always asks for the current one. The way to be
// left on an old one is a load that does not ask: Safari restoring its tabs after it was killed loads
// each page as a history load, from its cache without revalidating, and so does a back/forward load
// in any browser. The page then runs the old build against the new server, and the restart reload in
// PageFrame.tsx cannot see it, because the page takes the first build the server names as its own.
//
// So the page compares the module script its own document names with the one the server's current
// shell names. They differ only when this page is a build behind, and then it reloads, once for each
// shell it is behind.

import { navigate } from "./navigation.ts"

/** The shell this page last reloaded to reach: a second miss on the same one shows the error instead. */
const RELOADED_FOR = "frizz:stale-bundle-reload"

const ENTRY = /<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/

/** The entry module a shell's markup names, or null when it names none. Exported for its test. */
export function entryScriptOf(html: string): string | null {
  return ENTRY.exec(html)?.[1] ?? null
}

/** The entry module this page's own document named when it loaded. */
export function runningEntry(): string | null {
  const script = document.querySelector<HTMLScriptElement>('script[type="module"][src]')
  return script ? script.getAttribute("src") : null
}

/**
 * How long the server gets to name its shell. A failed chunk's callers wait on the answer, so a request
 * the relay holds open would keep them on their placeholder for good; past this the failure is theirs.
 */
const CHECK_TIMEOUT_MS = 5000

/** The entry module the server's current shell names. `no-cache` always asks, and an unchanged shell is a bodiless 304. */
async function currentEntry(): Promise<string | null> {
  const res = await fetch(location.pathname + location.search, { cache: "no-cache", credentials: "same-origin", signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) })
  if (!res.ok || !(res.headers.get("content-type") ?? "").includes("text/html")) return null
  return entryScriptOf(await res.text())
}

/** Whether to reload from `running` to `current`. Exported for its test. */
export function isStale(running: string | null, current: string | null, reloadedFor: string | null): boolean {
  return running !== null && current !== null && running !== current && reloadedFor !== current
}

let check: Promise<boolean> | undefined

/**
 * Reload this page when the server serves a newer build than the one it runs. True when the reload is
 * under way, so the caller can wait for it rather than show an error it is about to replace. Asked
 * once per page however many callers ask; a check that cannot reach the server says false.
 */
export function reloadIfStaleBundle(reason: string): Promise<boolean> {
  if (typeof document === "undefined" || typeof fetch === "undefined") return Promise.resolve(false)
  check ??= (async () => {
    const running = runningEntry()
    const current = await currentEntry()
    // No reload without the marker that stops the next one. Storage that refuses it blinds the gate in
    // index.html too, which counts in the same storage, so nothing would stop a reload that lands stale
    // again: such a page keeps the failure, and its Reload button.
    try {
      if (!isStale(running, current, sessionStorage.getItem(RELOADED_FOR))) return false
      sessionStorage.setItem(RELOADED_FOR, current!)
    } catch {
      return false
    }
    return navigate(null, { reason: `this page runs an older build than the server (${reason})` })
  })().catch(() => false)
  const asked = check
  // A check that found nothing to do is asked again next time: the server can be updated under a page
  // that was current a minute ago.
  void asked.then((reloading) => { if (!reloading && check === asked) check = undefined })
  return asked
}

/**
 * Asks at boot, and again whenever a chunk fails to load.
 *
 * At boot: a document that came out of the cache without asking the server is the one way to be a
 * build behind from the first frame, so only that load pays for the check. A browser that does not
 * report how its document arrived is checked too.
 *
 * On a failed chunk: Vite's build sends every dynamic import through its preload helper, which
 * announces a failure as `vite:preloadError` before handing it on, so one listener covers every chunk
 * the app loads, lazyModule's and the rest alike (the theme presets' runtime, Mermaid's diagrams).
 * The failure still reaches its caller; a reload, if one is due, replaces whatever that caller draws.
 */
export function watchForStaleBundle(): void {
  if (typeof window === "undefined") return
  window.addEventListener("vite:preloadError", () => void reloadIfStaleBundle("a chunk failed to load"))
  if (typeof performance === "undefined") return
  const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[]
  const fromCache = entry === undefined || entry.transferSize === undefined || entry.transferSize === 0
  if (fromCache) void reloadIfStaleBundle("its document came from the cache")
}
