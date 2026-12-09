import { doneBandThread, type ThreadView } from "@frizz/shared"
import type { QueueDirection } from "../groups.ts"

// THE QUESTIONS VIEW (maintainer 2026-12-08: "show all of the open questions in cards … a scrollable infinite
// scroll thing"): every open question on the board, one feed in the pane, grouped under its thread. The feed
// itself draws the cards and lives in the thread surfaces' lazy chunk (components/QuestionsFeed.tsx); what is
// here is what the pane's header and its keys need before that chunk is in, and so stays in the entry.

/** Does this thread's open questions belong in the feed? Every open one, standing or faded, since each is
 *  still owed an answer; not a Done thread's, which the human put away, nor a terminal session's, which
 *  Frizz cannot answer. */
export function feedsQuestions(t: ThreadView): boolean {
  return (t.questions?.length ?? 0) > 0 && t.foreign !== true && !doneBandThread(t)
}

/** How many questions the feed is waiting on: the header's count. */
export function openQuestionCount(threads: readonly ThreadView[]): number {
  let n = 0
  for (const t of threads) if (feedsQuestions(t)) n += t.questions!.length
  return n
}

/** When a thread's group was first asked, which places it in the feed. */
export function oldestAsk(t: ThreadView): string {
  let oldest = ""
  for (const q of t.questions ?? []) if (oldest === "" || q.askedAt < oldest) oldest = q.askedAt
  return oldest
}

/** The groups in feed order: the queue's order setting, applied to when each thread first asked. Stable for
 *  a group whose questions are all answered, since its first ask does not change. */
export function orderFeed<G extends { askedAt: string; id: string }>(groups: G[], direction: QueueDirection): G[] {
  const sign = direction === "lifo" ? -1 : 1
  return groups.sort((a, b) => (a.askedAt === b.askedAt ? a.id.localeCompare(b.id) : a.askedAt < b.askedAt ? -sign : sign))
}

// The feed steps from card to card on the pane's own keys (j/k, ⌥↑/⌥↓; ThreadPane.tsx) and on its header's
// arrows. The feed registers how while it is mounted; before its chunk lands a step does nothing.
let stepper: ((delta: 1 | -1) => void) | null = null

export function registerFeedStepper(step: ((delta: 1 | -1) => void) | null): () => void {
  stepper = step
  return () => {
    if (stepper === step) stepper = null
  }
}

export function stepQuestionsFeed(delta: 1 | -1): void {
  stepper?.(delta)
}
