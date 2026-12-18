import { useCallback, useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react"
import { store, topThreadSlug } from "../store.ts"
import { isForcedSendChord, isSubmitEnter } from "./composerKeyboard.ts"
import { pressSendNow } from "./deliverQueuedNow.ts"
import { keepsOwnEnter } from "./pickEnter.ts"
import type { QueuedRun } from "./restReply.ts"
import type { RecommendedActionHandle } from "./sendScope.tsx"

// ⌘⏎ PRESSES SEND NOW — the one under the queued messages (ChatView QueuedSendNow) — whenever there is
// nothing typed to send instead (maintainer 2026-10-19). It is the same press as a click, one step at a time (lib/deliverQueuedNow sendNowStep).
//
// WHERE THE CHORD COMES FROM, and which thread it presses:
//   · focus anywhere inside a thread's surface — its queue card, drawer or full page (ThreadSurface) —
//     presses that thread's, except from a field that edits something else (a question's text box, a
//     search box). The thread's own prompt box counts only while EMPTY: with anything in it the box
//     answers the chord itself, as its forced send, and swallows it even when it cannot send yet
//     (Composer), so it never reaches here.
//   · NOTHING focused — the chord lands on the page itself — presses the thread in the topmost open
//     drawer, or else the one thread on the page (the full page, or a queue with one card). With several
//     cards and nothing to say which, it presses nothing.
//
// Ctrl-Enter is the same chord off a Mac, as it is in the prompt box.
//
// A PLAIN ENTER PRESSES THE REST'S MARK AS DONE OR SNOOZE from the same places, by the same rules for which
// thread it is (2026-12-18): the button the sign-off card draws, which Enter in the empty prompt box has
// pressed since 2026-12-04 (lib/sendScope RecommendedActionHandle). A click into the transcript moved the
// focus off the box, and Enter did nothing from there. Not from anything that answers Enter itself (a
// button, a link, a question's options, a text box: lib/pickEnter keepsOwnEnter), never on a held key, and
// not under a sheet that is no thread.

const EDITABLE = "input, textarea, select, [contenteditable]:not([contenteditable='false'])"

/** Does this keystroke, which reached a thread's surface, mean "press Send now"? */
export function isSendNowKey(event: KeyboardEvent, surface: Element): boolean {
  if (event.defaultPrevented || event.repeat || !isForcedSendChord(event)) return false
  const target = event.target
  // In the DOM, not just in React's tree: a dialog portalled out of the surface bubbles its keystrokes
  // through the surface's handlers, and a ⌘⏎ in a dialog is the dialog's.
  if (!(target instanceof Element) || !surface.contains(target)) return false
  const editable = target.closest(EDITABLE)
  if (!editable) return true
  return editable instanceof HTMLTextAreaElement && editable.closest("[data-thread-composer-box]") !== null && editable.value.trim() === ""
}

/** Does this keystroke, which reached a thread's surface, mean "press the rest's recommended verb"? */
export function isRestEnter(event: KeyboardEvent, surface: Element): boolean {
  return isBareEnter(event) && event.target instanceof Element && surface.contains(event.target) && !keepsOwnEnter(event.target)
}

const isBareEnter = (event: KeyboardEvent) => !event.defaultPrevented && !event.repeat && isSubmitEnter(event) && !isForcedSendChord(event)

// Every mounted surface, for a key that lands on the page with nothing focused.
type Mounted = { slug: string; sendNow: () => boolean; restVerb: () => boolean }
const mounted = new Set<Mounted>()

function onPageKey(event: KeyboardEvent): void {
  const bare = isBareEnter(event)
  if (!bare && (event.defaultPrevented || event.repeat || !isForcedSendChord(event))) return
  const active = document.activeElement
  if (active && active !== document.body && active !== document.documentElement) return
  const entries = [...mounted]
  const top = topThreadSlug()
  if (bare && !top && store.drawers.some((drawer) => !drawer.closing)) return
  const target = top
    ? entries.find((entry) => entry.slug === top)
    : new Set(entries.map((entry) => entry.slug)).size === 1 ? entries[0] : undefined
  if (bare ? target?.restVerb() : target?.sendNow()) event.preventDefault()
}

/** One per surface (ThreadSurface): the root's key handler for both, and the surface's place in the
 *  page-level fallback for as long as it is mounted. */
export function useSurfaceEnter(slug: string, run: QueuedRun, recommended: RecommendedActionHandle): (event: ReactKeyboardEvent<HTMLElement>) => void {
  const runRef = useRef(run)
  runRef.current = run
  useEffect(() => {
    const entry: Mounted = { slug, sendNow: () => pressSendNow(slug, runRef.current), restVerb: () => recommended.runFromSurface() }
    if (mounted.size === 0) window.addEventListener("keydown", onPageKey)
    mounted.add(entry)
    return () => {
      mounted.delete(entry)
      if (mounted.size === 0) window.removeEventListener("keydown", onPageKey)
    }
  }, [slug, recommended])
  return useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      const { nativeEvent, currentTarget } = event
      if (isSendNowKey(nativeEvent, currentTarget) ? pressSendNow(slug, runRef.current) : isRestEnter(nativeEvent, currentTarget) && recommended.runFromSurface()) event.preventDefault()
    },
    [slug, recommended],
  )
}
