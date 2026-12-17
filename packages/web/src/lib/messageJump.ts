import { useSyncExternalStore } from "react"

// A THREAD OPENED ON ONE OF ITS MESSAGES: a search hit in the palette's Messages (CommandPalette) names the
// message that matched, and the thread opens with it in view instead of where it would have opened. The
// palette sets the jump and opens the thread; the transcript (ChatView) loads back to the message if it is
// older than what is loaded, and scrolls to it and flashes it once it is drawn.
//
// One pending jump, not a map: only the latest pick is wanted. It expires, so a pick whose thread never
// opened (its navigation failed) cannot move a later, unrelated visit.

export interface MessageJump {
  /** The board id of the thread, as the transcript is mounted under it. */
  slug: string
  sourceId: string
  at: number
}

const JUMP_TTL_MS = 15_000

let pending: MessageJump | null = null
const listeners = new Set<() => void>()
const notify = () => {
  for (const listener of listeners) listener()
}

export function requestMessageJump(slug: string, sourceId: string): void {
  pending = { slug, sourceId, at: Date.now() }
  notify()
}

/** The jump done, or given up (the message is not in the thread, or too far back): it is not tried again. */
export function settleMessageJump(jump: MessageJump): void {
  if (pending !== jump) return
  pending = null
  notify()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The jump waiting for `slug`'s transcript, if any. */
export function useMessageJump(slug: string): MessageJump | null {
  const jump = useSyncExternalStore(subscribe, () => pending, () => null)
  return jump && jump.slug === slug && Date.now() - jump.at < JUMP_TTL_MS ? jump : null
}

/** The tint a message wears for a moment when a jump lands on it (styles.css `[data-message-flash]`). */
export function flashMessageRow(row: HTMLElement): void {
  row.removeAttribute("data-message-flash")
  void row.offsetWidth
  row.setAttribute("data-message-flash", "")
  const onEnd = (event: AnimationEvent) => {
    if (event.animationName !== "frizz-message-flash") return
    row.removeAttribute("data-message-flash")
    row.removeEventListener("animationend", onEnd)
  }
  row.addEventListener("animationend", onEnd)
}
