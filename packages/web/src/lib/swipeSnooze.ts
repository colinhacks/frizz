import { SNOOZE_PRESETS, type SnoozePreset } from "./snooze.ts"

// PROGRESSIVE SWIPE-TO-SNOOZE ON THE PHONE BOARD (MobileBoard SwipeRow).
//
// Pulling a row left uncovers Snooze and Done side by side (SWIPE_OPEN = 152px), starting on the shortest
// preset (1h). Continuing past that open stop steps through the rest of SNOOZE_PRESETS — the exact same
// ladder the desktop SnoozeMenu and the phone's ⋯ sheet offer, so every preset that used to live behind
// Settings › Queue › Snooze length stays one swipe away without a setting. Releasing locks the chosen
// preset onto the Snooze button as the row settles back to SWIPE_OPEN, and tapping Snooze confirms it.
//
// Pure geometry here so every detent, reverse drag, open-row continuation and rubber-band bound is
// unit-tested without a browser.

export const SWIPE_ACTION_W = 76
export const SWIPE_OPEN = SWIPE_ACTION_W * 2
export const SWIPE_SLOP = 10

/** Leftward drag past SWIPE_OPEN before step 0 (1h) advances to step 1 (Tomorrow). Keeps a casual open
 *  swipe cleanly on 1h instead of flickering on slight overshoot. */
export const SWIPE_STEP_CUSHION = 14
export const SWIPE_STEP_START = SWIPE_OPEN + SWIPE_STEP_CUSHION
/** Additional leftward travel per preset increment. Four increments past 1h land at 250px, reachable in
 *  one thumb sweep on a 360px screen while keeping over 100px of the row visible for context. */
export const SWIPE_STEP_PX = 28

export interface SwipeSnoozeStep {
  readonly value: SnoozePreset
  /** Short button label in sentence case ("1h", "Tomorrow", "1d", "3d", "1w"). */
  readonly label: string
  readonly ariaLabel: string
}

export const SWIPE_SNOOZE_STEPS: readonly SwipeSnoozeStep[] = SNOOZE_PRESETS.map((preset) => ({
  value: preset.value,
  label: preset.kind === "calendar" ? preset.label[0]!.toUpperCase() + preset.label.slice(1) : preset.label,
  ariaLabel: preset.kind === "calendar" ? `Snooze until ${preset.label}, ${preset.detail}` : `Snooze ${preset.label}`,
}))

const MAX_STEP = SWIPE_SNOOZE_STEPS.length - 1
/** Leftward distance where the final preset engages, plus a small linear margin before rubber-banding. */
const RUBBER_START = SWIPE_STEP_START + (MAX_STEP - 1) * SWIPE_STEP_PX + 12
const RUBBER_FACTOR = 0.22
const MAX_VISUAL_TRAVEL = 300

/** Which preset index (0..N-1) corresponds to a leftward drag distance in pixels. */
export function swipeSnoozeStep(distancePx: number): number {
  if (distancePx < SWIPE_STEP_START) return 0
  return Math.min(MAX_STEP, 1 + Math.floor((distancePx - SWIPE_STEP_START) / SWIPE_STEP_PX))
}

/** Virtual leftward distance corresponding to an already-open row holding `step`, so dragging further left
 *  from an open row increments from `step` instead of dropping back to step 1, and dragging right dials
 *  back down before closing. */
export function swipeSnoozeAnchor(step: number): number {
  const clamped = Math.max(0, Math.min(MAX_STEP, step))
  if (clamped === 0) return SWIPE_OPEN
  return SWIPE_STEP_START + (clamped - 1) * SWIPE_STEP_PX + SWIPE_STEP_PX / 2
}

/** Visual translateX (<= 0) for a raw horizontal offset during drag: 1:1 through every snooze detent so
 *  picking a duration never fights the thumb, then soft rubber-banding past the max preset to signal the
 *  end of the ladder. */
export function swipeDragOffset(rawDx: number, rowWidth?: number): number {
  if (rawDx >= 0) return 0
  const dist = -rawDx
  const stretched = dist <= RUBBER_START ? dist : RUBBER_START + (dist - RUBBER_START) * RUBBER_FACTOR
  const cap = rowWidth !== undefined ? Math.min(MAX_VISUAL_TRAVEL, Math.max(SWIPE_OPEN, rowWidth - 56)) : MAX_VISUAL_TRAVEL
  return -Math.min(cap, stretched)
}

/** Width of the Snooze action tile: SWIPE_ACTION_W at rest, stretching flush to the row's trailing edge
 *  whenever the user pulls past SWIPE_OPEN so no gap opens between the row and the buttons. */
export function swipeSnoozeWidth(dx: number, dragging: boolean): number {
  if (!dragging) return SWIPE_ACTION_W
  return Math.max(SWIPE_ACTION_W, -dx - SWIPE_ACTION_W)
}

/** Amber wash percentage for the Snooze button as the step climbs past 0 (1h stays neutral). */
export function swipeSnoozeWashPercent(step: number): number {
  if (step <= 0) return 0
  return 10 + Math.min(MAX_STEP - 1, step - 1) * 3
}
