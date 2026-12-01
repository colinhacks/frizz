import { Check } from "lucide-react"
import type { ReactNode } from "react"

// THE PHONE'S PICK-ONE ROW: a full-width row in a sheet's list, its name on the left and a check on the
// right of the one that is chosen — the model sheet's models (MobileModelSheet) and the Console's project
// list (ConsoleProjectChip). The two were copies of one row until 2026-12-02, and had already drifted:
// the project list had measured its check onto the name's cap band, and the model list had not.
//
// `CheckMark` is the check alone, for a phone row of another shape that marks the current choice (the
// project rows' current scope, the snooze presets): one glyph, one weight, wherever a phone says "this one".

/** The chosen-row check: lucide's Check at 18px and a 2.6 pen, in `fg`. */
export function CheckMark({ className = "" }: { className?: string }) {
  return <Check aria-hidden size={18} strokeWidth={2.6} className={`shrink-0 ${className}`} />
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
  /** The name's type: its size, tone and weight are the list's own. */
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
      <span className={`min-w-0 flex-1 truncate ${className}`}>{children}</span>
      {after}
      {/* `items-center` leaves the check's ink 0.29px above a 15.5px name's cap band (sans, 390px, dsf 2 and 3,
          2026-12-02, the visual-review skill's cap-band routine; a pixel scan read 0.38px). colinhacks/frizz#131
          measured 0.88px and nudged 0.875px, which landed the check 0.59px LOW on the same instrument. A
          transform moves no layout and lands in fractions. Re-measure rather than re-guess if the name's size
          changes. */}
      {checked && <CheckMark className="translate-y-[0.3px] text-fg" />}
    </button>
  )
}
