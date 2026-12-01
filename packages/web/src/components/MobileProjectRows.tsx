import { Check, Plus } from "lucide-react"
import { useEffect, useState, type CSSProperties, type ReactNode } from "react"
import { Link } from "react-router"
import type { ProjectCard, ProjectRailCounts } from "@frizz/shared"
import { CONSOLE_LABEL, CONSOLE_PATH, projectHref } from "../lib/base-path.ts"
import { CONSOLE_SCOPE, hasAllProjects, type PhoneScope } from "../lib/phoneScope.ts"
import { useLongPress } from "../lib/longPress.ts"
import { prefersReducedMotion } from "../lib/sheet.ts"
import { HEADER_PX, UNDER_HEADER } from "../lib/phoneHeader.ts"
import { useProjectSheet } from "./MobileProjectActionsSheet.tsx"
import { InlineFolderBrowser, useAddProject, type AddProject } from "./AddProjectDialog.tsx"
import { ProjectSquare } from "./ProjectRail.tsx"

// THE PHONE'S LIST OF PROJECTS, drawn in two places: the Projects page a bare `/` shows when there is no
// board to forward to (ProjectGrid MobileProjectList), and the Projects tab of the board's bottom bar
// (MobileBoard, colinhacks/frizz#91). One component, so the two cannot come to answer "where should I go"
// differently.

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
 * the project's asks in the accent. The number is `asks`, not the rail's `queued`: the threads waiting on
 * a human answer, counted with `boardAskThread`, the rule the Pinned and Projects tab badges count with.
 *
 * `current` is the scope the board in view shows, on the Projects tab: its row wears a check, and picking
 * it again calls `onPickCurrent` instead of reloading the board it is already on.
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
          <ul className="m-0 list-none select-none p-0 [-webkit-touch-callout:none]" onContextMenu={(event) => event.preventDefault()}>
            <MobileAllProjectsRow projects={projects} counts={counts} current={current === CONSOLE_SCOPE} onClick={pickCurrent(CONSOLE_SCOPE)} />
            {projects.map((project) => (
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
 * arriving. A pane rises into place once per swap, never on mount: the board's Projects tab is `display:none`
 * while another tab is open, and CSS restarts an animation when its element is shown again, so a class left
 * on the pane would replay the rise on every visit to the tab. Without motion nothing leaves and nothing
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
 * One project's row. A long-press opens the project's sheet (MobileProjectActionsSheet): its icon, its
 * name, deleting it — what the desktop keeps in the project's dropdown.
 */
function ProjectRow({ project, home, counts, current, onClick, onLongPress }: {
  project: ProjectCard
  home: string | undefined
  counts: ProjectRailCounts | undefined
  current: boolean
  onClick: (e: React.MouseEvent) => void
  onLongPress: ((project: ProjectCard) => void) | null
}) {
  const press = useLongPress(() => onLongPress?.(project))
  return (
    <li>
      <Link
        to={projectHref(project.slug)}
        onClick={onClick}
        {...(onLongPress ? press : {})}
        data-mobile-project-row={project.slug}
        aria-current={current ? "page" : undefined}
        className={`flex min-h-[62px] select-none items-center gap-3 border-b border-border/70 px-[18px] py-2 [-webkit-touch-callout:none] active:bg-hover ${project.stale ? "opacity-60" : ""}`}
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
        <RowAsks asks={counts?.asks ?? 0} />
        {current ? <CurrentCheck /> : null}
      </Link>
    </li>
  )
}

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
 * A row's one number: the threads waiting on an answer, in the accent. What is running in a project is not
 * a reason to go there, so the row does not say (2026-11-30: a muted "N working" stood beside it).
 */
function RowAsks({ asks }: { asks: number }) {
  if (asks === 0) return null
  return (
    <span
      data-mobile-project-counts
      className={`flex h-[22px] shrink-0 items-center justify-center rounded-full bg-accent-fill text-[12.5px] font-semibold leading-none proportional-nums text-on-accent ${rowAsksWidth(asks)}`}
    >
      {/* The cap band, not the line box: centered as a line box, the digits' ink rides low (ProjectRail's
          QueueBadge has the measurement). */}
      <span style={TRIM_TO_CAP}>{asks}</span>
      <span className="sr-only"> waiting on you</span>
    </span>
  )
}

const TRIM_TO_CAP = { textBox: "trim-both cap alphabetic" } as CSSProperties

/**
 * A row's ask badge, the desktop rail's QueueBadge at list-row size (2026-12-01: it was a bare accent
 * number, which read as stray text beside the name rather than as a count). A circle for one digit, and a
 * fixed width per digit count past that, so the pill centers the digits itself and every two-digit badge
 * is the same width down the list.
 */
function rowAsksWidth(asks: number): string {
  return asks < 10 ? "w-[22px]" : asks < 100 ? "w-[29px]" : "w-[37px]"
}

/**
 * The asks a phone has to go to the Projects tab to reach: every open project's but the board's own, whose
 * are in its Queue already. None on All projects, whose Queue holds every project's. The Projects tab's
 * badge, counted with the rows' `asks`, so it is the sum of the accent numbers on every other project's row.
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
 * The scope the board in view shows. After the row's counts, at the row's right edge.
 *
 * Pulled 4px toward the badge: the check's 18px box is 3px of air each side of its ink, so the row's gap-3
 * drew 15px of ink between the pill and the tick, and the two read as unrelated (measured 2026-12-01 at
 * 393px; 11px with the pull).
 */
function CurrentCheck() {
  return (
    <span data-mobile-project-current aria-hidden className="-ml-1 -mr-0.5 flex shrink-0 text-fg">
      <Check size={18} strokeWidth={2.4} />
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
function MobileAllProjectsRow({ projects, counts, current, onClick }: {
  projects: readonly ProjectCard[]
  counts: Record<string, ProjectRailCounts> | undefined
  current: boolean
  onClick: (e: React.MouseEvent) => void
}) {
  if (!hasAllProjects(projects)) return null
  const asks = openAsks(projects, counts)
  return (
    <li>
      <Link
        to={CONSOLE_PATH}
        onClick={onClick}
        data-mobile-console-row
        aria-current={current ? "page" : undefined}
        className="flex min-h-[62px] select-none items-center gap-3 [-webkit-touch-callout:none] border-b border-border/70 px-[18px] py-2 active:bg-hover"
      >
        <AllProjectsFolder projects={projects} counts={counts} size={ROW_ICON} />
        {/* The badge is a box now, not a bare number, so it centers on the row the way a project's row
            centers it on a name and a path. (A bare number was put on the name's baseline instead: centered
            as a box, its digits rode 1.75px above the name, measured 2026-11-19.) */}
        <span className="flex min-w-0 flex-1 items-center gap-3">
          <span className="min-w-0 flex-1 truncate text-[15.5px] font-medium leading-[20px] text-fg">{CONSOLE_LABEL}</span>
          <RowAsks asks={asks} />
        </span>
        {current ? <CurrentCheck /> : null}
      </Link>
    </li>
  )
}
