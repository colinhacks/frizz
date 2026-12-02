import type { TranscriptMessage } from "@frizz/shared"
import { isAnswersMessage } from "./answersMessage.ts"

// Rendering-only text choice. The server keeps a generated prompt's full `text` for transcript logic
// and supplies `displayText` only when an exact presentation boundary was validated.
export function messagePresentationText(message: Pick<TranscriptMessage, "text" | "displayText">): string {
  return message.displayText ?? message.text
}

// The CURRENT ASK: the most recent user turn the HUMAN is actually waiting on an answer to. It
// supplies the retry text after a provider fault, so "who wrote it" decides it — not the `user` role,
// which the transcript also uses for machine-written turns.
//
// Excluded: a QUEUED/optimistic follow-up (it has not landed yet), a SUB-AGENT's upward report
// (`peerFrom`), a coordinator/peer instruction delivered into a CHILD (`agentInstruction`), and another
// thread messaging this one (`sessionPeer`). None is
// an ask or anything to retry; a fault retry would resend another agent's words as the human's.
// -1 when the transcript holds no human turn yet.
export function lastAskIndex(messages: readonly Pick<TranscriptMessage, "role" | "queued" | "peerFrom" | "agentInstruction" | "sessionPeer">[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === "user" && !m.queued && !m.peerFrom && !m.agentInstruction && !m.sessionPeer) return i
  }
  return -1
}

export type HumanTurnLike = { role: string; kind?: string; boundary?: string } &
  Partial<Pick<TranscriptMessage, "text" | "displayText" | "queued" | "wake" | "peerFrom" | "agentInstruction" | "sessionPeer">>

/** A durable human lifecycle action spliced into the transcript (Snooze or Mark as done). */
export function isHumanInteraction(m: HumanTurnLike): boolean {
  return m.kind === "event" && m.boundary === "human"
}

// THE MOST RECENT INTERACTION — the last turn the human themself put into the thread. The QUEUE CARD
// opens here, so it is stricter than the ask above: the card does not merely quote this message, it
// starts at it, and everything before it is history the drawer holds.
//
// Anything frizz composed is therefore out, not just anything frizz delivered. A `wake` user record is
// frizz writing as the user — the Goal delivery, the sign-off reminder, a watcher wake — and cutting
// there opened the card on frizz's own boilerplate with the human's task hidden above it (maintainer
// 2026-08-12: "queue cards STILL need to go all the way back to the last user message. that's important
// context that needs to be surfaced"). A `peerFrom` record is a SUB-AGENT reporting up, which is the
// same defect with a different writer. An `agentInstruction` is a coordinator/peer speaking into a
// CHILD, not the operator speaking here, and a `sessionPeer` is another thread messaging this one. A QUEUED send has not been delivered, so nothing after it is a
// reply to it.
//
// …EXCEPT THE ONE TURN FRIZZ DELIVERS THAT THE HUMAN WROTE: the answer to a REGISTERED question
// (`frizzctl ask`). It rides in as a scheduler wake because the human may have answered while the
// worker's process was down — so `wake` alone cannot decide the writer, and isAnswersMessage is the
// same tell the chat already draws it by. Answering is a steer like any other; walking past it back to
// the ask before it made the card repaint the whole already-answered iteration under the human's
// original message, twice over (maintainer 2026-08-31: "the cue card should only go back to the most
// recent user interaction").
//
// SNOOZE AND MARK AS DONE COUNT TOO (2026-12-01): when the human snoozes or marks a thread done and
// later activity lands after it (a wake, a peer steer, a new turn), that action is the boundary the new
// stretch begins at. A trailing Snooze / Mark as done with nothing after it yet is skipped here so a
// timed snooze that expires with no new work — or a Done thread reopened to re-read — still lands on
// the stretch before it instead of hiding the sign-off above an empty tail.
//
// 0 — the whole loaded transcript — when the human has written nothing in it yet.
export function lastHumanTurnIndex(messages: readonly HumanTurnLike[]): number {
  let seenActivity = false
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (isHumanInteraction(m)) {
      if (seenActivity) return i
      continue
    }
    if (isHumanTurn(m)) return i
    if (!m.queued) seenActivity = true
  }
  return 0
}

/** Did the human put this turn or lifecycle action into the thread — the rule above, for one message?
 *  lib/stretchFolds and lib/questionShadow read it too: stretches split at every human interaction
 *  (typed message, question answer, Snooze, Mark as done), and a later fence naming an open question
 *  moves its card only past one of these. */
export function isHumanTurn(m: HumanTurnLike): boolean {
  if (isHumanInteraction(m)) return true
  if (m.role !== "user" || m.kind === "event" || m.kind === "reasoning") return false
  if (m.queued || m.peerFrom || m.agentInstruction || m.sessionPeer) return false
  return !m.wake || (m.text !== undefined && isAnswersMessage({ ...m, text: m.text }))
}
