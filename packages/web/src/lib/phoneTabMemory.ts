// WHICH TAB THE PHONE BOARD OPENS ON (MobileBoard). One rule:
//
//   A history entry opens on the tab it last showed. Any other board opens on its Queue if the row that
//   opened it showed asks, else on the last LIST tab (Queue, Working or Pinned) this browser tab showed,
//   in any project or All projects, and on the Queue if it has shown none.
//
// Every way onto a board is one of these. Back, Forward and a reload return to an entry, so Back from
// the board the Projects tab opened comes back on the Projects tab it was picked from, and a reload on a
// thread opened from the Working tab still has Working under it. A project picked in the Projects tab, All
// projects, a deep link and a notification's thread are boards on a new entry, so they open on the list
// that was open: the list tabs say WHICH list and the Projects tab says WHOSE, so changing whose keeps
// which, unless the row picked showed asks: that badge is why it was tapped, and the asks are on the Queue
// (ASKS_LANDING). The checked project in the Projects tab is the board already there, and goes back to that list
// too. A new browser tab has shown nothing, so a phone that opens Frizz afresh opens on the Queue of the
// board it last showed (lib/phoneScope.ts). The Projects tab is never carried: it picks a board, it is not
// one.
//
// CHANGED 2026-12-02 (colinhacks/frizz#168): picking another project opened its Queue whatever list was
// open, so walking the Working tab through three projects took a Working tap after every pick. A third reading, the last tab of the
// last project, went with it: it differed from the last list tab only after the Projects tab.
//
// Both were module variables until 2026-12-01, so a reload forgot them: a reload on the Working tab
// opened the Queue, and a reload on a thread opened from the Working tab drew the Queue under it, which
// ← then landed on. They now outlive a reload (lib/sessionMap), and a new browser tab starts without them.
//
// Not in history.state: the last list tab belongs to no one entry, and an entry's state is only written
// by navigating, which a tab switch does not.
//
// The Working and Queue tabs' switches (Running · Snoozed · Done, Needs you · Finished · Resting) are kept
// by the same rule, each under its own `name` (2026-12-02): Back from a thread opened from the Done list
// comes back on the Done list, and picking another project keeps the list that was picked, as it keeps the
// tab.

import { sessionMap } from "./sessionMap.ts"

// Enough for any history a person walks back through; the oldest entry goes first.
const MAX_ENTRIES = 100

// The last list tab is one value, kept as the one row of a sessionMap under this key.
const LAST_LIST = "last"

/** The history state a row showing asks opens its board with: the board lands on its Queue (MobileProjectRows). */
export const ASKS_LANDING = { phoneLanding: "asks" } as const

/** Whether an entry's history state is ASKS_LANDING. */
export function landsOnAsks(state: unknown): boolean {
  return typeof state === "object" && state !== null && (state as { phoneLanding?: unknown }).phoneLanding === "asks"
}

export type PhoneTabMemory<T extends string> = {
  /** The tab for this entry, else `landing`, else the last list tab, else null. */
  initial(entryKey: string, landing?: T | null): T | null
  /** The board on `entryKey` shows `tab`. */
  remember(entryKey: string, tab: T): void
  /** The last list tab shown, else null. */
  lastList(): T | null
}

/** `lists` are the tabs a board on a new entry opens on: every tab but the Projects tab. */
export function phoneTabMemory<T extends string>(
  tabs: readonly T[],
  lists: readonly T[],
  storage?: () => Storage | undefined,
  /** The storage keys' name: two memories under one name would overwrite each other. */
  name = "phoneTab",
): PhoneTabMemory<T> {
  const isTab = (value: unknown): value is T => typeof value === "string" && (tabs as readonly string[]).includes(value)
  const isList = (value: unknown): value is T => isTab(value) && lists.includes(value)
  const byEntry = sessionMap(`frizz.${name}.entries`, MAX_ENTRIES, isTab, storage)
  const last = sessionMap(`frizz.${name}.lastList`, 1, isList, storage)
  return {
    initial: (entryKey, landing = null) => byEntry.get(entryKey) ?? landing ?? last.get(LAST_LIST) ?? null,
    remember(entryKey, tab) {
      if (isList(tab)) {
        last.set(LAST_LIST, tab)
        last.save()
      }
      byEntry.set(entryKey, tab)
      byEntry.save()
    },
    lastList: () => last.get(LAST_LIST) ?? null,
  }
}
