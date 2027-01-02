import { useEffect, useLayoutEffect, useState, type RefObject } from "react"
import { documentScrollRange } from "./pageScrollLock.ts"

// THE SOFTWARE KEYBOARD, and how a phone bottom bar stays on top of it.
//
// Neither phone browser shrinks the page for its keyboard any more. iOS Safari never did, and Android
// Chrome stopped in Chrome 108 (the `interactive-widget` default became `resizes-visual`): the keyboard
// shrinks only the VISUAL viewport, and the layout viewport — the box every `position: fixed; bottom: 0`
// element is pinned to — keeps its full height underneath it. So a bar pinned to the bottom of a fixed
// full-height panel sits behind the keyboard, and the prompt the operator is typing into is the one
// thing they cannot see.
//
// The fix is a measurement, not a guess at the keyboard's height: how far the bottom of the pinned
// panel reaches past the bottom of what is visible. `getBoundingClientRect` reports in layout-viewport
// coordinates on both engines, and `visualViewport.offsetTop + height` is the visible band's bottom in
// the same coordinates, so the difference is exactly the strip the keyboard covers — including the case
// where iOS has also panned the visual viewport to reveal the focused field (offsetTop > 0). The caller
// renders that many pixels of spacer under its bar, INSIDE the pinned panel: the bar rises onto the
// keyboard and the transcript above it shrinks, rather than the bar floating over the transcript.
//
// Measured from the element's own box rather than `innerHeight - visualViewport.height`, because
// `innerHeight` is not the same quantity on both engines — Chrome reports the visual viewport there — so
// that subtraction reads 0 on Android with the keyboard up.
//
// A PINCH ZOOM also shrinks the visual viewport, and it is not a keyboard: while the page is zoomed the
// inset is 0, and the bar stays where the layout put it.

// Below this, the gap is a rounding artefact or a browser toolbar in motion, never a keyboard (the
// smallest phone keyboard is well over 150px).
export const KEYBOARD_MIN_PX = 60

// How long the bar's box is read again, frame by frame, after the last sign that anything moved (useKeyboardInset):
// past the slowest keyboard rise recorded, 0.44s on a slowed iPhone (2026-12-23).
const SETTLE_MS = 1000

export interface ViewportReading {
  // Bottom edge of the pinned box, in layout-viewport (client) coordinates.
  pinnedBottom: number
  // The visual viewport, or null where the browser has none.
  visual: { offsetTop: number; height: number; scale: number } | null
}

/** Pixels of the pinned box's bottom that the keyboard covers. Pure, so it is testable without a phone. */
export function keyboardInsetFrom({ pinnedBottom, visual }: ViewportReading): number {
  if (!visual) return 0
  if (Math.abs(visual.scale - 1) > 0.01) return 0
  const covered = pinnedBottom - (visual.offsetTop + visual.height)
  return covered >= KEYBOARD_MIN_PX ? Math.round(covered) : 0
}

/**
 * The bottom of `el` where it comes to rest: its box less every vertical translate on it and its
 * ancestors. A panel that slides in (lib/sheetMotion.tsx) is measured on its first frame, when the
 * phone's new-thread page still sits a whole screen below the viewport, and its raw bottom read as a
 * keyboard 844px tall: the spacer took the page's height and the prompt was squeezed to nothing, with
 * no later event to measure it again. Both spellings of a translate are taken off: `transform`, and the
 * `translate` a sheet slides between two pages on. Translations are all this app moves a panel by; a scale
 * or a rotation would still be read as drawn.
 */
export function restingBottom(el: Element): number {
  let bottom = el.getBoundingClientRect().bottom
  for (let e: Element | null = el; e; e = e.parentElement) {
    const { transform, translate } = getComputedStyle(e)
    if (transform && transform !== "none") bottom -= new DOMMatrixReadOnly(transform).m42
    // Computed as "none", "<x>" or "<x> <y>", in px for the lengths a slide is written in.
    if (translate && translate !== "none") bottom -= Number.parseFloat(translate.split(" ")[1] ?? "") || 0
  }
  return bottom
}

// THE PAN IS UNDONE, while the phone's prompt has the focus. iOS scrolls the page to reveal a field the
// keyboard is about to cover, and the bar is exactly such a field: it sits at the bottom of the layout
// viewport until the inset lifts it. The inset copes with the pan (it subtracts `offsetTop`), but the page
// above moved with it, so a phone thread's header sat above the top of the screen for as long as the
// keyboard was up (2026-12-02, on a real iPhone). The pages that mount the prompt do not scroll the
// document: the transcript is its own scroller, the thread page is one screen tall, and the new-thread page
// opens over a list the overlay lock has pinned. So an offset on a page with no scroll range of its own is
// iOS's, and scrolling back to the top puts the header where it was. The inset then reads the whole keyboard
// and lifts the bar above it, so the caret stays in view and iOS has no reason to pan again.
//
// THE READER'S OFFSETS ARE NEVER TOUCHED, and that is checked here rather than assumed of every page that
// mounts a composer: a page taller than the layout viewport has a scroll range the reader may have used, so
// it is left alone (a probe that grew the thread page to 2171px, scrolled it to 300 and focused the bar saw it
// snapped to 0 before this check), and so is a zoomed page, whose offset is the reader's pinch. The layout
// viewport is the root's `clientHeight`, which neither the keyboard nor a zoom changes on either engine.
//
// EXCEPT BEHIND A LAYER THAT LOCKS THE PAGE. A phone's thread, new-thread page and sheets are modal dialogs over
// the board, and while one is up the reader cannot scroll the list behind it, so an offset away from where that
// list stood is iOS's however tall the list is. Until 2026-12-19 a list taller than the screen was taken for the
// reader's scroll range and the pan stayed: the thread slid up by the keyboard's height, its header and first
// messages off the top, with the list showing between its prompt and the keyboard. It is put back to where the
// list stood, not to 0, so closing the layer finds the list where it was left.

// What Radix's scroll lock (react-remove-scroll) stamps on <body> while a modal layer is up.
const SCROLL_LOCK_ATTR = "data-scroll-locked"

/** Whether the page holds an offset iOS left while revealing a focused field. Pure. */
export function strayPan({ scrollY, home, visual, page }: {
  scrollY: number
  // Where the page stands with no pan: 0 on a page with no scroll range, else where the reader left it.
  home: number
  visual: ViewportReading["visual"]
  // How far the document can be scrolled (lib/pageScrollLock documentScrollRange), and whether a modal layer holds
  // the page still.
  page: { range: number; locked: boolean }
}): boolean {
  if (visual && Math.abs(visual.scale - 1) > 0.01) return false
  if (!page.locked && page.range > 1) return false
  return Math.abs(scrollY - home) > 0.5 || (visual !== null && visual.offsetTop > 0.5)
}

/** Scroll the page back to where it stood whenever iOS pans it while a field inside `ref` has the focus. `fields`
 *  says what counts as one: a page framed there has its own, and the frame is what has the focus here. */
export function useUndoKeyboardPan(ref: RefObject<HTMLElement | null>, enabled: boolean, fields = "textarea, input"): void {
  useLayoutEffect(() => {
    if (!enabled || typeof window === "undefined") return
    let frame = 0
    // Where the page behind a lock stands: read as the layer mounts, and again at every scroll while no field
    // here has the focus, since only a focused field makes iOS pan.
    let stood = window.scrollY
    const fieldFocused = () => {
      const active = document.activeElement
      return active instanceof HTMLElement && ref.current?.contains(active) === true && active.matches(fields)
    }
    const check = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (!fieldFocused()) {
          stood = window.scrollY
          return
        }
        const vv = window.visualViewport
        const range = documentScrollRange()
        const locked = document.body.hasAttribute(SCROLL_LOCK_ATTR)
        // No further than the page still goes: it lets its height go as the field takes the focus (lib/pageScrollLock).
        const home = locked ? Math.min(stood, range) : 0
        if (strayPan({
          scrollY: window.scrollY,
          home,
          visual: vv ? { offsetTop: vv.offsetTop, height: vv.height, scale: vv.scale } : null,
          page: { range, locked },
        })) {
          window.scrollTo(0, home)
        }
      })
    }
    const vv = window.visualViewport
    vv?.addEventListener("scroll", check)
    vv?.addEventListener("resize", check)
    window.addEventListener("scroll", check)
    window.addEventListener("focusin", check)
    return () => {
      cancelAnimationFrame(frame)
      vv?.removeEventListener("scroll", check)
      vv?.removeEventListener("resize", check)
      window.removeEventListener("scroll", check)
      window.removeEventListener("focusin", check)
    }
  }, [ref, enabled, fields])
}

/**
 * The keyboard's inset over `ref`'s box. `ref` must be an element whose BOTTOM is pinned to the bottom
 * of the fixed panel, whatever is in it: the panel itself, or a wrapper that always fits it. Growing the
 * spacer then never moves the edge it measures, and the reading cannot feed back on itself. The spacer
 * itself will not do: in a panel that has run out of room it is pushed out past the panel's bottom, reads
 * that as more keyboard, and grows again (MobileBottomSheet, until 2026-12-23).
 */
export function useKeyboardInset(ref: RefObject<HTMLElement | null>, enabled: boolean): number {
  const [inset, setInset] = useState(0)
  useLayoutEffect(() => {
    if (!enabled || typeof window === "undefined") {
      setInset(0)
      return
    }
    let frame = 0
    let until = 0
    const read = () => {
      const el = ref.current
      if (el) {
        const vv = window.visualViewport
        setInset(keyboardInsetFrom({
          pinnedBottom: restingBottom(el),
          visual: vv ? { offsetTop: vv.offsetTop, height: vv.height, scale: vv.scale } : null,
        }))
      }
      frame = performance.now() < until ? requestAnimationFrame(read) : 0
    }
    // ONE READING IS NEVER THE LAST WORD: it is read again on every frame until nothing has moved for SETTLE_MS.
    // A reading can be wrong for as long as the page is in motion, and no event says when it stops being so. A
    // sheet was read part-way up its slide and its buttons padded with 209px of empty space that nothing re-read
    // (2026-12-01). While a field takes the focus over a scrolled list, iOS pans the page by hundreds of pixels
    // and back, and for a frame the box and the visual viewport are read from either side of the jump
    // (2026-12-23). The same inset again renders nothing. With no field focused and none just left there is no
    // keyboard to follow, so a bar nobody is typing in is read once. A field in a page framed here has the focus
    // inside its frame, and the frame is what has it here (PageFeedbackPage).
    const settle = () => {
      until = performance.now() + SETTLE_MS
      frame ||= requestAnimationFrame(read)
    }
    const measure = () => {
      if (document.activeElement?.matches("textarea, input, iframe, [contenteditable='true']")) settle()
      else frame ||= requestAnimationFrame(read)
    }
    measure()
    const vv = window.visualViewport
    vv?.addEventListener("resize", measure)
    vv?.addEventListener("scroll", measure)
    window.addEventListener("resize", measure)
    // The pan, and useUndoKeyboardPan putting the page back.
    window.addEventListener("scroll", measure)
    // The keyboard opens on focus and closes on blur, and on iOS the viewport events for it can trail
    // the focus change by a frame or two.
    window.addEventListener("focusin", settle)
    window.addEventListener("focusout", settle)
    // And no event at all says that the panel has settled: over a scrolled page whose toolbar is shrunken, iOS
    // lays every fixed box out a toolbar's height short as the keyboard rises, and at full height again a
    // frame after its last viewport event. Read in between, the bar sat 40px down, under Safari's address pill
    // (2026-12-22). So the boxes the bar is pinned in are watched themselves.
    const boxes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure)
    for (let e: HTMLElement | null = ref.current; e && e !== document.body; e = e.parentElement) boxes?.observe(e)
    return () => {
      cancelAnimationFrame(frame)
      boxes?.disconnect()
      vv?.removeEventListener("resize", measure)
      vv?.removeEventListener("scroll", measure)
      window.removeEventListener("resize", measure)
      window.removeEventListener("scroll", measure)
      window.removeEventListener("focusin", settle)
      window.removeEventListener("focusout", settle)
    }
  }, [ref, enabled])
  return enabled ? inset : 0
}

/** The height the visual viewport leaves, which the on-screen keyboard takes from; null where there is none.
 *  At the page's own scale: zoomed in, the viewport shows less of the page, and that is not a keyboard either.
 *  What a phone dialog anchored to the top sizes itself by, so its rows stay above the keyboard
 *  (AddProjectDialog's folder browser, the command palette). */
export function useVisibleHeight(enabled: boolean): number | null {
  const [height, setHeight] = useState<number | null>(null)
  useEffect(() => {
    const viewport = window.visualViewport
    if (!enabled || !viewport) return
    const read = () => setHeight(Math.round(viewport.height * viewport.scale))
    read()
    viewport.addEventListener("resize", read)
    return () => viewport.removeEventListener("resize", read)
  }, [enabled])
  return height
}
