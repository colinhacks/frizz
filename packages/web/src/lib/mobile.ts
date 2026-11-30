import { useSyncExternalStore } from "react"
import { PHONE_QUERY } from "./breakpoints.ts"

// THE PHONE BREAKPOINT, and why it is not the 800px one the layout already uses.
//
// The app has had an 800px stack point for a long time (`max-columns:`, lib/breakpoints.ts): below it the
// sidebar and the workpane stop sitting side by side and stack vertically. That is a TABLET layout — the
// same surfaces, one above the other — and it is unchanged by anything here.
//
// This is a different question: below what width does the desktop's information model stop working at
// all? A 390pt viewport cannot hold a rail AND a workpane in any arrangement, so the phone gets its own
// shell (nav bar → one list → tab bar) rather than a squeezed one. 700px is where that switch happens:
// wide enough that every phone in portrait gets the phone shell, narrow enough that a small window on a
// desktop keeps the layout its user knows.
//
// A PHONE ON ITS SIDE IS WIDER THAN ANY WIDTH THAT COULD SAY SO, so the second half of the query finds it
// by what it is: a touch screen with no height. Every phone since 2020 is 844 to 956px wide in landscape
// and at most 440px tall, where the width alone handed it the desktop shell: a rail, a sidebar whose
// prompt box left room for two queue rows, and a pane of mouse-sized controls, in 393px of height
// (measured 2026-11-19 at 852x393). 500px is under every tablet's landscape height, and a desktop's
// short window keeps its layout because its pointer is fine. The on-screen keyboard does not move the
// answer: browsers shrink the visual viewport for it, and the query reads the layout viewport.
//
// The numbers and the query live in lib/breakpoints.ts with the rest of the layout ladder. styles.css
// spells the same query twice more, because a media query cannot read a variable: the `phone:` variant
// every phone-only class uses, and the rule that makes a sheet the whole screen. lib/mobile.guard.test.ts
// fails when either stops matching PHONE_QUERY.

const listeners = new Set<() => void>()
let media: MediaQueryList | null = null

function subscribe(callback: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {}
  if (!media) {
    media = window.matchMedia(PHONE_QUERY)
    // ONE MediaQueryList for the whole app, with the components subscribed to it — not one listener per
    // caller. Several surfaces ask this question (the shell, the grid, the status bar), and a query that
    // every one of them re-creates answers the same thing while costing a listener each.
    media.addEventListener("change", () => listeners.forEach((l) => l()))
  }
  listeners.add(callback)
  return () => listeners.delete(callback)
}

function snapshot(): boolean {
  return media ? media.matches : typeof window !== "undefined" && !!window.matchMedia?.(PHONE_QUERY).matches
}

/** The same answer as `useIsMobile`, for code outside React that acts on a click (lib/local-file-links). */
export function isMobileViewport(): boolean {
  return snapshot()
}

/**
 * Is this a phone-shaped viewport?
 *
 * `useSyncExternalStore` rather than a `useState` + effect pair: the effect version renders ONCE with
 * the wrong answer before it corrects itself, which on a cold load means the desktop shell mounts, binds
 * its sticky sidebar and its scroll spy, and is then thrown away — a visible flash of the wrong layout
 * on exactly the devices least able to afford it.
 */
export function useIsMobile(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => false)
}
