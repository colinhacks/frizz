import { useState } from "react"
import { Check, CircleStop, Loader2, MoreHorizontal } from "lucide-react"
import { HEADER_ICON_CLASS } from "../lib/headerIcon.ts"
import { useIsMobile } from "../lib/mobile.ts"
import { useBackDismiss } from "../lib/backDismiss.ts"
import { SheetPresence } from "../lib/sheetMotion.tsx"
import { MobileBottomSheet } from "./MobileBottomSheet.tsx"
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
// ON A PHONE IT IS THE ⋯ THE PHONE'S THREAD HEADER HAS, opening a sheet that names the stop and says what
// it ends (2026-12-05). The desktop reads the check through its tooltip; a touch screen shows none, so on a
// phone the bare check said nothing about what one tap would do, and read as "done" or "confirm" rather than
// as the end of a run. A labeled Stop pill on the bar (colinhacks/frizz#196) was taken back out on
// 2026-12-03 (maintainer: "I don't understand why you would ever need a stop button. You can just tell the
// agent to stop if you want it to stop"). The phone's thread header already answers the same question for
// its own check: Mark as done is not on its bar but in its ⋯ sheet (MobileThreadHeader), so the drawer
// does what the thread does. The stop is a second tap away and labeled, and the bar carries no verb.
export function DrawerStopCheck({
  label,
  sheetLabel = label,
  sheetDetail,
  stopping,
  onStop,
  ...data
}: {
  /** The desktop tooltip and accessible name. */
  label: string
  /** The phone sheet's row: the verb, short ("Stop shell"). */
  sheetLabel?: string
  /** One line under it saying what stopping ends. */
  sheetDetail: string
  stopping: boolean
  onStop: () => void
} & { [attribute: `data-${string}`]: string | undefined }) {
  const phone = useIsMobile()
  if (phone) return <PhoneDrawerStop label={sheetLabel} detail={sheetDetail} stopping={stopping} onStop={onStop} data={data} />
  return (
    <Tooltip label={label}>
      <button
        type="button"
        {...data}
        aria-label={label}
        disabled={stopping}
        onClick={onStop}
        onMouseDown={(event) => event.preventDefault()}
        // On a touch screen the 28px square keeps its place on the bar and takes a 44px hit area (a tablet:
        // a phone draws the ⋯ below).
        className={`${HEADER_ICON_CLASS} relative pointer-coarse:after:absolute pointer-coarse:after:-inset-2 pointer-coarse:[&>svg]:size-[18px]`}
      >
        {stopping ? <Loader2 size={14} className="animate-spin" /> : <Check size={15} strokeWidth={2} />}
      </button>
    </Tooltip>
  )
}

function PhoneDrawerStop({ label, detail, stopping, onStop, data }: {
  label: string
  detail: string
  stopping: boolean
  onStop: () => void
  data: Record<`data-${string}`, string | undefined>
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        aria-label="More actions"
        aria-haspopup="dialog"
        aria-expanded={open}
        data-drawer-actions=""
        disabled={stopping}
        onClick={() => setOpen(true)}
        // The phone thread header's ⋯, glyph and target alike (MobileThreadHeader). `-mr-2` sets its ink
        // where the check's stood, as the thread header's ⋯ sits from the screen's edge.
        className="-mr-2 flex size-11 shrink-0 items-center justify-center rounded-full text-fg/90 outline-none active:bg-hover focus-visible:bg-hover disabled:text-muted"
      >
        {stopping ? <Loader2 size={18} className="animate-spin" /> : <MoreHorizontal size={21} strokeWidth={2.1} />}
      </button>
      <SheetPresence>
        {open && <PhoneStopSheet label={label} detail={detail} onStop={onStop} onClose={() => setOpen(false)} data={data} />}
      </SheetPresence>
    </>
  )
}

// The thread's ⋯ sheet opened under its header (ThreadActionsSheet `underHeader`): no title, since the bar
// above the scrim still names what it acts on, and its rows' geometry, with the consequence on a second line.
function PhoneStopSheet({ label, detail, onStop, onClose, data }: {
  label: string
  detail: string
  onStop: () => void
  onClose: () => void
  data: Record<`data-${string}`, string | undefined>
}) {
  const dismiss = useBackDismiss(onClose)
  return (
    <MobileBottomSheet title={label} onRequestClose={() => dismiss()} dataAttr="data-drawer-stop-sheet" scrollKey="actions">
      <button
        type="button"
        {...data}
        onClick={() => dismiss(onStop)}
        className="flex min-h-[50px] w-full items-center gap-[14px] px-[18px] py-2 text-left outline-none transition-colors active:bg-hover focus-visible:bg-hover"
      >
        <span aria-hidden className="flex w-[19px] shrink-0 items-center justify-center text-muted">
          <CircleStop size={19} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[15.5px] leading-[21px] text-fg">{label}</span>
          <span className="block text-[13px] leading-[18px] text-muted">{detail}</span>
        </span>
      </button>
    </MobileBottomSheet>
  )
}
