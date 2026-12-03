import { Copy } from "lucide-react"
import type { ReactElement, ReactNode } from "react"

/** THE ONE LABEL STYLE of a read-only drawer's fields — a timer's Description, Fires and Prompt, a shell's
 *  Command and Output. Sentence case at 12px, medium weight, muted. Until 2026-11-13 these drawers mixed a
 *  10px petite-caps section heading ("WHEN", "PROMPT") with plain muted row labels ("Fires", "Set") under
 *  it, two styles for one job, and petite caps that small read as too small (maintainer: "you should just
 *  have a single style of label … Just have consistency", and "those small cap labels are weirdly too
 *  small"). Change the label here and every drawer follows. */
export const DRAWER_FIELD_LABEL_CLASS = "text-[12px] font-medium text-muted-70"

/** One field: its label, an optional control or reading on the label's line (a Copy button, a check's
 *  "exited 1 · 3m ago"), and the value under it. The label's line is one fixed height whether or not it
 *  carries a control, so every label sits the same distance over its value; a 22px Copy button overhangs
 *  it by a pixel either side rather than pushing its own field's value down. */
export function DrawerField({
  label,
  aside,
  asideAlign = "end",
  children,
  ...rest
}: {
  label: string
  /** Drawn on the label's line: at its far end (a Copy button), or right after it (a reading). */
  aside?: ReactNode
  asideAlign?: "end" | "inline"
  children: ReactNode
} & { [key: `data-${string}`]: string | undefined }): ReactElement {
  return (
    <section {...rest}>
      {/* A line carrying a button at its end is 32px on a phone, that button's height there, so it keeps
          clear of the value; a line with no button keeps its 20px, its label close over its value. */}
      <div className={`mb-1.5 flex h-5 items-center gap-2 ${asideAlign === "end" ? "justify-between gap-3" : ""} ${asideAlign === "end" && aside ? "phone:h-8" : ""}`}>
        <h2 className={DRAWER_FIELD_LABEL_CLASS}>{label}</h2>
        {aside}
      </div>
      {children}
    </section>
  )
}

/** The Copy button on a field's label line (a shell's Command, a timer's Prompt). On a desktop it is the
 *  22px chip the label line was sized for. On a phone it is a 32px button with 13px type, and a touch
 *  screen widens its hit area to 48px tall: at 10.5px it was the smallest control on the sheet, and the
 *  one a phone reader most wants, since a long command cannot be selected by hand there. */
export function DrawerCopyButton({ onClick }: { onClick: () => void }): ReactElement {
  return (
    <button
      type="button"
      onClick={onClick}
      className="button-outline relative flex items-center gap-1 rounded px-1.5 py-1 text-[10.5px] text-muted outline-none transition-colors hover:bg-panel-2 hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60 phone:h-8 phone:gap-1.5 phone:rounded-md phone:px-3 phone:py-0 phone:text-[13px] phone:[&>svg]:size-[14px] pointer-coarse:after:absolute pointer-coarse:after:-inset-2"
    >
      <Copy aria-hidden size={11} /> Copy
    </button>
  )
}
