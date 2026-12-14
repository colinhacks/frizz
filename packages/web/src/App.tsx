import { useEffect, useRef } from "react"
import { useNavigate } from "react-router"
import { useSnapshot } from "valtio"
import { closeGithubPicker, openGithubPicker, store, pushDrawer, resolveRoutedThread, topDrawer, topThreadSlug, showToast, toastShowing } from "./store.ts"
import { useBoard, useBoardIsEmpty } from "./hooks.ts"
import { closeDrawerAnimated } from "./lib/overlays.ts"
import { pageHasScrollRange, pageScrollY } from "./lib/pageScrollLock.ts"
import { useProjectsList } from "./lib/projectsQueries.ts"
import { captureReaderPin, readerPinDrift } from "./lib/readerPin.ts"
import { startRouter } from "./lib/router.ts"
import { CONSOLE_MIRROR, nextSidebarPresence, readRailHeight, readSidebarMirror, writeSidebarMirror, type SidebarPresence } from "./lib/sidebarPresence.ts"
import { consoleFeedPending } from "./api/consoleFeed.ts"
import { CONSOLE_LABEL, isConsolePath, projectSlug } from "./lib/base-path.ts"
import { BOARD_PAIR_CLASS, WORKPANE_WIDTH_CLASS } from "./lib/boardColumns.ts"
import { CONSOLE_SIDEBAR_COLUMN_CLASS, ConsoleSidebar } from "./components/ConsoleSidebar.tsx"
import { Sidebar } from "./components/Sidebar.tsx"
import { MobileBoard } from "./components/MobileBoard.tsx"
import { useIsMobile } from "./lib/mobile.ts"
import { DrawerStack } from "./components/DrawerStack.tsx"
import { preloadThreadSurfaces } from "./components/lazySurfaces.tsx"
import { FirstTaskView } from "./components/FirstTaskView.tsx"
import { PaneLayout } from "./components/ThreadPane.tsx"
import { setPaneFolded } from "./lib/threadPane.ts"
import { NewThreadDialog } from "./components/NewThreadModal.tsx"
import { SheetPresence } from "./lib/sheetMotion.tsx"
import { GithubPickerModal } from "./components/GithubPickerModal.tsx"
import { useGithubStatus } from "./components/GithubTrigger.tsx"
import { SettingsDrawer } from "./components/SettingsDrawer.tsx"
import { CommandPalette } from "./components/CommandPalette.tsx"
import { StatusListSkeleton, StatusListView } from "./components/StatusListView.tsx"
import { ErrorBoundary } from "./components/ErrorBoundary.tsx"
import { PageFrame } from "./components/PageFrame.tsx"
import { FirstTaskSkeleton, SidebarSkeleton } from "./components/BoardSkeleton.tsx"
import { ShortcutSheet } from "./components/ShortcutSheet.tsx"
import { projectHref } from "./lib/base-path.ts"
import { isAppWindow, useAppWindow } from "./lib/displayMode.ts"
import { projectChordTarget } from "./lib/projectRail.ts"
import { CONSOLE_SCOPE, rememberPhoneScope } from "./lib/phoneScope.ts"
import { globalChord, targetOwnsKeys } from "./lib/shortcuts.ts"

// The not-signed-in hint fires at most once per page load. A module-scoped flag (not React state)
// keeps it from re-firing across re-renders, effect re-runs, or a StrictMode double-invoke.
//
// AND AT MOST ONCE A DAY PER BROWSER (2026-11-19). A phone loads the page every time the app is opened, and
// every install starts signed out, so "once per load" was a toast over the bottom of the transcript on
// every visit. It carries its own Sign in, because the words it used to end on ("the GitHub button by the
// prompt box") name a button the phone's board does not have. And it waits for a toast that is still up:
// the board mounts as the phone's Done leaves a thread's page, and the hint replaced that toast's Undo.
const SIGN_IN_HINT_KEY = "frizz:github-sign-in-hint-at"
const SIGN_IN_HINT_EVERY_MS = 24 * 60 * 60 * 1000
let signInHintShown = false
function maybeShowSignInHint() {
  if (signInHintShown) return
  if (toastShowing()) {
    window.setTimeout(maybeShowSignInHint, 2000)
    return
  }
  signInHintShown = true
  try {
    if (Date.now() - Number(localStorage.getItem(SIGN_IN_HINT_KEY)) < SIGN_IN_HINT_EVERY_MS) return
    localStorage.setItem(SIGN_IN_HINT_KEY, String(Date.now()))
  } catch {
    // No storage (a private window): the hint shows once per load, as it always has.
  }
  showToast("Frizz isn't signed in to GitHub, so PR and issue watchers are off.", { duration: 6000, action: { label: "Sign in", run: openGithubPicker } })
}

/** The page frame on a phone: no `min-h-screen`. A phone page is as tall as what is in it (MobileBoard
 *  EmptyStage), and iOS 26 Safari's `100vh` would give a list that fits a scroll range of its own. */
export const PHONE_FRAME = "relative bg-bg text-fg text-sm"

export function App() {
  const snap = useSnapshot(store)
  // THE CONSOLE is this same board shell over every project's threads (routes.tsx ConsoleRoute): its own
  // sidebar and its own feed (each project's board read and merged by api/consoleFeed.ts). A project page's
  // board is read by api/socket.ts as the page loads.
  const onConsole = isConsolePath()
  const sidebarPresence = useRef<SidebarPresence>({ projectDir: null, hasBeenVisible: false })

  // STORE → URL (opening a drawer writes the address bar). The other direction is the route tree's —
  // see routes.tsx useRouteToStore. Navigation goes through the router so its history stack and its
  // rendered match stay the same thing.
  const navigate = useNavigate()
  useEffect(() => startRouter((path, options) => navigate(path, options)), [navigate])

  // While ANY overlay is open (thread sheet, doc drawer, settings, new-thread modal, palette), the
  // PAGE must not scroll — only the overlay's own pane does.
  const overlayOpen = snap.drawers.length > 0 || snap.showSettings || snap.showNewThread || snap.showGithubPicker || snap.showPalette
  // The phone gets its own shell. Everything BELOW the layout — the drawer stack, the modals, the
  // restart overlay — is shared, so only the standing surfaces branch (see the return below).
  const isMobile = useIsMobile()
  useEffect(() => {
    if (!overlayOpen) return
    // ON A DESKTOP, THE LOCK MOVES NOTHING: `overflow: hidden` on <body>, which the browser hands to the
    // viewport (the root's own overflow stays visible, styles.css), so the page holds its offset and
    // takes no wheel, and every box and compositor layer under the sheet stays exactly where it was.
    //
    // It was the body-fixed dance below on every device until 2026-11-10, chosen because hiding the
    // root's overflow once dropped the scrollbar, and the layout width with it. The page scrollbar has
    // been zero-width since (styles.css), so that reason is gone, and the dance is not free: `position:
    // fixed` on <body> re-lays-out the whole board and moves all of it into one new fixed-position layer
    // on the compositor the instant any sheet opens (measured with the DevTools LayerTree: on 0.15.49's
    // queue board, 27 layers became one 1503x9991 body layer, held at `top: -scrollY`). The maintainer
    // saw the board under an open drawer go to plain background where the sidebar and the thread had
    // been, and come back only when the drawer closed (2026-11-10): the one thing in the app applied
    // while a drawer is open and undone when it closes, on a real GPU that headless Chrome never
    // reproduced.
    if (!isMobile) {
      const body = document.body
      const before = body.style.overflow
      body.style.overflow = "hidden"
      return () => {
        body.style.overflow = before
      }
    }
    // THE PHONE KEEPS THE DANCE. iOS Safari scrolls a page under `overflow: hidden` by touch, and the
    // phone's list holds the reader's row through a pinned page (lib/readerPin), which reads the pin.
    // A page with nothing to scroll takes no lock: there is nothing to stop, and pinning is not free.
    // The offset is the lock's reading, not the window's: the phone's Settings sheet pins `#root` in its
    // own effect, which runs before this one, and under that pin the window reads 0 (lib/pageScrollLock).
    if (!pageHasScrollRange()) return
    const y = pageScrollY()
    const body = document.body
    // The phone row the reader was in as the overlay opened. Nothing anchors a pinned page, so whatever
    // arrives, grows or leaves above it meanwhile would otherwise hand the reader a different row on the
    // way back (lib/readerPin).
    const reader = captureReaderPin()
    body.style.position = "fixed"
    body.style.top = `-${y}px`
    body.style.left = "0"
    body.style.right = "0"
    body.style.width = "100%"
    return () => {
      // Read while still pinned: the body's offset (moved by shiftLockedPage if the list held the reader
      // through a change), and how far the reader's row has drifted beyond that.
      const held = pageScrollY() + (reader ? readerPinDrift(reader) : 0)
      body.style.position = ""
      body.style.top = ""
      body.style.left = ""
      body.style.right = ""
      body.style.width = ""
      window.scrollTo(0, Math.max(0, held))
    }
  }, [overlayOpen, isMobile])

  // GitHub availability drives two things: the picker TRIGGER (in the sidebar / brand-new view, gated
  // in GithubTrigger off this same cached query) and — when the repo IS a GitHub repo but gh is NOT
  // signed in — ONE subtle, self-fading hint on app open pointing at that trigger, which opens the sign-in. The hint
  // fires at most once per page load (a module flag survives re-renders / StrictMode double-invoke),
  // stays a beat longer than a normal toast so it's readable, and never nags again.
  const github = useGithubStatus()
  useEffect(() => {
    if (github.data?.inRepo && !github.data.authed) maybeShowSignInHint()
  }, [github.data?.inRepo, github.data?.authed])

  // THE KEYBOARD MODEL (post-machine): text surfaces own their own keys, so the app-level keyboard reduces
  // to global chords + Esc unwinding, and the board's arrow keys are the pane's (lib/arrowNav.ts). Every chord is listed, with
  // what it does, in lib/shortcuts.ts, which this handler matches against and the "?" sheet
  // (components/ShortcutSheet.tsx) and the tooltips' key hints read, so what is shown is what is bound:
  //   ⌘K palette (its "New thread" item opens the modal; its Projects group goes anywhere the rail does)
  //   ⌘I frizz-doc drawer for the topmost thread
  //   ?  the shortcut sheet, from anywhere but a text field, a menu or a dialog
  //   ⌘1–⌘9 the Nth project in rail order, and ⌘, Settings — IN AN INSTALLED APP WINDOW ONLY
  // THE RULE (2026-11-30): IN A BROWSER TAB, FRIZZ NEVER TAKES A CHORD THAT DRIVES THE BROWSER ITSELF, its
  //   tabs, windows and settings. ⌘1–⌘9 / Ctrl+1–9 switch tabs in every major browser and ⌘, opens the
  //   browser's settings on macOS; taking them steals a shortcut the user relies on. (⌘K and ⌘I, which
  //   Firefox and Ctrl+K browsers give to search and page info, stay ours: lib/shortcuts.ts says why.)
  //   An installed app window (display-mode standalone, window-controls-overlay or minimal-ui:
  //   lib/displayMode.ts) has no tabs, so there they are Frizz's. In a tab the ⌘K palette is the keyboard's way to a project and to Settings.
  //   ⌘N is the first chord this rule kept: the BROWSER's new-window shortcut, and ours to leave alone
  //   even in an app window, where it is the system's "new window" the user expects. New-thread keeps
  //   three doors that cost us nothing: ⌘K → "New thread", the sidebar pill, and the visible composer.
  //   Esc — overlays first (palette/modal/settings), then the drawer stack topmost-first. That chain
  //   belongs to <DrawerStack> (the standalone /full page needs the identical unwinding), so only the
  //   chords are handled here. The shortcut sheet is the shared Dialog, which answers its own Escape.
  //   ⌘/Ctrl-Enter submits in a composer; every other Enter newlines (Composer's own handler)
  // (The xstate focus machine — nav selection, arrow-walk, chevron, step-in/out, focus registry — was
  // DELETED when the sidebar went mouse-only. The arrows came back on 2026-12-13 (lib/arrowNav.ts) WITHOUT
  // it: they move the browser's real focus between rows that are links, so there is still no virtual focus
  // to fall out of step with the page, and no state of their own to go stale.)
  // The project list the rail draws, for ⌘1–⌘9: the same query, so the Nth square and ⌘N are one project.
  const projects = useProjectsList()
  const projectsRef = useRef(projects.data)
  projectsRef.current = projects.data
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // Not while typing (a "?" is a character there), and not from inside a menu or a dialog, whose keys
      // are their own. Which chords are Frizz's in this window is lib/shortcuts.ts globalChord's to say.
      const chord = globalChord(e, { appWindow: isAppWindow(), ownKeys: targetOwnsKeys(e.target) })
      if (!chord) return
      if (chord.kind === "palette") {
        e.preventDefault()
        // The sheet is a dialog, a layer above the palette's: opening one over the other would draw it under.
        store.showShortcuts = false
        store.showPalette = !store.showPalette
      } else if (chord.kind === "details") {
        // ⌘I: frizz document for the topmost open thread (stacks another layer / pops its own).
        const top = topDrawer()
        const slug = topThreadSlug()
        if (top?.kind === "doc") {
          e.preventDefault()
          if (!closeDrawerAnimated(top.id)) store.drawers.pop()
        } else if (slug) {
          e.preventDefault()
          pushDrawer("doc", slug)
        }
      } else if (chord.kind === "settings") {
        e.preventDefault()
        store.showPalette = false
        store.showShortcuts = false
        store.showSettings = true
      } else if (chord.kind === "project") {
        // Past the last project the chord does nothing, and it is still ours: the window has no tab to switch to.
        e.preventDefault()
        // The board's slug first: the launching project's own URL names none (lib/projectRail.ts projectChordTarget).
        const target = projectChordTarget(projectsRef.current ?? [], chord.index, store.board?.projectSlug ?? projectSlug())
        if (target) navigate(projectHref(target))
      } else {
        e.preventDefault()
        store.showPalette = false
        store.showShortcuts = true
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [navigate])

  const board = useBoard()

  // WHERE A BARE `/` OPENS NEXT TIME: the board this browser last showed (lib/phoneScope.ts). Recorded on
  // both shells, because a phone and a desktop with the project rail on both forward there (routes.tsx
  // GridRoute). The URL's slug, so it is known before the board arrives; the board's own on the unprefixed
  // launching project, whose URL names none.
  const scope = onConsole ? CONSOLE_SCOPE : (projectSlug() ?? board?.projectSlug ?? null)
  useEffect(() => {
    if (scope) rememberPhoneScope(scope)
  }, [scope])

  // Settle a parked `?thread=<slug>` URL. It waits for the board, which says whether the thread exists in
  // this project and so whether the pane can show it. (resolveRoutedThread no-ops unless there is a parked
  // slug AND a board.)
  useEffect(() => { resolveRoutedThread() }, [board, snap.routeThreadSlug])
  // The board has painted: fetch the thread surfaces while the browser is idle (components/lazySurfaces).
  useEffect(() => { if (board) preloadThreadSurfaces() }, [board])

  const boardEmpty = useBoardIsEmpty()
  // THE CONSOLE TAKES THE SAME RULE: a machine that has never run a thread gets the centred prompt box, not
  // a sidebar beside an empty inbox (maintainer 2026-11-10: "If there are no threads in the project at all,
  // then it should be showing the sort of centered alignment … This is on the All Projects page"). Its
  // sidebar was always up until then, because it held the Console's only prompt box. The merged board is
  // shown once every project has answered or a deadline passes (api/consoleFeed.ts), so an empty one with a
  // project still on its way decides nothing: the last answer stands until that project arrives.
  const mirrorKey = onConsole ? CONSOLE_MIRROR : projectSlug()
  if (sidebarPresence.current.projectDir === null && onConsole) sidebarPresence.current = { projectDir: null, hasBeenVisible: readSidebarMirror(mirrorKey) }
  const undecided = onConsole && boardEmpty && consoleFeedPending()
  sidebarPresence.current = nextSidebarPresence(sidebarPresence.current, board && !undecided ? { projectDir: board.projectDir, threadCount: boardEmpty ? 0 : 1 } : null)
  const showSidebar = board !== null && sidebarPresence.current.hasBeenVisible
  // Before the first board lands, hold the sidebar's column open if this board had one last time — the
  // workpane then renders in its final place on the first frame instead of centering alone and jumping
  // when the sidebar mounts. Written back on every board so the mirror tracks the answer.
  const reserveSidebar = board === null && readSidebarMirror(mirrorKey)
  // Before the first board, a thread URL waiting to be placed: the desktop draws the pane for it now (below).
  const threadLanding = board === null && snap.view === "todos" && snap.routeThreadSlug !== null
  const hasBeenVisible = sidebarPresence.current.hasBeenVisible
  useEffect(() => {
    if (board !== null && !undecided) writeSidebarMirror(mirrorKey, hasBeenVisible)
  }, [board, hasBeenVisible, mirrorKey, undecided])
  // Window title carries the project identity. In the INSTALLED APP window (display-mode:
  // standalone) Chrome prefixes the title bar with the app name itself ("Frizz - <title>"), so the
  // page title must NOT repeat the wordmark — just the repo label ("Frizz - nubjs/nub"). In an
  // ordinary browser tab there's no prefix, so the title carries it as a trailing mark
  // ("nubjs/nub — Frizz") — the repo LEADS because a tab truncates from the end, and it is the repo
  // that tells two open boards apart. StandaloneThreadPage uses the same trailing mark.
  // The Console's name is known from the path, so the tab does not read "Frizz" while its feed gathers.
  // "App window" is lib/displayMode.ts's answer, which follows the page if it moves between a tab and a window.
  const projectLabel = onConsole ? CONSOLE_LABEL : (board?.projectLabel ?? board?.projectName)
  const appWindow = useAppWindow()
  useEffect(() => {
    document.title = appWindow ? (projectLabel ?? "Frizz") : projectLabel ? `${projectLabel} — Frizz` : "Frizz"
  }, [projectLabel, appWindow])

  // Before the first board, a board that had a sidebar last time is laid out as the pane will lay it out,
  // with the sidebar's placeholder where the sidebar will stand (BoardSkeleton.tsx): the pane centers the
  // column, and the board's own layout put it 10px further left and at the top until 2026-12-04.
  const showPane = (board && snap.view === "todos" && hasBeenVisible) || threadLanding || (board === null && snap.view === "todos" && reserveSidebar)
  // The sidebar's placeholder, as tall as this board's rail was last time (the Console's included).
  const sidebarSkeleton = () => <SidebarSkeleton railHeight={readRailHeight(mirrorKey)} />

  // NOTE: there is deliberately NO "this repo has no .frizz/" branch here. Threads are session-first
  // (the registry in ui.db IS the board); `.frizz/` only holds thread scratch dirs, and dispatch
  // creates it on the way (writeScratchDir → ensureSafeDirectDirectory). Gating the shell on it
  // inverted the fresh-repo experience: a repo with an EMPTY `.frizz/` got the real first-run view,
  // while a repo without one got a dead end that said "dispatch a first thread" with no composer to
  // do it in. A `.frizz`-less repo is simply a board with zero threads — FirstTaskView renders exactly
  // the right thing for it (centered prompt box, sidebar hidden).
  return (
    // THE FRAME, not a bare root: following the supervisor (the restart overlay, this subtree going
    // inert under it, the reload onto a new build) and mirroring the notifications setting are what a
    // tab does on EVERY page, so they are components/PageFrame.tsx's and the full-screen thread page
    // stands in the same one. They were this file's alone until 2026-10-13, and that page had neither.
    // While the desktop pane is up, lock the frame to `h-dvh overflow-clip` (as StandaloneThreadPage does)
    // rather than `min-h-screen`, so the document itself never gains a scroll range — only the sidebar and
    // transcript scroll, and the thread's top bar can never scroll out of view.
    <PageFrame
      className={isMobile ? PHONE_FRAME : showPane ? "relative h-dvh overflow-clip bg-bg text-fg text-sm" : "relative min-h-screen bg-bg text-fg text-sm"}
    >
      {/* NO FIXED CHROME IN EITHER TOP CORNER. Identity, settings, reload and both quota chips used to
          be a bar pinned to the upper-left, a screen's width from the column they describe; they are
          the StatusRow along the top of the prompt box now (Sidebar.tsx, and FirstTaskView's centered
          first-task box on a brand-new project). While the project rail shows, settings and reload stand
          at its foot instead (ProjectRail.tsx RailFoot, 2026-11-30): the rail is fixed to the window's
          left edge, so the gear stops moving with the column. Everything flows; the PAGE is the one and only scroll
          container — a tall card simply runs off both edges. On a phone none of it renders at all: the
          project and the way to settings are already in the mobile nav bar. */}
      {/* (The old fixed "New thread" pill moved INTO the sidebar's top — one entry point, same modal
          flow; the ⌘K palette's "New thread" item and the always-visible dispatch box are the
          other doors — deliberately NOT ⌘N, which belongs to the browser.) */}

      {isMobile ? (
        <MobileBoard />
      ) : (
        <>
      {/* CENTERED PAIR with a SCALING GUTTER: the floating sidebar column and the workpane sit side by
          side ("space-around looked weird" — a deliberate gutter reads calmer), and the PAIR as a unit
          centers horizontally — leftover space distributes on the far sides. The sidebar is VERTICALLY
          CENTERED in the viewport (sticky, set in Sidebar.tsx) and scales clamp(272px → 34vw → 680px)
          so titles get real room on large screens; the workpane keeps its readable 720px measure
          (shrinking first when space runs out) and scrolls as normal top-anchored page flow.
          TABLET BAND (801px–~1170px) — the pair used to be WIDER than the viewport there, so both
          outer edges sat FLUSH against it while a 52px gutter ate the middle (maintainer 2026-08-01:
          "we should never have it so the left and right edges are flush against the viewport", and
          "reduce the gap between the sidebar and the Queue on smaller screens"). Two things keep that
          from recurring, both CONTINUOUS so nothing jumps at a breakpoint:
            · px-5 on the container at EVERY width — the pair centers inside the padded box and the
              workpane (min-w-0) shrinks into it, so a side margin can never reach 0. Above ~1170px
              there is leftover space anyway and the padding stops binding.
            · the gutter scales clamp(28px → 3.4vw → 52px): ~28px where space is scarce, back to the
              tuned 52px by ~1530px, where the pair has margins to spare. Wide layouts are unchanged.
          The classes are lib/boardColumns.ts's. */}
      {/* THE ONE-THREAD PANE, on every board that has had a thread, read as the sidebar reads it
          (lib/sidebarPresence): an empty keyframe while the live stream reconnects or catches up must not
          unmount the pane and the thread open in it. A brand-new project keeps its centered first-task
          view below. */}
      {/* A COLD LINK TO A THREAD lays the pane out before the board arrives, the sidebar's column held empty
          (2026-12-01). The page's 96px loader stood at the window's center until then and the pane's 40px one
          took over 20px to the right of it (170px, full screen beside the rail), so the mark shrank and moved
          as the board landed. The pane draws the parked thread's column at once (ThreadPane.tsx), and its
          loader is the only one, where the thread will stand. */}
      {showPane ? (
        <PaneLayout
          sidebar={board
            ? <ErrorBoundary label="the sidebar">{onConsole ? <ConsoleSidebar /> : <Sidebar />}</ErrorBoundary>
            : sidebarSkeleton()}
        />
      ) : (
      <div className={`${BOARD_PAIR_CLASS} min-h-screen`}>
        {/* A genuinely fresh project keeps its centered first-task view. Once this project has had a
            Frizz-owned thread, the sidebar remains mounted through transient empty keyframes;
            navigation must not vanish while the live board stream reconnects or catches up. */}
        {/* Each of the three standing surfaces catches its OWN render errors (see ErrorBoundary.tsx):
            a bad row in the sidebar must not take the workpane with it, and vice versa. */}
        {showSidebar && (
          <ErrorBoundary label="the sidebar">
            {onConsole ? <ConsoleSidebar /> : <Sidebar />}
          </ErrorBoundary>
        )}
        {/* Only a status list reaches here before the board with a column to hold: the Console's stays empty,
            its sidebar being a column of its own shape (ConsoleSidebar.tsx). */}
        {reserveSidebar && (onConsole ? <aside aria-hidden className={CONSOLE_SIDEBAR_COLUMN_CLASS} data-sidebar-reserved /> : sidebarSkeleton())}
        <main
          id="workpane"
          // min-h-screen where content is vertically CENTERED: the first-task prompt box (FirstTaskView's
          // auto margins need a full-height parent). Before the board it holds the page at the height the
          // board will give it. Threads render in the pane or in DRAWERS, never here.
          className={`${WORKPANE_WIDTH_CLASS} flex flex-col py-5 ${
            snap.view === "todos" || !board ? "min-h-screen" : ""
          } ${
            // Status lists (URL-only views) draw in a panel; the first-task box stands on the page.
            snap.view === "todos" ? "" : "rounded-lg border border-border bg-panel"
          }`}
        >
          {/* Only board !== null renders real views: before it, a placeholder — NEVER a view's empty state,
              which would flash "Nothing pending" on every hard reload. A project with no sidebar last time
              (a brand-new one, or one this browser has not opened) draws the first-task screen's; a link to
              a status list draws the list's. */}
          {!board && snap.view === "todos" && <FirstTaskSkeleton />}
          {!board && snap.view.startsWith("status:") && <StatusListSkeleton status={snap.view.slice(7)} />}
          {board && (
            <ErrorBoundary label="the workpane" resetKeys={[snap.view]}>
              {snap.view.startsWith("status:") && <StatusListView status={snap.view.slice(7)} />}
              {snap.view === "todos" && <FirstTaskView onConsole={onConsole} />}
            </ErrorBoundary>
          )}
        </main>
      </div>
      )}
        </>
      )}

      {/* The side-drawer STACK — and the Escape chain that unwinds it — lives in <DrawerStack> so the
          standalone `/thread/<slug>` page can mount the identical thing. See DrawerStack.tsx. */}
      <DrawerStack onEscapeAtRest={() => { if (store.paneSlug) setPaneFolded(false) }} />
      {snap.showSettings && <SettingsDrawer offerUpdate />}
      {/* Held while they leave: a phone's page slides away, a dialog fades (lib/sheetMotion.tsx). */}
      <SheetPresence>{snap.showNewThread && <NewThreadDialog onClose={() => { store.showNewThread = false }} />}</SheetPresence>
      <SheetPresence>{snap.showGithubPicker && <GithubPickerModal onClose={closeGithubPicker} />}</SheetPresence>
      <CommandPalette />
      <ShortcutSheet />
    </PageFrame>
  )
}
