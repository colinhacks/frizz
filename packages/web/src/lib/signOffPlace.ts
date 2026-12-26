import { isBeingAnswered } from "./heldQuestions.ts"

// WHERE THE READER STANDS IN A THREAD'S ONE SIGN-OFF (plans/sign-off-file.md). A save rewrites the file in place, and
// moves it down past what the turn said, so the row's own top says little about where a line in it went. Each block is
// known by the question it asks or by its words, and the first one still there after a save is what is put back under
// the reader's eye (ChatView's transcript).

const BLOCKS = "[data-question-id], [data-sign-off-steps], .md-body > *"
const NAMED = "[data-question-id], [data-sign-off-steps]"
/** The blocks remembered: the pane's first few. A save that took every one of them out left nothing to hold. */
const REMEMBERED = 8

export interface SignOffPlace {
  /** The sign-off's own top, from the top of the pane. */
  rowTop: number
  /** What the reader has on screen, the card they are answering first, then from the top of the pane down. */
  blocks: { name: string; top: number }[]
  /** Is one of those a card they are answering (lib/heldQuestions)? */
  answering: boolean
}

function* blocksIn(row: HTMLElement): Generator<{ name: string; el: HTMLElement; id?: string }> {
  for (const el of row.querySelectorAll<HTMLElement>(BLOCKS)) {
    // A question's own prose is the question's.
    if (el.parentElement?.closest(NAMED)) continue
    const id = el.dataset.questionId
    const name = id ? `question:${id}` : el.matches(NAMED) ? "steps" : el.textContent?.trim()
    if (name) yield { name, el, id }
  }
}

export function readSignOffPlace(scroller: HTMLElement, row: HTMLElement): SignOffPlace | null {
  const pane = scroller.getBoundingClientRect()
  const box = row.getBoundingClientRect()
  if (box.bottom <= pane.top + 1 || box.top >= pane.bottom) return null
  const answered: SignOffPlace["blocks"] = []
  const seen: SignOffPlace["blocks"] = []
  for (const { name, el, id } of blocksIn(row)) {
    const { top, bottom } = el.getBoundingClientRect()
    if (bottom <= pane.top + 1) continue
    if (top >= pane.bottom) break
    const block = { name, top: top - pane.top }
    if (id && isBeingAnswered(id)) answered.push(block)
    else if (seen.length < REMEMBERED) seen.push(block)
  }
  return { rowTop: box.top - pane.top, blocks: [...answered, ...seen], answering: answered.length > 0 }
}

/** How far down the pane the reader's block has gone since `place` was read. */
export function signOffDrift(scroller: HTMLElement, row: HTMLElement, place: SignOffPlace): number {
  const pane = scroller.getBoundingClientRect().top
  const now = new Map<string, HTMLElement>()
  for (const { name, el } of blocksIn(row)) if (!now.has(name)) now.set(name, el)
  for (const { name, top } of place.blocks) {
    const el = now.get(name)
    if (el) return el.getBoundingClientRect().top - pane - top
  }
  return row.getBoundingClientRect().top - pane - place.rowTop
}
