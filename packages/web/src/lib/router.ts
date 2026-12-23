import { subscribe } from "valtio"
import { store, topThreadSlug, closeDrawersById, closeLayersDisplacedBy, paneEnabled } from "../store.ts"
import { basePath, innerPath, outerPath, projectHref } from "./base-path.ts"
import { parseStandaloneThreadPath, threadPageIsStandalone } from "./standaloneThreadRoute.ts"
import { isThreadPageAddress } from "./pageRoute.ts"
import { ARTIFACTS_PARAM, artifactsParam, paneProto, type PaneArtifacts, type PaneColumns } from "./threadPane.ts"
import { adoptLabelsParam, labelFilter, labelsParam, labelsQuery, LABELS_PARAM } from "./labelFilter.ts"

// URL ⇄ state sync, SPA-style. A board's URL is its VIEW in the path — `/` (the board) or
// `/status/<status>` (URL-only lists) — and the thread open on it in the QUERY: `?thread=<slug>`
// names the thread in the board's pane, or the drawer stack's topmost thread layer. The thread's own
// path, `/thread/<slug>`, is its full-screen page (lib/standaloneThreadRoute.ts), which is a different
// route and not this module's to write.
//
// THE DRAWER IS A QUERY PARAMETER, not a path, since 2026-11-07 (maintainer, with `/project/reylo/thread/<slug>`
// as the full-screen view). It was `/thread/<slug>` until then, and full screen `/thread/<slug>/full`.
// A query composes with the path the way a drawer composes with the board: the drawer sits OVER a view,
// so a status list keeps its own path under it.
//
// THE PANE'S LAYOUT IS IN THE ADDRESS TOO (maintainer 2026-11-11), so this module writes a third shape and
// reads it back: on a desktop board the thread's own path, `…/thread/<slug>`, is that thread in the pane
// with the sidebar put away, the full-screen view; and `artifacts=shown|hidden` is the reader's choice about
// the artifact rail (lib/threadPane.ts). The full-screen PAGE (StandaloneThreadPage) is a phone's alone now.
//
// History contract (standard SPA): opening a thread PUSHES an entry so the browser Back button unwinds
// it; other transitions REPLACE so transient state never buries the back stack. Putting the sidebar or the
// rail away keeps the thread, so it replaces.
//
// (The focus machine this used to route through was deleted — the router writes store.view directly.)

/** The query parameter that names the thread open over a board. */
export const THREAD_PARAM = "thread"

/** The thread a board URL's query names, or null. */
export function threadParam(search: string): string | null {
  const value = new URLSearchParams(search).get(THREAD_PARAM)
  return value ? value : null
}

/**
 * Is this the project grid's address, and so no board's? `/` with any query but `?thread=` (the grid's own
 * one-shot `?home=projects`, `?add=<dir>`, `?unknown=<slug>`). `/?thread=<slug>` is the launching project's
 * board with that thread open (routes.tsx RootRoute).
 *
 * ONE DEFINITION, read by the route tree, the rail and the store→URL sync. Each spelled it out by hand until
 * 2026-11-30, and the sync had not spelled it at all, so a board on its way out wrote its own address back
 * over the grid's (startRouter below).
 */
export function isGridAddress(pathname: string, search: string): boolean {
  return pathname === "/" && threadParam(search) === null
}

/** Is this document currently on the Projects page (the all-projects grid/list at `/`)? Safe in node tests. */
export function isProjectsPage(): boolean {
  return typeof location !== "undefined" && isGridAddress(location.pathname, currentSearch())
}

/**
 * `search` with the thread parameter set to `slug` (or removed, for null), every other parameter kept.
 *
 * Spelled by hand rather than through URLSearchParams' serializer, which writes `~` as `%7E`: a Console
 * key (`billing~retry-webhooks`, lib/threadKey.ts) would read as `billing%7Eretry-webhooks` in the
 * address bar.
 */
export function withThreadParam(search: string, slug: string | null): string {
  return withPaneParams(search, slug, null, null)
}

/**
 * `search` naming `slug` beside the sidebar (null: no thread parameter), the artifact rail's choice (null
 * or "default": no parameter) and the sidebar's label filter (null: the one `search` names), every other
 * parameter kept. Spelled by hand, as withThreadParam is: the filter keeps its comma (lib/labelFilter.ts),
 * which URLSearchParams' serializer would write as `%2C`.
 */
function withPaneParams(search: string, slug: string | null, artifacts: PaneArtifacts | null, labels: readonly string[] | null): string {
  const params = new URLSearchParams(search)
  params.delete(THREAD_PARAM)
  params.delete(LABELS_PARAM)
  if (artifacts !== null) params.delete(ARTIFACTS_PARAM)
  const rest = params.toString()
  const filter = labelsQuery(labels ?? labelsParam(search))
  const parts = [
    ...(slug ? [`${THREAD_PARAM}=${encodeURIComponent(slug)}`] : []),
    ...(artifacts && artifacts !== "default" ? [`${ARTIFACTS_PARAM}=${artifacts}`] : []),
    ...(filter ? [filter] : []),
    ...(rest ? [rest] : []),
  ]
  return parts.length ? `?${parts.join("&")}` : ""
}

/** The thread an address names, by its path (full screen) or its query (beside the sidebar), or null. */
function addressedThread(pathname: string, search: string): string | null {
  return parseStandaloneThreadPath(innerPath(pathname)) ?? threadParam(search)
}

/** The inner path of the questions view: the board with every open question in its pane (QuestionsFeed.tsx). */
export const QUESTIONS_PATH = "/questions"

/** The board view the store is showing, as an inner path. */
function currentViewPath(): string {
  if (store.view.startsWith("status:")) return `/status/${encodeURIComponent(store.view.slice(7))}`
  if (store.paneQuestions) return QUESTIONS_PATH
  return "/"
}

/**
 * A board view's address on THIS page. The questions view is `/project/<slug>/questions` or `/console/questions`,
 * and on the unprefixed launching project the prefixed shape once the board names its slug, as paneThreadPath
 * does, rather than an unprefixed path that addresses whichever project started the server. A status list
 * keeps the shape it always had.
 */
function boardViewHref(inner: string): string {
  const boardSlug = store.board?.projectSlug
  if (inner === QUESTIONS_PATH && basePath() === "" && boardSlug) return `${projectHref(boardSlug)}${inner}`
  return queueDestination(inner)
}

/** The questions view's address on this page, for the links that open it: with the page's label filter, which the
 *  move in place keeps (withPaneParams), so a new tab lands on the same filtered view. */
export function questionsHref(): string {
  const filter = labelsQuery(labelFilter.labels)
  return `${boardViewHref(QUESTIONS_PATH)}${filter ? `?${filter}` : ""}`
}

/** The board's own address on this page, the view the questions view switches back to, with the same label filter. */
export function boardHref(): string {
  const filter = labelsQuery(labelFilter.labels)
  return `${boardViewHref("/")}${filter ? `?${filter}` : ""}`
}

/** The thread the URL should name: the topmost thread layer, or a parked route still being settled. */
function currentThread(): string | null {
  // A parked route still IS that thread's URL. Without this the address bar would drop the parameter
  // for the frame or two before the board settles the destination, and settling it into a drawer would
  // then push a redundant history entry for a URL the user never left.
  return topThreadSlug() ?? store.routeThreadSlug
}

function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment)
  } catch {
    // A hand-edited/truncated percent escape must not throw during primeRoute() and abort the entire
    // app before React mounts. Treat malformed routes like any other unknown path: return to Queue.
    return null
  }
}

/**
 * An inner path put back in address-bar terms — with ONE correction `outerPath` cannot make.
 *
 * On an unprefixed page `outerPath("/")` is `"/"`, and since the singleton landed `/` is the
 * ALL-PROJECTS GRID, not a board. So closing the last thread drawer on the launching project — the
 * commonest navigation there is — navigated the maintainer straight to the project picker (verified
 * live, 2026-08-07). Every other project was unaffected: theirs is `/project/<slug>`, which is a board.
 *
 * The launching project has a `/project/<slug>` URL too; it simply had no way to say its own slug
 * until the board snapshot started carrying one. Use it for the queue and the ejection stops. With no
 * slug yet (a pre-restart server, or before the first board lands) this is exactly the old behaviour.
 */
export function queueDestination(inner: string, slug = store.board?.projectSlug): string {
  const outer = outerPath(inner)
  return outer === "/" && slug ? projectHref(slug) : outer
}

/**
 * The URL of a board with `slug` open on it, in the pane or a drawer. THIS page's board by default;
 * `project` names another project's.
 */
export function boardThreadHref(slug: string, project?: string): string {
  const board = project ? projectHref(project) : queueDestination("/")
  return `${board}${withThreadParam("", slug)}`
}

/**
 * The address of `slug` full screen in THIS page's pane: the thread's own path under this board's base,
 * `/project/<slug>` once the board names it on the unprefixed launching project (as queueDestination), and
 * `/console/thread/<key>` on the Console.
 */
function paneThreadPath(slug: string): string {
  const inner = `/thread/${encodeURIComponent(slug)}`
  const boardSlug = store.board?.projectSlug
  if (basePath() === "" && boardSlug) return `${projectHref(boardSlug)}${inner}`
  return outerPath(inner)
}

/**
 * The address of `slug` in THIS page's pane with its columns as `columns` has them. The sync below writes
 * the pane's address with it, and a control that changes the columns is a link to it (lib/paneHref.ts), so
 * what ⌘-click opens in a new tab is what the click would have put in the address bar.
 */
export function paneThreadHref(slug: string, columns: PaneColumns): string {
  const pathname = columns.folded ? paneThreadPath(slug) : boardViewHref(currentViewPath())
  return `${pathname}${withPaneParams(currentSearch(), columns.folded ? null : slug, columns.artifacts, labelFilter.labels)}`
}

/** URL → store: `path` is the INNER path (the board's view), `search` the query (the open thread). */
export function applyPath(path: string, search = ""): void {
  const status = path.match(/^\/status\/([^/]+)$/)
  const statusName = status ? decodeSegment(status[1]) : null
  // Everything but a status list is the queue, the questions view included: it is the board's pane.
  store.view = statusName === null ? "todos" : `status:${statusName}`
  store.paneQuestions = path === QUESTIONS_PATH
  // A thread's own path is that thread full screen; the query names one beside the sidebar.
  const fullScreen = parseStandaloneThreadPath(path)
  const slug = fullScreen ?? threadParam(search)
  // The address says how the pane lays its thread out, whenever it names one (lib/threadPane.ts). With no
  // thread there is nothing to lay out, and the choices ride along to the next thread opened.
  if (slug !== null) {
    paneProto.folded = fullScreen !== null
    paneProto.artifacts = artifactsParam(search)
  }
  if (slug === null) {
    // No thread named: Back past the last thread layer unwinds the stack (animated).
    store.routeThreadSlug = null
    store.paneSlug = null
    closeDrawersById(store.drawers.map((d) => d.id))
    return
  }
  // A child drawer writes its own address. Reading it back must not move the child
  // into the pane underneath it. Back to the pane closes the child without remounting the pane.
  if (paneEnabled()) {
    const current = topThreadSlug()
    if (current !== slug) closeDrawersById(store.drawers.map((d) => d.id))
    if (current === slug || store.paneSlug === slug) {
      store.routeThreadSlug = null
      return
    }
    store.paneSlug = null
    store.routeThreadSlug = slug
    return
  }
  // Back/forward landed on a thread: if that thread is somewhere in the stack, unwind ABOVE it and
  // we're done — the surface it asks for is already up.
  const idx = store.drawers.findIndex((d) => d.kind === "thread" && d.slug === slug && !d.closing)
  // Unwind the layers ABOVE the matched thread through their animated closers (slide-out), not an
  // instant splice — Back/forward must play the same exit animation as backdrop/Esc.
  if (idx !== -1) {
    store.routeThreadSlug = null
    closeDrawersById(store.drawers.slice(idx + 1).map((d) => d.id))
    return
  }
  // Otherwise PARK the slug: the destination depends on whether the thread is in this project, which
  // the board alone can say, and on a cold deep link no board has arrived yet. App settles it the first
  // render the board is authoritative (store.resolveRoutedThread).
  //
  // What the destination DISPLACES is already known, though, and must go now. The commonest way here
  // with a stack open is Back after a lateral move — thread A, then a link or a sidebar row to B: the
  // one-drawer policy replaced A with B, so Back to A's entry finds B still on top. Leaving B up made
  // the store→URL sync push B's URL back over A's, then resolveRoutedThread push A's over that — two
  // new entries per Back press, flipping between the threads and never reaching the board. Closing B
  // here is the same displacement opening A would do, a beat earlier, so the URL never disagrees.
  closeLayersDisplacedBy({ kind: "thread", slug })
  store.routeThreadSlug = slug
}

// Cold-load adoption is initial application state, so establish it BEFORE React's first render.
// main.tsx primes synchronously; startRouter repeats this safely (both paths are idempotent) so
// tests/non-main entry points retain the old self-contained contract.
//
// A thread parameter only PARKS its slug here — the destination needs the board (see applyPath). That is
// not a regression of the old opacity-0-phantom bug: the layer that bug produced was one animated in
// AFTER mount, whereas resolveRoutedThread still pushes `routed: true` (painted open, no animation),
// and it fires on the very render the board lands — the same render that replaces App's boot spinner
// with the board, so the thread and the page around it appear together.
export function primeRoute(path = location.pathname, search = currentSearch()): void {
  applyLocation(path, search, true)
}

// THE ADDRESS THE STORE HAS CAUGHT UP WITH: the last one applied to it, as the address bar spells it.
// The two directions are not one step. The address bar moves first (Back, Forward, a link), and the
// store follows a render later, when the route tree hands the new location to applyLocation; on the
// Console, with every project's board behind it, that render is the slowest. A store write in between
// (a board delta, a transcript arriving) ran the sync below against a store still showing the thread
// Back had just closed, read the address bar's missing `?thread=` as that thread OPENING, and pushed it
// back: Back from a thread on the All projects board reopened it a second later, on a phone and in the
// desktop's pane alike (2026-12-03; routerSettled below is the other half). So the sync writes only from an
// address the store has seen, one applied to it or one the sync wrote from it; past that it waits for
// the store to catch up, and asks again once it has.
let appliedAddress: string | null = null
// The last address the route tree itself applied (applyLocation), which the page is drawn at.
let landedAddress: string | null = null
let resync: (() => void) | null = null
// A thread whose opening REPLACES the entry the page is on rather than pushing one (`openInPlace`).
let inPlace: string | null = null

/**
 * Have the store's next opening of `slug` take over the current history entry instead of pushing its
 * own: the phone's triage loop moving from the thread it just filed to the next one (lib/mobileTriage
 * `leaveFiledThread`). The filed thread's entry becomes the next thread's, so however many threads the
 * loop runs through, the history under the open one is what it was under the first: Back, the edge
 * swipe and the header's ← all land where the loop started, in one step.
 *
 * ONE TASK LONG. The store's notification reaches the sync a microtask after the opening, so by the next
 * task it has been spent or will never be: an opening the sync skips (a drawer over a thread's own page,
 * a slug the Console sends to its project's page) would otherwise leave it armed, and a later, unrelated
 * opening of the same thread would replace the entry it should have pushed, losing a Back.
 */
export function openInPlace(slug: string): void {
  inPlace = slug
  setTimeout(() => {
    if (inPlace === slug) inPlace = null
  }, 0)
}

/**
 * The router came to rest at this address, by Back, Forward, a push or a replace. Usually the route tree
 * renders it and applies it (applyLocation), and nothing is done here. Except when it is the address the
 * page is ALREADY drawn at: react-router renders a location in a transition, so a Back pressed before
 * the thread it pops had rendered its `?thread=` folds both into one render of the address the page
 * already showed. Its path and query did not change, so the route tree applies nothing, and the store
 * (which opened the thread before the address bar named it) kept it open over a page whose address had
 * closed it. No render follows, so the store catches up here. A push or a replace to the page's own
 * address in that frame folds the same way (a link to the board on screen, like the rail's square for
 * it, clicked right after a row): left unapplied, the thread stayed open over a board whose address had
 * closed it, and the sync stayed held on the unrendered `?thread=`, so the next thread opened wrote no
 * address and Back left the board (2026-12-03, Pullfrog on colinhacks/frizz#177; mobileThreadBack.e2e).
 * The sync's own write is the address it applied, so it is left alone.
 */
export function routerSettled(pathname: string, search: string, popped = false): void {
  const address = `${pathname}${search}`
  if (address === appliedAddress || address !== landedAddress) return
  applyLocation(pathname, search, popped)
}

/**
 * URL → store, for a location the router has landed on: the address bar's own path (not the inner one)
 * and query. The route tree calls this on every change of either (routes.tsx useRouteToStore). `popped`:
 * the page arrived by a load, Back or Forward rather than a move of its own, which only the sidebar's label
 * filter reads (lib/labelFilter.ts).
 */
export function applyLocation(pathname: string, search: string, popped = false): void {
  appliedAddress = landedAddress = `${pathname}${search}`
  adoptLabelsParam(search, basePath(pathname), popped)
  applyPath(innerPath(pathname), search)
  // A store write the sync held while the address bar was ahead of the store may have nothing left to
  // notify it, so it runs once now that the two agree.
  resync?.()
}

/** This page's query, or `""` where there is no page (a node test, a stubbed location). */
function currentSearch(): string {
  return typeof location === "undefined" ? "" : (location.search ?? "")
}

/**
 * STORE → URL. The other direction now belongs to the route tree (routes.tsx `useRouteToStore`).
 *
 * `navigate` rather than `history.pushState`: with a real router the history stack is the router's,
 * and writing to it behind its back leaves react-router rendering the previous match — the drawer
 * would open with the address bar agreeing and the page not.
 *
 * Back/forward needs no popstate listener of its own. The router owns popstate and re-renders the match,
 * which drives `useRouteToStore`, which calls `applyLocation`, reached the same way every other
 * navigation reaches it. The one landing no render shows is the router's to report (routerSettled above).
 */
// The app's navigator lives in lib/navigation.ts, which imports nothing, so the store can reach it too.
export { registerNavigate, spaNavigate, type SpaNavigateOptions } from "./navigation.ts"

/**
 * Did this app push the history entry the page is on, in this session?
 *
 * react-router numbers the entries it writes (`idx` in history.state): the entry a document loaded on
 * is 0, and every push counts up from there — including a push lib/router made when a thread opened.
 * So a thread page on an entry above 0 has an entry BELOW it that is ours (the board it was opened
 * from, or whatever the app showed before), and the platform's Back returns there. On 0 it arrived by
 * a cold link — a bookmark, a notification, a pasted URL — and what sits below it, if anything, is some
 * other site.
 *
 * The phone thread header's ← asks this to behave exactly like Back: pop when there is an entry of
 * ours to pop to, and only otherwise fall back to replacing the thread's entry with the board (the
 * desktop ×'s close). Replacing it always had left TWO board entries behind every ← — the board the
 * thread was opened from, and the thread's entry rewritten to it — so the next Back did nothing.
 * The same-URL entries lib/backDismiss pushes carry the router's state over, so they read the same.
 * That includes one left behind with no sheet to own it, which made ← pop onto the very same thread; no
 * page rests on such an entry, at boot or after a pop (backDismiss `stepOffStaleLayerEntries`), so the
 * entry a page sits on is the router's own and this index stays truthful.
 */
export function appPushedCurrentEntry(state: unknown = typeof history === "undefined" ? null : history.state): boolean {
  const idx = state && typeof state === "object" ? (state as { idx?: unknown }).idx : undefined
  return typeof idx === "number" && idx > 0
}

export function startRouter(navigate: (path: string, options: { replace: boolean }) => void): () => void {
  // Boot: adopt whatever the address bar says (deep link / reload restores the state).
  primeRoute()

  const sync = () => {
    // A phone's full-screen page is NOT the board's URL to write. Valtio delivers this notification a
    // microtask late: StandaloneRoute clears the drawer stack on its first render (it moved there from
    // the fullscreen door's click handler for the view transition — see ExpandThreadLink), so by the time
    // this runs the address bar already says `/thread/<slug>` and the board shell is on its way out — and
    // without this guard the "unwind" below navigated straight back to the board (caught live,
    // 2026-08-28: a plain click on the door left the URL exactly where it was). A desktop's thread path
    // is this board's own, and is written below.
    if (threadPageIsStandalone()) return
    // Nor is the grid's (isGridAddress). A board on its way out still hears the store, and a write that lands
    // after the address bar has left it (a toast, a card's state) put the board's own address back: the
    // house's `/?home=projects` became `/project/<slug>?home=projects`. Another project's path and
    // `/console` were never exposed, since the board's destination is worked out from the address bar
    // (queueDestination). `/?thread=<slug>` is the launching project's board, and stays its to write.
    if (isGridAddress(location.pathname, currentSearch())) return
    // Nor an agent's HTML page opened from a thread, a tab that shows no board (lib/pageRoute.ts).
    if (isThreadPageAddress(location.pathname)) return
    // Nor an address the store has not caught up with yet (appliedAddress): the store is still the page
    // the address bar has left, and writing it would undo the move.
    if (appliedAddress !== null && `${location.pathname}${currentSearch()}` !== appliedAddress) return
    const thread = currentThread()
    // The pane's layout is written only where there is a pane: a drawer's address is its query alone.
    const pane = thread !== null && paneEnabled()
    const address = pane
      ? paneThreadHref(thread, paneProto)
      : `${boardViewHref(currentViewPath())}${withPaneParams(currentSearch(), thread, "default", labelFilter.labels)}`
    if (address === `${location.pathname}${currentSearch()}`) return
    // OPENING a thread pushes history — a URL naming a thread the address bar does not already name.
    // Unwinding, non-thread transitions and a rewrite that keeps the thread (the unprefixed `/?thread=x`
    // taking its `/project/<slug>` prefix once the board names it, the sidebar or the rail put away or
    // brought back) replace. So does an opening asked for in place (`openInPlace`).
    const addressed = addressedThread(location.pathname, currentSearch())
    // Revealing the pane under a sliding-out child isn't another visit to the parent.
    const unwinding = pane && thread === store.paneSlug && store.drawers.some((d) => d.kind === "thread" && d.closing && d.slug === addressed)
    const opening = thread !== null && thread !== addressed && !unwinding
    const replacing = opening && thread === inPlace
    if (opening) inPlace = null
    // The address this writes is the store's own, so the store has seen it.
    appliedAddress = address
    navigate(address, { replace: !opening || replacing })
  }
  const stopStore = subscribe(store, sync)
  const stopPane = subscribe(paneProto, sync)
  const stopLabels = subscribe(labelFilter, sync)
  resync = sync
  return () => {
    stopStore()
    stopPane()
    stopLabels()
    if (resync === sync) resync = null
  }
}
