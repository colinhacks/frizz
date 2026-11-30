import { useRef, useState } from "react"
import { ShieldCheck, ShieldOff } from "lucide-react"
import { QuotaGauge, useSelectedModel } from "./QuotaBar.tsx"
import { Popover, PopoverAnchor, PopoverContent } from "./ui/Popover.tsx"

// TWO FACTS THE DESKTOP'S NEW-THREAD BOX SHOWS AND THE PHONE'S PAGE DID NOT (2026-12-01): how much quota the
// selected model has left, and whether a new Claude thread starts in Auto or in Bypass. The desktop draws both
// beside its model chip (NewThreadAgentMarks, and the permission selector in NewThreadModal's footer). The phone's
// page (NewThreadModal.tsx LocalPhoneNewThreadPage) puts the gauge after its model chip, in the tool row on the
// keyboard, and the permission under the project's name in its header.
//
// Neither is a control here. The gauge opens its breakdown, and the permission explains itself and says where
// it changes: on a phone, permissions stay read-only (useDispatchForm's footer keeps the selector off the phone).
//
// BOTH KEEP THE KEYBOARD UP. The page never appears without the keyboard, and a press that moved focus off the
// prompt would close it and reflow the page under the panel that press opened. So neither trigger takes focus
// (`onMouseDown` prevented, as the model chip and Start do), and neither panel takes it when it opens.

/** The quota gauge for the model the chip has selected, in the phone's tool row. It draws nothing for an agent
 *  that reports no quota, or before there is a reading, exactly as the desktop's does (QuotaBar.tsx hasReading). */
export function PhoneQuotaGauge() {
  const gauge = useSelectedModel()
  const [open, setOpen] = useState(false)
  if (!gauge) return null
  // Up: the row rides on the keyboard, so the only room is above it, over the prompt.
  return <QuotaGauge selected={gauge} side="top" phone panel={{ open, neighbourOpen: false, setOpen, shutNeighbour: () => {} }} />
}

type LaunchPermission = "auto" | "bypassPermissions"

// THE SHIELD SITS ON ITS LABEL'S INK, NOT ITS BOX. Measured in sans at dsf 4 (2026-12-01), 13px glyphs beside 12.5px
// text: both shields' ink stood 0.42px above the label's cap band, which `translate-y-[0.034em]` takes back (residual
// 0.00 on each). Sideways they differ, because the struck shield's slash reaches past the shield's body: its ink
// starts 1.08px into its box and ends 1.08px short of it, the checked shield's 2.17px and 2.17px. Each trim puts the
// ink's left edge on the box's, so the shield starts where the project's name above starts (0.42px left of the
// name's first letter, which wears its own side bearing), and leaves 5.08px of ink between shield and label.
const SHIELD_OFF_TRIM = "-ml-[1.08px]"
const SHIELD_CHECK_TRIM = "-ml-[2.17px] -mr-[1.09px]"

/**
 * The mode a new Claude thread in this project starts in, read-only, under the project's name. It is the
 * PROJECT's setting (`settings.permissionMode`), which is why it sits with the project's name and not in the
 * tool row with the model: the tool row has no width to spare at 375px, and the header line costs no height.
 *
 * Auto, the default, is quiet: the label tone, a checked shield. Bypass reads in the foreground with a struck
 * shield, so it is seen without turning every thread into a warning: it is a choice the project's owner made.
 */
export function PhonePermissionNote({ mode, className = "" }: { mode: LaunchPermission; className?: string }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const bypass = mode === "bypassPermissions"
  const Icon = bypass ? ShieldOff : ShieldCheck
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <button
          ref={trigger}
          type="button"
          data-phone-permission={bypass ? "bypass" : "auto"}
          aria-haspopup="dialog"
          aria-expanded={open}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setOpen(!open)}
          // The hit area runs down to the header's bottom border and 6px past each end of the words; the
          // project's name above keeps its own.
          className={`relative flex min-w-0 max-w-full items-center gap-[4px] text-[12.5px] leading-[16px] outline-none active:opacity-70 after:absolute after:-inset-x-[6px] after:-top-[2px] after:-bottom-[9px] after:content-[''] ${bypass ? "font-medium text-fg" : "text-muted"} ${className}`}
        >
          <Icon aria-hidden size={13} strokeWidth={2} className={`shrink-0 translate-y-[0.034em] ${bypass ? SHIELD_OFF_TRIM : SHIELD_CHECK_TRIM}`} />
          <span className="truncate">{bypass ? "Bypass permissions" : "Auto permissions"}</span>
        </button>
      </PopoverAnchor>
      <PopoverContent
        side="bottom"
        align="start"
        data-phone-permission-panel=""
        aria-label="Permissions for new Claude threads"
        // The prompt keeps the caret, so the keyboard stays up under the panel.
        onOpenAutoFocus={(event) => event.preventDefault()}
        // A tap on the label is the label's own toggle: read as a tap OUTSIDE, it would shut the panel and the
        // click after it would open it again.
        onInteractOutside={(event) => {
          if (trigger.current?.contains(event.detail.originalEvent.target as Node)) event.preventDefault()
        }}
        className="w-[min(18rem,calc(100vw-1.5rem))] p-3.5 text-[13.5px] leading-[19px] text-fg"
      >
        {bypass
          ? "New Claude threads in this project start in Bypass: nothing is checked."
          : "New Claude threads in this project start in Auto: a classifier reviews each action, and what it won't decide becomes an approval card."}
        <span className="mt-1.5 block text-muted">Change it in the project's settings on a computer.</span>
      </PopoverContent>
    </Popover>
  )
}
