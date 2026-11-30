// THE PHONE'S HEADER TITLE: a scope's or a project's 26px square beside its name, on one line. The board
// header (MobileBoard) and the new-thread page's header (ConsoleProjectChip PhoneProjectTitle) both draw it,
// from here, so the two headers cannot drift apart.
//
// Where the square's ink lands against the name's cap band depends on where the line falls on the device
// pixel grid, so each header measures its own and keeps its own correction beside it, at a REAL device
// scale (--force-device-scale-factor; an emulated one misreads ink): the new-thread page's square takes
// none, the board header's takes 0.025em (MobileBoard).

export const PHONE_TITLE = "flex min-w-0 max-w-full items-center gap-2.5 text-[16.5px] font-semibold leading-[21px] tracking-[-0.01em] text-fg"

/** The square beside the name, in px. */
export const PHONE_TITLE_MARK = 26
