import { useEffect } from "react"

// A DRAG FROM THE SCREEN'S EDGE IS THE BROWSER'S BACK SWIPE, AND NO SCROLL LOCK MAY CANCEL IT.
//
// iOS Safari goes back on a drag in from the left edge, and forward on one in from the right, and since
// iOS 13.4 a page that cancels the touch can veto it. A phone's full-screen surfaces (the thread, Settings,
// every sheet) are modal, and their react-remove-scroll lock cancels any drag that nothing under the finger
// can scroll in its direction (its document `touchmove` listener, `shouldCancelEvent`). Nothing in a
// transcript scrolls sideways, so every edge swipe on an open thread was cancelled at its first move and
// Safari never went back, while the board, which holds no lock, went back as it should.
//
// So a single-finger drag that starts in an edge strip and moves inward, more across than down, is taken
// out of the page's hands for its whole length: a window capture listener stops its touchmoves before any
// document listener, the lock's included, sees them. The history the swipe pops is what closes the thread
// (lib/router, lib/backDismiss), the same as the header's ←. A drag that starts in the strip but heads up
// or down, or outward, is left to the page, which scrolls or locks it as before.
//
// Every touchmove listener misses that drag, not only the lock's. Pointer events still arrive. Two
// listeners are affected, and both can live without it: the transcript's `markTouchIntent`
// (ChatView), which its touchstart already marks, and the keyboard pan guard (lib/touchPanGuard). Without
// the guard, an edge drag with the keyboard up can pan the page, but only where Safari has no history to
// swipe back to.
//
// AN ELEMENT THAT CLAIMS SIDEWAYS DRAGS KEEPS THEM. A drag that starts on an element whose `touch-action`
// allows no horizontal pan (the lightbox's stage is `none`, and pages through pictures on pointer
// events) said up front that every such drag is its own, and the lock's cancel is what kept Safari's
// swipe off it. Passing that drag through made a swipe to the previous picture from the left strip
// go Back and close the viewer instead, so it stays the page's.

/** How far in from either edge a drag still counts as the browser's swipe: Safari starts it within about 20pt. */
export const EDGE_PX = 24

/** Whether a drag that started at `x`, on a page `width` wide, and first moved by (`dx`, `dy`) is an edge swipe. Pure. */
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

/** Mounted once, by PageHosts. */
export function useEdgeSwipePassThrough(): void {
  useEffect(() => {
    let drag: { x: number; y: number; swipe: boolean | null } | null = null
    const onStart = (event: TouchEvent) => {
      const touch = event.touches.length === 1 ? event.touches[0] : undefined
      drag = touch && (touch.clientX <= EDGE_PX || touch.clientX >= window.innerWidth - EDGE_PX) && !insideSidewaysClaim(event.target)
        ? { x: touch.clientX, y: touch.clientY, swipe: null }
        : null
    }
    const onMove = (event: TouchEvent) => {
      const touch = event.touches.length === 1 ? event.touches[0] : undefined
      if (!drag || !touch) {
        drag = null
        return
      }
      // Decided once, at the first move that goes anywhere, so a gesture is never handed over halfway.
      if (drag.swipe === null) {
        const dx = touch.clientX - drag.x
        const dy = touch.clientY - drag.y
        if (!dx && !dy) return
        drag.swipe = isEdgeSwipe(drag.x, window.innerWidth, dx, dy)
      }
      if (drag.swipe) event.stopPropagation()
    }
    const onEnd = (event: TouchEvent) => {
      if (event.touches.length === 0) drag = null
    }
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
