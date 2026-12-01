import { useCallback, useEffect, useRef, useState } from "react"
import { pinPageRoot, unpinPageRoot } from "./pageScrollLock.ts"
import { captureReaderPin, readerPinDrift, type ReaderPin } from "./readerPin.ts"
import { prefersReducedMotion } from "./sheet.ts"

// THE PHONE'S SETTINGS SHEET RISES OVER THE BOARD, AND THE BOARD STEPS BACK (2026-12-01 redesign).
//
// Settings on a phone is a layer over whatever page opened it, not a page of its own, so it moves like
// one: the sheet rises from the bottom to just under the status bar, and the page behind shrinks a
// little, rounds its corners and dims, so a strip of it stays in view above the sheet. Drag the sheet
// down and the page comes forward with the finger; let go past a quarter of the way, or flick, and the
// sheet closes. It replaced a full-screen page that slid in from the right with nothing moving behind it
// and no gesture to close it.
//
// Every frame is one number, `p` (0 closed, 1 open), applied to three elements by hand: the sheet's
// translate, the scrim's opacity and the page's transform. One function draws all three, so a drag, the
// entrance and the exit can never disagree about where the page is.
//
// MOVING THE PAGE MEANS PINNING IT FIRST. The page is the document's own scroll (styles.css, `#root`), and
// its header and tab bar are `position: fixed`. A transform on `#root` makes it the containing block of
// every fixed thing inside it, so on a scrolled board the header would land at the top of the DOCUMENT,
// off screen. So while the sheet is up, `#root` is pinned to the viewport (`position: fixed; inset: 0`),
// and its content is lifted by the scroll offset with a negative margin, which changes no containing
// block: every pixel stays where it was, and the fixed bars now sit at the edges of a box the size of the
// screen, which the transform can then move. Sticky headers still stick, because `#root` is now the box
// they scroll in and the margin puts them past its top exactly as the scroll did. The pin comes off, and
// the scroll is put back, in the same task, so nothing paints in between.
//
// The pin is the page lock's own (lib/pageScrollLock pinPageRoot), not a second one beside it: while the
// sheet is up, the page's offset is the root's, so the phone list holding its reader through a row that
// arrives (lib/readerPin) moves the pinned page, and closing lands where the reader's row went, as closing
// a thread drawer does. Opened over a drawer, it starts at the offset the drawer's lock holds. (A hold
// measured on the receded page is in its scaled pixels, 6% short; the landing on close makes up the rest.)
//
// Under reduced motion none of this runs: the sheet fades in where it rests, and the page stays put.

const EASE = "cubic-bezier(0.32, 0.72, 0, 1)"
export const SETTINGS_SHEET_OPEN_MS = 420
export const SETTINGS_SHEET_CLOSE_MS = 300
/** Back up after a drag that stopped short. */
const SETTLE_MS = 360
const FADE_MS = 160
/** How far the page steps back: 6% smaller, its corners rounded to the sheet's radius. */
const RECEDE_SCALE = 0.06
const RECEDE_RADIUS_PX = 12
const SCRIM_OPACITY = 0.35
/** A release past this share of the sheet's height closes it, and so does a flick this fast (px/ms). */
const DISMISS_FRACTION = 0.25
const DISMISS_VELOCITY = 0.5
/** Movement before the gesture picks an axis: under it a tap is still a tap. */
const SLOP_PX = 6

interface Pin {
  root: HTMLElement
  /** The phone row the reader was in as the sheet opened. */
  reader: ReaderPin | null
  bodyBackground: string
}

function pinPage(): Pin | null {
  // Read before the pin, off the page as the reader sees it.
  const reader = captureReaderPin()
  const root = pinPageRoot()
  if (!root) return null
  Object.assign(root.style, { transformOrigin: "50% 0", willChange: "transform" })
  const pin: Pin = { root, reader, bodyBackground: document.body.style.background }
  // What shows around the page as it shrinks: black, as on every phone's own sheets.
  document.body.style.background = "#000"
  return pin
}

function unpinPage(pin: Pin) {
  // Measure the reader's row on the page at full size, still pinned: an exit cut short leaves it scaled.
  pin.root.style.transition = "none"
  pin.root.style.transform = "none"
  unpinPageRoot(pin.reader ? readerPinDrift(pin.reader) : 0)
  document.body.style.background = pin.bodyBackground
}

/** The nearest ancestor of `from`, up to `panel`, that scrolls vertically. */
function scrollerOf(from: Element | null, panel: HTMLElement): HTMLElement | null {
  for (let el = from; el && el !== panel; el = el.parentElement) {
    if (!(el instanceof HTMLElement)) continue
    const overflow = getComputedStyle(el).overflowY
    if ((overflow === "auto" || overflow === "scroll") && el.scrollHeight > el.clientHeight) return el
  }
  return null
}

/**
 * Drives the sheet from `shown` (the entrance and the exit) and from the finger (a drag down closes it
 * through `onDismiss`, the same close as Done). Returns the two refs to hang on the sheet and its scrim.
 */
export function useSettingsSheetMotion({ shown, onDismiss }: { shown: boolean; onDismiss: () => void }) {
  // Elements as state as well as refs: ModalSurface's portal mounts them a commit after this hook first
  // runs, so the drag's listeners attach when the sheet arrives, not on a mount that has none yet.
  const sheetRef = useRef<HTMLDivElement | null>(null)
  const scrimRef = useRef<HTMLDivElement | null>(null)
  const [sheetEl, setSheetEl] = useState<HTMLDivElement | null>(null)
  const sheetCallback = useCallback((el: HTMLDivElement | null) => {
    sheetRef.current = el
    setSheetEl(el)
  }, [])
  const scrimCallback = useCallback((el: HTMLDivElement | null) => {
    scrimRef.current = el
  }, [])
  const pinRef = useRef<Pin | null>(null)
  const progressRef = useRef(0)
  const reduced = useRef(prefersReducedMotion()).current

  const draw = useCallback((p: number, ms: number) => {
    progressRef.current = p
    const sheet = sheetRef.current
    const scrim = scrimRef.current
    if (!sheet || !scrim) return
    if (reduced) {
      sheet.style.transition = ms ? `opacity ${FADE_MS}ms ease-out` : "none"
      sheet.style.opacity = String(p)
      scrim.style.transition = sheet.style.transition
      scrim.style.opacity = String(SCRIM_OPACITY * p)
      return
    }
    const timing = ms ? `${ms}ms ${EASE}` : ""
    sheet.style.transition = ms ? `transform ${timing}` : "none"
    sheet.style.transform = `translateY(${(1 - p) * 100}%)`
    scrim.style.transition = ms ? `opacity ${timing}` : "none"
    scrim.style.opacity = String(SCRIM_OPACITY * p)
    const root = pinRef.current?.root
    if (root) {
      root.style.transition = ms ? `transform ${timing}, border-radius ${timing}` : "none"
      root.style.transform = `translateY(calc(env(safe-area-inset-top) * ${p})) scale(${1 - RECEDE_SCALE * p})`
      root.style.borderRadius = `${RECEDE_RADIUS_PX * p}px`
    }
  }, [reduced])

  // Pin the page for as long as the sheet is mounted, and put it back on the way out.
  useEffect(() => {
    if (reduced) return
    pinRef.current = pinPage()
    draw(0, 0)
    return () => {
      if (pinRef.current) unpinPage(pinRef.current)
      pinRef.current = null
    }
  }, [draw, reduced])

  useEffect(() => {
    draw(shown ? 1 : 0, shown ? SETTINGS_SHEET_OPEN_MS : SETTINGS_SHEET_CLOSE_MS)
  }, [shown, draw, sheetEl])

  const dismissRef = useRef(onDismiss)
  dismissRef.current = onDismiss
  useEffect(() => {
    const sheet = sheetEl
    if (!sheet || reduced) return
    let startX = 0
    let startY = 0
    let mode: "idle" | "deciding" | "dragging" | "ignored" = "idle"
    let offset = 0
    let samples: { y: number; t: number }[] = []
    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || progressRef.current < 1) {
        mode = "ignored"
        return
      }
      const target = e.target instanceof Element ? e.target : null
      // A text field selects, a control is tapped, and a list scrolled down scrolls back first.
      const field = target?.closest("input, textarea, select, [contenteditable='true']")
      const scroller = scrollerOf(target, sheet)
      mode = field || (scroller && scroller.scrollTop > 0) ? "ignored" : "deciding"
      startX = e.touches[0].clientX
      startY = e.touches[0].clientY
      offset = 0
      samples = [{ y: startY, t: e.timeStamp }]
    }
    const onMove = (e: TouchEvent) => {
      if (mode === "idle" || mode === "ignored") return
      const y = e.touches[0].clientY
      const dy = y - startY
      if (mode === "deciding") {
        const dx = e.touches[0].clientX - startX
        if (Math.abs(dx) < SLOP_PX && Math.abs(dy) < SLOP_PX) return
        // Sideways (a segmented control) or upward (the list scrolling down): not a close.
        if (Math.abs(dx) > Math.abs(dy) || dy < 0) {
          mode = "ignored"
          return
        }
        mode = "dragging"
      }
      // The list under the finger must not rubber-band while the sheet moves.
      e.preventDefault()
      offset = Math.max(0, dy)
      draw(1 - offset / sheet.offsetHeight, 0)
      samples.push({ y, t: e.timeStamp })
      if (samples.length > 5) samples.shift()
    }
    const onEnd = () => {
      if (mode !== "dragging") {
        mode = "idle"
        return
      }
      mode = "idle"
      const first = samples[0]
      const last = samples[samples.length - 1]
      const velocity = last.t > first.t ? (last.y - first.y) / (last.t - first.t) : 0
      if (offset > sheet.offsetHeight * DISMISS_FRACTION || (velocity > DISMISS_VELOCITY && offset > SLOP_PX)) dismissRef.current()
      else draw(1, SETTLE_MS)
    }
    sheet.addEventListener("touchstart", onStart, { passive: true })
    sheet.addEventListener("touchmove", onMove, { passive: false })
    sheet.addEventListener("touchend", onEnd)
    sheet.addEventListener("touchcancel", onEnd)
    return () => {
      sheet.removeEventListener("touchstart", onStart)
      sheet.removeEventListener("touchmove", onMove)
      sheet.removeEventListener("touchend", onEnd)
      sheet.removeEventListener("touchcancel", onEnd)
    }
  }, [sheetEl, draw, reduced])

  return { sheetRef: sheetCallback, scrimRef: scrimCallback, reduced }
}
