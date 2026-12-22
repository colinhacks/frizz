import { Suspense, lazy, useState, type ComponentType, type ReactNode } from "react"
import { useSnapshot } from "valtio"
import { store } from "../store.ts"
import { prefs } from "../lib/prefs.ts"
import { useIsMobile } from "../lib/mobile.ts"
import { FULL_THREAD_COLUMN_CLASS, layoutVars, THREAD_WIDTH_PX } from "../lib/fullLayout.ts"
import { exitFullscreen } from "./CollapseThreadLink.tsx"
import { ChangelogSkeleton } from "./SheetSkeleton.tsx"
import { QuestionsFeedSkeleton, ThreadSkeleton } from "./ThreadSkeleton.tsx"
import { lazyModule } from "../lib/lazyModule.ts"
import type { ChangelogNav } from "../lib/changelogNav.ts"

// THE THREAD'S SURFACES LOAD AFTER THE BOARD, not with it.
//
// A board's first paint is its sidebar and an empty pane ("N threads are waiting on you"): no transcript.
// The transcript renderer (ChatView and everything only it reaches: the message renderers, the
// interaction and question cards, the tool rows, the diff view) was a third of the entry chunk, and on a
// cold visit the browser downloaded, parsed and evaluated it before it drew a single row (measured on a
// copy of the maintainer's boards, 2026-11-10; the report is in the thread that made this). So it is one
// chunk of its own (threadSurfaces.ts), reached only through the components below:
//
//   · it is FETCHED as soon as the board has painted, while the browser is idle (App.tsx), so by the
//     time a human opens a thread it is loaded, and the component renders it directly — no Suspense, no
//     fallback, the same commit it always drew in;
//   · a page whose first paint IS a thread — a `?thread=` link, a full-screen page — fetches it at boot
//     (main.tsx), beside the board read rather than after it;
//   · only a thread opened before the chunk lands draws a fallback, and it is the loading state that
//     surface already draws while its thread resolves: the thread's placeholders (ThreadSkeleton.tsx),
//     which the next wait on that surface takes over from without starting again.
//
// Which branch a mount takes is decided ONCE per mount. Swapping a Suspense-wrapped lazy element for the
// resolved component on a later render would be a different element type at the same position, and would
// remount the thread under the reader.

type Surfaces = typeof import("./threadSurfaces.ts")

let loaded: Surfaces | undefined
// A FAILED LOAD IS NOT KEPT (lib/lazyModule.ts). The chunk reaches a phone through the relay, where one
// request can fail and the next succeed, and a kept rejection showed "Importing a module script failed"
// on every thread opened until a reload, with "Try again" throwing the same error again.
const loadChunk = lazyModule(() => import("./threadSurfaces.ts"))

/** Fetch and evaluate the chunk; one request however often it is asked, and another once one fails. */
export function loadThreadSurfaces(): Promise<Surfaces> {
  return loadChunk().then((m) => (loaded = m))
}

/** Whether the chunk is in. Exported for its test. */
export function threadSurfacesLoaded(): boolean {
  return loaded !== undefined
}

let preloadScheduled = false
/** Fetch the chunk once the browser is idle — called when the board has painted. */
export function preloadThreadSurfaces(): void {
  if (preloadScheduled || loaded) return
  preloadScheduled = true
  const run = () => void loadThreadSurfaces().catch(() => {})
  if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 2000 })
  else setTimeout(run, 200)
}

function lazySurface<K extends keyof Surfaces>(name: K, fallback: (props: Record<string, unknown>) => ReactNode): Surfaces[K] {
  type Props = Record<string, unknown>
  const load = () => lazy(async () => ({ default: (await loadThreadSurfaces())[name] as unknown as ComponentType<Props> }))
  function Surface(props: Props) {
    const [ready] = useState(() => loaded !== undefined)
    // One per mount, not one per module: React.lazy keeps a rejection for good, so a module-level one
    // that failed once failed every mount after it, and an error boundary's retry remounted into it.
    const [Lazy] = useState(load)
    if (ready) {
      const Component = loaded![name] as unknown as ComponentType<Props>
      return <Component {...props} />
    }
    return <Suspense fallback={fallback(props)}><Lazy {...props} /></Suspense>
  }
  Surface.displayName = `Lazy(${String(name)})`
  return Surface as unknown as Surfaces[K]
}

/** What the full-screen thread page draws while its chunk is on its way: the thread's placeholders in the
 *  page's own column (StandaloneThreadPage), at its width and in its place beside the rail's, so the route's
 *  and the transcript's waits take over from it where it stands. The rail is not drawn until its thread is. */
function StandalonePageSkeleton({ slug }: { slug: string }) {
  const phone = useIsMobile()
  const threadPx = THREAD_WIDTH_PX[useSnapshot(prefs).threadWidth]
  return (
    <div className="h-dvh overflow-clip bg-bg">
      <div className="flex h-full w-full justify-center split:justify-start" style={layoutVars(threadPx)}>
        <div className="hidden w-[var(--full-gutter)] shrink-0 split:block" aria-hidden="true" />
        <div className={FULL_THREAD_COLUMN_CLASS}>
          <ThreadSkeleton onClose={phone ? () => exitFullscreen(slug) : undefined} />
        </div>
        <div className="hidden w-[var(--full-pane)] shrink-0 split:block" aria-hidden="true" />
      </div>
    </div>
  )
}

// A thread's view while its chunk is on its way: its placeholders, with the drawer's or the phone's way out
// drawn for real (ThreadSkeleton.tsx).
export const ThreadView = lazySurface("ThreadView", (props) => <ThreadSkeleton onClose={props.onClose as (() => void) | undefined} />)
// The sheets are overlays: until the chunk is in, nothing is drawn, and the sheet opens when it lands.
export const SubAgentSheet = lazySurface("SubAgentSheet", () => null)
export const ThreadDrawer = lazySurface("ThreadDrawer", () => null)
export const BackgroundShellSheet = lazySurface("BackgroundShellSheet", () => null)
export const MonitorSheet = lazySurface("MonitorSheet", () => null)
export const TimerSheet = lazySurface("TimerSheet", () => null)
// The rail beside an open thread in the pane: it stands beside the thread, so it arrives with it.
export const SidePane = lazySurface("SidePane", () => null)
// The full-screen page. main.tsx fetches the chunk at boot on its URL, so this is drawn only while the
// chunk is still on its way.
export const StandaloneThreadPage = lazySurface("StandaloneThreadPage", (props) => <StandalonePageSkeleton slug={props.slug as string} />)
// An agent's HTML page, framed to be commented on: main.tsx fetches the chunk at boot on its address, and
// until it is in there is nothing of the page to draw a shape for.
export const PageFeedbackPage = lazySurface("PageFeedbackPage", () => null)
// A local Markdown file's reader, and the phone's ⋯ sheet: overlays, like the sheets above.
export const MarkdownDrawer = lazySurface("MarkdownDrawer", () => null)
export const ChangelogDrawer = lazySurface("ChangelogDrawer", () => null)
// The same list inside the phone Settings sheet, as a page of it: until the chunk is in, the list's own
// placeholder under its real package switch, where the view's wait for its rows takes over from it.
export const ChangelogView = lazySurface("ChangelogView", (props) => <ChangelogSkeleton nav={props.nav as ChangelogNav} />)
export const ThreadActionsSheet = lazySurface("ThreadActionsSheet", () => null)
// Ask aside's answer over the prompt box (ThreadComposerBox), and a phone's sheet of it: nothing is drawn
// until the panel lands.
export const AsideAnswer = lazySurface("AsideAnswer", () => null)
export const AsideSheet = lazySurface("AsideSheet", () => null)

// The questions view's feed (ThreadPane.tsx QuestionsPane draws its header for real): until the chunk is in,
// the shapes of its first cards where they will land.
export const QuestionsFeed = lazySurface("QuestionsFeed", (props) => <QuestionsFeedSkeleton phone={props.phone === true} />)

const LazyLightboxHost = lazySurface("LightboxHost", () => null)
/** The image viewer's host (PageHosts): nothing at all until a picture is opened, then the viewer, from
 *  the chunk. Mounted per opening, so once the chunk is in it draws in the click's own commit. */
export function LightboxHost() {
  const { lightbox } = useSnapshot(store)
  return lightbox ? <LazyLightboxHost /> : null
}
