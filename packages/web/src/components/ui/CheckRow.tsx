import { Check } from "lucide-react"
import type { CSSProperties, ReactNode } from "react"

// THE PHONE'S PICK-ONE ROW: a full-width row in a sheet's list, its name on the left and a check on the
// right of the one that is chosen — the model sheet's models (MobileModelSheet) and the Console's project
// list (ConsoleProjectChip). The two were copies of one row until 2026-12-02, and had already drifted:
// the project list had measured its check onto the name's cap band, and the model list had not.
//
// `CheckMark` is the check alone, for a phone row of another shape that marks the current choice (the
// project rows' current scope, the snooze presets): one glyph, one weight, wherever a phone says "this one".

/**
 * An icon's ink centered on the cap band of the text it sits beside, by the browser's own arithmetic. The
 * icon must sit in an `items-baseline` flex row whose font is the text's: `align-self: baseline` puts its
 * box's bottom on the text's baseline, and `boxPx / 2 + inkAbovePx − 0.5cap` moves its ink center onto the
 * cap band's, in whatever face renders and wherever the row lands.
 *
 * NOT A FIXED NUDGE. Text snaps its baseline to a whole pixel and a transformed icon does not, so a nudge
 * fitted on one row is a pixel off on a row that lands on another fraction: 0.875px read 0 on the model
 * sheet (its rows at y = n.17) and 1px LOW on the Console's project list (rows on whole pixels), with
 * identical boxes (sans, 390px, dsf 2 and 3, ink-align, 2026-12-01). This reads within 0.25px on both, dark
 * and light. (MobileBoard's Done row found the same, 2026-11-30.)
 */
export function onCapBand(boxPx: number, inkAbovePx = 0): CSSProperties {
  // The negative top margin keeps the icon out of the line's height: standing on the baseline, an 18px box
  // reaches above a 14px value's line, and a checked row's value then sat a pixel lower than the rest. Its
  // baseline is its box's bottom, which the margin does not move.
  return { alignSelf: "baseline", marginTop: -boxPx, translate: `0 calc(${boxPx / 2 + inkAbovePx}px - 0.5cap)` }
}

/** lucide's check paints y 6–17 of its 24: its ink center sits half a unit above its box's, 0.375px at 18px. */
const CHECK_INK_ABOVE = 0.375

/**
 * The chosen-row check: lucide's Check at 18px and a 2.6 pen. `beside` puts it on the cap band of the text
 * in the `items-baseline` row it sits in (onCapBand).
 */
export function CheckMark({ className = "", beside = false }: { className?: string; beside?: boolean }) {
  return <Check aria-hidden size={18} strokeWidth={2.6} className={`shrink-0 ${className}`} style={beside ? onCapBand(18, CHECK_INK_ABOVE) : undefined} />
}

export function CheckRow({
  checked,
  onSelect,
  leading,
  after,
  children,
  className = "",
  data,
}: {
  checked: boolean
  onSelect: () => void
  /** Drawn before the name: the project list's square, the model sheet's provider column. */
  leading?: ReactNode
  /** Drawn between the name and the check: the model sheet's Experimental chip. */
  after?: ReactNode
  children: ReactNode
  /** The name's type: its size, tone and weight are the list's own, and the check is placed by its size. */
  className?: string
  /** `data-*` handles a test or a script finds the row by. */
  data?: Record<string, string | undefined>
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      {...data}
      // A press must not take focus: in the project list it would close the keyboard the list was opened
      // over.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onSelect}
      className="flex min-h-[48px] w-full items-center gap-3 px-[18px] text-left active:bg-hover"
    >
      {leading}
      {/* The name and its check share a baseline, so the check can find the name's cap band. A chip between
          them is centered, as it was on the row. */}
      <span className={`flex min-w-0 flex-1 items-baseline gap-3 ${className}`}>
        <span className="min-w-0 flex-1 truncate">{children}</span>
        {after && <span className="flex shrink-0 items-center gap-3 self-center empty:hidden">{after}</span>}
        {checked && <CheckMark beside className="text-fg" />}
      </span>
    </button>
  )
}
