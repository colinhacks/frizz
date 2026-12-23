import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { ChevronDown, ChevronUp, Inbox, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen } from "lucide-react"
import { useSnapshot } from "valtio"
import type { ThreadView as ThreadRow } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { displayTitle, orderQueue, queued, shelfOnly } from "../groups.ts"
import { useBoard, useBoardLoaded, useOpenQuestionCount, useQueueCards, useThreadSnapshot, warmTranscript } from "../hooks.ts"
import { isConsolePath } from "../lib/base-path.ts"
import { consoleCardOrder, useConsoleGroup } from "../lib/consoleBoard.ts"
import { useConsoleProjectList } from "../lib/consoleProjects.ts"
import { useOptimisticallyArchived } from "../lib/optimisticArchive.ts"
import { useOptimisticallyPinned } from "../lib/optimisticPin.ts"
import { prefs } from "../lib/prefs.ts"
import { ProjectScope } from "../lib/projectScope.tsx"
import { SPLIT_QUERY } from "../lib/breakpoints.ts"
import { useOptimisticallySteered } from "../lib/steering.ts"
import { keyProject } from "../lib/threadKey.ts"
import { resolveThreadRoute } from "../lib/threadRouteState.ts"
import { useThreadLookup } from "../lib/doneHistory.ts"
import {
  advanceFrom, nextQueuedAfter, openFirstQueued, PANE_SIDEBAR_MAX_PX, PANE_THREAD_PX, paneAfterSend, paneProto, paneRailWanted, PaneSidebarContext, publishPaneQueue, reinstate,
  paneKeyboardPeek, setPaneFolded, setPaneRailShown, stepPane, takeComposerFocus, focusPaneComposer, usePaneSplit, usePaneWide,
} from "../lib/threadPane.ts"
import { followOpenRow, focusOnThreadRow, landInThreads, onArrowNavKey, onArrowNavKeyUp } from "../lib/arrowNav.ts"
import { store } from "../store.ts"
import { ErrorBoundary } from "./ErrorBoundary.tsx"
import { MissingThread } from "./MissingThread.tsx"
import { QuestionsFeed, SidePane, ThreadView } from "./lazySurfaces.tsx"
import { stepQuestionsFeed } from "../lib/questionsFeed.ts"
import { ThreadPageZone } from "./ThreadPageZone.tsx"
import { LastActive } from "./LastActive.tsx"
import { EdgeKnob } from "./EdgeKnob.tsx"
import { useFoldedHref, useRailHref } from "../lib/paneHref.ts"
import { layoutVars, RAIL_WIDTH, THREAD_WIDTH_PX } from "../lib/fullLayout.ts"
import { matchesShortcut, shortcutHint, targetOwnsKeys } from "../lib/shortcuts.ts"
import { useShortcutContext } from "../lib/shortcutContext.ts"
import { ThreadSkeleton } from "./ThreadSkeleton.tsx"
import { AppLink, threadLinkHref } from "./AppLink.tsx"

// THE ONE-THREAD PANE (see lib/threadPane.ts): the board as a sidebar and one thread at full
// height. The thread is the same ThreadView the drawer and /full draw; everything a queue card did about
// scrolling and fading is simply absent, because nothing here moves but the swap of one thread for another.

// THE COLUMNS MEET EDGE TO EDGE, AND THE SIDEBAR TAKES THE SLACK UP TO A LIMIT (2026-11-09). As the window grows the sidebar takes
// the slack first, up to lib/threadPane.ts PANE_SIDEBAR_MAX_PX; then the thread grows to the Thread width
// setting (lib/fullLayout.ts THREAD_WIDTH_PX), and the group centres in what is left. The setting is only
// that cap (maintainer 2026-11-18, closing colinhacks/frizz#77, which let the thread fill the row), so nothing below changes with it: these are the sidebar's
// minimums, and 300 + the thread's 720 + the rail's 340 is the 1360 the three columns start at at every
// setting (lib/breakpoints.ts WIDE_MIN_PX). Its 16px insets are the peek's, so the two read alike.
const WIDE_SIDEBAR_PX = 300
const NARROW_SIDEBAR_PX = 272

// THE SIDEBAR AND THE RAIL FLOAT IN THE MIDDLE OF THE WINDOW (maintainer 2026-11-09). Both were centred once and anchored to the top on 2026-10-13, because a centred
// column moves everything in it by half of any change in its height (Sidebar.tsx SIDEBAR_COLUMN_CLASS);
// the pane brings the centring back for itself alone. Auto margins on the column's content, never
// `justify-center` on the column: past the window's height the margins fall to zero and the list scrolls
// from its top instead of being clipped above it (FocusRail). `flex-initial` lets the Console's column,
// which fills its aside, shrink to its content so there is room to centre it in.
const CENTRED_SIDEBAR = "[&>aside>div]:my-auto [&>aside>div]:flex-initial"

/** The queue in the order the pane walks it: the order the queue's cards stood in. */
export function usePaneQueue(): readonly ThreadRow[] {
  const onConsole = isConsolePath()
  const group = useConsoleGroup()
  const projects = useConsoleProjectList(onConsole)
  const order = useSnapshot(prefs).queueOrder
  // Each thread takes one turn, at its Queue row if it has one, otherwise at its pin.
  const overlaid = useOptimisticallyPinned(useOptimisticallyArchived(useOptimisticallySteered(useQueueCards())))
  const slugs = projects.projects.map((p) => p.slug).join("\n")
  return useMemo(() => {
    const items = orderQueue(overlaid.filter(queued), order)
    if (onConsole) return consoleCardOrder(items, group, slugs ? slugs.split("\n") : [])
    // The rows' own order down the sidebar, so "next" is the row below: the pinned band sits above Queue.
    return [...items.filter(shelfOnly), ...items.filter((t) => !shelfOnly(t))]
  }, [overlaid, order, onConsole, group, slugs])
}

export function PaneLayout({ sidebar }: { sidebar: ReactNode }) {
  const snap = useSnapshot(store)
  const proto = useSnapshot(paneProto, { sync: true })
  const wide = usePaneWide()
  const queue = usePaneQueue()
  const threadPx = THREAD_WIDTH_PX[useSnapshot(prefs).threadWidth]
  publishPaneQueue(queue.map((t) => t.id), queue.filter(shelfOnly).map((t) => t.id))
  const slug = snap.paneSlug
  const shownSlug = slug ?? snap.routeThreadSlug
  // With nothing selected there is nothing to be full screen about. A thread whose address is still settling
  // counts as selected: a cold link to a full-screen thread drew the sidebar for the frames before the board
  // arrived, then took it away.
  const folded = proto.folded && (slug !== null || snap.routeThreadSlug !== null)
  const threeColumns = wide && !folded
  const railShown = threeColumns && paneRailWanted(proto.artifacts, wide, false)
  // A file wants more room than the rail's 340, so while one is open the thread and the file take the page
  // (PaneThread) and the sidebar gives up what they need of it: the file gets the thread's width before the
  // sidebar stands above its minimum.
  const fileBeside = threeColumns && snap.filePanels.length > 0
  // Otherwise the sidebar is whatever the window has past the thread's own minimum and the rail, between its
  // limits, and the thread takes the rest up to its cap (`main` below). The minimum is the 720 the 1360 line
  // counts, and narrow the 62vw a thread kept beside the sidebar before the cap could be raised.
  const railPx = railShown ? RAIL_WIDTH : 0
  const threadFloor = threeColumns ? `${PANE_THREAD_PX}px` : `min(${PANE_THREAD_PX}px, 62vw)`
  const sidebarMin = wide ? WIDE_SIDEBAR_PX : NARROW_SIDEBAR_PX
  const sidebarFlex = fileBeside
    ? `0 0 clamp(${WIDE_SIDEBAR_PX}px, calc(100% - ${2 * threadPx}px), ${PANE_SIDEBAR_MAX_PX}px)`
    : `0 0 clamp(${sidebarMin}px, calc(100% - ${threadFloor} - ${railPx}px), ${PANE_SIDEBAR_MAX_PX}px)`
  const [pointerPeek, setPeek] = useState(false)
  if (!folded && pointerPeek) setPeek(false)
  // The keyboard brings it in too (lib/arrowNav.ts toThreads), and it stays while it holds the focus.
  const keyboardPeek = useSnapshot(paneKeyboardPeek).open
  useEffect(() => {
    if (!folded) paneKeyboardPeek.open = false
  }, [folded])
  const peek = pointerPeek || (folded && keyboardPeek)
  // A row's hover card (SidebarRowHovercards.tsx) stands half outside the peeked sidebar and is reached from it,
  // to press the card's full-screen button. So a pointer that leaves onto the card keeps the peek, and the first
  // move off the card and the sidebar both ends it.
  const leavePeek = (to: EventTarget | null) => {
    const on = (at: EventTarget | null, what: string) => at instanceof Element && at.closest(what) !== null
    if (!on(to, "[data-sidebar-hover-card]")) return setPeek(false)
    const onMove = (e: PointerEvent) => {
      if (on(e.target, "[data-sidebar-hover-card]")) return
      document.removeEventListener("pointermove", onMove)
      if (!on(e.target, "[data-pane-sidebar-peek]")) setPeek(false)
    }
    document.addEventListener("pointermove", onMove)
  }
  // The peek's slide is for the pointer at the edge, not for the fold: the sidebar is one element across
  // full screen, so with the slide on from the start, folding played it as the docked column left, a second
  // exit beside the fold's own view transition. It comes on once the folded sidebar has painted hidden.
  const [peekSlides, setPeekSlides] = useState(false)
  if (!folded && peekSlides) setPeekSlides(false)
  useEffect(() => {
    if (!folded) return
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => setPeekSlides(true))
    })
    return () => cancelAnimationFrame(raf)
  }, [folded])
  // The sidebar keeps 12px clear above and below what it centres (a board's 52px top was the line the first
  // queue card opened on), the Console's as a project's. The 12px below is the list's own bottom padding,
  // not the column's: with it outside the scroller, a list taller than the window was cut off along a line
  // 12px above the window's bottom edge, half a row hanging over a strip of page color (maintainer
  // 2026-12-10). Now the rows run to the edge, and the last one still stops 12px short.
  const boardTop = "[&>aside]:!pt-3 [&>aside]:!pb-0"

  // The chords are lib/shortcuts.ts's entries, which the "?" sheet lists and the full-screen doors' tooltips
  // name; the conditions around them (a field, an overlay) are this handler's own.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (matchesShortcut(e, "fullScreen")) {
        e.preventDefault()
        setPaneFolded(!paneProto.folded)
        return
      }
      const step = matchesShortcut(e, "queueNext") ? 1 : matchesShortcut(e, "queuePrevious") ? -1 : 0
      // ⌥↑/⌥↓ step from anywhere, a text field included, unless something took the key first: a focused
      // rail square, or a pinned row, moves itself on the same chord (ProjectRail.tsx, Sidebar.tsx), and
      // until 2026-11-30 the pane stepped as well, under the square being moved.
      // In the questions view the same keys step from card to card (QuestionsFeed.tsx).
      const move = (delta: 1 | -1) => (questionsInPane() ? stepQuestionsFeed(delta) : stepPane(delta))
      if (step !== 0 && e.altKey) {
        if (e.defaultPrevented) return
        e.preventDefault()
        move(step)
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return
      if (store.drawers.length > 0 || store.showPalette || store.showSettings || store.showNewThread || store.showShortcuts) return
      // The arrows walk the board's columns (lib/arrowNav.ts), which reads the text boxes' own cases first.
      if (onArrowNavKey(e)) return
      const target = e.target
      if (targetOwnsKeys(target)) return
      if (step !== 0) {
        // A focused row goes with the pane, so the arrows go on from the thread j or k opened.
        const following = focusOnThreadRow()
        move(step)
        if (following) followOpenRow()
      }
      // Not on a focused row or button: Enter there is that control's own, and a row's opens its thread.
      else if (matchesShortcut(e, "openFirst") && !store.paneSlug && !questionsInPane() && !(target instanceof HTMLButtonElement || target instanceof HTMLAnchorElement)) openFirstQueued()
    }
    window.addEventListener("keydown", onKey)
    window.addEventListener("keyup", onArrowNavKeyUp)
    return () => {
      window.removeEventListener("keydown", onKey)
      window.removeEventListener("keyup", onArrowNavKeyUp)
    }
  }, [])

  // A project opened from the rail by keyboard lands the focus in this board's sidebar (lib/arrowNav.ts).
  useEffect(() => landInThreads(), [])

  // The row keeps itself in view as the queue brings threads up.
  useEffect(() => {
    if (!slug) return
    // When the shelf and Queue both show this thread, follow the Queue copy below the shelf.
    const rows = document.querySelectorAll(`[data-sidebar-item="${CSS.escape(slug)}"]`)
    rows[rows.length - 1]?.scrollIntoView({ block: "nearest" })
  }, [slug])

  return (
    <div
      data-pane-layout={folded ? "folded" : wide ? "wide" : "narrow"}
      // `overflow-clip`, not `overflow-hidden`: a hidden overflow is still a programmatic scroll container
      // that `scrollIntoView`, focus or find-in-page can scroll — pushing the thread header off screen with
      // no way to wheel back. Clip keeps scrollTop locked at 0.
      className={`flex h-dvh w-full overflow-clip ${folded || fileBeside ? "" : "justify-center"}`}
    >
      {/* The sidebar never unmounts: not across the wide line, where it is the same docked column at every
          width, and not across full screen, where the same element waits off the left edge and a pointer
          at that edge peeks it over the thread. Swapping it for another element there remounted the whole
          sidebar on every fold, and it came back scrolled to its top with the open thread's row out of
          view. The edge strip is the only thing full screen adds, in a slot of its own.

          The edge is the project rail's right side while the rail stands (`--rail-inset`, ProjectRail.tsx):
          at the window's own edge the rail covered the strip, and the peek could not be reached. A pointer
          that crosses the strip on its way OUT of the rail is going to the page, not reaching for the
          sidebar, so only one arriving from the page side opens it. */}
      {folded ? (
        <div
          aria-hidden="true"
          data-pane-edge
          onMouseEnter={(e) => {
            if (e.relatedTarget instanceof Element && e.relatedTarget.closest("[data-project-rail]")) return
            setPeek(true)
          }}
          className="fixed inset-y-0 left-[var(--rail-inset,0px)] z-20 w-2"
        />
      ) : null}
      <div
        data-pane-sidebar={folded ? undefined : ""}
        data-pane-sidebar-peek={folded && peek ? "" : undefined}
        inert={folded && !peek ? true : undefined}
        onMouseLeave={folded ? (e) => leavePeek(e.relatedTarget) : undefined}
        onBlur={(e) => {
          if (paneKeyboardPeek.open && !e.currentTarget.contains(e.relatedTarget as Node | null)) paneKeyboardPeek.open = false
        }}
        data-arrow-column="threads"
        className={
          folded
            ? `fixed left-[var(--rail-inset,0px)] top-0 z-20 h-dvh w-[clamp(272px,34vw,680px)] max-w-[calc(100vw-var(--rail-inset,0px))] overflow-clip border-r border-border bg-bg px-4 shadow-2xl ${peekSlides ? "transition-[translate,opacity] duration-150 ease-out" : ""} ${CENTRED_SIDEBAR} ${boardTop} ${peek ? "translate-x-0 opacity-100" : "-translate-x-full opacity-0"}`
            : `h-full overflow-clip px-4 [view-transition-name:pane-sidebar] [&>aside]:!h-full [&>aside]:!w-full ${CENTRED_SIDEBAR} ${boardTop}`
        }
        style={folded ? undefined : { flex: sidebarFlex, minWidth: sidebarMin, maxWidth: PANE_SIDEBAR_MAX_PX }}
      >
        <PaneSidebarContext.Provider value={true}>
          {sidebar}
        </PaneSidebarContext.Provider>
      </div>
      <main
        id="workpane"
        data-arrow-column="thread"
        className="h-full min-w-0"
        // Everything the sidebar leaves, up to the thread's cap and the rail beside it; past that the row's
        // `justify-center` puts the rest at the far left and right. Below the sidebar's minimum the thread is
        // what shrinks: beside the project rail's 57px at 820px, the sidebar's 272 and a thread that kept its
        // 62vw overran the window by 17px until 2026-11-10, half under the rail and half past the right edge.
        style={{ flex: "1 1 0", maxWidth: folded || fileBeside ? undefined : threadPx + railPx }}
      >
        {/* A thread URL still settling draws its column already, loader and all (App.tsx lays the pane out
            before the board on such a landing): the board's arrival then puts the same slug in the pane, so
            the column is not remounted and its loader stays where it stood. */}
        {shownSlug ? (
          <PaneThread key={shownSlug} slug={shownSlug} parked={slug === null} folded={folded} wide={wide} threadPx={threadPx} />
        ) : snap.paneQuestions ? (
          <QuestionsPane threadPx={threadPx} />
        ) : (
          <PaneEmpty queue={queue} />
        )}
      </main>
    </div>
  )
}

function PaneThread({ slug, parked, folded, wide, threadPx }: { slug: string; parked: boolean; folded: boolean; wide: boolean; threadPx: number }) {
  const snap = useSnapshot(store)
  const { artifacts } = useSnapshot(paneProto)
  const split = usePaneSplit()
  const board = useBoard()
  const thread = useThreadSnapshot(slug)
  // The row the snapshot already read, not a walk of the tracked board, which would make every board
  // delta pay to wrap the threads array (trackedThreadLookup.guard.test.ts); as ThreadSheet does.
  // A thread the board read left out (an older Done one) is read by its slug before it is called missing.
  const lookup = useThreadLookup(slug, thread !== undefined)
  const resolved = resolveThreadRoute(board, slug, () => thread, lookup)
  // A slug still parked is not the pane's to call missing: store.resolveRoutedThread decides that, and keeps a
  // Console key parked until its project's first keyframe (a merged board can be published on its deadline
  // before then). Until it settles the column keeps its loader, and MissingThread, which starts relocating
  // the page, never mounts for the frame before resolveRoutedThread's own navigation.
  const route = parked && resolved.kind === "missing" ? ({ kind: "loading" } as const) : resolved
  const queryClient = useQueryClient()
  const threeColumns = wide && !folded
  // The rail has room beside the thread full screen (from the split width up, as on /full) and in the three
  // columns, and stands there when the reader wants it: full screen, unless they put it away
  // (lib/threadPane.ts paneRailWanted).
  const railRoom = folded || threeColumns
  const railWanted = paneRailWanted(artifacts, wide, folded)
  const railBeside = railRoom && railWanted
  // A file is asked for, so it opens beside the thread with the rail put away too, over nothing.
  const sidePane = railRoom && (railWanted || snap.filePanels.length > 0)
  const fileOpen = folded && snap.filePanels.some((panel) => !panel.closing)
  // In the three columns a file takes room from the thread rather than sliding the row: the sidebar stays,
  // so there is no slack beside the pair to slide into. Held through the layer's slide-out (`closing`
  // included), so the viewer leaves at the width it came in at and the columns settle once it is gone.
  const fileBeside = threeColumns && snap.filePanels.length > 0
  // In the queue when it was opened, and read as a card from then on, whatever the thread goes on to do.
  const [opensQueued, setOpensQueued] = useState<boolean | null>(thread ? queued(thread) : null)
  if (opensQueued === null && thread) setOpensQueued(queued(thread))

  // Reading it counts as reading it, as in the drawer and on /full.
  const atRest = thread?.runtime === "turn-idle" || thread?.runtime === "exited" || thread?.runtime === "none"
  useEffect(() => {
    if (!thread || !atRest) return
    rpc.threadSeen({ slug }).catch(() => {})
  }, [atRest, slug, thread?.lastActivityAt])

  // FULL SCREEN, THE TAB IS THE THREAD'S, as the full-screen page's was (StandaloneThreadPage): a thread's
  // own path is what a new tab opens, and several such tabs on one project tell themselves apart by it.
  const title = thread ? displayTitle(thread) : null
  const projectLabel = board?.projectLabel ?? board?.projectName
  useEffect(() => {
    if (!folded || title === null) return
    const before = document.title
    document.title = projectLabel ? `${title} · ${projectLabel} — Frizz` : `${title} · Frizz`
    return () => { document.title = before }
  }, [folded, title, projectLabel])

  // The next thread's transcript is fetched ahead, so moving on draws it rather than a spinner.
  const next = nextQueuedAfter(slug)
  useEffect(() => {
    if (next) void warmTranscript(queryClient, next)
  }, [next, queryClient])

  useEffect(() => {
    if (!takeComposerFocus()) return
    return focusPaneComposer()
  }, [])

  // While the rail has room beside the thread a file opens beside it too, as it does on /full. Narrowing
  // the window past the wide line unfolded takes the room away, and an open file with it.
  useEffect(() => {
    if (!railRoom) return
    const split = window.matchMedia?.(SPLIT_QUERY)
    if (!split) return
    const apply = () => { store.splitFileViewer = split.matches }
    apply()
    split.addEventListener("change", apply)
    return () => {
      split.removeEventListener("change", apply)
      store.splitFileViewer = false
      store.filePanels = []
    }
  }, [railRoom])

  const pane = useMemo(() => ({
    exit: {
      dismiss: () => advanceFrom(slug, { dismissed: true }),
      cancel: () => reinstate(slug),
      sent: () => paneAfterSend(slug),
    },
    railBeside,
    queueWindow: opensQueued === true,
  }), [slug, folded, railBeside, opensQueued])

  // ONE TREE IN EVERY LAYOUT, each slot a fixed element whose classes change, so crossing the wide line
  // or folding never remounts the thread: the transcript keeps its scroll and the prompt box its focus.
  //   [gutter] [thread] [side pane]
  // The gutter is /full's centring (layoutVars), full screen only and only beside a side pane: in the
  // three columns the thread stands hard against the sidebar and the rail, and alone it is simply centred.
  // The whole block is the thread's drop zone, as /full's page is (ThreadPageZone): a file dropped on the rail
  // or in full screen's gutter is this thread's too. Only the sidebar beside it is the board's.
  return (
    <ProjectScope project={keyProject(slug)}>
      <ThreadPageZone
        className={`flex h-full w-full transition-transform duration-200 ease-out motion-reduce:transition-none ${threeColumns ? "" : sidePane ? "justify-center split:justify-start" : "justify-center"}`}
        style={{
          ...layoutVars(threadPx),
          // In the three columns and at rest the side pane is the rail alone; with a file it is /full's
          // pane, the half of the room right of the sidebar that the thread (--full-thread) does not take.
          ...(threeColumns && !fileBeside ? { "--full-pane": `${RAIL_WIDTH}px` } : null),
          transform: fileOpen ? "translateX(calc(-1 * var(--full-gutter)))" : undefined,
        } as CSSProperties}
      >
        {folded && sidePane && <div aria-hidden="true" className="hidden w-[var(--full-gutter)] shrink-0 split:block" />}
        {/* The column, which holds the thread and the controls on its two lines. */}
        <div
          className={`relative h-full min-w-0 ${
            threeColumns
              // The Thread width setting's cap, which `main` holds room for beside the rail once the window
              // has it, and gives way below that: to the 720 every setting keeps at 1360, and under it only
              // to the project rail, whose 57px the 1360 does not count.
              ? fileBeside ? "w-[var(--full-thread)] shrink-0" : "shrink"
              : folded
                ? sidePane ? "w-[var(--full-thread-narrow)] shrink-0 split:w-[var(--full-thread)]" : "w-[var(--full-thread-narrow)] shrink-0"
                : "w-full shrink-0"
          }`}
          style={threeColumns && !fileBeside ? { width: threadPx } : undefined}
        >
          <div
            data-pane-thread
            // Full screen, this is the full-screen thread column the phone's page draws (StandaloneThreadPage),
            // and what reads that column reads this one: Escape in its prompt box leaves full screen rather
            // than blurring the box (Composer).
            data-standalone-thread={folded ? "" : undefined}
            className="flex h-full w-full min-w-0 flex-col overflow-clip border-x border-border bg-panel [view-transition-name:thread-chat]"
          >
            {route.kind === "found" ? (
              // One thread's render error stays in this column: the sidebar is still there, and picking
              // another thread is a new render (ErrorBoundary.tsx).
              <ErrorBoundary label="this thread" resetKeys={[slug]}>
                <ThreadView slug={slug} showReturnToQueue={folded} pane={pane} />
              </ErrorBoundary>
            ) : route.kind === "missing" ? (
              // A project's thread page asks the server which project has the thread and goes there, as the
              // old full-screen page did: a link from before the singleton names a slug with no project.
              // The Console's slug is a key, which names its project already.
              isConsolePath()
                ? <div className="flex flex-1 items-center justify-center px-6 text-center text-sm text-muted" role="status">Thread “{slug}” was not found in this project.</div>
                : <MissingThread slug={slug} />
            ) : (
              <ThreadSkeleton />
            )}
          </div>
          <SidebarKnob slug={slug} folded={folded} />
          {/* Wherever the rail could stand, and not while a file stands over it: the file has its own ×. Beside
              the sidebar on a window too narrow for both, it shows the rail in the sidebar's place. */}
          {split && snap.filePanels.length === 0 && (
            <ArtifactsKnob slug={slug} shown={railBeside} />
          )}
        </div>
        {sidePane && thread && (
          <ErrorBoundary label="this thread's side pane" resetKeys={[slug]}>
            <SidePane slug={slug} thread={thread} rail={railWanted} centredRail />
          </ErrorBoundary>
        )}
      </ThreadPageZone>
    </ProjectScope>
  )
}

// The thread's two lines carry the knobs (EdgeKnob.tsx). The open knob lies half over the thread's empty
// margin, clear of the text, and half over the 16px inset of the column beside it. The left one is full screen,
// as the header's button is (PaneFullScreenLink.tsx).
function SidebarKnob({ slug, folded }: { slug: string; folded: boolean }) {
  return <PaneEdgeToggle side="left" hidden={folded} href={useFoldedHref(slug, !folded)} onToggle={() => setPaneFolded(!folded)} />
}

function ArtifactsKnob({ slug, shown }: { slug: string; shown: boolean }) {
  return <PaneEdgeToggle side="right" hidden={!shown} href={useRailHref(slug, !shown)} onToggle={() => setPaneRailShown(!shown)} />
}

function PaneEdgeToggle({ side, hidden, href, onToggle }: { side: "left" | "right"; hidden: boolean; href: string; onToggle: () => void }) {
  const label = `${hidden ? "Show" : "Hide"} ${side === "left" ? "sidebar" : "artifacts"}`
  // The left one is ⌘\ by another name (PaneLayout's handler), and says so.
  const keys = useShortcutContext()
  const icon = side === "left" ? (hidden ? PanelLeftOpen : PanelLeftClose) : (hidden ? PanelRightOpen : PanelRightClose)
  return (
    <EdgeKnob
      icon={icon}
      label={label}
      side={side}
      shortcut={side === "left" ? shortcutHint("fullScreen", keys) : null}
      href={href}
      onToggle={onToggle}
      data-pane-edge-toggle={side}
      // The column's border is its outermost pixel, so the line's center is half a pixel inside its edge.
      className={`absolute top-1/2 z-10 w-[26px] -translate-y-1/2 ${
        side === "left" ? "-left-[12.5px] [view-transition-name:pane-edge-left]" : "-right-[12.5px] [view-transition-name:pane-edge-right]"
      }`}
    />
  )
}

/** Is the pane showing the questions view: its address, with no thread open in it or on its way? */
function questionsInPane(): boolean {
  return store.paneQuestions && store.paneSlug === null && store.routeThreadSlug === null
}

// THE QUESTIONS VIEW, in the pane where a thread stands: every open question on the board as one feed
// (QuestionsFeed.tsx, from the thread surfaces' chunk), under a header the board can draw at once. The column
// stands where the thread's does and as wide, and the artifact rail's room beside it stays empty, so opening a
// thread from it moves nothing but the column's content.
function QuestionsPane({ threadPx }: { threadPx: number }) {
  // The count alone (useOpenQuestionCount), so a delta to a thread that asks nothing new passes the header by.
  // It read the whole board until 2026-12-18 and re-rendered with every delta. The feed under it reads its own.
  const n = useOpenQuestionCount()
  return (
    <div className="flex h-full w-full">
      <div
        data-pane-questions
        className="flex h-full w-full min-w-0 flex-col overflow-clip border-x border-border bg-panel"
        style={{ maxWidth: threadPx }}
      >
        <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-border px-3">
          <h2 className="min-w-0 flex-1 truncate pl-1.5 text-[15px] font-semibold text-fg">
            {n === 0 ? "No open questions" : n === 1 ? "1 question" : `${n} questions`}
          </h2>
          <span className="flex shrink-0 items-center text-muted-60">
            <FeedStep delta={-1} />
            <FeedStep delta={1} />
          </span>
        </div>
        <QuestionsFeed />
      </div>
    </div>
  )
}

function FeedStep({ delta }: { delta: 1 | -1 }) {
  const keys = useShortcutContext()
  const label = delta === 1 ? "Next question" : "Previous question"
  const Icon = delta === 1 ? ChevronDown : ChevronUp
  const hint = shortcutHint(delta === 1 ? "queueNext" : "queuePrevious", keys)
  return (
    <button
      type="button"
      aria-label={label}
      title={hint ? `${label} (${hint})` : label}
      data-questions-feed-step={delta === 1 ? "next" : "previous"}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => stepQuestionsFeed(delta)}
      className="flex size-7 items-center justify-center rounded-md outline-none transition-colors hover:bg-hover hover:text-fg focus-visible:bg-hover"
    >
      <Icon size={16} />
    </button>
  )
}

function PaneEmpty({ queue }: { queue: readonly ThreadRow[] }) {
  // Before the first board the pane knows neither the count nor the first title, and says nothing rather than
  // "No threads awaiting human input": the sidebar's placeholder beside it is the wait (App.tsx).
  // Whether a board has come, as a boolean (useBoardLoaded): `useBoard() === null` read the board and nothing
  // off it, which subscribed this to every delta to any thread until 2026-12-18.
  if (!useBoardLoaded()) return <div data-pane-empty className="h-full" />
  if (queue.length === 0) {
    return (
      <div data-pane-empty className="flex h-full flex-col items-center justify-center gap-2">
        <Inbox size={40} strokeWidth={1.25} className="text-muted-30" />
        <div className="text-[13px] text-muted-80">No threads awaiting human input</div>
      </div>
    )
  }
  const first = queue[0]!
  return (
    <div data-pane-empty className="flex h-full flex-col items-center justify-center px-8 text-center">
      <h2 className="text-[17px] font-medium text-fg">{queue.length === 1 ? "1 thread is waiting on you" : `${queue.length} threads are waiting on you`}</h2>
      <div className="mt-1.5 flex max-w-full items-baseline gap-1.5 text-[13px] text-muted">
        <span className="min-w-0 truncate">{displayTitle(first)}</span>
        <LastActive at={first.lastActivityAt} className="shrink-0 text-muted-70" />
      </div>
      <AppLink
        href={threadLinkHref(first.id)}
        data-pane-open-first
        onNavigate={openFirstQueued}
        className="mt-5 flex h-8 items-center gap-2 rounded-lg bg-fg pl-3 pr-2.5 text-[13px] font-medium text-bg outline-none transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-accent"
      >
        Open first item
        <span aria-hidden className="text-[12px] opacity-60">⏎</span>
      </AppLink>
    </div>
  )
}
