import { useState, type ReactNode } from "react"
import { Check, Hourglass, Loader2 } from "lucide-react"
import type { CompletionHold, ThreadView } from "@frizz/shared"
import { useThreadSnapshot } from "../hooks.ts"
import { markDoneAndAdvance, snoozeUntilActivityAndAdvance } from "../lib/mobileTriage.ts"
import { completionHoldCanSnooze, threadLifecycleAvailability } from "../lib/threadLifecycle.ts"
import { owesSteps } from "../lib/stepsAnswer.ts"
import { useSteadyPress } from "../lib/steadyPress.ts"
import { threadSnapshotBySlug } from "../store.ts"
import { offersRestSnooze } from "./AwaitingBackgroundCard.tsx"
import { CompletionHoldBody } from "./CompletionHoldBody.tsx"
import { PHONE_BAR_LABEL, PhoneReplyButton, PhoneSplitButton } from "./PhoneBarControls.tsx"
import { Dialog } from "./ui/Dialog.tsx"

// MARKING A THREAD DONE FROM THE PHONE'S BAR: its white button on a finished thread, and the caret's menu
// everywhere else (PhoneBarMenu), through one path. It files the thread through the desktop check's own
// completion and opens the next thread that needs you (lib/mobileTriage.ts).
//
// The server can still decline — a resting thread whose sub-agents or background shells are running,
// or a worker cut off mid-turn — and then this asks, as the desktop header's check does, with the
// server's own list of what would stop. The dialog's body is the desktop's (CompletionHoldBody); only
// the type size and the buttons are the phone's.
//
// Held by the bar (ThreadComposerBox), not by the button: the menu's row is gone with its sheet, and the button
// with the bar's row, before the server's question arrives.
export function usePhoneDone(slug: string): { pending: boolean; markDone: () => void; dialog: ReactNode } {
  // By thread: the full-screen page keeps one bar and moves it on to the next thread, whose Mark done is live.
  const [pendingSlug, setPendingSlug] = useState<string | null>(null)
  const [hold, setHold] = useState<{ slug: string; hold?: CompletionHold } | null>(null)
  const pending = pendingSlug === slug
  const asking = hold?.slug === slug ? hold : null
  const thread = useThreadSnapshot(asking ? slug : undefined)

  async function complete(terminateLive: boolean) {
    const target = threadSnapshotBySlug(slug)
    if (!target) return
    setPendingSlug(slug)
    // Confirming files the thread at once (the optimistic path) and moves on, so the dialog goes now.
    if (terminateLive) setHold(null)
    const outcome = await markDoneAndAdvance(target, { terminateLive })
    if (outcome.kind === "needs-confirmation") setHold({ slug, hold: outcome.hold })
    // "done" leaves `pending` set: the thread is on its way out, and a button that re-enabled under
    // the transition would invite a second completion.
    if (outcome.kind !== "done") setPendingSlug(null)
  }

  async function snoozeUntilActivity() {
    if (!thread) return
    setPendingSlug(slug)
    if (await snoozeUntilActivityAndAdvance(thread)) setHold(null)
    else setPendingSlug(null)
  }

  const dialog = (
    <Dialog
      open={asking !== null}
      onOpenChange={(open) => {
        if (!open && !pending) setHold(null)
      }}
      title={hold?.hold?.cutOff ? "Mark an unfinished thread done?" : "End this session?"}
      className="w-[390px] max-w-[92vw]"
      footer={
        <>
          {/* No Cancel, as on the desktop's dialog (ThreadLifecycle StateButton): the × closes it. */}
          {completionHoldCanSnooze(hold?.hold, thread) && (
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
            {MARK_DONE}
          </button>
        </>
      }
    >
      <CompletionHoldBody hold={hold?.hold} phone />
    </Dialog>
  )
  return { pending, markDone: () => void complete(false), dialog }
}

/** What the phone calls it, on the bar's button, in the caret's menu and on the dialog's. Shorter than the
 *  desktop's "Mark as done", since the button shares its row; "Done" alone read as a state. */
export const MARK_DONE = "Mark done"

/**
 * WHICH VERB A RESTING THREAD'S PHONE BAR OFFERS: "done", "snooze", or none. ONE verb, never both
 * (2026-12-02). Snooze wins wherever the resting card would offer it
 * (offersRestSnooze): the rest is waiting on something that wakes the thread by itself, a PR watch, a
 * timer, work still running. Done beside it read as a second way out of the same rest, and it is not one:
 * Done archives the thread, and an archived thread's watches never wake it, so "waits on the merge" filed
 * as done stays filed when the merge lands, while Snooze brings it back then. A one-tap verb that quietly
 * drops the wake the worker asked for does not belong beside the one that keeps it, so the button is one of
 * them and the other is a row of the caret's menu (PhoneBarMenu).
 */
export function phoneRestVerb(thread: ThreadView): "done" | "snooze" | null {
  const turnRunning = thread.runtime === "running" || thread.runtime === "spawning"
  // Not while the thread owes steps: the list is ticked to say "I did this", and a check beside it would
  // mean "archive the thread"; on a phone the two read as one.
  if (!threadLifecycleAvailability(thread).archive || turnRunning || owesSteps(thread)) return null
  // A thread snoozed on the clock gets Done too: the snooze card holds the slot, so the card's rule offers no
  // Snooze (restSnoozeSlot), and the caret's times change the wake time.
  return offersRestSnooze(thread) ? "snooze" : "done"
}

/**
 * THE BAR OF A THREAD AT REST: [keyboard] [its one verb | ⌃] (phoneRestVerb, PhoneBarControls).
 *
 * The Snooze is the resting awaiting card's own event-snooze, "until new activity" (AwaitingBackgroundCard),
 * carried by the bar on a phone instead of by the card. In the card it sat mid-transcript and scrolled away
 * with it. It leaves the thread as Done does, with the same Undo in its toast (lib/mobileTriage
 * snoozeUntilActivityAndAdvance), and as the desktop's Snooze leaves the drawer: both take the thread off the
 * reader's plate.
 *
 * A PRESS COUNTS ONLY ONCE THE BUTTON HAS STOOD STILL (lib/steadyPress). It takes the place of the reply field
 * the moment a turn ends, with nobody touching it, and a tap on its way to the field would file the thread. The
 * triage loop is the same: Mark done opens the next thread, whose own Mark done lands under the second tap of
 * a double.
 */
export function PhoneRestBar({ thread, verb, done, onReply, caret }: {
  thread: ThreadView
  verb: "done" | "snooze"
  done: { pending: boolean; markDone: () => void }
  onReply: () => void
  caret?: ReactNode
}) {
  const steady = useSteadyPress(`${thread.id}:${verb}`)
  const [snoozing, setSnoozing] = useState<string | null>(null)
  async function snooze() {
    setSnoozing(thread.id)
    // Left set on success, as Done's is: the thread is on its way out.
    if (!(await snoozeUntilActivityAndAdvance(thread))) setSnoozing(null)
  }
  const pending = verb === "done" ? done.pending : snoozing === thread.id
  return (
    <>
      <PhoneReplyButton onClick={onReply} />
      <PhoneSplitButton
        // `data-phone-done`, and never a text match: every board row carries a hidden swipe button with the word.
        {...(verb === "done" ? { "data-phone-done": "" } : { "data-phone-snooze": "", "aria-label": "Snooze until new activity" })}
        data-armed={steady.armed ? "" : undefined}
        disabled={pending}
        onClick={(event) => {
          if (!steady.counts(event)) return
          if (verb === "done") done.markDone()
          else void snooze()
        }}
        caret={caret}
      >
        {pending ? (
          <Loader2 aria-hidden size={16} className="animate-spin" />
        ) : verb === "done" ? (
          // The check's path spans y 6–17 of 24, so its ink is centered 0.38px over the middle of its 18px box. An
          // even size in the even pill: a 17px glyph starts on a half pixel, and drew half a pixel low.
          <Check aria-hidden size={18} strokeWidth={2.45} className="-ml-[3px] translate-y-[0.025em]" />
        ) : (
          <Hourglass aria-hidden size={16} strokeWidth={2.2} className="-ml-[3px]" />
        )}
        <span className={`truncate ${PHONE_BAR_LABEL}`}>{verb === "done" ? MARK_DONE : "Snooze"}</span>
      </PhoneSplitButton>
    </>
  )
}
