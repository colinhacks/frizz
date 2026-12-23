import { useCallback, useEffect, useRef, useState } from "react"
import { pinPageRoot, unpinPageRoot } from "./pageScrollLock.ts"
import { captureReaderPin, readerPinDrift, type ReaderPin } from "./readerPin.ts"
import { prefersReducedMotion } from "./sheet.ts"
import { PAGE_IN_MS, PAGE_OUT_MS, SHEET_EASE, SHEET_FADE_MS, useSheetGesture } from "./sheetMotion.tsx"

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
// Under reduced motion none of this runs: the sheet fades in where it rests, and the page stays put. A
// drag still moves the sheet with the finger.
//
// The curve, the timings and the drag are the ones every phone sheet shares (lib/sheetMotion).

export const SETTINGS_SHEET_OPEN_MS = PAGE_IN_MS
export const SETTINGS_SHEET_CLOSE_MS = PAGE_OUT_MS
/** How far the page steps back: 6% smaller, its corners rounded to the sheet's radius. */
const RECEDE_SCALE = 0.06
const RECEDE_RADIUS_PX = 12
const SCRIM_OPACITY = 0.35

interface Pin {
  root: HTMLElement
  /** The phone row the reader was in as the sheet opened. */
  reader: ReaderPin | null
  backdrop: HTMLElement
}

function pinPage(): Pin | null {
  // Read before the pin, off the page as the reader sees it.
  const reader = captureReaderPin()
  const root = pinPageRoot()
  if (!root) return null
  // The page brings its own ground: `#root` paints none, and a phone page is only as tall as its rows
  // (MobileBoard EmptyStage), so a short list let the black below through from its last row down.
  Object.assign(root.style, { transformOrigin: "50% 0", willChange: "transform", background: "var(--color-bg)" })
  // What shows around the page as it shrinks: black, as on every phone's own sheets. A box of its own under
  // `#root`, not the body's background: the page lock lifts the body by the scroll offset, so on a scrolled
  // board its black ended partway down the screen and the page's own color showed below it.
  const backdrop = document.createElement("div")
  Object.assign(backdrop.style, { position: "fixed", inset: "0", background: "#000" })
  root.before(backdrop)
  return { root, reader, backdrop }
}

function unpinPage(pin: Pin) {
  // Measure the reader's row on the page at full size, still pinned: an exit cut short leaves it scaled.
  pin.root.style.transition = "none"
  pin.root.style.transform = "none"
  unpinPageRoot(pin.reader ? readerPinDrift(pin.reader) : 0)
  pin.backdrop.remove()
}

/**
 * Drives the sheet from `shown` (the entrance and the exit) and from the finger (a drag down closes it
 * through `onDismiss`, the same close as Done). Returns the two refs to hang on the sheet and its scrim, and
 * whether the sheet has arrived, when its list may scroll.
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
      // Nothing moves by itself: in and out it fades where it rests. Under the finger it follows the
      // finger, which is the person's own motion, as a bottom sheet does (lib/sheetMotion).
      sheet.style.transition = ms ? `opacity ${SHEET_FADE_MS}ms ease-out` : "none"
      sheet.style.opacity = ms ? String(p) : "1"
      if (!ms) sheet.style.transform = `translateY(${(1 - p) * 100}%)`
      else if (p === 1) sheet.style.transform = ""
      scrim.style.transition = sheet.style.transition
      scrim.style.opacity = String(SCRIM_OPACITY * p)
      return
    }
    const timing = ms ? `${ms}ms ${SHEET_EASE}` : ""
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

  // THE SHEET'S LIST SCROLLS ONCE THE SHEET HAS ARRIVED (2026-12-22). A box that scrolls is a layer of its own on
  // iOS, painted in tiles, and only those the page's own last frame found on screen. The rise runs without
  // those frames, so on a slow phone the sheet came up with its lower third empty and filled it in afterwards.
  // Until it scrolls, its rows are part of the sheet, which is painted whole. Under reduced motion it fades in
  // where it rests, on screen from its first frame, so its list scrolls at once.
  const [arrived, setArrived] = useState(reduced)
  useEffect(() => {
    if (!shown) return
    const timer = window.setTimeout(() => setArrived(true), SETTINGS_SHEET_OPEN_MS)
    return () => window.clearTimeout(timer)
  }, [shown])

  // The one drag every phone layer closes on (lib/sheetMotion useSheetGesture): let go past a quarter of
  // the way, or flicked, it closes through `onDismiss`, the same close as Done, and short of that it rises
  // back on its entrance.
  const dismissRef = useRef(onDismiss)
  dismissRef.current = onDismiss
  useSheetGesture(sheetEl, {
    canStart: () => progressRef.current === 1,
    onDrag: (offset) => draw(1 - offset / (sheetRef.current?.offsetHeight || 1), 0),
    onRelease: ({ dismiss }) => {
      if (dismiss) dismissRef.current()
      else draw(1, SETTINGS_SHEET_OPEN_MS)
    },
  })

  return { sheetRef: sheetCallback, scrimRef: scrimCallback, reduced, arrived }
}
