import { useEffect, useState } from "react"
import { AlarmClock, Check } from "lucide-react"
import { useThreadSnapshot } from "../hooks.ts"
import { futureSnoozedUntil } from "../groups.ts"
import { useBackDismiss } from "../lib/backDismiss.ts"
import type { SendMode } from "../lib/sendMode.ts"
import { activitySnoozed, formatSnoozeWake } from "../lib/snooze.ts"
import { threadLifecycleAvailability } from "../lib/threadLifecycle.ts"
import { MobileBottomSheet } from "./MobileBottomSheet.tsx"
import { ActionRow, CustomSnoozeView, SnoozeView } from "./MobileThreadActionsSheet.tsx"
import { MARK_DONE } from "./PhoneDoneButton.tsx"
import { SEND_MODE_ROWS } from "./SendSplitButton.tsx"

// WHAT THE CARET ON THE PHONE'S BAR OPENS (PhoneBarControls): the ways to move the thread on that the white
// button is not, and nothing else. Snooze, which opens its times, and Mark done; over a message being written to
// a working agent, how it goes out as well, the desktop's Send menu (SendSplitButton). A goal, a pin, a name and
// a link describe the thread rather than move it, so they are the header's ⋯ (MobileThreadActionsSheet).
//
// A full-width sheet, like every other menu on the phone, and never a popover hanging off the button.
//
// MOUNTED MEANS OPEN, with its own history entry (lib/backDismiss), so a phone's Back closes it and not the
// thread. The caller draws it inside <SheetPresence>.
export function PhoneBarMenu({ slug, verb, send, onMarkDone, onClose, onFiled }: {
  slug: string
  /** What the white button already does, which the menu leaves out: `done`, or `snooze` (until activity, so the
   *  menu's Snooze is the one with a time). Null where the button is something else. */
  verb: "done" | "snooze" | null
  /** Over the open prompt box while the agent works: how its message goes out. Picking a row closes the sheet
   *  and puts the caret back in the prompt, inside the same tap (ThreadComposerBox). */
  send?: { mode: SendMode; onMode: (mode: SendMode) => void }
  onMarkDone: () => void
  onClose: () => void
  /** A snooze landed: the thread page moves on (lib/mobileTriage leaveFiledThread). */
  onFiled: () => void
}) {
  const thread = useThreadSnapshot(slug)
  const dismiss = useBackDismiss(onClose)
  const done = verb !== "done"
  // On a finished thread the times are all there is, so the sheet opens on them rather than on one row.
  const timesOnly = !done && !send
  const [view, setView] = useState<"menu" | "snooze" | "snooze-custom">(timesOnly ? "snooze" : "menu")
  // The thread left the board with the sheet up (archived elsewhere): nothing left to act on.
  const gone = !thread
  useEffect(() => {
    if (gone) dismiss()
  }, [gone, dismiss])
  if (!thread) return null
  const lifecycle = threadLifecycleAvailability(thread)
  const snoozedUntil = futureSnoozedUntil(thread)
  const page = { thread, dismiss, onFiled }
  return (
    <MobileBottomSheet title={view === "menu" ? "More actions" : "Snooze"} onRequestClose={() => dismiss()} dataAttr="data-phone-bar-sheet" scrollKey={view}>
      {view === "snooze" ? (
        <SnoozeView {...page} back={timesOnly ? undefined : () => setView("menu")} custom={() => setView("snooze-custom")} />
      ) : view === "snooze-custom" ? (
        <CustomSnoozeView {...page} back={() => setView("snooze")} />
      ) : (
        <>
          {send && (
            <>
              <div role="menu" aria-label="How this is sent">
                {SEND_MODE_ROWS.map((row) => (
                  <button
                    key={row.mode}
                    type="button"
                    role="menuitemradio"
                    aria-checked={send.mode === row.mode}
                    data-send-mode-row={row.mode}
                    onClick={() => send.onMode(row.mode)}
                    className="flex w-full items-start gap-[14px] px-[18px] py-2.5 text-left outline-none active:bg-hover focus-visible:bg-hover"
                  >
                    <span aria-hidden className="flex h-[21px] w-[19px] shrink-0 items-center justify-center text-fg">{send.mode === row.mode && <Check size={18} strokeWidth={2.4} />}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15.5px] leading-[21px] text-fg">{row.name}</span>
                      <span className="mt-px block text-[13px] leading-[18px] text-muted">{row.says}</span>
                    </span>
                  </button>
                ))}
              </div>
              <div className="my-1 h-px bg-border" />
            </>
          )}
          {lifecycle.snooze && (
            <ActionRow
              data="snooze"
              icon={<AlarmClock size={19} />}
              // Beside a white Snooze, which waits for activity, this one is for a length of time.
              label={verb === "snooze" ? "Snooze for…" : "Snooze"}
              value={snoozedUntil ? formatSnoozeWake(snoozedUntil) : activitySnoozed(thread) ? "Until activity" : undefined}
              chevron
              onClick={() => setView("snooze")}
            />
          )}
          {/* On a thread still working this asks first (usePhoneDone), once the sheet has gone. The check's ink
              rode 0.44px over its label's cap band (sans, dsf 8, 2026-12-22). */}
          {lifecycle.archive && done && <ActionRow data="mark-done" icon={<Check size={19} strokeWidth={2.1} className="translate-y-[0.44px]" />} label={MARK_DONE} onClick={() => dismiss(onMarkDone)} />}
        </>
      )}
    </MobileBottomSheet>
  )
}
