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
function runningEntry(): string | null {
  const script = document.querySelector<HTMLScriptElement>('script[type="module"][src]')
  return script ? script.getAttribute("src") : null
}

/** The entry module the server's current shell names, asked past every cache. */
async function currentEntry(): Promise<string | null> {
  const res = await fetch(location.pathname + location.search, { cache: "no-store", credentials: "same-origin" })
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
    let reloadedFor: string | null = null
    try { reloadedFor = sessionStorage.getItem(RELOADED_FOR) } catch { /* storage blocked: the gate in index.html still stops a loop */ }
    if (!isStale(running, current, reloadedFor)) return false
    try { sessionStorage.setItem(RELOADED_FOR, current!) } catch { /* as above */ }
    return navigate(null, { reason: `this page runs an older build than the server (${reason})` })
  })().catch(() => false)
  const asked = check
  // A check that found nothing to do is asked again next time: the server can be updated under a page
  // that was current a minute ago.
  void asked.then((reloading) => { if (!reloading && check === asked) check = undefined })
  return asked
}

/**
 * At boot: a document that came out of the cache without asking the server is the one way to be a
 * build behind from the first frame, so only that load pays for the check. A browser that does not
 * report how its document arrived is checked too.
 */
export function checkStaleBundleAtBoot(): void {
  if (typeof performance === "undefined") return
  const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[]
  const fromCache = entry === undefined || entry.transferSize === undefined || entry.transferSize === 0
  if (fromCache) void reloadIfStaleBundle("its document came from the cache")
}
