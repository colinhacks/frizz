import { useEffect } from "react"

// A DRAG FROM THE SCREEN'S EDGE IS THE BROWSER'S BACK SWIPE, AND NO SCROLL LOCK MAY CANCEL IT.
//
// iOS Safari goes back on a drag in from the left edge, and forward on one in from the right, and since
// iOS 13.4 a page that cancels the touch can veto it. A phone's full-screen surfaces (the thread, and
// every sheet over it) are modal, and their react-remove-scroll lock cancels any drag that nothing under
// the finger can scroll in its direction (its document `touchmove` listener, `shouldCancelEvent`). Nothing
// in a transcript scrolls sideways, so every edge swipe on an open thread was cancelled at its first move
// and Safari never went back, while the board, which holds no lock, went back as it should.
//
// So while a single-finger drag that started in an edge strip still heads inward, more across than down,
// a window capture listener stops its touchmoves before any other listener sees them. The history the
// swipe pops is what closes the thread or the sheet (lib/router, lib/backDismiss): the same path as the
// browser's Back button, the header's ← and Android's back gesture.
//
// Every touchmove listener misses those moves, not only the lock's. Pointer events still arrive. Two
// listeners are affected, and both can live without them: the transcript's `markTouchIntent` (ChatView),
// which its touchstart already marks, and the keyboard pan guard (lib/touchPanGuard). Without the guard,
// an edge drag with the keyboard up can pan the page, but only where Safari has no history to swipe back
// to. A touch-driven gesture added later misses them too.
//
// ONCE THE DRAG STOPS READING AS THE SWIPE IT IS THE PAGE'S for the rest of its length, and is never taken
// back. Where the browser took the swipe this never happens, since the page gets a `touchcancel` and no
// more moves; where it did not (no page to go back to, an in-app browser without the gesture), a drag
// whose first few pixels went sideways and which then turns down reaches the page's listeners again, a
// sheet's own drag-to-close among them. They can no longer cancel it, though: Chrome stops letting a drag
// be cancelled once a move of it went uncancelled (measured 2026-12-01 with touch emulation), so a drag
// that starts at the edge, first moves sideways and then pans the page is the one case this gives up. A
// drag's first reported move can be a pixel or two, so a decision made once on it handed whole scrolls past
// the lock.
//
// AN ELEMENT THAT CLAIMS SIDEWAYS DRAGS KEEPS THEM. A drag that starts on an element whose `touch-action`
// allows no horizontal pan (the lightbox's stage is `none`, and pages through pictures on pointer
// events) said up front that every such drag is its own, and the lock's cancel is what kept Safari's
// swipe off it. Passing that drag through made a swipe to the previous picture from the left strip
// go Back and close the viewer instead, so it stays the page's.
//
// AN APP ON AN IPHONE'S HOME SCREEN HAS THE SWIPE TOO. Leaving it to the lock there, as this did until
// 2027-01-01, canceled every straight swipe; only one that began a pixel up or down went back (iOS 27.3).

/** How far in from either edge a drag still counts as the browser's swipe: Safari starts it within about 20pt. */
export const EDGE_PX = 24

/** Whether a drag that started at `x`, on a page `width` wide, and has moved by (`dx`, `dy`) is an edge swipe. Pure. */
export function isEdgeSwipe(x: number, width: number, dx: number, dy: number): boolean {
  if (Math.abs(dx) < Math.abs(dy) || dx === 0) return false
  if (x <= EDGE_PX) return dx > 0
  if (x >= width - EDGE_PX) return dx < 0
  return false
}

/** Whether a computed `touch-action` keeps horizontal panning from the browser, claiming sideways drags for the element. Pure. */
export function claimsSidewaysDrag(touchAction: string): boolean {
  if (touchAction === "auto" || touchAction === "manipulation" || touchAction === "") return false
  return !/\bpan-(x|left|right)\b/.test(touchAction)
}

function insideSidewaysClaim(target: EventTarget | null): boolean {
  for (let el = target instanceof Element ? target : null; el; el = el.parentElement) {
    if (claimsSidewaysDrag(getComputedStyle(el).touchAction)) return true
  }
  return false
}

/** One drag at a time: whether each of its moves is kept from the page. Pure, apart from the state it holds. */
export function edgeSwipeTracker() {
  let drag: { x: number; y: number; width: number } | null = null
  return {
    start(x: number, y: number, width: number, fingers: number): void {
      drag = fingers === 1 && x >= 0 && (x <= EDGE_PX || x >= width - EDGE_PX) ? { x, y, width } : null
    },
    armed(): boolean {
      return drag !== null
    },
    /** Whether this move is stopped. The first one that is not hands the drag to the page for good. */
    move(x: number, y: number, fingers: number): boolean {
      if (!drag) return false
      const dx = x - drag.x
      const dy = y - drag.y
      if (fingers !== 1) drag = null
      else if (!dx && !dy) return false
      else if (!isEdgeSwipe(drag.x, drag.width, dx, dy)) drag = null
      return drag !== null
    },
    end(fingersLeft: number): void {
      if (fingersLeft === 0) drag = null
    },
  }
}

/** Mounted once, by PageHosts. */
export function useEdgeSwipePassThrough(): void {
  useEffect(() => {
    const tracker = edgeSwipeTracker()
    const onStart = (event: TouchEvent) => {
      const touch = event.touches[0]
      tracker.start(touch?.clientX ?? -1, touch?.clientY ?? -1, window.innerWidth, event.touches.length)
      // Read only for a drag the tracker kept, so a touch anywhere else costs no style reads.
      if (tracker.armed() && insideSidewaysClaim(event.target)) tracker.end(0)
    }
    const onMove = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (touch && tracker.move(touch.clientX, touch.clientY, event.touches.length)) event.stopPropagation()
      else if (!touch) tracker.end(0)
    }
    const onEnd = (event: TouchEvent) => tracker.end(event.touches.length)
    // Passive: this never cancels anything, it only keeps the drag from the listeners that would.
    window.addEventListener("touchstart", onStart, { capture: true, passive: true })
    window.addEventListener("touchmove", onMove, { capture: true, passive: true })
    window.addEventListener("touchend", onEnd, { capture: true, passive: true })
    window.addEventListener("touchcancel", onEnd, { capture: true, passive: true })
    return () => {
      window.removeEventListener("touchstart", onStart, true)
      window.removeEventListener("touchmove", onMove, true)
      window.removeEventListener("touchend", onEnd, true)
      window.removeEventListener("touchcancel", onEnd, true)
    }
  }, [])
}
