import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react"
import type { PresencePhase } from "../../lib/presence.ts"

/**
 * THE BODY OF A DISCLOSURE, OPENING AND CLOSING RATHER THAN POPPING (styles.css `.fold`). A chevron row in
 * the transcript (a run's tool calls, `Edited N files`, Reasoning, each tool card) mounted its body in one
 * frame and dropped it in the next, so everything under it jumped (2026-12-10).
 *
 * NOTHING RUNS PER FRAME. The first cut grew the body's height (a 0fr → 1fr grid), and the transcript is
 * virtualized: every frame of growth was a resize its rows are measured by, so each one re-rendered the
 * transcript in React. On a phone that was well under 30fps (2026-12-10; traced at 4x CPU, 225ms of React in a 300ms open). Now the layout changes
 * ONCE, at the start, and the motion is all compositor work:
 *
 *   - the body takes its full height (or, closing, leaves the flow) in one step, so the transcript measures
 *     it once;
 *   - the body is revealed top-down by a clip, and fades;
 *   - whatever moved because of it slides from where it was drawn to where it now is (FLIP): the content
 *     after the body in its own row, the transcript rows below (repositioned by the virtualizer a frame or two
 *     later, so they are caught as their `transform` changes), and every row when the transcript scrolled to
 *     follow its tail. Each slide runs on `translate`, on the body's own clock and curve, so the clip's edge
 *     and the top of what follows travel together.
 *
 * Measured at 4x CPU on a phone-sized stack (2026-12-10): the slides run on the compositor, the clip repaints
 * only the body, and the main-thread work left in the open is what the instant open did too (the body's
 * mount and the transcript settling after one measure).
 *
 * The body mounts when it opens and stays mounted through its close, so the exit can play; once it has played
 * the body goes, and a closed fold is the empty `hidden` element `aria-controls` points at. A closing body is
 * inert, so Tab and a screen reader pass straight to what is still shown. A fold that is open
 * on its first render draws in place. One that turns round mid-motion goes back from where it had got to.
 * Reduced motion: no motion at all, the body simply appears and goes.
 *
 * TWO FOLDS CAN TURN IN ONE COMMIT, one shutting as another opens (the phone model sheet's levels). Each measures
 * where the rows are drawn, the other's slides included, so the first to run slides them the whole way and the
 * second finds nothing left to do. Give such folds one `timing`, both ways: the rows between them travel on one
 * clock and the bodies on another otherwise. Places are read against the scroller, so one that is itself being slid
 * (a sheet growing with its list, lib/sheetMotion useSheetSlide) is not counted twice.
 */
const ENTER = { duration: 240, easing: "cubic-bezier(0.2, 0, 0, 1)" }
const LEAVE = { duration: 180, easing: "cubic-bezier(0.4, 0, 0.2, 1)" }

// The clip opens only at the bottom: the other three edges sit far outside the body, so nothing that paints past
// its box (a focus ring, a shadow) is cut while it moves. `hidden` is the share of the body's height cut away.
const clip = (hidden: number) => `inset(-1000px -1000px ${(hidden * 100).toFixed(3)}% -1000px)`

type Place = { el: Element; top: number }
type Snapshot = { places: Place[]; page: Place | null; frame: number; scrollTop: number; atTail: boolean; height: number; hidden: number }

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches

function scrollerOf(el: Element): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node
  }
  return null
}

// What is drawn after the fold and can move when it opens or closes: the later siblings of the fold and of each
// of its ancestors, up to the transcript row it sits in (the rows after that one are the virtualizer's, caught
// as it moves them) or, outside a transcript, up to the scroller.
function followers(fold: Element, boundary: Element | null): Element[] {
  const out: Element[] = []
  for (let node: Element | null = fold; node && node !== boundary && node.parentElement; node = node.parentElement) {
    for (let next = node.nextElementSibling; next; next = next.nextElementSibling) out.push(next)
  }
  return out
}

// Where `el` is drawn down its scroller's box, or down the screen with none.
const drawnTop = (el: Element, scroller: Element | null) => el.getBoundingClientRect().top - (scroller?.getBoundingClientRect().top ?? 0)
const drawnSlide = (el: Element) => Number.parseFloat(getComputedStyle(el).translate.split(" ")[1] ?? "") || 0
// The slide each element is on, whichever fold put it there: a second `translate` animation would replace it.
const sliding = new WeakMap<Element, Animation>()

const rowOf = (el: Element) => el.closest("[data-transcript-row-key]")
const heightOf = (style: string | null) => /(?:^|;)\s*height:\s*([^;]+)/.exec(style ?? "")?.[1]
const translateYOf = (style: string | null) => Number(/translateY\((-?[\d.]+)px\)/.exec(style ?? "")?.[1] ?? NaN)

// A fold moving in a transcript: how it slides an element on its own clock, and how much of the tail's scroll is
// its doing and not yet covered.
interface Mover { slide: (el: Element, offset: number) => void; owed: number }
interface TranscriptWatch { movers: Mover[]; onScroll: () => void; stop: () => void }
const watches = new WeakMap<Element, TranscriptWatch>()
const READER_MOVES = ["wheel", "touchstart", "pointerdown", "keydown"] as const

// WHAT A TRANSCRIPT DOES WHILE A FOLD MOVES IN IT: the virtualizer places the rows below once it has measured the new
// height, and the transcript scrolls after its tail. Both arrive a frame or two after the fold; until its reveal ends,
// each is slid from where it was. HEARD ONCE HOWEVER MANY FOLDS ARE MOVING, and slid by the last to start, whose clock
// has just begun. With a listener in each fold, two opened together covered every move twice and the rows overshot by
// it, and one opened while another was moving had its scroll slid on the older clock, most of it already run: the rows
// jumped by the rest. Returns the fold's way out; the last one out stops the listening.
function joinWatch(transcript: HTMLElement, scroller: HTMLElement | null, top: number, mover: Mover): () => void {
  const watch = watches.get(transcript) ?? startWatch(transcript, scroller, top)
  watch.movers.push(mover)
  // The scroll that follows the tail can land in this same frame, before the listener could see it.
  watch.onScroll()
  return () => {
    watch.movers.splice(watch.movers.indexOf(mover), 1)
    if (watch.movers.length === 0) watch.stop()
  }
}

function startWatch(transcript: HTMLElement, scroller: HTMLElement | null, top: number): TranscriptWatch {
  const movers: Mover[] = []
  const slide = (row: Element, offset: number) => movers.at(-1)?.slide(row, offset)
  const placed = new MutationObserver((records) => {
    for (const record of records) {
      const row = record.target as HTMLElement
      // The transcript's own height, set as the virtualizer measures the row a fold is in: its room is read
      // again here, in the same pass. A ResizeObserver hears of it a frame late (the rows' observer resized it,
      // and a shallower target waits for the next frame), and that frame drew the closing body cut short. Its
      // other style writes are `fitRoom`'s own.
      if (row === transcript) {
        if (heightOf(record.oldValue) !== heightOf(row.getAttribute("style"))) fitRoom()
        continue
      }
      if (row.parentElement !== transcript) continue
      const was = translateYOf(record.oldValue)
      const now = translateYOf(row.style.transform)
      if (Number.isFinite(was) && Number.isFinite(now)) slide(row, was - now)
    }
  })
  // HOW FAR PAST ITS END THE TRANSCRIPT MAY DRAW while it clips (styles.css): to the end of the scroll range and
  // no further, so nothing it draws there is scroll height. In a transcript shorter than the pane that is the
  // empty pane below it, where a closing body is still on screen: clipped at the transcript's own end, all but
  // its first lines vanished as it began to close (226px of a ten-line Reasoning body, Pullfrog on
  // colinhacks/frizz#278). At the tail of a long one it is the scroller's bottom air.
  const fitRoom = () => {
    if (!scroller) return
    // Measured without it: what it lets the transcript draw is scroll height until it is clipped again, so a room
    // read with it in place only ever grows.
    transcript.style.setProperty("--fold-room", "0px")
    const end = transcript.getBoundingClientRect().bottom - (Number.parseFloat(getComputedStyle(transcript).paddingBottom) || 0)
    const endInRange = end - scroller.getBoundingClientRect().top - scroller.clientTop + scroller.scrollTop
    transcript.style.setProperty("--fold-room", `${Math.max(0, Math.floor(scroller.scrollHeight - endInRange))}px`)
  }
  // THE TAIL'S SCROLL, covered row by row and never on the transcript as a whole: a transform on the
  // transcript is overflow, so it grew the scroll height, the tail followed that, and the two chased each other
  // for frames. A row slid back to where it was drawn can still reach past the transcript's end at the tail, so
  // the transcript clips its overflow while a fold moves (styles.css, `fitRoom`). Each fold takes what it owes of a
  // scroll and leaves the next one the rest.
  let scrollTop = top
  const onScroll = () => {
    if (!scroller) return
    fitRoom()
    const moved = scroller.scrollTop - scrollTop
    scrollTop = scroller.scrollTop
    let left = moved
    for (const mover of movers) {
      const take = mover.owed > 0 ? Math.min(Math.max(left, 0), mover.owed) : Math.max(Math.min(left, 0), mover.owed)
      mover.owed -= take
      left -= take
    }
    if (Math.abs(moved - left) >= 0.5) for (const row of transcript.children) slide(row, moved - left)
  }
  const readerMoved = () => { for (const mover of movers) mover.owed = 0 }
  // And the scroll in a later frame, before its paint: the transcript follows its tail when its box resizes (ChatView
  // syncTailFollow), and a close clamps the scroll when the box shrinks, both in a resize pass a scroll event
  // reaches only a frame later. Read here, in the same pass, so that frame is not drawn uncovered (the reader
  // jumped by the whole tail scroll for one frame, then slid, 2026-12-09).
  const resized = typeof ResizeObserver === "function" ? new ResizeObserver(onScroll) : null
  placed.observe(transcript, { attributes: true, attributeFilter: ["style"], attributeOldValue: true, subtree: true })
  resized?.observe(transcript)
  scroller?.addEventListener("scroll", onScroll, { passive: true })
  for (const type of READER_MOVES) scroller?.addEventListener(type, readerMoved, { passive: true })
  const watch: TranscriptWatch = {
    movers,
    onScroll,
    stop: () => {
      watches.delete(transcript)
      placed.disconnect()
      resized?.disconnect()
      scroller?.removeEventListener("scroll", onScroll)
      for (const type of READER_MOVES) scroller?.removeEventListener(type, readerMoved)
    },
  }
  watches.set(transcript, watch)
  return watch
}

export function Fold({ open, id, timing: clock, children }: {
  open: boolean
  id: string
  /** One clock for opening and closing, in place of the two above. */
  timing?: { duration: number; easing: string }
  children: ReactNode
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const [drawn, setDrawn] = useState(open)
  const [phase, setPhase] = useState<PresencePhase>("static")
  const snapshot = useRef<Snapshot | null>(null)
  const reveal = useRef<Animation | null>(null)
  const slides = useRef<Animation[]>([])

  // Where everything after the fold is drawn NOW, read in the render that changes it, before React touches the
  // page. Read off the screen, running slides included, so a fold that turns round starts each from where it is.
  const snap = () => {
    const fold = ref.current
    // No Web Animations (jsdom, an old engine): no motion, as under reduced motion.
    if (!fold || reducedMotion() || typeof fold.animate !== "function") return (snapshot.current = null)
    const scroller = scrollerOf(fold)
    // How much of the body is cut away right now: its opacity runs with the clip.
    const inner = innerRef.current
    const hidden = drawn && inner ? 1 - Number(getComputedStyle(inner).opacity) : 1
    // Outside a transcript, what the scroller's list does as a whole: shortened at its end, it scrolls back.
    let page: Element | null = null
    if (scroller && !rowOf(fold)) for (page = fold; page && page.parentElement !== scroller; page = page.parentElement);
    // A heading stuck to the scroller's top (`data-fold-sticky`) is held there against that slide. Last, once the
    // groups holding it are on theirs.
    const stuck = page ? [...scroller!.querySelectorAll("[data-fold-sticky]")] : []
    snapshot.current = {
      places: [...followers(fold, rowOf(fold) ?? scroller), ...stuck].map((el) => ({ el, top: drawnTop(el, scroller) })),
      page: page && { el: page, top: drawnTop(page, scroller) },
      frame: scroller?.clientHeight ?? innerHeight,
      scrollTop: scroller?.scrollTop ?? 0,
      atTail: !!scroller && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 30,
      height: fold.getBoundingClientRect().height,
      hidden,
    }
  }
  if (open && !drawn) {
    snap()
    setDrawn(true)
    setPhase("entering")
  } else if (open && phase === "leaving") {
    snap()
    setPhase("entering")
  } else if (!open && drawn && phase !== "leaving") {
    snap()
    setPhase("leaving")
  }

  useLayoutEffect(() => {
    const fold = ref.current
    const inner = innerRef.current
    if (phase === "static" || !fold || !inner) return
    let current = true
    const settle = () => {
      if (!current) return
      if (phase === "leaving") setDrawn(false)
      setPhase("static")
    }
    const before = snapshot.current
    snapshot.current = null
    // A fold that turns round mid-motion: every row still sliding keeps the offset it is drawn at, so the reverse
    // starts from there. The rows after this one in the transcript above all: they are not in the snapshot, and a
    // dropped slide would put each one at its new place for a frame before the virtualizer moves it back.
    const carried = new Map<Element, number>()
    for (const slide of slides.current) {
      const el = (slide.effect as KeyframeEffect | null)?.target
      // Another fold has the element now, with what was left of this slide in its own.
      if (el && sliding.get(el) !== slide) continue
      const y = el ? Number(getComputedStyle(el).translate.split(" ")[1]?.replace("px", "")) : NaN
      if (el && Number.isFinite(y)) carried.set(el, y)
      slide.cancel()
    }
    slides.current = []
    reveal.current?.cancel()
    reveal.current = null
    if (!before) {
      settle()
      return () => { current = false }
    }

    const timing = clock ?? (phase === "leaving" ? LEAVE : ENTER)
    const to = phase === "leaving" ? 1 : 0
    const animation = inner.animate(
      [{ clipPath: clip(before.hidden), opacity: 1 - before.hidden }, { clipPath: clip(to), opacity: 1 - to }],
      { duration: timing.duration * Math.abs(to - before.hidden), easing: timing.easing, fill: "forwards" },
    )
    reveal.current = animation
    // One slide: `offset` px back to where it was drawn, then home, ADDED to the element's own transform (the
    // virtualizer places its rows with one), on the reveal's clock. The reveal starts when it is first drawn,
    // not now: the first frame waits on the body's mount and its one measure, and a clock started before that
    // would open with a jump. Those made here start with it; one made later (a row the virtualizer moved a
    // frame on) joins it where it has got to.
    //
    // On `translate`, not `transform`: the virtualizer places each row with `transform`, and the two compose.
    // Replaced, never ADDED to (`composite: "add"`): Chrome runs an added animation on the main thread, which is
    // the thread the transcript's own settling keeps busy for the first frames. An element moved twice (a row the
    // virtualizer moved, then covered for the tail's scroll) gets one slide for the sum.
    const offsets = new Map<Element, { from: number; slide: Animation }>()
    const slide = (el: Element, offset: number) => {
      if (Math.abs(offset) < 0.5) return
      const on = sliding.get(el)
      const prior = offsets.get(el)
      // On another fold's slide: what is left to cover is measured from where that one has it.
      const from = (prior && prior.slide === on ? prior.from : on ? drawnSlide(el) : 0) + offset
      on?.cancel()
      const s = el.animate([{ translate: `0 ${from}px` }, { translate: "0 0" }], { duration: animation.effect?.getTiming().duration as number, easing: timing.easing })
      if (animation.startTime !== null) s.startTime = animation.startTime
      offsets.set(el, { from, slide: s })
      sliding.set(el, s)
      slides.current.push(s)
    }

    // What the snapshot read off the screen already has its offset in it.
    for (const { el } of before.places) carried.delete(el)
    for (const [el, y] of carried) if (el.isConnected) slide(el, y)

    const scroller = scrollerOf(fold)
    const frame = Math.max(before.frame, scroller?.clientHeight ?? innerHeight)
    // Only what is on screen before or after: a slide below the fold of the page is work nobody sees.
    const slideFrom = (el: Element, top: number) => {
      const now = drawnTop(el, scroller)
      const height = el.getBoundingClientRect().height
      const visible = (y: number) => y < frame && y + height > 0
      if (visible(top) || visible(now)) slide(el, top - now)
    }
    // The whole list first, where it scrolled back, then what is left for the rows after the fold.
    if (scroller && before.page?.el.isConnected) {
      const back = before.page.top - drawnTop(before.page.el, scroller)
      if (Math.abs(back) >= 0.5) for (const child of scroller.children) slideFrom(child, drawnTop(child, scroller) + back)
    }
    for (const { el, top } of before.places) if (el.isConnected) slideFrom(el, top)

    // Only the scroll this fold caused is covered: the reader was at the tail, and no more than the height the body
    // added or took away. A correction the transcript makes for anything else (a row above measured) is its own,
    // and is drawn as it lands.
    const transcript = fold.closest<HTMLElement>("[data-virtualized-transcript]")
    const owed = before.atTail ? fold.getBoundingClientRect().height - before.height : 0
    const leave = transcript && joinWatch(transcript, scroller, before.scrollTop, { slide, owed })

    // A cancelled reveal settles too: a reversal cancels it, but that has already re-run this effect, so `current`
    // drops it; anything else (the node taken out of the document and put back) would leave the fold mid-motion.
    void animation.finished.then(settle, settle)
    return () => {
      current = false
      leave?.()
    }
  }, [phase])

  // At rest the body wears nothing: the reveal's forwards fill is dropped, so no clip outlives the motion.
  useEffect(() => {
    if (phase !== "static") return
    reveal.current?.cancel()
    reveal.current = null
  }, [phase])
  useEffect(() => () => {
    for (const slide of slides.current) slide.cancel()
  }, [])

  if (!drawn) return <div ref={ref} id={id} hidden />
  return (
    <div ref={ref} id={id} data-fold={phase} aria-hidden={phase === "leaving" || undefined} inert={phase === "leaving" || undefined} className="fold">
      <div ref={innerRef}>{children}</div>
    </div>
  )
}
