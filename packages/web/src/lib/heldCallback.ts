import { useRef, useState } from "react"

// A ROW'S CALLBACK IS ONE FUNCTION FOR AS LONG AS ITS ITEM IS LISTED, AND IT CALLS THE NEWEST ONE IT WAS HANDED.
//
// A list of running work (a thread's sub-agents, its shells, its watches) draws one memoized row per item
// and hands each a callback: open its drawer, clear it. Written inline, that callback is a new function on
// every render of the list, so the row's memo saw a changed prop on every board delta to the thread and
// drew the row again, whatever the row said. Held per item OBJECT it was not enough either: a sub-agent's or
// a shell's object is new whenever its live progress moves (its tool, its count of calls, its last output),
// which its row does not draw, and a live stack's shell rows still rendered 74 times in 15s.
//
// So a callback is held by `key`, which names the item and the action (the thread's slug, the item's id,
// "open" or "dismiss"). The function handed back for a key never changes, and calling it calls the function
// the list handed in on its latest render. A row the memo skipped therefore still acts on what the list read
// last (a drawer opens under the label it has now), and a key cannot go stale by leaving out something its
// function closes over (2026-12-18).
//
// The table is cleared once it holds HELD_MAX callbacks, which costs each row on screen one render when it
// next gets its callback, and keeps a long session from holding one for every item it ever listed.
const HELD_MAX = 2000
type Held = { call: (...args: never[]) => unknown; latest: (...args: never[]) => unknown }
const held = new Map<string, Held>()

/** A callback that returns a function is refused: it is the maker this took until 2026-12-18 (`() => () => open()`),
 *  which still typechecks as a callback, and called now it would build the function and never run it. */
type NotAMaker<F extends (...args: never[]) => unknown> = ReturnType<F> extends (...args: never[]) => unknown ? never : F

/** One function per `key`, the same on every call, which runs the `callback` handed in with that key most recently. */
export function heldCallback<F extends (...args: never[]) => unknown>(key: string, callback: NotAMaker<F>): F {
  const entry = held.get(key)
  if (entry) {
    entry.latest = callback
    return entry.call as F
  }
  if (held.size >= HELD_MAX) held.clear()
  const made: Held = { latest: callback, call: (...args) => made.latest(...args) }
  held.set(key, made)
  return made.call as F
}

/** A key for heldCallback from the action and the item it acts on, in order. */
export function heldKey(...parts: readonly unknown[]): string {
  return JSON.stringify(parts)
}

/**
 * The same, for ONE mounted component rather than a list's rows: a function that stays the same for as long
 * as the component is mounted and calls the `callback` of its latest render, or `undefined` while it is handed
 * none, so a control that is drawn only when it has a callback still comes and goes with it. For a parent that
 * re-renders on every board delta and hands a memoized control an inline function (ChatView ThreadHeader).
 * Not keyed by the thread, as heldCallback is: two surfaces can show one thread at once, and each acts on its own.
 */
export function useHeldCallback<F extends (...args: never[]) => unknown>(callback: F | undefined): F | undefined {
  const latest = useRef(callback)
  latest.current = callback
  const [call] = useState(() => ((...args: Parameters<F>) => latest.current?.(...args)) as F)
  return callback ? call : undefined
}
