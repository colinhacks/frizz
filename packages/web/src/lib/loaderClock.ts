// ONE WAIT, ONE CLOCK (2026-12-01). A slow open hands its placeholder from one mount to the next: a cold
// full-screen thread draws one while its route resolves, another while the thread view's chunk arrives, and
// a third while the transcript does. Each mount was its own loader once, so each restarted the 250ms delay
// and the fade-in from blank, and what was already on screen dropped out and faded back at every handoff.
// Now every placeholder reads how long the wait it belongs to has been going, and starts its fade that far
// in (Skeleton.tsx useSkeletonReveal). A wait is every placeholder mounted back to back: it starts when one
// mounts with none on screen and none gone in the last HANDOFF_MS, and it ends when the last one goes.

/** A placeholder that mounts this soon after the last one went belongs to the same wait. */
export const HANDOFF_MS = 200

export interface LoaderClock {
  /** How far into its wait a placeholder that mounts at `now` starts, in ms. Reads only: a render may run twice. */
  elapsed(now: number): number
  /** A placeholder went on screen at `now` (its mount effect). */
  enter(now: number): void
  /** A placeholder that entered went at `now`. */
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

// ONE CLOCK PER KIND OF WAIT, named by the placeholder's label. A thread's route, chunk and transcript waits
// are one wait on one spot, so they share "Loading thread". The board's wait is a different one: sharing its
// clock put a slow board's elapsed time on the thread loader that mounted as the board landed, so a 40px mark
// popped in at full opacity beside the fading board mark for the frames a transcript took (measured
// 2026-12-01, a 2s board on the pane and on the phone's drawer).
const clocks = new Map<string, LoaderClock>()

/** The clock every placeholder with this label shares. */
export function loaderClockFor(label: string): LoaderClock {
  let clock = clocks.get(label)
  if (!clock) clocks.set(label, (clock = createLoaderClock()))
  return clock
}
