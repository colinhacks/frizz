import { useEffect, useState } from "react"
import { ChevronUp, Keyboard } from "lucide-react"
import type { InteractionRecord } from "@frizz/shared"
import { useBackDismiss } from "../lib/backDismiss.ts"
import { phoneApprovalBarChoices, phoneApprovalDecisions } from "../lib/phoneApprovals.ts"
import type { CanonicalInteractionDecision } from "../lib/typedInteractions.ts"
import { useInteractionResponder } from "./InteractionCards.tsx"
import { MobileBottomSheet, SHEET_BUTTON, SHEET_BUTTON_QUIET, SHEET_BUTTON_SOLID, SheetKeyboardFooter } from "./MobileBottomSheet.tsx"
import { Mark, ROW } from "./RegisteredAnswerSheet.tsx"

// THE PHONE'S APPROVALS (lib/phoneApprovals has the why): the bottom bar answers the oldest waiting
// request with two pills, and a sheet lists every choice it offers. Both send through the card's own
// useInteractionResponder, so a tap here is exactly the card's click: the same idempotent response, the
// same turn release, the same recovery when a response is lost.

// The bar's pills: the 42px of the bar's Answer (PhoneQuestionCards), at its 15px.
const PILL = "flex h-[42px] shrink-0 items-center justify-center rounded-full px-4 text-[15px] font-semibold outline-none disabled:opacity-40"
const ROUND = "flex size-[42px] shrink-0 items-center justify-center rounded-full border border-border-strong bg-panel text-fg active:bg-hover"

/** THE BOTTOM BAR'S APPROVAL STATE: [keyboard] [Deny] [the one-off approval] [more]. Rendered through
 *  ThreadComposerBox's `phoneBarOverride`, like PhoneAnswerBar, so the keyboard button switches the bar
 *  back to the prompt for a reply instead. Keyed by the request it answers, so the next one starts clean. */
export function PhoneApprovalBar({ record, siblings, onMore, onReply }: {
  record: InteractionRecord
  siblings: readonly InteractionRecord[]
  onMore: () => void
  onReply?: () => void
}) {
  const respond = useInteractionResponder(record, siblings)
  const { deny, allow, more } = phoneApprovalBarChoices(phoneApprovalDecisions(record))
  const busy = respond.pending || respond.responseAccepted
  const label = (decision: CanonicalInteractionDecision) => (respond.pendingDecisionId === decision.id ? "Sending…" : decision.label)
  return (
    <div data-phone-approval-bar={record.id} className="flex min-w-0 flex-1 flex-col gap-2">
      {respond.error && <div role="alert" className="break-words px-1 text-[13px] leading-snug text-danger-soft">{respond.error}</div>}
      <div className="flex min-w-0 items-center gap-2">
        {onReply && (
          <button type="button" onClick={onReply} aria-label="Write a reply instead" title="Write a reply instead" className={ROUND}>
            <Keyboard aria-hidden size={19} strokeWidth={1.8} />
          </button>
        )}
        {deny && (
          <button
            type="button"
            data-interaction-decision={deny.id}
            disabled={busy}
            onClick={() => respond.submitDecision(deny)}
            className={`${PILL} border border-danger/40 bg-danger-fill/[0.08] text-danger-faint active:bg-danger-fill/15`}
          >
            {label(deny)}
          </button>
        )}
        {allow ? (
          <button
            type="button"
            data-interaction-decision={allow.id}
            disabled={busy}
            onClick={() => respond.submitDecision(allow)}
            className={`${PILL} min-w-0 flex-1 bg-fg text-bg active:opacity-90`}
          >
            <span className="truncate">{label(allow)}</span>
          </button>
        ) : (
          // No one-off approval to offer (a request whose only approval persists): the wide pill opens the
          // sheet, where a persistent choice says what it allows before it can be picked.
          <button type="button" disabled={busy} onClick={onMore} className={`${PILL} min-w-0 flex-1 bg-fg text-bg active:opacity-90`}>
            See choices
          </button>
        )}
        {more && allow && (
          <button type="button" data-phone-approval-more disabled={busy} onClick={onMore} aria-label="More choices" title="More choices" className={`${ROUND} disabled:opacity-40`}>
            <ChevronUp aria-hidden size={19} strokeWidth={1.8} />
          </button>
        )}
      </div>
    </div>
  )
}

/** EVERY CHOICE A REQUEST OFFERS, one 56px row each with what it allows, and one verb that sends the
 *  picked one. A persistent approval asks for the same acknowledgement the card asks for, as a row of its
 *  own rather than an 11px checkbox. MOUNTED MEANS OPEN, with its own history entry (lib/backDismiss), so
 *  a phone's Back closes the sheet and not the thread under it. `record` undefined means the request left
 *  the list (answered elsewhere, expired): the sheet goes. */
export function PhoneApprovalSheet({ record, siblings, onClose }: {
  record: InteractionRecord | undefined
  siblings: readonly InteractionRecord[]
  onClose: () => void
}) {
  const dismiss = useBackDismiss(onClose)
  useEffect(() => {
    if (!record) dismiss()
  }, [record, dismiss])
  if (!record) return null
  return <ApprovalSheetBody key={record.id} record={record} siblings={siblings} onDone={() => dismiss()} />
}

function ApprovalSheetBody({ record, siblings, onDone }: { record: InteractionRecord; siblings: readonly InteractionRecord[]; onDone: () => void }) {
  const respond = useInteractionResponder(record, siblings)
  const decisions = phoneApprovalDecisions(record)
  const [pickedId, setPickedId] = useState(() => (phoneApprovalBarChoices(decisions).allow ?? decisions[0])?.id)
  const [acknowledged, setAcknowledged] = useState(false)
  const picked = decisions.find((decision) => decision.id === pickedId)
  const accepted = respond.responseAccepted
  useEffect(() => {
    if (accepted) onDone()
  }, [accepted, onDone])
  const blocked = !respond.delivery.actionsEnabled
  const ready = picked !== undefined && !blocked && !respond.pending && (!picked.durable || acknowledged)
  return (
    <MobileBottomSheet
      title={record.payload.title}
      onRequestClose={onDone}
      dataAttr="data-approval-sheet"
      scrollKey={record.id}
      footer={
        <SheetKeyboardFooter>
          <button type="button" onClick={onDone} className={`${SHEET_BUTTON} ${SHEET_BUTTON_QUIET}`}>Cancel</button>
          <button
            type="button"
            data-approval-sheet-send
            disabled={!ready}
            // The acknowledgement row IS the card's confirmation, so the decision goes out confirmed.
            onClick={() => picked && respond.submitDecision(picked, true)}
            className={`${SHEET_BUTTON} ${SHEET_BUTTON_SOLID} min-w-0 flex-1 px-4 disabled:opacity-40`}
          >
            <span className="truncate">{respond.pending ? "Sending…" : picked?.label ?? "Choose"}</span>
          </button>
        </SheetKeyboardFooter>
      }
    >
      <div className="px-[18px] pb-3 text-[16px] font-semibold leading-snug text-fg">{record.payload.title}</div>
      <div role="radiogroup" aria-label="Choices">
        {decisions.map((decision) => {
          const on = decision.id === pickedId
          return (
            <button
              key={decision.id}
              type="button"
              role="radio"
              aria-checked={on}
              data-approval-choice={decision.id}
              onClick={() => {
                setPickedId(decision.id)
                setAcknowledged(false)
              }}
              className={`${ROW} min-h-14 text-left`}
            >
              <Mark multi={false} on={on} />
              <span className="min-w-0 flex-1">
                <span className={`block text-[15.5px] font-medium leading-[21px] ${decision.tone === "danger" ? "text-danger-faint" : "text-fg"}`}>{decision.label}</span>
                <span className="mt-px block text-[13px] leading-[18px] text-muted">{decision.scope}</span>
              </span>
            </button>
          )
        })}
      </div>
      {picked?.durable && (
        <label data-approval-acknowledge className="mx-[18px] mt-3 flex min-h-11 cursor-pointer items-start gap-3 rounded-[12px] border border-attention/45 bg-attention-fill/[0.08] px-3.5 py-3">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(event) => setAcknowledged(event.target.checked)}
            className="mt-[1px] size-[18px] shrink-0 accent-[var(--color-accent)]"
          />
          <span className="text-[14px] leading-[20px] text-attention-soft">I understand this may authorize later matching actions in this session.</span>
        </label>
      )}
      {(respond.error || respond.delivery.status) && (
        <div role={respond.error ? "alert" : "status"} className={`mx-[18px] mt-3 break-words text-[13px] leading-snug ${respond.error ? "text-danger-soft" : "text-muted"}`}>
          {respond.error ?? respond.delivery.status}
        </div>
      )}
    </MobileBottomSheet>
  )
}
