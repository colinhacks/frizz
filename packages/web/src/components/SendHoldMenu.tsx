import type { ReactElement } from "react"
import { Popover, PopoverAnchor, PopoverContent } from "./ui/Popover.tsx"
import type { SendAction } from "./SendSplitButton.tsx"

// HOLDING SEND ON A PHONE (2026-12-04, colinhacks/frizz#216): the phone's prompt bar has no caret beside its
// Send, so the one-shot ways to send what is in the box open from a long press instead — Send as fork, Ask
// aside, and mid-turn Send now (SendAction). The long press is Composer's; this is the menu it opens, over
// Send and flush with its right edge.
//
// The prompt keeps focus while it is open (no autofocus, and a press on a row does not take the focus), so
// the keyboard stays where it was and nothing under the menu moves. Send now is the last row, nearest the
// thumb, because a long press sent at once before the menu existed.
export function SendHoldMenu({ open, onOpenChange, actions, children }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  actions: readonly SendAction[]
  /** The Send button, which the menu hangs off. */
  children: ReactElement
}): ReactElement {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild>{children}</PopoverAnchor>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        data-send-hold-menu=""
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        className="w-[300px] p-1"
      >
        {actions.map((action) => (
          <button
            key={action.key}
            type="button"
            data-send-action={action.key}
            disabled={action.disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              onOpenChange(false)
              action.run()
            }}
            className="flex min-h-[52px] w-full flex-col justify-center rounded-md px-3 py-1.5 text-left outline-none active:bg-panel-2 disabled:opacity-45"
          >
            <span className="text-[15px] font-medium leading-[20px] text-fg">{action.name}</span>
            <span className="text-[13px] leading-[17px] text-muted">{action.says}</span>
          </button>
        ))}
      </PopoverContent>
    </Popover>
  )
}
