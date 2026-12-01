import type { CSSProperties } from "react"

// ONE COUNT PILL, AT THREE SIZES: the rail's queue badge (ProjectRail RailLink), the home grid tile's
// (ProjectGrid TileBadge) and a phone project row's asks (MobileProjectRows RowAsks). Until 2026-12-01 each
// was drawn by hand, with its own width table, its own copy of the cap-band trim and its own way of telling
// a screen reader what the number counts (colinhacks/frizz#146 added the third). Where each sits, and the
// cut-out that makes it read as sitting ON something, stays with its caller; the face is drawn here.
//
// The phone tab bar's badge (MobileBoard BarTab) is not one of these: a tab counts rows in a neutral fill as
// often as asks in the accent, and colinhacks/frizz#127 is rebuilding it as a counter that rolls its digits.

/** Each size's pill height and digit size, in CSS px. */
const SIZES = {
  rail: { height: 16, font: 10 },
  tile: { height: 20, font: 12 },
  row: { height: 22, font: 12.5 },
} as const

export type CountBadgeSize = keyof typeof SIZES

/**
 * The pill's width: a circle for one digit, and 0.6em more per digit after it, floored to a WHOLE pixel.
 *
 * Content-sized, a two-digit badge came out ~20.4px wide, and Chrome paints that box on whole pixels
 * (measured 2026-09-24, when a ring drawn round the rail's badge sat 0.48px off a "12" because of it). A
 * whole-pixel width has the face painted where layout put it, and every two-digit badge down a list is the
 * same width. 0.6em is a little under a proportional "8" in the sans UI font (0.66–0.69em, measured
 * 2026-12-01), so "88" and "888" keep nearly the side room one digit gets.
 */
export function countBadgeWidth(count: number, size: CountBadgeSize): number {
  const { height, font } = SIZES[size]
  const digits = String(Math.max(0, Math.trunc(count))).length
  return height + Math.floor(0.6 * font * (digits - 1))
}

/** The cap band, not the line box (see the digits below). */
const CAP_BAND = { textBox: "trim-both cap alphabetic" } as CSSProperties

/**
 * An accent pill holding a count. `label` is what a screen reader hears in place of the bare number ("2 in
 * the queue"); it is text, not an `aria-label`, which a plain span may not carry.
 *
 * Proportional figures, not tabular: a badge centres ONE number, it aligns no column, and a tabular "1"
 * carries a fixed cell's worth of side-bearing that put the ink of "12" 1.02px left of the pill's centre
 * (measured 2026-08-24 at 10px/600). The width is fixed per digit count (countBadgeWidth), so the pill
 * centres the digits itself.
 */
export function CountBadge({ count, size, label, className = "", ...data }: {
  count: number
  size: CountBadgeSize
  label: string
  className?: string
} & { [data: `data-${string}`]: string | number | boolean | undefined }) {
  const { height, font } = SIZES[size]
  return (
    <span
      {...data}
      className={`flex shrink-0 items-center justify-center rounded-full bg-accent-fill font-semibold leading-none proportional-nums text-on-accent ${className}`}
      style={{ height, width: countBadgeWidth(count, size), fontSize: font }}
    >
      {/* `items-center` centred the digits' LINE BOX and their ink rode 0.4–0.5px low in the sans UI font
          (measured 2026-08-24). Trimming the box to baseline→cap height makes the box the ink, so the
          browser centres it with nothing to re-measure when the type scale moves. */}
      <span aria-hidden style={CAP_BAND}>{count}</span>
      <span className="sr-only">{label}</span>
    </span>
  )
}
