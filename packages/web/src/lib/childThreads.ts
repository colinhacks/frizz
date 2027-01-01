import type { ThreadView } from "@frizz/shared"
import { childHeldOnHuman, childThreadWaiting, isActivelyRunning, isChildThread, listedChildThread } from "@frizz/shared"
import { sessionIndicatorKind } from "../groups.ts"
import { partitionBoard } from "./boardPartition.ts"

// CHILD THREADS UNDER THEIR PARENT — which of a thread's children are drawn beneath it, and how each reads.
//
// A child (`frizzctl spawn-child`, shared isChildThread) is no row of its own on the board: the bands
// drop it in every state (shared isChildThread), and it is drawn under the thread that started it instead, wherever
// that thread's sub-agents are drawn — the rail's indented rows (Sidebar SubAgentRows), the counts over
// its prompt box and their panel (lib/threadOps, QueueOpsSummary), and the full page's rail (FocusRail).
// This module is the one answer all of them read.
//
// EVERY CHILD THAT IS STILL OPEN is listed, at rest or working: a child's rest is a handoff its parent
// has to read and answer, so a rested child is unresolved work hanging off the parent the way a rested
// sub-agent is. An ARCHIVED child is not listed (it is finished, and it has no band either, so it is
// reached from its parent's transcript), unless it is actively running — a running thread is never
// hidden as finished (shared isActivelyRunning's rule for Done). A child held on the human (shared
// childHeldOnHuman) is listed here like any other and queues nothing of its own: its row wears the mark an
// ordinary row would (states "asking" and "blocked"), and its parent is what queues for it
// (ThreadView.queuedByChild).
//
// THE SIDEBAR IS THE ONE EXCEPTION (railChildThread): it draws a child only while it has something going
// on of its own, the way it draws a sub-agent only while it runs or after it crashed. A child resting on a
// handoff to its parent is the parent's business by then, and the parent's own row says what that waits
// on. Five children resting a day on the questions their parent relayed drew five dim rows with hollow
// marks there, which read as frozen sub-agents (maintainer 2026-11-15, then picked hiding them). The counts over the parent's prompt box and its full page's rail
// still list every open child.

export type ChildThreadState = HeldChildState | "running" | "stale" | "rested"

/** WHY A CHILD IS HELD ON THE HUMAN, which is what its mark says (ChildAttentionMark), in the ordinary rows'
 *  vocabulary: `asking` is their "?" (a permission prompt, a native ask, a secret, steps from before it was
 *  adopted), and `blocked` their "!", a thread that stopped (a sign-in failure, a network
 *  block). Until 2026-12-23 there was one state and one mark, the "!", from when every such child was at a
 *  gate. Adoption then let a child wait on an ordinary question, and it read as one that had died. An ordinary
 *  question is its parent's since 2026-12-25 (server child-threads.ts handUpQuestions), so it marks no child. */
export type HeldChildState = "asking" | "blocked"

/** The held state to draw for a set of rows, or none: a question first, as an ordinary row puts it ahead of a stop. */
export function heldChildState(states: readonly (string | undefined)[]): HeldChildState | undefined {
  return states.includes("asking") ? "asking" : states.includes("blocked") ? "blocked" : undefined
}

/** Is this listed child also drawn on the SIDEBAR, under its parent's row? Only while it is working, has
 *  crashed, is held on the human, or rests on a wait of its own (its PR's CI, its timer: `waitStatus`). */
export function railChildThread(t: ThreadView): boolean {
  return childThreadState(t) !== "rested" || childThreadWaiting(t)
}

/** A child's row state, in the child-row vocabulary (ChildOpRow): `asking` or `blocked` while it is held on
 *  the human (shared childHeldOnHuman — ahead of everything, because they are the states that wait on the
 *  reader), `running` while it works — its turn in flight, or at rest with a sub-agent of its own still
 *  going — `stale` once its worker crashed, and `rested` otherwise (its rest went to its parent). Every
 *  surface that draws a child's mark reads this one answer, so a mark cannot reach one and miss another. */
export function childThreadState(t: ThreadView): ChildThreadState {
  if (childHeldOnHuman(t)) return sessionIndicatorKind(t) === "needs-input" || (t.cardsWithHuman && !t.networkBlock) ? "asking" : "blocked"
  if (isActivelyRunning(t)) return "running"
  if (t.crashed) return "stale"
  return "rested"
}

/** The instant a running child's current stretch of work began — the turn the newest message started —
 *  else its dispatch. Absent at rest: a rested child's row carries no running clock. */
export function childThreadStartedAt(t: ThreadView): string | undefined {
  if (!isActivelyRunning(t)) return undefined
  return t.lastUserAt ?? t.spawnedAt
}

// Built once per threads array, from the LIVE threads only: a child is never settled
// (lib/boardPartition settledThread), so the Done history a board carries is never walked for this.
const indexes = new WeakMap<readonly ThreadView[], ReadonlyMap<string, readonly ThreadView[]>>()

/** Every listed child on the board, by its parent's id, oldest dispatch first. */
export function childThreadIndex(threads: readonly ThreadView[]): ReadonlyMap<string, readonly ThreadView[]> {
  const hit = indexes.get(threads)
  if (hit) return hit
  const out = new Map<string, ThreadView[]>()
  for (const t of partitionBoard(threads).live) {
    if (!isChildThread(t) || !listedChildThread(t)) continue
    const list = out.get(t.parentSlug!)
    if (list) list.push(t)
    else out.set(t.parentSlug!, [t])
  }
  for (const list of out.values()) list.sort((a, b) => (a.spawnedAt ?? "").localeCompare(b.spawnedAt ?? "") || a.id.localeCompare(b.id))
  indexes.set(threads, out)
  return out
}

const NONE: readonly ThreadView[] = Object.freeze([]) as readonly ThreadView[]

/** The listed children of `parent` on this board, oldest first. */
export function childThreadsOf(threads: readonly ThreadView[], parent: string): readonly ThreadView[] {
  return childThreadIndex(threads).get(parent) ?? NONE
}

/** How many listed children of `parent` these threads lack: the ones a board left out (ThreadView.openChildren),
 *  which are all at rest, until they are read (lib/doneHistory.ts). */
export function missingChildThreads(threads: readonly ThreadView[], parent: ThreadView | undefined): number {
  return parent?.openChildren ? Math.max(0, parent.openChildren - childThreadsOf(threads, parent.id).length) : 0
}

/** `next` with the children `prev` listed in the places they had, and any other after them, so reading the
 *  ones a board left out never moves a row that is already drawn. */
export function keepPlaces(prev: readonly ThreadView[] | undefined, next: readonly ThreadView[]): readonly ThreadView[] {
  if (!prev?.length) return next
  const rest = new Map(next.map((t) => [t.id, t]))
  const kept: ThreadView[] = []
  for (const { id } of prev) {
    const t = rest.get(id)
    if (t && rest.delete(id)) kept.push(t)
  }
  return [...kept, ...rest.values()]
}
