import type { CSSProperties } from "react"
import { PROMPT_BOX_CORNER } from "../lib/iconRhythm.ts"
import { useInPaneSidebar } from "../lib/threadPane.ts"
import { useProjectRailShowing } from "../lib/projectRail.ts"
import { Bone, PROJECT_LOADER_LABEL, useSkeletonReveal } from "./Skeleton.tsx"
import { SIDEBAR_COLUMN_CLASS } from "./Sidebar.tsx"

// A BOARD THAT IS STILL ON ITS WAY DRAWS ITS OWN SHAPE (2026-12-04), as a thread's column does
// (ThreadSkeleton.tsx). Until the first snapshot the desktop drew the Frizz mark at 96px in the middle of the
// page and the phone at 64px between its bars: a picture standing where no part of the board would be. Each
// now draws the board's parts as placeholders where they will land: the desktop's sidebar (its status row,
// the prompt box and the rail's rows), a brand-new project's centered prompt box, the phone's list of rows.
// The parts are sized from the real ones, measured on a stack (2026-12-04, sans, 1280×800 and 390×844).

/** Kept in step with Sidebar.tsx: the rail's 20px top padding, the order chip and its 12px, a band's 24px
 *  label and each 27px row. The rail is as tall as it was the last time this project drew its sidebar. */
const RAIL_TOP_PX = 20
const RAIL_CHIP_PX = 38
const RAIL_LABEL_PX = 24
const RAIL_ROW_PX = 27
/** A rail with five rows, for a project this browser has not drawn yet. */
const RAIL_DEFAULT_PX = RAIL_TOP_PX + RAIL_CHIP_PX + RAIL_LABEL_PX + 5 * RAIL_ROW_PX

/** The rail's titles, each a width of the title line, repeated down a rail longer than the list. */
const RAIL_TITLES = ["64%", "52%", "58%", "45%", "61%", "49%", "56%", "42%"]

/**
 * The desktop sidebar before the board: the StatusRow, the prompt box's frame and the rail's rows, in the
 * column the sidebar draws in (the pane's, or the page's beside a status list). `railHeight` is the rail's
 * height the last time this project's sidebar drew (lib/sidebarPresence.ts readRailHeight): the pane
 * centers the column, so a placeholder as tall as the sidebar puts the prompt box where it will stand.
 */
export function SidebarSkeleton({ railHeight }: { railHeight: number | null }) {
  const inPane = useInPaneSidebar()
  const reveal = useSkeletonReveal(PROJECT_LOADER_LABEL)
  const rail = railHeight ?? RAIL_DEFAULT_PX
  // The rail's whole height sizes the column, but only a window's worth of rows can show in it: an open Done
  // archive leaves a rail tens of thousands of pixels tall (Sidebar.tsx's virtualized band), and drawing a
  // bone for every row of it mounted thousands of them.
  const rows = Math.max(1, Math.min(
    Math.floor((rail - RAIL_TOP_PX - RAIL_CHIP_PX - RAIL_LABEL_PX) / RAIL_ROW_PX),
    Math.ceil(window.innerHeight / RAIL_ROW_PX),
  ))
  return (
    // Sidebar.tsx's own aside and column, so the pane's centering and the page's sticky column place it alike.
    <aside role="status" aria-label={PROJECT_LOADER_LABEL} data-sidebar-skeleton className={inPane ? "flex h-full w-full flex-col py-3" : SIDEBAR_COLUMN_CLASS}>
      <div className={inPane ? "flex min-h-0 min-w-0 w-full flex-col" : "flex max-h-[calc(100vh-68px)] min-h-0 min-w-0 w-full flex-col max-columns:max-h-none"}>
        <div className="mb-5 shrink-0 px-0.5">
          <StatusRowSkeleton reveal={reveal} />
          <PromptBoxSkeleton reveal={reveal} />
        </div>
        {/* The rail's scroller as Sidebar draws it, its reserved scrollbar gutter included (styles.css), so each
            row's rest time stands where the real one does. */}
        <div data-scroll-view="one" className="-mt-5 min-h-0 min-w-0 shrink overflow-y-auto overflow-x-hidden pt-5" style={{ height: rail }}>
          <div className="skeleton-reveal" style={reveal}>
            {/* The queue's order chip, an outline as RailViewChips draws it, then a band's label. */}
            <div className="mb-3 flex h-[26px] items-center pl-5">
              <div className="flex h-[26px] w-[111px] items-center gap-1.5 rounded-md border border-border/50 pl-[7px]">
                <Bone className="size-3 rounded-[3px]" />
                <Bone className="h-2 w-16 rounded-full" />
              </div>
            </div>
            <div className="flex h-6 items-center pl-5"><Bone className="h-2 w-14 rounded-full" /></div>
            {Array.from({ length: rows }, (_, i) => (
              // ThreadRow's line: the 15px status glyph in its 16px slot, the 13px/19px title, the rest time.
              <div key={i} className="flex h-[27px] items-start gap-2 pb-1 pl-5 pr-1.5 pt-1">
                <span className="flex h-[19px] w-4 shrink-0 items-center justify-center"><Bone className="size-[15px] rounded-[4px]" /></span>
                <span className="flex h-[19px] min-w-0 flex-1 items-center"><Bone className="h-2.5 rounded-full" style={{ width: RAIL_TITLES[i % RAIL_TITLES.length] }} /></span>
                <span className="flex h-[19px] items-center"><Bone className="h-2 w-5 rounded-full" /></span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </aside>
  )
}

/**
 * A brand-new project's screen before the board: FirstTaskView's centered heading, status row and prompt
 * box. Drawn where the board has never shown this browser a sidebar, which is also a project's first
 * visit: a project that turns out to have threads moves to the sidebar's layout when the board lands.
 */
export function FirstTaskSkeleton() {
  const reveal = useSkeletonReveal(PROJECT_LOADER_LABEL)
  return (
    <div role="status" aria-label={PROJECT_LOADER_LABEL} data-first-task-skeleton className="my-auto flex w-full min-w-0 flex-col py-8">
      <div className="flex w-full flex-col gap-3">
        {/* The heading's line, in its own 17px type so the line is the font's, then FirstTaskView's mb-4. */}
        <div className="skeleton-reveal mb-4 flex h-[1lh] items-center justify-center text-[17px] font-medium" style={reveal}><Bone className="h-3 w-[200px] rounded-full" /></div>
        <StatusRowSkeleton reveal={reveal} />
        <PromptBoxSkeleton reveal={reveal} />
      </div>
    </div>
  )
}

/** StatusRow's 24px line: the home mark (only while the rail, which carries its own, is hidden) and the
 *  project's crumb at the left, the GitHub door at the right. */
function StatusRowSkeleton({ reveal }: { reveal: CSSProperties }) {
  const rail = useProjectRailShowing()
  return (
    <div className="skeleton-reveal mb-2.5 flex h-6 items-center gap-3" style={reveal}>
      {!rail && <Bone className="size-3.5 rounded-[4px]" />}
      <Bone className="h-2 w-[104px] rounded-full" />
      <Bone className="ml-auto size-3.5 rounded-[4px]" />
    </div>
  )
}

/** DispatchForm's box, drawn as Composer draws its frame: the placeholder's line where its text stands, the
 *  profile chip's outline at the footer's left and the send button's square at its right, 8px in. The frame
 *  fades in with its bones: a first visit's centered box is not where a project with threads puts it, so a
 *  board that lands inside the delay must find nothing drawn there. */
function PromptBoxSkeleton({ reveal }: { reveal: CSSProperties }) {
  return (
    <div data-prompt-box-skeleton className={`skeleton-reveal relative h-[129px] ${PROMPT_BOX_CORNER} border border-border bg-bg`} style={reveal}>
      <Bone className="absolute left-3.5 top-[15px] h-2.5 w-32 rounded-full" />
      <div className="absolute bottom-2 left-2 flex h-[22px] w-32 items-center rounded-[6px] border border-border/50 px-2"><Bone className="h-2 w-[88px] rounded-full" /></div>
      <Bone className="absolute bottom-2 right-2 size-6 rounded-md" />
    </div>
  )
}

/** The phone list's placeholder rows, each a title's width and its second line's. index.html draws the same
 *  rows on a phone's board address before any script runs, from a copy bootMark.guard.test.ts holds equal. */
export const PHONE_BOARD_SKELETON_ROWS: readonly (readonly [title: string, line: string])[] = [
  ["72%", "86%"],
  ["58%", "79%"],
  ["66%", "90%"],
  ["49%", "74%"],
  ["61%", "83%"],
  ["54%", "88%"],
  ["68%", "77%"],
]

/**
 * The phone board's list before the board: MobileBoard's rows (ThreadRow there), each its status glyph,
 * its 15.5px title with the rest time at the right and its 13.5px second line, under the same hairlines.
 * As many rows as the list drew the last time this board showed it (lib/sidebarPresence.ts readPhoneRows), so
 * an empty Queue draws none; a full screen of them, fading out toward the bar so a tall screen never ends on
 * a cut row, for a board this browser has not drawn or a list that ran past them.
 */
export function PhoneBoardSkeleton({ rows }: { rows: number | null }) {
  const reveal = useSkeletonReveal(PROJECT_LOADER_LABEL)
  const shown = PHONE_BOARD_SKELETON_ROWS.slice(0, rows ?? undefined)
  const fades = shown.length === PHONE_BOARD_SKELETON_ROWS.length
  return (
    <div role="status" aria-label={PROJECT_LOADER_LABEL} data-board-skeleton className={`skeleton-reveal ${fades ? "[mask-image:linear-gradient(to_bottom,black_55%,transparent)]" : ""}`} style={reveal}>
      {shown.map(([title, line], i) => (
        <div key={i}>
          <div className="flex items-start gap-3 px-4 py-[11px]">
            <span className="flex h-[21px] w-[18px] shrink-0 items-center justify-center"><Bone className="size-[15px] rounded-[4px]" /></span>
            <span className="flex min-w-0 flex-1 flex-col gap-px">
              {/* 22px, not the type's 21: the title and the rest time share a baseline, which sets the line a
                  pixel taller than either (measured 2026-12-04). */}
              <span className="flex h-[22px] items-center gap-2.5">
                <Bone className="h-3 rounded-full" style={{ width: title }} />
                <Bone className="ml-auto h-2 w-6 shrink-0 rounded-full" />
              </span>
              <span className="flex h-[19px] items-center"><Bone className="h-2.5 rounded-full" style={{ width: line }} /></span>
            </span>
          </div>
          {i === shown.length - 1 ? null : <div className="ml-[46px] h-px bg-border/70" />}
        </div>
      ))}
    </div>
  )
}
