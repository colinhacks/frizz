import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react"
import { getThemeSnapshot, subscribeTheme } from "../lib/theme.ts"
import { useMediaQuery } from "../lib/mediaQuery.ts"
import { EmptyPicture, EmptyWords } from "./EmptyCard.tsx"
import { auroraAtRest, auroraSettled, COPY_LAYER, copyProgress, drawAurora, driftSpeed, hexRgb, stepAurora, type Rgb } from "../lib/queueAurora.ts"

/** The canvas is drawn at half the CSS size and stretched: the aurora is soft anyway, and a phone at dpr 3
 *  then paints 1/36 of the pixels it would at full resolution. */
const CANVAS_SCALE = 0.5
/** Ambient drift runs at 30fps; the spring still steps every frame it gets, so the fade stays smooth. */
const DRIFT_FRAME_MS = 1000 / 30

// THE ENTRANCE PLAYS ONCE PER PAGE, AND ONLY FOR A REASON (2026-12-01). It played on every mount, so
// going back to an empty Queue from another tab drew the whole slow rise again, building up to a change
// that had not happened (a report: "too slow and builds anticipation even when the state hasn't changed"). It
// now plays when the page loads onto the Queue tab, and when the queue empties while the tab is open;
// any other mount draws the aurora already settled. A page that loads onto another tab, or a later board
// (Back from a thread's own page mounts a new one), has no entrance left to play.
let entrancePending = true

/** The page did not land on the Queue tab, so the first time it is opened is not an arrival. */
export function forgoAuroraEntrance(): void {
  entrancePending = false
}

/** The theme's three ribbon colors (`--frizz-aurora-1…3` in theme.css), read off the live page so a
 *  theme switch repaints in the new palette. The canvas normalizes each token to `#rrggbb`. */
function ribbonColors(el: Element, g: CanvasRenderingContext2D): Rgb[] {
  const style = getComputedStyle(el)
  return [1, 2, 3].map((i) => {
    g.fillStyle = "#000000"
    g.fillStyle = style.getPropertyValue(`--frizz-aurora-${i}`).trim() || "#000000"
    return hexRgb(String(g.fillStyle)) ?? [0, 0, 0]
  })
}

/**
 * The phone Queue tab's empty state (lib/queueAurora.ts): an aurora across the top of the list and
 * "All clear" under it, fading in when the queue empties and out when an ask arrives.
 *
 * NO NUMBERS (2026-12-01). It carried "8 finished today · 3 working" for a day: the Working
 * badge already counts what runs, the way the header's second line was dropped for repeating the badges,
 * and "finished today" counted only threads marked done, not the asks answered, which is most of what
 * empties a queue.
 *
 * MOUNTED FOR THE WHOLE QUEUE TAB, not only while it is empty, so the way out can be drawn: the rows paint
 * over it while it fades. It sits at `-z-10` inside the list, which is `isolate`, so it paints above the
 * page's own background and under every row (rows have no fill). Fixed to the viewport between the header
 * and the bar, and never catches a tap.
 *
 * ASLEEP WHILE `covered`: a thread drawer hides the whole board on a phone, and answering the last ask in
 * one empties the queue under it. The loop stops without stepping, so the sky rises when the drawer goes.
 *
 * Memoized: its props are a few flags and numbers, and the phone board re-renders on every board delta.
 */
export const QueueAurora = memo(function QueueAurora({ empty, covered, boardLoaded = true, headerPx, copyInsetPx = 0, barPx }: {
  empty: boolean
  covered: boolean
  /** Whether the board had landed when this mounted (read once). MobileBoard draws the Queue empty before
   *  its board arrives when the counts say it is; one drawn after the board waited fades in with the
   *  board's rows (styles.css `data-board-arriving`), and one drawn before it is already there. Omitted,
   *  it is drawn over a board, as it always was. */
  boardLoaded?: boolean
  headerPx: number
  /** What stands at the head of the list over the aurora (the phone's Threads | Questions switch): the words center
   *  below it, so a short screen never draws them across it. The picture still runs up to the header. */
  copyInsetPx?: number
  barPx: number
}) {
  const [drawnEarly] = useState(!boardLoaded)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const copyRef = useRef<HTMLDivElement>(null)
  const targetRef = useRef(empty ? 1 : 0)
  targetRef.current = empty ? 1 : 0
  const coveredRef = useRef(covered)
  coveredRef.current = covered
  const theme = useSyncExternalStore(subscribeTheme, () => getThemeSnapshot().resolved, () => "dark" as const)
  const themeRef = useRef(theme)
  themeRef.current = theme
  // Reduced motion keeps only the fade: the drift freezes, and neither the ribbons nor the words slide in.
  const still = useMediaQuery("(prefers-reduced-motion: reduce)")
  const stillRef = useRef(still)
  stillRef.current = still
  const wakeRef = useRef<(recolor?: boolean) => void>(() => {})
  // Read once, at mount: whether this mount draws the entrance, or starts where the queue already is. Held
  // in a ref, never recomputed, so a later render cannot write the words' opacity over the loop's.
  const startShownRef = useRef<boolean | null>(null)
  if (startShownRef.current === null) {
    startShownRef.current = !entrancePending && empty
    entrancePending = false
  }
  const startShown = startShownRef.current

  // A layout effect, drawing its first frame before the browser paints, so a tab opened onto an empty
  // queue never shows a frame without its sky.
  useLayoutEffect(() => {
    const canvas = canvasRef.current
    const g = canvas?.getContext("2d")
    if (!canvas || !g) return
    let width = 0
    let height = 0
    const resize = () => {
      const box = canvas.getBoundingClientRect()
      width = box.width
      height = box.height
      canvas.width = Math.max(1, Math.round(width * CANVAS_SCALE))
      canvas.height = Math.max(1, Math.round(height * CANVAS_SCALE))
      g.setTransform(CANVAS_SCALE, 0, 0, CANVAS_SCALE, 0, 0)
      // Resizing the bitmap clears it, and a loop at rest under reduced motion is asleep: wake it to redraw.
      wakeRef.current()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    resize()
    let colors = ribbonColors(canvas, g)

    let aurora = auroraAtRest(startShown ? 1 : 0)
    let clock = 0
    let restedFor = 0
    let last = 0
    let lastDrawn = -Infinity
    let frame = 0
    const tick = (now: number) => {
      frame = 0
      if (coveredRef.current) {
        last = 0
        return
      }
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 0
      last = now
      const target = targetRef.current
      aurora = stepAurora(aurora, target, dt)
      const settled = auroraSettled(aurora)
      restedFor = settled && target === 1 ? restedFor + dt : 0
      const speed = stillRef.current ? 0 : driftSpeed(restedFor)
      clock += dt * speed
      // Asleep once it is gone, or once it rests on a still frame; `wake` starts it again.
      const asleep = settled && (target === 0 || speed === 0)
      // At rest the drift needs no more than 30fps; while the level moves, every frame is drawn, and so is
      // the frame it falls asleep on.
      if (!settled || asleep || now - lastDrawn >= DRIFT_FRAME_MS) {
        lastDrawn = now
        const levels = aurora.layers.map((l) => l.level)
        drawAurora(g, width, height, clock, levels, themeRef.current, colors, stillRef.current)
        const copy = copyRef.current
        if (copy) {
          // The words come into focus as they arrive: a rise, a slight growth and a blur that clears,
          // the way the ribbons above them fade up out of nothing. Reduced motion keeps the fade alone.
          const p = copyProgress(levels[COPY_LAYER]!)
          const still = stillRef.current
          copy.style.opacity = String(p)
          copy.style.transform = still ? "none" : `translateY(${(1 - p) * 10}px) scale(${0.96 + 0.04 * p})`
          copy.style.filter = still || p > 0.995 ? "none" : `blur(${(1 - p) * 6}px)`
        }
      }
      if (asleep) {
        last = 0
        return
      }
      frame = requestAnimationFrame(tick)
    }
    const wake = (recolor = false) => {
      if (recolor) colors = ribbonColors(canvas, g)
      if (!frame) frame = requestAnimationFrame(tick)
    }
    wakeRef.current = wake
    tick(performance.now())
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      wakeRef.current = () => {}
    }
  }, [])

  // A change of target, theme, motion setting or cover wakes a sleeping loop; a theme change repaints too.
  useEffect(() => wakeRef.current(true), [theme])
  useEffect(() => wakeRef.current(), [empty, still, covered])

  return (
    <div
      data-queue-aurora={empty ? "shown" : "hidden"}
      data-queue-aurora-early={drawnEarly || undefined}
      aria-hidden={!empty}
      className="pointer-events-none fixed inset-x-0 -z-10"
      style={{ top: `calc(${headerPx}px + env(safe-area-inset-top))`, bottom: `calc(${barPx}px + env(safe-area-inset-bottom))` }}
    >
      <canvas ref={canvasRef} className="absolute inset-0 size-full" />
      {/* THE PINNED TAB'S EMPTY STATE, WORD FOR WORD IN SHAPE (2026-12-01): a heading and a muted line under
          it, standing where the board's EmptyStage stands its empty states (centered, lifted 96px), behind the
          picture slot where the Pinned and Working tabs draw their demo cards (EmptyCard). The aurora
          is this tab's picture, so the slot stays empty, and the two headings land on one line: they stood
          35px apart, and "All clear" alone under the aurora read as a caption rather than a heading. */}
      <div className="absolute inset-x-0 bottom-0 flex flex-col items-center justify-center px-10 pb-24 text-center" style={{ top: copyInsetPx }}>
        <EmptyPicture />
        <div ref={copyRef} data-queue-clear style={{ opacity: startShown ? 1 : 0 }}>
          <EmptyWords title="All clear" line="Nothing needs you right now." />
        </div>
      </div>
    </div>
  )
})
