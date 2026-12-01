import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode, type TransitionEvent } from "react"

// THE PHONE'S SHEETS AND ITS NEW-THREAD PAGE LEAVE AS THEY ARRIVED. Until 2026-12-01 each slid up and then
// vanished in one frame, because each was drawn only while its owner's flag was set (`{open && <Sheet/>}`):
// the close removed it before anything could move. Now the owner wraps the same line in <SheetPresence>,
// which keeps the last thing it drew on screen while it leaves, and the sheet reads that from
// useSheetPhase. Every close goes through it, whoever started it — a scrim tap, Escape, Back, a pick, an
// action that finishes the sheet — because it is the owner's flag turning off that starts the exit, not a
// path inside the sheet.
//
// The motion itself is CSS (styles.css, "phone sheets"): `data-sheet-phase` on the panel and its scrim is
// "entering" for the first frame, "open", then "leaving". A transition, not a keyframe animation, so a
// sheet opened again mid-exit turns around from where it is.
//
// Swipe down to close (useSheetDrag) moves the panel by hand, and hands it to the same exit.

export type SheetPhase = "entering" | "open" | "leaving"

interface SheetExit {
  leaving: boolean
  exited: () => void
}

const SheetExitContext = createContext<SheetExit | null>(null)

/** Longest exit in styles.css (the page's 300ms) with room to spare: a transition that never ends — the
 *  tab hidden mid-exit, a style that does not move — still lets the sheet go. */
const EXIT_FALLBACK_MS = 450

const isShown = (node: ReactNode) => node !== null && node !== undefined && node !== false

/** `{open && <Sheet/>}` → `<SheetPresence>{open && <Sheet/>}</SheetPresence>`: the sheet stays drawn,
 *  leaving, until its exit ends. Opened again before then, it is the same sheet, and it comes back. */
export function SheetPresence({ children }: { children: ReactNode }) {
  const shown = isShown(children)
  const lastRef = useRef<ReactNode>(shown ? children : null)
  if (shown) lastRef.current = children
  const [gone, setGone] = useState(!shown)
  if (shown && gone) setGone(false)
  const exited = useCallback(() => setGone(true), [])
  if (gone && !shown) return null
  return <SheetExitContext.Provider value={{ leaving: !shown, exited }}>{shown ? children : lastRef.current}</SheetExitContext.Provider>
}

/**
 * The phase a sheet draws as `data-sheet-phase`, and the handler its panel calls when a transition ends.
 * `animated: false` (the desktop's new-thread dialog, which does not move) leaves at once. A sheet with no
 * SheetPresence around it never leaves: it is unmounted, as before.
 */
export function useSheetPhase({ animated = true }: { animated?: boolean } = {}): {
  phase: SheetPhase
  /** The entrance has finished: the panel is where it rests, and what is measured or focused in it is
   *  where it will stay. */
  settled: boolean
  onTransitionEnd: (event: TransitionEvent<HTMLElement>) => void
} {
  const exit = useContext(SheetExitContext)
  const leaving = exit?.leaving ?? false
  // Open on the next frame: a sheet mounted already open would skip its entrance.
  const [entered, setEntered] = useState(false)
  useEffect(() => {
    const raf = requestAnimationFrame(() => setEntered(true))
    return () => cancelAnimationFrame(raf)
  }, [])
  // Settled on the panel's own transition ending, or, for one that does not move or whose transition never
  // reports, a beat after the longest entrance.
  const [settled, setSettled] = useState(!animated)
  useEffect(() => {
    if (!entered || settled) return
    const timer = setTimeout(() => setSettled(true), EXIT_FALLBACK_MS + 50)
    return () => clearTimeout(timer)
  }, [entered, settled])
  const exitedRef = useRef(exit?.exited)
  exitedRef.current = exit?.exited
  useEffect(() => {
    if (!leaving) return
    if (!animated) {
      exitedRef.current?.()
      return
    }
    const timer = setTimeout(() => exitedRef.current?.(), EXIT_FALLBACK_MS)
    return () => clearTimeout(timer)
  }, [leaving, animated])
  const onTransitionEnd = useCallback((event: TransitionEvent<HTMLElement>) => {
    // The panel's own move, not a row's hover fade inside it.
    if (event.target !== event.currentTarget) return
    if (leaving) exitedRef.current?.()
    else if (entered) setSettled(true)
  }, [leaving, entered])
  return { phase: leaving ? "leaving" : entered ? "open" : "entering", settled, onTransitionEnd }
}

// ── Swipe down to close ──────────────────────────────────────────────────────────────────────────────

/** Past this share of the panel's height, a release closes it. */
const DISMISS_FRACTION = 0.3
/** A flick this fast (px/ms) closes it from any distance. */
const DISMISS_VELOCITY = 0.5
/** Movement before the gesture picks an axis: under it a tap is still a tap. */
const SLOP_PX = 6
/** A finger held still this long (ms) before it lifts has no flick left in it. */
const FLICK_STALE_MS = 80

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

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
 * Drag the panel down to close it. A pull starts anywhere on the panel except inside a list that is not
 * scrolled to its top (there the finger scrolls the list, as it always has) and in a text field (where it
 * selects text). A sideways move is left to a sideways strip. Released past 30% of its height, or flicked,
 * the panel slides out at the finger's speed and `onDismiss` closes the sheet as a scrim tap would; short
 * of that it springs back. The scrim follows the panel.
 *
 * `onDismiss` returning `false` is the owner refusing the close (a comment with unsaved text, a removal
 * in flight): the sheet springs back as if the pull had fallen short, rather than sliding off a sheet
 * that stays open, modal and invisible.
 */
export function useSheetDrag(panel: HTMLElement | null, scrim: HTMLElement | null, onDismiss: () => boolean | void, enabled = true): void {
  const dismissRef = useRef(onDismiss)
  dismissRef.current = onDismiss
  useEffect(() => {
    if (!panel || !enabled) return
    let startY = 0
    let startX = 0
    let mode: "idle" | "deciding" | "dragging" | "ignored" = "idle"
    let offset = 0
    // The last few moves, for the release velocity.
    let samples: { y: number; t: number }[] = []

    const reset = () => {
      panel.style.transition = ""
      panel.style.transform = ""
      if (scrim) {
        scrim.style.transition = ""
        scrim.style.opacity = ""
      }
    }
    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || panel.dataset.sheetPhase !== "open") {
        mode = "ignored"
        return
      }
      const target = e.target instanceof Element ? e.target : null
      const field = target?.closest("input, textarea, select, [contenteditable='true']")
      const scroller = scrollerOf(target, panel)
      mode = field || (scroller && scroller.scrollTop > 0) ? "ignored" : "deciding"
      startY = e.touches[0].clientY
      startX = e.touches[0].clientX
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
        // Sideways (the recent strip, the tabs) or upward (the list scrolling down): not a close.
        if (Math.abs(dx) > Math.abs(dy) || dy < 0) {
          mode = "ignored"
          return
        }
        mode = "dragging"
        panel.style.transition = "none"
        if (scrim) scrim.style.transition = "none"
      }
      // The list under the finger must not rubber-band while the panel moves.
      e.preventDefault()
      offset = Math.max(0, dy)
      panel.style.transform = `translateY(${offset}px)`
      if (scrim) scrim.style.opacity = String(1 - offset / panel.offsetHeight)
      samples.push({ y, t: e.timeStamp })
      if (samples.length > 5) samples.shift()
    }
    const onEnd = (e: TouchEvent) => {
      if (mode !== "dragging") {
        mode = "idle"
        return
      }
      mode = "idle"
      const first = samples[0]
      const last = samples[samples.length - 1]
      // The moves' own speed, unless the finger stopped before it lifted: a pull that pauses and lets go
      // is a release, not a flick.
      const velocity = last.t > first.t && e.timeStamp - last.t < FLICK_STALE_MS ? (last.y - first.y) / (last.t - first.t) : 0
      const height = panel.offsetHeight
      // Asked first, so a refused close never starts the exit.
      if ((offset > height * DISMISS_FRACTION || (velocity > DISMISS_VELOCITY && offset > SLOP_PX)) && dismissRef.current() !== false) {
        // Out at the finger's own speed, never slower than the sheet's own exit and never a snap.
        const remaining = height - offset
        const ms = reducedMotion() ? 160 : Math.round(Math.min(260, Math.max(140, remaining / Math.max(velocity, 0.01))))
        // Opacity too: under reduced motion the class fades the panel as it leaves, and an inline
        // transition naming transform alone would cut that fade to a snap.
        panel.style.transition = `transform ${ms}ms cubic-bezier(0.32, 0.72, 0, 1), opacity ${ms}ms ease-out`
        panel.style.transform = "translateY(100%)"
        if (scrim) {
          scrim.style.transition = `opacity ${ms}ms ease-out`
          scrim.style.opacity = "0"
        }
      } else {
        // Back up on the sheet's own entrance curve (styles.css): dropping the inline values hands the
        // panel back to its class, and the class's transition carries it there.
        reset()
      }
    }
    panel.addEventListener("touchstart", onStart, { passive: true })
    panel.addEventListener("touchmove", onMove, { passive: false })
    panel.addEventListener("touchend", onEnd)
    panel.addEventListener("touchcancel", onEnd)
    return () => {
      panel.removeEventListener("touchstart", onStart)
      panel.removeEventListener("touchmove", onMove)
      panel.removeEventListener("touchend", onEnd)
      panel.removeEventListener("touchcancel", onEnd)
    }
  }, [panel, scrim, enabled])
}
