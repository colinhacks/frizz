import { useSyncExternalStore } from "react"

// ONE MediaQueryList PER QUERY, shared by every component that asks it — the pattern lib/mobile.ts
// settled on for the phone query, opened up to any query. The project rail's width (lib/projectRail.ts)
// needed it first: the rail and the status row both ask it on one page, and it changes under a page that
// stays open when the window is dragged narrower.
//
// `useSyncExternalStore` for the reason mobile.ts gives: a state-plus-effect pair renders once with the
// wrong answer, which for the rail is a frame of the status row with the gear in it and then without.

type Entry = { media: MediaQueryList; listeners: Set<() => void> }
const entries = new Map<string, Entry>()

function entry(query: string): Entry | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null
  let found = entries.get(query)
  if (!found) {
    const media = window.matchMedia(query)
    const listeners = new Set<() => void>()
    media.addEventListener?.("change", () => listeners.forEach((listener) => listener()))
    found = { media, listeners }
    entries.set(query, found)
  }
  return found
}

/** The query's answer right now. False where there is no `matchMedia` (a test, SSR). */
function matchesMedia(query: string): boolean {
  return entry(query)?.media.matches ?? false
}

/** Subscribe to a query's changes. */
function subscribeMedia(query: string, callback: () => void): () => void {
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

