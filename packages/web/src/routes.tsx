// First: the entry this document loaded on needs its own key before the router reads it.
import "./lib/historyEntryKey.ts"
import { useEffect, useLayoutEffect, useState } from "react"
import { useSnapshot } from "valtio"
import { Navigate, Outlet, createBrowserRouter, useLocation, useNavigate, useNavigationType, useParams, useRevalidator, useRouteError } from "react-router"
import { App } from "./App.tsx"
import { DrawerStack } from "./components/DrawerStack.tsx"
import { RootErrorPage } from "./components/ErrorBoundary.tsx"
import { ProjectGrid } from "./components/ProjectGrid.tsx"
import { ProjectRail, ProjectRailEdgeToggle, railInsetClass } from "./components/ProjectRail.tsx"
import { PageFeedbackPage, StandaloneThreadPage } from "./components/lazySurfaces.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { PageFrame } from "./components/PageFrame.tsx"
import { PageHosts } from "./components/PageHosts.tsx"
import { applyLocation, isGridAddress, registerNavigate, routerSettled, threadParam } from "./lib/router.ts"
import { CONSOLE_PATH, innerPath } from "./lib/base-path.ts"
import { bindConsole, feedIsBoundTo, feedIsConsole, leaveConsole, rebindProject, stayHome } from "./api/socket.ts"
import { keepConsoleFeedOn } from "./api/consoleFeed.ts"
import { noteStandaloneThreadRender, primeFullscreenReturn, resetProjectState, store } from "./store.ts"
import { RAIL_WIDTH_QUERY, useProjectRailAddress, useProjectRailOnPage, useProjectRailServerAnswer, useProjectRailStyle, useProjectRailVisible } from "./lib/projectRail.ts"
import { ownedByThisPage } from "./lib/projectOwnership.ts"
import { choseProjects, PROJECTS_HREF, setHomeView, useHomeView, withoutProjectsChoice } from "./lib/homeView.ts"
import { useConsoleFeedProjects, useKeptConsoleFeedProjects } from "./lib/consoleProjects.ts"
import { useConsoleGroupAddress } from "./lib/consoleBoard.ts"
import { isMobileViewport, useIsMobile } from "./lib/mobile.ts"
import { keptProjectCards } from "./lib/projectCardKept.ts"
import { useMediaQuery } from "./lib/mediaQuery.ts"
import { opensLastBoard, phoneHome, projectsPageFrom, projectsPageState, rememberedPhoneScope } from "./lib/phoneScope.ts"
import { useProjectsList } from "./lib/projectsQueries.ts"

// THE ROUTE TREE — and, more to the point, the LAYOUT that outlives a navigation.
//
// The rail is chrome: it draws every project on the machine and is identical on every page, so it
// must not be torn down and rebuilt when you use it. Before this it was mounted twice — once inside
// <App/> and once inside <ProjectGrid/> — because `main.tsx` chose ONE of three root shells from
// `location.pathname` at module load, which made every project switch a full document load. A layout
// route is the direct expression of "this part does not change": <RootLayout/> holds the rail and the
// tooltip provider, and the <Outlet/> below it swaps between the grid and a board.
//
// WHAT A PROJECT SWITCH ACTUALLY COSTS, and why the router alone was never the whole job. Four things
// are bound to one project, and only the first two are this hook's business:
//   · the live feed — one socket per project (api/socket.ts rebindProject)
//   · the board store, the drawer stack and the current view (store.resetProjectState)
//   · the react-query cache, which now needs NOTHING here. It used to be swept on every switch,
//     exempting the project list so the rail would not blank mid-navigation; the cache is scoped by
//     project at the hash instead (lib/queryKeyScope.ts), so one project's entries are invisible to
//     another rather than deleted in front of it. Switching back finds a warm cache, and a response
//     that arrives late has nowhere wrong to land.
//   · the API base, which needs nothing: base-path.ts derives it from the page's path on every call,
//     and the router keeps `location` synchronous with navigation.
//
// The board is KEYED by slug so it genuinely remounts per project — its state is per-project and
// reusing the instance across a switch would carry the previous board's mounted surfaces into the new
// one. The rail above it is not keyed, so it persists. That contrast is the whole design.

/** The one place that knows the URL shapes, so a route and a link cannot disagree. */
export const PROJECT_PATH = "/project/:slug"

function RootLayout() {
  useRegisterNavigate()
  // Shown or hidden by the rail's knob, the page says so in its address, through every move (lib/projectRail.ts).
  useProjectRailAddress()
  // ONE decision drives the column AND the space reserved for it. They were separate — the rail was
  // conditional while every page kept an unconditional `pl-[57px]` — so turning the rail off left a
  // 57px lane of nothing down the left of every board. A hidden rail has to be gone from the layout,
  // not merely invisible in it.
  const railOn = useProjectRailVisible()
  // THE GRID IS THE RAIL, LARGER, and a phone's thread page has none: on both the rail stays mounted,
  // so leaving the page does not rebuild it, but hidden, and the page takes no inset for it. Which pages
  // those are is lib/projectRail.ts `routeShowsRail`, the same answer the rail's own foot reads.
  const railVisible = useProjectRailOnPage()
  const railStyle = useProjectRailStyle()
  return (
    <TooltipProvider>
      {/* Outside the <Outlet/> on purpose: this is the element that must survive the navigation.
          On by default since 2026-11-30 (it was opt-in before). Turned off, the way to the projects is the
          status bar's home crumb (StatusRow's home button), and the rail's knob stays on the window's edge
          to bring it back (ProjectRail.tsx ProjectRailEdgeToggle), wherever the rail could stand. */}
      {railOn ? (
        <div className={railVisible ? "contents" : "hidden"}>
          <ProjectRail />
        </div>
      ) : (
        <ProjectRailEdgeToggle />
      )}
      {/* `data-page-root` names the page for the page lock's root pin (lib/pageScrollLock pinPageRoot),
          which lifts it by the reader's offset. Named, not found by position: the rail's wrapper above is
          `#root`'s first child whenever the rail is on. */}
      <div data-page-root="" className={railVisible ? railInsetClass(railStyle) : undefined}>
        {/* THE FRAME IS THE LAYOUT'S, so there is no page without it: what a tab does about the server it talks
            to (components/PageFrame.tsx). Each page stood in one of its own until 2026-12-23, and the Projects
            page had none, so a phone's Settings opened from there offered no Update. */}
        <PageFrame>
          <Outlet />
        </PageFrame>
      </div>
      {/* HOSTED BY THE LAYOUT, not by the board: the toaster lived inside <App/>, so `showToast` from
          anywhere else raised a toast with nowhere to render — silently, since the store field is set
          either way. A phone's full-screen thread page is inside it since 2026-11-11 (ThreadPageRoute). */}
      <PageHosts />
    </TooltipProvider>
  )
}

/**
 * Re-bind everything that belongs to one project, whenever the project changes — and say whether the
 * tree below may render yet.
 *
 * THE CONDITION IS ASKED OF THE FEED, and that is the whole point. This hook used to keep its own note
 * of the project it had bound, in a `useRef` — a second copy of a fact it did not own. Every switch
 * that changes which ROUTE matched (the grid to a board, a board to a thread page) unmounts one element
 * and mounts another, so the ref was born fresh, initialised to the slug it was looking at, and
 * therefore always answered "already bound". The feed stayed on the previous project while the URL, the
 * `<App/>` key and the board header all said the new one, and nothing short of a document load recovered
 * it (2026-08-11: every board on the machine rendered the launching project's threads).
 *
 * `feedIsBoundTo` asks the module that HOLDS the connection. It has nothing to remember and therefore
 * nothing to get wrong on a remount, and being called redundantly is free.
 *
 * THE RETURN VALUE IS A GATE, and the caller renders nothing project-scoped until it is true. The reset
 * cannot happen before the first render under the new URL — it is a side effect, and a render must not
 * have one — so for one commit the store still holds the project you left: its board, its drawer stack,
 * its composer drafts. Rendering the remounted `<App/>` in that commit was the bug: every per-thread
 * hook in it ran against the NEW project's API with the OLD project's slugs. Most were wasted reads
 * (`threadTranscript`, `threadSettledQuestions`); one was a 500 (`threadProfileOptions`, which #50 gated
 * on its own until this made that redundant); and one was a WRITE — a thread drawer left open across
 * the switch sent `threadSeen` for its slug to the new project, marking that project's same-slug thread
 * read when nobody had opened it (2026-10-08). Gating each hook covers the hooks someone has noticed;
 * gating the tree covers the class.
 *
 * Two conditions open it:
 *   · BOUND — the feed is on this project, or this hook has just reset and rebound for this slug.
 *     `settled` is the second half rather than a second `feedIsBoundTo` read because the feed records
 *     the project from the PATH while `slug` comes from the route's params: a catch-all match can make
 *     the two disagree for good, and a gate waiting on that would be a blank page forever.
 *   · OWNED — the board in the store is stamped with this page's project (lib/projectOwnership.ts), on
 *     the payload's own evidence. Once bound this holds by construction (the reset nulled the board, and
 *     setBoard refuses a foreign one), so on a correct path it never closes the gate. It is
 *     here because the binding is bookkeeping, and bookkeeping is what has failed before; a closed gate
 *     re-runs the reset rather than waiting, so a bookkeeping miss costs a reconnect, not a blank page.
 *
 * The reset is a LAYOUT effect so the gated commit and the one that reopens it land in the same task.
 * Frame-sampled across a rail switch (2026-10-08, headless): the ordinary effect painted the old board
 * under the new URL for 2–3 frames, then an empty board area for 2; the gate paints no stale frame and 1
 * empty one.
 */
function useProjectBinding(slug: string | undefined): boolean {
  const owned = ownedByThisPage(useSnapshot(store).board?.projectSlug)
  const [settled, setSettled] = useState<{ slug: string | undefined } | null>(null)
  const bound = feedIsBoundTo(slug) || (settled !== null && settled.slug === slug)
  const ready = bound && owned
  useLayoutEffect(() => {
    if (ready) return
    resetProjectState()
    rebindProject()
    setSettled({ slug })
  }, [slug, ready])
  return ready
}

/**
 * A board, for the project the URL names — or, at a thread's own path on a phone, that thread's
 * full-screen page.
 *
 * A THREAD'S PATH IS THE BOARD ON A DESKTOP: its pane, full screen, the sidebar put away
 * (lib/threadPane.ts). It is a route of this board rather than a page of its own so that putting the
 * sidebar away or bringing it back moves the address without remounting anything: every route here
 * renders this one component, which react-router reconciles in place across them, so the transcript keeps
 * its scroll and the prompt box its draft. A phone has no pane, so there the path stays the full-screen
 * page it has been since 2026-11-07.
 *
 * `slug` is undefined on the unprefixed routes, which remain a supported state: the launching project
 * is still served at `/status/<name>` (and its threads at `/thread/<slug>`) with no `/project/<slug>` in
 * front of it, and `apiBase()` answers `/_frizz` for exactly that case.
 */
function BoardRoute() {
  const { thread } = useParams()
  const isMobile = useIsMobile()
  return thread !== undefined && isMobile ? <ThreadPageRoute /> : <BoardShell />
}

function BoardShell() {
  const { slug } = useParams()
  const thread = threadParam(useLocation().search) ?? undefined
  const ready = useProjectBinding(slug)
  useRouteToStore()
  // Returning from full screen plays the fullscreen door's view transition in REVERSE (react-router re-arms
  // it for the POP; the collapse icon opts in). The reverse morph needs the thread's board surface
  // mounted and named in THIS first commit — the one the transition's new-state snapshot reads — so
  // the priming is render-phase, the mirror of ThreadPageRoute's render-phase drawer clear. A no-op
  // unless the previous render really was a full-screen page (see primeFullscreenReturn).
  useState(() => primeFullscreenReturn(thread))
  // Nothing renders against another project's state — see useProjectBinding.
  if (!ready) return null
  return <App key={slug ?? "__launching__"} />
}

/**
 * `/`: the all-projects grid — or, with `?thread=<slug>`, the LAUNCHING project's board with that thread
 * open over it.
 *
 * That second reading is the unprefixed launching project's drawer, the one address its old
 * `/thread/<slug>` had that nothing else can now say (that path is the thread's full-screen page since
 * 2026-11-07). It is an inbound alias, like the rest of the unprefixed shapes: once the board names its
 * slug the router writes `/project/<slug>?thread=<slug>` over it (lib/router.ts queueDestination). Two
 * component types rather than one that branches, so a switch between them remounts instead of changing
 * a component's hooks between renders.
 */
function RootRoute() {
  const { pathname, search } = useLocation()
  return isGridAddress(pathname, search) ? <GridRoute /> : <BoardRoute />
}

/**
 * The all-projects grid, which shows no project's feed and therefore must not disturb the binding.
 *
 * It reads only the machine-wide project list, so leaving the feed where it is costs nothing and buys
 * something: going home and back into the SAME project is free, instead of a teardown plus a
 * reconnect. (It used to call `useProjectBinding(undefined)`, which meant "the launching project" —
 * never "no project" — so the grid would have swapped one live feed for another. With the ref bug it
 * was a no-op in every case, so removing it changes nothing that ever ran.)
 */
function GridRoute() {
  // Where a desktop's bare `/` goes depends on whether the rail is ON SCREEN there: the setting on, and the
  // window wide enough to stand it (lib/projectRail.ts RAIL_WIDTH_QUERY, the condition the board shows it
  // by). Below that width the rail is hidden, so the window keeps the grid, or the kept Console. The setting
  // is the SERVER's answer, waited for: the mirror paints the rail on a first frame and is corrected in
  // place, but a forward cannot be taken back, and a mirror left "shown" by a browser that has not loaded
  // since the rail was turned off elsewhere forwarded to a board (useProjectRailServerAnswer). A phone's `/`
  // does not depend on the rail, and nor does an address with a query, so neither waits.
  const isMobile = useIsMobile()
  const wide = useMediaQuery(RAIL_WIDTH_QUERY)
  const railSetting = useProjectRailServerAnswer()
  const { search, state } = useLocation()
  // An entry marked as the Projects page (GridPage) is the grid whatever the rail says, so it never waits.
  const asksRail = !isMobile && wide && search === "" && projectsPageFrom(state) === null
  if (asksRail && railSetting === undefined) return null
  return <GridArrival railShown={asksRail && railSetting === true} />
}

function GridArrival({ railShown }: { railShown: boolean }) {
  // `/` is the home the operator KEEPS: while that is the Console, the grid forwards to it. The houses link
  // to the grid's own address (lib/homeView.ts PROJECTS_HREF), which never forwards, so the grid is always
  // one click away. A phone forwards by its own rule instead (LastBoardHome): it opens on the board it last
  // showed, whose ‹ comes back here with state saying so (lib/phoneScope.ts projectsPageState), which
  // never forwards.
  //
  // A DESKTOP WITH THE PROJECT RAIL ON TAKES THE PHONE'S RULE. The grid is the main place to see what waits
  // across projects only while the rail is off (colinhacks/frizz#107); with it on, the rail shows every
  // project's queue beside whichever board is open, so a bare `/` opens the board this browser last showed.
  // The grid stays a house away: PROJECTS_HREF is not a bare `/`, and GridPage marks the entry it leaves
  // behind as the Projects page, so a reload stays there. Decided once the server has said whether the rail
  // is on, and only where the window is wide enough to show it (GridRoute), so `/` never draws the grid and
  // then jumps, and never forwards to a board with no rail beside it. With the rail off or hidden, a
  // desktop keeps the grid, and the kept Console's forward, as before.
  //
  // Only a BARE `/` forwards. Anything after it is for the grid to read — PROJECTS_HREF's marker, the
  // launcher's `?add=<dir>`, the server's `?unknown=<slug>` (ProjectGrid) — and the forward dropped it: run
  // `frizz` in a new folder with the Console kept and the offer to add it never appeared.
  //
  // Decided once, on ARRIVAL. The kept home is shared by every tab (lib/homeView.ts follows the storage
  // event), and read live it moved a tab sitting on the grid to the Console the moment ANOTHER tab chose
  // it. Another tab's choice should decide where this tab's next bare `/` goes, not the page it is reading.
  const homeView = useHomeView()
  const isMobile = useIsMobile()
  const { search, state } = useLocation()
  // An entry marked as the Projects page (GridPage) was asked for: Back or a reload that reaches it draws
  // the grid, whatever the kept home is. Visiting the Console from the grid keeps the Console, and Back
  // from there forwarded straight to it, replacing the very entry Back meant to return to.
  const asked = projectsPageFrom(state) !== null
  const [arrival] = useState(() => ({
    forward: homeView === "console" && !isMobile && !railShown && search === "" && !asked,
    lastBoard: opensLastBoard({ phone: isMobile, railOn: railShown, search, state }),
    chose: choseProjects(search),
    projectsPage: isMobile && projectsPageFrom(state) !== null,
  }))
  if (arrival.forward) return <Navigate to={CONSOLE_PATH} replace />
  if (arrival.lastBoard) return <LastBoardHome />
  return <GridPage chose={arrival.chose} keepFeed={arrival.projectsPage} />
}

/**
 * A bare `/` on a phone, or on a desktop with the project rail on: the board this browser last showed, on
 * a phone on its Queue (lib/phoneScope.ts, colinhacks/frizz#91), or the Projects page when there is no
 * board to go to. It waits for the registry rather than guessing, so a project removed since it was
 * remembered falls back instead of opening a board that is not there.
 */
function LastBoardHome() {
  const registry = useProjectsList()
  const [remembered] = useState(rememberedPhoneScope)
  // A phone goes by the list it kept, whose board it kept too (lib/savedBoards.ts). A project removed since is
  // found out by its own board's read (api/project-address.ts).
  const [kept] = useState(() => (isMobileViewport() ? keptProjectCards() : undefined))
  const projects = registry.data ?? kept
  if (projects === undefined && !registry.isError) return null
  const to = projects ? phoneHome(projects, remembered) : null
  return to ? <Navigate to={to} replace /> : <GridPage chose={false} />
}

/**
 * The grid itself. It shows no project's board, and it does not disturb a PROJECT's feed (above) — but a
 * feed the Console holds is handed back, because the Console's N connections serve nothing here
 * (api/socket.ts `leaveConsole`). The phone's Projects page, opened from a board's ‹ (`keepFeed`), is
 * the exception: it keeps the Console's too, since the row of the board it came from goes Back there (api/consoleFeed.ts
 * `keepConsoleFeedOn`), and leaving it for a project hands the feed over as any switch does.
 *
 * Reached through PROJECTS_HREF, it records Projects as the kept home — the grid's counterpart of
 * ConsoleRoute's — and takes the marker out of the address, so a reload or a copied URL is plain `/`.
 */
function GridPage({ chose, keepFeed = false }: { chose: boolean; keepFeed?: boolean }) {
  const navigate = useNavigate()
  // On a desktop the entry keeps saying it is the Projects page, as the phone's ‹ entry does, so a reload of
  // it stays here rather than forwarding (GridRoute). A phone's is left as it was. Fixed on arrival.
  const isMobile = useIsMobile()
  const [entryState] = useState(() => (isMobile ? undefined : projectsPageState(null)))
  // Kept, the Console's feed goes on applying what arrives while the page is shown, so Back finds its board
  // as it was left. A layout effect, so no message lands between the commit and the keep.
  const [keep] = useState(keepFeed)
  useLayoutEffect(() => (keep ? keepConsoleFeedOn(location.pathname) : leaveConsole()), [keep])
  // A document that loaded on `/` has no feed until the page here says it stays (api/socket.ts stayHome).
  useEffect(stayHome, [])
  // And while it is kept, it follows the projects: one removed or renamed here drops its connection now.
  useKeptConsoleFeedProjects(keep)
  // The title a cold load of the grid has (index.html). Reached in place, the tab kept naming the board it
  // came from, which after a delete elsewhere (api/project-address.ts) is a project that no longer exists.
  // App names its board again when it mounts.
  useEffect(() => {
    document.title = "Frizz"
  }, [])
  useEffect(() => {
    if (!chose) return
    setHomeView("projects")
    // From the live address, not the router's: ProjectGrid strips its own one-shot params with
    // history.replaceState before this runs.
    navigate({ pathname: location.pathname, search: withoutProjectsChoice(location.search) }, { replace: true, state: entryState })
  }, [chose, navigate, entryState])
  return (
    <>
      <ProjectGrid />
      {/* An update finished here leaves the toast that opens the changelog (PageFrame), and Escape closes the
          Settings and New thread this page opens. */}
      <DrawerStack machineOnly />
    </>
  )
}

/**
 * Hand the live feed to the Console — one connection per open project (api/consoleFeed.ts) — and say
 * whether the tree below may render yet. The Console's counterpart of `useProjectBinding`, gated the same
 * way and for the same reason: a page that renders before the reset reads the previous project's board
 * under the Console's URL. `feedIsConsole` asks the module holding the connections, so a remount has
 * nothing to remember.
 */
function useConsoleBinding(): boolean {
  const [, setBound] = useState(0)
  const ready = feedIsConsole()
  useLayoutEffect(() => {
    if (ready) return
    resetProjectState()
    bindConsole()
    setBound((n) => n + 1)
  }, [ready])
  return ready
}

/** The Console: every open project's board as one, at `/console`. */
function ConsoleRoute() {
  const ready = useConsoleBinding()
  // Which projects the feed connects to: the server's open ones, in rail order (lib/consoleProjects.ts).
  useConsoleFeedProjects()
  useRouteToStore()
  // Grouped by project or by status, the Console says which in its address (lib/consoleBoard.ts).
  useConsoleGroupAddress()
  // Arriving here by any door makes the Console the home that is kept — the grid's Console link, a
  // bookmark, a link — so a bare `/` comes back to it. The houses do not: they always go to the grid
  // (lib/homeView.ts).
  useEffect(() => setHomeView("console"), [])
  // A machine with no project has nothing for the Console to show and nowhere for its prompt box to send:
  // it drew an empty sidebar whose box said "Profile loading…" for good. The grid's welcome is the page
  // for that, through PROJECTS_HREF so the kept home becomes the grid and a bare `/` does not forward back
  // here. The registry's own list, not the Console's open projects: a project the server has not opened
  // yet is still a project.
  const registry = useProjectsList()
  if (registry.data?.length === 0) return <Navigate to={PROJECTS_HREF} replace />
  if (!ready) return null
  return <App key="@console" />
}

/**
 * URL → store, for the routes INSIDE a board.
 *
 * The drawer stack is valtio state, not route state, because a drawer is a stack with its own
 * animated unwind and several ways to open — so the URL is one input to it rather than its owner.
 * This is the direction react-router does not do for us: it resolves the path, and `applyLocation` turns
 * the path and its `?thread=` into "which view, which thread is open, and is it a drawer or a queue
 * card". The other direction (store → URL) lives in lib/router.ts, which now navigates rather than
 * calling history directly.
 */
function useRouteToStore() {
  const location = useLocation()
  const popped = useNavigationType() === "POP"
  useEffect(() => {
    applyLocation(location.pathname, location.search, popped)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- an arrival is a new address; how it came is read with it
  }, [location.pathname, location.search])
}

// Hands react-router's navigate to lib/router's module-level `spaNavigate`, for the leaves that must
// change the URL without router context (see registerNavigate). The layout calls it, and every page is
// under the layout since the full-screen thread page moved inside it (2026-11-11).
function useRegisterNavigate(): void {
  const navigate = useNavigate()
  useEffect(() => {
    registerNavigate((path, options) => navigate(path, options))
    return () => registerNavigate(null)
  }, [navigate])
}

/**
 * A phone's full-screen page for a thread. Inside the layout since 2026-11-11, when a desktop's thread
 * path became the board's (BoardRoute): the layout registers the navigator and mounts the page hosts, and
 * draws no project rail here (lib/projectRail.ts `routeShowsRail`).
 */
function ThreadPageRoute() {
  const { thread, slug } = useParams()
  const ready = useProjectBinding(slug)
  // Any drawer stack left by the page we came from is cleared HERE, on this route's first render —
  // deliberately NOT in the fullscreen door's click handler, and deliberately not in an effect. The
  // door's navigation runs inside a view transition, which snapshots the OLD page two renders after
  // the click — a click-time clear removed the very sheet the transition slides into place. And the
  // NEW page is snapshotted at this render's commit, so an effect would be one paint too late: this
  // page's own DrawerStack would be captured painting the thread's sheet over itself mid-transition.
  // A render-phase write (the useState initializer runs exactly once, before the children render)
  // means DrawerStack below already sees the empty stack in the same pass.
  useState(() => { if (store.drawers.length > 0) store.drawers = [] })
  // Recorded every render, consumed by BoardRoute's mount: this is how the board knows its first
  // render is the return leg of the fullscreen door and should prime the reverse morph's target.
  noteStandaloneThreadRender(thread!)
  // The same gate as BoardRoute's: reached from another project, this page must not read that
  // project's board for its first commit.
  if (!ready) return null
  return <StandaloneThreadPage slug={thread!} />
}

/**
 * An agent's HTML page, opened from a thread to be commented on (lib/pageRoute.ts): the page in a frame, and
 * what is said on it goes to that thread. It is a tab of its own, but a page of the project, so its feed binds
 * as a board's does: the bar names the thread, and the frame reloads when the worker rewrites the file.
 */
function FeedbackPageRoute() {
  const { thread, slug } = useParams()
  const ready = useProjectBinding(slug)
  const path = new URLSearchParams(useLocation().search).get("path") ?? ""
  if (!ready) return null
  return <PageFeedbackPage key={path} slug={thread!} path={path} />
}

// One element on every route, so a move between them is not a remount (BoardRoute).
const boardChildren = [
  { index: true, element: <BoardRoute /> },
  // The questions view: every open question in the pane (lib/router.ts QUESTIONS_PATH).
  { path: "questions", element: <BoardRoute /> },
  { path: "status/:status", element: <BoardRoute /> },
  { path: "thread/:thread", element: <BoardRoute /> },
  { path: "thread/:thread/page", element: <FeedbackPageRoute /> },
]

/**
 * `…/thread/<slug>/full`, the full-screen page's address until 2026-11-07, put on the current shape.
 *
 * Every link minted before then carries it — a bookmark, an open tab, a URL a worker pasted into a
 * handoff — so it keeps resolving. REPLACED rather than pushed, so Back never returns to an address
 * that only forwards.
 */
function DropFullSuffix() {
  const { pathname, search, hash } = useLocation()
  return <Navigate to={{ pathname: pathname.replace(/\/full\/?$/, ""), search, hash }} replace />
}

/**
 * A render error no surface caught. The router catches it at the route, and without this it draws its
 * own page for developers (components/ErrorBoundary.tsx has the history). "Try again" revalidates,
 * which is what makes the router render the route's element again.
 */
function RouteError() {
  const error = useRouteError()
  const { revalidate } = useRevalidator()
  return <RootErrorPage error={error instanceof Error ? error : new Error(String(error))} onRetry={() => void revalidate()} />
}
const errorElement = <RouteError />

export const router = createBrowserRouter([
  // THE THREAD'S OWN PATH IS IT FULL SCREEN: on a desktop the board with its pane full screen, on a phone
  // the full-screen page (BoardRoute); a thread beside the sidebar, or in a drawer, is the board's URL with
  // `?thread=<slug>` (lib/router.ts). react-router ranks by specificity, so the `/full` aliases beat the
  // thread's own routes regardless of order.
  { path: "/thread/:thread/full", element: <DropFullSuffix />, errorElement },
  { path: `${PROJECT_PATH}/thread/:thread/full`, element: <DropFullSuffix />, errorElement },
  {
    element: <RootLayout />,
    errorElement,
    children: [
      { path: "/", element: <RootRoute /> },
      // The launching project, unprefixed. `/` itself belongs to the grid, so this project reaches its
      // board through a status path or `/?thread=<slug>` — see base-path.ts on why an empty base is
      // supported.
      { path: "/status/:status", element: <BoardRoute /> },
      { path: "/thread/:thread", element: <BoardRoute /> },
      { path: "/thread/:thread/page", element: <FeedbackPageRoute /> },
      { path: PROJECT_PATH, children: boardChildren },
      // The Console's own base (lib/base-path.ts): its threads are named by key, `/console?thread=<key>`
      // beside the sidebar and `/console/thread/<key>` full screen. The path was a drawer until 2026-11-07,
      // then forwarded to the query until 2026-11-11.
      {
        path: CONSOLE_PATH,
        children: [
          { index: true, element: <ConsoleRoute /> },
          { path: "questions", element: <ConsoleRoute /> },
          { path: "thread/:thread", element: <ConsoleRoute /> },
          { path: "status/:status", element: <ConsoleRoute /> },
        ],
      },
      // Anything else is a board for the launching project, which is what the old shell did with an
      // unknown path: applyPath falls through to the queue.
      { path: "*", element: <BoardRoute /> },
    ],
  },
])
// Every navigation the router comes to rest at, Back and Forward or a push and a replace, before anything
// renders it (lib/router.ts routerSettled). It lands before its render does, so this is the one place
// that sees one the render never shows.
router.subscribe((state) => {
  if (state.navigation.state === "idle") routerSettled(state.location.pathname, state.location.search, state.historyAction === "POP")
})
