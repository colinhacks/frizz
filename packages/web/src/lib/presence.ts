// A LIST WHOSE ITEMS ANIMATE IN AND OUT: what a keyed list needs so a row that leaves can play its exit
// before React drops it, and a row that arrives can be told apart from one that was there all along.
//
// Written for the follow-up questions a pick opens under a registered question (RegisteredQuestionCards):
// they used to pop in and out with the pick, so switching an answer made everything below jump. Each row
// carries a PHASE the markup turns into a transition:
//
//   static   — on screen and at rest. Every row present on the FIRST render is static, so a card that
//              opens with a pick already staged (a reload, a remount, a second surface) draws its
//              follow-ups in place rather than replaying their entrance.
//   entering — arrived after the first render; its enter transition is running. `settle` makes it static.
//   leaving  — gone from the list, still drawn while its exit runs. `settle` drops it. It keeps the place
//              it held, right after the row it followed, so a branch switch collapses the old rows where
//              they were while the new ones open beside them.
//
// A row that comes back while it is leaving is entering again, so the transition reverses from wherever
// it got to instead of finishing the exit first.

import { useCallback, useState } from "react"

export type PresencePhase = "static" | "entering" | "leaving"

export interface PresenceEntry<T> {
  key: string
  item: T
  phase: PresencePhase
}

/** The rows to draw: `next` in its own order, each phased against what was drawn before (`shown`, or null
 *  on the first render), with every row that left kept as `leaving` after the row it followed. Idempotent:
 *  merging its own result with the same `next` returns the same rows. */
export function mergePresence<T>(shown: readonly PresenceEntry<T>[] | null, next: readonly T[], keyOf: (item: T) => string): PresenceEntry<T>[] {
  if (shown === null) return next.map((item) => ({ key: keyOf(item), item, phase: "static" }))
  const before = new Map(shown.map((entry) => [entry.key, entry]))
  const out: PresenceEntry<T>[] = next.map((item) => {
    const key = keyOf(item)
    const was = before.get(key)
    return { key, item, phase: was && was.phase !== "leaving" ? was.phase : "entering" }
  })
  const kept = new Set(out.map((entry) => entry.key))
  // Each row that left goes back in right after the row it followed in `shown` — which is already in
  // `out`, whether it stayed or left itself, because `shown` is walked in order — or first if it led.
  let after: string | null = null
  for (const entry of shown) {
    if (!kept.has(entry.key)) {
      const at = after === null ? 0 : out.findIndex((e) => e.key === after) + 1
      out.splice(at, 0, entry.phase === "leaving" ? entry : { ...entry, phase: "leaving" })
      kept.add(entry.key)
    }
    after = entry.key
  }
  return out
}

/** Hand back a row whose transition has finished: an entering row comes to rest, a leaving row goes. */
export function settlePresence<T>(shown: readonly PresenceEntry<T>[], key: string): readonly PresenceEntry<T>[] {
  const entry = shown.find((e) => e.key === key)
  if (!entry || entry.phase === "static") return shown
  if (entry.phase === "leaving") return shown.filter((e) => e.key !== key)
  return shown.map((e) => (e.key === key ? { ...e, phase: "static" } : e))
}

const signature = (entries: readonly PresenceEntry<unknown>[] | null) => entries?.map((e) => `${e.key}:${e.phase}`).join("\n") ?? null

/** `items`, phased for an enter and exit transition (mergePresence). The caller draws every entry, gives a
 *  leaving one no way to be interacted with, and calls `settle(key)` when an entry's transition ends. */
export function usePresence<T>(items: readonly T[], keyOf: (item: T) => string): { entries: PresenceEntry<T>[]; settle: (key: string) => void } {
  const [shown, setShown] = useState<readonly PresenceEntry<T>[] | null>(null)
  const entries = mergePresence(shown, items, keyOf)
  // Stored only when a row arrives, leaves or changes phase — `items` is usually a fresh array of fresh
  // objects every render, and storing each one would re-render forever. The rows drawn are always the
  // fresh ones; only a leaving row comes from the store, as it was when the list last changed.
  if (signature(entries) !== signature(shown)) setShown(entries)
  const settle = useCallback((key: string) => setShown((prev) => (prev ? settlePresence(prev, key) : prev)), [])
  return { entries, settle }
}
