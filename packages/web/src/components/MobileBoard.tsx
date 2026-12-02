import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { SheetPresence } from "../lib/sheetMotion.tsx"
import { useSnapshot } from "valtio"
import { useLocation, useParams } from "react-router"
import { type UseQueryResult, useQueryClient } from "@tanstack/react-query"
import { prefetchUsage } from "../lib/usage.ts"
import { Activity, Check, Clock, Inbox, LayoutGrid, Pin, Plus, Settings as SettingsIcon, type LucideIcon } from "lucide-react"
import { boardAskThread, type ProjectCard, type ProjectRailCounts, type ThreadView } from "@frizz/shared"
import { openNewThread, openThread, store } from "../store.ts"
import { useBoard, useBoardThreads, useChildThreads } from "../hooks.ts"
import { childThreadState } from "../lib/childThreads.ts"
import { prefs } from "../lib/prefs.ts"
import { BAR_PX, BAR_SLOTS_PX, HEADER_PX, HEADER_ROW_PX, UNDER_HEADER, LIST_SWITCH_ROW_PX } from "../lib/phoneHeader.ts"
import { sectionThreads, sessionIndicatorKind } from "../groups.ts"
import { useNowMs } from "../lib/liveClock.ts"
import { useOptimisticallySteered } from "../lib/steering.ts"
import { useOptimisticallyArchived } from "../lib/optimisticArchive.ts"
import { clearSnoozed, markSnoozed, useOptimisticallySnoozed } from "../lib/optimisticSnooze.ts"
import { mergeShownRows, prefersReducedMotion, type ShownRow } from "../lib/rowMotion.ts"
import { useOptimisticallyPinned } from "../lib/optimisticPin.ts"
import { rpc } from "../api/rpc.ts"
import { showToast } from "../store.ts"
import { snoozePresetInstant, snoozePresetLabel } from "../lib/snooze.ts"
import { agentSuffix, liveAgentCount, rowSecondLine } from "../lib/mobileBoardRow.ts"
import { firstQueueView, firstWorkingView, phoneColumnReading, phoneLineReading, phoneLists, QUEUE_VIEWS, queueViewOf, rowInMotion, settledView, splitQueue, WORKING_VIEWS, type PhoneList, type QueueView, type WorkingView } from "../lib/phoneLists.ts"
import { CONSOLE_SCOPE, rememberPhoneScope, type PhoneScope } from "../lib/phoneScope.ts"
import { landsOnAsks, phoneTabMemory } from "../lib/phoneTabMemory.ts"
import { PHONE_TITLE, PHONE_TITLE_MARK } from "../lib/phoneTitle.ts"
import { sessionIndicatorFor } from "./Sidebar.tsx"
import { keptProjectCard } from "../lib/projectCardKept.ts"
import { projectDisplayName } from "../lib/projectName.ts"
import { StatusListView } from "./StatusListView.tsx"
import { PinnedEmpty } from "./PinnedEmpty.tsx"
import { WorkingEmpty } from "./WorkingEmpty.tsx"
import { FrizzLoader, FrizzLoaderExit, PHONE_BOARD_LOADER_SIZE, PROJECT_LOADER_LABEL, THREAD_LOADER_LABEL, THREAD_LOADER_SIZE } from "./FrizzLoader.tsx"
import { ThreadActionsSheet } from "./lazySurfaces.tsx"
import { updateNews } from "./RestartFrizzButton.tsx"
import { AllProjectsFolder, asksElsewhere, asksLabel, homeDirOf, MobileProjectRows } from "./MobileProjectRows.tsx"
import { useProjectCounts, useProjectsList } from "../lib/projectsQueries.ts"
import { useLongPress } from "../lib/longPress.ts"
import { useProjectSheet } from "./MobileProjectActionsSheet.tsx"
import { useCurrentProject } from "./ProjectActions.tsx"
import { trackBottomFloat } from "../lib/queueDockInset.ts"
import { useSupervisorStatus } from "../api/supervisorStatus.ts"
import { canUpdateRestart, isPreparingUpdate } from "../api/restart.ts"
import { bootViewFraction } from "./BootProgress.tsx"
import { markAllDoneFromList, markDoneFromList, walkWithin } from "../lib/mobileTriage.ts"
import { captureReaderPin, restoreReaderPin, type ReaderPin } from "../lib/readerPin.ts"
import { landNextViewAtTop, usePageViewScroll } from "../lib/pageViewScroll.ts"
import { Z_CHROME } from "../lib/layers.ts"
import { CONSOLE_LABEL, isConsolePath } from "../lib/base-path.ts"
import { useConsoleProjectList } from "../lib/consoleProjects.ts"
import { queueDestination, spaNavigate } from "../lib/router.ts"
import { keyProject } from "../lib/threadKey.ts"
import { ProjectSquare } from "./ProjectRail.tsx"
import { forgoAuroraEntrance, QueueAurora } from "./QueueAurora.tsx"
import { PhoneTabBadge } from "./PhoneTabBadge.tsx"
import { useShownTitle } from "../lib/pendingRename.ts"
import { SegmentedControl } from "./ui/SegmentedControl.tsx"

// THE PHONE'S BOARD — a header, ONE list, and a bar at the bottom: Queue · Working · New · Pinned · Projects.
//
// It is not a narrower desktop board. The desktop's three standing surfaces (project rail, thread rail,
// workpane) and its stack of right-hand drawers assume a viewport that can hold more than one thing at
// once; 390pt cannot, so the phone gets a two-level drill-down instead: a list of threads, and a thread.
//
// WHAT IS THE SAME, deliberately: the data. Every reading on a row comes from the same helpers the rail
// uses — `sectionThreads` for the bands, `sessionIndicatorKind` for the mark, `lastActiveLabelAt` for
// the rest time. A phone that derived its own answers would drift from the desktop the first time one of
// those rules changed. The row's second line is the phone's own reading (lib/mobileBoardRow.ts), built
// from the same ThreadView fields, and its right-hand column is each list's own (lib/phoneLists.ts).
//
// WHAT IS DIFFERENT, and each of these is the maintainer's call from the mockup review (2026-08-17):
//
//   · NOTHING IN THE CHROME ANIMATES. The header and the bar are permanent, and permanent motion in the
//     corner of the eye is noise.
//   · NO COMPOSER ON THIS SCREEN. Starting a thread is the bar's New; the reply box belongs to a thread.
//
// AND FROM THE SECOND-DRAFT REVIEW (2026-09-30, scratch/mobile-simplify/v2.html § 1):
//
//   · THE ⋯ SHEET IS GONE. Its readings (connection, quota) open Settings now, behind a gear.
//     Settings also holds "Update Frizz" (2026-10-08, maintainer on #52, which proposed a ⋯ sheet
//     again to carry it); the gear wears a dot when a new release line is out, by the desktop's rule.
//   · ONE SECOND LINE PER ROW says what the thread wants; no provider marks, and no ⤷ sub-agent lines
//     (a live count, "· 2 agents", replaces them).
//   · A SNOOZED ROW'S RIGHT COLUMN SAYS WHEN THE THREAD WAKES, not how long ago it rested. (Since
//     2026-12-02 its second line does, and the column is empty: see the Working tab below.)
//
// CHANGED 2026-10-08 (maintainer, on #51): mobile thread marks reuse the desktop renderer, including its
// travelling checkbox frames, inner symbols and muted "?". This replaces the 2026-08-17 review's static
// play mark and accent ask; sharing the renderer keeps both surfaces' state and motion consistent. The
// rows still move; the chrome above still does not.
//
// CHANGED 2026-11-29 (colinhacks/frizz#91, the layout the maintainer picked from its mockup): THE BANDS
// MOVED FROM UNDERLINE TABS UNDER THE HEADER TO A BAR AT THE BOTTOM, within thumb reach. The 2026-09-30
// review had put the tabs at the top so the bottom edge could hold the one verb, "New thread"; the bar
// keeps that verb, labelled, in its centre slot. Five tabs had become four or five as Pinned came and
// went (2026-11-19), so Queue was the first tab or the second and Done ran off a 390pt strip; the bar has
// a fixed slot for each:
//
//   · QUEUE — the rail's Queue band, ordered by time alone as the desktop cue is (lib/mobileTriage
//     phoneBands, which the Done button's triage loop walks too). Its badge counted its rows, in a neutral
//     fill, the rail's Queue header's one number (2026-11-19).
//     CHANGED 2026-12-02 (the owner's pick from four mockups): A SWITCH AT THE TOP, Needs you · Finished ·
//     Resting, each with its count, and the tab shows one of the three (lib/phoneLists QueueView): the
//     asks, the reports that ended on a ```done fence, and every other rest, each in the Queue's own
//     order. On a full account the asks were 36 rows scattered through 116. Finished carries "Mark all
//     done". The badge counts Needs you only, IN THE ACCENT, so it is the one number of threads asking
//     for you; with no asks it is gone, whatever else rests in the Queue. The aurora is still the empty
//     QUEUE's, all three lists; one empty list says so in a line.
//   · WORKING — what is not waiting on you: Running, then Snoozed by when each wakes, then one row that
//     opens every Done thread. Running and Snoozed were tabs of their own (2026-11-11 split Queue from
//     Running); Done was the fifth tab. Until 2026-11-30 a Done section above that row listed what was
//     done in the last day (at most five): its header read "5" beside the row's "118", two counts for
//     what reads as one list, and the bottom of the tab churned all day with threads that ask nothing.
//     Its badge counts the Running section, in Queue's neutral fill: a spinning thread asks nothing of you,
//     so it never takes the accent.
//     CHANGED 2026-12-02: A SWITCH AT THE TOP, Running · Snoozed · Done, each with its count, and the tab
//     shows one of the three lists (ListSwitch). The Done row sat under every running and snoozed row,
//     three screens down on a full board (14 running, 22 snoozed), and where it sat moved with how much
//     else was in flight; it opened `/status/archived`, a page of its own with a ← in the header. Now
//     Done is one tap from the top of the tab whatever the other lists hold, the switch replaces the two
//     sticky section headers, and `/status/archived` is only an old address that lands here with Done
//     picked. A Snoozed row's wake moved to its second line, in place of "Snoozed by you" on every row,
//     so its title has the row's width (lib/phoneLists `place: "line"`).
//   · PINNED — the rail's Pinned shelf, ALWAYS in the bar, so its slot never moves the others. Its badge
//     counts the pinned threads asking for an answer, in the accent, the one thing the accent means.
//     Pinning is in the long-press sheet (MobileThreadActionsSheet), which is how an always-present tab
//     stays something a phone can fill.
//   · PROJECTS — the Projects page's list (MobileProjectRows), the scope in view checked. It was the
//     header's ←, and the page the phone opened on; a phone opens on the Queue of the board it last
//     showed now (lib/phoneScope.ts). Its badge counts the asks this board's Queue cannot show: every
//     other open project's, in the accent (MobileProjectRows asksElsewhere), none on All projects.
//
// CHANGED 2026-11-30: THE HEADER SAYS WHERE YOU ARE, ON ONE LINE, and the bar says which list. The scope's
// mark and name (the Projects tab, which is above any scope, says "Projects"), and the gear. Its second
// line, "3 need you · 5 working", is gone: the Queue badge already counts what needs you, the Working
// badge what is running, and a header two lines tall on three tabs and one on the fourth jumped under the
// reader's thumb.

type Tab = "queue" | "working" | "pinned" | "projects"

// THE OPEN TAB OUTLIVES THE BOARD'S REMOUNT, AND A RELOAD. A thread's full-screen page replaces the board,
// and Back from it mounts a new one: without this it came back on the Queue whatever tab it had left. An
// entry opens on the tab it showed, any other board on the last list tab shown, so picking another project
// in the Projects tab opens it on the list that was open before (changed 2026-12-02; it opened the Queue).
// In sessionStorage, so a reload keeps both (lib/phoneTabMemory.ts has the rule and every way it is met).
const tabMemory = phoneTabMemory<Tab>(["queue", "working", "pinned", "projects"], ["queue", "working", "pinned"])
// The Working tab's switch, remembered by the same rule, so Back from a thread opened from Done comes back
// on Done, and picking another project keeps the list that was picked, as it keeps the tab.
const workingViewMemory = phoneTabMemory<WorkingView>(WORKING_VIEWS, WORKING_VIEWS, undefined, "phoneWorkingView")
// The Queue tab's switch, by the same rule.
const queueViewMemory = phoneTabMemory<QueueView>(QUEUE_VIEWS, QUEUE_VIEWS, undefined, "phoneQueueView")

/** Desktop's exact mark, with a spoken state instead of a hover-only tooltip on touch screens. */
export function MobileThreadMark({ t }: { t: ThreadView }) {
  const { node, tip } = sessionIndicatorFor(t)
  // The popover's first paragraph describes the state (and park); its worker prose is not an icon label.
  const label = tip?.split("\n\n")[0] ?? "At rest"
  return <span className="inline-flex" data-mobile-thread-indicator={sessionIndicatorKind(t)} role="img" aria-label={label}>{node}</span>
}


// SWIPE A ROW TO TRIAGE IT — snooze or finish without opening the thread.
//
// The two verbs are the two the queue actually needs away from a desk, and they are the SAME RPCs the
// desktop header's snooze menu and check call (`setThreadSnooze`, `completeThread`), so a swipe and a
// click cannot mean different things. The swipe snoozes for the preset chosen in Settings.
//
// THE GESTURE, and the two details that decide whether it feels native rather than web:
//
//   · IT MUST NOT STEAL THE VERTICAL SCROLL. A row that follows the finger on any movement makes the
//     list impossible to scroll, so the drag only claims the gesture once the movement is DOMINANTLY
//     horizontal (|dx| > |dy| and past a small slop) — before that the browser keeps it and scrolls.
//   · ONE ROW OPEN AT A TIME. Two half-open rows read as a rendering fault, so the open row's id lives
//     in the LIST rather than in each row, and opening one closes the other.
//
// `touch-action: pan-y` tells the browser up front that this element will never want horizontal panning
// from it, which is what stops Safari from starting a back-navigation swipe on the same drag.
const SWIPE_ACTION_W = 76
const SWIPE_OPEN = SWIPE_ACTION_W * 2
const SWIPE_SLOP = 10

export function SwipeRow({
  open,
  leaving = false,
  onOpenChange,
  onSnooze,
  onDone,
  snoozeLabel,
  children,
}: {
  open: boolean
  /** The list is folding this row away (ThreadRows). */
  leaving?: boolean
  onOpenChange: (open: boolean) => void
  /** Each resolves true when the row is leaving the list, and false when it stays (the verb failed or was declined). */
  onSnooze: () => Promise<boolean>
  onDone: () => Promise<boolean>
  snoozeLabel: string
  children: React.ReactNode
}) {
  const [dx, setDx] = useState(0)
  const start = useRef<{ x: number; y: number; claimed: boolean } | null>(null)
  // AN ACTION SENDS THE ROW OFF THE SCREEN, the way Mail's does, rather than shutting it first: the content
  // carries on to the left while the list folds the row away (ThreadRows). Back to shut if it stays.
  const [dismissed, setDismissed] = useState(false)
  // THE CONTENT HAS NO FILL UNLESS IT IS COVERING THE ACTIONS. It always had the page's, to hide the two
  // buttons under it, and that drew a solid band across the empty queue's aurora while the aurora faded under
  // the first ask to arrive (2026-12-01). Now the fill and the buttons are both there only from the moment
  // a swipe starts until the row is shut again.
  const [exposed, setExposed] = useState(open)
  useEffect(() => {
    if (open || dismissed) setExposed(true)
    else if (!start.current?.claimed && prefersReducedMotion()) setExposed(false) // no transition to wait for
  }, [open, dismissed])
  const offset = open ? -SWIPE_OPEN : 0
  const shown = start.current?.claimed ? `${dx}px` : dismissed ? "-100%" : `${offset}px`
  const leavingRef = useRef(leaving)
  leavingRef.current = leaving
  const act = async (verb: () => Promise<boolean>) => {
    setDismissed(true)
    const done = await verb()
    // A verb that worked but left the row in its list (a pinned thread stays in Pinned) brings it back too.
    if (!done || !leavingRef.current) setDismissed(false)
    onOpenChange(false)
  }

  return (
    <div className="relative overflow-hidden" style={{ touchAction: "pan-y" }}>
      {/* `inert` while the row is closed, not `aria-hidden`: the two actions are real buttons, and
          hidden from assistive tech they were still Tab stops, two per row, behind the row's own
          content (axe's aria-hidden-focus on 16 nodes of a seeded board, 2026-11-09). Inert takes them
          out of the tab order and the accessibility tree together, until a swipe opens the row. */}
      <div className="absolute inset-y-0 right-0 flex" inert={!open} style={exposed ? undefined : { visibility: "hidden" }}>
        <button
          data-mobile-swipe-snooze
          onClick={() => act(onSnooze)}
          className="flex flex-col items-center justify-center gap-1 bg-elevated text-muted active:bg-panel-2"
          style={{ width: SWIPE_ACTION_W }}
        >
          <Clock size={19} />
          <span className="text-[11.5px]">{snoozeLabel}</span>
        </button>
        <button
          data-mobile-swipe-done
          onClick={() => act(onDone)}
          className="flex flex-col items-center justify-center gap-1 bg-live/85 text-bg active:brightness-95"
          style={{ width: SWIPE_ACTION_W }}
        >
          <Check size={19} strokeWidth={2.6} />
          <span className="text-[11.5px] font-medium">Done</span>
        </button>
      </div>
      <div
        data-swipe-dismissed={dismissed || undefined}
        className={`relative ${exposed ? "bg-bg" : ""} ${start.current?.claimed ? "" : "transition-transform duration-200 ease-out motion-reduce:transition-none"}`}
        style={{ transform: `translateX(${shown})` }}
        onTransitionEnd={(e) => {
          if (e.target !== e.currentTarget || e.propertyName !== "transform") return
          if (!open && !dismissed && !start.current?.claimed) setExposed(false)
        }}
        onPointerDown={(e) => {
          if (e.pointerType === "mouse" && e.button !== 0) return
          start.current = { x: e.clientX, y: e.clientY, claimed: false }
        }}
        onPointerMove={(e) => {
          const s = start.current
          if (!s) return
          const moveX = e.clientX - s.x
          const moveY = e.clientY - s.y
          if (!s.claimed) {
            // Undecided: let the browser scroll unless the movement is clearly sideways.
            if (Math.abs(moveX) < SWIPE_SLOP || Math.abs(moveX) <= Math.abs(moveY)) return
            s.claimed = true
            setExposed(true)
            e.currentTarget.setPointerCapture(e.pointerId)
          }
          // Rubber-band past the open width so the row cannot be flung off the screen, and never open
          // rightwards — there is nothing under that edge.
          const next = Math.min(0, Math.max(-SWIPE_OPEN - 24, offset + moveX))
          setDx(next)
        }}
        onPointerUp={() => {
          const s = start.current
          start.current = null
          if (!s?.claimed) return
          const settled = dx < -SWIPE_OPEN / 2
          setDx(0)
          onOpenChange(settled)
        }}
        onPointerCancel={() => {
          start.current = null
          setDx(0)
        }}
        // A tap anywhere on an OPEN row closes it rather than opening the thread — the same rule Mail
        // follows, and without it the only way back is a second swipe.
        onClickCapture={(e) => {
          if (!open) return
          e.preventDefault()
          e.stopPropagation()
          onOpenChange(false)
        }}
      >
        {children}
      </div>
    </div>
  )
}

/** What a row needs from the list it sits in, so every list draws its rows alike. */
interface RowListProps {
  project: (t: ThreadView) => ProjectCard | undefined
  /** Called as a row opens its thread, before it does: where the triage walk starts from (lib/mobileTriage walkWithin). */
  onOpen?: (t: ThreadView) => void
  openSwipe: string | null
  setOpenSwipe: (id: string | null) => void
  openActions: (id: string) => void
}

/**
 * One thread, full width: the mark, the title with its right-hand reading, and one line under it.
 *
 * No card: a card spends side margins and then its own padding on every row, which on a 390pt screen is
 * 64pt of a 358pt measure. The hairline is INSET to the text column (16 + 18 + 12 = 46) so the glyph
 * column reads as a gutter rather than as the first cell of a table.
 *
 * THE RIGHT-HAND READING is the list's (lib/phoneLists.ts PHONE_COLUMNS): the rest age in Pinned, Queue
 * and Running, and nothing on a row still going; how long ago it was done in Done. Snoozed reads when the
 * thread wakes on the SECOND line instead (`Wakes in 3h`, `Wakes Mon 8:00 AM`, or after a wait the line
 * names, "Waiting on a timer · wakes in 3h"), so its title has the row's width, and nothing for a park with
 * no clock behind it. Read through one definition per list, the instant the list is sorted by, so a
 * reading cannot come out of the list's order.
 */
function MobileThreadRow({
  t,
  list,
  last,
  project,
  openSwipe,
  onOpenSwipe,
  onLongPress,
  onOpen,
  leaving = false,
}: {
  t: ThreadView
  list: PhoneList
  onOpen?: (t: ThreadView) => void
  last?: boolean
  /** The row's project, on the all-projects board alone (see the square below). */
  project?: ProjectCard
  /** Gone from the board, and folding away (ThreadRows): no longer a row the reader can be in. */
  leaving?: boolean
  openSwipe: boolean
  onOpenSwipe: (open: boolean) => void
  onLongPress: () => void
}) {
  const press = useLongPress(onLongPress)
  const title = useShownTitle(t)
  const snoozePreset = useSnapshot(prefs).snoozePreset
  const now = useNowMs()
  const kind = sessionIndicatorKind(t)
  const inMotion = rowInMotion(t)
  const right = phoneColumnReading(list, t, now, inMotion)
  const projectDir = useSnapshot(store).board?.projectDir
  const line = rowSecondLine(t, kind, inMotion, now, projectDir, phoneLineReading(list, t, now, inMotion))
  const childThreads = useChildThreads(t.id)
  // What follows the line, kept whole while the line ellipsizes: the list's wake, then the agent count.
  const tail = [line?.tail, agentSuffix(liveAgentCount(t), childThreads.filter((c) => childThreadState(c) === "running").length)].filter(Boolean).join(" · ")
  return (
    <div className={kind === "snoozed" ? "mobile-row-dim" : undefined}>
      <SwipeRow
        open={openSwipe}
        leaving={leaving}
        onOpenChange={onOpenSwipe}
        snoozeLabel={snoozePresetLabel(snoozePreset)}
        onSnooze={async () => {
          const until = snoozePresetInstant(snoozePreset)
          markSnoozed(t.id, until) // the row leaves the Queue on the swipe, as Done's does (lib/optimisticSnooze.ts)
          try {
            await rpc.setThreadSnooze({ slug: t.id, sessionId: t.sessionId ?? "", until, prompt: null })
            showToast(`Snoozed · ${snoozePresetLabel(snoozePreset)}`)
            return true
          } catch (error) {
            clearSnoozed(t.id)
            showToast(error instanceof Error ? error.message.slice(0, 100) : "Snooze failed")
            return false
          }
        }}
        // `completeThread`, NOT `markComplete` (the legacy doc path, which 500s on a session thread): the
        // shared list completion, which the command palette's Done uses too (lib/mobileTriage.ts). Its answer
        // is whether the row goes, so a swipe that was refused slides back instead of off.
        onDone={() => markDoneFromList(t)}
      >
      <button
        data-mobile-thread-row={leaving ? undefined : t.id}
        data-mobile-row-leaving={leaving ? t.id : undefined}
        data-mobile-row-list={list}
        {...press}
        onClick={() => {
          onOpen?.(t)
          openThread(t.id)
        }}
        // No callout, no text selection: a hold on a row is the actions gesture, not a copy.
        style={{ WebkitTouchCallout: "none", WebkitUserSelect: "none", userSelect: "none" }}
        className="flex w-full items-start gap-3 px-4 py-[11px] text-left active:bg-hover"
      >
        <span className="flex h-[21px] w-[18px] shrink-0 items-center justify-center">
          <MobileThreadMark t={t} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-px">
          <span className="flex min-w-0 items-baseline gap-2.5">
            <span className="min-w-0 flex-1 truncate text-[15.5px] font-medium leading-[21px] tracking-[-0.005em] text-fg">
              {title}
            </span>
            {right ? (
              <span data-mobile-row-right className="shrink-0 text-[12px] leading-[21px] tabular-nums text-faint">{right}</span>
            ) : null}
          </span>
          {line || tail || project ? (
            // The wake and the agent count sit OUTSIDE the truncating span, so a long activity line
            // ellipsizes before them and never swallows them.
            <span data-mobile-row-line className="flex min-w-0 text-[13.5px] leading-[19px] text-muted">
              {line ? (
                <span className="min-w-0 truncate">
                  {line.lead ? <span className="font-semibold text-fg">{line.lead} </span> : null}
                  {line.text}
                </span>
              ) : null}
              {tail ? <span className="shrink-0 whitespace-pre">{line ? ` · ${tail}` : tail}</span> : null}
              {/* WHOSE THREAD IT IS, on the all-projects board: the project's square, the mark the desktop
                  Console leads each row with (ConsoleSidebar RowSquare). Until 2026-11-19 the phone drew
                  none, and 29 rows from five projects read as one project's. Under the rest time, so the
                  row's right edge says when and where, and the title keeps its width. */}
              {project ? (
                <span data-mobile-row-project={project.slug} className="ml-auto flex h-[19px] shrink-0 items-center pl-2.5" title={project.name}>
                  <ProjectSquare project={project} size={16} />
                </span>
              ) : null}
            </span>
          ) : null}
        </span>
      </button>
      </SwipeRow>
      {last ? null : <div className="ml-[46px] h-px bg-border/70" />}
    </div>
  )
}

// HOW A LIST'S ROWS COME AND GO (lib/rowMotion.ts has why). An arriving row opens from nothing while its
// content fades in behind the opening; a leaving row folds shut, fading first; a row that moved slides
// from where it was. Short and decelerating, so the list settles rather than bounces. Reduced motion keeps
// the fades and moves nothing.
const ROW_EASE = "cubic-bezier(0.22, 1, 0.36, 1)"
const ROW_IN_MS = 280
const ROW_OUT_MS = 240
// The first ask into an empty queue waits for the aurora to start falling (QueueAurora), so the row opens
// onto a clearing screen rather than through the glow.
const FIRST_ARRIVAL_DELAY_MS = 150
// A row swiped away slides off the screen (SwipeRow) before the list closes over it.
const SWIPED_FOLD_DELAY_MS = 120
// More rows than this changing at once is a reload or a new scope, not something that happened: drawn as is.
const MAX_ANIMATED_CHANGES = 8

/**
 * A list's rows, each drawn the same way whichever list holds it, arriving and leaving as above.
 *
 * NONE OF IT MOVES THE READER (lib/readerPin.ts). The board holds the row the reader is in across a
 * change by scrolling the page the distance it moved, once, as the change commits. A row that grew or
 * folded above that row after the commit would push the reader anyway, so a row that leaves above it
 * goes at once (and the board's pin makes up the difference), and a row that arrives above it is drawn
 * at its full height straight away, for the same reason. Moves slide only when that row stayed put.
 */
function ThreadRows({ rows, list, rowProps, onShownEmptyChange }: {
  rows: readonly ThreadView[]
  list: PhoneList
  rowProps: RowListProps
  /** Whether the list draws no row at all, leaving rows included: the empty queue's aurora waits for the last fold. */
  onShownEmptyChange?: (empty: boolean | null) => void
}) {
  const nodes = useRef(new Map<string, HTMLDivElement>())
  const anims = useRef(new Map<string, Animation>())
  const moves = useRef(new Map<string, Animation>())
  // Leaving rows whose fold has finished, to be dropped at the next render.
  const folded = useRef(new Set<string>())
  const [foldTick, setFoldTick] = useState(0)
  const committed = useRef<{ rows: readonly ThreadView[]; shown: ShownRow<ThreadView>[]; foldTick: number } | null>(null)

  const prev = committed.current
  let shown: ShownRow<ThreadView>[]
  let snapshot: { rects: Map<string, DOMRect>; pinKey: string | null; pinTop: number | null } | null = null
  if (!prev) {
    // The first paint is the list as it is: opening a tab is not every row arriving.
    shown = rows.map((t) => ({ key: t.id, item: t, leaving: false }))
  } else if (prev.rows === rows && prev.foldTick === foldTick) {
    shown = prev.shown
  } else {
    // Where every row is on screen now, read off the DOM this render is about to replace.
    const rects = new Map<string, DOMRect>()
    for (const [key, el] of nodes.current) rects.set(key, el.getBoundingClientRect())
    const pin = captureReaderPin()
    const pinKey = (pin ? document.querySelector(pin.selector)?.closest<HTMLElement>("[data-row-motion]")?.dataset.rowMotion : undefined) ?? null
    const pinTop = pinKey ? (rects.get(pinKey)?.top ?? null) : null
    const drop = new Set(folded.current)
    const nextKeys = new Set(rows.map((t) => t.id))
    if (pinTop !== null) {
      for (const r of prev.shown) {
        const rect = rects.get(r.key)
        if (!nextKeys.has(r.key) && !r.leaving && rect && rect.bottom <= pinTop + 0.5) drop.add(r.key)
      }
    }
    shown = mergeShownRows(prev.shown, rows, (t) => t.id, drop)
    snapshot = { rects, pinKey, pinTop }
  }

  useLayoutEffect(() => {
    const before = committed.current
    committed.current = { rows, shown, foldTick }
    for (const key of folded.current) if (!shown.some((r) => r.key === key)) folded.current.delete(key)
    if (!before || before.shown === shown || !snapshot) return
    const still = prefersReducedMotion()
    const was = new Map(before.shown.map((r) => [r.key, r]))
    const changes = shown.filter((r) => was.get(r.key)?.leaving !== r.leaving).length
    const animate = changes <= MAX_ANIMATED_CHANGES
    const pinEl = snapshot.pinKey ? nodes.current.get(snapshot.pinKey) : undefined
    const pinTopNow = pinEl ? pinEl.getBoundingClientRect().top : null

    const finishFold = (key: string, anim: Animation | null) => {
      if (anim && anims.current.get(key) !== anim) return
      anims.current.delete(key)
      folded.current.add(key)
      setFoldTick((n) => n + 1)
    }

    for (const r of shown) {
      const el = nodes.current.get(r.key)
      if (!el) continue
      const w = was.get(r.key)
      if (r.leaving && !w?.leaving) {
        // Folding shut. A swiped row's content is still on its way off the screen, so it keeps its
        // opacity for longer and the fold starts a beat later.
        if (!animate) { finishFold(r.key, null); continue }
        const height = el.getBoundingClientRect().height
        anims.current.get(r.key)?.cancel()
        const swiped = el.querySelector("[data-swipe-dismissed]") !== null
        const anim = el.animate(
          still
            ? [{ opacity: 1 }, { opacity: 0 }]
            : [{ height: `${height}px`, opacity: 1 }, { opacity: swiped ? 1 : 0, offset: 0.55 }, { height: "0px", opacity: 0 }],
          { duration: still ? 160 : ROW_OUT_MS, delay: swiped && !still ? SWIPED_FOLD_DELAY_MS : 0, easing: ROW_EASE, fill: "forwards" },
        )
        el.style.overflow = "hidden" // the row is removed once folded, and its style with it
        anims.current.set(r.key, anim)
        anim.onfinish = () => finishFold(r.key, anim)
      } else if (!r.leaving && (!w || w.leaving)) {
        // Opening: from nothing, or from wherever a fold that was undone had got to.
        const from = w?.leaving ? el.getBoundingClientRect().height : 0
        anims.current.get(r.key)?.cancel()
        anims.current.delete(r.key)
        el.style.overflow = ""
        if (!animate) continue
        if (!w && pinTopNow !== null && el.getBoundingClientRect().top < pinTopNow - 0.5) continue // above the reader
        const height = el.getBoundingClientRect().height
        const anim = el.animate(
          still
            ? [{ opacity: from ? 1 : 0 }, { opacity: 1 }]
            : [
              { height: `${from}px`, opacity: from ? 1 : 0 },
              { opacity: from ? 1 : 0, offset: 0.3 },
              { height: `${height}px`, opacity: 1 },
            ],
          { duration: still ? 180 : ROW_IN_MS, delay: before.shown.length === 0 && !still ? FIRST_ARRIVAL_DELAY_MS : 0, easing: ROW_EASE, fill: "backwards" },
        )
        el.style.overflow = "hidden"
        anims.current.set(r.key, anim)
        const settle = () => {
          if (anims.current.get(r.key) !== anim) return
          anims.current.delete(r.key)
          el.style.overflow = ""
        }
        anim.onfinish = settle
        anim.oncancel = settle
      }
    }

    // Moves, measured once every arrival above is drawn at its starting height, so what is left of a
    // row's change in position is its own. Skipped when the reader's row moved, which the board's pin
    // is about to undo by scrolling.
    if (!animate || still) return
    if (pinEl && snapshot.pinTop !== null && Math.abs(pinEl.getBoundingClientRect().top - snapshot.pinTop) > 0.5) return
    for (const r of shown) {
      const w = was.get(r.key)
      const el = nodes.current.get(r.key)
      const from = snapshot.rects.get(r.key)
      if (r.leaving || !w || w.leaving || !el || !from) continue
      moves.current.get(r.key)?.cancel()
      const dy = from.top - el.getBoundingClientRect().top
      if (Math.abs(dy) < 1) continue
      moves.current.set(r.key, el.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: ROW_IN_MS, easing: ROW_EASE }))
    }
  })

  const empty = shown.length === 0
  useLayoutEffect(() => onShownEmptyChange?.(empty), [empty, onShownEmptyChange])
  // Withdrawn when the list goes: a report outliving it would be read when the tab comes back, by then stale
  // (the queue emptied on another tab), and flash the old badge count and hold the aurora down for a render.
  useLayoutEffect(() => () => onShownEmptyChange?.(null), [onShownEmptyChange])

  return (
    <>
      {shown.map(({ key, item: t, leaving }, i) => (
        <div
          key={key}
          data-row-motion={key}
          // Its place in the list, for the stagger of the board's first rows (styles.css `data-board-arriving`).
          style={{ "--row-i": i } as CSSProperties}
          inert={leaving || undefined}
          ref={(el) => {
            if (el) nodes.current.set(key, el)
            else nodes.current.delete(key)
          }}
        >
          <MobileThreadRow
            t={t}
            list={list}
            last={i === shown.length - 1}
            leaving={leaving}
            project={rowProps.project(t)}
            openSwipe={!leaving && rowProps.openSwipe === t.id}
            onOpenSwipe={(open) => { if (!leaving) rowProps.setOpenSwipe(open ? t.id : null) }}
            onOpen={rowProps.onOpen}
            onLongPress={() => {
              rowProps.setOpenSwipe(null)
              rowProps.openActions(t.id)
            }}
          />
        </div>
      ))}
    </>
  )
}

/**
 * WHERE AN EMPTY LIST STANDS: fixed to the screen between the header and the bar, lifted 96px off its
 * center, and never in the list's flow. Every empty state on the phone board draws here (EmptyBand,
 * PinnedEmpty), and phonePageFits.guard.test.ts fails on one that centers itself in the list instead.
 *
 * A PHONE PAGE IS AS TALL AS WHAT IS IN IT, AND NO TALLER (2026-12-01). The board, its list and the page
 * frame around them used to stretch to the screen (`min-height: 100dvh`, `100svh`, `100vh`) so an empty
 * state could center in the list's leftover height. iOS 26 Safari resolves those units taller than what is
 * on screen while its toolbar is expanded (WebKit bug 297779 has `100dvh` about 40px past it), so every
 * list that fit had that much scroll of its own: a short Queue, the empty Pinned tab, a few projects
 * (iPhone, 2026-12-01). Sizing the list to `svh` fixed one tab and not the next. Now nothing on a phone
 * page takes a viewport height, so a list that fits leaves the page no taller than the screen whatever the
 * units resolve to, and an empty state stands here, fixed, where nothing has to stretch to place it.
 * phonePageFits.guard.test.ts fails on a viewport height coming back. Inside the list, so it paints under
 * the fixed header and bar.
 *
 * IT NEVER TAKES A TAP: the Working tab stands it under its switch (ListSwitch), which keeps its taps,
 * and nothing an empty state draws is a control.
 */
function EmptyStage({ children }: { children: React.ReactNode }) {
  return (
    <div
      data-empty-stage
      className="fixed inset-x-0 pointer-events-none flex flex-col items-center justify-center px-10 pb-24 text-center"
      style={{ top: UNDER_HEADER, bottom: `calc(${BAR_PX}px + env(safe-area-inset-bottom))` }}
    >
      {children}
    </div>
  )
}

/** How long the board's first rows count as arriving: the last row's 245ms delay and its 320ms rise, with room. */
const BOARD_ARRIVAL_MS = 700

/**
 * Whether the board's first snapshot landed a moment ago, while this board was drawn waiting for it. Its
 * rows then arrive (styles.css `data-board-arriving`) instead of cutting in under the loader. A board that
 * was already loaded when this mounted is not an arrival, and neither is a tab opened later.
 */
function useBoardArrival(loaded: boolean): boolean {
  const waited = useRef(!loaded)
  const [arriving, setArriving] = useState(false)
  // A layout effect, so the frame the rows are first painted in already carries the attribute.
  useLayoutEffect(() => {
    if (!loaded) {
      waited.current = true
      return
    }
    if (!waited.current) return
    waited.current = false
    setArriving(true)
  }, [loaded])
  useEffect(() => {
    if (!arriving) return
    const timer = setTimeout(() => setArriving(false), BOARD_ARRIVAL_MS)
    return () => clearTimeout(timer)
  }, [arriving])
  return arriving
}

function EmptyBand({ label }: { label: string }) {
  return (
    <EmptyStage>
      <p data-empty-band className="m-0 text-[15px] text-muted">{label}</p>
    </EmptyStage>
  )
}

/**
 * A TAB'S SWITCH: the Working tab's Running · Snoozed · Done and the Queue tab's Needs you · Finished ·
 * Resting, each segment with its count, and the list below is the one picked. The app's one segmented
 * control (ui/SegmentedControl, Settings' Theme and Queue order at the phone's "md" size: a 28px track with
 * a 44px target), full width on the rows' 16px gutters, three equal segments, the picked one raised in the
 * foreground and the others muted. One count may take the accent, Needs you's, because the accent means
 * "needs you"; nothing on the Working tab does.
 *
 * IT STICKS UNDER THE HEADER, which hides its own hairline while a switch is up (MobileBoard), so the two
 * read as one bar with one hairline under it, and the rows scroll under both. Opaque, as the header is:
 * rows passing under a translucent strip read as noise under the counts. Its row is LIST_SWITCH_ROW_PX
 * tall (lib/phoneHeader.ts), the 44px target and nothing more. Under the chrome layer (lib/layers.ts: the
 * page's own sticky headers stay ≤ 20), so a sheet or a drawer covers it. Until 2026-12-02 two sticky
 * section headers stood on the Working tab, Running and Snoozed, with a Done row under both
 * (mobileStickySections.e2e.test.ts measured those; it measures this now).
 *
 * `name` keys its attributes: `data-mobile-<name>-switch` on the strip, naming the picked list, and
 * `data-mobile-<name>-view` on each segment; `data-mobile-list-switch` marks either (lib/readerPin).
 */
function ListSwitch<V extends string>({ name, label, value, options, onChange }: {
  name: "working" | "queue"
  label: string
  value: V
  options: readonly { value: V; label: string; count: number; ask?: boolean }[]
  onChange: (view: V) => void
}) {
  return (
    <div
      data-mobile-list-switch={name}
      {...{ [`data-mobile-${name}-switch`]: value }}
      className="sticky z-10 flex items-center border-b border-border/70 bg-bg px-4"
      style={{ top: UNDER_HEADER, height: LIST_SWITCH_ROW_PX + 1 }}
    >
      <SegmentedControl
        size="md"
        label={label}
        className="w-full"
        value={value}
        onChange={onChange}
        options={options.map((o) => ({
          value: o.value,
          label: o.label,
          count: o.count,
          countTone: o.ask && o.count > 0 ? "ask" : undefined,
          data: { [`data-mobile-${name}-view`]: o.value },
        }))}
      />
    </div>
  )
}

// The gear's update dot. Placed from the gear's PAINTED ink, not its box (dsf-8 pixel scan, dark,
// 2026-10-08): lucide's six-tooth Settings at 21px paints 17.4 × 19.1px, and its upper-right teeth sit
// at 0° and 60°, so the 45° notch between them is empty. A 5px dot at right/top 9.5/10.5px sits in that
// notch with 1.73px of clearance to the nearest tooth, about one pen width (1.9 × 21/24 = 1.66px), so it
// reads as attached to the gear without touching it. 6px out-weighed the gear's stroke; 4px read as a
// speck at this glyph size; a bg-coloured ring to cut it out of the teeth notched a tooth instead.
// Re-measure if the gear's size or stroke moves.
const GEAR_DOT = "pointer-events-none absolute right-[9.5px] top-[10.5px] size-[5px] rounded-full bg-accent"

// THE GEAR WHILE AN UPDATE GETS READY (2026-12-02). Tapping Update in Settings starts a download that runs
// with the sheet closed, and once the sheet was closed nothing on the board said so: the gear kept its
// still dot until the restart overlay cut in. Now a thin ring circles the gear and fills with the
// download, as the desktop button's ring does (RestartFrizzButton.tsx PrepareRing); with no total yet a
// quarter arc turns instead. It circles the whole gear rather than wearing a ring on the dot, which has no
// room in the teeth's notch (GEAR_DOT above). 30px across, so its 1.5px pen clears the gear's 19.1px of
// ink by about 4px a side and stays inside the 44px press.
const GEAR_RING_RADIUS = 14.25
const GEAR_RING_CIRCUMFERENCE = 2 * Math.PI * GEAR_RING_RADIUS
function GearPrepareRing({ fraction }: { fraction: number | undefined }) {
  const known = typeof fraction === "number"
  const filled = known ? Math.max(0.02, Math.min(1, fraction)) : 0.25
  return (
    <svg
      aria-hidden="true"
      data-mobile-update-ring={known ? Math.round(filled * 100) : "indeterminate"}
      viewBox="0 0 30 30"
      className={`pointer-events-none absolute inset-0 m-auto size-[30px] -rotate-90 ${known ? "" : "animate-spin motion-reduce:animate-none"}`}
    >
      <circle cx="15" cy="15" r={GEAR_RING_RADIUS} fill="none" stroke="currentColor" strokeOpacity="0.16" strokeWidth="1.5" />
      <circle
        cx="15"
        cy="15"
        r={GEAR_RING_RADIUS}
        fill="none"
        className="stroke-accent transition-[stroke-dashoffset] duration-[400ms]"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeDasharray={GEAR_RING_CIRCUMFERENCE}
        strokeDashoffset={GEAR_RING_CIRCUMFERENCE * (1 - filled)}
      />
    </svg>
  )
}

// THE HEADER'S MEASURE (lib/phoneHeader.ts): the header's row is drawn at HEADER_ROW_PX, the list pads its
// top by UNDER_HEADER, and the Working tab's switch sticks at it, so the three cannot drift apart
// (mobileStickySections.e2e.test.ts checks the painted edges agree).

// THE HEADER'S BUTTONS REACH ITS EDGES. Back and the gear are 44px circles in the 56px row, so a tap 6px
// above or below either hit nothing until 2026-11-30. Each now takes the row's full height through a
// transparent `::before`, and the gear also takes the 2px to the screen's right edge.
const HEADER_HIT_Y = "before:absolute before:-inset-y-1.5 before:left-0"

/**
 * A tab of the bar: its icon over a 10.5px label, the open one in the foreground, the rest muted. Its
 * badge (PhoneTabBadge, which also says how it moves) sits off the icon's top-right corner, with a 2px
 * cut-out of the bar's own fill: the accent pair
 * when it counts threads asking for an answer, and the neutral fill the app's switches and step dots use
 * when it counts rows. That fill was `elevated` in the mockup, which is white in light mode, so the badge
 * was a digit on a white disc on a near-white bar (2026-11-29).
 */
function BarTab({ tab, label, icon: Icon, active, badge, onClick }: {
  tab: Tab
  label: string
  icon: LucideIcon
  active: boolean
  badge?: { count: number; ask: boolean }
  onClick: () => void
}) {
  const shownBadge = badge && badge.count > 0 ? badge : null
  return (
    <button
      type="button"
      data-mobile-tab={tab}
      aria-current={active ? "page" : undefined}
      aria-label={shownBadge ? `${label}, ${shownBadge.ask ? asksLabel(shownBadge.count) : shownBadge.count}` : label}
      onClick={onClick}
      className={`flex min-w-0 flex-1 flex-col items-center justify-center gap-[3px] pt-1 active:opacity-70 ${active ? "text-fg" : "text-muted"}`}
    >
      <span className="relative flex h-[26px] items-center justify-center">
        <Icon size={23} strokeWidth={active ? 2.1 : 1.8} />
        {badge ? <PhoneTabBadge count={badge.count} ask={badge.ask} /> : null}
      </span>
      <span className={`text-[10.5px] leading-[13px] tracking-[-0.005em] ${active ? "font-semibold" : ""}`}>{label}</span>
    </button>
  )
}

// The drawer stack and the modals stay the App's, and the restart overlay the PageFrame's that App
// stands in: they are identical on both shells and mounting them twice would stack two of everything.
export function MobileBoard() {
  const board = useBoard()
  const snap = useSnapshot(store)
  const now = useNowMs()
  // Any update the launcher names lights the gear, a patch included, as it lights the Settings row the
  // gear opens: the gear is the phone's only sign of an update (updateNews has the rule and its history).
  const supervisor = useSupervisorStatus().data ?? null
  const updateBadge = updateNews({ update: canUpdateRestart(supervisor), version: supervisor?.version, updateVersion: supervisor?.updateVersion }) !== "none"
  // An update downloading ahead of its restart, from this tab or another: the gear wears its ring.
  const preparing = isPreparingUpdate(supervisor) ? supervisor?.progress : undefined
  // The all-projects board names each row's project; a project's own board has one, in its header.
  const onConsole = isConsolePath()
  const consoleProjects = useConsoleProjectList(onConsole)
  // What this board shows, for the Projects tab's check and for where the phone opens next time. The
  // URL's slug, so it is known before the board arrives; the board's own on the unprefixed launching
  // project, whose URL names none.
  const { slug: urlSlug } = useParams()
  const scope: PhoneScope | null = onConsole ? CONSOLE_SCOPE : (urlSlug ?? board?.projectSlug ?? null)
  useEffect(() => {
    if (scope) rememberPhoneScope(scope)
  }, [scope])
  // The usage card in Settings opens on readings already in the cache (lib/usage.ts): nothing else on a
  // phone asks for them, and the first Codex read can start a server.
  const queryClient = useQueryClient()
  useEffect(() => prefetchUsage(queryClient), [queryClient])
  const { key: entryKey, state: entryState } = useLocation()
  // `/status/archived` WAS the Working tab's Done list, a page of its own (until 2026-12-02). A bookmark,
  // a reload of an old entry or Back to one still says it, so it lands on the Working tab with Done picked,
  // and the address is put back to the board's once the board can name it (below). Any other status is a
  // desktop list the phone has no tab for, drawn as the workpane draws it.
  const routeStatus = snap.view.startsWith("status:") ? snap.view.slice(7) : null
  const archivedRoute = routeStatus === "archived"
  const statusView = archivedRoute ? null : routeStatus
  const [tab, setTabState] = useState<Tab>(() => (archivedRoute ? "working" : tabMemory.initial(entryKey, landsOnAsks(entryState) ? "queue" : null) ?? "queue"))
  useEffect(() => tabMemory.remember(entryKey, tab), [tab, entryKey])
  // The Working tab's list. Null until the tab first shows with the board loaded, which picks the first
  // list with rows (firstWorkingView); remembered from then on.
  const [chosenWorkingView, setWorkingView] = useState<WorkingView | null>(() => (archivedRoute ? "done" : workingViewMemory.initial(entryKey)))
  useEffect(() => {
    if (chosenWorkingView) workingViewMemory.remember(entryKey, chosenWorkingView)
  }, [chosenWorkingView, entryKey])
  // The Queue tab's list, by the same rules: null until the tab first shows rows. A row showing asks lands
  // on Needs you, where the asks are; settledView moves off it if it is empty once the board loads.
  const [chosenQueueView, setQueueView] = useState<QueueView | null>(() => queueViewMemory.initial(entryKey, landsOnAsks(entryState) ? "needs-you" : null))
  useEffect(() => {
    if (chosenQueueView) queueViewMemory.remember(entryKey, chosenQueueView)
  }, [chosenQueueView, entryKey])
  // ONE row open at a time — two half-open rows read as a rendering fault.
  const [openSwipe, setOpenSwipe] = useState<string | null>(null)
  // The thread whose actions sheet a long-press opened, if any.
  const [actionsFor, setActionsFor] = useState<string | null>(null)
  // The bar holds the bottom edge, which is the toaster's too: publish it, so a toast rides above the bar
  // instead of over a tab (lib/queueDockInset.ts), and a control focused under it is scrolled clear.
  const barRef = useRef<HTMLElement>(null)
  useEffect(() => (barRef.current ? trackBottomFloat("phone-bottom-bar", barRef.current) : undefined), [])
  // Both optimistic overlays, exactly as the rail composes them: a just-sent steer pulls a row into the
  // running reading and a just-clicked Mark-as-done drops it into Done, each folded in BEFORE any band
  // is derived — so a row's appearance and its band always land together. The phone adds a just-swiped
  // Snooze (lib/optimisticSnooze.ts), which moves the row into Snoozed the same way.
  // Untracked, like the desktop rail's (hooks.ts useBoardThreads): the bands below walk every thread.
  const all = useOptimisticallySnoozed(useOptimisticallyPinned(useOptimisticallyArchived(useOptimisticallySteered(useBoardThreads()))))
  const queueOrder = useSnapshot(prefs).queueOrder
  const sections = useMemo(() => sectionThreads(all, queueOrder), [all, queueOrder])

  // Every list, cut from the rail's bands and put in its own order (lib/phoneLists.ts). Re-cut once a
  // minute rather than on every tick of the clock: only the order of Snoozed reads it, and a wake moves
  // relative to another only when one of them passes.
  const minute = Math.floor(now / 60_000)
  const lists = useMemo(() => phoneLists(sections, queueOrder, minute * 60_000), [sections, queueOrder, minute])
  // Counted with `boardAskThread` — the queue rows `needsAction` calls asks — which is also what the server
  // counts for the projects list's badges, so the Pinned and Projects badges count one thing.
  const pinnedAsks = useMemo(() => lists.pinned.filter(boardAskThread).length, [lists.pinned])
  // The registry and every project's counts, for the Projects tab's rows, its badge and the header's
  // mark. Polled while the board is up, not only while the tab is open, because the badge reads them: the
  // desktop rail polls the same key the whole time (ProjectRail), so this costs a phone what it costs a
  // desktop.
  const registry = useProjectsList()
  const projectCounts = useProjectCounts()
  const projectsAsks = asksElsewhere(registry.data, projectCounts.data, scope)

  // A page that opens on another tab or a status list has no aurora entrance to play later (QueueAurora).
  const openedOnQueue = useRef(tab === "queue" && !statusView).current
  useEffect(() => {
    if (!openedOnQueue) forgoAuroraEntrance()
  }, [openedOnQueue])
  // WHICH LIST EACH SWITCH SHOWS: the pick, unless it is empty while another list has rows
  // (lib/phoneLists settledView, changed 2026-12-03). Settled here, in render, so an arrival on an emptied
  // list (Back from a thread, a reload, another project) draws the list with rows in its first frame rather
  // than flashing the empty one; the effects below then write it back as the pick.
  //
  // Whether the list on screen draws no row, leaving rows included (ThreadRows): a list emptying under the
  // reader moves only once its last row has folded away. Keyed by the list, so another list's report reads
  // as nothing known, which is empty.
  const [shownEmpty, setShownEmpty] = useState<{ key: string; empty: boolean } | null>(null)
  // A list the reader tapped while it was already empty is the one exception: they asked to see it, so it
  // stays until they leave the tab or the board.
  const heldEmpty = useRef<string | null>(null)
  const settles = (list: string) => heldEmpty.current !== list && (shownEmpty?.key === `${scope ?? ""}|${list}` ? shownEmpty.empty : true)
  const pickedWorkingView = chosenWorkingView ?? firstWorkingView(lists)
  const workingView = settledView(pickedWorkingView, WORKING_VIEWS, (view) => lists[view].length, settles(`working:${pickedWorkingView}`))
  useEffect(() => {
    if (!board || tab !== "working" || statusView) return
    if (chosenWorkingView === null || chosenWorkingView !== workingView) setWorkingView(workingView)
  }, [chosenWorkingView, workingView, board, tab, statusView])
  // The old Done address, reached however it was (a reload, a deep link, Back or Forward to an entry it
  // wrote): the Working tab, Done picked.
  useEffect(() => {
    if (!archivedRoute) return
    setTabState("working")
    setWorkingView("done")
  }, [archivedRoute])
  // …and the address put back to the board's, in place (the router's store → URL sync replaces it), so a
  // reload after picking another list does not land on Done again. Not before the board names its own
  // address: on the launching project's unprefixed URL the bare `/` is the projects grid
  // (queueDestination).
  const boardLoaded = !!board
  useEffect(() => {
    if (archivedRoute && boardLoaded) store.view = "todos"
  }, [archivedRoute, boardLoaded])
  // The Queue's three lists, each in the Queue's own order. The tab opens on the first with rows, once it
  // has any: a wholly empty Queue is the aurora's, and picks nothing. A list the reader is on that empties
  // under them gives way to the first with rows once its last row has folded (settledView above).
  const queueSplit = useMemo(() => splitQueue(lists.queue), [lists.queue])
  const pickedQueueView = chosenQueueView ?? firstQueueView(queueSplit)
  const queueView = settledView(pickedQueueView, QUEUE_VIEWS, (view) => queueSplit[view].length, settles(`queue:${pickedQueueView}`))
  useEffect(() => {
    if (!board || tab !== "queue" || statusView || lists.queue.length === 0) return
    if (chosenQueueView === null || chosenQueueView !== queueView) setQueueView(queueView)
  }, [chosenQueueView, queueView, board, tab, statusView, lists.queue.length])
  // Leaving a status list replaces its entry with the board's, as it always has.
  const leaveStatus = () => spaNavigate(queueDestination("/"), { replace: true })
  // EACH LIST OF A TAB'S SWITCH KEEPS ITS PLACE while the tab stays open: picking Snoozed and then Running
  // again comes back where Running was left, and the same on the Queue tab. A tab picked from the bar
  // starts at its top, as every tab does, and forgets them. Picking the list already shown takes it to its
  // top, as a tab picked again does. Not history: a switch writes no entry, as the bar does not
  // (lib/pageViewScroll keeps the place of the list an entry showed, for Back).
  const listPlaces = useRef(new Map<string, number>())
  const listLanding = useRef<number | null>(null)
  const switchList = (current: string, next: string, apply: () => void) => {
    setOpenSwipe(null)
    if (next === current) {
      window.scrollTo({ top: 0, left: 0, behavior: "auto" })
      return
    }
    listPlaces.current.set(current, window.scrollY)
    listLanding.current = listPlaces.current.get(next) ?? 0
    apply()
  }
  const selectWorkingView = (next: WorkingView) => switchList(`working:${workingView}`, `working:${next}`, () => {
    heldEmpty.current = lists[next].length === 0 ? `working:${next}` : null
    setWorkingView(next)
  })
  const selectQueueView = (next: QueueView) => switchList(`queue:${queueView}`, `queue:${next}`, () => {
    heldEmpty.current = queueSplit[next].length === 0 ? `queue:${next}` : null
    setQueueView(next)
  })
  // "Mark all done" on the Finished list: one sweep at a time.
  const [markingAll, setMarkingAll] = useState(false)
  const markAllFinished = async () => {
    if (markingAll) return
    setOpenSwipe(null)
    setMarkingAll(true)
    try {
      await markAllDoneFromList(queueSplit.finished)
    } finally {
      setMarkingAll(false)
    }
  }
  const selectTab = (next: Tab) => {
    setOpenSwipe(null)
    heldEmpty.current = null
    setTabState(next)
    listPlaces.current.clear()
    // A tab is a different list: it starts at its top, and so does a tab picked again. Leaving a status
    // list, the tab lands once the Back arrives (lib/pageViewScroll): scrolling here first would land while
    // the status list is still on screen, which would keep that 0 as its own place for a Forward.
    if (statusView) {
      landNextViewAtTop()
      leaveStatus()
    } else window.scrollTo({ top: 0, left: 0, behavior: "auto" })
  }

  const rows = tab === "queue" ? queueSplit[queueView] : tab === "working" ? lists[workingView] : tab === "pinned" ? lists.pinned : null
  // Whether the Pinned tab drew rows last render: an empty shelf mounted right after them emptied while the
  // reader watched, which plays its entrance again (PinnedEmpty). Read off what the list SHOWED
  // (`listShownEmpty`, below): the last row folds away before the shelf mounts.
  const onPinned = tab === "pinned" && !statusView
  const pinnedHadRows = useRef(false)
  const pinnedEmptiedHere = onPinned && pinnedHadRows.current
  // The same for the Working tab's Running list: its last row leaving while the list is open plays its
  // empty state's entrance again (WorkingEmpty). Only when Snoozed and Done are empty too, as on a new
  // account whose first thread has just rested: with rows anywhere else, settledView moves the switch there
  // once the last row has folded, and the card is drawn only for a Running tapped while already empty.
  const onRunning = tab === "working" && !statusView && workingView === "running"
  const runningHadRows = useRef(false)
  const runningEmptiedHere = onRunning && runningHadRows.current

  // A ROW ARRIVING, MOVING OR CHANGING HEIGHT ABOVE THE READER NEVER MOVES THEM (lib/readerPin). A thread
  // that rests can move into the Queue, and iOS Safari has no scroll anchoring at all, so the list holds
  // the row the reader is on itself: read here, off the rows this render replaces, measured from under
  // the fixed header, and put back by the layout effect below. On every change of the rows rather than
  // only of their order, because without anchoring a row above that grows a line pushes just the same.
  // A different list is a different list: switching tabs holds nothing.
  const listKey = statusView ? `status:${statusView}` : tab === "working" ? `working:${workingView}` : tab === "queue" ? `queue:${queueView}` : tab
  const committedRowsRef = useRef<{ rows: readonly ThreadView[] | null; key: string } | null>(null)
  const rowPinRef = useRef<ReaderPin | null>(null)
  const committedRows = committedRowsRef.current
  if (committedRows && committedRows.key === listKey && rows && committedRows.rows !== rows) rowPinRef.current = captureReaderPin()
  useLayoutEffect(() => {
    const pin = rowPinRef.current
    rowPinRef.current = null
    committedRowsRef.current = { rows, key: listKey }
    if (pin) restoreReaderPin(pin)
  }, [rows, listKey])
  // Every list shares the window's offset, so each keeps its own: a new list opens at its top, and Back to
  // an entry puts the list it showed where the reader left it (lib/pageViewScroll). Each of the Working
  // and Queue tabs' three lists is a list of its own here. Per board, too: another project's list is a
  // different list.
  usePageViewScroll(`${scope ?? ""}|${listKey}`)
  // After usePageViewScroll's landing, which starts every new list at its top: a list picked from a switch
  // goes back where it was left (switchList).
  useLayoutEffect(() => {
    const y = listLanding.current
    listLanding.current = null
    if (y) window.scrollTo({ top: y, left: 0, behavior: "auto" })
  }, [listKey])

  // THE QUEUE IS EMPTY WHEN ITS LAST ROW HAS FOLDED AWAY, not when the board says so (2026-12-01). The
  // aurora and the Queue badge used to follow the board, so a swiped-away last row vanished, the badge
  // went in the same frame, and the aurora started rising a second later. Now the list says when it draws
  // nothing (ThreadRows), and the badge leaves and the aurora rises together, as the fold finishes.
  // The badge keeps its last count until then. Off the Queue tab nothing folds, so the board decides.
  // Since the Queue's switch (2026-12-02) the list on screen is one of three: the aurora waits for the
  // WHOLE Queue to be empty and that list to have folded, and the badge, which counts Needs you, holds
  // its count while the Needs you list folds its last ask.
  const rowsKey = `${scope ?? ""}|${listKey}`
  const onShownEmptyChange = useCallback((empty: boolean | null) => {
    if (empty === null) setShownEmpty((prev) => (prev?.key === rowsKey ? null : prev))
    else setShownEmpty({ key: rowsKey, empty })
  }, [rowsKey])
  const listShownEmpty = shownEmpty?.key === rowsKey ? shownEmpty.empty : (rows?.length ?? 0) === 0
  useEffect(() => {
    pinnedHadRows.current = onPinned && !listShownEmpty
    runningHadRows.current = onRunning && !listShownEmpty
  })
  const onQueueList = tab === "queue" && !statusView && !!board
  const queueShownEmpty = lists.queue.length === 0 && (onQueueList ? listShownEmpty : true)
  const asks = queueSplit["needs-you"].length
  const lastAsks = useRef(0)
  if (asks > 0) lastAsks.current = asks
  const queueBadge = asks > 0 ? asks : onQueueList && queueView === "needs-you" && !listShownEmpty ? lastAsks.current : 0
  // The switch is up on the Working tab, and on the Queue tab while the Queue has anything to switch
  // between: a wholly empty Queue is the aurora alone, and the switch goes as it rises.
  const queueSwitchShown = onQueueList && !queueShownEmpty

  const currentProject = useCurrentProject()
  const projectSheet = useProjectSheet(currentProject?.home)
  // The scope's own mark beside its name, the one its row in the Projects tab wears: the project's square,
  // or the All projects folder on the Console. The Console's is known from the path, so its frame is there
  // from the first paint and its squares fill in when the registry answers.
  // A PROJECT'S IS THE CARD THIS DEVICE KEPT until the registry answers (lib/projectCardKept.ts), so a
  // reload draws the square and the name in its first frame. It read "Frizz", then the board's name alone,
  // then the name with its square pushing it right: three headers in the first 150ms (2026-12-01, Lubos:
  // "the current state is horrible"). On a device that never read the list, a placeholder holds the
  // square's place and the name's, so nothing shifts when they arrive, and the header never says "Frizz":
  // that names no project, and is not this one's name.
  const scopeProject = onConsole ? undefined : (registry.data?.find((p) => p.slug === scope) ?? (registry.data ? undefined : keptProjectCard(scope)))
  const scopeMark = onConsole
    ? <AllProjectsFolder projects={registry.data ?? []} counts={projectCounts.data} size={PHONE_TITLE_MARK} />
    : scopeProject
      ? <span className={scopeProject.stale ? "grayscale" : undefined}><ProjectSquare project={scopeProject} size={PHONE_TITLE_MARK} /></span>
      : registry.data
        ? null
        : <span aria-hidden data-mobile-title-placeholder className="identity-placeholder shrink-0" style={{ width: PHONE_TITLE_MARK, height: PHONE_TITLE_MARK, borderRadius: "30%" }} />
  // The Console's name comes from the path, not its board: the merged board waits for every project's first
  // answer (api/consoleFeed.ts), and the header read "Frizz" until it came. A project's is its own name
  // (lib/projectName.ts), the one its row on the Projects tab, the new-thread page's title and the desktop
  // crumb wear. It was the origin's owner/repo, which names the repository rather than the project, so the
  // header disagreed with the row just tapped and never followed a rename. The repository is a row in the
  // project's sheet, behind this title (MobileProjectActionsSheet).
  const boardTitle = onConsole ? CONSOLE_LABEL : projectDisplayName(scopeProject, board)
  // Sized inline: `.identity-placeholder` is unlayered CSS, so its `width: 100%` beats a `w-24` utility, and
  // inside the shrink-to-fit title that is 0. A name's x-height and about a short name's length.
  const titleText = boardTitle ?? <span aria-hidden data-mobile-title-placeholder className="identity-placeholder" style={{ width: 96, height: 12 }} />
  // A tile is all ink, so its center is what the eye sets against the title's CAP band, not the line box
  // `items-center` centers it on. Here, under `items-center` alone, it sat high: 0.53px at a real 3x and
  // 0.19px at 2x (sans, 16.5px, raw pixels, 2026-11-30). 0.025em leaves -0.08px at 3x and +0.15px at 2x;
  // the 0.042em first measured under an emulated scale put it 0.55px low at 2x.
  const headerIcon = scopeMark ? <span className="flex shrink-0 translate-y-[0.025em]">{scopeMark}</span> : null
  const rowProps: RowListProps = {
    project: (t) => (onConsole ? consoleProjects.bySlug.get(keyProject(t.id) ?? "") : undefined),
    openSwipe,
    setOpenSwipe,
    openActions: setActionsFor,
    // The triage walk from a thread opened here stays in the Queue list it was opened from (lib/mobileTriage
    // walkWithin); from any other tab it walks the whole Queue, as it did.
    onOpen: (opened: ThreadView) => {
      const view = queueView
      walkWithin(opened.id, tab === "queue" && !statusView ? (t) => queueViewOf(t) === view : null)
    },
  }
  const onProjects = tab === "projects" && !statusView
  const onWorking = tab === "working" && !statusView
  // The switch carries the header's hairline while it is up, and it is drawn only once the board has loaded:
  // until then the header keeps its own edge over the loader (a cold load, a reload on Working, a cold
  // `/status/archived`).
  const workingSwitchShown = onWorking && !!board
  const projectsShown = useRef(false)
  if (onProjects) projectsShown.current = true
  // A PROJECT WHOSE QUEUE IS KNOWN TO BE EMPTY OPENS ON ITS EMPTY QUEUE, before its board arrives
  // (2026-12-01). Switching projects drops the board (store.ts resetProjectState), so every switch drew the
  // list blank for a round trip, started the loader and then cut the aurora in at full strength: a flash per
  // switch, even between two projects with nothing queued (Lubos: "switching between multiple projects with
  // empty Queue flashes it every time"). The rail's counts (lib/projectsQueries.ts, polled every 5s for the
  // Projects badge) already say how many each project has queued, so a zero there draws the empty Queue at
  // once, as opening the Queue tab does, with no loader over it. When the board lands it agrees, and nothing
  // moves; if a row arrived in between, it arrives as any first row does and the aurora fades under it.
  const scopeCounts = scopeProject ? projectCounts.data?.[scopeProject.id] : undefined
  const queueKnownEmpty = !board && scopeCounts?.queued === 0
  const onQueueTab = tab === "queue" && !statusView
  // The Queue list proper: not a status view, and only once the board has loaded (before then the mark
  // writes itself), or once the counts say it is empty.
  const onQueue = onQueueTab && (!!board || queueKnownEmpty)
  // The list waits on the board, so the mark stands in for it: every tab but Projects and a status view,
  // which wait on their own reads, and a Queue already drawn empty.
  const boardLoading = !board && !onProjects && !statusView && !(onQueueTab && queueKnownEmpty)
  // A page opened on a thread's address waits for the board under that thread's sheet, which covers the
  // screen once the board lands. Read once, so the loader keeps its place through its fade-out.
  const [landingOnThread] = useState(() => store.routeThreadSlug !== null)
  const arriving = useBoardArrival(!!board)

  return (
    // NO VIEWPORT HEIGHT, here or on the list below: a phone page is as tall as what is in it (EmptyStage).
    <div data-mobile-board className="relative bg-bg">
      {/* The header, fixed. `env(safe-area-inset-top)`: on a notched phone the status bar sits over the
          top of the viewport, and no headless shot has that inset — so this is a defect no screenshot
          here can show and every real device would. */}
      {/* While a tab's switch is up the switch carries the hairline (ListSwitch): the header's stays,
          transparent, so the header is the same height on every tab. */}
      <div data-mobile-board-header className={`fixed inset-x-0 top-0 ${Z_CHROME} border-b ${workingSwitchShown || queueSwitchShown ? "border-transparent" : "border-border/70"} bg-bg pt-[env(safe-area-inset-top)]`}>
        <div className="flex items-center gap-0.5 pr-0.5" style={{ height: HEADER_ROW_PX }}>
          <div className="min-w-0 flex-1 pl-[18px]">
            {/* ON A PROJECT'S BOARD THE TITLE IS A BUTTON: the project's sheet (MobileProjectActionsSheet),
                the phone's counterpart of the desktop crumb's dropdown, and the door to it that is not a
                gesture (the Projects list's long-press is the other). The mark is in the button too, so
                the whole of it is the target. */}
            {!onProjects && currentProject && projectSheet.open ? (
              <button
                type="button"
                data-mobile-board-title
                aria-label={boardTitle ? `${boardTitle}: project actions` : "Project actions"}
                onClick={() => projectSheet.open?.(currentProject.project)}
                // The 21px line is the ink; the TARGET is the header's whole 56px, out to the screen's left
                // edge past the 18px inset that lines the mark up with the rows below. The empty stretch
                // between it and the gear stays inert, so a stray tap there opens nothing. The truncation
                // is the inner span's: on the button, its overflow clip would clip this.
                className={`${PHONE_TITLE} relative rounded text-left active:opacity-70 before:absolute before:-left-[18px] before:right-0 before:top-1/2 before:h-[56px] before:-translate-y-1/2 before:content-['']`}
              >
                {headerIcon}
                <span className="truncate">{titleText}</span>
              </button>
            ) : (
              <div data-mobile-board-title className={PHONE_TITLE}>
                {onProjects ? null : headerIcon}
                <span className="truncate">{onProjects ? "Projects" : titleText}</span>
              </div>
            )}
          </div>
          <button
            aria-label={preparing ? `Settings, ${preparing.title}` : updateBadge ? "Settings, update available" : "Settings"}
            data-mobile-settings
            onClick={() => (store.showSettings = true)}
            className={`relative flex size-[44px] shrink-0 items-center justify-center rounded-full text-fg/85 active:bg-hover-strong ${HEADER_HIT_Y} before:right-[-2px]`}
          >
            <SettingsIcon size={21} strokeWidth={1.9} />
            {preparing ? (
              <GearPrepareRing fraction={bootViewFraction(preparing)} />
            ) : updateBadge ? (
              <span data-mobile-update-notification aria-hidden className={GEAR_DOT} />
            ) : null}
          </button>
        </div>
      </div>

      <div
        data-mobile-board-list={listKey}
        data-board-arriving={arriving || undefined}
        // `isolate`: the empty queue's aurora paints at -z-10 inside this list, over the page's background
        // and under every row, without ranking against the fixed chrome outside it. No viewport height: the
        // list is as tall as its rows (EmptyStage says why).
        className="isolate flex flex-col"
        style={{
          paddingTop: UNDER_HEADER,
          paddingBottom: `calc(${BAR_PX}px + env(safe-area-inset-bottom))`,
        }}
      >
        {onQueue ? (
          <QueueAurora
            empty={queueShownEmpty}
            covered={snap.drawers.some((d) => !d.closing)}
            boardLoaded={!!board}
            headerPx={HEADER_PX}
            barPx={BAR_PX}
          />
        ) : null}
        {/* Mounted from its first visit on, like the desktop rail in RootLayout: hiding it instead of tearing
            it down keeps every project square and its decoded icon in the DOM as you move between Queue,
            Working, Pinned and Projects. Not before the first visit: mounted with the board, its squares asked
            for every project's icon on every phone load, and on one connection those requests queued ahead of
            the Queue's own (a Queue icon drew 300ms late, measured 2026-11-30). A first visit draws from the
            icons this device kept (lib/projectIconSeen.ts). */}
        {projectsShown.current ? (
          <div className={onProjects ? "contents" : "hidden"}>
            <ProjectsTab registry={registry} counts={projectCounts.data} current={scope ?? undefined} onPickCurrent={() => selectTab(tabMemory.lastList() ?? "queue")} />
          </div>
        ) : null}
        {onProjects ? null : statusView ? (
          // A `/status/<name>` URL is a real route on both shells; answering it with the queue would be
          // the wrong list with nothing saying so. Same component the workpane renders.
          <div className="flex min-h-0 flex-1 flex-col">
            <StatusListView status={statusView} />
          </div>
        ) : !board ? null : onWorking ? (
          <>
            <ListSwitch
              name="working"
              label="Working lists"
              value={workingView}
              onChange={selectWorkingView}
              options={[
                { value: "running", label: "Running", count: lists.running.length },
                { value: "snoozed", label: "Snoozed", count: lists.snoozed.length },
                { value: "done", label: "Done", count: lists.done.length },
              ]}
            />
            {/* One list at a time, mounted while it is empty too so its last row can fold away. Keyed by the
                list and the scope, as the Queue's: another list is drawn as it is. */}
            <div><ThreadRows key={rowsKey} rows={rows ?? []} list={workingView} rowProps={rowProps} onShownEmptyChange={onShownEmptyChange} /></div>
            {/* The empty Running list is the tab's empty card (WorkingEmpty), the one the Queue and Pinned
                tabs' empty states match; the other two lists say so in a line. It shows when the whole tab is
                empty, or when Running is tapped while empty (settledView). */}
            {listShownEmpty ? (
              workingView === "running"
                ? <EmptyStage><WorkingEmpty emptiedHere={runningEmptiedHere} /></EmptyStage>
                : <EmptyBand label={workingView === "snoozed" ? "Nothing snoozed." : "Nothing finished yet."} />
            ) : null}
          </>
        ) : tab === "queue" ? (
          <>
            {queueSwitchShown ? (
              <ListSwitch
                name="queue"
                label="Queue lists"
                value={queueView}
                onChange={selectQueueView}
                options={[
                  { value: "needs-you", label: "Needs you", count: queueSplit["needs-you"].length, ask: true },
                  { value: "finished", label: "Finished", count: queueSplit.finished.length },
                  { value: "resting", label: "Resting", count: queueSplit.resting.length },
                ]}
              />
            ) : null}
            {/* FINISHED'S ONE VERB, the list's own action rather than a row's: every report here marked done
                at once, with Undo in its toast (lib/mobileTriage markAllDoneFromList). In the list, above its
                rows, and it scrolls with them; it stays while the rows fold away, so they do not jump up
                under the reader. */}
            {queueSwitchShown && queueView === "finished" && !listShownEmpty ? (
              <div data-mobile-queue-listbar className="flex items-center justify-between gap-3 pl-4 pr-1.5">
                <span className="min-w-0 truncate text-[13px] text-muted">Acknowledge with a swipe, or all at once.</span>
                <button
                  type="button"
                  data-mobile-mark-all-done
                  disabled={markingAll || queueSplit.finished.length === 0}
                  onClick={() => void markAllFinished()}
                  className="h-[44px] shrink-0 rounded-md px-2.5 text-[13px] font-medium text-fg active:opacity-60 disabled:opacity-50"
                >
                  Mark all done
                </button>
              </div>
            ) : null}
            {/* Mounted while the list is empty too, so its last row can fold away rather than vanish. Keyed
                by the list and the scope: another list, or another project's, is drawn as it is. Each row
                keeps the Queue's column, its rest age. */}
            <div><ThreadRows key={rowsKey} rows={rows ?? []} list="queue" rowProps={rowProps} onShownEmptyChange={onShownEmptyChange} /></div>
            {/* A wholly empty Queue draws nothing here: QueueAurora above is its whole empty state. One empty
                list while the others have rows says so. */}
            {queueSwitchShown && listShownEmpty ? (
              <EmptyBand label={queueView === "needs-you" ? "Nothing needs you." : queueView === "finished" ? "Nothing finished." : "Nothing resting."} />
            ) : null}
          </>
        ) : tab === "pinned" ? (
          <>
            {/* Mounted while the list is empty too, so its last row can fold away rather than vanish. */}
            <div><ThreadRows key={rowsKey} rows={rows ?? []} list="pinned" rowProps={rowProps} onShownEmptyChange={onShownEmptyChange} /></div>
            {listShownEmpty ? <EmptyStage><PinnedEmpty emptiedHere={pinnedEmptiedHere} /></EmptyStage> : null}
          </>
        ) : null}
      </div>

      {/* THE BOARD'S LOADER (FrizzLoader), fixed between the header and the bar like the aurora, so it overlays
          the list rather than standing in it: it fades out over the rows arriving under it. Lifted by the same
          48px as an empty list's line (EmptyBand), so the two sit at one height.
          ON A THREAD'S ADDRESS it is the thread's mark instead, at the screen's center (2026-12-01): the sheet
          that opens when the board lands covers the screen and its loaders stand there at THREAD_LOADER_SIZE,
          so the 64px mark between the bars shrank and dropped 44px as it handed over. */}
      <FrizzLoaderExit
        show={boardLoading}
        className={`pointer-events-none fixed inset-x-0 flex items-center justify-center ${landingOnThread ? "inset-y-0" : "pb-24"}`}
        style={landingOnThread ? undefined : { top: UNDER_HEADER, bottom: `calc(${BAR_PX}px + env(safe-area-inset-bottom))` }}
      >
        <FrizzLoader label={landingOnThread ? THREAD_LOADER_LABEL : PROJECT_LOADER_LABEL} size={landingOnThread ? THREAD_LOADER_SIZE : PHONE_BOARD_LOADER_SIZE} />
      </FrizzLoaderExit>

      {/* THE BAR. Fixed to the bottom edge and never moved by a script: no scroll listener hides it, and
          `env(safe-area-inset-bottom)` lifts its slots over the home indicator. Chrome's layer, the header's
          (lib/layers.ts), so a thread drawer, a sheet, Settings and every toast paint over it. Its fill is
          the page's at 92% under a blur, so a row scrolling under it stays legible as a shape and never
          as text. */}
      <nav
        ref={barRef}
        aria-label="Board"
        data-mobile-bottom-bar
        className={`fixed inset-x-0 bottom-0 ${Z_CHROME} border-t border-border/70 pb-[env(safe-area-inset-bottom)] backdrop-blur-[20px] backdrop-saturate-150`}
        style={{ background: "color-mix(in oklab, var(--color-bg) 92%, transparent)" }}
      >
        <div className="flex items-stretch" style={{ height: BAR_SLOTS_PX }}>
          <BarTab tab="queue" label="Queue" icon={Inbox} active={tab === "queue" && !statusView} badge={{ count: queueBadge, ask: true }} onClick={() => selectTab("queue")} />
          <BarTab tab="working" label="Working" icon={Activity} active={onWorking} badge={{ count: lists.running.length, ask: false }} onClick={() => selectTab("working")} />
          {/* NOT the accent: a permanent yellow pill would out-shout every ask in the list above it, and
              the accent means exactly one thing in this product. The app's own primary-button fill, and
              labelled like every other slot: the verb is the one thing on this screen that is not a
              list. */}
          <button
            type="button"
            data-mobile-new-thread
            aria-label="New thread"
            onClick={openNewThread}
            className="flex min-w-0 flex-1 flex-col items-center justify-center gap-[3px] pt-1 text-fg active:opacity-70"
          >
            <span className="button-outline flex h-[26px] w-[44px] items-center justify-center rounded-full bg-fg text-bg">
              <Plus size={19} strokeWidth={2.4} />
            </span>
            <span className="text-[10.5px] font-semibold leading-[13px] tracking-[-0.005em]">New</span>
          </button>
          <BarTab tab="pinned" label="Pinned" icon={Pin} active={tab === "pinned" && !statusView} badge={{ count: pinnedAsks, ask: true }} onClick={() => selectTab("pinned")} />
          <BarTab tab="projects" label="Projects" icon={LayoutGrid} active={onProjects} badge={{ count: projectsAsks, ask: true }} onClick={() => selectTab("projects")} />
        </div>
      </nav>
      <SheetPresence>{actionsFor ? <ThreadActionsSheet slug={actionsFor} onClose={() => setActionsFor(null)} /> : null}</SheetPresence>
      {projectSheet.element}
    </div>
  )
}

/**
 * The Projects tab: the Projects page's rows (MobileProjectRows), the scope in view checked. A row opens
 * that project's board, All projects the Console's, on the list tab open before the Projects tab; the
 * checked one goes back to that list on this board rather than reloading it.
 */
function ProjectsTab({ registry, counts, current, onPickCurrent }: {
  registry: UseQueryResult<ProjectCard[]>
  counts: Record<string, ProjectRailCounts> | undefined
  current: PhoneScope | undefined
  onPickCurrent: () => void
}) {
  if (registry.error && !registry.data) return <EmptyBand label={`Could not read the project registry: ${String(registry.error)}`} />
  if (!registry.data) {
    return (
      <EmptyStage>
        <FrizzLoader label="Loading projects" size={PHONE_BOARD_LOADER_SIZE} />
      </EmptyStage>
    )
  }
  return <MobileProjectRows projects={registry.data} home={homeDirOf(registry.data)} counts={counts} current={current} onPickCurrent={onPickCurrent} />
}
