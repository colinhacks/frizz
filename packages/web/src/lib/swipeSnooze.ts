// PROGRESSIVE SWIPE-TO-SNOOZE ON THE PHONE BOARD (MobileBoard SwipeRow).
//
// Pulling a row left uncovers Snooze and Done side by side (SWIPE_OPEN = 152px), starting on 1h. Continuing
// past that open stop scrubs through every hour up to a day (1h..23h) and then each day up to a week
// (1d..6d, 1w), all in the house duration grammar (lib/durationLabels.ts). Releasing locks the chosen span
// onto the Snooze button as the row settles back to SWIPE_OPEN, and tapping Snooze confirms it.
//
// Pure geometry here so every detent, reverse drag, open-row nudge and rubber-band bound is unit-tested
// without a browser.

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

export const SWIPE_ACTION_W = 76
export const SWIPE_OPEN = SWIPE_ACTION_W * 2
export const SWIPE_SLOP = 10

/** Leftward drag past SWIPE_OPEN before step 0 (1h) advances to step 1 (2h). Keeps a casual open swipe
 *  cleanly on 1h instead of stepping on slight overshoot. */
export const SWIPE_STEP_CUSHION = 10
export const SWIPE_STEP_START = SWIPE_OPEN + SWIPE_STEP_CUSHION
/** Additional leftward travel per duration increment. 29 increments (2h..23h, 1d..6d, 1w) at 5px span
 *  145px (162px..302px), fitting in one thumb sweep on a 360px screen with linear 1:1 dial pacing. */
export const SWIPE_STEP_PX = 5

export interface SwipeSnoozeStep {
  /** Stable identifier and short button label in the house duration grammar ("1h".."23h", "1d".."6d", "1w"). */
  readonly value: string
  readonly label: string
  readonly durationMs: number
  readonly ariaLabel: string
}

export const SWIPE_SNOOZE_STEPS: readonly SwipeSnoozeStep[] = [
  ...Array.from({ length: 23 }, (_, i) => {
    const h = i + 1
    return { value: `${h}h`, label: `${h}h`, durationMs: h * HOUR, ariaLabel: `Snooze ${h}h` }
  }),
  ...Array.from({ length: 6 }, (_, i) => {
    const d = i + 1
    return { value: `${d}d`, label: `${d}d`, durationMs: d * DAY, ariaLabel: `Snooze ${d}d` }
  }),
  { value: "1w", label: "1w", durationMs: 7 * DAY, ariaLabel: "Snooze 1w" },
]

const MAX_STEP = SWIPE_SNOOZE_STEPS.length - 1
/** Leftward distance where the final step engages, plus a small linear margin before rubber-banding. */
const RUBBER_START = SWIPE_STEP_START + (MAX_STEP - 1) * SWIPE_STEP_PX + 8
const RUBBER_FACTOR = 0.22
const MAX_VISUAL_TRAVEL = 330

/** Exact ISO wake instant for a swipe snooze step. */
export function swipeSnoozeInstant(step: SwipeSnoozeStep, nowMs = Date.now()): string {
  return new Date(nowMs + step.durationMs).toISOString()
}

/** Which step index (0..N-1) corresponds to a leftward drag distance in pixels. */
export function swipeSnoozeStep(distancePx: number): number {
  if (distancePx < SWIPE_STEP_START) return 0
  return Math.min(MAX_STEP, 1 + Math.floor((distancePx - SWIPE_STEP_START) / SWIPE_STEP_PX))
}

/** Virtual leftward distance corresponding to an already-open row holding `step`, centered inside that
 *  step's band so post-slop leftward/rightward nudges increment or decrement by one step per SWIPE_STEP_PX. */
export function swipeSnoozeAnchor(step: number): number {
  const clamped = Math.max(0, Math.min(MAX_STEP, step))
  if (clamped === 0) return SWIPE_STEP_START - SWIPE_STEP_PX / 2
  return SWIPE_STEP_START + (clamped - 1) * SWIPE_STEP_PX + SWIPE_STEP_PX / 2
}

/** Visual translateX (<= 0) for a raw horizontal offset during drag: 1:1 through every snooze detent so
 *  picking a duration never fights the thumb, then soft rubber-banding past the max step to signal the
 *  end of the ladder. */
export function swipeDragOffset(rawDx: number, rowWidth?: number): number {
  if (rawDx >= 0) return 0
  const dist = -rawDx
  const stretched = dist <= RUBBER_START ? dist : RUBBER_START + (dist - RUBBER_START) * RUBBER_FACTOR
  const cap = rowWidth !== undefined ? Math.min(MAX_VISUAL_TRAVEL, Math.max(SWIPE_OPEN, rowWidth - 52)) : MAX_VISUAL_TRAVEL
  return -Math.min(cap, stretched)
}

/** Width of the Snooze action tile: SWIPE_ACTION_W at rest, stretching flush to the row's trailing edge
 *  whenever the user pulls past SWIPE_OPEN so no gap opens between the row and the buttons. */
export function swipeSnoozeWidth(dx: number, dragging: boolean): number {
  if (!dragging) return SWIPE_ACTION_W
  return Math.max(SWIPE_ACTION_W, -dx - SWIPE_ACTION_W)
}

/** Fill percentage (10..100) for the Snooze button's mini dial track. Starts at a visible leading pill
 *  on 1h so the track reads as a scrubbable dial on first swipe. */
export function swipeSnoozeProgress(step: number): number {
  const clamped = Math.max(0, Math.min(MAX_STEP, step))
  return 10 + Math.round((clamped / MAX_STEP) * 90)
}

/** Amber wash percentage for the Snooze button as the step climbs past 0 (1h stays neutral). */
export function swipeSnoozeWashPercent(step: number): number {
  if (step <= 0) return 0
  return 10 + Math.round((Math.min(MAX_STEP - 1, step - 1) / (MAX_STEP - 1)) * 12)
}
