import type { RegisteredQuestionView } from "@frizz/shared"
import { questionsByAnchor, type AnchorMessage } from "./questionAnchor.ts"
import { placedFrom, placementNamesIn, questionNames, type QuestionPlacement } from "./questionShadow.ts"

export interface OrderedQuestionMessage extends AnchorMessage {
  text: string
}

/** Open questions drawn in this transcript window, in top-to-bottom visual order: hoisted head questions
 *  first, then each message's placed cards (in fence order within that message) followed by unplaced cards
 *  anchored after it, then tail questions. Mirrors the row layout in VirtualizedThreadTranscript so the
 *  jump bar's arrows always walk monotonically through the transcript. */
export function orderedOpenQuestions<Q extends Pick<RegisteredQuestionView, "id" | "askedAt" | "spec" | "standing" | "handle">>(
  messages: readonly OrderedQuestionMessage[],
  openQuestions: readonly Q[],
  placement: QuestionPlacement<Q>,
  opts: { from?: number } = {},
): Q[] {
  if (openQuestions.length === 0) return []
  const from = Math.max(0, opts.from ?? 0)
  const scoped = from > 0 ? placedFrom(placement, from) : placement
  const unplaced = openQuestions.filter((q) => !scoped.placedIds.has(q.id))
  const byAnchor = questionsByAnchor(messages, unplaced, { from })
  const tailAnchor = messages.length - 1
  const out: Q[] = []
  const seen = new Set<string>()
  const push = (q: Q) => {
    if (seen.has(q.id)) return
    seen.add(q.id)
    out.push(q)
  }

  // Hoisted head group (anchored before the loaded/visible window).
  const head = [...byAnchor.entries()]
    .filter(([anchor]) => anchor < from)
    .sort(([a], [b]) => a - b)
  for (const [, group] of head) {
    for (const q of group) push(q)
  }

  // Per-message placed cards (in fence order) followed by unplaced cards anchored at that message.
  for (let i = from; i < messages.length; i++) {
    const placedHere = scoped.placed.get(i)
    if (placedHere && placedHere.length > 0) {
      const m = messages[i]
      const ordered = placedHere.length > 1 ? sortPlacedInMessage(m, placedHere) : placedHere
      for (const q of ordered) push(q)
    }
    if (i < tailAnchor) {
      const anchored = byAnchor.get(i)
      if (anchored) for (const q of anchored) push(q)
    }
  }

  // Tail group (anchored at or after the last message).
  const tail = [...byAnchor.entries()]
    .filter(([anchor]) => anchor >= Math.max(from, tailAnchor))
    .sort(([a], [b]) => a - b)
  for (const [, group] of tail) {
    for (const q of group) push(q)
  }

  return out
}

function sortPlacedInMessage<Q extends Pick<RegisteredQuestionView, "id" | "spec" | "handle">>(
  message: OrderedQuestionMessage,
  questions: readonly Q[],
): Q[] {
  const names = placementNamesIn(message.text, message.refusedFences)
  if (names.length === 0) return [...questions]
  const positionOf = (q: Q) => {
    const aliases = new Set(questionNames(q))
    for (let i = 0; i < names.length; i++) {
      const name = names[i]
      const owner = message.questionOwners?.get(name)
      if (owner !== undefined && owner !== q.id) continue
      if (aliases.has(name)) return i
    }
    return Number.POSITIVE_INFINITY
  }
  return questions
    .map((q, idx) => ({ q, idx, pos: positionOf(q) }))
    .sort((a, b) => a.pos - b.pos || a.idx - b.idx)
    .map((entry) => entry.q)
}

/** Next open question index to jump to. When stepping from an already-focused question, wraps around in
 *  transcript order. On the first jump (currentId not in list), prefers an unanswered question if one
 *  exists: the first unanswered for forward/label clicks, the last unanswered for Previous (closest above
 *  the bottom of the thread). */
export function nextQuestionIndex(
  ids: readonly string[],
  currentId: string | null,
  dir: 1 | -1,
  unansweredIds?: ReadonlySet<string>,
): number {
  if (ids.length === 0) return -1
  const at = currentId ? ids.indexOf(currentId) : -1
  if (at >= 0) return (at + dir + ids.length) % ids.length
  if (unansweredIds && unansweredIds.size > 0) {
    if (dir > 0) {
      const first = ids.findIndex((id) => unansweredIds.has(id))
      if (first >= 0) return first
    } else {
      for (let i = ids.length - 1; i >= 0; i--) {
        if (unansweredIds.has(ids[i])) return i
      }
    }
  }
  return dir > 0 ? 0 : ids.length - 1
}

/** Target scrollTop to bring a question card into view cleanly: centered vertically when it fits with air,
 *  or top-aligned with a small inset when taller than the viewport so the question heading is never clipped. */
export function questionCardScrollTop({
  scrollTop,
  scrollerTop,
  viewportHeight,
  cardTop,
  cardHeight,
  minTopPad = 24,
}: {
  scrollTop: number
  scrollerTop: number
  viewportHeight: number
  cardTop: number
  cardHeight: number
  minTopPad?: number
}): number {
  const desiredTop = Math.max(minTopPad, (viewportHeight - cardHeight) / 2)
  return Math.max(0, scrollTop + (cardTop - scrollerTop) - desiredTop)
}
