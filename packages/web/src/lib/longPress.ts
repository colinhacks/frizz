import { useCallback, useEffect, useRef } from "react"

// LONG-PRESS A ROW FOR ITS ACTIONS — a thread's ⋯ sheet from a board row (MobileBoard), so every verb a
// swipe offers (and the ones it does not) has a tap-and-hold path too, and a project's sheet from a row
// of the Projects list (MobileProjectRows). No gesture is the only way to an action (the approved
// design's rule): a thread's sheet is also its page's ⋯, and a project's is also the board header's.
//
// The press is cancelled by anything that says the finger meant something else: a move past the slop (a
// scroll, or the swipe claiming the row), the finger lifting, the browser cancelling the pointer. When it
// DOES fire, the click the lift would otherwise deliver is swallowed, or the row would also open.
//
// 350MS, NOT 500 (2026-12-02: "it takes too long … it doesn't feel too responsive"). A row's only other
// gestures are a tap, which lifts long before this, and a scroll or a swipe, which move past the slop long
// before it, so nothing is waiting to be told apart for the extra 150ms. Android's own long-press is 400ms.
export const LONG_PRESS_MS = 350
const LONG_PRESS_SLOP = 8

// ONCE THE HOLD HAS FIRED, THE FINGER NO LONGER SCROLLS THE PAGE. It used to: the sheet rose, and moving the
// finger still held on the row scrolled the list under the sheet's scrim (2026-12-02). Whatever the finger
// does next belongs to the hold: it lifts, or, on a row that can be moved, it drags the row (`onDrag`), the
// way an iOS home-screen icon's menu gives way to moving the icon. So every touchmove of that touch is
// cancelled from the window once the hold fires (below). Chrome honors that for a touch that began over any
// touch listener, a passive one included (the row's own touchstart; lib/edgeSwipe's), and Safari decides at
// the touch's start: a touchmove it started without a blocking listener in its path stays uncancelable.
//
// SO A ROW THAT CAN BE MOVED ALSO BLOCKS FROM ITSELF, AND NO OTHER ROW DOES (2026-12-02). A blocking
// listener registered before the touch is the one Safari waits on, which a drag needs to keep the page still
// under it. It costs every scroll that starts on the row: the browser waits for the main thread before it
// scrolls. On a 60-row phone board, CPU 4x slower and the main thread busy, a touch's first ack took 2ms
// with none and 25ms (p50) to 177ms (max) with one on every row. So a board's thread rows, which no drag
// moves, keep their scrolling, and in Safari a finger held on one after its sheet opens may still scroll the
// board under the sheet's scrim, as before.
//
// AND NO OTHER FINGER SCROLLS IT EITHER (2026-12-02: a second finger scrolled the page while the first was
// dragging a project). While a hold is live, every touchmove on the page is cancelled from the window, a
// second finger cannot start a hold of its own, and the held row follows only the finger that held it.
/** How far the finger travels after the hold before the row is picked up rather than just held. */
const DRAG_SLOP = 6

/** The hold that has fired and whose finger is still down, on any row: one at a time. */
let liveHold: object | null = null

/** Every touch's moves while a hold is live: registered before any other finger lands, so each is cancelable. */
function blockTouchMove(event: TouchEvent) {
  if (event.cancelable) event.preventDefault()
}

/** A row picked up after its hold: told where the finger is, and where it let go. */
export interface PressDrag {
  move: (clientY: number) => void
  /** `dropped` is false when the browser took the touch away (a system gesture, an app switch). */
  end: (clientY: number, dropped: boolean) => void
}

// WHILE A FINGER HOLDS A ROW, NOTHING ON THE PAGE CAN BE SELECTED. The row itself is unselectable, but
// that is not enough: iOS's own hold-to-select fires at about the same 500ms as the sheet opens, and it
// selects whatever is under the finger THEN — by which time that is the sheet's scrim, which holds no
// text, so iOS selected the whole page under it and raised Copy / Look Up over the open sheet
// (2026-12-01, a long-press on a Projects row). So the whole document is made unselectable from the
// moment the finger lands until it lifts, and any selection that got in anyway is cleared on the lift.
//
// The style goes on <html> inline, not as a class: `user-select: auto` resolves to its parent's `none`
// and `-webkit-touch-callout` inherits, so the one element covers every one under it, the sheet's portal
// included. An element that sets `user-select: text` explicitly is still covered by `selectstart`.
const HOLD_STYLES = ["-webkit-user-select", "user-select", "-webkit-touch-callout"] as const

let releaseHold: (() => void) | null = null

/** Make the page unselectable until the finger that just landed lifts. */
function holdPage(): () => void {
  const doc = document
  releaseHold?.()
  const root = doc.documentElement
  const saved = HOLD_STYLES.map((name) => root.style.getPropertyValue(name))
  for (const name of HOLD_STYLES) root.style.setProperty(name, "none")
  const view = doc.defaultView
  const preventSelect = (event: Event) => event.preventDefault()
  // Touch events as well as pointer ones: a touch's pointer events go to the row it started on, and the
  // modal sheet that opens over it turns pointer events off on the body; the touch's own end still comes.
  // And the next finger down anywhere, in case neither reached the window (a row taken out of the page
  // under the finger ends its touch nowhere): a page left unselectable would cost the transcript its
  // text selection.
  const ends = ["pointerup", "pointercancel", "touchend", "touchcancel", "pointerdown"] as const
  const release = () => {
    if (releaseHold !== release) return
    releaseHold = null
    HOLD_STYLES.forEach((name, i) => {
      if (saved[i]) root.style.setProperty(name, saved[i]!)
      else root.style.removeProperty(name)
    })
    doc.removeEventListener("selectstart", preventSelect, true)
    doc.removeEventListener("visibilitychange", release)
    view?.removeEventListener("blur", windowBlur)
    for (const type of ends) view?.removeEventListener(type, release, true)
    const selection = doc.getSelection()
    if (selection && !selection.isCollapsed && !selectionInField(doc, selection)) selection.removeAllRanges()
  }
  doc.addEventListener("selectstart", preventSelect, true)
  // And the page losing the foreground: a system gesture or an app switch mid-hold takes it away with
  // the finger still down, and the touch's end may never reach it. Only the window's own blur: the sheet
  // taking the focus as it opens blurs an element, which must not end the hold at the very moment it is for.
  const windowBlur = (event: Event) => {
    if (event.target === view) release()
  }
  doc.addEventListener("visibilitychange", release)
  view?.addEventListener("blur", windowBlur)
  for (const type of ends) view?.addEventListener(type, release, true)
  releaseHold = release
  return release
}

/** A selection inside a text field is the field's own (a caret, a word picked to retype), and stays.
 *  The focused field is asked too: a selection inside an <input> or <textarea> anchors on the field's
 *  parent, not the field, so the anchor alone misses it. */
const FIELD = "input, textarea, [contenteditable]:not([contenteditable='false'])"
function selectionInField(doc: Document, selection: Selection): boolean {
  if (doc.activeElement?.matches(FIELD)) return true
  const node = selection.anchorNode
  const el = node instanceof Element ? node : node?.parentElement
  return !!el?.closest(FIELD)
}

/**
 * `onDrag` makes the row movable: when the finger, still down after the hold, travels past DRAG_SLOP, it is
 * called once with where the hold began, and the drag it returns follows the finger until it lifts. Returning
 * null leaves the row where it is. The props carry a `ref`, which is where the touch listeners live.
 */
export function useLongPress(onLongPress: () => void, { onDrag }: { onDrag?: (start: { x: number; y: number }) => PressDrag | null } = {}) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const origin = useRef<{ x: number; y: number; pointerId: number; touch: boolean } | null>(null)
  const fired = useRef(false)
  const hold = useRef<(() => void) | null>(null)
  /** The hold that fired, while its finger (or mouse button) is still down. */
  const held = useRef<{ x: number; y: number; lastY: number; touch: boolean; drag: PressDrag | null; refused: boolean; stop: () => void } | null>(null)
  /** The finger a touch hold on this row belongs to. */
  const touchId = useRef<number | null>(null)
  const onDragRef = useRef(onDrag)
  onDragRef.current = onDrag
  const movable = onDrag !== undefined
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    origin.current = null
  }
  const heldMove = useRef((x: number, y: number) => {
    const h = held.current
    if (!h) return
    h.lastY = y
    if (!h.drag) {
      if (h.refused || Math.hypot(x - h.x, y - h.y) <= DRAG_SLOP) return
      h.drag = onDragRef.current?.({ x: h.x, y: h.y }) ?? null
      if (!h.drag) {
        h.refused = true
        return
      }
    }
    h.drag.move(y)
  }).current
  const heldEnd = useRef((y: number, dropped: boolean) => {
    const h = held.current
    if (!h) return
    held.current = null
    if (liveHold === h) liveHold = null
    h.stop()
    // The page's own hold (holdPage) ends with it, whichever way the hold ended: one release for both.
    hold.current?.()
    h.drag?.end(y, dropped)
  }).current
  // A row unmounted mid-press (a swipe that took it off the board) gives the page back at once.
  useEffect(() => () => {
    hold.current?.()
    heldEnd(0, false)
  }, [heldEnd])
  // The touch's own events, on the row: see DRAG_SLOP above for why here, and why registered up front.
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el) return
    // The finger that lands while no hold is live is the one the timer is armed for (onPointerDown re-arms for
    // each such finger, before its touchstart), whatever other fingers are already resting on the glass.
    const start = (event: TouchEvent) => {
      if (!liveHold && !held.current) touchId.current = event.changedTouches[0]?.identifier ?? null
    }
    const ours = (event: TouchEvent) => touchId.current === null ? event.changedTouches[0] : [...event.changedTouches].find((touch) => touch.identifier === touchId.current)
    const move = (event: TouchEvent) => {
      if (!held.current?.touch) return
      if (event.cancelable) event.preventDefault()
      const touch = ours(event)
      if (touch) heldMove(touch.clientX, touch.clientY)
    }
    const end = (event: TouchEvent) => {
      if (!held.current?.touch) return
      const touch = ours(event)
      if (touch) heldEnd(touch.clientY, event.type === "touchend")
    }
    el.addEventListener("touchstart", start, { passive: true })
    if (movable) el.addEventListener("touchmove", move, { passive: false })
    el.addEventListener("touchend", end)
    el.addEventListener("touchcancel", end)
    return () => {
      el.removeEventListener("touchstart", start)
      el.removeEventListener("touchmove", move)
      el.removeEventListener("touchend", end)
      el.removeEventListener("touchcancel", end)
    }
  }, [heldMove, heldEnd, movable])
  return {
    ref,
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) return
      // A second finger, on this row or another, while a hold is live: the hold keeps the page.
      if (liveHold) return
      fired.current = false
      heldEnd(e.clientY, false)
      const touch = e.pointerType !== "mouse"
      origin.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId, touch }
      if (touch) hold.current = holdPage()
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        const o = origin.current
        timer.current = null
        fired.current = true
        if (o) {
          // A backstop, so a hold can never outlive every finger: the last one off the glass ends it, wherever
          // its end was sent (a row taken out of the page mid-hold sends it nowhere the row can hear). On the
          // bubble, so the row's own end, with the finger's own position, comes first.
          const lastFinger = (event: TouchEvent) => {
            if (event.touches.length === 0) heldEnd(held.current?.lastY ?? 0, event.type === "touchend")
          }
          // And the page leaving the foreground, as holdPage's own hold does: an app switch or a system gesture
          // can take the finger without its end ever arriving, and a hold left live would cancel every touch
          // that followed, scrolls and pinch-zooms included, until a finger happened to lift. Only the
          // window's own blur: the sheet taking the focus as it opens blurs an element.
          const lost = (event: Event) => {
            if (event.type === "visibilitychange" ? document.visibilityState === "hidden" : event.target === window) heldEnd(held.current?.lastY ?? 0, false)
          }
          document.addEventListener("visibilitychange", lost)
          window.addEventListener("blur", lost)
          // A mouse has no touch events, so its held moves come from the window, the button's release with them.
          const mouseMove = (event: PointerEvent) => { if (event.pointerId === o.pointerId) heldMove(event.clientX, event.clientY) }
          const mouseUp = (event: PointerEvent) => { if (event.pointerId === o.pointerId) heldEnd(event.clientY, event.type === "pointerup") }
          if (!o.touch) {
            window.addEventListener("pointermove", mouseMove)
            window.addEventListener("pointerup", mouseUp)
            window.addEventListener("pointercancel", mouseUp)
          } else {
            window.addEventListener("touchmove", blockTouchMove, { passive: false, capture: true })
            window.addEventListener("touchend", lastFinger)
            window.addEventListener("touchcancel", lastFinger)
          }
          const record = {
            x: o.x,
            y: o.y,
            lastY: o.y,
            touch: o.touch,
            drag: null as PressDrag | null,
            refused: false,
            stop: () => {
              window.removeEventListener("pointermove", mouseMove)
              window.removeEventListener("pointerup", mouseUp)
              window.removeEventListener("pointercancel", mouseUp)
              window.removeEventListener("touchmove", blockTouchMove, { capture: true })
              window.removeEventListener("touchend", lastFinger)
              window.removeEventListener("touchcancel", lastFinger)
              document.removeEventListener("visibilitychange", lost)
              window.removeEventListener("blur", lost)
            },
          }
          held.current = record
          if (o.touch) liveHold = record
        }
        // A short tick where the platform offers one (Android); iOS Safari has no vibration API.
        navigator.vibrate?.(10)
        onLongPress()
      }, LONG_PRESS_MS)
    },
    onPointerMove: (e: React.PointerEvent) => {
      const o = origin.current
      if (o && timer.current && Math.hypot(e.clientX - o.x, e.clientY - o.y) > LONG_PRESS_SLOP) cancel()
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onClickCapture: (e: React.MouseEvent) => {
      // A click ends the press, whatever became of its pointerup. iOS Safari can deliver a tap's click with
      // the pointerup late or lost, and the armed timer then opened the row's sheet 350ms after the tap had
      // already opened the row (the phone Send button's double send, colinhacks/frizz#253).
      cancel()
      if (!fired.current) return
      fired.current = false
      e.preventDefault()
      e.stopPropagation()
    },
    // The platform's own hold gesture (iOS's callout, Android's context menu) would race the sheet.
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  }
}
