import { profileGridSelectionKey, type ProfileGridSelection } from "./profileGrid.ts"

// THE PHONE MODEL SHEET'S "RECENT" STRIP — the last few `{ provider, model, effort }` picks this browser
// committed through the sheet (components/MobileModelSheet.tsx), most recent first.
//
// The sheet's main path on a phone is "go back to what I had": switch a thread to a cheap model for a
// quick job, then back to Opus. Before the strip, that was a tab, a scroll and an effort tap every time;
// a recent chip is one tap, and it commits and closes like an effort chip does.
//
// PER VIEWER, in localStorage, not the server's settings: it is how one phone remembers its own habits,
// like the rail's folds (lib/sidebarBands.ts), and a second device should not inherit a strip it never
// picked. Every read and write is wrapped, because storage can be missing (a private window, blocked site
// data, a test runner) or throw on access, and the sheet must work without it: a failed read is an empty
// strip, and a failed write is a pick that is simply not remembered.
//
// The store keeps more than the strip shows (STORED), because the sheet filters at render time: a pick
// whose provider is not installed here, or that equals the current value, is skipped, and the strip
// should still find three to show.

const KEY = "frizz.mobileModelRecent.v1"

/** How many picks the strip shows. */
export const RECENT_SHOWN = 3
/** How many picks are kept, so the strip still fills after it drops the current and unknown ones. */
export const RECENT_STORED = 8

/** A parsed stored list: anything malformed reads as no picks, never as an error. */
export function parseRecentPicks(raw: string | null): ProfileGridSelection[] {
  if (!raw) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const picks: ProfileGridSelection[] = []
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue
    const { provider, model, effort } = entry as Record<string, unknown>
    if (typeof provider !== "string" || !provider || typeof model !== "string" || !model || typeof effort !== "string") continue
    picks.push({ provider, model, effort })
  }
  return dedupe(picks).slice(0, RECENT_STORED)
}

/** `pick` at the front of `list`, with any earlier copy of it dropped. Pure. */
export function pushRecentPick(list: readonly ProfileGridSelection[], pick: ProfileGridSelection): ProfileGridSelection[] {
  const key = profileGridSelectionKey(pick)
  return [{ provider: pick.provider, model: pick.model, effort: pick.effort }, ...list.filter((entry) => profileGridSelectionKey(entry) !== key)]
    .slice(0, RECENT_STORED)
}

function dedupe(list: readonly ProfileGridSelection[]): ProfileGridSelection[] {
  const seen = new Set<string>()
  return list.filter((entry) => {
    const key = profileGridSelectionKey(entry)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** This browser's stored picks, most recent first. Empty when storage is missing or unreadable. */
export function readRecentPicks(): ProfileGridSelection[] {
  try {
    return typeof localStorage === "undefined" ? [] : parseRecentPicks(localStorage.getItem(KEY))
  } catch {
    return []
  }
}

/** Remember `picks` in order, the last one as the most recent. Returns the stored list (or what it would
 *  have been, when storage refuses the write). */
export function recordRecentPicks(...picks: ProfileGridSelection[]): ProfileGridSelection[] {
  let next = readRecentPicks()
  for (const pick of picks) next = pushRecentPick(next, pick)
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // Quota, a private window, blocked site data: the pick is not remembered, and nothing else changes.
  }
  return next
}

/** Test hook: forget every stored pick. */
export function clearRecentPicks(): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(KEY)
  } catch {
    // As above.
  }
}

export const RECENT_PICKS_STORAGE_KEY = KEY
