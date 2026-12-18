// A ROW'S CALLBACK IS THE SAME FUNCTION FOR AS LONG AS WHAT IT CLOSES OVER IS THE SAME.
//
// A list of running work (a thread's sub-agents, its shells, its watches) draws one memoized row per item
// and hands each a callback: open its drawer, clear it. Written inline, that callback is a new function on
// every render of the list, so the row's memo saw a changed prop on every board delta to the thread and
// drew the row again, whatever the row said. Held per item OBJECT it was not enough either: a sub-agent's or
// a shell's object is new whenever its live progress moves (its tool, its count of calls, its last output),
// which its row does not draw, and a live stack's shell rows still rendered 74 times in 15s.
//
// So a callback is held by `key`, which spells out everything it closes over (the thread's slug, the item's
// id, the label a drawer opens under), and is the same function for as long as those are the same.
//
// The table is cleared once it holds HELD_MAX callbacks, which costs each row on screen one render when it
// next gets its callback, and keeps a long session from holding one for every item it ever listed.
const HELD_MAX = 2000
const held = new Map<string, unknown>()

/** The function `make` returns, made once for `key` and handed back on every later call with that key. */
export function heldCallback<F extends (...args: never[]) => unknown>(key: string, make: () => F): F {
  let callback = held.get(key) as F | undefined
  if (!callback) {
    if (held.size >= HELD_MAX) held.clear()
    held.set(key, (callback = make()))
  }
  return callback
}

/** A key for heldCallback from the values its callback closes over, in order. */
export function heldKey(...parts: readonly unknown[]): string {
  return JSON.stringify(parts)
}
