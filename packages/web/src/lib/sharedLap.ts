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
// back on the clock as it scrolls in (offscreenPause.ts). Under reduced motion the tile ring has no
// animation to set, and the box spinner keeps its lap, in step like the rest.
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
  for (const animation of root.getAnimations({ subtree: true })) {
    const name = (animation as Animation & { animationName?: string }).animationName
    // Only a running one: setting a paused animation's start time would start it, and take its play state
    // out of the stylesheet's hands.
    if (name && IN_STEP.has(name) && animation.playState === "running") animation.startTime = 0
  }
}
