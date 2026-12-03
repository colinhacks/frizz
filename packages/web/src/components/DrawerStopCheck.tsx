import { Check, Loader2, Square } from "lucide-react"
import { HEADER_ICON_CLASS } from "../lib/headerIcon.ts"
import { Tooltip } from "./Tooltip.tsx"

// THE STOP VERB OF A CHILD'S DRAWER — a sub-agent's (SubAgentSheet) or a background shell's
// (BackgroundShellSheet) — as the check at the far right of its header: the thread header's Mark as
// done, same glyph, same square, same slot (ThreadLifecycle StateButton `iconOnly`), doing what Done
// does to a live thread's run. Both drawers carried it as a labelled "Stop …" button in a lifecycle
// footer of its own until 2026-10-14, the one agent panel whose verb was at the bottom (maintainer:
// "why is the Stop Subagent button at the bottom instead of there being another checkmark icon in the
// upper right, as with the other agent panels?"). No confirmation, like the × that stops a running
// child row in one click; a spinner holds the slot while the daemon confirms the stop.
//
// ON A PHONE IT SAYS "Stop" (2026-12-03). The check is read as Stop through its tooltip, and a touch
// screen shows no tooltip: on a phone's shell drawer a bare check with no word beside it read as "done"
// or "confirm", not as the one control that kills the process. A phone's thread header has no check
// either (Mark as done lives in its ⋯ sheet), so the phone sheet is a labeled pill with the stop square,
// and the desktop header keeps the check that matches its Mark as done.
export function DrawerStopCheck({
  label,
  stopping,
  onStop,
  ...data
}: {
  label: string
  stopping: boolean
  onStop: () => void
} & { [attribute: `data-${string}`]: string | undefined }) {
  return (
    <Tooltip label={label}>
      <button
        type="button"
        {...data}
        aria-label={label}
        disabled={stopping}
        onClick={onStop}
        onMouseDown={(event) => event.preventDefault()}
        // On a touch screen the 28px square keeps its place on the bar and takes a 44px hit area: the one
        // control on a phone's sheet that ends a run, it was the smallest target on it.
        className={`${HEADER_ICON_CLASS} relative pointer-coarse:after:absolute pointer-coarse:after:-inset-2 pointer-coarse:[&>svg]:size-[18px] phone:h-9 phone:w-auto phone:gap-1.5 phone:rounded-full phone:border phone:border-border phone:pl-[13px] phone:pr-3.5 phone:text-[14px] phone:font-medium phone:text-fg/90 phone:active:bg-hover`}
      >
        {stopping
          ? <Loader2 size={14} className="animate-spin phone:hidden" />
          : <Check size={15} strokeWidth={2} className="phone:hidden" />}
        <span className="hidden items-center gap-1 phone:flex">
          {stopping
            ? <Loader2 aria-hidden size={13} className="animate-spin" />
            // Measured in sans at 14px (2026-12-03): untranslated, the square's ink rode 0.45px above the
            // middle of "Stop"'s cap band; pl-[13px] evens its ink inset with the word's on the right.
            : <Square aria-hidden size={11} strokeWidth={0} className="translate-y-[0.03em] fill-current" />}
          {stopping ? "Stopping…" : "Stop"}
        </span>
      </button>
    </Tooltip>
  )
}
