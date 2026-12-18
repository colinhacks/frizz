import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router"
import type { BoardSnapshot, ProjectCard, ThreadView } from "@frizz/shared"
import { ProjectRail } from "./components/ProjectRail.tsx"
import { DrawerStack } from "./components/DrawerStack.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { store } from "./store.ts"
import "./styles.css"

// THE PAGE CHROME EVERY THREAD PAGE MOUNTS, under a board that keeps changing: the REAL project rail (mounted
// on a phone too, hidden) and the REAL drawer stack, with no drawer open. A running thread sends the board
// several deltas a second, and until 2026-12-18 each one re-rendered every rail square with its tooltip and
// the whole stack, which is what made typing lag with many threads running. railBoardPush.e2e.test.ts
// drives `window.__railFixture` and counts renders with the dev render scan (`?scan=1`).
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
store.board = { threads } as BoardSnapshot

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchInterval: false } } })
queryClient.setQueryData(["projectsList"], projects)
queryClient.setQueryData(["projectsRailCounts"], Object.fromEntries(projects.map((p) => [p.id, { queued: 0, running: 0, asks: 0 }])))

declare global {
  interface Window {
    __railFixture: { delta(): void; start(): void }
  }
}
window.__railFixture = {
  /** What a running thread's next record does: the same thread, a new object, a new array. Counts unchanged. */
  delta() {
    tick++
    threads = threads.map((t, i) => (i === 0 ? running(t.id) : t))
    store.board = { threads } as BoardSnapshot
  },
  /** A thread starts: the project's running count moves. */
  start() {
    threads = [...threads, running(`n${threads.length}`)]
    store.board = { threads } as BoardSnapshot
  },
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <MemoryRouter initialEntries={["/project/p0/thread/a"]}>
      <TooltipProvider>
        <ProjectRail />
        <DrawerStack />
      </TooltipProvider>
    </MemoryRouter>
  </QueryClientProvider>,
)
