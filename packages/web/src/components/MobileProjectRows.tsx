import { Ellipsis, Plus } from "lucide-react"
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import { Link } from "react-router"
import type { ProjectCard, ProjectRailCounts } from "@frizz/shared"
import { CONSOLE_LABEL, CONSOLE_PATH, projectHref } from "../lib/base-path.ts"
import { hasAllProjects } from "../lib/allProjects.ts"
import { CONSOLE_SCOPE, type PhoneScope } from "../lib/phoneScope.ts"
import { ASKS_LANDING } from "../lib/phoneTabMemory.ts"
import { useLongPress, type PressDrag } from "../lib/longPress.ts"
import { clampToSlots, heldStep, moveItem, nearestSlot, shiftFor, type RowSlot } from "../lib/railReorder.ts"
import { useProjectsReorder } from "../lib/projectsQueries.ts"
import { prefersReducedMotion } from "../lib/sheet.ts"
import { HEADER_PX, UNDER_HEADER } from "../lib/phoneHeader.ts"
import { useProjectSheet } from "./MobileProjectActionsSheet.tsx"
import { InlineFolderBrowser, useAddProject, type AddProject } from "./AddProjectDialog.tsx"
import { asksLabel, ProjectSquare } from "./ProjectRail.tsx"
import { CheckMark } from "./ui/CheckRow.tsx"
import { CountBadge } from "./CountBadge.tsx"

// THE PHONE'S LIST OF PROJECTS, drawn by the Projects page (ProjectGrid MobileProjectList), which a board's title
// opens (MobileBoard). It was also the Projects tab of the board's bottom bar from colinhacks/frizz#91 until
// 2026-12-02 (colinhacks/frizz#175).

/** `/Users/me/code/nub` → `~/code/nub`, `/Users/me` → `~`. The home prefix is noise on every row. */
export function shortPath(path: string, home: string | undefined): string {
  if (!home) return path
  if (path === home) return "~"
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

/** The home directory, only ever used to shorten a path for display, so a miss costs a longer row. */
export function homeDirOf(projects: readonly ProjectCard[] | undefined): string | undefined {
  return projects?.find((p) => p.builtin === "home")?.path
    ?? projects?.map((p) => p.path.match(/^(\/(?:Users|home)\/[^/]+)\//u)?.[1]).find(Boolean)
}

/** How many projects the All projects folder shows, two by two. */
export const FOLDER_PROJECTS = 4

/** The phone list's icon, the rail's square at list-row size. */
const ROW_ICON = 34

/** The phone folder's inset at the list's 34px, the tile's: 1 + 3 + 11.5 + 3 + 11.5 + 3 + 1. */
const ROW_FOLDER_INSET = 3

/**
 * The rows: "Add a project" first, then All projects (once there are two open projects for it to gather),
 * then every project. The grid's order, tile for row (ProjectGrid AddTile, AllProjectsTile).
 *
 * Each row answers "where should I go": the project's own square, its name, its path, and at the right
 * the project's asks in an accent badge. The number is `asks`, not the rail's `queued`: the threads waiting on
 * a human answer, counted with `boardAskThread`, the rule the badge on the board's title counts with.
 *
 * `current` is the board the page was opened from: its row wears a check where its badge would be
 * (CurrentCheck), and picking it calls `onPickCurrent`, which goes back to that board as it was left.
 */
export function MobileProjectRows({ projects, home, counts, current, onPickCurrent }: {
  projects: readonly ProjectCard[]
  home: string | undefined
  counts: Record<string, ProjectRailCounts> | undefined
  current?: PhoneScope
  onPickCurrent?: () => void
}) {
  const pickCurrent = (scope: PhoneScope) => (e: React.MouseEvent) => {
    if (scope !== current || !onPickCurrent) return
    e.preventDefault()
    onPickCurrent()
  }
  const sheet = useProjectSheet(home)
  const order = useRowReorder(projects, sheet.close)
  const add = useAddProject({ inline: true })
  const browsing = add?.browsing ?? false
  const panes = usePaneSwap(browsing ? "browser" : "projects")
  const pane = (name: Pane, body: ReactNode) => {
    const role = panes.current === name ? "current" : panes.leaving === name ? "leaving" : null
    if (!role) return null
    // Its own animation only: the rows inside it animate too (the add row's +), and theirs bubble here.
    const settle = (event: React.AnimationEvent) => {
      if (event.target !== event.currentTarget) return
      if (role === "leaving") panes.left()
      else panes.arrived()
    }
    return (
      <div
        key={name}
        data-mobile-list-pane={name}
        inert={role === "leaving"}
        aria-hidden={role === "leaving" || undefined}
        onAnimationEnd={settle}
        className={role === "leaving" ? "frizz-list-pane-out pointer-events-none absolute inset-x-0 top-0" : panes.arriving ? "frizz-list-pane-in" : ""}
      >
        {body}
      </div>
    )
  }
  return (
    <>
    <div onKeyDown={(event) => { if (event.key === "Escape" && browsing) add?.stop() }}>
      <MobileAddProjectRow add={add} />
      {/* The browser takes the projects' place rather than opening over the page: the tab bar stays live,
          so going to another tab needs nothing closed first, and the add row above both is the way back. The
          two are keyed and kept in one order, so the one leaving is the same element that was there, its
          folder and scroll intact while it fades. */}
      <div className="relative">
        {pane("projects", (
          <>
          {/* No browser menu on a long-press anywhere in the list. A project's row opens its own sheet
              (useLongPress); All projects has no actions, so its long-press does nothing, where it used to
              raise the browser's "Open in new tab" menu over the one row that had none of its own. */}
          <ul ref={order.listRef} className="m-0 list-none select-none p-0 [-webkit-touch-callout:none]" onContextMenu={(event) => event.preventDefault()}>
            <MobileAllProjectsRow projects={projects} counts={counts} current={current === CONSOLE_SCOPE} besideActions={sheet.open !== null} onClick={pickCurrent(CONSOLE_SCOPE)} />
            {order.pinned.map((project) => (
              <ProjectRow
                key={project.id}
                project={project}
                home={home}
                counts={counts?.[project.id]}
                current={current === project.slug}
                onClick={pickCurrent(project.slug)}
                onLongPress={sheet.open}
              />
            ))}
            {order.movable.map((project, index) => (
              <ProjectRow
                key={project.id}
                project={project}
                home={home}
                counts={counts?.[project.id]}
                current={current === project.slug}
                onClick={pickCurrent(project.slug)}
                onLongPress={sheet.open}
                onDrag={() => order.pickUp(project.id)}
                offset={order.offsetFor(index)}
              />
            ))}
          </ul>
          </>
        ))}
        {add ? pane("browser", <InlineFolderBrowser onClose={add.stop} stickyTop={UNDER_ADD_ROW} />) : null}
      </div>
    </div>
    {sheet.element}
    </>
  )
}

type Pane = "projects" | "browser"

// WHILE THE BROWSER IS OPEN, ONLY ITS FOLDERS SCROLL (2026-12-01). The add row sticks under the page's
// header (the board's and the Projects page's alike: lib/phoneHeader.ts), and the browser's field, way back
// and add row stick under it, so the way out and the field stay in reach however far down a folder goes.
/** The add row's height, its `min-h-[62px]` (border-box, so its hairline is inside it). */
const ADD_ROW_PX = 62
const UNDER_ADD_ROW = `calc(${HEADER_PX + ADD_ROW_PX}px + env(safe-area-inset-top))`

/** Longest a swap's animations run (styles.css frizz-list-pane-in: 90ms delay + 260ms), and some slack. */
const PANE_SWAP_MS = 400

/**
 * Which pane the list draws, the one leaving while the other arrives, and whether the current one is still
 * arriving. A pane rises into place once per swap, never on mount: the list was also the board's Projects tab
 * until 2026-12-02, `display:none` while another tab was open, and CSS restarts an animation when its element
 * is shown again, so a class left on the pane replayed the rise on every visit to the tab. Without motion nothing leaves and nothing
 * arrives: the cut is the transition.
 *
 * A swap settles on its animations' own ends, and by the clock too: a tab hidden mid-swap cancels them, which
 * fires no `animationend` (and React has no handler for `animationcancel`), and a leaving pane left mounted
 * would fade out over the list on the next visit.
 */
function usePaneSwap(pane: Pane): { current: Pane; leaving: Pane | null; arriving: boolean; left: () => void; arrived: () => void } {
  const [current, setCurrent] = useState(pane)
  const [leaving, setLeaving] = useState<Pane | null>(null)
  const [arriving, setArriving] = useState(false)
  if (current !== pane) {
    const motion = !prefersReducedMotion()
    setCurrent(pane)
    setArriving(motion)
    setLeaving(motion ? current : null)
  }
  useEffect(() => {
    if (!arriving && leaving === null) return
    const timer = setTimeout(() => {
      setArriving(false)
      setLeaving(null)
    }, PANE_SWAP_MS)
    return () => clearTimeout(timer)
  }, [current, arriving, leaving])
  return {
    current: pane,
    leaving: leaving === pane ? null : leaving,
    arriving,
    left: () => setLeaving(null),
    arrived: () => setArriving(false),
  }
}

/**
 * MOVING A PROJECT ON A PHONE: hold its row, and keep the finger moving (2026-12-02). The hold opens the
 * project's sheet as it always has; a finger that then travels past the hold's slop closes the sheet and
 * picks the row up, the way an iOS home-screen icon's menu gives way once the icon is moved. The row follows
 * the finger, the rows it passes slide aside, and the lift writes the whole order (`projectsReorder`), the
 * one the desktop rail draws from. No handles or arrows: every row would wear one for a thing done rarely,
 * and the sheet already says a hold does something.
 *
 * THE PAGE NEVER SCROLLS WHILE A ROW IS HELD (2026-12-02: "You should not be scrolling the page if I'm
 * dragging"). Not by the finger (lib/longPress.ts cancels its moves), not by a second finger (the same), and
 * not by an auto-scroll near the header or the tab bar, which the rail's drag has and this one dropped the
 * same day: a row moves within the screen it was picked up on, and a farther move is a scroll and a second drag.
 *
 * It is the rail's and the sidebar's pinned band's drag (lib/railReorder.ts), measured per row as the band's
 * is. The built-in Home stays first and does not move, as on the rail; neither do the add row and All projects.
 */
interface RowDrag {
  fromIndex: number
  toIndex: number
  deltaY: number
  /** How far a passed row slides: the held row's height. */
  step: number
  /** The list the drag picked up, which is drawn until the lift whatever the server sends meanwhile. */
  list: readonly ProjectCard[]
}

function useRowReorder(projects: readonly ProjectCard[], onPickUp: () => void): {
  listRef: RefObject<HTMLUListElement | null>
  pinned: readonly ProjectCard[]
  movable: readonly ProjectCard[]
  pickUp: (id: string) => PressDrag | null
  offsetFor: (index: number) => RowOffset | null
} {
  const listRef = useRef<HTMLUListElement>(null)
  const [drag, setDrag] = useState<RowDrag | null>(null)
  const { optimistic, write } = useProjectsReorder()
  const pinned = projects.filter((project) => project.builtin !== undefined)
  const movable = drag?.list ?? optimistic ?? projects.filter((project) => project.builtin === undefined)
  // The drag outlives the render it started in, so it reads the list and the writer from here.
  const latest = useRef({ pinned, movable, write, onPickUp })
  latest.current = { pinned, movable, write, onPickUp }

  const pickUp = (id: string): PressDrag | null => {
    const { movable: list } = latest.current
    const index = list.findIndex((project) => project.id === id)
    if (index < 0 || list.length < 2) return null
    const rows = listRef.current?.querySelectorAll<HTMLElement>(":scope > [data-mobile-project-reorderable]")
    if (!rows || rows.length !== list.length) return null
    const slots: RowSlot[] = [...rows].map((row) => {
      const box = row.getBoundingClientRect()
      return { top: box.top, height: box.height }
    })
    latest.current.onPickUp()
    navigator.vibrate?.(10)
    let startY: number | null = null
    let fingerY = 0
    let frame = 0
    // The finger's travel since the pick-up. From the pick-up, not the hold: the hold's slop is not a jump.
    const deltaFor = (clientY: number) => clampToSlots(slots, index, clientY - (startY ?? clientY))
    const apply = () => {
      frame = 0
      const deltaY = deltaFor(fingerY)
      setDrag({ fromIndex: index, toIndex: nearestSlot(slots, index, deltaY), deltaY, step: heldStep(slots, index), list })
    }
    return {
      move: (clientY) => {
        startY ??= clientY
        fingerY = clientY
        if (!frame) frame = requestAnimationFrame(apply)
      },
      end: (clientY, dropped) => {
        cancelAnimationFrame(frame)
        setDrag(null)
        if (!dropped || startY === null) return
        // From the lift itself rather than the last frame, which may not have run yet.
        const toIndex = nearestSlot(slots, index, deltaFor(clientY))
        if (toIndex === index) return
        latest.current.write(latest.current.pinned, moveItem(list, index, toIndex))
      },
    }
  }

  const offsetFor = (index: number): RowOffset | null => {
    if (!drag) return null
    if (index === drag.fromIndex) return { y: drag.deltaY, held: true }
    return { y: shiftFor(index, drag.fromIndex, drag.toIndex, drag.step), held: false }
  }
  return { listRef, pinned, movable, pickUp, offsetFor }
}

/** Where a row is drawn while another is held: `held` is the one under the finger. */
interface RowOffset {
  y: number
  held: boolean
}

/**
 * One project's row. A long-press opens the project's sheet (MobileProjectActionsSheet): its icon, its
 * name, removing it — what the desktop keeps in the project's dropdown. On a row that can move (`onDrag`),
 * carrying on from the hold moves it (useRowReorder).
 *
 * THE ⋯ AT ITS END OPENS THE SAME SHEET (2026-12-03), so no gesture is the only way to it (lib/longPress.ts):
 * a keyboard, a screen reader or a thumb that does not know about the hold reaches it there. The board's
 * title was that second door until it became the switcher to this page. It is the row's sibling, not inside
 * its link, and its 44px stands at the screen's edge under the header's gear, its ink on the gear's center.
 */
function ProjectRow({ project, home, counts, current, onClick, onLongPress, onDrag, offset }: {
  project: ProjectCard
  home: string | undefined
  counts: ProjectRailCounts | undefined
  current: boolean
  onClick: (e: React.MouseEvent) => void
  onLongPress: ((project: ProjectCard) => void) | null
  onDrag?: () => PressDrag | null
  offset?: RowOffset | null
}) {
  const press = useLongPress(() => onLongPress?.(project), { onDrag })
  const held = offset?.held === true
  return (
    <li
      data-mobile-project-reorderable={onDrag ? "" : undefined}
      data-mobile-project-held={held || undefined}
      // Held, the row is lifted off the list: the raised fill is what lifts it in the dark theme, where a
      // shadow on the near-black page does not show, and the shadow is what lifts it in the light one. Only
      // the rows sliding aside ease, and only while one is held: the lift moves every row to its new place in
      // the same commit that clears the offsets, so that must not ease.
      className={`flex items-stretch border-b border-border/70 ${held ? "relative z-10 bg-elevated shadow-lg shadow-shadow-ink/40" : ""}`}
      style={offset ? { transform: offset.y ? `translateY(${offset.y}px)` : undefined, transition: held ? undefined : "transform 160ms ease" } : undefined}
    >
      <Link
        to={projectHref(project.slug)}
        state={counts?.asks ? ASKS_LANDING : undefined}
        onClick={onClick}
        {...(onLongPress || onDrag ? press : {})}
        data-mobile-project-row={project.slug}
        aria-current={current ? "page" : undefined}
        className={`flex min-h-[62px] min-w-0 flex-1 select-none items-center gap-3 py-2 pl-[18px] [-webkit-touch-callout:none] ${onLongPress ? ROW_LINK_BEFORE_ACTIONS : "pr-[18px]"} ${held ? "" : "active:bg-hover"} ${project.stale ? "opacity-60" : ""}`}
      >
        <span className={`shrink-0 ${project.stale ? "grayscale" : ""}`}>
          <ProjectSquare project={project} size={ROW_ICON} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[15.5px] font-medium leading-[20px] text-fg">{project.name}</span>
          {/* A path keeps its END, the folder that tells it from its neighbours: the box runs right
              to left so the ellipsis lands on the left, and the isolate keeps the path itself
              left to right. Cut at the end, five projects under one parent read as one line. */}
          <span className={`truncate font-mono-keep text-[12.5px] leading-[17px] text-muted ${project.stale ? "" : "text-left [direction:rtl]"}`} title={project.path}>
            {project.stale ? "Directory is missing" : <bdi>{shortPath(project.path, home)}</bdi>}
          </span>
        </span>
        {current ? <CurrentCheck /> : <RowAsks asks={counts?.asks ?? 0} />}
      </Link>
      {onLongPress ? (
        <button
          type="button"
          data-mobile-project-actions={project.slug}
          aria-label={`${project.name}: project actions`}
          onClick={() => onLongPress(project)}
          className={`${ROW_ACTIONS_SLOT} flex select-none items-center justify-center text-muted ${held ? "" : "active:bg-hover"} ${project.stale ? "opacity-60" : ""}`}
        >
          <Ellipsis aria-hidden size={20} strokeWidth={2} />
        </button>
      ) : null}
    </li>
  )
}

// THE ⋯'S SLOT AT A ROW'S END: 44px, 2px from the screen's edge, the link stopping 4px before it. All projects
// has no actions but keeps the slot's width as its link's own padding (4 + 44 + 2), so its badge and check stand
// in the column every project row's do and the whole row still opens it: an empty slot beside the link left its
// last 46px dead to a tap.
const ROW_ACTIONS_SLOT = "mr-0.5 w-11 shrink-0"
const ROW_LINK_BEFORE_ACTIONS = "pr-1"
const ROW_LINK_OVER_ACTIONS = "pr-[50px]"

/**
 * "ADD A PROJECT" ON A PHONE, a row in the list's own shape: a dotted square where a project's square sits,
 * the label where its name sits. The phone had no way to add one until 2026-11-30, because adding opened
 * a native folder picker on the computer running Frizz (39db08a6, 2026-09-30). Since 5a58f118 a page on
 * another machine gets the folder browser, and on a touch screen the browser is what the press opens
 * (useAddProject, the rail's and the grid's flow too). Here the browser is not a dialog: it opens in the
 * list, in the projects' place, under this row (2026-12-01), so the tab bar stays live while it is open.
 *
 * FIRST IN THE LIST, as the grid's tile is first (maintainer 2026-10-10: "move the Add a project card to the
 * upper left"): after the projects it sat wherever the list happened to end. The rail's square is at the
 * bottom only because the rail pins it there, outside its scrolling band; a phone list scrolls whole, so
 * the bottom would put it off screen with a dozen projects.
 *
 * Not drawn under read and answer, which the server refuses an add (useAddProject is null).
 */
function MobileAddProjectRow({ add }: { add: AddProject | null }) {
  if (!add) return null
  const open = add.browsing
  return (
    <button
      type="button"
      data-mobile-add-project
      aria-expanded={open}
      onPointerEnter={add.warm}
      onFocus={add.warm}
      // The whole row opens the browser and closes it again: its + turns into the ×, and there is no second
      // control to close it with (2026-12-01: a Cancel beside the × was two ways to do one thing).
      onClick={open ? add.stop : add.start}
      disabled={add.choosing}
      className={`flex min-h-[62px] w-full select-none items-center gap-3 border-b px-[18px] py-2 text-left transition-colors duration-200 [-webkit-touch-callout:none] active:bg-hover disabled:opacity-50 ${open ? "sticky z-10 border-transparent bg-bg" : "border-border/70"}`}
      style={open ? { top: UNDER_HEADER } : undefined}
    >
      {/* The rail's dotted squircle at the row's 34px, its 16px plus scaled with it. Dotted, not the
          grid's dashed: at this size dashes read as a frame (ProjectRail's add square has the reason). Open,
          it is a solid square like a project's, holding the ×. */}
      <span
        aria-hidden
        className={`flex shrink-0 items-center justify-center rounded-[30%] border-[1.5px] border-border-strong transition-[background-color,color] duration-200 ${open ? "border-solid bg-elevated text-fg" : "border-dotted text-muted-80"}`}
        style={{ width: ROW_ICON, height: ROW_ICON }}
      >
        <Plus size={14} className={`transition-transform duration-[280ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none ${open ? "rotate-45" : ""}`} />
      </span>
      {/* A mouse in a phone-sized window on the Frizz machine still gets the native panel, which is in
          front of it: the grid's tile reads the same while it is out. */}
      <span className={`min-w-0 flex-1 truncate text-[15.5px] font-medium leading-[20px] transition-colors duration-200 ${open ? "text-fg" : "text-muted"}`}>
        {add.choosing ? "Choosing a folder…" : "Add a project"}
      </span>
    </button>
  )
}

/**
 * A row's one number: the threads waiting on an answer. What is running in a project is not a reason to go
 * there, so the row does not say (2026-11-30: a muted "N working" stood beside it).
 *
 * A badge, the desktop's count pill at list-row size (2026-12-01, colinhacks/frizz#146: a bare accent number
 * read as stray text beside the name rather than as a count, and the board's Projects badge that sums these
 * rows was already a pill).
 */
function RowAsks({ asks }: { asks: number }) {
  if (asks === 0) return null
  return <CountBadge count={asks} size="row" label={asksLabel(asks)} data-mobile-project-counts />
}


/**
 * The asks a phone has to go to the Projects page to reach: every open project's but the board's own, whose
 * are in its Queue already. None on All projects, whose Queue holds every project's. The badge on the
 * board's title, counted with the rows' `asks`, so it is the sum of the badges on every other project's row.
 */
export function asksElsewhere(projects: readonly ProjectCard[] | undefined, counts: Record<string, ProjectRailCounts> | undefined, scope: PhoneScope | null): number {
  if (!projects || !counts || scope === null || scope === CONSOLE_SCOPE) return 0
  return openAsks(projects, counts, scope)
}

/**
 * The asks of every open project, but `except`'s: the one sum behind All projects' number and the Projects
 * badge, so the badge cannot come to count anything the rows do not.
 */
function openAsks(projects: readonly ProjectCard[], counts: Record<string, ProjectRailCounts> | undefined, except?: string): number {
  let asks = 0
  for (const p of projects) if (!p.stale && p.slug !== except) asks += counts?.[p.id]?.asks ?? 0
  return asks
}

/**
 * The All projects folder at any size: the grid's tile (ProjectGrid AllProjectsTile), its busiest four
 * open projects two by two, insides scaled from the list's 34px. Drawn by the list's first row and by the
 * board's header on the Console, where the frame is there from the first paint and its squares fill in
 * once the registry answers.
 */
export function AllProjectsFolder({ projects, counts, size }: {
  projects: readonly ProjectCard[]
  counts: Record<string, ProjectRailCounts> | undefined
  size: number
}) {
  const inPlay = (p: ProjectCard) => (counts?.[p.id]?.queued ?? 0) + (counts?.[p.id]?.running ?? 0)
  const shown = projects.filter((p) => !p.stale).sort((a, b) => inPlay(b) - inPlay(a)).slice(0, FOLDER_PROJECTS)
  const inset = (size * ROW_FOLDER_INSET) / ROW_ICON
  // The border's 1px a side, then three insets around two squares.
  const square = (size - 2 - 3 * inset) / 2
  return (
    <span
      aria-hidden
      data-all-projects-folder
      className="grid shrink-0 content-start rounded-[30%] border border-border bg-elevated"
      style={{ width: size, height: size, padding: inset, gap: inset, gridTemplateColumns: `repeat(2, ${square}px)` }}
    >
      {shown.map((project) => (
        <ProjectSquare key={project.id} project={project} size={square} />
      ))}
    </span>
  )
}

/**
 * The scope the board in view shows, at the row's right edge IN PLACE OF its badge (maintainer 2026-12-01: the
 * check and the badge side by side read as two marks fighting for one slot). That board's asks are in its own
 * Queue tab, which is why the badge on the board's title leaves them out too (asksElsewhere).
 */
function CurrentCheck() {
  return (
    <span data-mobile-project-current aria-hidden className="-mr-0.5 flex shrink-0 text-fg">
      <CheckMark />
    </span>
  )
}

/**
 * THE PHONE'S WAY TO THE CONSOLE: the list's first row, the grid's "All projects" tile as a row
 * (ProjectGrid AllProjectsTile has the folder's and the two-projects rules). The phone had no way there
 * but a typed address until 2026-11-19, though its board draws the Console: the page that answers "what
 * needs me" across every project, which is what a phone is opened for. Its number is the rows' own,
 * summed: what awaits an answer, in the accent.
 */
function MobileAllProjectsRow({ projects, counts, current, besideActions, onClick }: {
  projects: readonly ProjectCard[]
  counts: Record<string, ProjectRailCounts> | undefined
  current: boolean
  /** The project rows end in a ⋯ (ProjectRow): this row has none, but keeps its badge and check in their column. */
  besideActions: boolean
  onClick: (e: React.MouseEvent) => void
}) {
  if (!hasAllProjects(projects)) return null
  const asks = openAsks(projects, counts)
  return (
    <li className="flex items-stretch border-b border-border/70">
      <Link
        to={CONSOLE_PATH}
        state={asks ? ASKS_LANDING : undefined}
        onClick={onClick}
        data-mobile-console-row
        aria-current={current ? "page" : undefined}
        className={`flex min-h-[62px] min-w-0 flex-1 select-none items-center gap-3 [-webkit-touch-callout:none] py-2 pl-[18px] active:bg-hover ${besideActions ? ROW_LINK_OVER_ACTIONS : "pr-[18px]"}`}
      >
        <AllProjectsFolder projects={projects} counts={counts} size={ROW_ICON} />
        {/* The badge is a box now, not a bare number, so it centers on the row the way a project's row
            centers it on a name and a path. (A bare number was put on the name's baseline instead: centered
            as a box, its digits rode 1.75px above the name, measured 2026-11-19.) */}
        <span className="flex min-w-0 flex-1 items-center gap-3">
          <span className="min-w-0 flex-1 truncate text-[15.5px] font-medium leading-[20px] text-fg">{CONSOLE_LABEL}</span>
          {current ? null : <RowAsks asks={asks} />}
        </span>
        {current ? <CurrentCheck /> : null}
      </Link>
    </li>
  )
}
