import { useEffect, useLayoutEffect, useState, type CSSProperties, type ReactNode } from "react"
import { loaderClockFor, type LoaderClock } from "../lib/loaderClock.ts"

// WHAT EVERY PLACEHOLDER SHARES (2026-12-04): the bone, its breath, the fade that keeps a fast load from
// drawing any of it, the fade out once what it waited for lands, and the hand-over from the bones index.html
// drew before any script ran. A surface's placeholder (ThreadSkeleton.tsx, BoardSkeleton.tsx,
// SheetSkeleton.tsx) draws its own parts out of these, in the places its real parts will land; the policy is
// in AGENTS.md § Loading states.

/** What a screen reader hears while each kind of wait lasts; each also names that wait's clock (lib/loaderClock.ts). */
export const PROJECT_LOADER_LABEL = "Loading project"
export const THREAD_LOADER_LABEL = "Loading thread"

/** Kept in step with styles.css § Placeholders: the delay before the bones fade in, and the fade. */
const SKELETON_DELAY_MS = 250
const SKELETON_FADE_MS = 400

/**
 * The style that starts a placeholder's fade where its wait has got to. A placeholder fades in only once a
 * wait has gone on long enough to see, and a mount that takes over from another on the same clock (a
 * thread's route, then its chunk, then its transcript) carries on from that one rather than fading in from
 * blank again: the bones already on screen stay there.
 */
export function useSkeletonReveal(label: string): CSSProperties {
  const [clock] = useState(() => loaderClockFor(label))
  const [elapsed] = useState(() => clock.elapsed(performance.now()))
  useLayoutEffect(() => {
    clock.enter(performance.now())
    // On a phone the page drew these bones itself before any script ran (index.html); the first mount
    // takes over from them in the same commit.
    releaseBootMark()
    return () => clock.leave(performance.now())
  }, [clock])
  return { animationDelay: `${SKELETON_DELAY_MS - elapsed}ms` }
}

/** Kept in step with styles.css § Placeholders: one breath of a bone. */
const PULSE_MS = 1600

/** One placeholder shape. Every bone breathes in step with every other, whenever it mounted: its phase is
 *  read off the page's own clock, so a part that arrives later never pulses against the ones beside it. A
 *  span drawn as a block, so it can stand inside a heading or a paragraph (SheetSkeleton.tsx), where a div
 *  cannot. */
export function Bone({ className, style }: { className: string; style?: CSSProperties }) {
  const [phase] = useState(() => -(performance.now() % PULSE_MS))
  return <span aria-hidden className={`skeleton-bone block ${className}`} style={{ ...style, animationDelay: `${phase}ms` }} />
}

const LINE_WIDTHS = ["64%", "47%", "72%", "55%"]

/** A name still on its way, in a row whose other parts are known: a bone on the row's own line of text, `index`
 *  picking its width so a stack of them reads as names. `label` is what the wait is, said to a screen reader.
 *  `wrapped`: a full line above that one, for a name that takes two. */
export function LineBone({ label, index, wrapped = false }: { label: string; index: number; wrapped?: boolean }) {
  const reveal = useSkeletonReveal(label)
  const last = LINE_WIDTHS[index % LINE_WIDTHS.length]!
  return (
    <>
      <span className="sr-only">{label}</span>
      {(wrapped ? ["94%", last] : [last]).map((width, line) => (
        <span key={line} className="relative block">
          &nbsp;
          <span className="skeleton-reveal" style={reveal}>
            <Bone className="absolute inset-y-0 left-0 my-auto h-2 rounded-full" style={{ width }} />
          </span>
        </span>
      ))}
    </>
  )
}

/** How long a placeholder takes to fade out once what it waited for has landed. Matches styles.css `.skeleton-exit`. */
const SKELETON_EXIT_MS = 160

/**
 * A placeholder that FADES OUT rather than vanishing: `children` stays drawn for SKELETON_EXIT_MS after
 * `show` goes false, under a wrapper that fades it from wherever its own fade-in had got to. A board that
 * lands just after the placeholder's delay catches it barely visible, so nothing pops either way, and
 * nothing holds the content back for a minimum display time. The wrapper takes `className` for its
 * placement; draw it where it overlays the content (absolute or fixed), so the lingering placeholder never
 * pushes anything.
 */
export function SkeletonExit({ show, className, style, children }: {
  show: boolean
  className?: string
  style?: CSSProperties
  children: ReactNode
}) {
  const [mounted, setMounted] = useState(show)
  useEffect(() => {
    if (show) {
      setMounted(true)
      return
    }
    const timer = setTimeout(() => setMounted(false), SKELETON_EXIT_MS)
    return () => clearTimeout(timer)
  }, [show])
  if (!show && !mounted) return null
  return (
    // Leaving, it is no longer a status: what it waited for has landed, and a screen reader hears that instead.
    <div data-skeleton-exit={show ? undefined : "leaving"} aria-hidden={show ? undefined : true} className={`skeleton-exit ${className ?? ""}`} style={style}>
      {children}
    </div>
  )
}

/**
 * THE BOOT MARK (index.html): the placeholder the page draws before any script runs, on a phone, where its
 * first placeholder will stand: the board's rows on a board, the thread's parts on a thread's address. It is
 * put on that placeholder's clock as a wait already fully shown, so what takes over starts fully shown too:
 * the boot copy is drawn at full opacity from its first frame. main.tsx calls this before the first render;
 * with no boot mark on the page it does nothing.
 */
export function adoptBootMark(): void {
  const at = (window as { frizzBootMarkAt?: unknown }).frizzBootMarkAt
  const mark = document.getElementById(BOOT_MARK_ID)
  if (typeof at !== "number" || !mark) return
  bootClock = loaderClockFor(mark.dataset.kind === "thread" ? THREAD_LOADER_LABEL : PROJECT_LOADER_LABEL)
  bootClock.enter(at - SKELETON_DELAY_MS - SKELETON_FADE_MS)
  // A page whose first render draws no placeholder (a route that forwards, an error page) takes it off itself.
  window.setTimeout(releaseBootMark, BOOT_MARK_MAX_MS)
}

/** Takes the boot mark off the page, once: the first placeholder's mount, or adoptBootMark's deadline. */
export function releaseBootMark(): void {
  const mark = document.getElementById(BOOT_MARK_ID)
  if (!mark) return
  mark.remove()
  bootClock?.leave(performance.now())
  bootClock = null
}

let bootClock: LoaderClock | null = null

const BOOT_MARK_ID = "frizz-boot-mark"
/** Long past the first render of any page that draws a placeholder: the entry has run by the time this counts. */
const BOOT_MARK_MAX_MS = 3000
