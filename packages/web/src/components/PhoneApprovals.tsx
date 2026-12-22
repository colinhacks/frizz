import { useEffect, useState, type MouseEvent } from "react"
import { ChevronUp, Keyboard, ShieldCheck } from "lucide-react"
import type { InteractionRecord } from "@frizz/shared"
import { useBackDismiss } from "../lib/backDismiss.ts"
import { phoneApprovalBarChoices, phoneApprovalDecisions, phoneApprovalSubject } from "../lib/phoneApprovals.ts"
import { useSteadyPress } from "../lib/steadyPress.ts"
import { ApprovalDetails, type ApprovalPayload } from "./ApprovalDetails.ts"
import type { CanonicalInteractionDecision } from "../lib/typedInteractions.ts"
import { useInteractionResponder } from "./InteractionCards.tsx"
import { MobileBottomSheet, SHEET_BUTTON, SHEET_BUTTON_QUIET, SHEET_BUTTON_SOLID, SheetKeyboardFooter } from "./MobileBottomSheet.tsx"
import { Mark, ROW } from "./RegisteredAnswerSheet.tsx"

// THE PHONE'S APPROVALS (lib/phoneApprovals has the why): the bottom bar answers the oldest waiting
// request with two pills, and a sheet lists every choice it offers. Both send through the card's own
// useInteractionResponder, so a tap here is exactly the card's click: the same idempotent response, the
// same turn release, the same recovery when a response is lost.

// The bar's pills: the 42px of the bar's Answer (PhoneQuestionCards), at its 15px.
const PILL = "flex h-[42px] shrink-0 items-center justify-center rounded-full px-4 text-[15px] font-semibold outline-none transition-opacity duration-150 disabled:opacity-40"
const ROUND = "flex size-[42px] shrink-0 items-center justify-center rounded-full border border-border-strong bg-panel text-fg active:bg-hover"

/** THE BOTTOM BAR'S APPROVAL STATE: [keyboard] [Deny] [the one-off approval] [more]. Rendered through
 *  ThreadComposerBox's `phoneBarOverride`, like PhoneAnswerBar, so the keyboard button switches the bar
 *  back to the prompt for a reply instead. Keyed by the request it answers, so the next one starts clean. */
export function PhoneApprovalBar({ record, siblings, position, onMore, onReply }: {
  record: InteractionRecord
  siblings: readonly InteractionRecord[]
  // Its place among the waiting requests, when there is more than one.
  position?: { index: number; count: number }
  onMore: () => void
  onReply?: () => void
}) {
  const respond = useInteractionResponder(record, siblings)
  const { deny, allow, more } = phoneApprovalBarChoices(phoneApprovalDecisions(record))
  const { label: subjectLabel, subject } = phoneApprovalSubject(record)
  // The pills act on whichever request is oldest, which changes with nobody touching them (lib/steadyPress).
  const steady = useSteadyPress(record.id)
  const busy = respond.pending || respond.responseAccepted
  const label = (decision: CanonicalInteractionDecision) => (respond.pendingDecisionId === decision.id ? "Sending…" : decision.label)
  const send = (decision: CanonicalInteractionDecision) => (event: MouseEvent) => {
    if (steady.counts(event)) respond.submitDecision(decision)
  }
  return (
    <div data-phone-approval-bar={record.id} data-armed={steady.armed ? "" : undefined} className="flex min-w-0 flex-1 flex-col gap-1.5">
      {respond.error && <div role="alert" className="break-words px-1 text-[13px] leading-snug text-danger-soft">{respond.error}</div>}
      {/* What the pills answer: the oldest request is not always the card on screen. A tap opens the sheet. */}
      <button
        type="button"
        data-phone-approval-subject
        onClick={onMore}
        className="flex min-h-7 min-w-0 items-center gap-2 rounded-md px-1 text-left text-[13px] leading-[18px] outline-none active:bg-hover"
      >
        {/* +0.38px onto the label's cap band (sans 13px, ink-align, dark and light, 2026-12-02). */}
        <ShieldCheck aria-hidden size={14} strokeWidth={2} className="shrink-0 translate-y-[0.375px] text-accent" />
        {/* A tool id can be long (an MCP tool, a capability list): it gives way to the subject, never the reverse. */}
        {subjectLabel && <span className="min-w-0 max-w-[35%] shrink truncate text-muted">{subjectLabel}</span>}
        <span className="min-w-0 flex-1 truncate font-mono-keep text-[12.5px] text-fg">{subject}</span>
        {position && position.count > 1 && <span className="shrink-0 tabular-nums text-muted">{position.index} of {position.count}</span>}
      </button>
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
            disabled={busy || !steady.armed}
            onClick={send(deny)}
            className={`${PILL} border border-danger/40 bg-danger-fill/[0.08] text-danger-faint active:bg-danger-fill/15`}
          >
            {label(deny)}
          </button>
        )}
        {allow ? (
          <button
            type="button"
            data-interaction-decision={allow.id}
            disabled={busy || !steady.armed}
            onClick={send(allow)}
            className={`${PILL} min-w-0 flex-1 bg-primary text-primary-fg active:opacity-90`}
          >
            <span className="truncate">{label(allow)}</span>
          </button>
        ) : (
          // No one-off approval to offer (a request whose only approval persists): the wide pill opens the
          // sheet, where a persistent choice says what it allows before it can be picked.
          <button type="button" disabled={busy} onClick={onMore} className={`${PILL} min-w-0 flex-1 bg-primary text-primary-fg active:opacity-90`}>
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
  // Its request is fixed, but the sheet itself rises under a finger: the second tap of a double tap on the
  // bar's ⌃ lands where this Send now is.
  const steady = useSteadyPress(record.id)
  const blocked = !respond.delivery.actionsEnabled
  const ready = picked !== undefined && !blocked && !respond.pending && steady.armed && (!picked.durable || acknowledged)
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
            onClick={(event) => picked && steady.counts(event) && respond.submitDecision(picked, true)}
            className={`${SHEET_BUTTON} ${SHEET_BUTTON_SOLID} min-w-0 flex-1 px-4 disabled:opacity-40`}
          >
            <span className="truncate">{respond.pending ? "Sending…" : picked?.label ?? "Choose"}</span>
          </button>
        </SheetKeyboardFooter>
      }
    >
      <div className="px-[18px] pb-3 text-[16px] font-semibold leading-snug text-fg">{record.payload.title}</div>
      {/* The request itself, as its card shows it: the sheet opens from the bar too, with the card scrolled
          away, and "Approve for session" is decided here. */}
      <div data-approval-sheet-request className="min-w-0 px-[18px] pb-4">
        {"message" in record.payload && record.payload.message && (
          // One request per mount: the body is keyed on it (PhoneApprovalSheet).
          <div data-scroll-view="one" className="mb-2.5 max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-[14px] leading-relaxed text-fg/80">{record.payload.message}</div>
        )}
        <ApprovalDetails payload={record.payload as ApprovalPayload} large />
      </div>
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
