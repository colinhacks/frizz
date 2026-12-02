import { useRef, useState } from "react"
import { Popover, PopoverAnchor, PopoverContent } from "./ui/Popover.tsx"
import { CLAUDE_LAUNCH_PERMISSION_HELP, CLAUDE_LAUNCH_PERMISSION_LINE } from "../lib/options.ts"

// THE MODE A NEW CLAUDE THREAD STARTS IN, ON THE PHONE'S NEW-THREAD PAGE (2026-12-01). The desktop's box
// shows it as a selector joined to the model chip (NewThreadModal's footer); the phone's page
// (NewThreadModal.tsx LocalPhoneNewThreadPage) shows it under the project's name, read-only: on a phone,
// permissions stay on the desktop (useDispatchForm's footer keeps the selector off the phone, as
// MobileModelSheet keeps the gear's settings off it, 2026-09-30). A tap opens the selector's hover title.
//
// IT KEEPS THE KEYBOARD UP. The page never appears without the keyboard, and a press that moved focus off the
// prompt would close it and reflow the page under the panel that press opened. So the trigger takes no focus
// (`onMouseDown` prevented, as the model chip and Start do), and the panel takes none when it opens.

type LaunchPermission = "auto" | "bypassPermissions"

/**
 * The mode a new Claude thread in this project starts in, read-only, under the project's name. It is the
 * PROJECT's setting (`settings.permissionMode`), which is why it sits with the project's name and not in the
 * tool row with the model: the tool row has no width to spare at 375px, and the header line costs no height.
 *
 * It reads as the desktop's selector does: no icon, and Bypass in the same muted tone as Auto, since someone
 * who chose Bypass needs no warning on every thread (lib/options.ts PERMISSION_COLOR). A tap shows the
 * selector's hover title, from the same constant.
 */
export function PhonePermissionNote({ mode, className = "" }: { mode: LaunchPermission; className?: string }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <button
          ref={trigger}
          type="button"
          data-phone-permission={mode === "bypassPermissions" ? "bypass" : "auto"}
          aria-haspopup="dialog"
          aria-expanded={open}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setOpen(!open)}
          // The hit area runs down to the header's bottom border and 6px past each end of the words; the
          // project's name above keeps its own.
          className={`relative flex min-w-0 max-w-full items-center text-[12.5px] leading-[16px] text-muted outline-none active:opacity-70 aria-expanded:text-fg after:absolute after:-inset-x-[6px] after:-top-[2px] after:-bottom-[9px] after:content-[''] ${className}`}
        >
          <span className="truncate">{CLAUDE_LAUNCH_PERMISSION_LINE[mode]}</span>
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
        {CLAUDE_LAUNCH_PERMISSION_HELP[mode]}
      </PopoverContent>
    </Popover>
  )
}
