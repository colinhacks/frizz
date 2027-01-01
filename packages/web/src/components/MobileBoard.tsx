import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react"
import { SheetPresence } from "../lib/sheetMotion.tsx"
import { FAB_CLEARANCE, PhoneNewThreadFab } from "./PhoneNewThreadSheet.tsx"
import { SavedBoardNote } from "./SavedBoardNote.tsx"
import { useSnapshot } from "valtio"
import { Link, useLocation, useParams } from "react-router"
import { useQueryClient } from "@tanstack/react-query"
import { prefetchUsage } from "../lib/usage.ts"
import { holdKeyboard } from "../lib/focusInTap.ts"
import { Activity, AlarmClock, Check, ChevronLeft, ChevronRight, CircleCheck, Clock, Inbox, Search, type LucideIcon } from "lucide-react"
import { activeBandThread, boardAskThread, boardQueuedThread, childHeldOnHuman, displayTitle, type ProjectCard, type ThreadView } from "@frizz/shared"
import { openThread, store } from "../store.ts"
import { useBoard, useBoardThreads, useChildThreads, useProjectDir } from "../hooks.ts"
import { childThreadState, heldChildState } from "../lib/childThreads.ts"
import { ChildAttentionMark } from "./AttentionMark.tsx"
import { prefs } from "../lib/prefs.ts"
import { otherQueueOrder, QUEUE_ORDERS } from "../lib/queueOrder.ts"
import { BAR_PX, BAR_SLOTS_PX, HEADER_PX, HEADER_ROW_PX, UNDER_HEADER } from "../lib/phoneHeader.ts"
import { rowDimmed, sectionThreads, sessionIndicatorKind, shelfOnly, SPINNING_UP_TITLE, type QueueDirection } from "../groups.ts"
import { BoxSpinner } from "./BoxSpinner.tsx"
import { dispatchMatchIds, unlandedDispatches, useConsolePendingDispatches, usePendingDispatches } from "../lib/pendingDispatch.ts"
import { useNowMs } from "../lib/liveClock.ts"
import { useOptimisticallySteered } from "../lib/steering.ts"
import { useOptimisticallyArchived } from "../lib/optimisticArchive.ts"
import { clearSnoozed, markSnoozed, useOptimisticallySnoozed } from "../lib/optimisticSnooze.ts"
import { mergeShownRows, prefersReducedMotion, type ShownRow } from "../lib/rowMotion.ts"
import { useOptimisticallyPinned } from "../lib/optimisticPin.ts"
import { rpc } from "../api/rpc.ts"
import { showToast } from "../store.ts"
import { formatSnoozeWake } from "../lib/snooze.ts"
import {
  SWIPE_ACTION_W,
  SWIPE_OPEN,
  SWIPE_SLOP,
  SWIPE_SNOOZE_STEPS,
  swipeDragOffset,
  swipeSnoozeAnchor,
  swipeSnoozeInstant,
  swipeSnoozeProgress,
  swipeSnoozeStep,
  swipeSnoozeWashPercent,
  swipeSnoozeWidth,
  type SwipeSnoozeStep,
} from "../lib/swipeSnooze.ts"
import { agentSuffix, liveAgentCount, rowSecondLine } from "../lib/mobileBoardRow.ts"
import { phoneColumnReading, phoneLineReading, phoneLists, phoneQueueEmptyLine, rowInMotion, type PhoneList } from "../lib/phoneLists.ts"
import { CONSOLE_SCOPE, projectsPageState, type PhoneScope } from "../lib/phoneScope.ts"
import { bandScope, toggleBandFold, useBandFolds } from "../lib/sidebarBands.ts"
import { landsOnAsks, phoneTabMemory } from "../lib/phoneTabMemory.ts"
import { PHONE_TITLE, PHONE_TITLE_MARK } from "../lib/phoneTitle.ts"
import { sessionIndicatorFor } from "./Sidebar.tsx"
import { keptProjectCard } from "../lib/projectCardKept.ts"
import { projectDisplayName } from "../lib/projectName.ts"
import { STATUS_LIST_HEADER_CLASS, StatusListView } from "./StatusListView.tsx"
import { WorkingEmpty } from "./WorkingEmpty.tsx"
import { Bone, SkeletonExit } from "./Skeleton.tsx"
import { PHONE_BOARD_SKELETON_ROWS, PhoneBoardSkeleton } from "./BoardSkeleton.tsx"
import { readPhoneRows, writePhoneRows } from "../lib/sidebarPresence.ts"
import { ThreadSkeleton } from "./ThreadSkeleton.tsx"
import { SegmentedControl } from "./ui/SegmentedControl.tsx"
import { QuestionsFeed, ThreadActionsSheet } from "./lazySurfaces.tsx"
import { openQuestionCount } from "../lib/questionsFeed.ts"
import { AllProjectsFolder } from "./MobileProjectRows.tsx"
import { asksLabel } from "./ProjectRail.tsx"
import { useProjectCounts, useProjectsList, useRefreshCountsOn } from "../lib/projectsQueries.ts"
import { useLongPress } from "../lib/longPress.ts"
import { useProjectSheet } from "./MobileProjectActionsSheet.tsx"
import { useCurrentProject } from "./ProjectActions.tsx"
import { trackBottomFloat } from "../lib/queueDockInset.ts"
import { useSavedBoardAt } from "../lib/savedBoards.ts"
import { PHONE_HEADER_HIT_SPLIT, PHONE_HEADER_HIT_Y, PhoneSettingsButton } from "./PhoneSettingsButton.tsx"
import { markDoneFromList } from "../lib/mobileTriage.ts"
import { useNearScreen } from "../lib/nearScreen.ts"
import { captureReaderPin, restoreReaderPin, type ReaderPin } from "../lib/readerPin.ts"
import { landNextViewAtTop, usePageViewScroll } from "../lib/pageViewScroll.ts"
import { Z_CHROME } from "../lib/layers.ts"
import { CONSOLE_LABEL, isConsolePath } from "../lib/base-path.ts"
import { useConsoleProjectList } from "../lib/consoleProjects.ts"
import { boardHref, questionsHref, queueDestination, spaNavigate } from "../lib/router.ts"
import { keyProject } from "../lib/threadKey.ts"
import { ProjectSquare } from "./ProjectRail.tsx"
import { forgoAuroraEntrance, QueueAurora } from "./QueueAurora.tsx"
import { PhoneTabBadge } from "./PhoneTabBadge.tsx"
import { useShownTitle } from "../lib/pendingRename.ts"
import { CountBadge } from "./CountBadge.tsx"
import { loadMoreDone, useDoneList, type DoneList } from "../lib/doneHistory.ts"
import { DonePlaceholderBar, DoneReadFailed } from "./DonePlaceholder.tsx"
import { AppLink, threadLinkHref } from "./AppLink.tsx"
import { PhoneLabelFilter } from "./MobileLabels.tsx"
import { useLabelFilter, useLabelFiltered } from "../lib/threadLabels.ts"

// THE PHONE'S BOARD — a header, ONE list, a bar at the bottom (Queue · Running · Snoozed · Done), and a +.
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
//   · NO COMPOSER ON THIS SCREEN. Starting a thread is the + over the bar; the reply box belongs to a thread.
//
// AND FROM THE SECOND-DRAFT REVIEW (2026-09-30, scratch/mobile-simplify/v2.html § 1):
//
//   · THE ⋯ SHEET IS GONE. Its readings (connection, quota) open Settings now, behind a gear.
//     Settings also holds "Update Frizz" (2026-10-08, maintainer on #52, which proposed a ⋯ sheet
//     again to carry it); the gear wears a dot when a new release line is out, by the desktop's rule.
//   · ONE SECOND LINE PER ROW says what the thread wants; no provider marks, and no ⤷ sub-agent lines
//     (a live count, "· 2 agents", replaces them).
//   · A SNOOZED ROW'S RIGHT COLUMN SAYS WHEN THE THREAD WAKES, not how long ago it rested. (Since
//     2026-12-02 its second line does, and the column is empty, so its title has the row's width:
//     lib/phoneLists `place: "line"`.)
//
// CHANGED 2026-10-08 (maintainer, on #51): mobile thread marks reuse the desktop renderer, including its
// travelling checkbox frames, inner symbols and muted "?". This replaces the 2026-08-17 review's static
// play mark and accent ask; sharing the renderer keeps both surfaces' state and motion consistent. The
// rows still move; the chrome above still does not.
//
// CHANGED 2026-11-29 (colinhacks/frizz#91): THE BANDS MOVED FROM UNDERLINE TABS UNDER THE HEADER TO A BAR
// AT THE BOTTOM, within thumb reach, with New in its center slot and Pinned and Projects as tabs. On
// 2026-12-02 (colinhacks/frizz#175) Running, Snoozed and Done were one Working tab with a switch at its top,
// and the maintainer turned it down. The layout he asked for instead, from its mockup:
//
//   · THE BAR IS FOUR LISTS: QUEUE · RUNNING · SNOOZED · DONE, the rail's bands, each with a fixed slot.
//     Queue's badge counts what it holds that waits on you: every row of the Queue, as the desktop rail's
//     badge does, and the pinned threads asking for an answer (a pinned thread queues only its asks,
//     maintainer 2026-11-06), in a neutral fill. Running's
//     counts its rows, in the same fill: a spinning thread asks nothing of you, so it never takes the
//     accent. Snoozed and Done carry none: nothing in either waits on you. `/status/archived`, the Done
//     list's page of its own until then, lands on the Done tab.
//   · NEW IS A FLOATING + at the bottom right, over the bar, rather than a tab-shaped slot in it.
//   · PROJECTS IS THE HEADER'S ‹, back to the Projects page (ProjectGrid MobileProjectList), as the ← was
//     before #91. It wears no badge: a project's board shows that project alone, and the other projects'
//     asks wait on the Projects page's rows (maintainer 2026-12-03). It wore their
//     sum in the accent, as the Projects tab had, until then.
//   · PINNED IS A SHELF AT THE HEAD OF THE QUEUE, under a "Pinned" head that folds it, then a "Queue" head
//     over the rest that folds the rest, since 2026-12-17 (SectionHead). The folds are the rail's own, kept per
//     board (lib/sidebarBands.ts); folded, a head wears the asks it hides in the accent, the shelf's only
//     those with no Queue row. Pinned was the top of the Queue until 2026-11-19, unlabeled
//     (maintainer),
//     and a tab of its own from then until 2026-12-02.
//   · THE QUEUE STAYS ONE LIST, ordered by time alone as the desktop cue is (lib/mobileTriage phoneBands).
//
// CHANGED 2026-11-30: THE HEADER SAYS WHERE YOU ARE, ON ONE LINE, and the bar says which list: the ‹, the
// scope's mark and name, and the gear. Its second line, "3 need you · 5 working", is gone: the Queue badge
// already counts what needs you, the Running badge what is running, and a header two lines tall on some
// tabs and one on others jumped under the reader's thumb.
//
// ADDED 2026-12-09: THE QUESTIONS VIEW, while Settings › Experiments › Questions view is on: the desktop's
// questions view (QuestionsFeed.tsx), every open question as a card answered where it stands. The desktop opens it
// from a row at the head of the sidebar into the pane. The phone has no pane, and it is not a fifth list beside the
// bar's four: it is the Queue read another way, so a Threads | Questions switch at the top of the Queue flips
// between them, and the bar's Queue stays lit on both (maintainer 2026-12-10, of a fifth tab). The switch scrolls away with the list
// rather than standing over it. ITS ADDRESS IS THE VIEW'S, `/questions` under the board (lib/router.ts
// QUESTIONS_PATH): the view is open exactly while the address says so, so a reload, a link from a desktop and
// Back from a thread opened from a card all land on it.
//
// ADDED 2026-12-23: THE QUEUE'S ORDER IS ON THE QUEUE (maintainer), one tap at the end of its head (SectionHead,
// QueueOrderButton), where only Settings had it. In the head rather than the header above it, because it arranges
// this list and none of the bar's other three, and an icon there would take its room from the project's name.

type Tab = "queue" | "questions" | "running" | "snoozed" | "done"
// The tabs a board remembers and reopens on (below). Not the questions view: its address alone opens it (the header comment),
// so a board never lands on it from memory, and index.html's boot paint picks it from the address alone too.
const LISTS: readonly Tab[] = ["queue", "running", "snoozed", "done"]
/** The Questions page's header (STATUS_LIST_HEADER_CLASS's `h-10`), which index.html's boot paint leaves room for. */
const QUESTIONS_PAGE_HEADER_PX = 40
/** The Threads | Questions switch atop the Queue: 10px above its 32px track and 10px below, over the head's band.
 *  index.html's boot paint leaves it the same room. */
const QUEUE_SWITCH_PX = 52
/** The head that opens the Queue tab whenever it draws a row (SectionHead's `h-8`): Pinned's, else the Queue's, and
 *  under the switch the questions view's. index.html's boot paint leaves it the same room. */
const SECTION_HEAD_PX = 32

// THE OPEN TAB OUTLIVES THE BOARD'S REMOUNT, AND A RELOAD. A thread's full-screen page replaces the board,
// and Back from it mounts a new one: without this it came back on the Queue whatever tab it had left. An
// entry opens on the tab it showed, any other board on the last tab shown, so picking another project on
// the Projects page opens it on the list that was open before. In sessionStorage, so a reload keeps both
// (lib/phoneTabMemory.ts has the rule and every way it is met). The questions view is not a list it remembers.
const tabMemory = phoneTabMemory<Tab>(LISTS, LISTS)

/** Desktop's exact mark, with a spoken state instead of a hover-only tooltip on touch screens. */
// The popover's first paragraph describes the state (and park); its worker prose is not an icon label.
const markLabel = (tip: string | null | undefined) => tip?.split("\n\n")[0] ?? "At rest"

export function MobileThreadMark({ t }: { t: ThreadView }) {
  const { node, tip } = sessionIndicatorFor(t)
  return <span className="inline-flex" data-mobile-thread-indicator={sessionIndicatorKind(t)} role="img" aria-label={markLabel(tip)}>{node}</span>
}


// SWIPE A ROW TO TRIAGE IT — snooze or finish without opening the thread.
//
// The two verbs are the two the queue actually needs away from a desk, and they are the SAME RPCs the
// desktop header's snooze menu and check call (`setThreadSnooze`, `completeThread`), so a swipe and a
// click cannot mean different things. Pulling past the open stop scrubs through every hour (1h..23h)
// and day up to a week (1d..6d, 1w, lib/swipeSnooze.ts); releasing settles the row open with that span
// locked onto the Snooze button for a confirming tap.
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

export function SwipeRow({
  open,
  leaving = false,
  onOpenChange,
  onSnooze,
  onDone,
  children,
}: {
  open: boolean
  /** The list is folding this row away (ThreadRows). */
  leaving?: boolean
  onOpenChange: (open: boolean) => void
  /** Each resolves true when the row is leaving the list, and false when it stays (the verb failed or was declined). */
  onSnooze: (step: SwipeSnoozeStep) => Promise<boolean>
  onDone: () => Promise<boolean>
  children: React.ReactNode
}) {
  const [dx, setDx] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [step, setStep] = useState(0)
  const start = useRef<{
    x: number
    y: number
    claimed: boolean
    fromOpen: boolean
    claimX: number
    baseOffset: number
    baseDist: number
    initialStep: number
    rowWidth: number
    dx: number
    step: number
  } | null>(null)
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
    else if (!dragging && prefersReducedMotion()) {
      setExposed(false) // no transition to wait for
      setStep(0)
    }
  }, [open, dismissed, dragging])
  const offset = open ? -SWIPE_OPEN : 0
  const shown = dragging ? `${dx}px` : dismissed ? "-100%" : `${offset}px`
  const currentStep = SWIPE_SNOOZE_STEPS[step]!
  const snoozeWidth = swipeSnoozeWidth(dx, dragging)
  const wash = swipeSnoozeWashPercent(step)
  const progress = swipeSnoozeProgress(step)
  const snoozeStyle: CSSProperties = wash > 0
    ? {
        width: snoozeWidth,
        backgroundColor: `color-mix(in oklab, var(--frizz-elevated) ${100 - wash}%, var(--frizz-attention))`,
      }
    : { width: snoozeWidth }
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
          type="button"
          data-mobile-swipe-snooze
          data-mobile-swipe-snooze-preset={currentStep.value}
          data-mobile-swipe-step={step}
          aria-label={currentStep.ariaLabel}
          onClick={() => act(() => onSnooze(currentStep))}
          className={`relative flex flex-col items-center justify-center before:pointer-events-none before:absolute before:inset-y-0 before:-left-[2px] before:w-[2px] before:bg-inherit before:content-[''] motion-reduce:transition-none ${
            dragging ? "transition-[background-color,color] duration-150" : "transition-[width,background-color,color] duration-200 ease-out"
          } ${wash > 0 ? "text-attention active:brightness-95" : "bg-elevated text-muted active:bg-panel-2"}`}
          style={snoozeStyle}
        >
          <Clock size={18} />
          <span className="mt-[3px] whitespace-nowrap text-[11.5px] font-medium leading-[14px] tabular-nums">
            {currentStep.label}
          </span>
          <span aria-hidden data-mobile-swipe-meter className="mt-[4px] flex h-[3px] w-[42px] overflow-hidden rounded-full bg-current/20">
            <span
              className={`h-full rounded-full bg-current ${dragging ? "" : "transition-[width] duration-150 motion-reduce:transition-none"}`}
              style={{ width: `${progress}%` }}
            />
          </span>
        </button>
        <button
          type="button"
          data-mobile-swipe-done
          onClick={() => act(onDone)}
          className="flex flex-col items-center justify-center bg-live/85 text-bg active:brightness-95"
          style={{ width: SWIPE_ACTION_W }}
        >
          {/* Lucide's Check path spans y 6..17 of 24 (center 11.5 vs Clock's 12), so +0.375px at 18px levels its ink with Clock's (measured at dsf 4, sans, 2026-12-21). */}
          <Check size={18} strokeWidth={2.6} className="translate-y-[0.375px]" />
          <span className="mt-[3px] text-[11.5px] font-medium leading-[14px]">Done</span>
          <span aria-hidden className="mt-[4px] h-[3px]" />
        </button>
      </div>
      <div
        data-swipe-dismissed={dismissed || undefined}
        className={`relative ${exposed ? "bg-bg" : ""} ${dragging ? "" : "transition-transform duration-200 ease-out motion-reduce:transition-none"}`}
        style={{ transform: `translateX(${shown})` }}
        onDragStart={(e) => e.preventDefault()}
        onTransitionEnd={(e) => {
          if (e.target !== e.currentTarget || e.propertyName !== "transform") return
          if (!open && !dismissed && !dragging) {
            setExposed(false)
            setStep(0)
          }
        }}
        onPointerDown={(e) => {
          if (e.pointerType === "mouse" && e.button !== 0) return
          const initialStep = open ? step : 0
          const baseOffset = open ? -SWIPE_OPEN : 0
          start.current = {
            x: e.clientX,
            y: e.clientY,
            claimed: false,
            fromOpen: open,
            claimX: e.clientX,
            baseOffset,
            baseDist: open ? swipeSnoozeAnchor(initialStep) : 0,
            initialStep,
            rowWidth: e.currentTarget.getBoundingClientRect().width,
            dx: baseOffset,
            step: initialStep,
          }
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
            // Re-dragging an already-open row measures steps past the claim point so SWIPE_SLOP never skips two hours.
            s.claimX = s.fromOpen ? e.clientX : s.x
            setDragging(true)
            setExposed(true)
            if (s.initialStep !== step) setStep(s.initialStep)
            e.currentTarget.setPointerCapture(e.pointerId)
          }
          const nextDx = swipeDragOffset(s.baseOffset + moveX, s.rowWidth)
          const nextStep = swipeSnoozeStep(Math.max(0, s.baseDist - (e.clientX - s.claimX)))
          s.dx = nextDx
          if (nextStep !== s.step) {
            s.step = nextStep
            setStep(nextStep)
            navigator.vibrate?.(5)
          }
          setDx(nextDx)
        }}
        onPointerUp={() => {
          const s = start.current
          start.current = null
          if (!s?.claimed) return
          const settled = s.dx < -SWIPE_OPEN / 2
          setDragging(false)
          setDx(0)
          if (!settled && s.dx === 0 && !open) {
            setExposed(false)
            setStep(0)
          }
          onOpenChange(settled)
        }}
        onPointerCancel={() => {
          const s = start.current
          start.current = null
          if (!s?.claimed) return
          setDragging(false)
          setDx(0)
          setStep(s.initialStep)
          if (!open && s.dx === 0) setExposed(false)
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

/**
 * What a row needs from the list it sits in, so every list draws its rows alike. MobileBoard memoizes it, and
 * both callbacks are state setters, so a list whose rows did not move skips (ThreadRows) and a row whose thread
 * did not change skips (MobileThreadRow).
 */
interface RowListProps {
  project: (t: ThreadView) => ProjectCard | undefined
  openSwipe: string | null
  setOpenSwipe: (id: string | null) => void
  openActions: (id: string) => void
}

/** What a row reads on its right and on its second line, if it has one: for the row and for its plain form (FarRow). */
function useRowLine(t: ThreadView, list: PhoneList) {
  const now = useNowMs()
  const kind = sessionIndicatorKind(t)
  const inMotion = rowInMotion(t)
  const projectDir = useProjectDir()
  const childThreads = useChildThreads(t.id)
  // A PARENT QUEUED FOR ITS CHILD (ThreadView.queuedByChild): its own rest asks nothing, and the child held
  // on the human has no row of its own here either (shared isChildThread), so the line names the child and
  // wears its mark — the phone's form of the desktop's child row under the parent.
  const held = t.queuedByChild ? childThreads.filter(childHeldOnHuman) : []
  const line = held.length
    ? { text: held.length === 1 ? displayTitle(held[0]!) : `${held.length} child threads`, tail: held.length === 1 ? "needs you" : "need you" }
    : rowSecondLine(t, kind, inMotion, now, projectDir, phoneLineReading(list, t, now, inMotion))
  // What follows the line, kept whole while the line ellipsizes: the list's wake, then the agent count.
  const tail = [line?.tail, agentSuffix(liveAgentCount(t), childThreads.filter((c) => childThreadState(c) === "running").length)].filter(Boolean).join(" · ")
  return { heldState: heldChildState(held.map(childThreadState)), line, tail, right: phoneColumnReading(list, t, now, inMotion) }
}
const ROW_TITLE_CLASS = "text-[15.5px] font-medium leading-[21px] tracking-[-0.005em]"
const ROW_LINE_CLASS = "flex min-w-0 text-[13.5px] leading-[19px] text-muted"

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
 *
 * A ROW RE-RENDERS WHEN ITS OWN THREAD DOES, and not on every delta to the board (2026-12-18). A delta keeps
 * the object of every thread it did not touch (store.ts threadsWithDelta), so the memo holds while every
 * other prop is a primitive, a project card from the registry, or one of the list's state setters. The row's
 * own reads are each narrow: its title's pending rename, the project root, its children (by identity),
 * and the shared 30s clock. Until then the list handed every row new callbacks on every
 * render, so each delta re-rendered every row of the open list with its swipe frame, mark and link: ~1,500
 * row renders every 15s on a project's Queue with 12 threads running, and ~4,300 on All projects.
 * phoneBoardPush.e2e.test.ts pins it on both.
 */
export const MobileThreadRow = memo(function MobileThreadRow({
  t,
  list,
  last,
  project,
  openSwipe,
  setOpenSwipe,
  openActions,
  leaving = false,
}: {
  t: ThreadView
  list: PhoneList
  last?: boolean
  /** The row's project, on the all-projects board alone (see the square below). */
  project?: ProjectCard
  /** Gone from the board, and folding away (ThreadRows): no longer a row the reader can be in. */
  leaving?: boolean
  openSwipe: boolean
  setOpenSwipe: RowListProps["setOpenSwipe"]
  openActions: RowListProps["openActions"]
}) {
  const onOpenSwipe = (open: boolean) => {
    if (!leaving) setOpenSwipe(open ? t.id : null)
  }
  const press = useLongPress(() => {
    setOpenSwipe(null)
    openActions(t.id)
  })
  const title = useShownTitle(t)
  const { heldState, line, tail, right } = useRowLine(t, list)
  const dim = rowDimmed(t)
  const strongInk = dim ? "text-fg/75" : "text-fg"
  return (
    // GRAYED BY THE RAIL'S OWN RULE (groups.ts rowDimmed): a snoozed or done row, on every list, so a done
    // thread left pinned reads as done on the Pinned shelf rather than as one more handoff in the Queue.
    // The row's opacity AND its strong ink (the title, the line's lead), as the rail does both: the light
    // theme holds the opacity at .95 for contrast (theme.css), so there the ink is all the reader sees.
    <div className={dim ? "mobile-row-dim" : undefined}>
      <SwipeRow
        open={openSwipe}
        leaving={leaving}
        onOpenChange={onOpenSwipe}
        onSnooze={async (picked) => {
          const until = swipeSnoozeInstant(picked)
          markSnoozed(t.id, until) // the row leaves the Queue on the swipe, as Done's does (lib/optimisticSnooze.ts)
          try {
            await rpc.setThreadSnooze({ slug: t.id, sessionId: t.sessionId ?? "", until, prompt: null })
            showToast(`Snoozed · ${formatSnoozeWake(until)}`)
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
      <AppLink
        data-mobile-thread-row={leaving ? undefined : t.id}
        data-mobile-row-leaving={leaving ? t.id : undefined}
        data-mobile-row-list={list}
        {...press}
        href={threadLinkHref(t.id)}
        onNavigate={() => openThread(t.id)}
        // No callout, no text selection: a hold on a row is the actions gesture, not a copy.
        style={{ WebkitTouchCallout: "none", WebkitUserSelect: "none", userSelect: "none" }}
        className="flex w-full items-start gap-3 px-4 py-[11px] text-left active:bg-hover"
      >
        <span className="flex h-[21px] w-[18px] shrink-0 items-center justify-center">
          <MobileThreadMark t={t} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-px">
          <span className="flex min-w-0 items-baseline gap-2.5">
            <span data-mobile-row-title className={`min-w-0 flex-1 truncate ${ROW_TITLE_CLASS} ${strongInk}`}>
              {title}
            </span>
            {right ? (
              <span data-mobile-row-right className="shrink-0 text-[12px] leading-[21px] tabular-nums text-faint">{right}</span>
            ) : null}
          </span>
          {line || tail || project ? (
            // The wake and the agent count sit OUTSIDE the truncating span, so a long activity line
            // ellipsizes before them and never swallows them.
            <span data-mobile-row-line className={ROW_LINE_CLASS}>
              {line ? (
                <span className="min-w-0 truncate">
                  {heldState ? <span className="mr-1.5 inline-flex align-baseline"><ChildAttentionMark state={heldState} /></span> : null}
                  {"lead" in line && line.lead ? <span className={`font-semibold ${strongInk}`}>{line.lead} </span> : null}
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
      </AppLink>
      </SwipeRow>
      {last ? null : <div className="ml-[46px] h-px bg-border/70" />}
    </div>
  )
})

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
/**
 * A thread just started from the phone's new-thread page before the server answers with its row
 * (lib/pendingDispatch): matches MobileThreadRow's exact padding, icon slot, title and hairline so the real
 * Running row takes its place without jumping.
 */
function MobileStartingRow({ project, last }: { project?: ProjectCard; last?: boolean }) {
  return (
    <div data-mobile-starting-row role="status" aria-label="Starting thread">
      <div className="flex w-full items-start gap-3 px-4 py-[11px] text-left">
        <span className="flex h-[21px] w-[18px] shrink-0 items-center justify-center">
          <span className="inline-flex"><BoxSpinner /></span>
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-px">
          <span className="flex min-w-0 items-baseline gap-2.5">
            <span className="min-w-0 flex-1 truncate text-[15.5px] font-medium leading-[21px] tracking-[-0.005em] text-fg">
              {SPINNING_UP_TITLE}
            </span>
          </span>
          {project ? (
            <span className="flex min-w-0 text-[13.5px] leading-[19px] text-muted">
              <span data-mobile-row-project={project.slug} className="ml-auto flex h-[19px] shrink-0 items-center pl-2.5" title={project.name}>
                <ProjectSquare project={project} size={16} />
              </span>
            </span>
          ) : null}
        </span>
      </div>
      {last ? null : <div className="ml-[46px] h-px bg-border/70" />}
    </div>
  )
}

// The rows a list draws in its first render: a tall phone's screen and more. The rest wait to be near it.
const FIRST_ROWS = 24
// THE HEIGHT OF A ROW NOT DRAWN YET: Safari on iOS anchors no scroll, so a box above the reader that is drawn
// taller or shorter moves what they are reading. A row is one of two heights, by whether it has a second line,
// and both are measured on the list's first row before the list paints, and set on the list's element.
const ROW_HEIGHT_VARS = { one: "--row-height-1", two: "--row-height-2" }

/** Both heights of a drawn row, read by taking its second line away or giving it one. */
function measureRowHeights(row: Element): { one: number; two: number } | null {
  const content = row.firstElementChild
  const text = row.querySelector("[data-mobile-row-title]")?.parentElement?.parentElement
  if (!content || !text) return null
  const height = () => content.getBoundingClientRect().height
  const line = text.querySelector<HTMLElement>("[data-mobile-row-line]")
  const drawn = height()
  if (line) {
    line.style.display = "none"
    const one = height()
    line.style.display = ""
    return { one, two: drawn }
  }
  const probe = document.createElement("span")
  probe.className = ROW_LINE_CLASS
  probe.textContent = "x"
  text.append(probe)
  const two = height()
  probe.remove()
  return { one: drawn, two }
}

/**
 * A row away from the screen: its link and its words, without the swipe, the press or the icons that make a row
 * heavy to restyle (lib/nearScreen.ts), so find in page and a screen reader still have the whole list. As tall as
 * the row was, or as a row with as many lines is. Its words wrap, under the edge it is cut at: a match past the end
 * of one line would be found and not scrolled to. Re-renders when its own thread does, as the row does.
 */
const FarRow = memo(function FarRow({ t, list, named, was }: { t: ThreadView; list: PhoneList; named: boolean; was: number | undefined }) {
  const title = useShownTitle(t)
  const { line, tail, right } = useRowLine(t, list)
  const words = line ? [("lead" in line && line.lead) || null, line.text].filter(Boolean).join(" ") : ""
  const second = [words, tail].filter(Boolean).join(" · ")
  const two = Boolean(second || named)
  // What it was holds until a line comes or goes while it is away.
  const drawnAs = useRef(two)
  return (
    <AppLink
      data-row-away
      href={threadLinkHref(t.id)}
      onNavigate={() => openThread(t.id)}
      aria-label={[markLabel(sessionIndicatorFor(t).tip), title, right, second].filter(Boolean).join(" ")}
      className={`block overflow-hidden pl-[46px] pr-4 pt-[11px] ${ROW_TITLE_CLASS}`}
      style={{ height: was !== undefined && drawnAs.current === two ? was : two ? `var(${ROW_HEIGHT_VARS.two}, 65px)` : `var(${ROW_HEIGHT_VARS.one}, 45px)` }}
    >
      {title}
      {second ? <span className={`mt-px font-normal tracking-normal ${ROW_LINE_CLASS}`}>{second}</span> : null}
    </AppLink>
  )
})

/**
 * One row's place in its list: the element its motion plays on, which always stands, and the row in it while
 * it is near the screen (lib/nearScreen.ts has why), or `held` open. Away from it, `far`.
 */
function RowSlot({ id, index, leaving, startNear, held, nodes, far, children }: {
  id: string
  index: number
  leaving: boolean
  startNear: boolean
  /** Keep the row whatever its distance: a swipe left open has a snooze step picked in it. */
  held: boolean
  nodes: RefObject<Map<string, HTMLDivElement>>
  /** Stands in for the row, given the height it last had: undefined until it has been drawn once. */
  far: (was: number | undefined) => React.ReactNode
  children: React.ReactNode
}) {
  const ref = useRef<HTMLDivElement | null>(null)
  const { near, height } = useNearScreen(ref, startNear)
  const attach = useCallback((el: HTMLDivElement | null) => {
    ref.current = el
    if (el) nodes.current.set(id, el)
    else nodes.current.delete(id)
  }, [id, nodes])
  return (
    <div
      data-row-motion={id}
      // Its place in the list, for the stagger of the board's first rows (styles.css `data-board-arriving`).
      style={{ "--row-i": index } as CSSProperties}
      inert={leaving || undefined}
      ref={attach}
    >
      {near || held ? children : far(height)}
    </div>
  )
}

const ThreadRows = memo(function ThreadRows({ rows, list, rowProps, onShownEmptyChange, startingCount = 0 }: {
  rows: readonly ThreadView[]
  list: PhoneList
  rowProps: RowListProps
  /** Whether the list draws no row at all, leaving rows included: the empty queue's aurora waits for the last fold. */
  onShownEmptyChange?: (empty: boolean | null) => void
  /** Pending optimistic starting rows standing directly above this list (Running tab). */
  startingCount?: number
}) {
  const nodes = useRef(new Map<string, HTMLDivElement>())
  const anims = useRef(new Map<string, Animation>())
  const moves = useRef(new Map<string, Animation>())
  // Leaving rows whose fold has finished, to be dropped at the next render.
  const folded = useRef(new Set<string>())
  const [foldTick, setFoldTick] = useState(0)
  const committed = useRef<{ rows: readonly ThreadView[]; shown: ShownRow<ThreadView>[]; foldTick: number; startingCount: number } | null>(null)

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
    committed.current = { rows, shown, foldTick, startingCount }
    for (const key of folded.current) if (!shown.some((r) => r.key === key)) folded.current.delete(key)
    if (!before || before.shown === shown || !snapshot) return
    const still = prefersReducedMotion()
    const was = new Map(before.shown.map((r) => [r.key, r]))
    const changes = shown.filter((r) => was.get(r.key)?.leaving !== r.leaving).length
    const animate = changes <= MAX_ANIMATED_CHANGES
    // A pending MobileStartingRow just gave way to the real Running row: drop it in at full height
    // rather than collapsing the stand-in and expanding the real row from 0px.
    const replacedStarting = before.startingCount > startingCount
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
        if (!animate || (replacedStarting && !w)) continue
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

  // A few rows joining a list that stands are drawn at once: each opens to its own height, measured as it lands.
  const arriving = prev !== null && shown.length - prev.shown.length <= MAX_ANIMATED_CHANGES

  // Once the list is long enough to hold a far row: its element lives as long as it does.
  const measured = useRef(false)
  useLayoutEffect(() => {
    if (measured.current || shown.length <= FIRST_ROWS) return
    const first = nodes.current.get(shown[0]!.key)
    const heights = first && measureRowHeights(first)
    if (!first?.parentElement || !heights) return
    measured.current = true
    first.parentElement.style.setProperty(ROW_HEIGHT_VARS.one, `${heights.one}px`)
    first.parentElement.style.setProperty(ROW_HEIGHT_VARS.two, `${heights.two}px`)
  })

  const empty = shown.length === 0
  useLayoutEffect(() => onShownEmptyChange?.(empty), [empty, onShownEmptyChange])
  // Withdrawn when the list goes: a report outliving it would be read when the tab comes back, by then stale
  // (the queue emptied on another tab), and flash the old badge count and hold the aurora down for a render.
  useLayoutEffect(() => () => onShownEmptyChange?.(null), [onShownEmptyChange])

  return (
    <>
      {shown.map(({ key, item: t, leaving }, i) => (
        <RowSlot
          key={key}
          id={key}
          index={i}
          leaving={leaving}
          startNear={i < FIRST_ROWS || arriving}
          held={!leaving && rowProps.openSwipe === t.id}
          nodes={nodes}
          far={(was) => <FarRow t={t} list={list} named={rowProps.project(t) !== undefined} was={was} />}
        >
          <MobileThreadRow
            t={t}
            list={list}
            last={i === shown.length - 1}
            leaving={leaving}
            project={rowProps.project(t)}
            openSwipe={!leaving && rowProps.openSwipe === t.id}
            setOpenSwipe={rowProps.setOpenSwipe}
            openActions={rowProps.openActions}
          />
        </RowSlot>
      ))}
    </>
  )
})

/**
 * WHERE AN EMPTY LIST STANDS: fixed to the screen between the header and the bar, lifted 96px off its
 * center, and never in the list's flow. Every empty state on the phone board draws here (EmptyBand,
 * WorkingEmpty), and phonePageFits.guard.test.ts fails on one that centers itself in the list instead.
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
 * IT NEVER TAKES A TAP: nothing an empty state draws is a control, and the + floats over it.
 */
// `inset`: what stands at the head of the list above it (the Threads | Questions switch, the Questions page's header),
// so a short screen centers the empty state below it rather than over it.
function EmptyStage({ children, inset = 0 }: { children: React.ReactNode; inset?: number }) {
  return (
    <div
      data-empty-stage
      className="fixed inset-x-0 pointer-events-none flex flex-col items-center justify-center px-10 pb-24 text-center"
      style={{ top: inset ? `calc(${UNDER_HEADER} + ${inset}px)` : UNDER_HEADER, bottom: `calc(${BAR_PX}px + env(safe-area-inset-bottom))` }}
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
 * was already loaded when this mounted is not an arrival, and neither is a tab opened later. Nor is the board
 * this phone kept (lib/savedBoards.ts): it is there to be read at once, and the live one lands on its rows.
 */
function useBoardArrival(loaded: boolean, saved: boolean): boolean {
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
    if (!saved) setArriving(true)
  }, [loaded, saved])
  useEffect(() => {
    if (!arriving) return
    const timer = setTimeout(() => setArriving(false), BOARD_ARRIVAL_MS)
    return () => clearTimeout(timer)
  }, [arriving])
  return arriving
}

// How far below the screen the end of the Done tab's rows may be before the next page is read: a screen
// and more, so a reader scrolling at a reading pace meets rows rather than the placeholders below them.
const DONE_READ_AHEAD_PX = 1200
// Placeholder rows under the last Done row read: enough to fill what a fast flick reveals at the end.
const DONE_PLACEHOLDER_ROWS = 3

/**
 * THE FOOT OF THE DONE TAB while older Done threads are still on the server (lib/doneHistory.ts): the
 * placeholder rows every Done list draws for rows still to come (DonePlaceholder.tsx). It reads the next
 * page once it comes within DONE_READ_AHEAD_PX of the screen — asked on every scroll and after every page
 * lands, since a page that leaves it still in reach must read another. A read that failed offers to try
 * again rather than trying forever. Memoized on its list, which useDoneList keeps until its rows or its
 * read's state move, so a board delta elsewhere does not draw it again.
 */
const DoneMore = memo(function DoneMore({ list }: { list: DoneList }) {
  const ref = useRef<HTMLDivElement>(null)
  const { loading, failed } = list
  const rowCount = list.rows.length
  useEffect(() => {
    if (loading || failed) return
    let frame = 0
    const check = () => {
      frame = 0
      const el = ref.current
      if (el && el.getBoundingClientRect().top < window.innerHeight + DONE_READ_AHEAD_PX) loadMoreDone()
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(check)
    }
    check()
    window.addEventListener("scroll", onScroll, { passive: true })
    window.addEventListener("resize", onScroll)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      window.removeEventListener("scroll", onScroll)
      window.removeEventListener("resize", onScroll)
    }
  }, [loading, failed, rowCount])
  return (
    <div ref={ref} data-mobile-done-more aria-busy={loading || undefined}>
      {failed ? (
        <div className="py-2.5 pl-[46px] pr-4 text-[14px] leading-[19px]">
          <DoneReadFailed />
        </div>
      ) : (
        Array.from({ length: DONE_PLACEHOLDER_ROWS }, (_, i) => (
          // A row's shape (MobileThreadRow): its title's line and its summary's, at their sizes and
          // padding, and the rule a real row draws under it, so the placeholders keep the rows' pitch.
          <div key={i} data-done-placeholder className="flex h-[65px] flex-col gap-px pb-[11px] pl-[46px] pr-4 pt-[11px]">
            {/* The title's line as MobileThreadRow sets it, baseline-aligned with the 12px rest time beside
                it, which makes it a pixel taller than its own 21px and is where the summary line starts. */}
            <span className="flex items-baseline gap-2.5">
              <span className="flex-1 text-[15.5px] leading-[21px]"><DonePlaceholderBar /></span>
              <span className="text-[12px] leading-[21px]">{"\u00a0"}</span>
            </span>
            <span className="text-[13.5px] leading-[19px]"><DonePlaceholderBar width="40%" height={7} /></span>
          </div>
        ))
      )}
    </div>
  )
})

/** What a filtered list says when no thread in it carries a picked label: "No threads labeled bug or design." */
export function filteredEmptyLine(labels: readonly string[], what = "threads"): string {
  const names = labels.length > 1 ? `${labels.slice(0, -1).join(", ")} or ${labels[labels.length - 1]}` : labels[0]
  return `No ${what} labeled ${names}.`
}

function EmptyBand({ label, inset }: { label: string; inset?: number }) {
  return (
    <EmptyStage inset={inset}>
      <p data-empty-band className="m-0 text-[15px] text-muted">{label}</p>
    </EmptyStage>
  )
}

/**
 * A HEAD OVER A PART OF THE QUEUE TAB: "Pinned", which folds the shelf, then "Queue" over the rest, which folds
 * it too (2026-12-17, as the rail's Queue band does) and ends in the Queue's order. No counts: the bar's
 * Queue badge already counts the Queue, and a second number beside it would disagree with it by the pinned
 * asks. Folded, a head wears the asks it hides in the accent, the one thing that has to show through a fold.
 *
 * THE QUEUE'S HEAD STANDS WITHOUT A SHELF TOO, since 2026-12-23: it holds the order, which has one place whether or
 * not a thread is pinned. It folds nothing there (no `onToggle`, so no chevron), because the tab is then the
 * Queue alone. An empty Queue with no shelf draws no head: the aurora has the screen, with nothing to order.
 *
 * A FILLED BAND, THE CHEVRON FIRST (maintainer 2026-12-21, from a mockup of four). The chevron used to follow the
 * name at 4.75px of ink, turned down while its part was open, and "Pinned ⌄" is how a menu looks, so an open
 * section read as a dropdown. It leads now, as on the rail (Sidebar SectionHeader), centered in the rows' 18px
 * column of marks, and the name stands over their titles. Measured in sans at dsf 4, open and folded, light and
 * dark: the chevron's ink is centered on the marks' (25px in) and 0.13px off the name's cap band.
 *
 * Not sticky: the shelf is a few rows, and a head stuck under the header would cover the row the reader is on.
 * Memoized, as the rows are: the board re-renders on every delta.
 */
const SectionHead = memo(function SectionHead({ label, folded = false, asks = 0, onToggle, order, over = "rows" }: {
  label: string
  folded?: boolean
  asks?: number
  /** Folds its part. Without it the head is only the part's name. */
  onToggle?: () => void
  /** Whether the head ends in the queue's order, and whether there are rows for it to order. */
  order?: "on" | "off"
  /** What the name stands over: the rows' titles, or the questions view's cards, which start at the page's inset. */
  over?: "rows" | "cards"
}) {
  const inside = (
    <>
      {over === "rows" ? (
        <span className="flex w-[18px] shrink-0 justify-center">
          {onToggle ? <ChevronRight size={15} strokeWidth={2.2} className={folded ? undefined : "rotate-90"} /> : null}
        </span>
      ) : null}
      <span>{label}</span>
      {folded && asks > 0 ? <CountBadge count={asks} size="tile" label={asksLabel(asks)} className="ml-auto" data-mobile-shelf-asks /> : null}
    </>
  )
  const part = "flex h-full min-w-0 flex-1 items-center gap-3 px-4 text-left"
  return (
    // `z-[1]`: the order's target reaches past the band, over the edge of the row under it, which is drawn later.
    <div data-mobile-section-band className="relative z-[1] flex h-8 items-center bg-hover-strong text-[13px] font-semibold leading-[18px] text-muted">
      {onToggle ? (
        <button type="button" data-mobile-section-header={label.toLowerCase()} aria-expanded={!folded} onClick={onToggle} className={`${part} active:opacity-70`}>
          {inside}
        </button>
      ) : (
        <div data-mobile-section-header={label.toLowerCase()} className={part}>{inside}</div>
      )}
      {order ? <QueueOrderButton disabled={order === "off"} /> : null}
    </div>
  )
})

/**
 * THE QUEUE'S ORDER, ONE TAP (2026-12-23): it names the order on and switches to the other. The sidebar's chip for
 * the same preference opens a menu (RailViewChips), and until this the phone's only way was Settings › Queue. There
 * are two orders, so a menu or a sheet would be a second tap that chooses nothing.
 *
 * Its glyph ends on the rows' right edge, under which the rest times line up, and follows the words: a right-aligned
 * control whose words change width moves its other end, and the glyph under the thumb stays put. MEASURED in sans at
 * dsf 8, both orders, light and dark: the two glyphs share one ink box, 0.08px off the words' cap band, and the
 * -0.375px puts its right edge on the rest times'. The band is 32px; the target is 44.
 */
const QueueOrderButton = memo(function QueueOrderButton({ disabled = false }: { disabled?: boolean }) {
  const order = useSnapshot(prefs).queueOrder
  const { label, Icon } = QUEUE_ORDERS[order]
  return (
    <button
      type="button"
      data-mobile-queue-order={order}
      aria-label={`Queue order: ${label}. Switch to ${QUEUE_ORDERS[otherQueueOrder(order)].label}`}
      disabled={disabled}
      onClick={() => (prefs.queueOrder = otherQueueOrder(prefs.queueOrder))}
      className="relative flex h-full shrink-0 items-center gap-1.5 pl-3 pr-4 text-[13px] font-medium leading-[18px] text-fg/80 before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] active:opacity-70 disabled:text-muted-50"
    >
      <span>{label}</span>
      <Icon size={15} strokeWidth={2} aria-hidden className="-mr-[0.375px] shrink-0" />
    </button>
  )
})

/** The Threads | Questions switch over the Queue. Its counts and addresses are its props, so a board delta that moves
 *  none of them passes it by. */
const QueueSwitch = memo(function QueueSwitch({ value, threads, questions, threadsHref, questionsHref, onChange }: {
  value: "queue" | "questions"
  threads: number | undefined
  questions: number | undefined
  threadsHref: string
  questionsHref: string
  onChange: (next: "queue" | "questions") => void
}) {
  return (
    <div data-mobile-queue-switch className="px-4 py-2.5">
      <SegmentedControl
        label="Show"
        size="md"
        value={value}
        options={[
          { value: "queue", label: "Threads", count: threads, href: threadsHref },
          { value: "questions", label: "Questions", count: questions, href: questionsHref },
        ]}
        onChange={onChange}
      />
    </div>
  )
})

/** The Pinned and Queue heads' folds, one function each, so the memoized heads skip a board delta. */
const togglePinnedFold = () => toggleBandFold("pinned")
const toggleQueueFold = () => toggleBandFold("queue")

// THE HEADER'S MEASURE (lib/phoneHeader.ts): the header's row is drawn at HEADER_ROW_PX and the list pads its
// top by UNDER_HEADER, so the two cannot drift apart (mobileStickySections.e2e.test.ts checks the painted
// edges agree). Its buttons reach its edges (PhoneSettingsButton PHONE_HEADER_HIT_Y).

/**
 * A tab of the bar: its icon over a 10.5px label, the open one in the foreground, the rest muted. Its
 * badge (PhoneTabBadge, which also says how it moves) sits off the icon's top-right corner, with a 2px
 * cut-out of the bar's own fill, in the neutral fill the app's switches and step dots use. That fill was
 * `elevated` in the mockup, which is white in light mode, so the badge was a digit on a white disc on a
 * near-white bar (2026-11-29).
 */
const BarTab = memo(function BarTab({ tab, label, icon: Icon, active, badge, onSelect }: {
  tab: Tab
  label: string
  icon: LucideIcon
  active: boolean
  badge?: number
  /** MobileBoard's selectTab, the same function across board deltas, so a tab whose count and light are unchanged skips one. */
  onSelect: (tab: Tab) => void
}) {
  return (
    <button
      type="button"
      data-mobile-tab={tab}
      aria-current={active ? "page" : undefined}
      aria-label={badge ? `${label}, ${badge}` : label}
      onClick={() => onSelect(tab)}
      className={`flex min-w-0 flex-1 flex-col items-center justify-center gap-[3px] pt-1 active:opacity-70 ${active ? "text-fg" : "text-muted"}`}
    >
      <span className="relative flex h-[26px] items-center justify-center">
        <Icon size={23} strokeWidth={active ? 2.1 : 1.8} />
        {badge !== undefined ? <PhoneTabBadge count={badge} /> : null}
      </span>
      <span className={`text-[10.5px] leading-[13px] tracking-[-0.005em] ${active ? "font-semibold" : ""}`}>{label}</span>
    </button>
  )
})

/**
 * THE LISTS, EACH THE SAME ARRAY UNTIL ITS ROWS MOVE. Every delta re-cuts every list from the whole board, so
 * each was a new array on each one, and the open list measured every row's box and diffed its rows for motion
 * (ThreadRows) though the delta had touched a thread in another list. A list whose rows are the same threads,
 * in the same order, keeps the array it had, and its memoized ThreadRows skips.
 */
function useSteadyLists(next: Record<PhoneList, ThreadView[]>): Record<PhoneList, ThreadView[]> {
  const held = useRef(next)
  const prev = held.current
  if (prev === next) return prev
  let changed = false
  const steady = {} as Record<PhoneList, ThreadView[]>
  for (const key of Object.keys(next) as PhoneList[]) {
    const a = prev[key]
    const b = next[key]
    const same = a.length === b.length && a.every((t, i) => t === b[i])
    steady[key] = same ? a : b
    if (!same) changed = true
  }
  const out = changed ? steady : prev
  held.current = out
  return out
}

/**
 * THE BOARD'S HEADER: the way to the Projects page, the scope's mark and name (its project's sheet behind it on
 * a project's board), the label filter, search and the gear. Its own component and memoized, because it reads
 * nothing off the board but the name MobileBoard hands it: MobileBoard re-renders on every delta, and drew all
 * of this again with it until 2026-12-18.
 */
const PhoneBoardHeader = memo(function PhoneBoardHeader({ scope, onConsole, scopeProject, boardTitle, openSheet }: {
  scope: PhoneScope | null
  onConsole: boolean
  /** The project this board shows, or the card this device kept until the registry answers (MobileBoard). */
  scopeProject: ProjectCard | undefined
  boardTitle: string | null
  /** Opens the project's sheet, where this board has one. */
  openSheet: (() => void) | null
}) {
  // `.data` read here, on every render: react-query re-renders a reader for the fields it read, and for every
  // change at all when it read none, so a project's header, which reads neither below once its card is known,
  // drew again at each counts poll (twice: the fetch, then its answer).
  const projects = useProjectsList().data
  const counts = useProjectCounts().data
  // The scope's own mark beside its name (MobileBoard's scopeProject has why it is there from the first frame).
  const scopeMark = onConsole
    ? <AllProjectsFolder projects={projects ?? []} counts={counts} size={PHONE_TITLE_MARK} />
    : scopeProject
      ? <span className={scopeProject.stale ? "grayscale" : undefined}><ProjectSquare project={scopeProject} size={PHONE_TITLE_MARK} /></span>
      : projects
        ? null
        : <span aria-hidden data-mobile-title-placeholder className="identity-placeholder shrink-0" style={{ width: PHONE_TITLE_MARK, height: PHONE_TITLE_MARK, borderRadius: "30%" }} />
  // Sized inline: `.identity-placeholder` is unlayered CSS, so its `width: 100%` beats a `w-24` utility, and
  // inside the shrink-to-fit title that is 0. A name's x-height and about a short name's length.
  const titleText = boardTitle ?? <span aria-hidden data-mobile-title-placeholder className="identity-placeholder" style={{ width: 96, height: 12 }} />
  // A tile is all ink, so its center is what the eye sets against the title's CAP band, not the line box
  // `items-center` centers it on. Here, under `items-center` alone, it sat high: 0.53px at a real 3x and
  // 0.19px at 2x (sans, 16.5px, raw pixels, 2026-11-30). 0.025em leaves -0.08px at 3x and +0.15px at 2x;
  // the 0.042em first measured under an emulated scale put it 0.55px low at 2x.
  const headerIcon = scopeMark ? <span className="flex shrink-0 translate-y-[0.025em]">{scopeMark}</span> : null
  // Fixed. `env(safe-area-inset-top)`: on a notched phone the status bar sits over the top of the viewport,
  // and no headless shot has that inset — so this is a defect no screenshot here can show and every real
  // device would.
  return (
    <div data-mobile-board-header className={`fixed inset-x-0 top-0 ${Z_CHROME} border-b border-border/70 bg-bg pt-[env(safe-area-inset-top)]`}>
      <div className="flex items-center gap-0.5 px-0.5" style={{ height: HEADER_ROW_PX }}>
        {/* ‹ TO THE PROJECTS PAGE (lib/phoneScope.ts projectsPageState): a new entry, so Back from the page
            comes back here, and its state names this board, which the page checks and which keeps the bare
            `/` from forwarding straight back. No badge: what other projects ask waits on that page.
            Its target reaches 2px past its right side, over the row's gap, to the title's: a tap between
            the two opened nothing until 2026-12-17. */}
        <Link
          to="/"
          state={projectsPageState(scope)}
          data-mobile-projects
          aria-label="Projects"
          className={`relative flex size-[44px] shrink-0 items-center justify-center rounded-full text-fg/85 active:bg-hover-strong ${PHONE_HEADER_HIT_Y} before:left-[-2px] before:right-[-2px]`}
        >
          {/* 1.2px down: the chevron's ink is centered in its box, and the title's cap band sits below the
              row's center, so it rode 1.19px high against a capitalized name (dsf 8, sans, 2026-12-02). */}
          <ChevronLeft size={26} strokeWidth={2} className="translate-y-[1.2px]" />
        </Link>
        <div className="min-w-0 flex-1">
          {/* ON A PROJECT'S BOARD THE TITLE IS A BUTTON: the project's sheet (MobileProjectActionsSheet),
              the phone's counterpart of the rail's right-click menu, and the door to it that is not a
              gesture (the Projects page's long-press is the other). The mark is in the button too, so
              the whole of it is the target. */}
          {openSheet ? (
            <button
              type="button"
              data-mobile-board-title
              aria-label={boardTitle ? `${boardTitle}: project actions` : "Project actions"}
              onClick={openSheet}
              // The 21px line is the ink; the TARGET is the header's whole 56px. The empty stretch between
              // it and the gear stays inert, so a stray tap there opens nothing. The truncation is the
              // inner span's: on the button, its overflow clip would clip this.
              className={`${PHONE_TITLE} relative rounded text-left active:opacity-70 before:absolute before:inset-x-0 before:top-1/2 before:h-[56px] before:-translate-y-1/2 before:content-['']`}
            >
              {headerIcon}
              <span className="truncate">{titleText}</span>
            </button>
          ) : (
            <div data-mobile-board-title className={PHONE_TITLE}>
              {headerIcon}
              <span className="truncate">{titleText}</span>
            </div>
          )}
        </div>
        {/* SEARCH: the phone's way into the command palette, which a computer opens with ⌘K. The same
            palette, so it finds the same threads, projects, older sessions and actions. Drawn as the
            gear is, so the two read as one pair. `-mr-[9px]` sets the pair's INK 19.5px apart, as the ‹
            and the project's mark are: side by side on the row's 2px gap the two 44px circles drew 28.5px
            of ink between the glass and the gear (dsf 4, sans, scripts/ink-gaps.mjs, 2026-12-08), and
            read as two strangers. The 7px the two targets share is split at its middle (PHONE_HEADER_HIT_SPLIT).
            The tap raises the keyboard on a stand-in that hands it to the palette's field as it opens
            (lib/focusInTap.ts holdKeyboard): a field focused after the tap leaves an iPhone's keyboard down. */}
        <PhoneLabelFilter />
        <button
          type="button"
          aria-label="Search"
          data-mobile-search
          onClick={() => {
            holdKeyboard()
            store.showShortcuts = false
            store.showPalette = true
          }}
          className={`relative flex size-[44px] shrink-0 items-center justify-center -mr-[9px] rounded-full text-fg/85 active:bg-hover-strong ${PHONE_HEADER_HIT_Y} ${PHONE_HEADER_HIT_SPLIT} before:left-0 before:right-[3.5px] [[data-phone-label-filter]+&]:before:left-[3px]`}
        >
          <Search size={21} strokeWidth={1.9} />
        </button>
        <PhoneSettingsButton />
      </div>
    </div>
  )
})

/**
 * THE BOARD'S PLACEHOLDER (BoardSkeleton.tsx): the list's rows where they will land, fixed between the header and
 * the bar like the aurora, so it overlays the list rather than standing in it, and fades out over the rows arriving
 * under it. It drew the Frizz mark at 64px here until 2026-12-04. Not on a thread's address, which draws the thread's
 * placeholders over the whole board instead (ThreadPlaceholder). Memoized: it stays mounted after the board lands,
 * and the board re-renders on every delta.
 */
const BoardPlaceholder = memo(function BoardPlaceholder({ show, rows, inset }: { show: boolean; rows: number | null; /** What stands above the list, in px. */ inset: number }) {
  return (
    <SkeletonExit
      show={show}
      className="pointer-events-none fixed inset-x-0 overflow-hidden"
      style={{ top: inset ? `calc(${UNDER_HEADER} + ${inset}px)` : UNDER_HEADER, bottom: `calc(${BAR_PX}px + env(safe-area-inset-bottom))` }}
    >
      <PhoneBoardSkeleton rows={rows} />
    </SkeletonExit>
  )
})

/**
 * A THREAD'S ADDRESS WAITS FOR ITS BOARD UNDER THE THREAD'S OWN PLACEHOLDERS (ThreadSkeleton.tsx), over the whole
 * screen where the thread's sheet will stand once the board lands, rather than over a board this page is not going to
 * show. Last in the page and on the chrome's layer, so it covers the header and the bar drawn before it; it fades out
 * under the sheet that covers it. It stands while the thread is parked, not while the board loads: a Queue the counts
 * already call empty is drawn before the board, and the thread is not placed until the board is. Its ← leaves the
 * link for the board, since it covers the board's own way out. Memoized, as BoardPlaceholder is.
 */
const ThreadPlaceholder = memo(function ThreadPlaceholder({ show }: { show: boolean }) {
  return (
    <SkeletonExit show={show} className={`fixed inset-0 ${Z_CHROME} flex flex-col bg-panel pt-[env(safe-area-inset-top)]`}>
      <ThreadSkeleton phone onClose={() => spaNavigate(queueDestination("/"), { replace: true })} />
    </SkeletonExit>
  )
})

/** Whether the Queue can draw empty before its board arrives (MobileBoard's queueKnownEmpty): the rail's
 *  counts say nothing is queued, and the Queue drew no rows the last time it showed. The counts leave out a
 *  pinned thread at rest, which the remembered length counts with its open shelf. */
export function queueKnownEmptyBeforeBoard(queued: number | undefined, rememberedRows: number | null): boolean {
  return queued === 0 && (rememberedRows ?? 0) === 0
}

// The drawer stack and the modals stay the App's, and the restart overlay the PageFrame's around every
// page: they are identical on both shells and mounting them twice would stack two of everything.
export function MobileBoard() {
  const board = useBoard()
  const snap = useSnapshot(store)
  const now = useNowMs()
  // The all-projects board names each row's project; a project's own board has one, in its header.
  const onConsole = isConsolePath()
  const consoleProjects = useConsoleProjectList(onConsole)
  // What this board shows, for the Projects page's check. The URL's slug, so it is known before the board
  // arrives; the board's own on the unprefixed launching project, whose URL names none. App records the
  // same scope as where a bare `/` opens next time (lib/phoneScope.ts).
  const { slug: urlSlug } = useParams()
  const scope: PhoneScope | null = onConsole ? CONSOLE_SCOPE : (urlSlug ?? board?.projectSlug ?? null)
  // The usage card in Settings opens on readings already in the cache (lib/usage.ts): nothing else on a
  // phone asks for them, and the first Codex read can start a server.
  const queryClient = useQueryClient()
  useEffect(() => prefetchUsage(queryClient), [queryClient])
  const { key: entryKey, state: entryState } = useLocation()
  // `/status/archived` WAS the Done list's own page (until 2026-12-02), opened from a row under the
  // Running and Snoozed sections. A bookmark, a reload of an old entry or Back to one still says it, so it
  // lands on the Done tab, and the address is put back to the board's once the board can name it (below).
  // Any other status is a desktop list the phone has no tab for, drawn as the workpane draws it.
  const routeStatus = snap.view.startsWith("status:") ? snap.view.slice(7) : null
  const archivedRoute = routeStatus === "archived"
  const statusView = archivedRoute ? null : routeStatus
  const [tabState, setTabState] = useState<Tab>(() =>
    archivedRoute ? "done" : store.paneQuestions ? "questions" : (tabMemory.initial(entryKey, landsOnAsks(entryState) ? "queue" : null) ?? "queue"),
  )
  // THE QUESTIONS TAB IS ITS ADDRESS (the header comment): open while the address is the questions view, whatever
  // was picked before it, and never while it is not.
  const tab: Tab = snap.paneQuestions ? "questions" : tabState === "questions" ? "queue" : tabState
  useEffect(() => {
    if (tab !== "questions") tabMemory.remember(entryKey, tab)
  }, [tab, entryKey])
  // ONE row open at a time — two half-open rows read as a rendering fault.
  const [openSwipe, setOpenSwipe] = useState<string | null>(null)
  // The thread whose actions sheet a long-press opened, if any.
  const [actionsFor, setActionsFor] = useState<string | null>(null)
  // The bar holds the bottom edge, which is the toaster's too: publish it (PhoneNewThreadFab publishes the +),
  // so a toast rides above them instead of over a tab or the + (lib/queueDockInset.ts), and a control focused
  // under them is scrolled clear.
  const barRef = useRef<HTMLElement>(null)
  useEffect(() => (barRef.current ? trackBottomFloat("phone-bottom-bar", barRef.current) : undefined), [])
  // Both optimistic overlays, exactly as the rail composes them: a just-sent steer pulls a row into the
  // running reading and a just-clicked Mark-as-done drops it into Done, each folded in BEFORE any band
  // is derived — so a row's appearance and its band always land together. The phone adds a just-swiped
  // Snooze (lib/optimisticSnooze.ts), which moves the row into Snoozed the same way.
  // Untracked, like the desktop rail's (hooks.ts useBoardThreads): the bands below walk every thread.
  const boardThreads = useBoardThreads()
  // THE LABEL FILTER (lib/threadLabels.ts, the tag in the header): every list below, and its badge, is drawn
  // from the threads carrying one of the picked labels, as the desktop rail's bands are.
  const labelFilter = useLabelFilter()
  const filtering = labelFilter.length > 0
  const all = useLabelFiltered(useOptimisticallySnoozed(useOptimisticallyPinned(useOptimisticallyArchived(useOptimisticallySteered(boardThreads)))), labelFilter)
  const { queueOrder, questionsRow } = useSnapshot(prefs)
  const sections = useMemo(() => sectionThreads(all, queueOrder), [all, queueOrder])
  // Every open question the feed draws, as the desktop row counts them: off the board itself, through the header's
  // label filter, which narrows the tab as it does the other lists (QuestionsFeed).
  const questionThreads = useLabelFiltered(boardThreads, labelFilter)
  const questionCount = useMemo(() => openQuestionCount(questionThreads), [questionThreads])
  // The Threads | Questions switch heads the Queue and the questions view while the experiment is on, and only then
  // (AGENTS.md § Controls stay put), from the first frame: its counts arrive with the board. Off, the view's address
  // still opens it, as a page over the board like a status list: its own header, no tab lit, and any tab leaves it.
  const queueSwitch = questionsRow && !statusView && (tab === "queue" || tab === "questions")
  // That page's header stands from the first frame too, the loading rows below it (index.html's boot paint leaves
  // each the same room), so nothing lands on a placeholder still fading out.
  const questionsPage = tab === "questions" && !questionsRow && !statusView
  // What either stands above the list, which an empty state leaves room for, and the loading rows with it, under
  // the head that opens the Queue tab (SectionHead) and the switched-to questions view.
  const listInset = questionsPage ? QUESTIONS_PAGE_HEADER_PX : queueSwitch ? QUEUE_SWITCH_PX : 0
  const rowsInset = listInset + (!questionsPage && (tab === "queue" || tab === "questions") ? SECTION_HEAD_PX : 0)

  // Every list, cut from the rail's bands and put in its own order (lib/phoneLists.ts). Re-cut once a
  // minute rather than on every tick of the clock: only the order of Snoozed reads it, and a wake moves
  // relative to another only when one of them passes.
  const minute = Math.floor(now / 60_000)
  const lists = useSteadyLists(useMemo(() => phoneLists(sections, queueOrder, minute * 60_000), [sections, queueOrder, minute]))
  // Counted with `boardAskThread` — the queue rows `needsAction` calls asks — which is also what the server
  // counts for the projects list's badges, so the shelf's badge and the Projects page's count one thing.
  // The shelf's are only the asks with no Queue row: one that has its Queue row (Settings › Queue › Include
  // pinned threads) is the Queue's to count, as the rail dots no such pin (pinWearsQueueDot).
  const shelfOnlyAsks = useMemo(() => lists.pinned.filter((t) => shelfOnly(t) && boardAskThread(t)).length, [lists.pinned])
  const queueAsks = useMemo(() => lists.queue.filter(boardAskThread).length, [lists.queue])
  // The registry and every project's counts, for the header's mark and an empty Queue's first paint
  // (queueKnownEmpty below). Polled while the board is up: the desktop rail polls the same key the whole time
  // (ProjectRail), so this costs a phone what it costs a desktop.
  const registry = useProjectsList()
  const projectCounts = useProjectCounts()
  // …asked for again when this board's own change (lib/projectsQueries.ts useRefreshCountsOn), counted off the
  // board as the server counts it, with no optimistic overlay (`boardThreads`, above). Not on the Console, whose
  // board is every project's.
  const ownCounts = useMemo(
    () => (board && !onConsole ? { queued: boardThreads.filter(boardQueuedThread).length, running: boardThreads.filter(activeBandThread).length, asks: boardThreads.filter(boardAskThread).length } : undefined),
    [board, onConsole, boardThreads],
  )
  useRefreshCountsOn(ownCounts)
  // The Pinned shelf's and the Queue's folds, the rail's own for this board (lib/sidebarBands.ts): open until
  // folded, and remembered per board in this browser.
  const folds = useBandFolds(bandScope())
  const pinnedFolded = folds.pinned

  // A page that opens on another tab or a status list has no aurora entrance to play later (QueueAurora).
  const openedOnQueue = useRef(tab === "queue" && !statusView).current
  useEffect(() => {
    if (!openedOnQueue) forgoAuroraEntrance()
  }, [openedOnQueue])
  // The old Done address, reached however it was (a reload, a deep link, Back or Forward to an entry it
  // wrote): the Done tab.
  useEffect(() => {
    if (archivedRoute) setTabState("done")
  }, [archivedRoute])
  // …and the address put back to the board's, in place (the router's store → URL sync replaces it), so a
  // reload after picking another tab does not land on Done again. Not before the board names its own
  // address: on the launching project's unprefixed URL the bare `/` forwards (queueDestination).
  const boardLoaded = !!board
  useEffect(() => {
    if (archivedRoute && boardLoaded) store.view = "todos"
  }, [archivedRoute, boardLoaded])
  // One function for as long as the board shows the same list or status page, so a bar tab whose count and
  // light are unchanged skips a board delta (BarTab).
  const selectTab = useCallback((next: Tab) => {
    setOpenSwipe(null)
    setTabState(next)
    // A tab is a different list: it starts at its top, and so does a tab picked again. Leaving a status
    // list, the tab lands once the Back arrives (lib/pageViewScroll): scrolling here first would land while
    // the status list is still on screen, which would keep that 0 as its own place for a Forward.
    if (statusView) {
      landNextViewAtTop()
      // Leaving a status list replaces its entry with the board's, as it always has.
      spaNavigate(queueDestination("/"), { replace: true })
      return
    }
    // Switching to the questions view, or leaving it, rewrites this entry's address (lib/router.ts's sync), as a tab
    // switch writes no entry of its own.
    if ((next === "questions") !== store.paneQuestions) store.paneQuestions = next === "questions"
    window.scrollTo({ top: 0, left: 0, behavior: "auto" })
  }, [statusView])

  const onQueueTab = tab === "queue" && !statusView
  // THE PINNED SHELF stands at the head of the Queue tab while the board has a pinned thread, and until the
  // last one has folded away (its rows report when they draw nothing, as the Queue's do).
  const [pinnedShelfUp, setPinnedShelfUp] = useState(false)
  const onPinnedShownEmpty = useCallback((empty: boolean | null) => setPinnedShelfUp(empty === false), [])
  const shelfShown = onQueueTab && !!board && (lists.pinned.length > 0 || pinnedShelfUp)
  // The Queue folds only beside a shelf: without one the tab IS the Queue, with nothing else to show, and a
  // fold left on from a shelf since unpinned must not hide it (SectionHead).
  const queueFolded = shelfShown && folds.queue
  // The Done tab draws the Done threads down to the oldest the board is sure of: it holds only the newest
  // of them, and reads older pages as the tab is scrolled near its end (lib/doneHistory.ts, DoneMore).
  const doneList = useDoneList(lists.done, boardThreads)
  // The questions view draws cards, not rows: nothing here reads or holds a row of it.
  const rows = statusView || tab === "questions" ? null : tab === "done" ? doneList.rows : lists[tab]
  // Optimistic dispatches still in flight appear immediately as Running rows and bump the Running badge,
  // matching desktop Sidebar/ConsoleSidebar (lib/pendingDispatch).
  const projectPending = usePendingDispatches(undefined, board?.projectSlug)
  const consolePending = useConsolePendingDispatches()
  const pendingDispatches = onConsole ? consolePending : projectPending
  const starting = useMemo(
    () => (pendingDispatches.length === 0 || filtering ? [] : unlandedDispatches(pendingDispatches, dispatchMatchIds(boardThreads))),
    [pendingDispatches, boardThreads, filtering],
  )
  const runningBadge = lists.running.length + starting.length
  // The empty Running list's entrance plays again when its last row leaves while the tab is open
  // (WorkingEmpty).
  const onRunning = tab === "running" && !statusView
  const runningHadRows = useRef(false)
  const runningEmptiedHere = onRunning && runningHadRows.current

  // A ROW ARRIVING, MOVING OR CHANGING HEIGHT ABOVE THE READER NEVER MOVES THEM (lib/readerPin). A thread
  // that rests can move into the Queue, and iOS Safari has no scroll anchoring at all, so the list holds
  // the row the reader is on itself: read here, off the rows this render replaces, measured from under
  // the fixed header, and put back by the layout effect below. On every change of the rows rather than
  // only of their order, because without anchoring a row above that grows a line pushes just the same. The
  // Queue tab's rows are its open shelf's and the Queue's together. A different list is a different list:
  // switching tabs holds nothing.
  const listKey = statusView ? `status:${statusView}` : tab
  const shownRows = useMemo(
    () => [...(shelfShown && !pinnedFolded ? [lists.pinned] : []), ...(queueFolded ? [] : [rows])],
    [shelfShown, pinnedFolded, queueFolded, lists.pinned, rows],
  )
  // HOW LONG THE LIST IS, its open shelf's rows included, for the placeholder the next load draws before its
  // board (BoardSkeleton.tsx), up to the placeholder's own rows. Keyed by the project the board names, so a
  // switch cannot file one project's list under the next one's address, and by the list, which is the one a
  // reload of this entry opens on.
  const boardScope = onConsole ? CONSOLE_SCOPE : (board?.projectSlug ?? null)
  // The questions view draws cards, not rows: it files its count of them, so a reload of an empty feed draws none.
  const listLength = board && tab === "questions" && !statusView ? Math.min(questionCount, PHONE_BOARD_SKELETON_ROWS.length) : board && rows ? Math.min(shownRows.reduce((n, list) => n + (list?.length ?? 0), 0), PHONE_BOARD_SKELETON_ROWS.length) : null
  useEffect(() => {
    if (boardScope !== null && listLength !== null) writePhoneRows(boardScope, tab, listLength)
  }, [boardScope, tab, listLength])
  // Read once per list: the landing board writes its own length while the placeholder is still fading out.
  const placeholderRows = useMemo(() => readPhoneRows(scope, tab), [scope, tab])
  const committedRowsRef = useRef<{ rows: readonly unknown[]; key: string; order: QueueDirection } | null>(null)
  const rowPinRef = useRef<ReaderPin | null>(null)
  const committedRows = committedRowsRef.current
  // A new order is the reader's own doing, not the list moving under them: holding the row they were on would
  // scroll the page to wherever the flip sent it, off the head they just tapped (QueueOrderButton).
  if (committedRows && committedRows.key === listKey && committedRows.order === queueOrder && rows && committedRows.rows !== shownRows) rowPinRef.current = captureReaderPin()
  useLayoutEffect(() => {
    const pin = rowPinRef.current
    rowPinRef.current = null
    committedRowsRef.current = { rows: shownRows, key: listKey, order: queueOrder }
    if (pin) restoreReaderPin(pin)
  }, [shownRows, listKey, queueOrder])
  // Every list shares the window's offset, so each keeps its own: a new list opens at its top, and Back to
  // an entry puts the list it showed where the reader left it (lib/pageViewScroll). Per board, too: another
  // project's list is a different list. A board read again on the way Back has no rows to land in until it arrives.
  usePageViewScroll(boardLoaded ? `${scope ?? ""}|${listKey}` : null)

  // THE QUEUE IS EMPTY WHEN ITS LAST ROW HAS FOLDED AWAY, not when the board says so (2026-12-01). The
  // aurora and the Queue badge used to follow the board, so a swiped-away last row vanished, the badge
  // went in the same frame, and the aurora started rising a second later. Now the list says when it draws
  // nothing (ThreadRows), and the badge leaves and the aurora rises together, as the fold finishes.
  // The badge keeps its last count until then. Off the Queue tab nothing folds, so the board decides.
  const rowsKey = `${scope ?? ""}|${listKey}`
  const [shownEmpty, setShownEmpty] = useState<{ key: string; empty: boolean } | null>(null)
  const onShownEmptyChange = useCallback((empty: boolean | null) => {
    if (empty === null) setShownEmpty((prev) => (prev?.key === rowsKey ? null : prev))
    else setShownEmpty({ key: rowsKey, empty })
  }, [rowsKey])
  const listShownEmpty = shownEmpty?.key === rowsKey ? shownEmpty.empty : (rows?.length ?? 0) === 0
  useEffect(() => {
    runningHadRows.current = onRunning && (!listShownEmpty || starting.length > 0)
  })
  const queueShownEmpty = onQueueTab && !!board ? listShownEmpty : lists.queue.length === 0
  // Count the whole Queue plus pinned asks not already in the list.
  const lastQueueCount = useRef(0)
  if (lists.queue.length > 0) lastQueueCount.current = lists.queue.length
  const queueBadge = (lists.queue.length > 0 ? lists.queue.length : queueShownEmpty ? 0 : lastQueueCount.current) + shelfOnlyAsks
  // THE AURORA IS THE TAB'S EMPTY STATE ONLY WHILE THE TAB DRAWS NO SHELF. Its "Nothing needs you right now"
  // would stand under a pinned ask, and its words, centered on the screen, under the shelf's rows; with a
  // shelf, an empty Queue says so in a line under its head instead.
  // Nor while the board is filtered: an empty Queue then says only that no thread with those labels waits.
  const auroraEmpty = queueShownEmpty && !shelfShown && !filtering

  const currentProject = useCurrentProject()
  const projectSheet = useProjectSheet(currentProject?.home)
  // The scope's own mark beside its name, the one its row on the Projects page wears: the project's square,
  // or the All projects folder on the Console. The Console's is known from the path, so its frame is there
  // from the first paint and its squares fill in when the registry answers.
  // A PROJECT'S IS THE CARD THIS DEVICE KEPT until the registry answers (lib/projectCardKept.ts), so a
  // reload draws the square and the name in its first frame. It read "Frizz", then the board's name alone,
  // then the name with its square pushing it right: three headers in the first 150ms (2026-12-01, a report). On a device that never read the list, a placeholder holds the
  // square's place and the name's, so nothing shifts when they arrive, and the header never says "Frizz":
  // that names no project, and is not this one's name.
  const scopeProject = useMemo(
    () => (onConsole ? undefined : (registry.data?.find((p) => p.slug === scope) ?? (registry.data ? undefined : keptProjectCard(scope)))),
    [onConsole, registry.data, scope],
  )
  // The Console's name comes from the path, not its board: the merged board waits for every project's first
  // answer (api/consoleFeed.ts), and the header read "Frizz" until it came. A project's is its own name
  // (lib/projectName.ts), the one its row on the Projects page, the new-thread page's title and the desktop
  // crumb wear. It was the origin's owner/repo, which names the repository rather than the project, so the
  // header disagreed with the row just tapped and never followed a rename. The repository is a row in the
  // project's sheet, behind this title (MobileProjectActionsSheet).
  const boardTitle = onConsole ? CONSOLE_LABEL : projectDisplayName(scopeProject, board)
  // The title's press, held to one function so the header skips a board delta (PhoneBoardHeader).
  const openSheetRef = useRef<(() => void) | null>(null)
  openSheetRef.current = currentProject && projectSheet.open ? () => projectSheet.open?.(currentProject.project) : null
  const openSheet = useCallback(() => openSheetRef.current?.(), [])
  const rowProps = useMemo<RowListProps>(() => ({
    project: (t) => (onConsole ? consoleProjects.bySlug.get(keyProject(t.id) ?? "") : undefined),
    openSwipe,
    setOpenSwipe,
    openActions: setActionsFor,
  }), [onConsole, consoleProjects, openSwipe])
  // A PROJECT WHOSE QUEUE IS KNOWN TO BE EMPTY OPENS ON ITS EMPTY QUEUE, before its board arrives
  // (2026-12-01). Switching projects drops the board (store.ts resetProjectState), so every switch drew the
  // list blank for a round trip, started the loader and then cut the aurora in at full strength: a flash per
  // switch, even between two projects with nothing queued (a report: "switching between multiple projects with
  // empty Queue flashes it every time"). The rail's counts (lib/projectsQueries.ts, polled every 5s while
  // the board is up) already say how many each project has queued, so a zero there draws the empty Queue at once,
  // as opening the Queue tab does, with no loader over it. When the board lands it agrees, and nothing
  // moves; if a row arrived in between, it arrives as any first row does and the aurora fades under it.
  // A pinned thread at rest is not counted, so a zero is no answer for a Queue that drew rows last time: its open
  // shelf is in the length it remembers (placeholderRows), and its placeholder stays until the board lands.
  const scopeCounts = scopeProject ? projectCounts.data?.[scopeProject.id] : undefined
  const queueKnownEmpty = !board && queueKnownEmptyBeforeBoard(scopeCounts?.queued, placeholderRows)
  // The Queue list proper: not a status view, and only once the board has loaded (before then its
  // placeholder stands in), or once the counts say it is empty.
  const onQueue = onQueueTab && (!!board || queueKnownEmpty)
  // The list waits on the board, so its placeholder stands in for it: every tab but a status view, which waits on
  // its own read, and a Queue already drawn empty.
  const boardLoading = !board && !statusView && !(onQueueTab && queueKnownEmpty)
  // A page opened on a thread's address waits for the board under that thread's sheet, which covers the
  // screen once the board lands. Read once, so the loader keeps its place through its fade-out.
  const [landingOnThread] = useState(() => store.routeThreadSlug !== null)
  // The thread the address names, parked until the board can place it (store.ts resolveRoutedThread): through
  // the board's first read, an older thread's own lookup, or a Console project's first snapshot. Its sheet
  // opens, or the page goes where the slug lives, in the commit that clears it.
  const parkedThread = snap.routeThreadSlug
  const arriving = useBoardArrival(!!board, useSavedBoardAt() !== null)

  return (
    // NO VIEWPORT HEIGHT, here or on the list below: a phone page is as tall as what is in it (EmptyStage).
    <div data-mobile-board className="relative bg-bg">
      <PhoneBoardHeader scope={scope} onConsole={onConsole} scopeProject={scopeProject} boardTitle={boardTitle} openSheet={currentProject && projectSheet.open ? openSheet : null} />

      <div
        data-mobile-board-list={listKey}
        data-board-arriving={arriving || undefined}
        // `isolate`: the empty queue's aurora paints at -z-10 inside this list, over the page's background
        // and under every row, without ranking against the fixed chrome outside it. No viewport height: the
        // list is as tall as its rows (EmptyStage says why). Its foot clears the bar and the + over it.
        className="isolate flex flex-col"
        style={{
          paddingTop: UNDER_HEADER,
          paddingBottom: `calc(${BAR_PX + FAB_CLEARANCE}px + env(safe-area-inset-bottom))`,
        }}
      >
        {onQueue ? (
          <QueueAurora
            empty={auroraEmpty}
            covered={snap.drawers.some((d) => !d.closing)}
            boardLoaded={!!board}
            headerPx={HEADER_PX}
            copyInsetPx={listInset}
            barPx={BAR_PX}
          />
        ) : null}
        {queueSwitch ? (
          <QueueSwitch
            value={tab === "questions" ? "questions" : "queue"}
            threads={board ? queueBadge : undefined}
            questions={board ? questionCount : undefined}
            threadsHref={boardHref()}
            questionsHref={questionsHref()}
            onChange={selectTab}
          />
        ) : null}
        {questionsPage ? (
          <header className={STATUS_LIST_HEADER_CLASS} data-mobile-questions-page>
            <span className="font-medium">Questions</span>
            {board ? <span className="text-[11px] text-muted tabular-nums">{questionCount}</span> : <Bone className="h-2 w-3.5 rounded-full" />}
            <span className="-mr-4 ml-auto flex h-8"><QueueOrderButton disabled={questionCount === 0} /></span>
          </header>
        ) : null}
        {statusView ? (
          // A `/status/<name>` URL is a real route on both shells; answering it with the queue would be
          // the wrong list with nothing saying so. Same component the workpane renders.
          <div className="flex min-h-0 flex-1 flex-col">
            <StatusListView status={statusView} />
          </div>
        ) : !board ? null : tab === "questions" ? (
          <>
            {queueSwitch && questionCount > 0 ? <SectionHead label="Questions" order="on" over="cards" /> : null}
            <QuestionsFeed phone />
            {questionCount === 0 ? <EmptyBand inset={listInset} label={filtering ? filteredEmptyLine(labelFilter, "open questions") : "No open questions."} /> : null}
          </>
        ) : tab === "queue" ? (
          <>
            {shelfShown ? (
              // 1px under it, or a folded shelf's band runs into the Queue's as one slab.
              <section aria-label="Pinned" data-mobile-pinned-shelf={pinnedFolded ? "folded" : "open"} className="mb-px">
                <SectionHead label="Pinned" folded={pinnedFolded} asks={shelfOnlyAsks} onToggle={togglePinnedFold} />
                {/* Its own rows, in the rail's pin order, reading their rest time as the rail's Pinned band
                    does. Folded, not mounted: a fold is not every row leaving. */}
                {pinnedFolded ? null : (
                  <div><ThreadRows key={`${scope ?? ""}|pinned`} rows={lists.pinned} list="pinned" rowProps={rowProps} onShownEmptyChange={onPinnedShownEmpty} /></div>
                )}
              </section>
            ) : null}
            {shelfShown || !listShownEmpty ? (
              <SectionHead label="Queue" folded={queueFolded} asks={queueAsks} onToggle={shelfShown ? toggleQueueFold : undefined} order={listShownEmpty ? "off" : "on"} />
            ) : null}
            {/* Mounted while the list is empty too, so its last row can fold away rather than vanish. Keyed
                by the list and the scope: another list, or another project's, is drawn as it is. Folded, not
                mounted, as the shelf. */}
            {queueFolded ? null : (
              <div><ThreadRows key={rowsKey} rows={lists.queue} list="queue" rowProps={rowProps} onShownEmptyChange={onShownEmptyChange} /></div>
            )}
            {/* The empty Queue draws nothing here when it has the screen: QueueAurora above is its whole empty
                state. Under a shelf it is a line, on the rows' title column. */}
            {filtering && !shelfShown && listShownEmpty ? <EmptyBand inset={listInset} label={filteredEmptyLine(labelFilter)} /> : null}
            {shelfShown && !queueFolded && listShownEmpty ? (
              <p data-mobile-queue-empty className="m-0 py-2.5 pl-[46px] pr-4 text-[14px] leading-[19px] text-muted">
                {phoneQueueEmptyLine(shelfOnlyAsks)}
              </p>
            ) : null}
          </>
        ) : (
          <>
            {tab === "running" && starting.length > 0 ? starting.map((entry, i) => (
              <MobileStartingRow
                key={`starting-${entry.key}`}
                project={onConsole ? consoleProjects.bySlug.get(entry.project ?? "") : undefined}
                last={i === starting.length - 1 && (rows?.length ?? 0) === 0}
              />
            )) : null}
            <div><ThreadRows key={rowsKey} rows={rows ?? []} list={tab} rowProps={rowProps} onShownEmptyChange={onShownEmptyChange} startingCount={tab === "running" ? starting.length : 0} /></div>
            {tab === "done" && doneList.more ? <DoneMore list={doneList} /> : null}
            {/* The empty Running list is the empty card the Queue's aurora matches (WorkingEmpty); the other
                two lists say so in a line. */}
            {listShownEmpty && !(tab === "running" && starting.length > 0) ? (
              filtering
                ? <EmptyBand label={filteredEmptyLine(labelFilter)} />
                : tab === "running"
                ? <EmptyStage><WorkingEmpty emptiedHere={runningEmptiedHere} /></EmptyStage>
                : <EmptyBand label={tab === "snoozed" ? "Nothing snoozed." : "Nothing finished yet."} />
            ) : null}
          </>
        )}
      </div>

      <BoardPlaceholder show={boardLoading && parkedThread === null} rows={placeholderRows} inset={rowsInset} />

      <SavedBoardNote />
      <PhoneNewThreadFab bottomOffset={BAR_PX} />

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
          <BarTab tab="queue" label="Queue" icon={Inbox} active={(tab === "queue" || (tab === "questions" && questionsRow)) && !statusView} badge={queueBadge} onSelect={selectTab} />
          <BarTab tab="running" label="Running" icon={Activity} active={onRunning} badge={runningBadge} onSelect={selectTab} />
          <BarTab tab="snoozed" label="Snoozed" icon={AlarmClock} active={tab === "snoozed" && !statusView} onSelect={selectTab} />
          <BarTab tab="done" label="Done" icon={CircleCheck} active={tab === "done" && !statusView} onSelect={selectTab} />
        </div>
      </nav>
      {landingOnThread && <ThreadPlaceholder show={parkedThread !== null} />}
      <SheetPresence>{actionsFor ? <ThreadActionsSheet slug={actionsFor} onClose={() => setActionsFor(null)} /> : null}</SheetPresence>
      {projectSheet.element}
    </div>
  )
}
