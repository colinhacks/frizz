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
