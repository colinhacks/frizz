import type { ReactElement } from "react"
import { flushSync } from "react-dom"
import { Pencil } from "lucide-react"
import { useBackDismiss } from "../lib/backDismiss.ts"
import { MobileBottomSheet } from "./MobileBottomSheet.tsx"

// A QUEUED MESSAGE, TAPPED (2026-12-01). With a mouse, a click on a queued bubble takes it back into the
// prompt box at once, and its hover lift says beforehand that it will (ChatView QueuedSendNow's header has
// the maintainer's call). A finger has no hover to say so, so on a touch screen the tap asks first: the
// sheet quotes the message and offers the one thing the click would have done.
//
// No Send now here. Send now is the queue's, not a message's: it hands the agent the next held message,
// which is the tapped one only when it is first in line, so beside a quoted message it would read as
// "send this one". The queue's own Send now stands under the bubbles.
//
// MOUNTED MEANS OPEN, as every phone sheet: the caller renders it while it wants it and drops it in
// `onClose`, and it takes a history entry so a phone's Back closes it before the thread (lib/backDismiss).
//
// TAKE BACK CLOSES THE SHEET ITSELF, NOT THROUGH BACK. The take-back focuses the prompt box, and iOS
// raises the keyboard only for a focus made inside the tap (lib/focusInTap.ts). `dismiss(then)` runs
// `then` after the history pop, a task later, so the box took the caret with the keyboard down. So the
// row unmounts the sheet at once (flushSync), which lets go of its focus trap, and takes the message back
// in the same tap. The sheet's history entry still comes off: useBackDismiss pops it on unmount.
export function QueuedMessageSheet({ text, onTakeBack, onClose }: {
  /** The message's words, quoted at the sheet's top so it is plain which bubble was tapped. */
  text: string
  onTakeBack: () => void
  onClose: () => void
}): ReactElement {
  const dismiss = useBackDismiss(onClose)
  return (
    <MobileBottomSheet title="Queued message" onRequestClose={() => dismiss()} dataAttr="data-queued-message-sheet" scrollKey="queued-message">
      <p className="mx-[18px] mb-2 mt-1 line-clamp-3 whitespace-pre-wrap text-center text-[13.5px] leading-[19px] text-muted">
        “{text.trim()}”
      </p>
      <button type="button" data-queued-action="take-back" onClick={() => {
          flushSync(onClose)
          onTakeBack()
        }} className={ROW_CLASS}>
        <Pencil size={19} aria-hidden className="shrink-0 text-muted" />
        Take back to edit
      </button>
    </MobileBottomSheet>
  )
}

// The ⋯ sheet's rows (MobileThreadActionsSheet): 50px tall, an 18px inset, a 19px muted icon.
const ROW_CLASS = "flex min-h-[50px] w-full items-center gap-[14px] px-[18px] text-left text-[15.5px] leading-[21px] text-fg outline-none transition-colors active:bg-hover focus-visible:bg-hover"
