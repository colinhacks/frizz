// EVERY RUNNING SPINNER LAPS IN STEP (maintainer 2026-12-18). The rail's box spinners, the project rail's
// rings and the home screen tile's ring all turn once per 1.1s, and a list of running threads reads as one
// rhythm only when they turn together. A CSS animation starts its lap when its element mounts, so rows that
// started running at different times spun at different points of the lap.
//
// So each of them is put on the page's own clock: its start time is set to the timeline's zero, and every
// lap is then at `document.timeline.currentTime` modulo the lap, whenever its spinner mounted. That is one
// write when a spinner mounts, and nothing per frame: the animation stays a CSS animation the compositor
// runs. Setting the start time leaves `animation-play-state` in charge (Chrome and WebKit both), so the
// offscreen pause still pauses it; a pause holds the lap where it stopped, so the pause's observer puts it
// back on the clock as it scrolls in (offscreenPause.ts). A lap the stylesheet takes away and starts again
// without a remount (reduced motion turned on and off, for the tile ring) joins as it starts (below). Under
// reduced motion the box spinner keeps its lap, in step like the rest.
//
// The loading placeholders do the same with a negative delay read off the clock (Skeleton.tsx Bone). A delay
// is fixed when the element renders, a frame or so before the animation actually starts, so it lands within
// a frame; the start time lands exactly, which a 66-frame strip needs.
//
// The working shimmer is left on its own phase: two are rarely on screen at once, and its two layers are
// already in step with each other by starting together.

/** The keyframes that lap in step (styles.css). */
const IN_STEP = new Set(["frizz-box-spinner-lap", "frizz-tile-badge-lap"])

/**
 * Puts every running lap on `root` or inside it on the page's clock. A ref callback, and what the offscreen
 * pause calls on an element that comes back into view.
 */
export function joinSharedLap(root: Element | null): void {
  if (!root || typeof root.getAnimations !== "function") return
  listenForNewLaps()
  for (const animation of root.getAnimations({ subtree: true })) {
    const name = (animation as Animation & { animationName?: string }).animationName
    // Only a running one: setting a paused animation's start time would start it, and take its play state
    // out of the stylesheet's hands.
    if (name && IN_STEP.has(name) && animation.playState === "running") animation.startTime = 0
  }
}

// A LAP THE STYLESHEET STARTS AGAIN, with nothing remounted. The browser makes a new animation whenever an
// element's `animation` goes away and comes back: the tile ring's turn under reduced motion (styles.css), or
// any lap under something that went `display: none` and back. No ref runs for that, so a lap that starts on
// its own is put on the clock as it starts. One listener for the page; `animationstart` fires once per
// animation, not per frame, and listening for it keeps Chrome no busier (unlike `animationiteration`, which
// makes it look in on every running animation several times a second). The new lap ran a frame on its own
// phase before this event, which is the one frame it is out of step.
let listening = false
function listenForNewLaps(): void {
  if (listening || typeof document === "undefined") return
  listening = true
  document.addEventListener(
    "animationstart",
    (event) => {
      if (IN_STEP.has(event.animationName) && event.target instanceof Element) joinSharedLap(event.target)
    },
    { capture: true },
  )
}
