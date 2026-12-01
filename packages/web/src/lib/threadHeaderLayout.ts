import { PANE_HEADER_HEIGHT_CLASS } from "./paneHeaderHeight.ts"

// Keep the drawer-header breakpoints in one importable contract: the sheet gets narrow well before
// the viewport does, so its title needs a second line for fixed controls at 640px, not 520px.
//
// One row wide, the bar is the FIXED pane-header height every sheet header is, with no vertical
// padding — the row's content centres in it, and a minimum plus padding is how this header grew to
// 52.75px beside a 48px file viewer (lib/paneHeaderHeight.ts). Only the two-row wrap below 640px
// lets the height go back to auto, with its own padding, because two rows cannot fit in one bar.
export const THREAD_HEADER_CLASS = `sticky top-0 z-10 flex min-w-0 shrink-0 items-center gap-2.5 border-b border-border bg-panel px-3 ${PANE_HEADER_HEIGHT_CLASS} max-header-row:h-auto max-header-row:min-h-12 max-header-row:flex-wrap max-header-row:items-start max-header-row:gap-y-2 max-header-row:px-4 max-header-row:py-2.5`
export const THREAD_HEADER_TITLE_CLASS = "flex min-w-0 flex-1 items-center gap-2.5 pl-1 max-header-row:basis-full"
export const THREAD_HEADER_CONTROLS_CLASS = "flex shrink-0 items-center max-header-row:w-full"
