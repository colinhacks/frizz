// A SMALL MAP THAT OUTLIVES A RELOAD, for what the board remembers per history entry or per thread.
//
// React-router keys each history entry and keeps that key in history.state, which a reload keeps, so
// Back after a reload returns to an entry the app has seen. Anything remembered against that key has to
// survive the reload too, or Back lands on the entry with its memory gone. Module variables did not: the
// phone board's open tab (lib/phoneTabMemory) and each list's scroll offset (lib/pageViewScroll) were
// both forgotten by a reload until 2026-12-01. Both now keep their memory here, in the tab's
// sessionStorage, which a reload keeps and a new browser tab starts without.
//
// A caller can hand it localStorage instead, to outlive the browser itself: the reader's place in each
// thread (lib/transcriptScrollMemory) does, because iOS kills a backgrounded Safari and reopening it is a
// reload with no sessionStorage. Every tab of the board shares that store, so a save WRITES ONLY WHAT THIS
// MAP CHANGED since it last saved, over whatever the store holds now: two tabs that each loaded the store,
// then saved in turn, used to leave only the later tab's copy, every entry the earlier one had added since
// lost.
//
// Bounded, the least recently set entry dropped first. A refused or corrupt store reads as empty and a
// refused write is dropped, so the map still remembers for as long as the page lasts.

export type SessionMap<V> = {
  get(key: string): V | undefined
  /** Sets `key`, making it the most recent, and drops the oldest past the bound. Not written until `save`. */
  set(key: string, value: V): void
  delete(key: string): void
  /** Writes what this map changed since its last save into the store, over what the store holds now. */
  save(): void
}

const tabStorage = (): Storage | undefined => (typeof sessionStorage === "undefined" ? undefined : sessionStorage)

export function sessionMap<V>(
  storageKey: string,
  max: number,
  isValue: (value: unknown) => value is V,
  storage: () => Storage | undefined = tabStorage,
): SessionMap<V> {
  const map = new Map<string, V>(load())
  // Set and deleted since the last save, oldest first; `undefined` is a delete.
  const changed = new Map<string, V | undefined>()

  function load(): [string, V][] {
    try {
      const rows: unknown = JSON.parse(storage()?.getItem(storageKey) ?? "[]")
      if (!Array.isArray(rows)) return []
      return rows.filter((row): row is [string, V] => Array.isArray(row) && typeof row[0] === "string" && isValue(row[1])).slice(-max)
    } catch {
      return []
    }
  }

  function touch(key: string, value: V | undefined): void {
    changed.delete(key)
    changed.set(key, value)
  }

  return {
    get: key => map.get(key),
    set(key, value) {
      map.delete(key)
      map.set(key, value)
      while (map.size > max) map.delete(map.keys().next().value as string)
      touch(key, value)
    },
    delete(key) {
      map.delete(key)
      touch(key, undefined)
    },
    save() {
      if (changed.size === 0) return
      const merged = new Map(load())
      for (const [key, value] of changed) {
        merged.delete(key)
        if (value !== undefined) merged.set(key, value)
      }
      while (merged.size > max) merged.delete(merged.keys().next().value as string)
      try {
        storage()?.setItem(storageKey, JSON.stringify([...merged]))
        changed.clear()
      } catch {
        // Refused or full: the map lasts as long as the page.
      }
    },
  }
}
