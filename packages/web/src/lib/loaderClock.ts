// ONE WAIT, ONE CLOCK (2026-12-01). A slow open hands the loader from one mount to the next: a cold
// full-screen thread draws one while its route resolves, another while the thread view's chunk arrives, and
// a third while the transcript does. Each was its own `.frizz-loader`, so each restarted the 250ms delay
// and the fade-in from blank, and a mark already on screen dropped out and faded back at every handoff.
// Now every loader reads how long the wait it belongs to has been going, and starts its fade and its pen
// that far in. A wait is every loader mounted back to back: it starts when one mounts with none on screen
// and none gone in the last HANDOFF_MS, and it ends when the last one goes.

/** A loader that mounts this soon after the last one went belongs to the same wait. */
export const HANDOFF_MS = 200

export interface LoaderClock {
  /** How far into its wait a loader that mounts at `now` starts, in ms. Reads only: a render may run twice. */
  elapsed(now: number): number
  /** A loader went on screen at `now` (its mount effect). */
  enter(now: number): void
  /** A loader that entered went at `now`. */
  leave(now: number): void
}

export function createLoaderClock(): LoaderClock {
  let mounted = 0
  let startedAt = 0
  let lastGoneAt = Number.NEGATIVE_INFINITY
  const continuing = (now: number) => mounted > 0 || now - lastGoneAt <= HANDOFF_MS
  return {
    elapsed(now) {
      return continuing(now) ? now - startedAt : 0
    },
    enter(now) {
      if (!continuing(now)) startedAt = now
      mounted++
    },
    leave(now) {
      mounted = Math.max(0, mounted - 1)
      if (mounted === 0) lastGoneAt = now
    },
  }
}

/** The page's clock, shared by every FrizzLoader. */
export const loaderClock = createLoaderClock()
