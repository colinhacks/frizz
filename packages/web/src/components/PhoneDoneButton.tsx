import { useState } from "react"
import { Check, Hourglass, Loader2 } from "lucide-react"
import type { CompletionHold, ThreadView } from "@frizz/shared"
import { markDoneAndAdvance, snoozeUntilActivityAndAdvance } from "../lib/mobileTriage.ts"
import { completionHoldCanSnooze, threadLifecycleAvailability } from "../lib/threadLifecycle.ts"
import { owesSteps } from "../lib/stepsAnswer.ts"
import { offersRestSnooze } from "./AwaitingBackgroundCard.tsx"
import { futureSnoozedUntil } from "../groups.ts"
import { CompletionHoldBody } from "./CompletionHoldBody.tsx"
import { Dialog } from "./ui/Dialog.tsx"

// The phone thread bar's Done: the verb a resting thread's empty bar offers (approved phone design,
// 2026-09-30). It files the thread through the desktop check's own completion path and opens the
// next thread that needs you (lib/mobileTriage.ts).
//
// The server can still decline — a resting thread whose sub-agents or background shells are running,
// or a worker cut off mid-turn — and then this asks, as the desktop header's check does, with the
// server's own list of what would stop. The dialog's body is the desktop's (CompletionHoldBody); only
// the type size and the buttons are the phone's.
//
// `data-phone-done`, and never a text match on "Done": every board row carries a hidden swipe button
// with that same label.
export function PhoneDoneButton({ thread, compact }: { thread: ThreadView; compact: boolean }) {
  const [pending, setPending] = useState(false)
  const [hold, setHold] = useState<{ hold?: CompletionHold } | null>(null)

  async function complete(terminateLive: boolean) {
    setPending(true)
    // Confirming files the thread at once (the optimistic path) and moves on, so the dialog goes now.
    if (terminateLive) setHold(null)
    const outcome = await markDoneAndAdvance(thread, { terminateLive })
    if (outcome.kind === "needs-confirmation") setHold({ hold: outcome.hold })
    // "done" leaves `pending` set: the thread is on its way out, and a button that re-enabled under
    // the transition would invite a second completion.
    if (outcome.kind !== "done") setPending(false)
  }

  const canSnooze = completionHoldCanSnooze(hold?.hold, thread)
  async function snoozeUntilActivity() {
    setPending(true)
    if (await snoozeUntilActivityAndAdvance(thread)) setHold(null)
    else setPending(false)
  }

  return (
    <>
      <button
        type="button"
        data-phone-done
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void complete(false)}
        disabled={pending}
        aria-label="Mark as done"
        className={`flex shrink-0 items-center justify-center gap-1 rounded-full bg-fg font-semibold text-bg disabled:opacity-45 ${
          compact ? "relative h-[36px] pl-[11px] pr-[14px] text-[14px] after:absolute after:inset-x-0 after:-inset-y-[4px] after:content-['']" : "h-[42px] pl-[13px] pr-[16px] text-[15px]"
        }`}
      >
        {/* The check's ink sits in the upper part of its box (its path spans y 6–17 of 24), so centred
            as a box it rode 1.6px above the cap band of "Done" in sans at 15px (measured at dsf 8,
            2026-09-30). 0.1em takes it down onto the band at either size. */}
        {pending && !hold
          ? <Loader2 aria-hidden size={compact ? 15 : 17} className="animate-spin" />
          : <Check aria-hidden size={compact ? 15 : 17} strokeWidth={2.6} className="translate-y-[0.1em]" />}
        Done
      </button>
      <Dialog
        open={hold !== null}
        onOpenChange={(open) => {
          if (!open && !pending) setHold(null)
        }}
        title={hold?.hold?.cutOff ? "Mark an unfinished thread done?" : "End this session?"}
        className="w-[390px] max-w-[92vw]"
        footer={
          <>
            {/* No Cancel, as on the desktop's dialog (ThreadLifecycle StateButton): the × closes it. */}
            {canSnooze && (
              <button
                type="button"
                data-hold-snooze
                disabled={pending}
                onClick={() => void snoozeUntilActivity()}
                // `pb-0.5` on both: the 14px label sat 0.81px below the 40px box's centre (ink-align, 2026-11-24).
                className="button-outline h-[40px] rounded-md px-4 pb-0.5 text-[14px] text-fg/80 outline-none transition-colors hover:bg-panel-2 hover:text-fg disabled:opacity-45"
              >
                Snooze until activity
              </button>
            )}
            <button
              type="button"
              data-phone-done-confirm
              data-dialog-default
              disabled={pending}
              onClick={() => void complete(true)}
              className="button-outline flex h-[40px] items-center gap-1.5 rounded-md bg-fg px-4 pb-0.5 text-[14px] font-medium text-bg outline-none disabled:opacity-45"
            >
              {pending && <Loader2 size={14} className="animate-spin" />}
              Mark as done
            </button>
          </>
        }
      >
        <CompletionHoldBody hold={hold?.hold} phone />
      </Dialog>
    </>
  )
}

/**
 * WHICH VERB A RESTING THREAD'S PHONE BAR OFFERS: "done" (PhoneDoneButton), "snooze" (PhoneSnoozeButton),
 * or none. ONE verb, never both (2026-12-02). Snooze wins wherever the resting card would offer it
 * (offersRestSnooze): the rest is waiting on something that wakes the thread by itself, a PR watch, a
 * timer, work still running. Done beside it read as a second way out of the same rest, and it is not one:
 * Done archives the thread, and an archived thread's watches never wake it, so "waits on the merge" filed
 * as done stays filed when the merge lands, while Snooze brings it back then. A one-tap verb that quietly
 * drops the wake the worker asked for does not belong beside the one that keeps it, so the bar draws one,
 * and the ⋯ sheet carries Mark as done for this rest (MobileThreadActionsSheet), as it does for a running
 * thread.
 *
 * Read by the bar and the sheet alike, so the sheet offers Done exactly where the bar stopped.
 */
export function phoneRestVerb(thread: ThreadView): "done" | "snooze" | null {
  const turnRunning = thread.runtime === "running" || thread.runtime === "spawning"
  // Not while the thread owes steps: the list is ticked to say "I did this", and a check beside it would
  // mean "archive the thread"; on a phone the two read as one.
  if (!threadLifecycleAvailability(thread).archive || turnRunning || owesSteps(thread)) return null
  // A thread already snoozed on the clock is parked: its snooze holds the slot and the resting card is not
  // drawn, so the bar does not offer a second Snooze that would swap that time for "until activity". The ⋯
  // sheet's Snooze row shows the wake time and changes it.
  if (futureSnoozedUntil(thread) !== undefined) return "done"
  return offersRestSnooze(thread) ? "snooze" : "done"
}

// The phone thread bar's Snooze: the resting awaiting card's own event-snooze, "until new activity"
// (AwaitingBackgroundCard), carried by the bar on a phone instead of by the card. In the card it sat
// mid-transcript, scrolled away with it, and left the bar under it offering only Done. The bar draws it
// exactly where the card would (phoneRestVerb), and only in the resting row: once the field opens the
// bar is a prompt.
//
// It is the rest's ONE verb, so it takes Done's solid chrome (phoneRestVerb says why Done is not beside
// it). It leaves the thread as Done does, with the same Undo in its toast (lib/mobileTriage
// snoozeUntilActivityAndAdvance), and as the desktop's Snooze leaves the drawer: both take the thread off
// the reader's plate.
export function PhoneSnoozeButton({ thread }: { thread: ThreadView }) {
  const [pending, setPending] = useState(false)
  async function snooze() {
    setPending(true)
    // Left set on success, as Done's is: the thread is on its way out.
    if (!(await snoozeUntilActivityAndAdvance(thread))) setPending(false)
  }
  return (
    <button
      type="button"
      data-phone-snooze
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => void snooze()}
      disabled={pending}
      aria-label="Snooze until new activity"
      className="flex h-[42px] shrink-0 items-center justify-center gap-1 rounded-full bg-fg pl-[13px] pr-[16px] text-[15px] font-semibold text-bg disabled:opacity-45"
    >
      {pending
        ? <Loader2 aria-hidden size={16} className="animate-spin" />
        // Centered as a box, the hourglass's ink sat 0.31px below the cap band of "Snooze" in sans at 15px
        // (ink-align, 2026-12-02); 0.02em lifts it onto the band.
        : <Hourglass aria-hidden size={16} strokeWidth={2.2} className="-translate-y-[0.02em]" />}
      Snooze
    </button>
  )
}
