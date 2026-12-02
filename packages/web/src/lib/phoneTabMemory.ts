// WHICH TAB THE PHONE BOARD HAD OPEN, kept three ways (MobileBoard):
//
//   · per history entry — react-router's location key, which Back returns. Back from the board the
//     Projects tab opened comes back on the Projects tab it was picked from.
//   · per scope — the tab the board last showed for this project (or All projects), for a board that
//     mounts on an entry it has never seen: Back from a thread's full-screen page mounts a new board. Only
//     the last scope.
//   · the carried tab — the last LIST tab (Queue, Working or Pinned) shown in any scope, for a board of
//     another scope. Picking a project in the Projects tab opens it on the list that was open before:
//     the list tabs say WHICH list and the Projects tab says WHOSE, so changing whose keeps which.
//
// CHANGED 2026-12-02: picking another project opened its Queue whatever list was open, so walking the
// Working tab through three projects took a Working tap after every pick (Lubos: "this would function as
// a filter on the tab"). A project with asks still says so on its row and on the Queue tab's badge.
//
// All three were module variables until 2026-12-01, so a reload forgot them: a reload on the Working tab
// opened the Queue, and a reload on a thread opened from the Working tab drew the Queue under it, which
// ← then landed on. They now outlive a reload (lib/sessionMap), and a new browser tab still starts
// without them, so a phone that opens Frizz afresh opens on the Queue of the board it last showed
// (lib/phoneScope.ts).
//
// Not in history.state: the per-scope and carried tabs belong to no one entry, and an entry's state is
// only written by navigating, which a tab switch does not.

import { sessionMap } from "./sessionMap.ts"

// Enough for any history a person walks back through; the oldest entry goes first.
const MAX_ENTRIES = 100

// The carried tab is one value, kept as the one row of a sessionMap under this key.
const CARRIED = "carried"

export type PhoneTabMemory<T extends string> = {
  /** The tab for this entry, else the scope's last tab, else the carried tab, else null. */
  initial(entryKey: string, scope: string | null): T | null
  /** The board on `entryKey` shows `tab`. */
  remember(entryKey: string, scope: string | null, tab: T): void
  /** The last of the `carried` tabs shown, in any scope, else null. */
  carried(): T | null
}

/** `carried` are the tabs a board of another scope opens on: the lists, not the Projects tab itself. */
export function phoneTabMemory<T extends string>(tabs: readonly T[], carried: readonly T[], storage?: () => Storage | undefined): PhoneTabMemory<T> {
  const isTab = (value: unknown): value is T => typeof value === "string" && (tabs as readonly string[]).includes(value)
  const isCarried = (value: unknown): value is T => isTab(value) && carried.includes(value)
  const byEntry = sessionMap("frizz.phoneTab.entries", MAX_ENTRIES, isTab, storage)
  const byScope = sessionMap("frizz.phoneTab.scope", 1, isTab, storage)
  const last = sessionMap("frizz.phoneTab.carried", 1, isCarried, storage)
  return {
    initial(entryKey, scope) {
      return byEntry.get(entryKey) ?? (scope === null ? undefined : byScope.get(scope)) ?? last.get(CARRIED) ?? null
    },
    remember(entryKey, scope, tab) {
      if (scope) {
        byScope.set(scope, tab)
        byScope.save()
      }
      if (isCarried(tab)) {
        last.set(CARRIED, tab)
        last.save()
      }
      byEntry.set(entryKey, tab)
      byEntry.save()
    },
    carried: () => last.get(CARRIED) ?? null,
  }
}
