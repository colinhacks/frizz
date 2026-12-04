import type { ThreadView } from "@frizz/shared"
import { drawsWorking, frozenPendingAsk } from "../lib/operatorBlock.ts"
import { showsRestingCard } from "./AwaitingBackgroundCard.tsx"
import { showsSnoozeCard } from "./SnoozeCard.tsx"

// IN A MODULE OF ITS OWN since 2026-12-02, out of ChatView, so the shell can ask it too. ThreadSurface
// carries a sign-off's handoff down into the resting card only when the resting card is the rung that wins
// (restingCardWins, below), and it cannot import ChatView: the shell is in the board's first paint and
// ChatView is the lazy transcript chunk (entryChunk.guard.test.ts). One ladder still, with two callers.
//
// THE RUNTIME-STATUS LADDER — ONE slot at the transcript's end, nine mutually exclusive rungs, hardest
// reading first, and ONE renderer for all of it.
//
// Every surface draws this slot as the thread view's `runtime-status` row, RuntimeStatusSlot, off one
// model (ChatView useRuntimeTail). The queue card (the board's surface until 2026-11-09) kept a seventh,
// hand-rolled copy until 2026-10-09,
// and it had drifted exactly the way this comment predicts: no provider-failure cards at all (so a
// failed Codex thread sat in the queue reading as an ordinary rest), several rungs able to draw at once,
// and the policy-denial card on the other side of the ending card.
// Both drew their own copy of the ladder, and each ALSO carried its own copy of two derived facts — is
// any rung showing (the slot's gate), and is `working` the rung that won (the spacing above it, which is
// a quiet meta line for that rung and a card's STEP for every other). Six hand-mirrored copies of one
// ladder, and the rung order repeated inside four of them.
//
// That is the awaiting card's own bug (2026-09-04: "it'll re-render the awaiting card in a totally
// different fucking way") one level up: the SAME slot, drawn by more than one piece of code, so which
// one you get depends on the thread's state rather than on anything the reader did. Nothing had drifted
// yet — the copies still agreed, rung for rung — but every one of them had to be edited in lockstep
// forever, and that is not a property to rely on. So the ladder is stated ONCE, here: `runtimeStatusRung`
// decides which rung wins, and everything else is derived from that answer rather than re-deriving it.
/** The fields the ladder reads, so a caller holding part of a thread (the resting card's own Snooze rule,
 *  restSnoozeSlot) can ask it too. */
export type RungThread = Pick<ThreadView, "providerError" | "providerFault" | "foreign" | "limitPause" | "networkBlock" | "runtime" | "pendingAsk" | "pendingInteraction" | "actionableInteraction" | "snoozedUntil" | "awaitingBackground" | "bgSnoozed" | "lastFence">

export type RuntimeStatusRung = "provider-fault" | "provider-error" | "limit-pause" | "network-block" | "pending-ask" | "working" | "snooze" | "resting" | "registered-done" | "rested"

/** What each caller knows that the ladder cannot work out for itself. `registeredDone`/`restedCard` are
 *  keyed on the final assistant message, which each path computes off its own list. */
export interface RuntimeStatusState {
  thread: ThreadView | undefined
  showWorking: boolean
  registeredDone: boolean
  restedCard: boolean
  errorVisible?: boolean
  /** The handoff a title-only resting fence stands on, which the resting card opens on
   *  (ThreadTranscript.restingHandoff). */
  restingHandoff?: string
}

/** WHICH RUNG WINS, or null when the slot draws nothing at all. The order is the ladder: a provider auth
 *  fault outranks everything (nothing in the thread can make progress until the credential is restored),
 *  a foreign session's frozen ask outranks the Working… spinner, the human's own park outranks the benign
 *  resting card, and `rested` is the residual. Background sub-agents and shells are NOT here: they live
 *  in the anchored ops strip, which stays visible mid-turn. There is no permission-prompt rung: a prompt
 *  is the ask row's own card, and what this slot may say around one is lib/operatorBlock.ts. */
export function runtimeStatusRung({ thread, showWorking, registeredDone, restedCard, errorVisible }: Omit<RuntimeStatusState, "thread"> & { thread: RungThread | undefined }): RuntimeStatusRung | null {
  if (thread?.providerError?.retrying) return "provider-error"
  if (thread?.providerFault && !thread.foreign) return "provider-fault"
  if (thread?.limitPause && !thread.foreign) return "limit-pause"
  if (thread?.networkBlock && !thread.foreign) return "network-block"
  if (frozenPendingAsk(thread)) return "pending-ask"
  if (drawsWorking(thread, showWorking)) return "working"
  if (thread?.providerError) return errorVisible ? null : "provider-error"
  if (showsSnoozeCard(thread)) return "snooze"
  // showsRestingCard, NOT the raw awaitingBackground flag: gating on the bare flag opened the slot for a
  // bg-snoozed thread, every rung then drew null, and the slot was an empty gap at the transcript's end
  // (the gate-vs-renderer mismatch of 2026-08-25 — which is exactly what one predicate for both prevents).
  if (showsRestingCard(thread)) return "resting"
  if (registeredDone) return "registered-done"
  if (restedCard) return "rested"
  return null
}

/** IS THE RESTING CARD THE RUNG THAT WINS? The shell's question (ThreadSurface): it moves a kept sign-off's
 *  words into the resting card (lib/restatedFences restingCardFence), and those words must not go with the
 *  card when a rung above it takes the slot instead: a wall-clock snooze, a provider fault or error, a
 *  limit pause, a frozen ask, a turn running. Then the sign-off keeps its own card (pullfrog on
 *  colinhacks/frizz#166, 2026-12-02: "its body appears nowhere in the transcript").
 *
 *  The ladder's own answer, not its conditions restated. The three inputs the shell does not have only
 *  decide rungs BELOW "resting" (`registeredDone`, `restedCard`) or between nothing and the provider error
 *  above it (`errorVisible`), so they cannot change whether "resting" wins. */
export function restingCardWins(thread: RungThread | undefined, running: boolean): boolean {
  return runtimeStatusRung({ thread, showWorking: running, registeredDone: false, restedCard: false }) === "resting"
}
