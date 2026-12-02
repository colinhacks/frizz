import { createContext, useContext } from "react"
import type { InteractionRecord } from "@frizz/shared"
import { interactionQuestions } from "./interactionQuestion.ts"
import { canonicalInteractionDecisions, interactionDeliveryPresentation, type CanonicalInteractionDecision } from "./typedInteractions.ts"

// ON A PHONE AN APPROVAL IS ANSWERED FROM THE BOTTOM BAR, the way a registered question is (PhoneQuestionCards).
// The card in the transcript was the only control: 31px buttons with 11px labels in the middle of the
// screen, which scroll away with the transcript, while the bar under the thumb said nothing about the
// request the turn was blocked on (2026-12-02). So on the phone thread page the card is for reading, the bar
// carries Deny and the one-off approval as 42px pills, and every other choice is a row in a sheet.
//
// Only an AUTHORIZATION request moves: a command, file or permission approval whose choices take no
// values. A form, a URL elicitation or a secret keeps its own card and its own buttons, because its
// answer is typed into that card.

const APPROVAL_KINDS = new Set(["command-approval", "file-approval", "permission-approval"])

/** The requests the phone's bar and sheet answer, oldest first: the order the turn met them in. */
export function phoneApprovalRecords(records: readonly InteractionRecord[]): InteractionRecord[] {
  return records
    .filter((record) =>
      record.lifecycle === "pending" &&
      APPROVAL_KINDS.has(record.payload.kind) &&
      interactionQuestions(record) === null &&
      phoneApprovalDecisions(record).length > 0,
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
}

/** What the bar can act on now: the oldest request still waiting for an answer. One that is already
 *  sending, or waiting on a reconnect, is not answerable, so the bar moves past it. */
export function phoneApprovalForBar(records: readonly InteractionRecord[]): InteractionRecord | undefined {
  return records.find((record) => interactionDeliveryPresentation(record.delivery?.effect).actionsEnabled)
}

/** The choices this request offers, in the order the card lists them. */
export function phoneApprovalDecisions(record: InteractionRecord): CanonicalInteractionDecision[] {
  return canonicalInteractionDecisions(record).filter((decision) => !decision.requiresValues)
}

/** The bar's two pills: the denial, and the approval that covers this request alone. Anything else, a
 *  persistent approval above all, is only in the sheet, where it can say what it allows. `more` is true
 *  when the sheet holds a choice the bar does not. */
export function phoneApprovalBarChoices(decisions: readonly CanonicalInteractionDecision[]): {
  deny?: CanonicalInteractionDecision
  allow?: CanonicalInteractionDecision
  more: boolean
} {
  const allow = decisions.find((decision) => decision.semantic === "approve" && !decision.durable)
  const deny = decisions.find((decision) => decision.semantic === "deny" || decision.semantic === "decline")
  const shown = [allow, deny].filter(Boolean).length
  return { allow, deny, more: decisions.length > shown }
}

export interface PhoneApprovals {
  /** 1-based place of this request among the ones the bar steps through, and how many there are. */
  positionOf: (id: string) => { index: number; count: number } | undefined
  /** Open the choices sheet at this request. */
  open: (id: string) => void
}

// PROVIDED, NOT DETECTED, as PhoneQuestionsContext is: the phone thread page (ChatView with `phone`) sets
// it, and a card reads it. Measuring the width inside the card would also hand the bar's job to the
// full-screen page on a narrow window, which keeps its own prompt box and no such bar.
export const PhoneApprovalsContext = createContext<PhoneApprovals | null>(null)

export function usePhoneApprovals(): PhoneApprovals | null {
  return useContext(PhoneApprovalsContext)
}
