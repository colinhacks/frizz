import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, useNavigate } from "react-router"
import type { BoardSnapshot, ProjectCard, ThreadView } from "@frizz/shared"
import { ProjectRail } from "./components/ProjectRail.tsx"
import { DrawerStack } from "./components/DrawerStack.tsx"
import { Sidebar } from "./components/Sidebar.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { store } from "./store.ts"
import { useProjectRailOnPage } from "./lib/projectRail.ts"
import "./styles.css"

// THE PAGE CHROME EVERY THREAD PAGE MOUNTS, under a board that keeps changing: the REAL project rail (mounted
// on a phone too, hidden), the REAL drawer stack with no drawer open, and the REAL sidebar, whose status row
// and prompt box ride its top. A running thread sends the board several deltas a second, and until
// 2026-12-18 each one re-rendered every rail square with its tooltip, the whole stack, the status row with
// its project menu and the prompt box, which is what made typing lag with many threads running.
// railBoardPush.e2e.test.ts drives `window.__railFixture` and counts renders with the dev render scan
// (`?scan=1`). At a phone's width the rail is hidden here as on every phone page (ProjectRail.tsx `phone:hidden`),
// and under 800px as on a desktop (`max-columns:hidden`); widening the window past 800px draws it again.
//
//   http://localhost:5907/rail-board-push-fixture.html?scan=1
document.documentElement.dataset.font = "sans"

const PROJECTS = 12
const projects: ProjectCard[] = Array.from({ length: PROJECTS }, (_, i) => ({
  id: `project-${i}`,
  slug: `p${i}`,
  name: `Project ${i}`,
  path: `/Users/me/code/p${i}`,
  lastOpenedAt: "2026-12-01T09:00:00.000Z",
  stale: false,
  iconStatus: "none",
}) as ProjectCard)

const base = {
  kind: "session",
  backend: "claude",
  titleAuto: false,
  humanBlocked: false,
  pendingAsk: false,
  pendingQuestion: false,
  archived: false,
  foreign: false,
  state: "open",
  status: "active",
  crashed: false,
  needsYou: false,
  subAgents: [],
  bgShells: [],
  spawnedAt: "2026-12-01T09:00:00.000Z",
} as const

let tick = 0
const running = (id: string): ThreadView => ({ ...base, id, title: `Running ${id}`, runtime: "running", lastAssistantAt: new Date(Date.UTC(2026, 11, 1, 10, 0, tick)).toISOString() }) as unknown as ThreadView
let threads: ThreadView[] = ["a", "b", "c"].map(running)
// Named, so the status row draws its project crumb and menu rather than the placeholder.
const boardOf = (threads: ThreadView[]) => ({ threads, projectSlug: "p0", projectName: "Project 0", projectLabel: "Project 0" }) as BoardSnapshot
store.board = boardOf(threads)

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchInterval: false } } })
queryClient.setQueryData(["projectsList"], projects)
queryClient.setQueryData(["projectsRailCounts"], Object.fromEntries(projects.map((p) => [p.id, { queued: 0, running: 0, asks: 0 }])))

declare global {
  interface Window {
    __railFixture: { delta(): void; start(): void; rest(): void; clear(): void; load(): void; go?(path: string): void }
  }
}
window.__railFixture = {
  /** What a running thread's next record does: the same thread, a new object, a new array. Counts unchanged. */
  delta() {
    tick++
    threads = threads.map((t, i) => (i === 0 ? running(t.id) : t))
    store.board = boardOf(threads)
  },
  /** A thread starts: the project's running count moves. */
  start() {
    threads = [...threads, running(`n${threads.length}`)]
    store.board = boardOf(threads)
  },
  /** The last running thread (never the one `delta` moves) finishes its turn and waits on the human: the project's queue badge moves. */
  rest() {
    const at = threads.findLastIndex((t) => t.runtime === "running")
    threads = threads.map((t, i) => (i === at ? { ...t, runtime: "turn-idle", needsYou: true } as ThreadView : t))
    store.board = boardOf(threads)
  },
  /** The board goes, as it does while a project switch or a reconnect waits for the next one. */
  clear() {
    store.board = null
  },
  /** …and arrives, with the threads as they are now. */
  load() {
    store.board = boardOf(threads)
  },
}

/** `go(path)` moves the router, as a click on a link does: the grid (`?at=/`) hides the rail on any width. */
function Navigator() {
  const navigate = useNavigate()
  window.__railFixture.go = (path) => navigate(path)
  return null
}

/** The rail as RootLayout (routes.tsx) mounts it: always, in a wrapper the route hides. */
function RailHost() {
  return (
    <div className={useProjectRailOnPage() ? "contents" : "hidden"}>
      <ProjectRail />
    </div>
  )
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <MemoryRouter initialEntries={[new URLSearchParams(location.search).get("at") ?? "/project/p0/thread/a"]}>
      <TooltipProvider>
        <Navigator />
        <RailHost />
        <div className="ml-[57px] w-[360px]">
          <Sidebar />
        </div>
        <DrawerStack />
      </TooltipProvider>
    </MemoryRouter>
  </QueryClientProvider>,
)
