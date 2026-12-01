import { useContext, type ReactElement } from "react"
import { ArrowUp, Pencil } from "lucide-react"
import { useBackDismiss } from "../lib/backDismiss.ts"
import { pressSendNow, sendNowStep, useDeliverQueuedNowSupported, useThreadCanSteer } from "../lib/deliverQueuedNow.ts"
import { QueuedRunContext } from "../lib/threadContexts.ts"
import { MobileBottomSheet } from "./MobileBottomSheet.tsx"

// A QUEUED MESSAGE, TAPPED (2026-12-01). With a mouse, a click on a queued bubble takes it back into the
// prompt box at once, and its hover lift says beforehand that it will. A finger has no hover to warn it,
// and a tap on a bubble while scrolling the tail took the message back by accident. So on a touch screen
// the tap asks first: take it back to edit, or send the queue now — the same two things the bubble and
// the Send now under the queue offer, with nothing new behind either.
//
// Send now here is the queue's, as the button under it is (ChatView QueuedSendNow): it hands the agent the
// next held message, which is this one only when it is first in line. It is offered only where that
// button is, so the sheet never offers a send the thread cannot make.
//
// MOUNTED MEANS OPEN, as every phone sheet: the caller renders it while it wants it and drops it in
// `onClose`, and it takes a history entry so a phone's Back closes it before the thread (lib/backDismiss).
export function QueuedMessageSheet({ slug, text, onTakeBack, onClose }: {
  slug: string
  /** The message's words, quoted at the sheet's top so it is plain which bubble was tapped. */
  text: string
  onTakeBack: () => void
  onClose: () => void
}): ReactElement {
  const dismiss = useBackDismiss(onClose)
  const run = useContext(QueuedRunContext)
  const interruptible = useDeliverQueuedNowSupported(slug)
  const steerable = useThreadCanSteer(slug)
  const step = run ? sendNowStep(run, interruptible, steerable) : null
  return (
    <MobileBottomSheet title="Queued message" onRequestClose={() => dismiss()} dataAttr="data-queued-message-sheet" scrollKey="queued-message">
      <p className="mx-[18px] mb-2 mt-1 line-clamp-3 whitespace-pre-wrap text-center text-[13.5px] leading-[19px] text-muted">
        “{text.trim()}”
      </p>
      {step && run && (
        <button type="button" data-queued-action="send-now" onClick={() => dismiss(() => pressSendNow(slug, run))} className={ROW_CLASS}>
          <ArrowUp size={19} aria-hidden className="shrink-0 text-muted" />
          Send now
        </button>
      )}
      <button type="button" data-queued-action="take-back" onClick={() => dismiss(onTakeBack)} className={ROW_CLASS}>
        <Pencil size={19} aria-hidden className="shrink-0 text-muted" />
        Take back to edit
      </button>
    </MobileBottomSheet>
  )
}

// The ⋯ sheet's rows (MobileThreadActionsSheet): 50px tall, an 18px inset, a 19px muted icon.
const ROW_CLASS = "flex min-h-[50px] w-full items-center gap-[14px] px-[18px] text-left text-[15.5px] leading-[21px] text-fg outline-none transition-colors active:bg-hover focus-visible:bg-hover"
