// THE RESTING CARD ALREADY SAYS IT (2026-11-12). An earlier ```awaiting fence whose card the live one at
// the tail restates draws nothing.
//
// Two rules keep an earlier fence's card on screen after the thread has moved past it: a fence that handed
// the human steps keeps its card as the record of them, and the newest sign-off keeps its card while later
// quiet rounds pass (ChatView renderText). Neither asked what the RESTING card at the tail was drawing.
// A worker woken by something that changes nothing often rests by pasting its last fence back, and the
// thread then drew the same to-do card twice, one above the fold of the round between them and one below
// it (maintainer 2026-11-12, of a pullfrog-app thread: "it just shows the same question back-to-back with
// one tool call in between"). The to-do list is one list per thread, so the two cards even ticked
// together.
//
// The resting card is the one kept: it carries the thread's live controls (the Snooze, the steps' verbs).
// An earlier fence goes when the resting fence lists every one of its steps, which is the to-do list the
// earlier card was there to show (the more common restatement keeps the steps and rewords the rest: 118
// of 231 consecutive steps fences in one stretch over 12 days, against 39 verbatim), or, for a fence with
// no steps, when the two say the same thing: the same title and the same prose.
//
// Only since the human last came in. Before that, an earlier card answers an earlier message, and a step
// handed again later is a second attempt, not a copy.

import { awaitingFenceTitle, awaitingSteps, type AwaitingHint, type ThreadView } from "@frizz/shared"
import { showsRestingCard } from "../components/AwaitingBackgroundCard.tsx"
import { restingCardWins } from "../components/runtimeStatusRung.ts"
import { awaitingDefersToQuestions, awaitingProseBlock } from "./awaitingPresentation.ts"
import { splitFenceBlocks } from "./fenceBlocks.ts"
import { isHumanTurn, type HumanTurnLike } from "./messagePresentation.ts"

export interface FenceLike {
  body: string
  hints: readonly AwaitingHint[]
}

const fold = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim()

/** Does the resting card say everything `earlier`'s card said? */
export function restatesFence(resting: FenceLike, earlier: FenceLike): boolean {
  const steps = awaitingSteps(earlier.hints)
  const restingSteps = awaitingSteps(resting.hints)
  if (steps.length > 0) {
    const listed = new Set(restingSteps.map(fold))
    return steps.every((step) => listed.has(fold(step)))
  }
  if (restingSteps.length > 0) return false
  const title = fold(awaitingFenceTitle(earlier.hints))
  const prose = fold(awaitingProseBlock(earlier.body))
  if (!title && !prose) return false
  return title === fold(awaitingFenceTitle(resting.hints)) && prose === fold(awaitingProseBlock(resting.body))
}

/** The messages before `cut` (the newest agent message, whose fence the resting card draws already) and
 *  since the human last came in, whose ```awaiting fences the resting card restates, every one. Empty with
 *  no resting fence. */
export function restatedByRestingCard(
  messages: readonly (HumanTurnLike & { text: string })[],
  cut: number,
  resting: FenceLike | undefined,
): ReadonlySet<number> {
  const out = new Set<number>()
  if (!resting) return out
  for (let i = Math.min(cut, messages.length) - 1; i >= 0; i--) {
    const m = messages[i]
    if (isHumanTurn(m)) break
    if (m.role !== "assistant" || m.kind || !m.text.includes("```awaiting")) continue
    const fences = splitFenceBlocks(m.text).filter((s) => s.kind === "fence" && s.fenceKind === "awaiting")
    if (fences.length > 0 && fences.every((f) => f.kind === "fence" && restatesFence(resting, f))) out.add(i)
  }
  return out
}

// …AND A RE-REST ON THE TITLE ALONE CARRIES THE HANDOFF IT STANDS ON (2026-12-02). A worker that signs off
// `needs_input` with a title and a body under `---`, and is then woken by a PR watch with nothing new ("CI
// passed"), rests again as its contract asks: the same fence, title and all, with no body. The server reads
// that rest as the fence alone and leaves the sign-off before it standing (server sign-offs.ts), so the
// sign-off keeps its card (ChatView renderText, `keptSignOff: "newest"`), and the resting card at the tail
// drew the same title a second time under the one wake between them: two full awaiting cards for one wait,
// which on a phone reads as a plain duplicate. `restatesFence` did not catch it, because the two do not say
// the same thing: the earlier one has words and the resting one has none.
//
// They are one wait, though: the same title, and nothing new. So they draw as ONE card, the resting one,
// since it carries the live rows and the Snooze. It opens on the earlier fence's body, the handoff the
// worker is still standing on, and the earlier fence draws nothing. Moving the words down to the card rather
// than leaving them as free-standing prose above the wake keeps the reading the maintainer chose on
// 2026-08-24 (AwaitingBackgroundCard): the handoff opens the card that states the wait, and a paragraph left
// on its own mid-transcript reads as an orphan.
//
// Only that shape. The resting fence has a title, no prose and no steps; the earlier one is the NEWEST kept
// sign-off (so the resting message itself signed nothing off: it said nothing outside its fence either, and
// a re-rest with words of its own is a new sign-off that leaves the earlier one its prose); its one
// ```awaiting fence has the same title, a body, no steps, and names no questions (their cards are its
// ending, lib/awaitingPresentation awaitingDefersToQuestions). A different title is a new wait and keeps its
// own card. The quiet re-rests between them, which repeat the title with no words, are restated already.

/** The kept sign-off whose fence a title-only resting fence stands on: its index (it draws nothing, as a
 *  restated one does) and its fence's body, which the resting card opens on. Undefined unless the shape
 *  above holds. */
export function carriedHandoff(
  messages: readonly (HumanTurnLike & { text: string; keptSignOff?: "newest" | "earlier" })[],
  cut: number,
  resting: FenceLike | undefined,
): { index: number; body: string } | undefined {
  if (!resting) return undefined
  const title = fold(awaitingFenceTitle(resting.hints))
  if (!title || awaitingProseBlock(resting.body) !== null || awaitingSteps(resting.hints).length > 0) return undefined
  for (let i = Math.min(cut, messages.length) - 1; i >= 0; i--) {
    const m = messages[i]
    if (isHumanTurn(m)) return undefined
    if (m.role !== "assistant" || m.kind || !m.text.includes("```awaiting")) continue
    const fences = splitFenceBlocks(m.text).flatMap((s) => (s.kind === "fence" && s.fenceKind === "awaiting" ? [s] : []))
    if (fences.length === 0) continue
    // A quiet re-rest between the two, the title again and nothing else: restated, so step over it.
    if (fences.every((f) => restatesFence(resting, f))) continue
    if (m.keptSignOff !== "newest" || fences.length !== 1) return undefined
    const [earlier] = fences
    const sameWait = fold(awaitingFenceTitle(earlier.hints)) === title && awaitingSteps(earlier.hints).length === 0 && !awaitingDefersToQuestions(earlier.hints)
    return sameWait && awaitingProseBlock(earlier.body) !== null ? { index: i, body: earlier.body } : undefined
  }
  return undefined
}

/** THE REST THE TRANSCRIPT ENDS ON: the fence the thread rests on (`showsRestingCard`: at rest, on a fence that
 *  is the worker's last word), and whether the resting card takes the slot to state it (`cardWins`, the
 *  ladder's own answer, components/runtimeStatusRung restingCardWins).
 *
 *  EVERY "the resting card says this" decision reads `cardWins`, never `showsRestingCard`: the last message's
 *  fence drawing nothing (ThreadSurface `restingShown`), an earlier copy the card restates, a sign-off whose
 *  words it carries, and FenceCard's fallback null. A thread can be at rest on a fence while a rung above the
 *  resting card takes the slot (a wall-clock snooze, a provider fault or error, a limit pause, a frozen ask),
 *  and each of those fences then went with a card nobody drew (pullfrog on colinhacks/frizz#166, 2026-12-02). */
export function restOf(thread: ThreadView | undefined, running: boolean): { fence: FenceLike | undefined; cardWins: boolean } {
  return { fence: showsRestingCard(thread) && thread?.lastFence?.kind === "awaiting" ? thread.lastFence : undefined, cardWins: restingCardWins(thread, running) }
}

/** WHAT THE TRANSCRIPT'S REST HIDES, for the shell (ThreadSurface): the messages whose ```awaiting fence draws
 *  nothing because another card states it, and the handoff the resting card opens on. `fence` and `cardWins`
 *  are restOf's.
 *
 *  While the resting card takes the slot, it states the earlier copies it restates (restatedByRestingCard) and
 *  carries the sign-off a title-only re-rest stands on (carriedHandoff), whose fence then draws nothing.
 *
 *  While it does not, the last message's fence draws in place (FenceCard), and that card states the same
 *  earlier copies the resting card would have, so they go just the same: a to-do fence pasted back after a
 *  wake still draws once under a wall-clock snooze (pullfrog on colinhacks/frizz#166). Except the title-only
 *  re-rest: it is still one wait with the sign-off above it, so it folds into THAT card instead, and the pair
 *  stays one card either way. */
export function restingStatement(
  messages: readonly (HumanTurnLike & { text: string; keptSignOff?: "newest" | "earlier" })[],
  cut: number,
  fence: FenceLike | undefined,
  cardWins: boolean,
): { restated: ReadonlySet<number>; handoff: string | undefined } {
  const carried = carriedHandoff(messages, cut, fence)
  if (!cardWins) return { restated: carried ? new Set([cut]) : restatedByRestingCard(messages, cut, fence), handoff: undefined }
  const restated = restatedByRestingCard(messages, cut, fence)
  return carried ? { restated: new Set([...restated, carried.index]), handoff: carried.body } : { restated, handoff: undefined }
}
