import { createContext, useContext } from "react"
import type { InteractionRecord } from "@frizz/shared"
import { interactionQuestions } from "./interactionQuestion.ts"
import { canonicalInteractionDecisions, interactionDeliveryPresentation, type CanonicalInteractionDecision } from "./typedInteractions.ts"
import { fileOperationLabel } from "../components/ApprovalDetails.ts"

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

/** WHAT THE BAR SAYS IT IS ANSWERING, in one line: the tool or operation, and the command or path itself.
 *  The bar answers the OLDEST request, which need not be the card on screen: with three waiting and the
 *  transcript at the newest, "Grant for turn" under "Approve Write?" granted the Bash command scrolled away
 *  above it, both offering the same two labels (2026-12-02, review of colinhacks/frizz#160). So the bar
 *  names its target, and its sheet shows the whole request. */
export function phoneApprovalSubject(record: InteractionRecord): { label: string; subject: string } {
  const payload = record.payload
  const firstLine = (text: string | undefined) => text?.split("\n").map((line) => line.trim()).find(Boolean)
  // Not `command.summary`: each backend fills it differently (ACP and OpenCode with the command itself, Codex
  // with a sentence), so the label is the card's own heading for the kind.
  if (payload.kind === "command-approval") {
    return { label: "Command", subject: firstLine(payload.command.preview) ?? payload.command.summary }
  }
  if (payload.kind === "file-approval") return { label: fileOperationLabel(payload.operation), subject: payload.pathLabel }
  if (payload.kind === "permission-approval") {
    return { label: payload.permission, subject: firstLine(payload.preview) ?? payload.resourceLabel ?? firstLine(payload.message) ?? payload.title }
  }
  return { label: "", subject: payload.title }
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
