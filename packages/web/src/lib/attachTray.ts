// THE PHONE'S ATTACH TRAY: the + opens a panel IN THE KEYBOARD'S PLACE (iMessage's pattern), not iOS's file
// menu straight away. The menu took focus from the prompt, the keyboard dropped, the keyboard spacer went to 0
// and the tool row fell to the bottom of the screen while the menu stayed floating where the + had been; after
// the pick Safari would not raise the keyboard again without a tap, and that tap moved everything back up. Two
// jumps for every attachment (2026-12-01).
//
// So the + hands the keyboard's slot to a tray of the keyboard's height (or its rows', where they need more:
// attachTrayDrawn), and the tool row has nothing to move for: the keyboard goes down BEHIND the tray. The tray's rows open the pickers, and when the prompt is
// tapped again the tray keeps its height until the keyboard's own inset has arrived and settled, and only then
// gives the slot back. This file is the arithmetic of that hand-off, pure so it is testable without a phone;
// Composer.tsx owns the state, PhoneAttachTray.tsx draws it.

/** `closed`: no tray. `rising`: the tray slides up, out of the layout, which stays closed until it is up
 *  (PhoneAttachTray). `open`: the tray holds the slot. `leaving`: the layout is closed again and the tray slides
 *  down under it. `yielding`: the prompt has focus again and the tray holds the slot until the keyboard settles
 *  (or none comes). */
export type AttachTrayState = "closed" | "rising" | "open" | "leaving" | "yielding"

/** The keyboard's height as last measured, and at which layout width: a keyboard read in another
 *  orientation is another keyboard. */
export interface KeyboardLatch {
  height: number
  width: number
}

/**
 * The keyboard's own height, from the composer's inset (lib/keyboardInset.ts) and the visual viewport's pan.
 * The inset is the strip the keyboard covers IN LAYOUT TERMS: `pinnedBottom - (offsetTop + height)`. When iOS
 * has panned the visual viewport to show the caret (offsetTop > 0, as in a thread's reply bar), that strip is
 * the keyboard LESS the pan. Under the keyboard that is the right spacer, but the tray outlives the keyboard,
 * and once the keyboard goes the pan ends with it: a tray latched at the inset was short by exactly the pan
 * (the likely cause of the two-row tray on an iPhone, 2026-12-01). No inset, no keyboard, whatever the pan.
 */
export function keyboardHeightFrom(inset: number, offsetTop: number): number {
  return inset > 0 ? inset + Math.max(0, offsetTop) : 0
}

/**
 * The latch after a reading of the keyboard's height (keyboardHeightFrom, never the bare inset). A reading of
 * 0 (no keyboard) keeps the last one, because the whole point is to remember a keyboard that has just gone.
 * Only SETTLED readings are passed in — the keyboard at the moment the + is tapped, or once a returning keyboard has stopped moving — never one taken while the keyboard is sliding,
 * which would latch a fraction of it.
 */
export function latchKeyboard(prev: KeyboardLatch | null, keyboard: number, width: number): KeyboardLatch | null {
  return keyboard > 0 ? { height: keyboard, width } : prev
}

// With no keyboard measured at this width (the + tapped before the prompt was ever focused, or the phone
// turned since), the tray guesses. 40% of the visible height is about a phone keyboard with its suggestion
// strip: 338px on a 390x844 iPhone against iOS's 336, 267px on a 375x667 one against 260. Never under 240px,
// shorter than any phone keyboard, and never over half the screen or 380px. Neither the guess nor a latched
// keyboard has to fit the rows: the tray is never drawn shorter than they need (attachTrayDrawn).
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
 * The height the tray is DRAWN at: the keyboard's (attachTrayHeight), but never under `floor`, what its rows
 * need with their padding and the home indicator's inset (PhoneAttachTray measures it; 0 until it has). An
 * iPhone on 2026-12-01 latched a keyboard so short the tray showed two of its four rows, the rest clipped
 * behind Safari's toolbar; whatever that reading was, the keyboard's height may only make the tray TALLER than
 * its rows. The price, where the floor wins: the tray is taller than the keyboard it replaces, and the tool
 * row rises by the difference once as it opens, instead of not moving at all. A row that never moves is not
 * worth a row that cannot be reached.
 */
export function attachTrayDrawn(trayHeight: number, floor: number): number {
  return Math.max(trayHeight, floor)
}

/**
 * Pixels under the tool row: the keyboard's inset, or the tray's height while it holds the slot. `trayHeight`
 * is the DRAWN height (attachTrayDrawn), so the slot and the tray in it are the same number. While it
 * YIELDS it is the larger of the two, so a keyboard taller than the tray (its height was a guess) pushes the
 * row up as it arrives, once, instead of the row dropping to the tray's height and then rising again.
 */
export function keyboardSlot(tray: AttachTrayState, trayHeight: number, keyboardInset: number): number {
  // A sliding tray is out of the layout: the slot is what it would be with no tray at all.
  if (tray === "closed" || tray === "rising" || tray === "leaving") return keyboardInset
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
