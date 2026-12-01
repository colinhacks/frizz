import { useEffect, useRef } from "react"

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

export function useLongPress(onLongPress: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const origin = useRef<{ x: number; y: number } | null>(null)
  const fired = useRef(false)
  const hold = useRef<(() => void) | null>(null)
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    origin.current = null
  }
  // A row unmounted mid-press (a swipe that took it off the board) gives the page back at once.
  useEffect(() => () => hold.current?.(), [])
  return {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) return
      fired.current = false
      origin.current = { x: e.clientX, y: e.clientY }
      if (e.pointerType !== "mouse") hold.current = holdPage()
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
