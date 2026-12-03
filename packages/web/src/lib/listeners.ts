// ONE LISTENER SET FOR EVERY HAND-ROLLED STORE IN THE PAGE: a theme, a media query, a clock, a cache a
// `useSyncExternalStore` reads. Each kept its own `Set<() => void>` and told it with `forEach` or `for…of`
// until 2026-12-03, and both of those visit a listener added DURING the walk. A listener that subscribes
// again from inside its own callback is then told the same change again, subscribes again, and the walk
// never ends: lib/devicePixelRatio re-arms that way, and from frizz-server 0.15.67 to 0.15.70 a window
// that went back to a pixel ratio it had shown before pinned every Frizz tab in it at 100% CPU, drawing
// nothing (colinhacks/frizz#208).
//
// So a change reaches the listeners that were there when it happened, as a DOM event does: one added
// while the others are being told waits for the next change, and one removed is not told at all.
// `listeners.guard.test.ts` refuses a hand-rolled listener set anywhere else in the page.

export type Listeners = {
  /** Add a listener; the function it returns removes it. */
  subscribe(listener: () => void): () => void
  /** Tell every listener subscribed right now, skipping any a listener before it removed. */
  notify(): void
  readonly size: number
}

export function createListeners(): Listeners {
  const listeners = new Set<() => void>()
  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    notify() {
      for (const listener of [...listeners]) if (listeners.has(listener)) listener()
    },
    get size() {
      return listeners.size
    },
  }
}
