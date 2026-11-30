// THE PROJECT RAIL'S CONTROL SQUARE: the house at its head, and from 2026-11-30 the reload button and
// the Settings gear at its foot. Here rather than in ProjectRail.tsx because RestartFrizzButton draws one
// too, and ProjectRail renders RestartFrizzButton, so an import the other way would be a cycle (the same
// reason lib/statusRow.ts exists for the row's square).
//
// The project squares' own shape, 40px at `rounded-[30%]`, so a control reads as one more slot in the same
// column rather than a button bolted onto it. The house was 36px with an 8px corner until 2026-10-11, a
// visibly different rounded rect at the head of a column of identical ones (ProjectRail.tsx).
export const RAIL_ACTION =
  "relative flex h-10 w-10 shrink-0 items-center justify-center rounded-[30%] text-muted-70 outline-none transition-colors hover:bg-elevated hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60"

/** The glyph inside a rail control: the house's 17px, so the column's three glyphs weigh the same. */
export const RAIL_ICON = 17

// NO DEAD SPACE BETWEEN THE RAIL'S TARGETS. Every control is a 40px square in a 56px column, with 8px
// between squares, 21px across each hairline and 12px at the window's edges, and until 2026-11-30 a click
// in any of that hit nothing: beside a square, between two squares, between reload and the gear. Each
// target now takes the column's full width and half of every gap it borders, the whole gap where it meets
// the window's edge, so a pointer anywhere in the column is over something. The extension is a transparent
// `::before`, so it hits and hovers as its control does and paints nothing; the squares keep their places.
//
// The geometry each one reads, from ProjectRail.tsx: the nav's `py-3`, the band's `gap-2`, its `pb-1.5`,
// the add button's `mt-3`, each hairline's `my-2.5` plus its 1px, and the foot's `gap-2`.
//
// THE STRIP UNDER THE HEAD'S HAIRLINE IS THE HOUSE'S, all of it down to the band's top edge, where the list
// clips. The band is a scroll box, and anything a square reaches outside it is clipped from the hit test as
// it is from the paint, so the only target that can own that strip without ever being hidden there is the
// head. Until a review of #102 on 2026-11-30 the first square owned it instead: the band started at the
// hairline with a `pt-2.5` of its own, and the stylesheet masked that padding so the list still clipped
// 10px lower. A mask hides pixels and leaves the hit test alone, so once the band scrolled, whichever
// square had passed under the strip took a click there unseen, even one scrolled all the way out of view
// (railSettings.e2e.test.ts pins it at three scroll positions).
//
// The head's control: up to the window's top edge (the nav's 12px), the column's width (8px each side of
// the 40px square), and down to the band's top edge: the hairline's 10px margin above it, its 1px, and its
// 10px margin below, 21px, so it ends exactly where the band begins. `z-[1]` still puts it over the band,
// because Chrome checks a fractional point against a scroll box's clip by the whole pixel around it: with
// the band later in the tree and on top, a point at y=72.5, inside the house's reach and half a pixel
// above the band, went to the first square's half-gap, and that square can be the one scrolled out of
// view. A mouse lands on half pixels on a 2x screen. Measured in headless Chrome on 2026-11-30.
export const RAIL_HIT_HEAD = "z-[1] before:absolute before:-inset-x-2 before:-top-3 before:-bottom-[21px]"
// A project square (already the column's width): half of each 8px gap, and through the band's bottom
// padding from the last. The first square's upper half-gap reaches past the band's top edge, where the
// band clips it.
export const RAIL_HIT_SQUARE = "before:absolute before:inset-x-0 before:-inset-y-1 last:before:-bottom-1.5"
// Add a project: the 12px above it, and down through the foot's hairline. Each inset is 1.5px longer than
// the head's because a `::before` is placed from the PADDING box, and this square's dotted border is 1.5px.
export const RAIL_HIT_ADD = "before:absolute before:-inset-x-[9.5px] before:-top-[13.5px] before:-bottom-[12.5px]"
// Reload, the foot's first control when it shows: up to the hairline, and half the gap to the gear.
export const RAIL_HIT_RELOAD = "before:absolute before:-inset-x-2 before:-top-2.5 before:-bottom-1"
// The gear: half the gap to reload, or up to the hairline when reload is not drawn, and down to the
// window's bottom edge.
export const RAIL_HIT_GEAR = "before:absolute before:-inset-x-2 before:-top-1 first:before:-top-2.5 before:-bottom-3"
