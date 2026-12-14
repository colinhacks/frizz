// THE PROJECT RAIL'S CONTROL SQUARE: the house at its head, and from 2026-11-30 the reload button and
// the Settings gear at its foot, with the usage gauge over them from 2026-12-09. Here rather than in
// ProjectRail.tsx because RestartFrizzButton and QuotaGauge draw one too, and ProjectRail renders both, so an
// import the other way would be a cycle (the same reason lib/statusRow.ts exists for the row's square).
//
// The project squares' own shape, 40px at `rounded-[30%]`, so a control reads as one more slot in the same
// column rather than a button bolted onto it. The house was 36px with an 8px corner until 2026-10-11, a
// visibly different rounded rect at the head of a column of identical ones (ProjectRail.tsx).
const RAIL_CONTROL =
  "relative flex w-10 shrink-0 items-center justify-center text-muted-70 outline-none transition-colors hover:bg-elevated hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60"
export const RAIL_ACTION = `${RAIL_CONTROL} h-10 rounded-[30%]`

/**
 * THE FOOT'S CONTROLS (usage, reload, the gear) are 40px wide and 32px tall, stacked with no gap between them
 * (maintainer 2026-12-10: the foot "takes way too much real estate"). They were the head's 40px squares 8px
 * apart, which with the add slot under the band came to 221px of the column's height; 96px now holds all three.
 * The 9px corner is the squares' 30% read against the shorter side, as the options page drew it.
 */
export const RAIL_FOOT_ACTION = `${RAIL_CONTROL} h-8 rounded-[9px]`

/** The glyph inside a rail control: the house's 17px, so the column's three glyphs weigh the same. */
export const RAIL_ICON = 17

// NO DEAD SPACE BETWEEN THE RAIL'S TARGETS. Every control is 40px wide in a 56px column: the house and the
// band's squares 40px tall with 8px between them, the foot's three 32px tall with none, 21px across each
// hairline and 12px at the window's edges. Until 2026-11-30 a click in any of that hit nothing: beside a
// square, between two squares, between reload and the gear. Each target now takes the column's full width
// and half of every gap it borders, the whole gap where it meets the window's edge or a hairline, so a
// pointer anywhere in the column is over something. The extension is a transparent `::before`, so it hits
// and hovers as its control does and paints nothing; the squares keep their places.
//
// The geometry each one reads, from ProjectRail.tsx: the nav's `py-3`, the band's `gap-2`, its `pt-2.5` and
// `pb-1.5`, the head hairline's `mt-2.5` plus its 1px, and the foot hairline's `my-2.5` plus its 1px.
//
// THE STRIP UNDER THE HEAD'S HAIRLINE IS THE BAND'S, and so is whatever is drawn there. The band begins at
// the hairline and clips there, so a scrolled square slides right under the rule (maintainer 2026-12-03:
// a 10px gap between the rule and the clip read as a hole the list vanished into). The band's `pt-2.5`
// seats the first square 10px under the rule at rest, and that square's upper reach runs through it to
// the rule. Once the band scrolls, the strip shows whichever square has passed under it, and that square
// takes the click there: it is drawn, so it is what the pointer is over. (Until 2026-12-03 the band
// started 10px below the hairline and the house owned the strip. Before a review of #102 on 2026-11-30
// it started at the hairline but a mask hid its padding, so a square took clicks in the strip unseen;
// with nothing masking it, the hit test and the paint now agree.)
//
// The head's control: up to the window's top edge (the nav's 12px), the column's width (8px each side of
// the 40px square), and down to the hairline's bottom: its 10px margin and its 1px, 11px, so it ends
// exactly where the band begins. `z-[1]` still puts it over the band, because Chrome checks a fractional
// point against a scroll box's clip by the whole pixel around it: with the band later in the tree and on
// top, a point half a pixel above the band went to a square's half-gap. A mouse lands on half pixels on a
// 2x screen. Measured in headless Chrome on 2026-11-30.
export const RAIL_HIT_HEAD = "z-[1] before:absolute before:-inset-x-2 before:-top-3 before:-bottom-[11px]"
// A project square (already the column's width): half of each 8px gap, through the band's top padding to
// the hairline from the first, and through the band's bottom padding from the last.
export const RAIL_HIT_SQUARE = "before:absolute before:inset-x-0 before:-inset-y-1 first:before:-top-2.5 last:before:-bottom-1.5"
// Add a project, the band's last square since 2026-12-10 (it stood under the band, 12px below it, until then):
// half the 8px gap above it, and down through the band's `pb-1.5` to the band's edge. Each inset is 1.5px longer
// than a plain square's because a `::before` is placed from the PADDING box, and this square's dotted border is
// 1.5px.
export const RAIL_HIT_ADD = "before:absolute before:-inset-x-[9.5px] before:-top-[5.5px] before:-bottom-[7.5px]"
// Usage, the foot's first control (components/QuotaBar.tsx): up across the foot's hairline and its 10px either
// side, to the band's edge, since the add square's reach stops where the band clips.
export const RAIL_HIT_USAGE = "before:absolute before:-inset-x-2 before:-top-[21px] before:bottom-0"
// Reload: flush against usage above it and the gear below it, so only the column's width.
export const RAIL_HIT_RELOAD = "before:absolute before:-inset-x-2 before:inset-y-0"
// The gear: down to the window's bottom edge.
export const RAIL_HIT_GEAR = "before:absolute before:-inset-x-2 before:top-0 before:-bottom-3"

/**
 * A row of the labeled project sidebar: a 20px mark and its name, the way a dashboard's sidebar reads
 * (Linear, Vercel). Every control in the column is one of these, so a project, the Console, the add
 * button, the updater and Settings share one height, inset and hover.
 *
 * The line box is 19px, taller than the type. A name that truncates clips at its own line box, and at
 * `leading-none` (13px) that box was 3px shorter than the sans font's 16px of ascent and descent, so it
 * cut the foot off every g, p and y (2026-12-07). 19px holds the whole font. It is odd, as 13px was, so
 * Chrome's floored half-leading puts the text on the same pixel row the icon offsets below were measured
 * against (checked: every label's text box and icon unmoved to the hundredth of a pixel).
 */
export const SIDEBAR_ROW =
  "group relative flex h-8 w-full shrink-0 items-center gap-2.5 rounded-md px-2 text-[13px] leading-[19px] outline-none transition-colors hover:bg-elevated hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60"

/**
 * A project's name at rest, and the Console's: the board's thread titles' ink (Sidebar.tsx, `text-fg/90`)
 * a step down, so the current row's `text-fg` still leads. It was `text-muted-80`, 4:1 on the dark rail
 * and hard to read (2026-12-07). Light mode lands where it was, #525252 for #595959.
 */
export const SIDEBAR_NAME_INK = "text-fg/80"

/** The pitch between two project rows, which the drag reorder steps by: the row's 32px and a 2px gap. */
export const SIDEBAR_STEP_PX = 34

/** The glyph in a labeled row's 20px icon slot (House, Plus, the gear, reload). */
export const SIDEBAR_ICON = 16

/**
 * A labeled row's 20px icon slot, lowered onto its label's cap band. MEASURED 2026-12-04 with ink-align in
 * the sans UI font at 13px, dark and light: every icon in a `SIDEBAR_ROW` sat 0.38px HIGH of its label's cap
 * band under `items-center` (a project's square, the Console folder, Plus, the gear, reload), because the
 * label's cap band sits below the middle of its line box. Text moves in whole pixels and a transform does
 * not, so the icon moves. Re-measure if the row's type size or font changes.
 */
export const SIDEBAR_ICON_SLOT = "flex w-5 shrink-0 justify-center translate-y-[0.375px]"

/** lucide's House paints its ink 0.31px above its box's center at 16px (measured as above): its extra drop. */
export const SIDEBAR_HOUSE_NUDGE = "translate-y-[0.3px]"

/**
 * The labeled rows' hit areas, which tile the column edge to edge as the RAIL_HIT_* set does for the squares
 * (2026-11-30): a click in the nav's 8px side padding, the 2px between two rows, the window's top or bottom
 * 12px, or across a hairline lands on the nearest row instead of on nothing. Each `before:` reaches exactly
 * to its neighbour's: the head over the window's top 12px and down through the 8px and the rule under it;
 * a band row 1px each way into the 2px gaps, the first up into the band's `pt-2` and the last down into its
 * `pb-1.5`; Usage up through the foot's rule and the 8px either side of it; the updater's wrapper 1px each way;
 * Settings down to the window's bottom edge. The band clips at its own box, so a scrolled row's reach never
 * covers the head.
 */
export const SIDEBAR_HIT_HEAD = "z-[1] before:absolute before:-inset-x-2 before:-top-3 before:-bottom-[9px]"
export const SIDEBAR_HIT_BAND = "before:absolute before:-inset-x-2 before:-inset-y-px first:before:-top-2 last:before:-bottom-1.5"
export const SIDEBAR_HIT_USAGE = "before:absolute before:-inset-x-2 before:-top-[17px] before:-bottom-px"
export const SIDEBAR_HIT_RELOAD = "before:absolute before:-inset-x-2 before:-inset-y-px"
export const SIDEBAR_HIT_GEAR = "before:absolute before:-inset-x-2 before:-top-px before:-bottom-3"

// A ROW THE KEYBOARD IS ON (lib/arrowNav.ts walks them) draws the hover's wash with the rail's focus ring on it
// (SIDEBAR_ROW above), both on the wash's own layer: the wash is painted ABOVE the row (Sidebar.tsx ThreadRow),
// so a ring on the link under it was all but hidden, and the browser's blue outline matched nothing else here.
export const FOCUSED_ROW =
  "has-[[data-arrow-nav]:focus-visible]:after:opacity-100 has-[[data-arrow-nav]:focus-visible]:after:inset-ring has-[[data-arrow-nav]:focus-visible]:after:inset-ring-focus-ink-60"
