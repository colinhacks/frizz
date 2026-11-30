import { useRef } from "react"

// LONG-PRESS A ROW FOR ITS ACTIONS — a thread's ⋯ sheet from a board row (MobileBoard), so every verb a
// swipe offers (and the ones it does not) has a tap-and-hold path too, and a project's sheet from a row
// of the Projects list (MobileProjectRows). No gesture is the only way to an action (the approved
// design's rule): a thread's sheet is also its page's ⋯, and a project's is also the board header's.
//
// The press is cancelled by anything that says the finger meant something else: a move past the slop (a
// scroll, or the swipe claiming the row), the finger lifting, the browser cancelling the pointer. When it
// DOES fire, the click the lift would otherwise deliver is swallowed, or the row would also open.
const LONG_PRESS_MS = 500
const LONG_PRESS_SLOP = 8

export function useLongPress(onLongPress: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const origin = useRef<{ x: number; y: number } | null>(null)
  const fired = useRef(false)
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    origin.current = null
  }
  return {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) return
      fired.current = false
      origin.current = { x: e.clientX, y: e.clientY }
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        timer.current = null
        fired.current = true
        // A short tick where the platform offers one (Android); iOS Safari has no vibration API.
        navigator.vibrate?.(10)
        onLongPress()
      }, LONG_PRESS_MS)
    },
    onPointerMove: (e: React.PointerEvent) => {
      const o = origin.current
      if (o && Math.hypot(e.clientX - o.x, e.clientY - o.y) > LONG_PRESS_SLOP) cancel()
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onClickCapture: (e: React.MouseEvent) => {
      if (!fired.current) return
      fired.current = false
      e.preventDefault()
      e.stopPropagation()
    },
    // The platform's own hold gesture (iOS's callout, Android's context menu) would race the sheet.
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  }
}
