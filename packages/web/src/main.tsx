import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "./app.css"
// DiffBlock imports this sheet too, and it is in the lazy thread-surfaces chunk (components/lazySurfaces):
// imported here as well, the sheet stays in the entry's CSS, where it always was, for the classes it
// styles outside that chunk (ImageFrame's `frizz-image-frame`, the tool rows).
import "./lib/diff/diff.css"
import { RootErrorBoundary } from "./components/ErrorBoundary.tsx"
import { RouterProvider } from "react-router"
import { router } from "./routes.tsx"
import { connectSync, connectSyncOnceSettled } from "./api/socket.ts"
import { startSharedDraftSync } from "./api/sharedDraftSync.ts"
import { isUnreachableRpcError } from "./api/rpc.ts"
import { initConsoleFeed } from "./api/consoleFeed.ts"
import { initTranscriptLive } from "./api/transcript-live.ts"
import { initSupervisorStatus } from "./api/supervisorStatus.ts"
import { installSignOutListener } from "./api/signOut.ts"
import { openNotified } from "./api/board-stream.ts"
import { startParking } from "./lib/parking.ts"
import { adoptNotifications } from "./lib/notifications.ts"
import { initFont } from "./lib/font.ts"
import { initCodeWrap } from "./lib/codeWrap.ts"
import { initTheme } from "./lib/theme.ts"
import { initThemePreset } from "./lib/themePreset.ts"
import { installExternalLinkInterceptor } from "./lib/external-links.ts"
import { installLocalFileLinkInterceptor } from "./lib/local-file-links.ts"
import { installCodeCopyInterceptor } from "./lib/copy-code.ts"
import { installCodeTabInterceptor } from "./lib/switch-code-tab.ts"
import { installCodeExpandInterceptor } from "./lib/expand-code.ts"
import { installDisclosureInterceptor } from "./lib/toggle-disclosure.ts"
import { installThreadLinkInterceptor } from "./lib/thread-links.ts"
import { isGridAddress, primeRoute, threadParam } from "./lib/router.ts"
import { loadThreadSurfaces } from "./components/lazySurfaces.tsx"
import { watchForStaleBundle } from "./lib/staleBundle.ts"
import { warmTranscript } from "./hooks.ts"
import { adoptBootMark } from "./components/Skeleton.tsx"
import { store } from "./store.ts"
import { stepOffStaleLayerEntries } from "./lib/backDismiss.ts"
import { skipMotionAfterSwipeBack } from "./lib/swipedBack.ts"
import { innerPath, isConsolePath, projectSlug } from "./lib/base-path.ts"
import { projectScopedQueryKeyHash } from "./lib/queryKeyScope.ts"
import { boundTranscriptCache } from "./lib/transcriptCacheBound.ts"
import { isThreadPageAddress } from "./lib/pageRoute.ts"
import { parseStandaloneThreadPath, threadPageIsStandalone } from "./lib/standaloneThreadRoute.ts"

// The entry module ran, so the boot watchdog in index.html stands down: a chunk that fails to load from
// here on is retried where it is loaded (lib/lazyModule.ts), not by reloading the page under the reader.
if (typeof window !== "undefined") {
  ;(window as { frizzBooted?: boolean }).frizzBooted = true
  try {
    sessionStorage.removeItem("frizz-boot-retry")
  } catch {
    // Storage refused: the next failed boot backs off from where this one left it.
  }
}

const settingsFixture = typeof window !== "undefined" && window.location.pathname.endsWith("/settings-formatting-fixture.html")
// innerPath, not location.pathname: under a project prefix the deep link is `/project/nub/thread/x/full`.
const standaloneThreadSlug = typeof window !== "undefined" ? parseStandaloneThreadPath(innerPath()) : null
// A desktop's thread path is the board, full screen (routes.tsx BoardRoute); only a phone's is the page.
const standalonePage = typeof window !== "undefined" && threadPageIsStandalone()

// A reload with a phone sheet up restores the sheet's same-URL history entry with no sheet to own it.
// Step off it before anything pushes, so the page sits on the router's own entry (see lib/backDismiss).
if (!settingsFixture) stepOffStaleLayerEntries()
skipMotionAfterSwipeBack()

if (!settingsFixture && !standalonePage) {
  // Adopt a cold/deep URL before React takes its first store snapshot — still SYNCHRONOUS, and still
  // before the first render, which is the whole point: it is what makes a deep-linked drawer painted
  // open on the first frame instead of animating in afterwards. The router resolves the same path a
  // beat later and `useRouteToStore` re-applies it, which is idempotent.
  primeRoute()
}

// A document the browser took from its cache without asking (Safari restoring its tabs, a back/forward
// load) can be a build the server no longer serves, so it asks before it reaches for a chunk that is gone,
// and again whenever a chunk fails to load.
if (!settingsFixture) watchForStaleBundle()

// A page whose first paint is a thread — a full-screen page, a `?thread=` link, a drawer the route just
// primed — needs the thread-surfaces chunk now, beside the board read; every other page fetches it once
// its board has painted (components/lazySurfaces.tsx).
if (!settingsFixture && (standaloneThreadSlug || isThreadPageAddress(location.pathname) || threadParam(location.search) !== null || store.drawers.length > 0 || store.paneSlug)) {
  void loadThreadSurfaces()
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // A read the board never answered (lib isUnreachableRpcError: the relay or the network, not the
      // board refusing) is asked again on a short backoff, and when the page comes back into view: a board's
      // connection drops and is back within seconds, and one such failure left the phone's Console on
      // "Loading…", and the prompt box on "Profile unavailable", until a reload. Every other failure is
      // the board's answer, and is shown at once as before.
      retry: (failures, error) => failures < 4 && isUnreachableRpcError(error),
      retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 15_000),
      refetchOnWindowFocus: (query) => query.state.status === "error" && isUnreachableRpcError(query.state.error),
      // Every cache entry is scoped to the project the page is showing — see lib/queryKeyScope.ts.
      // This is a client-level default rather than 19 hand-prefixed key shapes precisely so that the
      // twentieth is scoped too, without its author knowing this problem exists.
      queryKeyHashFn: projectScopedQueryKeyHash,
    },
  },
})

// One multiplexed /ws (board + transcript push + notify); falls back to SSE + polling if /ws is
// unavailable (a pre-restart server). The socket writes transcript pushes into this queryClient's cache.
if (!settingsFixture) {
  initTheme()
  initThemePreset()
  if (isGridAddress(location.pathname, location.search)) connectSyncOnceSettled(queryClient)
  else connectSync(queryClient)
  startSharedDraftSync()
  // The Console's feed writes its projects' transcript pushes into the same cache (api/consoleFeed.ts).
  initConsoleFeed(queryClient)
  // Observer-driven transcript liveness: any mounted surface observing ["transcript", slug] is kept
  // fresh centrally (socket subscription within budget, activity-edge refetch beyond) — components
  // never manage subscriptions themselves.
  initTranscriptLive(queryClient)
  // The ONE listener for the control-action wake event, so an accepted restart costs one status read
  // rather than one per surface reading the supervisor — see api/supervisorStatus.ts.
  initSupervisorStatus(queryClient)
  installSignOutListener()
  // Long hidden, the tab gives its memory back and waits on a tiny page (lib/parking.ts). And the
  // notifications the last document of this tab left on screen answer their clicks here.
  startParking()
  adoptNotifications(openNotified)
  // The transcripts no surface shows are held to the few most recently seen (lib/transcriptCacheBound.ts).
  boundTranscriptCache(queryClient)
  initFont()
  initCodeWrap()
  installExternalLinkInterceptor()
  installLocalFileLinkInterceptor(queryClient)
  installCodeCopyInterceptor()
  installCodeTabInterceptor()
  installCodeExpandInterceptor()
  installDisclosureInterceptor()
  installThreadLinkInterceptor()
}

// A PAGE WHOSE FIRST PAINT IS A THREAD asks for that thread's transcript now, beside the board read and the
// thread-surfaces chunk, rather than once both have landed and the thread view has mounted on them. The
// transcript is the slowest of a thread's parts and was the last one asked for, so a cold open waited for the
// board, then for the transcript, one read after the other; its placeholders now stand only as long as the
// slower of the two (ThreadSkeleton.tsx). The view's own query finds the read in the cache, or on its way.
// A slug the board turns out not to have costs one read that nothing observes. Not on the launching
// project's unprefixed address (`/?thread=x`, `/thread/x`): the router gives it its `/project/<slug>`
// prefix once the board names it (lib/router.ts), and the view reads under that project's key, so a read
// warmed under the unprefixed one was a second request (Pullfrog on colinhacks/frizz#235).
if (!settingsFixture && (projectSlug() !== undefined || isConsolePath())) {
  const firstThread = standaloneThreadSlug ?? store.routeThreadSlug ?? store.paneSlug ?? threadParam(location.search)
  if (firstThread !== null) void warmTranscript(queryClient, firstThread)
}

// No StrictMode: it double-mounts effects, which would open each live socket twice in dev.
if (!settingsFixture) {
  // The placeholder index.html drew on a phone, which the first one React draws takes over in place.
  adoptBootMark()
  createRoot(document.getElementById("root")!).render(
    <QueryClientProvider client={queryClient}>
      {/* The last-resort catch. App wraps its own surfaces far more finely (sidebar / queue / each
          drawer), so anything reaching this one broke above all of them — a throw in App's own body,
          or in the standalone thread page. It still renders a page with the error ON it, which is
          the whole difference between a bad render and the blank window this replaced. */}
      <RootErrorBoundary>
        <RouterProvider router={router} />
      </RootErrorBoundary>
    </QueryClientProvider>,
  )
}
