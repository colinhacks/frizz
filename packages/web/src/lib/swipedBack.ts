// A BACK THE BROWSER HAS ALREADY ANIMATED PLAYS NO MOTION OF OURS (2026-12-19).
//
// Safari's edge swipe slides a picture of the previous page in under the finger, and only then pops the
// history entry. Every phone layer closes on that pop (lib/backDismiss), each with the exit its own ← plays,
// so the page the finger had just swiped away came back and left a second time: a release's notes flashed
// over the changelog's list and faded, and the changelog slid off Settings again.
//
// The browser says which pops it drew: `hasUAVisualTransition` (Safari 18, Chrome 118, Firefox 149). It is
// false for a Back button, for Android's back where Chrome shows no preview, and for every `history.back()`
// of ours, and those keep their motion.
//
// So whatever starts moving because of such a pop is finished before it is painted. That is one rule for
// every layer, present and future, rather than a check in each one's exit, and a finished transition still
// reports its end, which is what unmounts a layer that left. It is counted in frames, not in milliseconds:
// Safari paints none of the page until its own animation is over, about 450ms after the pop (measured on
// iOS 27.2), and the page's transitions start only then.

/** The frames after the pop in which motion still belongs to it: the first draws what React rendered, and the
 *  others what an effect or the router started from there. */
const FRAMES = 3

/** Watches for those pops for the life of the page. main.tsx calls it once, at boot. */
export function skipMotionAfterSwipeBack(): void {
  window.addEventListener("popstate", (event) => {
    if (!event.hasUAVisualTransition) return
    // What this pop set off is told by the clock, not by what was moving before: the router listens first, and
    // the exit it starts (a thread's drawer) was already there to be found by the time this ran.
    const popped = Number(document.timeline.currentTime ?? 0)
    let frames = 0
    const finishNew = () => {
      for (const animation of document.getAnimations()) if (startedSince(animation, popped)) animation.finish()
      if (++frames < FRAMES) requestAnimationFrame(finishNew)
    }
    requestAnimationFrame(finishNew)
  })
}

/** Started at `time` or after it, or not yet given its start, and with an end: `finish` throws on a spinner. */
function startedSince(animation: Animation, time: number): boolean {
  if (animation.playState !== "running" || !Number.isFinite(animation.effect?.getComputedTiming().endTime ?? Number.POSITIVE_INFINITY)) return false
  return animation.startTime === null || Number(animation.startTime) >= time
}
