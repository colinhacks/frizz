// THE PHONE PAGE HEADER'S HEIGHT, in one place: the board's header (MobileBoard) draws a row of this height
// and its hairline, and whatever sticks under it (a tab's list switch, the Projects list's add row) takes
// `UNDER_HEADER` as its `top`. Two copies of 56 + 1 had already been written by 2026-12-01 (colinhacks/frizz#137).
export const HEADER_ROW_PX = 56
/** The row and its 1px hairline. */
export const HEADER_PX = HEADER_ROW_PX + 1
/** Where a sticky element under the header sits: the header plus the status bar's inset. */
export const UNDER_HEADER = `calc(${HEADER_PX}px + env(safe-area-inset-top))`

// THE BAR'S MEASURE, beside the header's for the same reason: 49px of slots over the home indicator's inset,
// and a hairline on top. The list pads its bottom by the same sum, so its last row scrolls clear of the bar,
// and index.html's boot mark stands between the two (bootMark.guard.test.ts).
export const BAR_SLOTS_PX = 49
/** The slots and their 1px hairline. */
export const BAR_PX = BAR_SLOTS_PX + 1

// A TAB'S LIST SWITCH, on the Queue and Working tabs (MobileBoard ListSwitch), which sticks at UNDER_HEADER:
// its row is the switch's 44px touch target, the 28px track with 8px above and below, then its 1px hairline.
export const LIST_SWITCH_ROW_PX = 44
