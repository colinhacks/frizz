import { useSyncExternalStore } from "react"

// ONE MediaQueryList PER QUERY, shared by every component that asks it — the pattern lib/mobile.ts
// settled on for the phone query, opened up to any query. The project rail's width (lib/projectRail.ts)
// and the installed app window's display mode (lib/displayMode.ts) are the two that needed it: both are
// asked by several components on one page, and both can change under a page that stays open (a window
// dragged narrower, a tab installed as an app).
//
// `useSyncExternalStore` for the reason mobile.ts gives: a state-plus-effect pair renders once with the
// wrong answer, which for the rail is a frame of the status row with the gear in it and then without.

type Entry = { media: MediaQueryList; listeners: Set<() => void> }
const entries = new Map<string, Entry>()

// A CHANGE REACHES THE LISTENERS THAT WERE THERE WHEN IT HAPPENED, as a DOM event does: a listener
// added while one is being told is not told this time, and one removed is not told at all. `Set.forEach`
// does neither. It visits what is added during the walk, so a listener that subscribes again from its own
// callback (lib/devicePixelRatio re-arms at the new ratio) was handed the change again, subscribed again,
// and the loop never ended: from frizz-server 0.15.67 to 0.15.70 a window that went back to a pixel ratio
// it had shown before pinned every Frizz tab in it at 100% CPU, drawing nothing (2026-12-03).
function notify(listeners: Set<() => void>): void {
  for (const listener of [...listeners]) if (listeners.has(listener)) listener()
}

function entry(query: string): Entry | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null
  let found = entries.get(query)
  if (!found) {
    const media = window.matchMedia(query)
    const listeners = new Set<() => void>()
    media.addEventListener?.("change", () => notify(listeners))
    found = { media, listeners }
    entries.set(query, found)
  }
  return found
}

/** The query's answer right now, for code outside React (lib/displayMode.ts isAppWindow, read by a key
 * handler). False where there is no `matchMedia` (a test, SSR). */
export function matchesMedia(query: string): boolean {
  return entry(query)?.media.matches ?? false
}

/** Subscribe to a query's changes, for code outside React. */
export function subscribeMedia(query: string, callback: () => void): () => void {
  const found = entry(query)
  if (!found) return () => {}
  found.listeners.add(callback)
  return () => found.listeners.delete(callback)
}

/** A query's answer, following its changes. False on the server and in a test with no `matchMedia`. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (callback) => subscribeMedia(query, callback),
    () => matchesMedia(query),
    () => false,
  )
}


/** Forget every cached MediaQueryList. Only for tests that swap `window.matchMedia` between cases. */
export function resetMediaQueriesForTest(): void {
  entries.clear()
}
