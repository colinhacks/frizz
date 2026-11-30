import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Check, Plus } from "lucide-react"
import { useEffect, useState } from "react"
import { Link, useNavigate } from "react-router"
import type { ProjectCard, ProjectRailCounts } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { CONSOLE_PATH, projectHref } from "../lib/base-path.ts"
import { CONSOLE_SCOPE, type PhoneScope } from "../lib/phoneScope.ts"
import { useLongPress } from "../lib/longPress.ts"
import { AddProjectDialog } from "./AddProjectDialog.tsx"
import { useProjectSheet } from "./MobileProjectActionsSheet.tsx"
import { ProjectSquare, warmProjectPicker } from "./ProjectRail.tsx"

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

/** The phone folder's insides, the tile's at the list's 34px: 1 + 3 + 11.5 + 3 + 11.5 + 3 + 1. */
const ROW_FOLDER_ICON = 11.5
const ROW_FOLDER_INSET = 3

/**
 * The rail's counts, under the rail's key: one poll feeds the rail on a board, every tile on the grid
 * and these rows. Shared by both places that draw the list.
 */
export function useProjectCounts() {
  return useQuery({
    queryKey: ["projectsRailCounts"],
    queryFn: () => rpc.projectsRailCounts(),
    refetchInterval: 5_000,
  })
}

/**
 * The rows: "Add a project" first, then All projects (once there are two open projects for it to gather),
 * then every project. The grid's order, tile for row (ProjectGrid AddTile, AllProjectsTile).
 *
 * Each row answers "where should I go": the project's own square, its name, its path, and at the right
 * the project's asks in the accent and its Active band in muted. The accent number is `asks`, not the
 * rail's `queued`: the threads waiting on a human answer, counted with `boardAskThread`, the rule behind
 * the board header's "3 need you", so tapping a row lands on a board whose header repeats it.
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
  return (
    <>
    <ul className="m-0 list-none p-0">
      <MobileAddProjectRow />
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
    {sheet.element}
    </>
  )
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
        <RowCounts asks={counts?.asks ?? 0} running={counts?.running ?? 0} />
        {current ? <CurrentCheck /> : null}
      </Link>
    </li>
  )
}

/**
 * How long a pick stays unanswered before the row says it went to the computer. Not at once: every tap from
 * a real phone is a round trip that ends in `unavailable`, and saying "on the computer running Frizz" for
 * its length told the phone a panel had opened there when none had (colinhacks/frizz#101 review). 1.5s
 * clears a relay round trip on a slow mobile connection, and a pick still pending after it is a panel on
 * that screen. A panel nobody watches loses nothing by the wait: a second tap opens the dialog meanwhile.
 */
export const PICK_STALLED_MS = 1_500

/**
 * "ADD A PROJECT" ON A PHONE, a row in the list's own shape: a dotted square where a project's square sits,
 * the label where its name sits. The phone had no way to add one until 2026-11-30, because adding opened
 * a native folder picker on the computer running Frizz (39db08a6, 2026-09-30). Since 5a58f118 a page on
 * another machine is answered `unavailable` at once and gets the typed-path dialog, which is the rail's
 * flow, so it is the phone's too.
 *
 * FIRST IN THE LIST, as the grid's tile is first (maintainer 2026-10-10: "move the Add a project card to the
 * upper left"): after the projects it sat wherever the list happened to end. The rail's square is at the
 * bottom only because the rail pins it there, outside its scrolling band; a phone list scrolls whole, so
 * the bottom would put it off screen with a dozen projects.
 *
 * IT ASKS FOR THE PICKER FIRST, rather than opening the dialog straight away, because the SERVER knows
 * whether the picker would open on this screen and the viewport does not. A real phone always comes in
 * through the relay, a tunnel or an exposed bind, and is answered `unavailable` before anything is built
 * (router `pickerOnAnotherScreen`). A phone-sized window ON the Frizz machine (a narrow window, a device
 * emulator) gets the native panel, which is right in front of its operator and beats typing a path. The
 * one case the server cannot tell apart is an SSH port-forward from a phone, loopback at both ends: the
 * panel opens on a screen nobody is watching. So once the picker has been out for PICK_STALLED_MS the row
 * says so, and a second tap opens the dialog at any point.
 *
 * Not drawn under read and answer: the server refuses `projectPick` and `projectAdd` to such a session
 * (remote-gate.ts), so the row could only end in a refusal.
 */
function MobileAddProjectRow() {
  const readAndAnswerHost = useReadAndAnswerHost()
  const [fallback, setFallback] = useState<{ reason?: string } | null>(null)
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const pick = useMutation({
    mutationFn: () => rpc.projectPick({}),
    onSuccess: (result) => {
      if (result.kind === "picked") {
        void queryClient.invalidateQueries({ queryKey: ["projectsList"] })
        setFallback(null)
        navigate(projectHref(result.project.slug))
      } else if (result.kind === "unavailable") {
        setFallback((open) => open ?? { reason: result.reason })
      }
    },
    // A picker that throws is still a machine without a working picker, as on the rail and the grid.
    onError: (error) => setFallback((open) => open ?? { reason: error instanceof Error ? error.message : String(error) }),
  })
  const [stalled, setStalled] = useState(false)
  useEffect(() => {
    if (!pick.isPending) return
    const timer = setTimeout(() => setStalled(true), PICK_STALLED_MS)
    return () => {
      clearTimeout(timer)
      setStalled(false)
    }
  }, [pick.isPending])
  if (readAndAnswerHost) return null
  const choosing = stalled && pick.isPending && !fallback
  return (
    <li>
      <button
        type="button"
        data-mobile-add-project
        onPointerEnter={warmProjectPicker}
        onFocus={warmProjectPicker}
        onClick={() => (pick.isPending ? setFallback({}) : pick.mutate())}
        className="flex min-h-[62px] w-full items-center gap-3 border-b border-border/70 px-[18px] py-2 text-left active:bg-hover"
      >
        {/* The rail's dotted squircle at the row's 34px, its 16px plus scaled with it. Dotted, not the
            grid's dashed: at this size dashes read as a frame (ProjectRail's add square has the reason). */}
        <span
          aria-hidden
          className="flex shrink-0 items-center justify-center rounded-[30%] border-[1.5px] border-dotted border-border-strong text-muted-80"
          style={{ width: ROW_ICON, height: ROW_ICON }}
        >
          <Plus size={14} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[15.5px] font-medium leading-[20px] text-muted">
            {choosing ? "Choosing a folder…" : "Add a project"}
          </span>
          {choosing ? (
            <span data-mobile-add-project-hint className="truncate text-[12.5px] leading-[17px] text-muted-70">
              On the computer running Frizz · tap to type a path
            </span>
          ) : null}
        </span>
      </button>
      {fallback ? <AddProjectDialog reason={fallback.reason} onClose={() => setFallback(null)} /> : null}
    </li>
  )
}

function RowCounts({ asks, running }: { asks: number; running: number }) {
  if (asks === 0 && running === 0) return null
  return (
    <span data-mobile-project-counts className="flex shrink-0 items-baseline gap-2.5 whitespace-nowrap text-[13px] text-muted">
      {asks > 0 ? <span className="font-bold tabular-nums text-accent">{asks}</span> : null}
      {running > 0 ? <span className="tabular-nums">{running} working</span> : null}
    </span>
  )
}

/** The scope the board in view shows. After the row's counts, at the row's right edge. */
function CurrentCheck() {
  return (
    <span data-mobile-project-current aria-hidden className="-mr-0.5 flex shrink-0 text-fg">
      <Check size={18} strokeWidth={2.4} />
    </span>
  )
}

/**
 * THE PHONE'S WAY TO THE CONSOLE: the list's first row, the grid's "All projects" tile as a row
 * (ProjectGrid AllProjectsTile has the folder's and the two-projects rules). The phone had no way there
 * but a typed address until 2026-11-19, though its board draws the Console: the page that answers "what
 * needs me" across every project, which is what a phone is opened for. Its numbers are the rows' own,
 * summed: what awaits an answer in the accent, what is running beside it.
 */
function MobileAllProjectsRow({ projects, counts, current, onClick }: {
  projects: readonly ProjectCard[]
  counts: Record<string, ProjectRailCounts> | undefined
  current: boolean
  onClick: (e: React.MouseEvent) => void
}) {
  const open = projects.filter((p) => !p.stale)
  if (open.length < 2) return null
  let asks = 0
  let running = 0
  for (const p of open) {
    asks += counts?.[p.id]?.asks ?? 0
    running += counts?.[p.id]?.running ?? 0
  }
  const inPlay = (p: ProjectCard) => (counts?.[p.id]?.queued ?? 0) + (counts?.[p.id]?.running ?? 0)
  const shown = [...open].sort((a, b) => inPlay(b) - inPlay(a)).slice(0, FOLDER_PROJECTS)
  return (
    <li>
      <Link
        to={CONSOLE_PATH}
        onClick={onClick}
        data-mobile-console-row
        aria-current={current ? "page" : undefined}
        className="flex min-h-[62px] items-center gap-3 border-b border-border/70 px-[18px] py-2 active:bg-hover"
      >
        <span
          aria-hidden
          className="grid shrink-0 content-start rounded-[30%] border border-border bg-elevated"
          style={{ width: ROW_ICON, height: ROW_ICON, padding: ROW_FOLDER_INSET, gap: ROW_FOLDER_INSET, gridTemplateColumns: `repeat(2, ${ROW_FOLDER_ICON}px)` }}
        >
          {shown.map((project) => (
            <ProjectSquare key={project.id} project={project} size={ROW_FOLDER_ICON} />
          ))}
        </span>
        {/* One line of text, so the numbers share the name's BASELINE. Centred as two boxes, the way a
            project's row centres its numbers on a name and a path, they rode 1.75px above it (measured
            2026-11-19, 393px wide: 91.75 against 93.5). */}
        <span className="flex min-w-0 flex-1 items-baseline gap-3">
          <span className="min-w-0 flex-1 truncate text-[15.5px] font-medium leading-[20px] text-fg">All projects</span>
          <RowCounts asks={asks} running={running} />
        </span>
        {current ? <CurrentCheck /> : null}
      </Link>
    </li>
  )
}
