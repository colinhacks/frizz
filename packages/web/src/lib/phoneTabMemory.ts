// WHICH TAB THE PHONE BOARD HAD OPEN, kept two ways (MobileBoard):
//
//   · per scope — the tab the board last showed for this project (or All projects), for a board that
//     mounts on an entry it has never seen: Back from a thread's full-screen page mounts a new board.
//   · per history entry — react-router's location key, which Back returns and which lives in
//     history.state, so it outlives a reload. Back from the board the Projects tab opened comes back on
//     the Projects tab it was picked from.
//
// Both were module variables until 2026-12-01, so a reload forgot them: a reload on the Working tab
// opened the Queue, and a reload on a thread opened from the Working tab drew the Queue under it, which
// ← then landed on. Both now live in sessionStorage, which a reload keeps and a new browser tab does
// not, so a phone that opens Frizz afresh still opens on the Queue of the board it last showed
// (lib/phoneScope.ts).

const KEY = "frizz:phone-tabs"
// Enough for any history a person walks back through; the oldest entry goes first.
const MAX_ENTRIES = 100
// The key react-router reads for an entry it never keyed: a document's first entry, loaded cold (a
// bookmark, a typed URL, a hard navigation), carries only `idx`. Every such document shares it, so it is
// remembered for this document alone and never saved, or opening project b from a bookmark would open on
// the tab project a's cold entry last had. A reload of it falls back to the scope's tab.
const UNKEYED = "default"

type Saved<T extends string> = { kept: { scope: string; tab: T } | null; entries: [string, T][] }

export type PhoneTabMemory<T extends string> = {
  /** The tab for this entry, else the scope's last tab, else null. */
  initial(entryKey: string, scope: string | null): T | null
  /** The board on `entryKey` shows `tab`. */
  remember(entryKey: string, scope: string | null, tab: T): void
}

export function phoneTabMemory<T extends string>(
  tabs: readonly T[],
  storage: () => Storage | undefined = () => (typeof sessionStorage === "undefined" ? undefined : sessionStorage),
): PhoneTabMemory<T> {
  const isTab = (value: unknown): value is T => typeof value === "string" && (tabs as readonly string[]).includes(value)
  const saved = load()
  let kept = saved.kept
  const byEntry = new Map(saved.entries)

  function load(): Saved<T> {
    try {
      const raw = storage()?.getItem(KEY)
      const parsed = raw ? (JSON.parse(raw) as Partial<Saved<string>>) : null
      const k = parsed?.kept
      return {
        kept: k && typeof k.scope === "string" && isTab(k.tab) ? { scope: k.scope, tab: k.tab } : null,
        entries: Array.isArray(parsed?.entries)
          ? parsed.entries.filter((e): e is [string, T] => Array.isArray(e) && typeof e[0] === "string" && e[0] !== UNKEYED && isTab(e[1]))
          : [],
      }
    } catch {
      // Unreadable or refused (a private window): start empty, as a new tab does.
      return { kept: null, entries: [] }
    }
  }

  return {
    initial(entryKey, scope) {
      return byEntry.get(entryKey) ?? (kept && kept.scope === scope ? kept.tab : null)
    },
    remember(entryKey, scope, tab) {
      if (scope) kept = { scope, tab }
      // Re-inserted, so the Map's order is last use and the trim drops the stalest entry.
      byEntry.delete(entryKey)
      byEntry.set(entryKey, tab)
      while (byEntry.size > MAX_ENTRIES) byEntry.delete(byEntry.keys().next().value as string)
      try {
        const entries = [...byEntry].filter(([key]) => key !== UNKEYED)
        storage()?.setItem(KEY, JSON.stringify({ kept, entries } satisfies Saved<T>))
      } catch {
        // Refused or full: this document still remembers, and a reload opens on the Queue.
      }
    },
  }
}
