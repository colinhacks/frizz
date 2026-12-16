// The house, usage, reload and Settings share one control at both ends of the icon rail.
export const RAIL_ACTION =
  "relative flex h-8 w-10 shrink-0 items-center justify-center rounded-[9px] text-muted-70 outline-none transition-colors hover:bg-elevated hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60"
export const RAIL_ICON = 17

// The 32px controls and 40px project squares take the full 56px column through transparent
// extensions. The band owns the 10px of padding inside each rule, so a partially clipped
// project still takes clicks right up to the divider. The fixed controls own the rules.
//
// The head's control: up to the window's top edge (the nav's 12px), the column's width (8px each side of
// the 40px square), and down to the hairline's bottom: its 10px margin and its 1px, 11px, so it ends
// exactly where the band begins. Stack the head above the band and the band above the foot so
// each edge owns the last half pixel before the next control. Chrome checks a fractional
// point against a scroll box's clip by the whole pixel around it: with the band later in the tree and on
// top, a point half a pixel above the band went to a square's half-gap. A mouse lands on half pixels on a
// 2x screen. Measured in headless Chrome on 2026-11-30.
export const RAIL_HIT_HEAD = "z-[2] before:absolute before:-inset-x-2 before:-top-3 before:-bottom-[11px]"
// A project square (already the column's width): half of each 8px gap, through the band's top padding to
// the hairline from the first, and through the band's bottom padding from the last.
export const RAIL_HIT_SQUARE = "before:absolute before:inset-x-0 before:-inset-y-1 first:before:-top-2.5 last:before:-bottom-2.5"
// Add a project, the band's last square since 2026-12-10 (it stood under the band, 12px below it, until then):
// Extend from the padding box through the 1px dotted border, then out to the band's edges and half-gap.
export const RAIL_HIT_ADD = "before:absolute before:-inset-x-[9px] before:-top-[5px] before:-bottom-[11px]"
// Usage, the foot's first control (components/QuotaBar.tsx): up across the foot's hairline and the 10px below
// it, to the band's edge, since the add square's reach stops where the band clips.
export const RAIL_HIT_USAGE = "before:absolute before:-inset-x-2 before:-top-[11px] before:bottom-0"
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
 * `pb-2`; Usage up through the foot's rule and the 8px below it; the updater's wrapper 1px each way;
 * Settings down to the window's bottom edge. The band clips at its own box, so a scrolled row's reach never
 * covers the head.
 */
export const SIDEBAR_HIT_HEAD = "z-[2] before:absolute before:-inset-x-2 before:-top-3 before:-bottom-[9px]"
export const SIDEBAR_HIT_BAND = "before:absolute before:-inset-x-2 before:-inset-y-px first:before:-top-2 last:before:-bottom-2"
export const SIDEBAR_HIT_USAGE = "before:absolute before:-inset-x-2 before:-top-[9px] before:-bottom-px"
export const SIDEBAR_HIT_RELOAD = "before:absolute before:-inset-x-2 before:-inset-y-px"
export const SIDEBAR_HIT_GEAR = "before:absolute before:-inset-x-2 before:-top-px before:-bottom-3"

// THE OPEN ROW'S LEFT BAR AND KEYBOARD FOCUS (maintainer 2026-12-15): active-vs-inactive selection with no
// outline border competing against the left edge. Open and unfocused (focus in the thread), the bar dims to
// 35% accent over the quiet hover wash; keyboard-focused (`[data-arrow-nav]:focus-visible`), the bar lights
// up to full accent at 2.5px and the wash steps up one neutral notch on the `after:` layer above the row.
// A folded band header has no left bar or status box, so it takes the same neutral wash with a faint hairline.
export const ACTIVE_ROW_MARKER =
  "pointer-events-none absolute inset-y-0 left-0 z-[1] w-[2px] bg-accent/35 transition-[background-color,width] group-has-[[data-arrow-nav]:focus-visible]:w-[2.5px] group-has-[[data-arrow-nav]:focus-visible]:bg-accent"

export const FOCUSED_ROW =
  "has-[[data-arrow-nav]:focus-visible]:after:opacity-100 has-[[data-arrow-nav]:focus-visible]:after:bg-fg/[0.075]"

export const FOCUSED_FOLD_HEADER =
  "focus-visible:bg-fg/[0.075] focus-visible:text-fg focus-visible:inset-ring focus-visible:inset-ring-fg/15"
