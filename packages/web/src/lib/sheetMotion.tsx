import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type SyntheticEvent, type TransitionEvent } from "react"
import { keyboardRising } from "./focusInTap.ts"
import { prefersReducedMotion } from "./sheet.ts"
import { noteLayerLeft } from "./steadyPress.ts"

// THE PHONE'S SHEETS AND ITS NEW-THREAD PAGE LEAVE AS THEY ARRIVED. Until 2026-12-01 each slid up and then
// vanished in one frame, because each was drawn only while its owner's flag was set (`{open && <Sheet/>}`):
// the close removed it before anything could move. Now the owner wraps the same line in <SheetPresence>,
// which keeps the last thing it drew on screen while it leaves, and the sheet reads that from
// useSheetPhase. Every close goes through it, whoever started it — a scrim tap, Escape, Back, a pick, an
// action that finishes the sheet — because it is the owner's flag turning off that starts the exit, not a
// path inside the sheet. `sheetPresence.guard.test.ts` fails on a phone sheet mounted without one.
//
// The motion itself is CSS (styles.css, "phone sheets"): `data-sheet-phase` on the panel and its scrim is
// "entering" for the first frame, "open", then "leaving".
//
// Swipe down to close (useSheetGesture) moves the panel by hand, and hands it to the same exit. It is the
// one drag every phone layer that rises from the bottom closes on, the Settings sheet included
// (lib/settingsSheetMotion), with the one set of timings below: two copies of it, with a quarter and 30%
// for the same release, were on main for an afternoon (2026-12-01).
//
// THE DESKTOP'S DIALOGS LEAVE AS THEY ARRIVED TOO (useDialogPhase, below): ui/Dialog, ui/Overlay, ⌘K, New
// thread and the sign-in. Until 2026-12-05 they faded in and cut out, or cut both ways, because their
// owners drew them by a flag just as the sheets were. They are held by the same <SheetPresence>, and the
// same guard (sheetPresence.guard.test.ts) finds the ones mounted without one.

/** The curve every phone layer rises and falls on, the one iOS sheets settle on. */
export const SHEET_EASE = "cubic-bezier(0.32, 0.72, 0, 1)"
/** A bottom sheet: in, and out about a third faster, since it is going somewhere nobody asked to watch. */
export const SHEET_IN_MS = 380
export const SHEET_OUT_MS = 260
/** A layer the size of the screen (the new-thread page, Settings), slower to match its size. */
export const PAGE_IN_MS = 420
export const PAGE_OUT_MS = 300
/** Under reduced motion nothing moves by itself: every layer cross-fades in this long. */
export const SHEET_FADE_MS = 160
// styles.css spells the same numbers ("phone sheets"), and sheetMotion.test.ts holds the two together.

export type SheetPhase = "entering" | "open" | "leaving"

interface SheetExit {
  leaving: boolean
  exited: () => void
  mountPanel: () => () => void
}

const SheetExitContext = createContext<SheetExit | null>(null)

/** Longest exit (PAGE_OUT_MS) with room to spare: a transition that never ends — the tab hidden mid-exit,
 *  a style that does not move — still lets the sheet go. */
const EXIT_FALLBACK_MS = PAGE_OUT_MS + 150

const isShown = (node: ReactNode) => node !== null && node !== undefined && node !== false

/**
 * `{open && <Sheet/>}` → `<SheetPresence>{open && <Sheet/>}</SheetPresence>`: the sheet stays drawn,
 * leaving, until its exit ends.
 *
 * EACH OPENING IS A FRESH MOUNT. A sheet opened again before its exit ended does not get the leaving one
 * back: that one has already closed (its history entry popped, its close latched, its focus handed on), and
 * reused it would draw as open while every close path inside it was spent, so a scrim tap did nothing. The
 * leaving one goes at once and the new one rises. A modal sheet's own layer takes every tap meanwhile, so a
 * finger cannot get here; a key or a notification can.
 *
 * `onPresenceChange` follows what is drawn, including the exit. Replacing a leaving sheet with a fresh
 * opening never reports a gap to the owner.
 *
 * Memoized: closed, its children are `null` from one render to the next, so a host that re-renders often (the
 * phone board, on every board delta) does not draw it again for nothing.
 */
export const SheetPresence = memo(function SheetPresence({ children, onPresenceChange }: { children: ReactNode; onPresenceChange?: (drawn: boolean) => void }) {
  const shown = isShown(children)
  const [opening, setOpening] = useState(0)
  const [wasShown, setWasShown] = useState(shown)
  const [gone, setGone] = useState(shown ? -1 : 0)
  if (shown !== wasShown) {
    setWasShown(shown)
    if (shown) setOpening(opening + 1)
  }
  const lastRef = useRef<ReactNode>(null)
  if (shown) lastRef.current = children
  // A sheet can drop its panel before it closes (the last question was answered or withdrawn). Nobody
  // is left to report a transition then. A replacement panel in the same opening gets its own exit.
  const mountPanel = useCallback(() => {
    setGone(-1)
    return () => setGone(opening)
  }, [opening])
  const exit = useMemo<SheetExit>(() => ({ leaving: !shown, exited: () => setGone(opening), mountPanel }), [shown, opening, mountPanel])
  const drawn = shown || gone !== opening
  useLayoutEffect(() => { onPresenceChange?.(drawn) }, [drawn, onPresenceChange])
  if (!drawn) return null
  return <SheetExitContext.Provider key={opening} value={exit}>{shown ? children : lastRef.current}</SheetExitContext.Provider>
})

/**
 * The phase a sheet draws as `data-sheet-phase`, and the handler its panel calls when a transition ends.
 * `animated: false` (the desktop's new-thread dialog, which does not move) leaves at once.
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
  // Open on the next frame: a sheet mounted already open would skip its entrance. One whose tap asked for the
  // keyboard waits below the screen until that is coming up, since Safari draws nothing before then (lib/focusInTap
  // keyboardRising).
  const [entered, setEntered] = useState(false)
  useEffect(() => {
    let raf = 0
    let gone = false
    const enter = () => {
      if (!gone) raf = requestAnimationFrame(() => setEntered(true))
    }
    const rising = animated ? keyboardRising() : undefined
    if (rising) void rising.then(enter)
    else enter()
    return () => {
      gone = true
      cancelAnimationFrame(raf)
    }
  }, [])
  // Settled on the panel's own transition ending, or, for one that does not move or whose transition never
  // reports, a beat after the longest entrance.
  const [settled, setSettled] = useState(!animated)
  useEffect(() => {
    if (!entered || settled) return
    const timer = setTimeout(() => setSettled(true), EXIT_FALLBACK_MS + 50)
    return () => clearTimeout(timer)
  }, [entered, settled])
  const mountPanel = exit?.mountPanel
  useLayoutEffect(() => mountPanel?.(), [mountPanel])
  const exitedRef = useRef(exit?.exited)
  exitedRef.current = exit?.exited
  // A LEAVING SHEET UNCOVERS WHAT IT HID, from the first frame of its exit, since it takes no taps while it
  // slides away: a finger aimed at its footer lands on the phone's bottom bar instead, whose approval pills
  // must not count it (lib/steadyPress). Once, at the exit's start, or at unmount for one that never left.
  const uncoveredRef = useRef(false)
  useEffect(() => {
    if (!leaving || uncoveredRef.current) return
    uncoveredRef.current = true
    noteLayerLeft()
  }, [leaving])
  useEffect(() => () => {
    if (!uncoveredRef.current) noteLayerLeft()
  }, [])
  useEffect(() => {
    if (!leaving) return
    // One closed before it entered is still below the screen, with no transition to end.
    if (!animated || !entered) {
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

/**
 * A LEAVING SHEET LETS GO OF THE PAGE. It is still drawn while it slides away, but it is closed: its Radix
 * root gets `open={phase !== "leaving"}`, with the portal force-mounted so it stays drawn, and Radix drops
 * its focus trap and its block on taps outside. A tap that closes a sheet and focuses a field at once (Take
 * back to edit, lib/focusInTap) leaves the caret in the field, where a trap still up for the exit pulled it
 * back into the sheet.
 *
 * Radix hands the focus back to the sheet's opener as the sheet unmounts, which is now the end of its exit.
 * By then a tap may have put it in a field, and iOS's keyboard with it, so this leaves a focus that has gone
 * somewhere: pass it as the content's `onCloseAutoFocus`. A focus that was in the sheet went to <body> with
 * it, and goes back to the opener as before.
 */
export function keepMovedFocus(event: Event): void {
  const active = document.activeElement
  if (active && active !== document.body) event.preventDefault()
}

// ── A layer's pages ─────────────────────────────────────────────────────────────────────────────────

/** A layer moving from one page to the next: the new page settles, and a sheet slides to its height, this long. */
export const PAGE_CROSS_MS = 320
/** The page that leaves fades a little sooner than the new one settles, so the two are never both legible. */
export const PAGE_CROSS_OUT_MS = 140
/** How long the new page waits, clear, before it fades up. */
export const PAGE_CROSS_FADE_DELAY_MS = 60
/** How far a page drifts sideways as it arrives or leaves: a hint of the direction, not a full push. */
const PAGE_CROSS_SHIFT_PX = 28
/** A page pushed over another (`push`): the same move as the phone Settings sheet's own pages (SettingsDrawer.tsx). */
const PAGE_PUSH_MS = 300

/**
 * Which way a layer moves from the pages it has shown (`trail`, oldest first) to `next`: back to one it has
 * shown, or on to a new one. Back returns the trail cut to that page; on adds `next` to it. Pure.
 */
export function stepPages(trail: readonly string[], next: string): { direction: "back" | "forward"; trail: string[] } {
  const at = trail.indexOf(next)
  if (at >= 0) return { direction: "back", trail: trail.slice(0, at + 1) }
  return { direction: "forward", trail: [...trail, next] }
}

interface Outgoing {
  /** The old page's key. */
  page: string
  ghost: HTMLElement
  scrollTop: number
  /** Where the old page sat in the box holding it, which keeps its place in that box as the layer resizes. */
  at: { left: number; top: number; width: number; height: number }
  /** How much of the sheet stood on the screen, for a layer passed as `sheet`. */
  height: number | undefined
  direction: "back" | "forward"
  /** How visible the old page was: one still fading in when the layer turned back leaves from there. */
  opacity: number
}

/**
 * THE MOVE FROM ONE PAGE OF A LAYER TO THE NEXT. A layer that pages swapped its content in one frame until
 * 2026-12-09: the phone sheets (the ⋯ sheet's Snooze and Rename, a project's Rename and Remove, an answer's
 * steps, the push sheet's project list and a project), the desktop's paging dialogs (a project's settings)
 * and the changelog's list and release pages. The old page vanished as the new one appeared, and a bottom
 * sheet jumped to the new page's height. Now the old page fades out over the new one, the new one fades in,
 * each drifting a few pixels the way the layer went (on to a page it has not shown from the right, back to
 * one it has from the left), and a bottom sheet passed as `sheet` slides from the old page's height to the new
 * (slideSheet).
 *
 * `pageKey` names the page, the same `scrollKey` that starts each page at its top. `scroller` finds the
 * page's scroller, the box that is crossed: the old page is gone from the DOM by the time an effect runs, so
 * its look is taken while the new page renders, as a copy of that scroller, inert and hidden from assistive
 * tech, laid over the new one for the crossing (`data-page-leaving`) and then removed. A layer that sizes
 * itself to its parts skips that copy (ui/Dialog's glide). The motion is the Web Animations API, so it writes
 * no inline style for a swipe (useSheetDrag) or the layer's own CSS transitions to fight with, and a page that
 * changes again mid-crossing starts from wherever the last had got to. Only an `active` layer crosses: one
 * still arriving or already leaving just swaps. Under reduced motion the pages only cross-fade and nothing
 * resizes.
 *
 * `push` is for pages that fill their layer, side to side: the changelog's. They are full panels of text, and
 * crossed in place they read as one garbled page, so the new one slides in from the right edge over the old,
 * which moves back a quarter and fades, and going back runs the same move in reverse. The box holding the
 * scroller clips both. `root` is the page every other steps back to, for a layer that can open on one of those
 * (the update toast opens the changelog on a release): without it, its first Back would read as a step on.
 */
/** Where `el` sits in its parent's box, and its size. */
function placeIn(el: HTMLElement): { left: number; top: number; width: number; height: number } {
  const rect = el.getBoundingClientRect()
  const holder = el.parentElement?.getBoundingClientRect()
  return { left: rect.left - (holder?.left ?? 0), top: rect.top - (holder?.top ?? 0), width: rect.width, height: rect.height }
}

export function usePageCrossing(pageKey: string, { scroller, active, sheet = null, push = false, root = pageKey }: {
  scroller: () => HTMLElement | null
  active: boolean
  sheet?: HTMLElement | null
  push?: boolean
  root?: string
}): void {
  const [shown, setShown] = useState(pageKey)
  const trail = useRef<string[]>(root === pageKey ? [pageKey] : [root, pageKey])
  const outgoing = useRef<Outgoing | null>(null)
  // The trail's last page is the one shown, so a render React runs twice steps once.
  if (shown !== pageKey && trail.current[trail.current.length - 1] !== pageKey) {
    const step = stepPages(trail.current, pageKey)
    trail.current = step.trail
    outgoing.current = null
    // The old page, as it is on screen right now: the DOM still holds it while the new one renders.
    const from = active ? scroller() : null
    if (from && typeof from.animate === "function") {
      const ghost = from.cloneNode(true) as HTMLElement
      ghost.removeAttribute("data-scroll-view")
      for (const el of ghost.querySelectorAll("[id]")) el.removeAttribute("id")
      outgoing.current = { page: shown, ghost, scrollTop: from.scrollTop, at: placeIn(from), height: sheet ? standingHeight(sheet) : undefined, direction: step.direction, opacity: Number.parseFloat(getComputedStyle(from).opacity) || 0 }
    }
  }
  if (shown !== pageKey) setShown(pageKey)
  const running = useRef<Crossing | null>(null)
  useLayoutEffect(() => {
    const out = outgoing.current
    outgoing.current = null
    const to = scroller()
    if (!out || !to?.parentElement) return
    // A crossing still running gives way to this one, from where it has got to. Its copy finishes fading on
    // its own: taken away at once, a page that was still half on screen vanished in one frame.
    // A push's copy goes now, and the page it is a copy of, if that is the one coming back, carries on from
    // where the copy was: left to fade, it was the same text drawn twice, side by side.
    const last = running.current
    let resume: { left: number; opacity: number } | null = null
    if (last) {
      if (push && last.ghost.isConnected) {
        if (last.page === pageKey) resume = { left: placeIn(last.ghost).left, opacity: Number.parseFloat(getComputedStyle(last.ghost).opacity) || 0 }
        last.ghost.remove()
      }
      stopCrossing(last)
      running.current = null
    }
    try {
      running.current = { page: out.page, ...cross(out, to, sheet, push, resume) }
    } catch (error) {
      // Motion is never worth a broken layer: the new page is already in place, so drop the copy and stop.
      out.ghost.remove()
      console.warn("[frizz] page crossing skipped", error)
    }
  }, [shown])
  useEffect(() => () => {
    running.current?.ghost.remove()
    if (running.current) stopCrossing(running.current)
  }, [])
}

interface Crossing {
  /** The page leaving in it, whose copy `ghost` is. */
  page: string
  ghost: HTMLElement
  animations: Animation[]
  /** Takes back what a sheet's slide wrote on it (slideSheet). */
  settle?: () => void
}

function stopCrossing(crossing: Crossing): void {
  for (const a of crossing.animations) a.cancel()
  crossing.settle?.()
}

/** Lays the old page's copy over `to` and starts the crossing (usePageCrossing). */
function cross(out: Outgoing, to: HTMLElement, sheet: HTMLElement | null, push: boolean, resume: { left: number; opacity: number } | null): Omit<Crossing, "page"> {
  const holderEl = to.parentElement!
  const { ghost, scrollTop, at, height, direction, opacity } = out
  const reduced = prefersReducedMotion()
  ghost.setAttribute("aria-hidden", "true")
  ghost.setAttribute("inert", "")
  ghost.dataset.pageLeaving = ""
  Object.assign(ghost.style, { position: "absolute", width: `${at.width}px`, height: `${at.height}px`, overflow: "hidden", pointerEvents: "none", margin: "0" })
  // Beside the new page, in the old one's place in the box holding both: a bottom sheet's panel has already
  // taken the new page's height, so the old page's place on the screen is not where it will be drawn. Over it
  // too, except under a page being pushed on, which covers it.
  const pushing = push && !reduced
  if (pushing && direction === "forward") to.before(ghost)
  else to.after(ghost)
  // A copy that joins the page replays any CSS entrance its page had (a page fading in on its own): it
  // leaves from where that page was, finished. One that never ends (a spinner) cannot be finished, and
  // `finish` throws on it: it spins on in the copy as it did on the page.
  for (const a of ghost.getAnimations({ subtree: true })) {
    if (Number.isFinite(a.effect?.getComputedTiming().endTime ?? Number.POSITIVE_INFINITY)) a.finish()
  }
  const box = (ghost.offsetParent ?? document.body).getBoundingClientRect()
  const holder = holderEl.getBoundingClientRect()
  const rect = { left: holder.left + at.left, top: holder.top + at.top }
  const parent = ghost.offsetParent instanceof HTMLElement ? ghost.offsetParent : null
  ghost.style.left = `${rect.left - box.left - (parent?.clientLeft ?? 0) + (parent?.scrollLeft ?? 0)}px`
  ghost.style.top = `${rect.top - box.top - (parent?.clientTop ?? 0) + (parent?.scrollTop ?? 0)}px`
  ghost.scrollTop = scrollTop
  if (pushing) return { ghost, animations: pushPages(ghost, to, direction, opacity, resume) }
  const shift = reduced ? 0 : direction === "forward" ? PAGE_CROSS_SHIFT_PX : -PAGE_CROSS_SHIFT_PX
  const animations: Animation[] = [
    // The new page drifts in from the first frame, and shows a beat later, once the old one is mostly gone.
    to.animate([{ transform: `translateX(${shift}px)` }, { transform: "translateX(0)" }], { duration: PAGE_CROSS_MS, easing: SHEET_EASE }),
    to.animate([{ opacity: 0 }, { opacity: 1 }], { duration: PAGE_CROSS_MS - PAGE_CROSS_FADE_DELAY_MS, delay: PAGE_CROSS_FADE_DELAY_MS, easing: "ease-out", fill: "backwards" }),
  ]
  const slide = sheet && !reduced && height !== undefined ? slideSheet(sheet, to, height) : null
  if (slide) animations.push(...slide.animations)
  // The copy fades from as visible as its page was, and goes once it has: a later crossing leaves it to.
  const fade = ghost.animate([{ opacity, transform: "translateX(0)" }, { opacity: 0, transform: `translateX(${-shift}px)` }], { duration: PAGE_CROSS_OUT_MS, easing: "ease-out", fill: "forwards" })
  void fade.finished.then(() => ghost.remove(), () => ghost.remove())
  return { ghost, animations, settle: slide?.settle }
}

/** The sheets sliding to a new height, and what ends each slide (slideSheet). */
const sliding = new WeakMap<HTMLElement, () => void>()

/** Put a sheet that is still sliding to a page's height (slideSheet) where that page has it, now. */
export function endSheetSlide(sheet: HTMLElement): void {
  sliding.get(sheet)?.()
}

/** How much of a bottom sheet stands on the screen: its box, less how far a slide still holds it down. */
function standingHeight(sheet: HTMLElement): number {
  const held = Number.parseFloat(getComputedStyle(sheet).translate.split(" ")[1] ?? "") || 0
  return sheet.getBoundingClientRect().height - held
}

/**
 * A bottom sheet's way from `from`, how tall it stood, to the height its new page has given it.
 *
 * NOTHING RUNS PER FRAME, as in ui/Fold. The sheet's height itself was eased until 2026-12-23, and every frame of
 * that is a layout and a repaint of the sheet: with iOS Safari held to a phone's slower cores it drew three to
 * seven positions of the move, about 118ms apart, while the sheet's own rise and fall stayed smooth. Now the
 * sheet is laid out once and slides on `translate`, which the compositor moves. It hangs from the bottom of the
 * screen, so a slide and a change of height look the same:
 *
 *   - a taller page's sheet starts down by the difference and comes up;
 *   - a shorter page's sheet keeps the height it had, slides down by the difference, and the room that kept it,
 *     all of it off the screen by then, goes with the slide. The room is padding INSIDE the scroller, which clips
 *     what it holds: under it, the list ended at its new height at once, over rows still sliding up into it.
 *
 * `translate` and not `transform`, which is the sheet's own rise, exit and swipe: any of them can start before
 * this ends, and the two add up.
 *
 * WHAT IS UNDER THE PAGE HOLDS STILL (`data-sheet-foot`): the sheet's buttons and the keyboard's strip, which sit
 * on the bottom edge before and after. They slide the opposite way on the same clock, so a finger on its way to
 * Allow or Continue finds the button where it was. They pass over the page as it slides, so they carry the
 * sheet's color with them, down to the edge. A page with no buttons holds the empty strip still all the same:
 * the keyboard's height is measured from it (lib/keyboardInset), and one sliding with the sheet read as a
 * keyboard 315px tall before there was any.
 */
function slideSheet(sheet: HTMLElement, scroller: HTMLElement, from: number, clock: SlideClock = { duration: PAGE_CROSS_MS, easing: SHEET_EASE }): { animations: Animation[]; settle: () => void } | null {
  const change = sheet.getBoundingClientRect().height - from
  if (Math.abs(change) <= 1) return null
  const foot = sheet.querySelector<HTMLElement>(":scope > [data-sheet-foot]")
  if (change < 0) scroller.style.paddingBottom = `${Number.parseFloat(getComputedStyle(scroller).paddingBottom) - change}px`
  if (foot) {
    const color = backgroundBehind(foot)
    foot.style.backgroundColor = color
    foot.style.boxShadow = `0 ${foot.offsetHeight}px 0 ${color}`
  }
  const settle = () => {
    sliding.delete(sheet)
    scroller.style.paddingBottom = ""
    if (!foot) return
    foot.style.backgroundColor = ""
    foot.style.boxShadow = ""
  }
  // Held at its end until `settle` runs beside the cancel, in one task: the padding and the slide it was for go in
  // the same frame.
  const timing: KeyframeAnimationOptions = { ...clock, fill: "forwards" }
  const [start, end] = change > 0 ? [change, 0] : [0, -change]
  const animations = [sheet.animate([{ translate: `0 ${start}px` }, { translate: `0 ${end}px` }], timing)]
  if (foot) animations.push(foot.animate([{ translate: `0 ${-start}px` }, { translate: `0 ${-end}px` }], timing))
  const finish = () => {
    for (const a of animations) a.cancel()
    settle()
  }
  sliding.set(sheet, finish)
  void animations[0].finished.then(() => {
    // A sheet already on its way out keeps both until it is gone: it leaves by its own height (`translateY(100%)`),
    // so losing the padding part-way down pulled it back up the screen.
    if (sheet.dataset.sheetPhase === "leaving") return
    finish()
  }, () => {})
  return { animations, settle }
}

export interface SlideClock { duration: number; easing: string }

/**
 * A bottom sheet whose own content opens and shuts (ui/Fold), sliding to its new height as `key` changes, on the
 * folds' clock. `scroller` is the list in it. A sheet that pages gets the same slide from `usePageCrossing`.
 */
export function useSheetSlide(sheet: HTMLElement | null, scroller: HTMLElement | null, key: string, clock: SlideClock): void {
  const [shown, setShown] = useState(key)
  const from = useRef<number | undefined>(undefined)
  const running = useRef<ReturnType<typeof slideSheet>>(null)
  const stop = () => {
    for (const a of running.current?.animations ?? []) a.cancel()
    running.current?.settle()
    running.current = null
  }
  // Read while the DOM still holds what the sheet showed.
  if (shown !== key) {
    from.current = sheet ? standingHeight(sheet) : undefined
    setShown(key)
  }
  useLayoutEffect(() => {
    const was = from.current
    from.current = undefined
    if (!sheet || !scroller || was === undefined || typeof sheet.animate !== "function") return
    stop()
    if (!prefersReducedMotion()) running.current = slideSheet(sheet, scroller, was, clock)
  }, [shown])
  useEffect(() => stop, [])
}

/** The page on top slides between its place and the right edge, over the one beneath, which rests a quarter back.
 *  `resume` is where the arriving page had got to, when it was still leaving. */
function pushPages(ghost: HTMLElement, to: HTMLElement, direction: "back" | "forward", opacity: number, resume: { left: number; opacity: number } | null): Animation[] {
  // A page is drawn on its layer's background and has none of its own, so on top it would show the other through.
  const backgroundColor = backgroundBehind(to)
  const timing: KeyframeAnimationOptions = { duration: PAGE_PUSH_MS, easing: SHEET_EASE }
  const from = resume ? `translateX(${resume.left}px)` : null
  const [leave, arrive]: [Keyframe[], Keyframe[]] = direction === "forward"
    ? [
        [{ transform: "translateX(0)", opacity }, { transform: "translateX(-25%)", opacity: 0 }],
        [{ transform: from ?? "translateX(100%)", backgroundColor }, { transform: "translateX(0)", backgroundColor }],
      ]
    : [
        [{ transform: "translateX(0)", backgroundColor }, { transform: "translateX(100%)", backgroundColor }],
        [{ transform: from ?? "translateX(-25%)", opacity: resume?.opacity ?? 0 }, { transform: "translateX(0)", opacity: 1 }],
      ]
  const leaving = ghost.animate(leave, { ...timing, fill: "forwards" })
  void leaving.finished.then(() => ghost.remove(), () => ghost.remove())
  return [to.animate(arrive, timing)]
}

function backgroundBehind(el: HTMLElement): string {
  for (let at: HTMLElement | null = el; at; at = at.parentElement) {
    const color = getComputedStyle(at).backgroundColor
    if (color !== "transparent" && color !== "rgba(0, 0, 0, 0)") return color
  }
  return "Canvas"
}

type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number }

/**
 * The clip that shows only `from` of a layer resting at `to`, as a CSS `inset()`, for a layer that grows out of
 * the one it replaces (the Goal panel out of its preview). Null when the two hardly meet, under 60% of `from`
 * inside `to` (a panel flipped to the glyph's other side): there is nothing to grow from, so it fades. Pure.
 */
export function clipFrom(from: Box, to: Box): string | null {
  const overlap = Math.max(0, Math.min(from.right, to.right) - Math.max(from.left, to.left)) * Math.max(0, Math.min(from.bottom, to.bottom) - Math.max(from.top, to.top))
  if (overlap < 0.6 * from.width * from.height) return null
  return [from.top - to.top, to.right - from.right, to.bottom - from.bottom, from.left - to.left].map((n) => `${Math.max(0, Math.round(n))}px`).join(" ")
}

// ── Dialogs ─────────────────────────────────────────────────────────────────────────────────────────

/** A dialog in, and out a little quicker: the size of a popover's motion, not a sheet's (styles.css,
 *  "dialogs"; sheetMotion.test.ts holds the two together). */
export const DIALOG_IN_MS = 70
export const DIALOG_OUT_MS = 50

/** The one open dialog dropped without an exit in the commit now running, if any (useDialogPhase). */
let droppedOpen: object | null = null

/**
 * THE PHASE OF A DIALOG, for `data-sheet-phase` on its scrim and its panel (styles.css, "dialogs"): a fade
 * and a small rise and scale in, a quicker fade out. It leaves when `open` turns false, for a dialog its
 * owner keeps mounted, or when the <SheetPresence> holding it lets it go, for one drawn by a flag; either
 * way it stays drawn (`drawn`) until the panel's transition ends, and the owner draws nothing once it is
 * false. A leaving dialog is closed: its Radix root gets `open={phase !== "leaving"}` with the portal
 * force-mounted, so it holds no focus trap and no block on the page while it fades, and the stylesheet
 * lets every tap through it (`[data-sheet-phase="leaving"]`).
 *
 * ONE DIALOG SWAPPED FOR ANOTHER ARRIVES IN PLACE. A dialog that pages through views by drawing a
 * different dialog for each (a list, then a form, with the form's × going back) unmounts one open dialog
 * and mounts the next in the same commit. Each entering on its own, the scrim went from dim to clear to
 * dim again under a panel that blinked out and popped back. So a dialog that mounts in the same commit as
 * an open one is dropped starts "open": the scrim stays as it was and the new panel replaces the old,
 * as a view changing inside one dialog would.
 */
export function useDialogPhase(open = true, { animated = true }: {
  /** False: it is drawn open on its first frame and goes at once. ⌘K, a launcher, whose 120ms entrance
   *  measured about 50ms slower to read than the pop-in it replaced, and which must not fade over whatever
   *  a command opened (review of colinhacks/frizz#234, painted frames). */
  animated?: boolean
} = {}): {
  phase: SheetPhase
  /** Whether to draw it at all: open, or still fading out. */
  drawn: boolean
  /** The panel's own `onTransitionEnd` (or `onAnimationEnd`, for one that leaves on a keyframe). */
  onTransitionEnd: (event: SyntheticEvent<HTMLElement>) => void
} {
  const exit = useContext(SheetExitContext)
  const live = open && !(exit?.leaving ?? false)
  const [drawn, setDrawn] = useState(live)
  const [entered, setEntered] = useState(!animated)
  const [wasLive, setWasLive] = useState(live)
  if (live !== wasLive) {
    setWasLive(live)
    if (live) {
      setDrawn(true)
      setEntered(!animated)
    }
  }
  const liveRef = useRef(live)
  liveRef.current = live
  const exitRef = useRef(exit)
  exitRef.current = exit
  const finish = useCallback(() => {
    if (liveRef.current) return
    setDrawn(false)
    // Only the presence's own exit ends it: one closed by `open` inside a presence that is still showing
    // would otherwise be dropped before its owner ever lets it go.
    if (exitRef.current?.leaving) exitRef.current.exited()
  }, [])

  // In place of one dropped in this same commit (above). Layout effects of the commit run after its
  // deletions, and the microtask clears the mark before any later commit.
  const self = useRef({})
  useLayoutEffect(() => {
    if (droppedOpen && droppedOpen !== self.current) setEntered(true)
    const me = self.current
    return () => {
      if (!liveRef.current) return
      droppedOpen = me
      queueMicrotask(() => {
        if (droppedOpen === me) droppedOpen = null
      })
    }
  }, [])

  // Open on the next frame, so the first frame draws it where it enters from. A timer backs the frame up:
  // a tab that starves requestAnimationFrame must not leave an invisible modal dialog over the page.
  useEffect(() => {
    if (!live || entered) return
    const show = () => setEntered(true)
    const raf = requestAnimationFrame(show)
    const fallback = window.setTimeout(show, 120)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(fallback)
    }
  }, [live, entered])

  // Leaving: on the panel's transition ending, or a beat after it should have. One closed before it
  // ever entered has nothing to fade.
  useEffect(() => {
    if (live || !drawn) return
    if (!entered || !animated) {
      finish()
      return
    }
    const timer = window.setTimeout(finish, DIALOG_OUT_MS + 150)
    return () => window.clearTimeout(timer)
  }, [live, drawn, entered, animated, finish])
  const onTransitionEnd = useCallback((event: SyntheticEvent<HTMLElement>) => {
    // The panel's own fade, not a row's hover inside it.
    if (event.target === event.currentTarget) finish()
  }, [finish])

  return { phase: !live ? "leaving" : entered ? "open" : "entering", drawn, onTransitionEnd }
}

/**
 * Where the focus goes as a dialog STARTS to leave, rather than when it has gone: a closed dialog fading out
 * must not keep it, or a key pressed meanwhile lands in a dialog that has been answered (Enter would press
 * its default button again). Back to `opener`, what held it when the dialog opened, if it is still on the
 * page; otherwise nowhere. A focus that has already gone somewhere outside the dialog stays there.
 */
export function releaseFocusFrom(panel: HTMLElement | null, opener: Element | null): void {
  const active = document.activeElement
  if (!panel || !(active instanceof HTMLElement) || !panel.contains(active)) return
  if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body && !panel.contains(opener)) opener.focus({ preventScroll: true })
  else active.blur()
}

// ── Swipe down to close ──────────────────────────────────────────────────────────────────────────────

/** Past this share of the panel's height, a release closes it. */
const DISMISS_FRACTION = 0.25
/** A flick this fast (px/ms) closes it from any distance. */
const DISMISS_VELOCITY = 0.5
/** Movement before the gesture picks an axis: under it a tap is still a tap. */
const SLOP_PX = 6
/** A finger held still this long (ms) before it lifts has no flick left in it. */
const FLICK_STALE_MS = 80

/** Whether letting go `offset` px down a panel `height` tall, at `velocity` px/ms, closes it. Pure. */
export function releaseDismisses(offset: number, height: number, velocity: number): boolean {
  return offset > height * DISMISS_FRACTION || (velocity > DISMISS_VELOCITY && offset > SLOP_PX)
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

export interface SheetGesture {
  /** Asked as a touch starts: false leaves it alone (the panel still moving, a close that would be refused). */
  canStart: () => boolean
  /** The finger has the panel `offset` px below where it rests. */
  onDrag: (offset: number) => void
  /** The finger let go, or the browser took the touch (`dismiss` false); `dismiss` says whether it closes. */
  onRelease: (release: { dismiss: boolean; offset: number; velocity: number }) => void
}

/**
 * THE DRAG DOWN THAT CLOSES A PHONE LAYER. A pull starts anywhere on the panel except inside a list that is
 * not scrolled to its top (there the finger scrolls the list, as it always has), in a text field (where
 * it selects text) and on a slider (which moves its value). A sideways move is left to a sideways strip, and to the browser's edge swipe
 * (lib/edgeSwipe). Once it is a pull, the list under the finger does not rubber-band, and the layer is told
 * where the finger has it and, on release, whether that closes it (releaseDismisses). The drawing is the
 * layer's: a bottom sheet moves itself and its scrim (useSheetDrag), Settings moves the page behind it too.
 *
 * Where a list is scrolled is read once, as the touch starts, to decide whose the drag is. Nothing ever
 * moves from a scroll position.
 */
export function useSheetGesture(panel: HTMLElement | null, gesture: SheetGesture): void {
  const gestureRef = useRef(gesture)
  gestureRef.current = gesture
  useEffect(() => {
    if (!panel) return
    let startY = 0
    let startX = 0
    let mode: "idle" | "deciding" | "dragging" | "ignored" = "idle"
    let offset = 0
    // The last few moves, for the release velocity.
    let samples: { y: number; t: number }[] = []

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || !gestureRef.current.canStart()) {
        mode = "ignored"
        return
      }
      const target = e.target instanceof Element ? e.target : null
      // A field selects, and a slider (a range input, or anything with role="slider") drags its own value.
      const field = target?.closest("input, textarea, select, [contenteditable='true'], [role='slider']")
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
        // Sideways (the recent strip, a segmented control) or upward (the list scrolling down): not a close.
        if (Math.abs(dx) > Math.abs(dy) || dy < 0) {
          mode = "ignored"
          return
        }
        mode = "dragging"
      }
      // The list under the finger must not rubber-band while the panel moves.
      e.preventDefault()
      offset = Math.max(0, dy)
      gestureRef.current.onDrag(offset)
      samples.push({ y, t: e.timeStamp })
      if (samples.length > 5) samples.shift()
    }
    const release = (e: TouchEvent, cancelled: boolean) => {
      const was = mode
      mode = "idle"
      if (was !== "dragging") return
      const first = samples[0]
      const last = samples[samples.length - 1]
      // The moves' own speed, unless the finger stopped before it lifted: a pull that pauses and lets go
      // is a release, not a flick.
      const velocity = last.t > first.t && e.timeStamp - last.t < FLICK_STALE_MS ? (last.y - first.y) / (last.t - first.t) : 0
      gestureRef.current.onRelease({ dismiss: !cancelled && releaseDismisses(offset, panel.offsetHeight, velocity), offset, velocity })
    }
    const onEnd = (e: TouchEvent) => release(e, false)
    // A touch the browser took over (a system gesture, a scroll it claimed) is no decision to close.
    const onCancel = (e: TouchEvent) => release(e, true)
    panel.addEventListener("touchstart", onStart, { passive: true })
    panel.addEventListener("touchmove", onMove, { passive: false })
    panel.addEventListener("touchend", onEnd)
    panel.addEventListener("touchcancel", onCancel)
    return () => {
      panel.removeEventListener("touchstart", onStart)
      panel.removeEventListener("touchmove", onMove)
      panel.removeEventListener("touchend", onEnd)
      panel.removeEventListener("touchcancel", onCancel)
    }
  }, [panel])
}

/**
 * A bottom sheet's swipe down: the panel follows the finger and its scrim fades with it. Let go to close
 * (releaseDismisses), `onDismiss` closes the sheet as a scrim tap would and the panel slides out at the
 * finger's own speed; short of that it springs back up on its entrance curve. `onDismiss` returning `false`
 * is the owner refusing the close (a comment with unsaved words, a removal in flight), and the sheet springs
 * back as if the pull had fallen short. It is asked before the exit starts: one that slid out first and
 * then asked left a refused sheet off screen, open, modal and invisible.
 */
export function useSheetDrag(panel: HTMLElement | null, scrim: HTMLElement | null, onDismiss: () => boolean | void): void {
  const reset = () => {
    if (!panel) return
    // Back up on the sheet's own entrance curve (styles.css): dropping the inline values hands the panel
    // back to its class, and the class's transition carries it there.
    panel.style.transition = ""
    panel.style.transform = ""
    if (scrim) {
      scrim.style.transition = ""
      scrim.style.opacity = ""
    }
  }
  useSheetGesture(panel, {
    canStart: () => panel?.dataset.sheetPhase === "open",
    onDrag: (offset) => {
      if (!panel) return
      panel.style.transition = "none"
      panel.style.transform = `translateY(${offset}px)`
      if (scrim) {
        scrim.style.transition = "none"
        scrim.style.opacity = String(1 - offset / panel.offsetHeight)
      }
    },
    onRelease: ({ dismiss, offset, velocity }) => {
      if (!panel) return
      if (!dismiss || onDismiss() === false) {
        reset()
        return
      }
      // Out at the finger's own speed, never slower than the sheet's own exit and never a snap.
      const remaining = panel.offsetHeight - offset
      const ms = prefersReducedMotion() ? SHEET_FADE_MS : Math.round(Math.min(SHEET_OUT_MS, Math.max(140, remaining / Math.max(velocity, 0.01))))
      // Opacity too: under reduced motion the class fades the panel as it leaves, and an inline transition
      // naming transform alone would cut that fade to a snap.
      panel.style.transition = `transform ${ms}ms ${SHEET_EASE}, opacity ${ms}ms ease-out`
      panel.style.transform = "translateY(100%)"
      if (scrim) {
        scrim.style.transition = `opacity ${ms}ms ease-out`
        scrim.style.opacity = "0"
      }
    },
  })
}
