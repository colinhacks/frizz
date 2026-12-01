// WHICH TAB THE PHONE BOARD HAD OPEN, kept two ways (MobileBoard):
//
//   · per history entry — react-router's location key, which Back returns. Back from the board the
//     Projects tab opened comes back on the Projects tab it was picked from.
//   · per scope — the tab the board last showed for this project (or All projects), for a board that
//     mounts on an entry it has never seen: Back from a thread's full-screen page mounts a new board. Only
//     the last scope, so picking another project in the Projects tab opens that project's Queue.
//
// Both were module variables until 2026-12-01, so a reload forgot them: a reload on the Working tab
// opened the Queue, and a reload on a thread opened from the Working tab drew the Queue under it, which
// ← then landed on. Both now outlive a reload (lib/sessionMap), and a new browser tab still starts
// without them, so a phone that opens Frizz afresh opens on the Queue of the board it last showed
// (lib/phoneScope.ts).
//
// Not in history.state: the per-scope tab belongs to no one entry, and an entry's state is only written
// by navigating, which a tab switch does not.

import { sessionMap } from "./sessionMap.ts"

// Enough for any history a person walks back through; the oldest entry goes first.
const MAX_ENTRIES = 100

export type PhoneTabMemory<T extends string> = {
  /** The tab for this entry, else the scope's last tab, else null. */
  initial(entryKey: string, scope: string | null): T | null
  /** The board on `entryKey` shows `tab`. */
  remember(entryKey: string, scope: string | null, tab: T): void
}

export function phoneTabMemory<T extends string>(tabs: readonly T[], storage?: () => Storage | undefined): PhoneTabMemory<T> {
  const isTab = (value: unknown): value is T => typeof value === "string" && (tabs as readonly string[]).includes(value)
  const byEntry = sessionMap("frizz.phoneTab.entries", MAX_ENTRIES, isTab, storage)
  const byScope = sessionMap("frizz.phoneTab.scope", 1, isTab, storage)
  return {
    initial(entryKey, scope) {
      return byEntry.get(entryKey) ?? (scope === null ? undefined : byScope.get(scope)) ?? null
    },
    remember(entryKey, scope, tab) {
      if (scope) {
        byScope.set(scope, tab)
        byScope.save()
      }
      byEntry.set(entryKey, tab)
      byEntry.save()
    },
  }
}
