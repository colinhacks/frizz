import { useEffect } from "react"

// A FINGER THAT DRIFTS A FEW PIXELS IS STILL A TAP, AND NO LISTENER MAY CANCEL IT.
//
// iOS Safari drops a tap once the page cancels any touchmove of it: no click follows, however short the
// move. A modal surface's scroll lock (react-remove-scroll, in every Radix dialog) cancels each move that
// nothing under the finger can scroll, and a phone's bottom sheet is usually short enough that nothing in
// it scrolls. So on the answer sheet and the comment sheet a tap landed only if the finger never moved at
// all: a drift of 1px lost it, on every option and every footer button (iOS 27.2, 10 of 10 drifting taps,
// 2026-12-19). A comment sheet holding words also refuses its scrim and a swipe, so with its buttons dead
// too the thread under it could not be reached.
//
// So a single finger's moves are kept from the page until it has left the spot it landed on by more than
// TAP_DRIFT_PX, by a window capture listener that stops them before the lock, or any other listener, sees
// them. From the first move past that the drag is the page's for the rest of its length, coming back to
// where it started included, and the lock cancels it as before. It still can: Safari takes about 10pt to
// call a drag a scroll, and lets the page cancel it until then, so the page under a sheet stays still
// (measured with slow, fast and sideways-first drags, 2026-12-19). Chrome reports no move at all until a
// drag is past its own slop.
//
// Every touchmove listener misses those first moves, as lib/edgeSwipe's do. The ones here that read a drag
// have a slop of their own to cross first (a sheet's swipe down, a held row), and the transcript's reader
// tracking is marked by the touchstart already. A second finger is a pinch, and is never held back.

/** How far a finger may drift and still be a tap: lib/longPress.ts holds a press to the same 8px. */
export const TAP_DRIFT_PX = 8

/** One touch at a time: whether each of its moves is still the drift of a tap. Pure, apart from the state it holds. */
export function tapDriftTracker() {
  let tap: { x: number; y: number } | null = null
  return {
    start(x: number, y: number, fingers: number): void {
      tap = fingers === 1 ? { x, y } : null
    },
    /** Whether this move is kept from the page. The first one that is not hands the touch over for good. */
    move(x: number, y: number, fingers: number): boolean {
      if (tap && (fingers !== 1 || Math.hypot(x - tap.x, y - tap.y) > TAP_DRIFT_PX)) tap = null
      return tap !== null
    },
  }
}

/** Mounted once, by PageHosts. */
export function useTapsSurviveDrift(): void {
  useEffect(() => {
    const tracker = tapDriftTracker()
    const onStart = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (touch) tracker.start(touch.clientX, touch.clientY, event.touches.length)
    }
    const onMove = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (touch && tracker.move(touch.clientX, touch.clientY, event.touches.length)) event.stopPropagation()
    }
    // Passive: this never cancels anything, it only keeps the drift from the listeners that would.
    window.addEventListener("touchstart", onStart, { capture: true, passive: true })
    window.addEventListener("touchmove", onMove, { capture: true, passive: true })
    return () => {
      window.removeEventListener("touchstart", onStart, true)
      window.removeEventListener("touchmove", onMove, true)
    }
  }, [])
}
