import { useSyncExternalStore } from "react"
import { createListeners, type Listeners } from "./listeners.ts"

// ONE MediaQueryList PER QUERY, shared by every component that asks it — the pattern lib/mobile.ts
// settled on for the phone query, opened up to any query. The project rail's width (lib/projectRail.ts)
// and the installed app window's display mode (lib/displayMode.ts) are the two that needed it: both are
// asked by several components on one page, and both can change under a page that stays open (a window
// dragged narrower, a tab installed as an app).
//
// `useSyncExternalStore` for the reason mobile.ts gives: a state-plus-effect pair renders once with the
// wrong answer, which for the rail is a frame of the status row with the gear in it and then without.

type Entry = { media: MediaQueryList; listeners: Listeners }
const entries = new Map<string, Entry>()

// Each query's listeners are a lib/listeners.ts set: lib/devicePixelRatio subscribes again from inside its
// own callback, and a hand-rolled `forEach` here turned that into a loop that hung every tab (colinhacks/frizz#208).

function entry(query: string): Entry | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null
  let found = entries.get(query)
  if (!found) {
    const media = window.matchMedia(query)
    const listeners = createListeners()
    media.addEventListener?.("change", listeners.notify)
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
  return found.listeners.subscribe(callback)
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
