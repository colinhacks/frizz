// ROWS THAT ARRIVE AND LEAVE, RATHER than appearing and vanishing (2026-12-01). The phone's lists drew
// exactly the rows the board had, so a new ask was there between one frame and the next and every row
// under it jumped down, and a row swiped to Done went while its neighbors jumped up to fill the hole.
// Now a list keeps a row that has left on screen until it has folded away, grows a row that has arrived
// out of nothing, and slides a row that moved from where it was. The DOM side lives with the list
// (MobileBoard ThreadRows). This is the part that has no DOM: which rows to draw, in what order.

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
}

/** A row the list draws: one it has now, or one that has left and is still folding away. */
export interface ShownRow<T> {
  key: string
  item: T
  leaving: boolean
}

/**
 * The rows to draw: every row of `next`, in its order, with each row that was drawn before and is not in
 * `next` (and not in `drop`) kept where it was: after the row it followed last time, or first when no
 * row it followed is still here. A leaving row keeps the item it last had, since the board no longer has one.
 */
export function mergeShownRows<T>(
  prev: readonly ShownRow<T>[],
  next: readonly T[],
  keyOf: (item: T) => string,
  drop: ReadonlySet<string> = new Set(),
): ShownRow<T>[] {
  const nextKeys = new Set(next.map(keyOf))
  // Each leaving row, hung on the nearest earlier row that is still in the list ("" for the top).
  const after = new Map<string, ShownRow<T>[]>()
  let anchor = ""
  for (const row of prev) {
    if (nextKeys.has(row.key)) {
      anchor = row.key
      continue
    }
    if (drop.has(row.key)) continue
    const list = after.get(anchor) ?? []
    list.push({ key: row.key, item: row.item, leaving: true })
    after.set(anchor, list)
  }
  const out: ShownRow<T>[] = [...(after.get("") ?? [])]
  for (const item of next) {
    const key = keyOf(item)
    out.push({ key, item, leaving: false })
    out.push(...(after.get(key) ?? []))
  }
  return out
}
