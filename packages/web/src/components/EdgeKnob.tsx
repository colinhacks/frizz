import type { LucideIcon } from "lucide-react"
import { AppLink } from "./AppLink.tsx"
import { Tooltip } from "./Tooltip.tsx"

// THE CONTROLS ON THE LINES (maintainer 2026-11-09, of a mock page of them). An 8px
// dot centered on the line a column stands on, which opens under the pointer into a knob holding the panel
// icon. It belongs to the line, not to what either side of it holds, so the dot's center is the line's. Every column that
// hides, hides with one: the thread pane's sidebar and its artifacts (ThreadPane.tsx PaneEdgeToggle), and
// the project sidebar (ProjectRail.tsx ProjectRailEdgeToggle, maintainer 2026-12-08, picking it over a row
// at the rail's foot, an icon beside Projects and a chord alone). This file is the one drawing of it.
//
// A KNOB IS A LINK (maintainer 2026-12-22), to this page with the column shown or hidden, because which columns
// stand is in the address: ⌘-click, middle-click and Open in new tab open the page that way, and a plain click
// changes it in place. It was a button until then, and those gestures did nothing. `href` is required, so a
// column's knob cannot go back to being one.
//
// The caller places the LINK, a 56px-tall hit area: on the thread's lines it is 26px wide and centered on
// the line, with the dot centered in it. The project sidebar's places its dot itself (its `className` and
// `knobClassName`): beside the rail its button reaches only over the page, clear of the rail's own controls,
// and on the window's edge a knob centered on the line would open half off the screen.

export function EdgeKnob({ icon: Icon, label, shortcut, side, className, knobClassName = "", href, onToggle, ...data }: {
  icon: LucideIcon
  label: string
  /** The tooltip's key hint, as lib/shortcuts.ts spells it. */
  shortcut?: string | null
  /** Which side the tooltip opens on: away from the column the knob hides. */
  side: "left" | "right"
  /** Where the button stands: its position, and its width. */
  className: string
  knobClassName?: string
  /** This page's address with the column shown or hidden, as `onToggle` leaves it. */
  href: string
  onToggle: () => void
} & { [attribute: `data-${string}`]: string | undefined }) {
  return (
    <Tooltip label={label} side={side} shortcut={shortcut}>
      <AppLink
        href={href}
        aria-label={label}
        onNavigate={onToggle}
        {...data}
        className={`group grid h-14 place-items-center outline-none ${className}`}
      >
        <span
          className={`grid size-2 place-items-center overflow-hidden rounded-full border border-border-strong bg-elevated text-fg transition-[width,height,translate] duration-150 ease-out group-hover:size-[26px] group-focus-visible:size-[26px] ${knobClassName}`}
        >
          <Icon aria-hidden size={14} strokeWidth={1.75} className="shrink-0 opacity-0 transition-opacity duration-100 group-hover:opacity-100 group-focus-visible:opacity-100" />
        </span>
      </AppLink>
    </Tooltip>
  )
}
