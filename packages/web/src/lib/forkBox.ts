// THE HEADER'S FORK (HeaderActions, and the phone's actions sheet) acts on the thread's prompt box, which holds
// what a fork is composed from: the words, the comments under them and the ⌘I context (ThreadComposerBox). One
// box per thread is on screen, and the newest to mount answers.
type ForkBox = {
  fork: () => void
  /** Nothing to send yet: Fork will only start `/fork ` in the box and focus it. */
  empty: () => boolean
}

const boxes = new Map<string, ForkBox>()

/** The box for `slug` answers Fork; the returned function takes it back. */
export function registerForkBox(slug: string, box: ForkBox): () => void {
  boxes.set(slug, box)
  return () => {
    if (boxes.get(slug) === box) boxes.delete(slug)
  }
}

/** Fork `slug` from its prompt box: what is in the box goes as the fork's first message, and an empty box
 *  starts `/fork ` for it. */
export function forkFromBox(slug: string): void {
  boxes.get(slug)?.fork()
}

/** Whether Fork on `slug` only puts the caret in its empty box, so a phone's tap must make that focus itself
 *  for the keyboard to come up (lib/focusInTap.ts). */
export function forkFocusesBox(slug: string): boolean {
  return boxes.get(slug)?.empty() ?? false
}
