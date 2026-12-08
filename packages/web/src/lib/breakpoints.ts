// THE LAYOUT LADDER: every viewport width the app's layout changes at, in one place, narrowest first.
//
//   band     width                              class            what happens there
//   phone    ≤ 700px (or touch, ≤ 500px tall)   `phone:`         the phone shell: nav bar, one list, tab bar
//   stacked  < 800px                            `max-columns:`   the sidebar stacks above the workpane; no rail
//   columns  ≥ 800px                            `columns:`       the sidebar and the workpane side by side
//   split    ≥ 1200px                           `split:`         /full in two columns; files open beside it
//   wide     ≥ 1360px                           `wide:`          a labeled project rail shows its names; the
//                                                                    board's pane in three columns, measured on the
//                                                                    page beside the rail
//
// The window's `wide:` is the labeled rail's (ProjectRail.tsx railInsetClass, lib/projectRail.ts
// useProjectRailLabeled). The pane's three columns ask the same 1360 of the page beside the rail instead, in
// TypeScript (usePaneWide, lib/threadPane.ts), so they open at 1360 with no rail and at 1584 beside a labeled one.
//
// One more width is not a band of the page but a sheet's own: from `header-row` (640px) up, a drawer's
// header holds its title and its controls on one row (lib/threadHeaderLayout.ts).
//
// styles.css declares the CSS half: `--breakpoint-*` in its `@theme` for every band but the phone, and the
// `phone:` custom variant for the phone, whose second clause (a touch screen with no height) no single
// width can say. This module is the TypeScript half, for the `matchMedia` calls that must agree with a
// class. breakpoints.guard.test.ts fails when the two disagree, and refuses a class that spells a raw
// width (`max-[800px]:`) instead of naming its band. Until 2026-11-30 these widths were scattered:
// `max-[800px]:` 45 times, `max-[640px]:` nine times, `--breakpoint-split` in styles.css with its mirror
// in lib/sheet.ts, the phone's width in lib/mobile.ts, the pane's 1360 in lib/threadPane.ts and a bare
// 800 in ui/Sheet.tsx, and the pairs that had to agree were held together by comments saying so.
//
// HOW TAILWIND READS A NAME, which is why each value is the band's FIRST width: `--breakpoint-columns:
// 800px` gives `columns:` as `(width >= 800px)` and `max-columns:` as `(width < 800px)`. The stacked rules
// were `max-[800px]:`, which Tailwind v4 compiles to the same `(width < 800px)`, so they ended at 799 and
// the columns begin at exactly 800. Each band a `matchMedia` must agree with has its query here too
// (STACKED_QUERY, COLUMNS_QUERY, SPLIT_QUERY, WIDE_QUERY), in the same range syntax, and the guard test
// compiles the class and compares, so no call site writes a width into a query of its own.
//
// Tailwind's own `sm` (40rem), `md` (48rem) and `xl` (80rem) are left as they are and are not part of
// this ladder: they are rem, so they move with the browser's default font size where these do not, and
// the few classes that use them are local choices (a fixture's padding, the lightbox's gutter, the
// GitHub picker's labels). Fold one into a band here only when it was meant to be that band.

import { TOUCH_QUERY } from "./touch.ts"

/** The phone shell's width: a window this wide or narrower is a phone (lib/mobile.ts has the reasoning). */
export const PHONE_MAX_PX = 700
/** A touch screen this tall or shorter is a phone on its side, at any width. */
export const PHONE_LANDSCAPE_MAX_HEIGHT_PX = 500
/** A phone held sideways, by itself: for a query that already has its own width (ui/Sheet's narrow drawer). */
export const PHONE_LANDSCAPE_QUERY = `${TOUCH_QUERY} and (max-height: ${PHONE_LANDSCAPE_MAX_HEIGHT_PX}px)`
/** The `phone:` variant's query, spelled out again in styles.css, where a media query cannot read a variable. */
export const PHONE_QUERY = `(max-width: ${PHONE_MAX_PX}px), ${PHONE_LANDSCAPE_QUERY}`

/** A drawer's header holds on one row from here up; below it the title takes a row of its own. */
export const HEADER_ROW_MIN_PX = 640

/**
 * WHERE THE SIDEBAR AND THE WORKPANE STAND SIDE BY SIDE. Below it they stack, the sidebar a block above
 * the workpane, and the project rail is hidden: a tablet's layout, the same surfaces one above the other,
 * and a different question from the phone's (lib/mobile.ts).
 */
export const COLUMNS_MIN_PX = 800
/**
 * The stacked band as a query, spelled the way Tailwind compiles `max-columns:` (range syntax, so 800
 * itself is NOT in it). breakpoints.guard.test.ts compiles `max-columns:` and fails if the two differ.
 */
export const STACKED_QUERY = `(width < ${COLUMNS_MIN_PX}px)`
/**
 * Its complement, the side-by-side band, spelled the way Tailwind compiles `columns:`: what a script asks
 * when it needs to know whether the project rail is on screen. breakpoints.guard.test.ts checks it too.
 */
export const COLUMNS_QUERY = `(width >= ${COLUMNS_MIN_PX}px)`

/**
 * WHERE THE PAGE BECOMES TWO COLUMNS. Below this /full is one thread column at the drawer's own width;
 * at and above it the 50/50 rule in lib/fullLayout.ts layoutVars takes over. The same width gates a file
 * click on /full and on the board's pane (StandaloneThreadPage, ThreadPane, lib/threadPane.ts): it opens
 * beside the thread from here up, as an overlay drawer below.
 *
 * It is 1200 because 1200 is the width the split was SPECIFIED at — "600px of content, and then the
 * file takes up 600px" (maintainer 2026-08-30) — so switching exactly there keeps that reading intact
 * and gives every narrower window a transcript worth reading. Two things were wrong before:
 *
 *   • The LAYOUT split at `md` (768), where the thread column fell from 720px to 384px on one pixel of
 *     resize and then sat beside a 340px rail usually reading "Nothing running, watched or edited yet".
 *   • The FILE-CLICK gate was a separate `1000px` media query, so between 768 and 999 the rail was on
 *     screen while a file click still fell back to the overlay drawer. One number now drives both.
 *
 * A consequence worth knowing, because it is what the maintainer asked after (2026-09-02: "the chat
 * column widths are always the same in both views?"): the board's card and drawer are 720 wide, and so
 * is this column below 1200 and again at 1440+, which makes the fullscreen morph a pure translate at
 * those sizes. Between 1200 and 1440 the 50/50 rule puts this column at 600–719 against the drawer's
 * 720, so the morph rescales by up to 120px there. The two rules cannot both hold at 1200; the
 * specified 50/50 wins, and the mismatch shrinks to nothing by 1440.
 */
export const SPLIT_MIN_PX = 1200
/** `split:` as a query, spelled as Tailwind compiles it; the guard test compiles `split:` and compares. */
export const SPLIT_QUERY = `(width >= ${SPLIT_MIN_PX}px)`

/**
 * WHERE THE BOARD'S PANE IS THREE COLUMNS (maintainer 2026-11-06, "4C"): the sidebar's minimum 300, the
 * thread's 720 and the rail's 340 add up to exactly 1360, so from there on nothing has to be put away to
 * show the rail. The pane measures it on the page beside the project rail, not the window (lib/threadPane.ts
 * has what happens on either side of it). The window's 1360 is where a labeled project rail shows its names.
 */
export const WIDE_MIN_PX = 1360
/** `wide:` as a query, spelled as Tailwind compiles it; the guard test compiles `wide:` and compares. */
export const WIDE_QUERY = `(width >= ${WIDE_MIN_PX}px)`

/**
 * Every `--breakpoint-*` the stylesheet's `@theme` declares, by name, in px. The guard test holds
 * styles.css to exactly this set, so a band added on one side and not the other fails there.
 */
export const THEME_BREAKPOINTS = {
  "header-row": HEADER_ROW_MIN_PX,
  columns: COLUMNS_MIN_PX,
  split: SPLIT_MIN_PX,
  wide: WIDE_MIN_PX,
} as const
