import { useEffect, useLayoutEffect, useState, type CSSProperties, type ReactNode } from "react"
import { FRIZZ_MARK_PATH, FRIZZ_MARK_STROKE, FRIZZ_MARK_VIEWBOX } from "./frizzMarkPath.ts"
import { loaderClockFor, type LoaderClock } from "../lib/loaderClock.ts"

// THE PAGE LOADER: the fff mark WRITING ITSELF, for the wait before a board's first snapshot (App.tsx).
// It replaced a 20px grey ring on 2026-11-02 (maintainer: "make it more prominent/interesting"). The mark is
// one continuous stroke (assets/logo-concepts/build-fff.mjs), so a single dash travelling its length
// writes it the way it was drawn: in from the left, a held beat on the finished mark, then the pen lifts
// off the same way and starts again. A faint copy underneath keeps the shape legible mid-stroke.
// The motion lives in styles.css § The page loader, with its reduced-motion form.
//
// ONE LOADER FOR ALL OF FRIZZ (2026-12-01). The phone board said "Loading…" in muted text and a thread
// opened on a 20px ring or a 10px one beside "Loading…": three spinners and a line of copy for the same
// wait. Each is this mark now, at a size for where it stands: BOARD_LOADER_SIZE for a whole board,
// THREAD_LOADER_SIZE (ThreadLoader) for a thread's column, and the same for any other sheet (SheetLoader):
// a document, a file, a sub-agent's transcript, the changelog. Those said "Loading…" or drew the old ring
// until 2026-12-04.
export const BOARD_LOADER_SIZE = 96
export const PHONE_BOARD_LOADER_SIZE = 64
export const THREAD_LOADER_SIZE = 40
/** What a screen reader hears while each kind of wait lasts; each also names that wait's clock (lib/loaderClock.ts). */
export const PROJECT_LOADER_LABEL = "Loading project"
export const THREAD_LOADER_LABEL = "Loading thread"

/** Kept in step with styles.css § The page loader: the fade's delay, and one write-and-lift of the pen. */
const LOADER_DELAY_MS = 250
const LOADER_CYCLE_MS = 2800

export function FrizzLoader({ label, size = BOARD_LOADER_SIZE }: { label: string; size?: number }) {
  // A loader that takes over from another picks up the wait where it was (lib/loaderClock.ts): its fade
  // starts that far in, so a mark already on screen stays there, and its pen carries on mid-stroke.
  // One clock per label: a thread's loaders hand off to each other, never to the board's.
  const [clock] = useState(() => loaderClockFor(label))
  const [elapsed] = useState(() => clock.elapsed(performance.now()))
  useLayoutEffect(() => {
    clock.enter(performance.now())
    // The first loader on the page takes over from the one index.html drew, in the same commit.
    releaseBootMark()
    return () => clock.leave(performance.now())
  }, [clock])
  return (
    <div role="status" aria-label={label} className="frizz-loader" style={{ width: size, height: size, animationDelay: `${LOADER_DELAY_MS - elapsed}ms` }}>
      <svg viewBox={FRIZZ_MARK_VIEWBOX} width={size} height={size} overflow="visible" aria-hidden className="block">
        <path className="frizz-loader-track" d={FRIZZ_MARK_PATH} strokeWidth={FRIZZ_MARK_STROKE} />
        {/* pathLength 1 makes the dash pattern a fraction of the stroke, whatever its real length. */}
        <path className="frizz-loader-pen" d={FRIZZ_MARK_PATH} strokeWidth={FRIZZ_MARK_STROKE} pathLength={1} style={{ animationDelay: `${-(elapsed % LOADER_CYCLE_MS)}ms` }} />
      </svg>
    </div>
  )
}

/**
 * THE BOOT MARK (index.html): the mark the page draws before any script runs, on a phone, where its first
 * loader will stand. It is put on the shared clock as a loader that has been on screen for a whole cycle,
 * so the FrizzLoader that takes over starts fully shown and at the pen's place in its stroke: the boot mark
 * is drawn at full opacity from its first frame, and its pen started when it did. main.tsx calls this
 * before the first render; with no boot mark on the page it does nothing.
 */
export function adoptBootMark(): void {
  const at = (window as { frizzBootMarkAt?: unknown }).frizzBootMarkAt
  if (typeof at !== "number" || !document.getElementById(BOOT_MARK_ID)) return
  // On the clock of the loader that takes over: index.html drew the thread's size on a thread's address.
  bootClock = loaderClockFor(document.getElementById(BOOT_MARK_ID)!.dataset.size === String(THREAD_LOADER_SIZE) ? THREAD_LOADER_LABEL : PROJECT_LOADER_LABEL)
  bootClock.enter(at - LOADER_CYCLE_MS)
  // A page whose first render draws no loader (a route that forwards, an error page) takes it off itself.
  window.setTimeout(releaseBootMark, BOOT_MARK_MAX_MS)
}

/** Takes the boot mark off the page, once: the first FrizzLoader's mount, or adoptBootMark's deadline. */
function releaseBootMark(): void {
  const mark = document.getElementById(BOOT_MARK_ID)
  if (!mark) return
  mark.remove()
  bootClock?.leave(performance.now())
  bootClock = null
}

let bootClock: LoaderClock | null = null

const BOOT_MARK_ID = "frizz-boot-mark"
/** Long past the first render of any page that draws a loader: the entry has run by the time this counts. */
const BOOT_MARK_MAX_MS = 3000

/** A thread's column while its route or transcript is on its way: the pane, the drawer and the full-screen page. */
export function ThreadLoader() {
  return <FrizzLoader label={THREAD_LOADER_LABEL} size={THREAD_LOADER_SIZE} />
}

/** Any other sheet's body while what it shows is on its way, centered on the space it fills. */
export function SheetLoader({ label }: { label: string }) {
  return (
    <div data-sheet-loading className="flex h-full items-center justify-center">
      <FrizzLoader label={label} size={THREAD_LOADER_SIZE} />
    </div>
  )
}

/** How long a loader takes to fade out once what it waited for has landed. Matches styles.css `.frizz-loader-exit`. */
const LOADER_EXIT_MS = 160

/**
 * A loader that FADES OUT rather than vanishing: `children` stays drawn for LOADER_EXIT_MS after `show`
 * goes false, under a wrapper that fades it from wherever its own fade-in had got to. A board that lands
 * just after the loader's delay catches it barely visible, so nothing pops either way, and nothing holds
 * the content back for a minimum display time. The wrapper takes `className` for its placement; draw it
 * where it overlays the content (absolute or fixed), so the lingering loader never pushes anything.
 */
export function FrizzLoaderExit({ show, className, style, children }: {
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
    const timer = setTimeout(() => setMounted(false), LOADER_EXIT_MS)
    return () => clearTimeout(timer)
  }, [show])
  if (!show && !mounted) return null
  return (
    // Leaving, it is no longer a status: what it waited for has landed, and a screen reader hears that instead.
    <div data-frizz-loader-exit={show ? undefined : "leaving"} aria-hidden={show ? undefined : true} className={`frizz-loader-exit ${className ?? ""}`} style={style}>
      {children}
    </div>
  )
}
