import { doneBandThread, type ThreadView } from "@frizz/shared"
import type { QueueDirection } from "../groups.ts"

// THE QUESTIONS VIEW (maintainer 2026-12-08: "show all of the open questions in cards … a scrollable infinite
// scroll thing"): every open question on the board, one card each, in one feed in the pane. The feed itself
// draws the cards and lives in the thread surfaces' lazy chunk (components/QuestionsFeed.tsx); what is here is
// what the pane's header and its keys need before that chunk is in, and so stays in the entry.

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

export type FeedQuestion = NonNullable<ThreadView["questions"]>[number]

/** One card in the feed: an open question, and the thread that asked it. */
export interface FeedCard {
  t: ThreadView
  q: FeedQuestion
}

/** The feed's cards in the queue's order setting, applied to when each question was asked. Questions asked at
 *  the same moment keep the order their thread asked them in. */
export function feedCards(threads: readonly ThreadView[], direction: QueueDirection): FeedCard[] {
  const cards: FeedCard[] = []
  for (const t of threads) if (feedsQuestions(t)) for (const q of t.questions!) cards.push({ t, q })
  const sign = direction === "lifo" ? -1 : 1
  // Array.prototype.sort is stable, so a tie inside one thread keeps the asked order.
  return cards.sort((a, b) =>
    a.q.askedAt !== b.q.askedAt ? (a.q.askedAt < b.q.askedAt ? -sign : sign) : a.t.id === b.t.id ? 0 : a.t.id.localeCompare(b.t.id),
  )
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
