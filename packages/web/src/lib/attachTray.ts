// THE PHONE'S ATTACH TRAY: the + opens a panel IN THE KEYBOARD'S PLACE (iMessage's pattern), not iOS's file
// menu straight away. The menu took focus from the prompt, the keyboard dropped, the keyboard spacer went to 0
// and the tool row fell to the bottom of the screen while the menu stayed floating where the + had been; after
// the pick Safari would not raise the keyboard again without a tap, and that tap moved everything back up. Two
// jumps for every attachment (2026-12-01).
//
// So the + hands the keyboard's slot to a tray of exactly the keyboard's height, and the tool row has nothing
// to move for: the keyboard goes down BEHIND the tray. The tray's rows open the pickers, and when the prompt is
// tapped again the tray keeps its height until the keyboard's own inset has arrived and settled, and only then
// gives the slot back. This file is the arithmetic of that hand-off, pure so it is testable without a phone;
// Composer.tsx owns the state, PhoneAttachTray.tsx draws it.

/** `closed`: no tray. `open`: the tray holds the slot. `yielding`: the prompt has focus again and the tray
 *  holds the slot until the keyboard's inset settles (or none comes). */
export type AttachTrayState = "closed" | "open" | "yielding"

/** The keyboard's height as last measured, and at which layout width: a keyboard read in another
 *  orientation is another keyboard. */
export interface KeyboardLatch {
  height: number
  width: number
}

/**
 * The latch after a reading. A reading of 0 (no keyboard) keeps the last one, because the whole point is to
 * remember a keyboard that has just gone. Only SETTLED readings are passed in — the inset at the moment the +
 * is tapped, or once a returning keyboard has stopped moving — never one taken while the keyboard is sliding,
 * which would latch a fraction of it.
 */
export function latchKeyboard(prev: KeyboardLatch | null, inset: number, width: number): KeyboardLatch | null {
  return inset > 0 ? { height: inset, width } : prev
}

// With no keyboard measured at this width (the + tapped before the prompt was ever focused, or the phone
// turned since), the tray guesses. 40% of the visible height is about a phone keyboard with its suggestion
// strip: 338px on a 390x844 iPhone against iOS's 336, 267px on a 375x667 one against 260. Never under 240px,
// where four 50px rows stop fitting, and never over half the screen or 380px.
const FALLBACK_SHARE = 0.4
const FALLBACK_MIN = 240
const FALLBACK_MAX = 380

/** The tray's height: the latched keyboard when it was measured at this width, else the fallback. */
export function attachTrayHeight(latch: KeyboardLatch | null, viewport: { width: number; height: number }): number {
  if (latch && latch.width === viewport.width && latch.height > 0) return latch.height
  const guess = Math.max(viewport.height * FALLBACK_SHARE, FALLBACK_MIN)
  return Math.round(Math.min(guess, viewport.height * 0.5, FALLBACK_MAX))
}

/**
 * Pixels under the tool row: the keyboard's inset, or the tray's height while it holds the slot. While it
 * YIELDS it is the larger of the two, so a keyboard taller than the tray (its height was a guess) pushes the
 * row up as it arrives, once, instead of the row dropping to the tray's height and then rising again.
 */
export function keyboardSlot(tray: AttachTrayState, trayHeight: number, keyboardInset: number): number {
  if (tray === "closed") return keyboardInset
  if (tray === "open") return trayHeight
  return Math.max(trayHeight, keyboardInset)
}

/** No keyboard 600ms after the prompt took focus back (a hardware keyboard, or a browser that raised
 *  none): the tray goes, and the row comes down to the bottom. */
export const YIELD_TIMEOUT_MS = 600
/** A returning keyboard is settled once its inset has held for this long. iOS reports it once, Android
 *  in steps as it slides; the tray goes only after the last step, with the keyboard covering it. */
export const YIELD_SETTLE_MS = 250

/** How long the yielding tray waits before it goes, given the inset it has seen so far. */
export function yieldDelay(keyboardInset: number): number {
  return keyboardInset > 0 ? YIELD_SETTLE_MS : YIELD_TIMEOUT_MS
}
