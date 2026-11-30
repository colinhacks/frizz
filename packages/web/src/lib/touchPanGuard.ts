import { useEffect, type RefObject } from "react"

// A FULL-SCREEN PHONE PAGE MUST NOT PAN UNDER ITS KEYBOARD.
//
// With the software keyboard up, the visual viewport is shorter than the layout viewport (lib/keyboardInset),
// and iOS lets a drag pan the one over the other even when nothing on the page scrolls. On the phone's
// new-thread page that dragged the header off the top, and every pan re-measured the keyboard's inset, so
// the tool row jumped with it.
//
// The page is a modal Radix dialog, whose react-remove-scroll lock cancels a drag that has nothing to
// scroll — except one that starts on the element holding the text selection, which it lets through on
// purpose (an iOS drag-select). In a focused textarea the selection's anchor is the textarea's own parent,
// so every drag on the prompt, which fills the page, went through to the viewport.
//
// This guard is that lock without the exemption, for one page: a single-finger drag that no scroller
// between the finger and the page can take in its direction is cancelled. A scroller that can take it
// still scrolls, and its own end is held by `overscroll-behavior: contain`, since iOS stops letting a
// touchmove be cancelled once a native scroll is under way. A zoomed page is left alone: panning it is
// how a zoomed reader sees the rest of it.

export interface ScrollBox {
  overflowX: string
  overflowY: string
  scrollTop: number
  scrollLeft: number
  scrollHeight: number
  scrollWidth: number
  clientHeight: number
  clientWidth: number
}

// Sub-pixel scroll positions on a non-integer device scale never quite reach the end.
const EPSILON = 1

const scrolls = (overflow: string) => overflow === "auto" || overflow === "scroll"

/** Whether `box` can take either axis of a (`dx`, `dy`) drag — positive scrolls toward the end. Pure.
 *  Either, not the dominant one: a diagonal drag on a long prompt is a scroll of the prompt, and in
 *  Chrome a cancelled first touchmove ends scrolling for the whole gesture. */
export function boxTakesScroll(box: ScrollBox, dx: number, dy: number): boolean {
  const takesX = dx !== 0 && scrolls(box.overflowX)
    && (dx > 0 ? box.scrollLeft + box.clientWidth < box.scrollWidth - EPSILON : box.scrollLeft >= EPSILON)
  const takesY = dy !== 0 && scrolls(box.overflowY)
    && (dy > 0 ? box.scrollTop + box.clientHeight < box.scrollHeight - EPSILON : box.scrollTop >= EPSILON)
  return takesX || takesY
}

function readBox(el: Element): ScrollBox {
  const style = getComputedStyle(el)
  return {
    overflowX: style.overflowX,
    overflowY: style.overflowY,
    scrollTop: el.scrollTop,
    scrollLeft: el.scrollLeft,
    scrollHeight: el.scrollHeight,
    scrollWidth: el.scrollWidth,
    clientHeight: el.clientHeight,
    clientWidth: el.clientWidth,
  }
}

function scrollerTakes(target: EventTarget | null, root: HTMLElement, dx: number, dy: number): boolean {
  for (let el = target instanceof Element ? target : null; el; el = el.parentElement) {
    if (boxTakesScroll(readBox(el), dx, dy)) return true
    if (el === root) break
  }
  return false
}

/** Cancel every single-finger drag inside `ref` that no scroller inside it can take. */
export function useTouchPanGuard(ref: RefObject<HTMLElement | null>, enabled: boolean): void {
  useEffect(() => {
    const root = ref.current
    if (!enabled || !root) return
    let last: { x: number; y: number } | null = null
    const onStart = (event: TouchEvent) => {
      const touch = event.touches.length === 1 ? event.touches[0] : undefined
      last = touch ? { x: touch.clientX, y: touch.clientY } : null
    }
    const onMove = (event: TouchEvent) => {
      const touch = event.touches.length === 1 ? event.touches[0] : undefined
      if (!touch || !last) return
      // Finger up scrolls toward the end, as react-remove-scroll reads it.
      const dx = last.x - touch.clientX
      const dy = last.y - touch.clientY
      last = { x: touch.clientX, y: touch.clientY }
      if (!event.cancelable || (!dx && !dy)) return
      if (Math.abs((window.visualViewport?.scale ?? 1) - 1) > 0.01) return
      if (!scrollerTakes(event.target, root, dx, dy)) event.preventDefault()
    }
    root.addEventListener("touchstart", onStart, { passive: true })
    root.addEventListener("touchmove", onMove, { passive: false })
    return () => {
      root.removeEventListener("touchstart", onStart)
      root.removeEventListener("touchmove", onMove)
    }
  }, [ref, enabled])
}
