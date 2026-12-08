// A SMOOTH JUMP THE PAGE ASKED FOR IS ON ITS WAY. The transcript writes a scroll correction in the frame a
// row above the reader measures (ChatView, THE PAGE'S OWN SCROLL HOLDS NOTHING BACK), and an instant write
// cuts a smooth scroll short where it stands: a jump to a question or a comment, with one row above it
// growing 40px on the way, stopped 1,258px short of the passage it was taking the reader to (headless, the
// virtualizer's iOS path, 2026-12-08). So whatever starts a smooth scroll in the transcript goes through
// here, and the correction waits, as virtual-core's own iOS path would have it wait, until the scroll has
// been quiet for 150ms (its `isScrollingResetDelay`).

const QUIET_MS = 150

interface Flight {
  lastAt: number
  end: () => void
}

const flights = new WeakMap<Element, Flight>()

/** Mark `scroller` as moving under a smooth scroll the page asked for, from now until its scroll events have
 *  been quiet for 150ms. */
export function markSmoothScroll(scroller: Element | null | undefined): void {
  if (!scroller) return
  const known = flights.get(scroller)
  if (known) {
    known.lastAt = performance.now()
    return
  }
  const flight: Flight = {
    lastAt: performance.now(),
    end: () => {
      scroller.removeEventListener("scroll", moved)
      flights.delete(scroller)
    },
  }
  // A scroll after the quiet is not this jump's: it ends the mark, so a later instant scroll cannot revive a
  // finished jump and hold its corrections back.
  const moved = () => {
    const now = performance.now()
    if (now - flight.lastAt >= QUIET_MS) flight.end()
    else flight.lastAt = now
  }
  scroller.addEventListener("scroll", moved, { passive: true })
  flights.set(scroller, flight)
}

/** Whether a smooth scroll the page asked for may still be moving `scroller`. */
export function smoothScrollInFlight(scroller: Element | null | undefined): boolean {
  const flight = scroller ? flights.get(scroller) : undefined
  if (!flight) return false
  if (performance.now() - flight.lastAt < QUIET_MS) return true
  flight.end()
  return false
}

/** `element.scrollIntoView` with a smooth motion, marked on the transcript scroller it sits in. */
export function smoothScrollIntoView(element: Element | null | undefined, options: ScrollIntoViewOptions): void {
  if (!element) return
  markSmoothScroll(element.closest("[data-drawer-transcript-scroll]"))
  element.scrollIntoView({ ...options, behavior: "smooth" })
}
