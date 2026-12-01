// A SMALL MAP THAT OUTLIVES A RELOAD, for what the board remembers per history entry.
//
// React-router keys each history entry and keeps that key in history.state, which a reload keeps, so
// Back after a reload returns to an entry the app has seen. Anything remembered against that key has to
// survive the reload too, or Back lands on the entry with its memory gone. Module variables did not: the
// phone board's open tab (lib/phoneTabMemory) and each list's scroll offset (lib/pageViewScroll) were
// both forgotten by a reload until 2026-12-01. Both now keep their memory here, in the tab's
// sessionStorage, which a reload keeps and a new browser tab starts without.
//
// Bounded, the least recently set entry dropped first. A refused or corrupt store reads as empty and a
// refused write is dropped, so the map still remembers for as long as the page lasts.

export type SessionMap<V> = {
  get(key: string): V | undefined
  /** Sets `key`, making it the most recent, and drops the oldest past the bound. Not written until `save`. */
  set(key: string, value: V): void
  delete(key: string): void
  /** Writes the map to sessionStorage. */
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

  function load(): [string, V][] {
    try {
      const rows: unknown = JSON.parse(storage()?.getItem(storageKey) ?? "[]")
      if (!Array.isArray(rows)) return []
      return rows.filter((row): row is [string, V] => Array.isArray(row) && typeof row[0] === "string" && isValue(row[1])).slice(-max)
    } catch {
      return []
    }
  }

  return {
    get: key => map.get(key),
    set(key, value) {
      map.delete(key)
      map.set(key, value)
      while (map.size > max) map.delete(map.keys().next().value as string)
    },
    delete(key) {
      map.delete(key)
    },
    save() {
      try {
        storage()?.setItem(storageKey, JSON.stringify([...map]))
      } catch {
        // Refused or full: the map lasts as long as the page.
      }
    },
  }
}
