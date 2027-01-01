import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, type ButtonHTMLAttributes, type ReactNode } from "react"
import { useSnapshot } from "valtio"
import { ChevronDown, ChevronUp } from "lucide-react"
import type { ProjectCard, ThreadView } from "@frizz/shared"
import { useBoardThreads } from "../hooks.ts"
import { dealShownOrder, useLabelFilter, useLabelFilterControl, useLabelFiltered } from "../lib/threadLabels.ts"
import { loadMoreDone, useDoneList, useDoneTotal, type DoneList } from "../lib/doneHistory.ts"
import { isPinned, shelfOnly } from "../groups.ts"
import { prefs } from "../lib/prefs.ts"
import { BAND_FOLD, CONSOLE_BAND_SCOPE, setBandFolded, useBandFolds } from "../lib/sidebarBands.ts"
import { useOptimisticallySteered } from "../lib/steering.ts"
import { useOptimisticallyArchived } from "../lib/optimisticArchive.ts"
import { useOptimisticallyPinned } from "../lib/optimisticPin.ts"
import { useConsoleProjectList } from "../lib/consoleProjects.ts"
import { CONSOLE_MIRROR, writeRailHeight } from "../lib/sidebarPresence.ts"
import {
  RUNNING_CAP,
  consoleCardOrder,
  consoleDone,
  consolePinPlacements,
  consolePinned,
  consoleQueue,
  consoleRunning,
  consoleSnoozed,
  projectBlocks,
  revealConsoleBand,
  revealProjectRunning,
  setRunningExpanded,
  showMoreOfBand,
  toggleBand,
  useBandShown,
  useConsoleGroup,
  useRunningExpanded,
  type ConsoleFoldedBand,
} from "../lib/consoleBoard.ts"
import { bareSlug, keyProject, threadKey } from "../lib/threadKey.ts"
import { rpcFor } from "../api/rpc.ts"
import { dispatchMatchIds, unlandedDispatches, useConsolePendingDispatches, type PendingDispatchEntry } from "../lib/pendingDispatch.ts"
import { ProjectScope } from "../lib/projectScope.tsx"
import { STACKED_RAIL_ANCHOR_CLASS, stackedRailAnchor } from "../lib/stackedRailAnchor.ts"
import { SIDEBAR_WIDTH_CLASS } from "../lib/boardColumns.ts"
import { useInPaneSidebar } from "../lib/threadPane.ts"
import { registerSidebarRevealer } from "../lib/arrowNav.ts"
import { sameItems, sameListProps, useSameWhileEqual } from "../lib/sameWhileEqual.ts"
import { DispatchForm } from "./NewThreadModal.tsx"
import { useConsoleDispatchTarget } from "./ConsoleProjectChip.tsx"
import { ProjectSquare } from "./ProjectRail.tsx"
import { QuestionsRow } from "./QuestionsRow.tsx"
import { RailViewChips } from "./RailViewChips.tsx"
import { PinnedBand, SectionHeader, StartingRow, SubAgentRows, ThreadRow, pinWearsQueueDot, usePaneMarker } from "./Sidebar.tsx"
import { StatusRow } from "./StatusRow.tsx"

// THE CONSOLE'S SIDEBAR — a project board's sidebar, drawn from every open project at once.
//
// The same column as a project's (Sidebar.tsx): the status row and the prompt box at its top, the rows
// under them, the scroll marker opposite the card being read. What differs is what it holds, and where
// it sits:
//   · the status row draws no crumb, only the house that is the way to the grid (StatusRow.tsx); the
//     PROJECT chip, saying where a new task goes, stands in the prompt box's top-right corner, and its menu
//     is the way to a project (ConsoleProjectChip.tsx);
//   · "By status" adds Snoozed and Done under Queue and Running, collapsed until opened and paged behind
//     "Show more" (lib/consoleBoard.ts); "By project" stays Queue and Running alone, what needs the
//     operator now;
//   · a chip choosing between the two groupings, "By status" and "By project", in front of the queue
//     order's chip that every board has (RailViewChips.tsx);
//   · BOTH groupings lift every pinned thread into a collapsible Pinned band at the top (lib/consoleBoard.ts
//     PINS), drawn and dragged like a project board's, each row wearing its project square.
//
// It sits where a project's does, centred in the window by the one-thread pane (ThreadPane.tsx). It opened
// 70px down instead while a Projects | Console pill stood above it, until 2026-11-10.

export const CONSOLE_SIDEBAR_COLUMN_CLASS =
  `sticky top-0 self-start h-screen ${SIDEBAR_WIDTH_CLASS} flex flex-col pb-4 max-columns:static max-columns:h-auto max-columns:pt-16`

/**
 * A 16px project square beside a 19px title line: the half-step that centres it on the line.
 *
 * `-mr-1` sits it 4px closer to the status squircle than the row's `gap-2` spaces the squircle from the
 * title, so the square and the squircle read as one pair (maintainer 2026-10-20, option E of
 * console-row-gap-mockup-fixture.tsx). MEASURED on that sheet: the square's ink fills its
 * box and the 15px squircle is centred in a 16px slot, so square → squircle is 4.5px of ink and
 * squircle → title stays 8.5px. The placeholder for a project the list no longer names takes the same
 * trim, so its row's title starts where every other row's does.
 */
function RowSquare({ project }: { project: ProjectCard | undefined }) {
  if (!project) return <span aria-hidden className="-mr-1 h-4 w-4 shrink-0" />
  return (
    <span className="-mr-1 mt-[1.5px] shrink-0" title={project.name}>
      <ProjectSquare project={project} size={16} />
    </span>
  )
}

// Snoozed's and Done's folds, one function per band, so a memoized SectionHeader keeps the same onToggle
// (Pinned, Queue and Running fold through lib/sidebarBands.ts BAND_FOLD).
const FOLD_CONSOLE_BAND: Record<ConsoleFoldedBand, () => void> = { snoozed: () => toggleBand("snoozed"), done: () => toggleBand("done") }

export function ConsoleSidebar() {
  // Untracked, like the project rail's (hooks.ts useBoardThreads): this board is EVERY project's.
  const boardThreads = useBoardThreads()
  const unfiltered = useOptimisticallyPinned(useOptimisticallyArchived(useOptimisticallySteered(boardThreads)))
  // THE LABEL FILTER, as on a project's board (Sidebar.tsx): every band below is drawn from the threads
  // carrying one of the picked labels, in any project, and so are their counts.
  const labelControl = useLabelFilterControl()
  const labelFilter = useLabelFilter()
  const filtering = labelFilter.length > 0
  const all = useLabelFiltered(unfiltered, labelFilter)
  const direction = useSnapshot(prefs).queueOrder
  const group = useConsoleGroup()
  // Pinned, Queue and Running folds, remembered for All projects like a project's own (lib/sidebarBands.ts).
  const folds = useBandFolds()
  const { projects, bySlug } = useConsoleProjectList()
  const order = useMemo(() => projects.map((project) => project.slug), [projects])
  const waiting = consoleCardOrder(consoleQueue(all, direction), group, order)
  const running = consoleRunning(all)
  // Both groupings share the same shelf. Opted-in pins keep their regular Queue position too.
  const pinned = useMemo(() => consolePinned(all), [all])
  const queueRows = waiting.filter((t) => !shelfOnly(t))
  const runningRows = running.filter((t) => !isPinned(t))
  // A drag in a filtered Pinned band deals the rows it shows back into their slots (dealShownOrder).
  // The same list until a pin moves, so the reorder it makes does not draw the band again (PinnedBand).
  const everyPin = useSameWhileEqual(useMemo(() => (filtering ? consolePinned(unfiltered) : pinned), [filtering, unfiltered, pinned]), sameItems)
  const reorderEveryPin = useConsolePinReorder(everyPin)
  const reorderPins = useCallback(
    (ids: readonly string[]) => reorderEveryPin(filtering ? dealShownOrder(everyPin.map((t) => t.id), ids) : ids),
    [filtering, everyPin, reorderEveryPin],
  )
  // A dispatch from the prompt box above, drawn as the Running row it is about to become — the project
  // sidebar's own treatment (Sidebar.tsx StartingRow). With the "Starting thread…" card that stood under
  // this box instead, every row moved down 93px at the click and back up when the call answered, and the
  // thread's own row landed under the card in between (recorded 2026-10-13, three runs per grouping).
  // The board's ids are only gathered while one is pending.
  const pending = useConsolePendingDispatches()
  // A thread being dispatched carries no label yet, so a filtered rail leaves its row out as it would the thread.
  const starting = useMemo(() => (pending.length === 0 || filtering ? [] : unlandedDispatches(pending, dispatchMatchIds(unfiltered))), [pending, unfiltered, filtering])
  const runningCount = runningRows.length + starting.length
  const nothingOpen = pinned.length === 0 && queueRows.length === 0 && runningCount === 0
  const blocks = useMemo(
    () => (group === "project" ? projectBlocks(queueRows, runningRows, order, starting) : []),
    [group, queueRows, runningRows, order, starting],
  )
  // "By status" only. Done is asked once per settled list, not once per delta (consoleBoard.ts consoleDone).
  const snoozed = useMemo(() => (group === "status" ? consoleSnoozed(all) : []), [group, all])
  const doneBand = useMemo(() => (group === "status" ? consoleDone(all) : []), [group, all])
  // Each project's board holds only its newest Done threads (lib/doneHistory.ts): the band draws the
  // merged list down to where every project's rows are known, and its count is the servers'.
  const done = useDoneList(doneBand, boardThreads)
  // Filtered, the band counts the rows it has read, as a project's does (Sidebar.tsx).
  const doneTotalUnfiltered = useDoneTotal(doneBand.length, boardThreads)
  const doneTotal = filtering ? done.rows.length : doneTotalUnfiltered
  const { railRef, activeId } = usePaneMarker()
  const revealStateRef = useRef({ pinned, queueRows, runningRows, snoozed, doneRows: done.rows, blocks, group, folds })
  revealStateRef.current = { pinned, queueRows, runningRows, snoozed, doneRows: done.rows, blocks, group, folds }
  useEffect(() => registerSidebarRevealer((slug) => {
    const s = revealStateRef.current
    // A pin with a Queue row too is revealed through the Queue, where the pane's marker stands.
    if (s.group === "status" && s.queueRows.some((t) => t.id === slug)) {
      if (!s.folds.queue) return false
      setBandFolded("queue", false, CONSOLE_BAND_SCOPE)
      return true
    }
    if (s.pinned.some((t) => t.id === slug)) {
      if (!s.folds.pinned) return false
      setBandFolded("pinned", false, CONSOLE_BAND_SCOPE)
      return true
    }
    if (s.group === "status") {
      if (s.runningRows.some((t) => t.id === slug)) {
        if (!s.folds.running) return false
        setBandFolded("running", false, CONSOLE_BAND_SCOPE)
        return true
      }
      const snoozedAt = s.snoozed.findIndex((t) => t.id === slug)
      if (snoozedAt !== -1) return revealConsoleBand("snoozed", snoozedAt)
      const doneAt = s.doneRows.findIndex((t) => t.id === slug)
      if (doneAt !== -1) return revealConsoleBand("done", doneAt)
      return false
    }
    for (const block of s.blocks) {
      const at = block.running.findIndex((t) => t.id === slug)
      if (at !== -1 && block.starting.length + at >= RUNNING_CAP) return revealProjectRunning(block.project)
    }
    return false
  }), [])
  // The rail's height, for the placeholder the next load draws before the board (BoardSkeleton.tsx), as
  // Sidebar.tsx keeps its project's.
  useEffect(() => {
    if (railRef.current) writeRailHeight(CONSOLE_MIRROR, railRef.current.scrollHeight)
  })
  // By status and by project are two different lists, so a switch opens the new one at its top
  // (scrollViews.guard.test.ts). Its chip is the list's first item, so this is seldom far.
  useLayoutEffect(() => {
    if (railRef.current) railRef.current.scrollTop = 0
  }, [group, railRef])

  const inPane = useInPaneSidebar()
  // ONE SQUARE PER PROJECT, the same element for as long as the list is the same list, so a memoized ThreadRow
  // skips a delta to another thread. A square made per row on each render was a new `leading` on every row,
  // and every board delta re-rendered every row of All projects with it, the Pinned band's included, until
  // 2026-12-18 (phoneBoardPush.e2e.test.ts pins it beside the phone's lists).
  const square = useMemo(() => {
    const squares = new Map<string, ReactNode>()
    return (t: ThreadView) => {
      const slug = keyProject(t.id) ?? ""
      let el = squares.get(slug)
      if (el === undefined) squares.set(slug, (el = <RowSquare project={bySlug.get(slug)} />))
      return el
    }
  }, [bySlug])
  // `dated`: the row carries the rest-time column. Waiting rows do, and Snoozed rows too, as on a project's
  // board (Sidebar.tsx): a parked row says nothing else on the rail. Running and Done rows do not.
  // `dot`: the yellow queue dot, for a waiting row with no Queue label over it — By project's blocks, which
  // draw each project's waiting rows straight above its running ones. The Pinned band draws its own.
  // Either way the open row never draws it (ThreadRow).
  const row = useCallback((t: ThreadView, opts: { square: boolean; waiting: boolean; dated?: boolean; dot?: boolean }) => (
    <div key={t.id}>
      <ThreadRow
        t={t}
        // Whatever band it stands in: the pane shows running and done threads too, and a thread sent from
        // the pane stays open there as its row moves to Running. (It marked waiting rows alone while the
        // marker followed the queue's cards, which only waiting threads had.)
        active={activeId === t.id}
        // A pinned row keeps its rest time too: its pin shows only on hover, as the unpin (ThreadRow).
        restedAge={opts.dated ?? opts.waiting}
        leading={opts.square ? square(t) : undefined}
        queueDot={opts.dot}
      />
      <SubAgentRows parent={t.id} subAgents={t.subAgents} />
    </div>
  ), [activeId, square])
  const startingRow = useCallback((entry: PendingDispatchEntry, opts: { square: boolean }) => (
    <StartingRow key={`starting-${entry.key}`} entry={entry} leading={opts.square ? <RowSquare project={bySlug.get(entry.project ?? "")} /> : undefined} />
  ), [bySlug])
  // By project's running rows and their starting ones, the same functions while `row` is, so a block whose
  // rows did not move skips (RunningRows).
  const runningRow = useCallback((t: ThreadView) => row(t, { square: false, waiting: false }), [row])
  const startingBlockRow = useCallback((entry: PendingDispatchEntry) => startingRow(entry, { square: false }), [startingRow])
  // By status's Snoozed and Done rows, stable for FoldedBand's reason.
  const snoozedRow = useCallback((t: ThreadView) => row(t, { square: true, waiting: false, dated: true }), [row])
  const doneRow = useCallback((t: ThreadView) => row(t, { square: true, waiting: false }), [row])

  return (
    <aside
      ref={inPane ? undefined : stackedRailAnchor}
      className={inPane ? "flex h-full w-full flex-col pt-3" : `${CONSOLE_SIDEBAR_COLUMN_CLASS} ${STACKED_RAIL_ANCHOR_CLASS}`}
      data-console-sidebar
    >
      <div className={inPane ? "flex min-h-0 min-w-0 w-full flex-1 flex-col" : "flex min-h-0 min-w-0 w-full flex-1 flex-col max-columns:max-h-none"}>
        <div className="mb-5 shrink-0 px-0.5">
          <ConsoleDispatch />
        </div>
        {/* The list scrolls BEHIND the prompt box, as a project's does (Sidebar.tsx): its scroll edge is
            the box's bottom edge, and the 20px between them is the list's own top padding. The view chips
            are the list's first item, so they scroll away with the rows rather than standing fixed over
            them (2026-10-20). Every scroller here keeps a 7px scrollbar gutter (styles.css, `--sbw`), which inside
            the list would leave anything spanning it 7px short of the prompt box's right edge. So the list
            reaches 7px past the column, its scrollbar standing in the gap beside it, and the rows take the
            7px back. In the pane the list also runs to the window's bottom edge, the column's 12px below it
            added to its own padding (ThreadPane.tsx boardTop). */}
        <div ref={railRef} data-sidebar-rail data-scroll-view={group} className={`-mt-5 -mr-[var(--sbw)] min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden pt-5 ${inPane ? "scroll-pb-3 pb-[52px]" : "pb-10 max-columns:mr-0 max-columns:overflow-y-visible"}`}>
          <RailViewChips group={group} queued={queueRows.length > 0} labels={labelControl} />
          {/* Every project's questions, as on a project's board (QuestionsRow.tsx). */}
          <div className={inPane ? "mr-[var(--sbw)]" : "mr-[var(--sbw)] max-columns:mr-0"}>
            <QuestionsRow followed={!nothingOpen || blocks.length > 0 || snoozed.length > 0 || doneTotal > 0} />
          </div>
          {/* The rows keep the column's measure, out of the scrollbar's gutter (above). */}
          <div className={inPane ? "mr-[var(--sbw)]" : "mr-[var(--sbw)] max-columns:mr-0"}>
            {/* PINNED — every pinned thread across every project, in any state, ordered by its pin instant
                and dragged to rearrange. Collapsible (and remembered for All projects, lib/sidebarBands)
                since 2026-12-01, here first because every project's pins gather in one band. Shown in both
                groupings above the rest of the list; in By status, Snoozed and Done draw their own rules
                above themselves when Queue and Running are empty. */}
            {pinned.length > 0 && (
              <section aria-label="Pinned" data-console-pinned>
                <SectionHeader
                  label="Pinned"
                  count={pinned.length}
                  collapsed={folds.pinned}
                  onToggle={BAND_FOLD.pinned}
                  dot={folds.pinned && pinned.some(pinWearsQueueDot)}
                />
                {!folds.pinned && (
                  <PinnedBand
                    threads={pinned}
                    railRef={railRef}
                    activeId={activeId}
                    leading={square}
                    // By project draws every waiting row in its project's block, which never folds.
                    queueFolded={group === "status" && folds.queue}
                    onReorder={reorderPins}
                  />
                )}
                {(group === "status" ? queueRows.length + runningCount > 0 : blocks.length > 0) && (
                  <hr className="my-3 border-border/50" />
                )}
              </section>
            )}
            {group === "status" ? (
              <>
                {queueRows.length + runningCount > 0 && (
                  <>
                    {/* Collapsible since 2026-12-17, open by default, and remembered for All projects. */}
                    {queueRows.length > 0 && (
                      <SectionHeader label="Queue" count={queueRows.length} collapsed={folds.queue} onToggle={BAND_FOLD.queue} />
                    )}
                    {!folds.queue && queueRows.map((t) => row(t, { square: true, waiting: true }))}
                    {runningCount > 0 && queueRows.length > 0 && <hr className="my-3 border-border/50" />}
                    {/* Collapsible, open by default, and remembered for All projects as a project board's
                        Running fold is for its project (lib/sidebarBands.ts). "By project" has no Running
                        label to fold: each block caps its own running rows behind "Show more" (RunningRows). */}
                    {runningCount > 0 && (
                      <SectionHeader
                        label="Running"
                        count={runningCount}
                        collapsed={folds.running}
                        onToggle={BAND_FOLD.running}
                      />
                    )}
                    {!folds.running && (
                      <>
                        {/* Newest first, the band's own order: a thread that starts lands at the top. */}
                        {[...starting].reverse().map((entry) => startingRow(entry, { square: true }))}
                        {runningRows.map((t) => row(t, { square: true, waiting: false }))}
                      </>
                    )}
                  </>
                )}
                {/* SNOOZED and DONE — collapsed until opened, then a page at a time (lib/consoleBoard.ts). Each
                    draws its own rule when a band stands above it, as on a project's board; neither has
                    queue cards, so neither row is ever the scroll marker. */}
                <FoldedBand band="snoozed" label="Snoozed" rule={!nothingOpen} threads={snoozed} render={snoozedRow} />
                <FoldedBand band="done" label="Done" rule={!nothingOpen || snoozed.length > 0} threads={done.rows} total={group === "status" ? doneTotal : 0} more={done.more} loading={done.loading} failed={done.failed} render={doneRow} />
              </>
            ) : (
              blocks.map((block, i) => (
                <section key={block.project} aria-label={bySlug.get(block.project)?.name ?? block.project} data-console-project={block.project}>
                  {i > 0 && <hr className="my-3 border-border/50" />}
                  <ProjectHeader project={bySlug.get(block.project)} slug={block.project} />
                  {block.waiting.map((t) => row(t, { square: false, waiting: true, dot: true }))}
                  <RunningRows
                    project={block.project}
                    rows={block.running}
                    starting={block.starting}
                    render={runningRow}
                    renderStarting={startingBlockRow}
                  />
                </section>
              ))
            )}
          </div>
        </div>
      </div>
    </aside>
  )
}

/**
 * How a drag in All projects' Pinned band is written. The band spans projects, so the browser works out
 * the new instants (lib/consoleBoard.ts consolePinPlacements) — usually one row's — and sends each project
 * its own share. Instants it has sent and the board has not shown yet stand in for the board's, so a
 * second drag made before the first lands is placed against the order on screen, not the one before it.
 */
function useConsolePinReorder(pinned: readonly ThreadView[]): (ids: readonly string[]) => Promise<unknown> {
  const pinnedRef = useRef(pinned)
  pinnedRef.current = pinned
  const sent = useRef(new Map<string, string>())
  return useCallback((ids: readonly string[]) => {
    for (const [id, at] of sent.current) {
      const t = pinnedRef.current.find((x) => x.id === id)
      if (!t || t.pinnedAt === at) sent.current.delete(id)
    }
    const shelf = pinnedRef.current
      .map((t) => (sent.current.has(t.id) ? { ...t, pinnedAt: sent.current.get(t.id) } : t))
      .sort((a, b) => (a.pinnedAt ?? "").localeCompare(b.pinnedAt ?? "") || a.id.localeCompare(b.id))
    const writes = consolePinPlacements(shelf, ids)
    const byProject = new Map<string, { slug: string; at: string }[]>()
    for (const write of writes) {
      const project = keyProject(write.id)
      if (!project) continue
      sent.current.set(write.id, write.at)
      let pins = byProject.get(project)
      if (!pins) byProject.set(project, (pins = []))
      pins.push({ slug: bareSlug(write.id), at: write.at })
    }
    const calls = [...byProject].map(([project, pins]) =>
      rpcFor(project).placePinnedThreads({ pins }).catch((error: unknown) => {
        for (const pin of pins) sent.current.delete(threadKey(project, pin.slug))
        throw error
      }),
    )
    return Promise.all(calls)
  }, [])
}

/**
 * A project's block header: its square where the rows' indicators sit, then its name. No count — the
 * rows under it are the count (maintainer 2026-10-11).
 */
//
// Memoized: its project is the list's own object, the same until the list changes, so a board delta passes
// it by. It re-rendered with every delta until 2026-12-18, its square and tooltip with it.
const ProjectHeader = memo(function ProjectHeader({ project, slug }: { project: ProjectCard | undefined; slug: string }) {
  return (
    <div className="flex min-w-0 items-start gap-2 pb-[3px] pl-5 pr-1.5 pt-1" data-console-project-header>
      {project ? (
        <span className="mt-[1.5px] shrink-0">
          <ProjectSquare project={project} size={16} />
        </span>
      ) : null}
      <span className="min-w-0 truncate text-[12.5px] font-semibold leading-[19px] text-fg/85">{project?.name ?? slug}</span>
    </div>
  )
})

/**
 * A project's running rows, the first RUNNING_CAP of them until the operator asks for the rest. A long
 * run of spinners is the least actionable thing in the column — nothing in it is waiting on anyone — so
 * it must not push the next project's queue off the screen (maintainer 2026-10-11). Three keeps a busy project's block about
 * as tall as a queue of three.
 */
//
// Memoized on its rows: the block's lists are rebuilt on every board delta, so they are compared row by row
// (lib/sameWhileEqual.ts sameListProps), and a block re-renders only when one of its own threads moves.
// `render` and `renderStarting` are the sidebar's stable callbacks. Every block re-rendered with every delta
// until 2026-12-18.
const RunningRows = memo(function RunningRows({
  project,
  rows,
  starting,
  render,
  renderStarting,
}: {
  project: string
  rows: ThreadView[]
  starting: PendingDispatchEntry[]
  render: (t: ThreadView) => ReactNode
  renderStarting: (entry: PendingDispatchEntry) => ReactNode
}) {
  const expanded = useRunningExpanded(project)
  // A thread that is starting is one of the running rows already, for the cap as for the eye: it takes
  // the top place its own row will land in (newest first), so the cap cuts the same rows before the row
  // lands as after.
  const total = starting.length + rows.length
  const capped = total > RUNNING_CAP
  const room = capped && !expanded ? RUNNING_CAP : total
  const shownStarting = [...starting].reverse().slice(0, room)
  const shown = rows.slice(0, room - shownStarting.length)
  return (
    <>
      {shownStarting.map(renderStarting)}
      {shown.map(render)}
      {capped ? (
        <ShowMoreButton less={expanded} aria-expanded={expanded} data-console-show-more={project} onClick={() => setRunningExpanded(project, !expanded)} />
      ) : null}
    </>
  )
}, sameListProps)

/**
 * "Show more" under a list cut short, and "Show less" once a project's running rows are all out. Its
 * chevron sits in the indicator column, so the words start where the titles above them do; under rows
 * that lead with a project square, `leading` holds that square's place (RowSquare's placeholder).
 */
function ShowMoreButton({ less = false, leading, ...rest }: { less?: boolean; leading?: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...rest}
      className="flex w-full items-center gap-2 rounded-md pb-1 pl-5 pr-1.5 pt-1 text-left text-[12px] leading-[19px] text-muted-70 outline-none transition-colors hover:bg-hover hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60"
    >
      {leading}
      <span className="flex h-[19px] w-4 shrink-0 items-center justify-center">
        {less ? <ChevronUp size={12} aria-hidden /> : <ChevronDown size={12} aria-hidden />}
      </span>
      {less ? "Show less" : "Show more"}
    </button>
  )
}

/**
 * "By status"'s Snoozed or Done band: absent when empty, collapsed until its header is clicked, and then
 * BAND_PAGE rows at a time, each "Show more" adding the next page (lib/consoleBoard.ts). Collapsing it
 * again starts it over at one page.
 */
//
// DONE IS NOT ALL ON THE BOARD: each project's board holds its newest Done threads (lib/doneHistory.ts).
// `total` is the band's true size and `more` says older rows are still on the servers, so "Show more"
// stays while they are, and reads the next page when the rows drawn reach the rows read.
//
// Memoized on its rows, compared one by one, as RunningRows is: a folded band, the usual case, otherwise
// re-rendered with every board delta for a header that had not moved.
const FoldedBand = memo(function FoldedBand({ band, label, rule, threads, total, more = false, loading = false, failed = false, render }: { band: ConsoleFoldedBand; label: string; rule: boolean; threads: readonly ThreadView[]; total?: number; more?: boolean; loading?: DoneList["loading"]; failed?: DoneList["failed"]; render: (t: ThreadView) => ReactNode }) {
  const shown = useBandShown(band)
  const count = total ?? threads.length
  // Rows drawn past the rows read: read more, and keep reading until the page is full or nothing is left.
  // Re-asked as each page lands, not only when the rows grow: a page can hold nothing but children of a
  // thread on an older page, which draws no row here (Pullfrog on #224, 4d552cf: one archived parent
  // under 350 newer children stopped at "Show more" with the band's one row unread). A failed page is
  // not re-asked on its own; "Show more" asks again.
  useEffect(() => {
    if (more && !loading && !failed && shown > threads.length) loadMoreDone()
  }, [more, loading, failed, shown, threads.length])
  if (count === 0) return null
  return (
    <section aria-label={label} data-console-band={band}>
      {rule && <hr className="my-3 border-border/50" />}
      <SectionHeader label={label} count={count} collapsed={shown === 0} onToggle={FOLD_CONSOLE_BAND[band]} />
      {shown > 0 ? threads.slice(0, shown).map(render) : null}
      {shown > 0 && (threads.length > shown || more) ? (
        <ShowMoreButton leading={<RowSquare project={undefined} />} data-console-band-more={band} onClick={() => { showMoreOfBand(band); if (failed) loadMoreDone() }} />
      ) : null}
    </section>
  )
}, sameListProps)

/** The status row and the prompt box under it, pointed at the project its chip names (components/ConsoleProjectChip.tsx). */
// Memoized with no props: it reads nothing off the board, so the deltas that re-render the list under it pass it
// by. It re-rendered with each of them until 2026-12-18, the status row's and the prompt box's menus with it.
const ConsoleDispatch = memo(function ConsoleDispatch() {
  const { project, chip } = useConsoleDispatchTarget()
  return (
    <>
      <StatusRow onConsole />
      <ProjectScope project={project?.slug}>
        {/* No "Starting thread…" card under this box: the rail draws the pending thread itself (above). */}
        <DispatchForm projectPicker={chip} pendingCard={false} />
      </ProjectScope>
    </>
  )
})
