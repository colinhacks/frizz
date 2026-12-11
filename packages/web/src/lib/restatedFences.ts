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
// no steps, when the two say the same thing: the same title and the same prose, or the same title where
// the earlier one had no prose.
//
// Only since the human last came in. Before that, an earlier card answers an earlier message, and a step
// handed again later is a second attempt, not a copy.

import { awaitingFenceTitle, awaitingSteps, type AwaitingHint, type DoneRegistrationLike, type ThreadView } from "@frizz/shared"
import { restingCardWins } from "../components/runtimeStatusRung.ts"
import { awaitingDefersToQuestions, awaitingProseBlock, showsRestingCard } from "./awaitingPresentation.ts"
import { splitFenceBlocks } from "./fenceBlocks.ts"
import { isHumanTurn, type HumanTurnLike } from "./messagePresentation.ts"
import { keptSignOffIndices, stretchBounds } from "./stretchFolds.ts"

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
  // A title with no words is restated by the same title over any words: the card says all it said.
  return title === fold(awaitingFenceTitle(resting.hints)) && (prose === "" || prose === fold(awaitingProseBlock(resting.body)))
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

// …AND THE CARD STATES THE HANDOFF A TITLE-ALONE RE-REST STANDS ON (2026-12-02, colinhacks/frizz#166). A
// worker that signs off `needs_input` with a title and a body under `---`, and is then woken by something
// that changes nothing ("CI passed"), rests again as its contract asks: the same fence, title and all, with
// no body. The server leaves the sign-off before it standing (server sign-offs.ts), so it kept its card
// (ChatView renderText, `keptSignOff: "newest"`) and the resting card drew the same title a second time under
// the one wake between them: two awaiting cards for one wait. `restatesFence` alone did not catch it, because
// the earlier fence has words and the resting one has none.
//
// It is ONE rule, not a second one beside the first: the fence the resting card draws is the live fence with
// the standing handoff's words carried in (`restingCardFence`), and `restatedByRestingCard` then hides every
// earlier fence that one restates, the sign-off included. The card opens on those words rather than leaving
// them as a paragraph above the wake, which keeps the reading chosen on 2026-08-24 (AwaitingBackgroundCard):
// the handoff opens the card that states the wait.
//
// The words carry only in that shape. The live fence has a title, no prose and no steps. The handoff is the
// NEWEST kept sign-off since the human last came in (so the resting message signed nothing off itself; a
// re-rest with words of its own is a new sign-off), and its one ```awaiting fence has the same title, a body,
// no steps (the to-do list keeps its own rule, above) and names no questions (their cards are its ending,
// lib/awaitingPresentation awaitingDefersToQuestions). Quiet re-rests between the two, the title again and
// nothing else, are stepped over. A different title is a new wait, and keeps its own card.

/** The fence the resting card draws: `resting` itself, or, in the shape above, `resting`'s hints under the
 *  body of the handoff it stands on. Undefined with no resting fence. */
export function restingCardFence(
  messages: readonly (HumanTurnLike & { text: string; keptSignOff?: "newest" | "earlier" })[],
  cut: number,
  resting: FenceLike | undefined,
): FenceLike | undefined {
  if (!resting) return undefined
  const title = fold(awaitingFenceTitle(resting.hints))
  if (!title || awaitingProseBlock(resting.body) !== null || awaitingSteps(resting.hints).length > 0) return resting
  for (let i = Math.min(cut, messages.length) - 1; i >= 0; i--) {
    const m = messages[i]
    if (isHumanTurn(m)) return resting
    if (m.role !== "assistant" || m.kind || !m.text.includes("```awaiting")) continue
    const fences = splitFenceBlocks(m.text).flatMap((s) => (s.kind === "fence" && s.fenceKind === "awaiting" ? [s] : []))
    if (fences.length === 0) continue
    if (fences.every((f) => restatesFence(resting, f))) continue
    if (m.keptSignOff !== "newest" || fences.length !== 1) return resting
    const [handoff] = fences
    const sameWait = fold(awaitingFenceTitle(handoff.hints)) === title && awaitingSteps(handoff.hints).length === 0 && !awaitingDefersToQuestions(handoff.hints)
    return sameWait && awaitingProseBlock(handoff.body) !== null ? { body: handoff.body, hints: resting.hints } : resting
  }
  return resting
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
 *  While the resting card takes the slot, it draws restingCardFence, carrying the sign-off a title-only re-rest
 *  stands on, and states every earlier copy that fence restates (restatedByRestingCard), the sign-off included.
 *
 *  While it does not, the last message's fence draws in place (FenceCard), and that card states the same
 *  earlier copies the resting card would have, so they go just the same: a to-do fence pasted back after a
 *  wake still draws once under a wall-clock snooze (pullfrog on colinhacks/frizz#166). Except the title-only
 *  re-rest: it is still one wait with the sign-off above it, so it folds into THAT card instead, and the pair
 *  stays one card either way. */
/** Same-stretch `steps:` deduplication for stretches the thread is NOT currently resting on (historical
 *  stretches, or the newest stretch while running / resting on something else). Within ONE stretch (no
 *  human turn in between — only automation wakes), when two messages carry `steps:` fences where one
 *  restates the other, only ONE keeps its card:
 *  - If a later fence adds NEW steps on top of an earlier one (`restatesFence(later, earlier)` without the
 *    converse), the later fence supersedes the earlier one.
 *  - If both carry the EXACT same steps, the first visible sign-off keeps the card (aligned with
 *    `stretchFolds` and `suppressedQuestionIdsByMessage`), and the later repeat hides its duplicate card. */
export function restatedStepsInStretches(
  messages: readonly (HumanTurnLike & DoneRegistrationLike & { text: string; signOff?: boolean; fenceRefused?: boolean })[],
  skipStretchEndingAt?: number,
  keptSignOffs?: ReadonlySet<number>,
): ReadonlySet<number> {
  const out = new Set<number>()
  const keptSet = keptSignOffs ?? keptSignOffIndices(messages)
  for (const { start, end } of stretchBounds(messages)) {
    if (skipStretchEndingAt !== undefined && skipStretchEndingAt > start && skipStretchEndingAt <= end) continue
    const entries: { i: number; signOff: boolean; fences: FenceLike[] }[] = []
    for (let i = Math.max(start + 1, 0); i <= end; i++) {
      const m = messages[i]
      if (m.role !== "assistant" || m.kind || m.fenceRefused || !m.text.includes("```awaiting")) continue
      const fences = splitFenceBlocks(m.text).flatMap((s) => (s.kind === "fence" && s.fenceKind === "awaiting" && awaitingSteps(s.hints).length > 0 ? [s] : []))
      if (fences.length > 0) entries.push({ i, signOff: keptSet.has(i), fences })
    }
    if (entries.length <= 1) continue
    // Walk pairs in order: a strict superset later hides the earlier subset; an exact repeat keeps the first
    // kept sign-off (aligned with lib/stretchFolds keptSignOffIndices) and hides later copies.
    const kept: typeof entries = []
    for (const entry of entries) {
      let hidden = false
      for (let k = kept.length - 1; k >= 0; k--) {
        const prev = kept[k]
        const entryCoversPrev = prev.fences.every((pf) => entry.fences.some((ef) => restatesFence(ef, pf)))
        const prevCoversEntry = entry.fences.every((ef) => prev.fences.some((pf) => restatesFence(pf, ef)))
        if (entryCoversPrev && prevCoversEntry) {
          if (!prev.signOff && entry.signOff) {
            out.add(prev.i)
            kept.splice(k, 1)
          } else {
            out.add(entry.i)
            hidden = true
            break
          }
        } else if (entryCoversPrev) {
          out.add(prev.i)
          kept.splice(k, 1)
        }
      }
      if (!hidden) kept.push(entry)
    }
  }
  return out
}

export function restingStatement(
  messages: readonly (HumanTurnLike & DoneRegistrationLike & { text: string; keptSignOff?: "newest" | "earlier"; signOff?: boolean; fenceRefused?: boolean })[],
  cut: number,
  fence: FenceLike | undefined,
  cardWins: boolean,
  keptSignOffs?: ReadonlySet<number>,
): { restated: ReadonlySet<number>; handoff: string | undefined } {
  const card = restingCardFence(messages, cut, fence)
  const carried = card !== fence
  const liveRestated = !cardWins
    ? (carried ? new Set([cut]) : restatedByRestingCard(messages, cut, fence))
    : restatedByRestingCard(messages, cut, card)
  const activeStepsRest = card !== undefined && awaitingSteps(card.hints).length > 0 ? cut : undefined
  const historical = restatedStepsInStretches(messages, activeStepsRest, keptSignOffs)
  if (historical.size === 0) return { restated: liveRestated, handoff: cardWins && carried ? card?.body : undefined }
  const merged = new Set(liveRestated)
  for (const i of historical) merged.add(i)
  return { restated: merged, handoff: cardWins && carried ? card?.body : undefined }
}

