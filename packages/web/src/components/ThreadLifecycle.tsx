import { memo, useRef, useState, type ReactNode } from "react"
import { Check, Loader2 } from "lucide-react"
import type { CompletionHold, ThreadView } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { showToast, threadSnapshotBySlug } from "../store.ts"
import { threadLifecycleAvailability, completionArchivesImmediately, completionHoldCanSnooze, snoozedUntilActivity } from "../lib/threadLifecycle.ts"
import { markArchived, clearArchived } from "../lib/optimisticArchive.ts"
import { isPinned, settleCompletion } from "../lib/completionPins.ts"
import { HEADER_ICON_CLASS } from "../lib/headerIcon.ts"
import { useRecommendedAction } from "../lib/sendScope.tsx"
import { CompletionHoldBody } from "./CompletionHoldBody.tsx"
import { SnoozeMenu, snoozeMenuState } from "./SnoozeMenu.tsx"
import { Tooltip } from "./Tooltip.tsx"
import { Dialog } from "./ui/Dialog.tsx"
import { sameProps } from "../lib/sameWhileEqual.ts"

// THE WHOLE-THREAD LIFECYCLE VERBS, at the far right of a thread header's action strip: an alarm clock
// that snoozes and a check that marks the thread done. Both headers render it — the queue card's and the
// thread view's (the drawer and /full) — so the two surfaces cannot drift.
//
// They lived in a footer strip under the prompt box until 2026-10-05, beside the context reading and
// the goal. The maintainer gave the thread's two edges one job each: the HEADER manages the thread as a
// whole (what it is, how full its context is, the views onto it, the verbs that park or finish it), and
// the BOTTOM steers the run (what is outstanding, the prompt box, the goal beside send). "Everything
// that's like chat management stuff … goes in the top, and then stuff that relates to the current
// running of the chat and ways to steer it go … in the prompt box at the bottom." So the context reading
// moved up beside "Last active" (ContextMeter), the goal moved into the prompt box's rail
// (RecurringPromptControl), and the footer went.
//
// BARE ICONS in the strip's own 28px squares, not the labelled buttons they replace — "those icons are
// both just incredibly clear what they are" — with their names one hover away like every other header
// icon. A hairline rule holds them apart from the view controls before them; `mx-2.5` puts 20px of ink
// before it and 19.5px after it on a real queue card, the strip's own icon-to-icon rhythm (20–21px;
// clock to check 18.25px), so the rule groups without crowding (scripts/ink-gaps.mjs, dsf 4,
// 2026-10-05). After the Retry PILL the left margin widens (styles.css, `[data-header-pill]`): a
// bordered pill has no dead space, and on `mx-2.5` it sat 12px off the rule against 19.5px on the other
// side. The check is LAST: it is the verb a resting card most often ends on.
//
// A DONE thread states the state instead of offering the verbs (DoneReadout), because there is no
// Reopen — a message reopens it. An unowned thread gets nothing at all: frizz recorded no lifecycle for
// it to vouch for.
export function ThreadLifecycleActions({
  thread,
  onArchived,
  onDismissCancel,
  onSnoozed,
}: {
  thread: ThreadView
  onArchived?: () => void
  // Undo an OPTIMISTIC dismissal (see StateButton): the queue passes this so a card that faded on click
  // can be un-hidden the instant the server declines to complete (needs confirmation, or errors). Absent
  // ⇒ the button stays non-optimistic (the drawer and /full, where there is no queue card to reinstate).
  onDismissCancel?: () => void
  onSnoozed?: () => void
}) {
  const available = threadLifecycleAvailability(thread)
  if (!available.lifecycle) return null
  return (
    // A named group, as the footer this replaced was a named landmark: "Thread lifecycle actions" is
    // how a screen reader finds the verbs at the end of a header full of other icons.
    <span data-thread-lifecycle role="group" aria-label="Thread lifecycle actions" className="flex shrink-0 items-center gap-0.5">
      <span aria-hidden data-lifecycle-rule className="mx-2.5 h-4 w-px shrink-0 bg-border" />
      {available.done ? (
        <DoneReadout />
      ) : (
        <>
          {/* What the menu reads off the clock is worked out here, at every render, and not in its memo. */}
          {available.snooze && <SnoozeMenu thread={thread} {...snoozeMenuState(thread)} onSnoozed={onSnoozed} />}
          <StateButton thread={thread} onArchived={onArchived} onDismissCancel={onDismissCancel} onSnoozed={onSnoozed} iconOnly recommended={thread.lastFence?.kind === "done" && Boolean(thread.signOffFile)} />
        </>
      )}
    </span>
  )
}

// What a completed thread says where its two verbs were. A STATEMENT, not a control: there is
// deliberately no Reopen verb anywhere in frizz — a bump un-archives the thread on its way through
// (server/src/resume.ts un-archives up front on any follow-up), so the prompt box already IS the reopen
// affordance and the tooltip points at it rather than adding a second one.
//
// Same Check + "Done" pairing the sidebar's rail indicator and the ```done fence card use, so one
// vocabulary covers all three surfaces. It takes the header icons' 28px height so completing a thread in
// place swaps the verbs for the readout without moving the header's line.
function DoneReadout() {
  return <LifecycleReadout data-thread-done="" check tooltip="Marked done — send a message to reopen it">Done</LifecycleReadout>
}

// The readout's chrome, shared with a settled sub-agent's (SubAgentSheet), which states how its run
// ended in the slot its stop check stood in, as a thread states Done where its verbs were.
export function LifecycleReadout({
  check = false,
  tooltip,
  children,
  ...data
}: {
  check?: boolean
  tooltip: string
  children: ReactNode
} & { [attribute: `data-${string}`]: string | undefined }) {
  return (
    <Tooltip label={tooltip}>
      <span
        {...data}
        aria-label={tooltip}
        className="flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-muted"
      >
        {check && <Check size={12} />}
        {children}
      </span>
    </Tooltip>
  )
}

// The header's check (ThreadLifecycleActions, `iconOnly`), and also rendered — deliberately redundant —
// as a white primary button at the bottom of the in-chat ```done card (see FenceCard) and as a row in
// the phone's ⋯ sheet. Same completion mutation and live-session confirmation flow; only the chrome
// differs, via `className` or `iconOnly`. There is deliberately NO Reopen state: reopening a thread is done by
// sending it another message, so the button is always "Mark as done".
//
// ON A PINNED THREAD IT ASKS FIRST whether to unpin it too (UnpinAsk), before anything is filed
// (maintainer 2026-11-24), until the answer is "Leave pinned": the thread remembers that for good
// (ThreadView.leavePinned, written by the completion that carried it), and its later Dones keep the pin
// without asking, with "Unpin" on offer in the toast (same day: "after somebody says 'leave pinned,' it
// should remember that forever for that particular thread"). Asking BEFORE the completion keeps the question on the thread it
// is about: the header's check dismisses the pane on success, so a question asked after it would land
// over whatever thread came next. It replaced a split button on the done card (colinhacks/frizz#72)
// whose caret ticked a per-browser choice of what every later Done did to a pin.
//
// IT RENDERS ONLY WHEN WHAT IT DRAWS CHANGES (2026-12-18), as the snooze menu beside it does: a running
// thread's board deltas re-render the header several times a second, and the check took each one with its
// tooltip and two closed dialogs. Of the thread it DRAWS only whether it is parked with no clock (its
// dialog's Snooze until activity, completionHoldCanSnooze). Everything the click decides (whether the
// thread is pinned, whether it can archive at once, its session) is read from the board's newest copy of
// the thread at the click (`current`), never from the copy this last rendered with, which may be several
// deltas old; a thread the board does not hold (a fixture) is read from the prop.
type StateButtonProps = {
  thread: ThreadView
  onArchived?: () => void
  // Undo an optimistic dismissal (queue only). Present ⇒ the click may dismiss the card BEFORE the RPC
  // returns and reinstate it if the server declines; absent ⇒ the button waits for the round-trip.
  onDismissCancel?: () => void
  onSnoozed?: () => void
  // Carries the CORNER as well as the fill, because the surfaces disagree about it: the phone's sheet row
  // is a list row, while the in-card copy takes the tighter card-action radius so it relates to the
  // card's own corner (TranscriptCard's CARD_ACTION_RADIUS). It cannot be hardcoded
  // below and overridden here — two same-specificity Tailwind utilities resolve by stylesheet order,
  // not by string order, so the winner would be arbitrary.
  className?: string
  // The optical nudge for the Check, which is font- AND size-dependent (lib/iconAlign.ts). The in-card
  // copy runs at the shared 11px card-action scale and passes ICON_LABEL_NUDGE. Neither surface should
  // guess on the other's behalf.
  iconClassName?: string
  // The Check's size. 12 in the done card; the phone's ⋯ sheet draws it as a list row, where every row's
  // icon is 19px.
  iconSize?: number
  // THE HEADER'S CHECK: a bare glyph in the action strip's own square (lib/headerIcon.ts), its name in an
  // immediate tooltip like every other header icon. 15px, one size up from the strip's 14: lucide's
  // Check paints only 16 of its 24 units across, so at 14 it read lighter than the clock beside it.
  iconOnly?: boolean
  // THE DONE CARD'S COPY IS THE REST'S RECOMMENDATION: Enter in the empty prompt box presses it
  // (lib/sendScope RecommendedActionHandle). The header's check is the same verb but no recommendation.
  recommended?: boolean
}
export const StateButton = memo(function StateButton({
  thread,
  onArchived,
  onDismissCancel,
  onSnoozed,
  className = "rounded-md border border-border-strong bg-panel-2/60 px-2.5 py-1 text-[12px] text-fg/80 hover:bg-panel-2 hover:text-fg",
  iconClassName = "",
  iconSize = 12,
  iconOnly = false,
  recommended = false,
}: StateButtonProps) {
  const label = "Mark as done"
  const current = (): ThreadView => threadSnapshotBySlug(thread.id) ?? thread
  // Disables the instant it's clicked. On success we DON'T reset it: the card is dissolving, so the
  // button stays disabled (still reading "Mark as done", no spinner) for the whole fade-out rather
  // than flickering back to enabled under the animation. Only a live-session confirmation prompt
  // (re-enables under the dialog) or a failure (re-enables in place) clears it.
  const [pending, setPending] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  // The server's own evidence for declining, held for as long as the dialog is up. Never derived from
  // the board snapshot: the snapshot lags the RPC by up to a poll, and the whole point of this copy is
  // that it describes the exact state the server refused on.
  const [hold, setHold] = useState<CompletionHold | undefined>(undefined)
  // The pin question (UnpinAsk), and its answer, held through the session confirmation that can follow
  // it: undefined until a pinned thread's operator has answered.
  const [unpinAskOpen, setUnpinAskOpen] = useState(false)
  const unpinRef = useRef<boolean | undefined>(undefined)
  // `optimistic`: fade the card NOW (before the RPC) rather than after the round-trip. Only when a
  // reinstate path exists AND the completion is predicted to archive immediately — so the common resting
  // "done" card feels instantaneous, while an executing turn still waits and shows the confirm dialog.
  const complete = (terminateLive: boolean, optimistic: boolean) => {
    const thread = current()
    const unpin = unpinRef.current
    setPending(true)
    if (optimistic) onArchived?.() // start the exit animation immediately
    // Move the SIDEBAR row to Done now, on the same prediction the queue card's fade already runs on —
    // and gated on the prediction rather than on `optimistic`, because the thread drawer's copy of this
    // button has no queue card to dismiss and its rail row was left waiting on the round-trip too.
    // `terminateLive` is the confirmed path: the operator has answered the dialog, so it archives.
    const expectsArchive = terminateLive || completionArchivesImmediately(thread)
    if (expectsArchive) markArchived(thread.id)
    rpc
      .completeThread({ slug: thread.id, sessionId: thread.sessionId ?? "", terminateLive, ...(unpin === false ? { leavePinned: true } : {}) })
      .then((result) => {
        if (result.needsConfirmation) {
          clearArchived(thread.id) // mispredicted: the server wants the dialog, so the row stays put
          // The server wants confirmation after all (an executing/ambiguous turn, or a rare mispredict).
          // Reinstate the optimistically-dismissed card (onDismissCancel cancels its pending unmount too),
          // then open the dialog over it. The server returns needsConfirmation from a cheap liveness/telemetry
          // check BEFORE any worker teardown, so this reply normally lands before the card's exit and the button is
          // still mounted → the dialog opens. If it arrives after the card already unmounted (a slow reply
          // under event-loop contention), the card still reinstates but this setConfirmOpen no-ops on the
          // gone instance — the user simply sees the card return and can click again. Safe either way.
          if (optimistic) onDismissCancel?.()
          setHold(result.hold)
          setConfirmOpen(true)
          setPending(false)
          return
        }
        setConfirmOpen(false)
        // Keeps or lifts the pin as the operator just answered (lib/completionPins.ts).
        settleCompletion("Done", thread, unpin)
        if (!optimistic) onArchived?.() // non-optimistic path dismisses now; optimistic already did
      })
      .catch((error) => {
        clearArchived(thread.id) // …and the rail row back out of Done
        if (optimistic) onDismissCancel?.() // roll the card back into the queue on failure
        showToast(`Couldn’t finish: ${(error as Error).message.slice(0, 80)}`)
        setPending(false)
      })
  }
  const canOptimistic = () => !!onArchived && !!onDismissCancel && completionArchivesImmediately(current())
  // The click: a pinned thread asks about its pin first, and its answer runs the same completion.
  const start = () => {
    unpinRef.current = undefined
    const now = current()
    if (isPinned(now) && !now.leavePinned) setUnpinAskOpen(true)
    else complete(false, canOptimistic())
  }
  const answer = (unpin: boolean) => {
    unpinRef.current = unpin
    setUnpinAskOpen(false)
    complete(false, canOptimistic())
  }
  useRecommendedAction(start, recommended && !pending && !confirmOpen && !unpinAskOpen)
  const canSnooze = completionHoldCanSnooze(hold, thread)
  const snoozeUntilActivity = () => {
    setPending(true)
    rpc
      .snoozeAwaitingBackground({ slug: thread.id, sessionId: current().sessionId ?? "" })
      .then(() => {
        setConfirmOpen(false)
        setPending(false)
        showToast("Snoozed until activity")
        onSnoozed?.()
      })
      .catch((error) => {
        showToast(`Couldn’t snooze: ${(error as Error).message.slice(0, 80)}`)
        setPending(false)
      })
  }
  return (
    <>
      {iconOnly ? (
        <Tooltip label={label}>
          <button
            type="button"
            onClick={start}
            disabled={pending}
            aria-label={label}
            onMouseDown={(event) => event.preventDefault()}
            className={HEADER_ICON_CLASS}
          >
            <Check size={15} strokeWidth={2} />
          </button>
        </Tooltip>
      ) : (
        <button
          type="button"
          // The server owns the execution verdict. A live worker can be resting between turns, in
          // which case Done should immediately stop it and archive the thread.
          onClick={start}
          disabled={pending}
          aria-label={label}
          title={label}
          onMouseDown={(event) => event.preventDefault()}
          className={`flex items-center gap-1 font-medium outline-none transition-colors focus-visible:ring-1 focus-visible:ring-focus-ink-60 disabled:opacity-45 ${className}`}
        >
          <Check size={iconSize} className={iconClassName} />
          {label}
        </button>
      )}
      <Dialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (!pending) setConfirmOpen(open)
        }}
        // A cut-off worker has no session left to end; the question is whether an unfinished thread
        // should be filed as done at all (lib/threadLifecycle.ts completionHoldSummary).
        title={hold?.cutOff ? "Mark an unfinished thread done?" : "End this session?"}
        className="w-[390px] max-w-[92vw]"
        // No Cancel: the × beside the title already closes it (maintainer 2026-11-24). A resting thread whose own sub-agents or shells still run
        // is offered the other real answer, the Snooze menu's "Until activity" park, so it can leave the
        // queue without ending that work. Mark as done stays the default either way: Enter answers the
        // question the title asks, whichever buttons sit beside it.
        footer={
          <>
            {canSnooze && (
              <button
                type="button"
                data-hold-snooze
                disabled={pending}
                onClick={snoozeUntilActivity}
                className="button-outline rounded-md px-3 py-1.5 text-[12px] text-fg/80 outline-none transition-colors hover:bg-panel-2 hover:text-fg disabled:opacity-45"
              >
                Snooze until activity
              </button>
            )}
            <button
              type="button"
              data-dialog-default
              disabled={pending}
              onClick={() => complete(true, false)}
              className="button-outline flex items-center gap-1.5 rounded-md bg-fg px-3 py-1.5 text-[12px] font-medium text-bg outline-none transition-opacity hover:opacity-90 disabled:opacity-45"
            >
              {pending && <Loader2 size={12} className="animate-spin" />}
              Mark as done
            </button>
          </>
        }
      >
        <CompletionHoldBody hold={hold} />
      </Dialog>
      <UnpinAsk open={unpinAskOpen} onOpenChange={setUnpinAskOpen} onAnswer={answer} />
    </>
  )
}, sameProps<StateButtonProps>({
  thread: (a, b) => a.id === b.id && snoozedUntilActivity(a) === snoozedUntilActivity(b),
  onArchived: Object.is,
  onDismissCancel: Object.is,
  onSnoozed: Object.is,
  className: Object.is,
  iconClassName: Object.is,
  iconSize: Object.is,
  iconOnly: Object.is,
  recommended: Object.is,
}))

// THE PIN QUESTION a pinned thread's Done asks first (StateButton). The title is the whole question, so
// it draws no body. Either answer marks the thread done; Escape and the × mark nothing done, so closing
// it is never a silent "leave pinned". No Cancel button: the × beside the title is that verb already.
// Unpin, the yes to the question asked, is the dialog's default: the focus starts there and Enter
// answers it. So it wears no focus ring, like Mark as done's: a ring on the button that always opens
// focused is a second border round the white one.
function UnpinAsk({ open, onOpenChange, onAnswer }: { open: boolean; onOpenChange: (open: boolean) => void; onAnswer: (unpin: boolean) => void }) {
  const button = "button-outline rounded-md px-3 py-1.5 text-[12px] outline-none"
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Unpin this thread too?"
      className="w-[340px] max-w-[92vw]"
      footer={
        <>
          <button type="button" data-unpin-ask="keep" onClick={() => onAnswer(false)} className={`${button} text-fg/80 transition-colors hover:bg-panel-2 hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60`}>
            Leave pinned
          </button>
          <button type="button" data-dialog-default data-unpin-ask="unpin" onClick={() => onAnswer(true)} className={`${button} bg-fg font-medium text-bg transition-opacity hover:opacity-90`}>
            Unpin
          </button>
        </>
      }
    />
  )
}

