// EVERY HISTORY ENTRY HAS A KEY OF ITS OWN, the one a document loads on included.
//
// React-router keys each entry it writes and keeps the key in history.state, but the entry a document
// first loads on gets only `idx` there, and an entry with no key reads as "default" (createBrowserHistory,
// react-router 8.3). So every cold load in a browser tab — a typed URL, a bookmark, a hard navigation —
// shared one key. The board's per-entry memories outlive a document (lib/sessionMap), so a board loaded
// that way read the tab and scroll offset an earlier document had left under "default".
//
// So the entry gets its own key before the router reads it. The router spreads history.state when it adds
// `idx`, so the key survives that write, and a reload finds it in history.state like any pushed entry's.
// Imported by routes.tsx ahead of createBrowserRouter, and by whatever reads the key at module scope.

/** The key of `h`'s current entry, after giving it one if it has none. */
export function stampEntryKey(h: Pick<History, "state" | "replaceState">): string {
  const state: unknown = h.state
  const key = state && typeof state === "object" ? (state as { key?: unknown }).key : undefined
  if (typeof key === "string") return key
  // getRandomValues, not randomUUID: a phone reaching Frizz over plain http on the LAN is not a secure
  // context, and randomUUID is undefined there.
  const fresh = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("")
  try {
    h.replaceState({ ...(state && typeof state === "object" ? state : {}), key: fresh }, "")
  } catch {
    // A refused write (a sandboxed frame): the entry stays "default", as react-router has it.
    return "default"
  }
  return fresh
}

/** The key of the history entry this document loaded on. */
export const loadedEntryKey = typeof history === "undefined" ? null : stampEntryKey(history)
