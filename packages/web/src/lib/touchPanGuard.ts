import { useEffect } from "react"
import { KEYBOARD_MIN_PX } from "./keyboardInset.ts"

// WITH THE KEYBOARD UP, A DRAG ON A TEXT BOX MUST NOT PAN THE PAGE UNDER IT.
//
// The software keyboard shrinks only the visual viewport (lib/keyboardInset), and iOS lets a drag pan
// that viewport over the page even when nothing on the page scrolls. On the phone's new-thread page that
// slid the header off the top, and the tool row jumped with every pan as the keyboard's inset was
// re-measured.
//
// A phone's full-screen surfaces are modal Radix dialogs, whose react-remove-scroll lock cancels a drag
// that has nothing to scroll, except one that starts on the node holding the selection, which it lets
// through on purpose: on an iPhone a cancelled touchmove stops the caret being dragged and the
// selection's handles being moved (theKashey/react-remove-scroll#130, fixed in 2.7.2 by
// theKashey/react-remove-scroll#144). In a focused text box that node is the box's parent, so every
// drag on the box got through: on the new-thread prompt, which fills the page, and on every other text
// field a phone dialog holds. The phone's thread page is no dialog at all, and nothing stopped a drag on
// its composer.
//
// So this narrows that exemption, once, for every page (PageHosts). While a text box has the focus and
// the keyboard is up, a single-finger drag that nothing between the finger and the page can scroll is
// cancelled, unless it may be one of the phone's own text gestures, which go through as before:
//   - a range is selected, so the finger may be on one of its handles;
//   - the touch starts on the caret, which iOS lets a finger pick up and drag at once;
//   - the finger was held still before it moved: a long press, which raises the loupe to move the caret.
// A scroller that can take the drag still scrolls, and its own end is held by `overscroll-behavior:
// contain`, since iOS stops letting a touchmove be cancelled once a native scroll is under way. A zoomed
// page, a second finger and a page with the keyboard down are left alone. The decision is made once, at
// the first move of a drag that reaches it, so a gesture is never cancelled halfway through.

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

/** Held this long before its first move, a touch is a long press, not a pan. iOS raises its loupe at about 0.5s. */
export const LONG_PRESS_MS = 250
/** A touch this close to the caret may be picking it up: half of a 44px touch target. */
const CARET_REACH_PX = 22

export interface CaretBox {
  x: number
  top: number
  height: number
}

/** Whether a touch at (`x`, `y`) lands within a finger's reach of the caret. Pure. */
export function touchesCaret(caret: CaretBox, x: number, y: number): boolean {
  return Math.abs(x - caret.x) <= CARET_REACH_PX && Math.abs(y - (caret.top + caret.height / 2)) <= Math.max(caret.height / 2, CARET_REACH_PX)
}

export interface DragStart {
  /** A range is selected, in the text box or on the page. */
  rangeSelected: boolean
  /** The touch started on the caret. */
  onCaret: boolean
  /** How long the finger was down before its first move. */
  heldMs: number
}

/** Whether a drag may be one of the phone's own text gestures, which a cancelled touchmove breaks on iOS. Pure. */
export function mayBeTextGesture({ rangeSelected, onCaret, heldMs }: DragStart): boolean {
  return rangeSelected || onCaret || heldMs >= LONG_PRESS_MS
}

type TextBox = HTMLTextAreaElement | HTMLInputElement

const NOT_TEXT = new Set(["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"])

function textBox(el: Element | null): TextBox | null {
  if (el instanceof HTMLTextAreaElement) return el
  if (el instanceof HTMLInputElement && !NOT_TEXT.has(el.type)) return el
  return null
}

function keyboardUp(): boolean {
  const vv = window.visualViewport
  if (!vv || Math.abs(vv.scale - 1) > 0.01) return false
  return document.documentElement.clientHeight - vv.height >= KEYBOARD_MIN_PX
}

function rangeSelected(box: TextBox): boolean {
  // An <input type="email"> has no selection API: null on both ends, which reads as no range.
  if (box.selectionStart !== box.selectionEnd) return true
  const selection = window.getSelection()
  return Boolean(selection && !selection.isCollapsed)
}

const MIRRORED = [
  "boxSizing", "width", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "borderStyle",
  "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "fontStyle", "fontVariant", "fontWeight", "fontStretch",
  "fontSize", "lineHeight", "fontFamily", "textAlign", "textTransform", "textIndent", "letterSpacing", "wordSpacing",
  "tabSize", "overflowWrap", "wordBreak", "direction",
] as const

/** Where the caret is drawn, in client coordinates: an invisible copy of the box's text up to it, laid out as the box lays it out. */
export function caretBox(box: TextBox): CaretBox | null {
  const at = box.selectionStart
  if (at === null) return null
  const style = getComputedStyle(box)
  const mirror = document.createElement("div")
  for (const property of MIRRORED) mirror.style[property] = style[property]
  mirror.style.position = "absolute"
  mirror.style.visibility = "hidden"
  mirror.style.top = "0"
  mirror.style.left = "0"
  mirror.style.overflow = "hidden"
  mirror.style.whiteSpace = box instanceof HTMLTextAreaElement ? "pre-wrap" : "pre"
  const mark = document.createElement("span")
  mark.textContent = "​"
  mirror.append(box.value.slice(0, at), mark, box.value.slice(at))
  document.body.append(mirror)
  const rect = box.getBoundingClientRect()
  const caret = {
    x: rect.left + parseFloat(style.borderLeftWidth) + mark.offsetLeft - box.scrollLeft,
    top: rect.top + parseFloat(style.borderTopWidth) + mark.offsetTop - box.scrollTop,
    height: mark.offsetHeight,
  }
  mirror.remove()
  return caret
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

// The page itself scrolls under the overflow the viewport takes: <html>'s, or <body>'s when <html>'s is
// `visible`. A dialog's scroll lock sets <body>'s to `hidden`.
function pageTakesScroll(root: Element, dx: number, dy: number): boolean {
  const own = getComputedStyle(root)
  const body = document.body ? getComputedStyle(document.body) : own
  const overflowX = own.overflowX === "visible" ? body.overflowX : own.overflowX
  const overflowY = own.overflowY === "visible" ? body.overflowY : own.overflowY
  const open = (overflow: string) => (overflow === "visible" ? "auto" : overflow)
  return boxTakesScroll({ ...readBox(root), overflowX: open(overflowX), overflowY: open(overflowY) }, dx, dy)
}

function scrollerTakes(target: EventTarget | null, dx: number, dy: number): boolean {
  const root = document.scrollingElement ?? document.documentElement
  for (let el = target instanceof Element ? target : null; el; el = el.parentElement) {
    if (el === root) return pageTakesScroll(root, dx, dy)
    if (el !== document.body && boxTakesScroll(readBox(el), dx, dy)) return true
  }
  return false
}

/** Mounted once, by PageHosts. Listens only while a text box has the focus. */
export function useKeyboardPanGuard(): void {
  useEffect(() => {
    let drag: { x: number; y: number; at: number; movedAt: number | null; rangeSelected: boolean; onCaret: boolean; cancel: boolean | null } | null = null
    const onStart = (event: TouchEvent) => {
      drag = null
      const touch = event.touches.length === 1 ? event.touches[0] : undefined
      const box = textBox(document.activeElement)
      if (!touch || !box || !keyboardUp()) return
      const caret = event.target === box && box.selectionStart === box.selectionEnd ? caretBox(box) : null
      drag = {
        x: touch.clientX,
        y: touch.clientY,
        at: event.timeStamp,
        movedAt: null,
        rangeSelected: rangeSelected(box),
        onCaret: caret !== null && touchesCaret(caret, touch.clientX, touch.clientY),
        cancel: null,
      }
    }
    // When the finger first moved. A drag's first pixels never reach onMove (lib/tapDrift, lib/edgeSwipe stop
    // them at the window), so a hold timed there read a slow pan as a long press and let it through.
    const onFirstMove = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (drag && touch && drag.movedAt === null && (touch.clientX !== drag.x || touch.clientY !== drag.y)) drag.movedAt = event.timeStamp
    }
    const onMove = (event: TouchEvent) => {
      const touch = event.touches.length === 1 ? event.touches[0] : undefined
      if (!drag || !touch) {
        drag = null
        return
      }
      if (drag.cancel === null) {
        // Finger up scrolls toward the end, as react-remove-scroll reads it.
        const dx = drag.x - touch.clientX
        const dy = drag.y - touch.clientY
        if (!dx && !dy) return
        drag.cancel = !mayBeTextGesture({ ...drag, heldMs: (drag.movedAt ?? event.timeStamp) - drag.at }) && !scrollerTakes(event.target, dx, dy)
      }
      if (drag.cancel && event.cancelable) event.preventDefault()
    }
    const arm = () => {
      document.addEventListener("touchstart", onStart, { passive: true })
      window.addEventListener("touchmove", onFirstMove, { capture: true, passive: true })
      document.addEventListener("touchmove", onMove, { passive: false })
    }
    const disarm = () => {
      document.removeEventListener("touchstart", onStart)
      window.removeEventListener("touchmove", onFirstMove, true)
      document.removeEventListener("touchmove", onMove)
      drag = null
    }
    // Armed only while a text box has the focus, so a page with none never holds a blocking touchmove
    // listener. Focus moving between two boxes is a focusout then a focusin, which re-arms.
    const onFocusIn = (event: FocusEvent) => (textBox(event.target instanceof Element ? event.target : null) ? arm() : disarm())
    document.addEventListener("focusin", onFocusIn)
    document.addEventListener("focusout", disarm)
    if (textBox(document.activeElement)) arm()
    return () => {
      document.removeEventListener("focusin", onFocusIn)
      document.removeEventListener("focusout", disarm)
      disarm()
    }
  }, [])
}
