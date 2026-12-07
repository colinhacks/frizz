import { useEffect, useLayoutEffect, useState, type CSSProperties, type ReactNode } from "react"
import { FRIZZ_MARK_PATH, FRIZZ_MARK_STROKE, FRIZZ_MARK_VIEWBOX } from "./frizzMarkPath.ts"
import { loaderClockFor } from "../lib/loaderClock.ts"

// THE SHEET LOADER: the fff mark WRITING ITSELF, for the wait before a sheet's document, file or changelog.
// It replaced a 20px grey ring on 2026-11-02 (maintainer: "make it more prominent/interesting"). The mark is
// one continuous stroke (assets/logo-concepts/build-fff.mjs), so a single dash travelling its length
// writes it the way it was drawn: in from the left, a held beat on the finished mark, then the pen lifts
// off the same way and starts again. A faint copy underneath keeps the shape legible mid-stroke.
// The motion lives in styles.css § The page loader, with its reduced-motion form.
//
// ONE LOADER FOR ALL OF FRIZZ (2026-12-01). The phone board said "Loading…" in muted text and a thread
// opened on a 20px ring or a 10px one beside "Loading…": three spinners and a line of copy for the same
// wait. Each was this mark, at a size for where it stood. A sheet's still is (SheetLoader): a document, a
// file, the changelog, which said "Loading…" or drew the old ring until 2026-12-04.
// A BOARD AND A THREAD DRAW NO MARK (2026-12-04): their waits draw their own parts as placeholders where
// those parts will land (BoardSkeleton.tsx, ThreadSkeleton.tsx), with the same delay as this mark's fade.
export const SHEET_LOADER_SIZE = 40

/** Kept in step with styles.css § The page loader: the fade's delay, and one write-and-lift of the pen. */
const LOADER_DELAY_MS = 250
const LOADER_CYCLE_MS = 2800

export function FrizzLoader({ label, size = SHEET_LOADER_SIZE }: { label: string; size?: number }) {
  // A loader that takes over from another picks up the wait where it was (lib/loaderClock.ts): its fade
  // starts that far in, so a mark already on screen stays there, and its pen carries on mid-stroke.
  // One clock per label: a thread's loaders hand off to each other, never to the board's.
  const [clock] = useState(() => loaderClockFor(label))
  const [elapsed] = useState(() => clock.elapsed(performance.now()))
  useLayoutEffect(() => {
    clock.enter(performance.now())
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

/** A sheet's body while what it shows is on its way, centered on the space it fills. */
export function SheetLoader({ label }: { label: string }) {
  return (
    <div data-sheet-loading className="flex h-full items-center justify-center">
      <FrizzLoader label={label} size={SHEET_LOADER_SIZE} />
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
