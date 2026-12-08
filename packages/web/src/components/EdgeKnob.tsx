import type { LucideIcon } from "lucide-react"
import { Tooltip } from "./Tooltip.tsx"

// THE CONTROLS ON THE LINES (maintainer 2026-11-09, of a mock page of them: "K5, let's lock it in"). An 8px
// dot centered on the line a column stands on, which opens under the pointer into a knob holding the panel
// icon. It belongs to the line, not to what either side of it holds ("setting this control inside of the
// content column itself doesn't make semantic sense"), so the dot's center is the line's. Every column that
// hides, hides with one: the thread pane's sidebar and its artifacts (ThreadPane.tsx PaneEdgeToggle), and
// the project sidebar (ProjectRail.tsx ProjectRailEdgeToggle, maintainer 2026-12-08, picking it over a row
// at the rail's foot, an icon beside Projects and a chord alone). This file is the one drawing of it.
//
// The caller places the BUTTON, a 56px-tall hit area: on the thread's lines it is 26px wide and centered on
// the line, with the dot centered in it. The project sidebar's places its dot itself (its `className` and
// `knobClassName`): beside the rail its button reaches only over the page, clear of the rail's own controls,
// and on the window's edge a knob centered on the line would open half off the screen.

export function EdgeKnob({ icon: Icon, label, shortcut, side, className, knobClassName = "", onToggle, ...data }: {
  icon: LucideIcon
  label: string
  /** The tooltip's key hint, as lib/shortcuts.ts spells it. */
  shortcut?: string | null
  /** Which side the tooltip opens on: away from the column the knob hides. */
  side: "left" | "right"
  /** Where the button stands: its position, and its width. */
  className: string
  knobClassName?: string
  onToggle: () => void
} & { [attribute: `data-${string}`]: string | undefined }) {
  return (
    <Tooltip label={label} side={side} shortcut={shortcut}>
      <button
        type="button"
        aria-label={label}
        onClick={onToggle}
        {...data}
        className={`group grid h-14 place-items-center outline-none ${className}`}
      >
        <span
          className={`grid size-2 place-items-center overflow-hidden rounded-full border border-border-strong bg-elevated text-fg transition-[width,height,translate] duration-150 ease-out group-hover:size-[26px] group-focus-visible:size-[26px] ${knobClassName}`}
        >
          <Icon aria-hidden size={14} strokeWidth={1.75} className="shrink-0 opacity-0 transition-opacity duration-100 group-hover:opacity-100 group-focus-visible:opacity-100" />
        </span>
      </button>
    </Tooltip>
  )
}
