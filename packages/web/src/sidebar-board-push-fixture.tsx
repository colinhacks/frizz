import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router"
import type { BoardSnapshot, ProjectCard, ThreadView } from "@frizz/shared"
import { ConsoleSidebar } from "./components/ConsoleSidebar.tsx"
import { Sidebar } from "./components/Sidebar.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { setConsoleGroup } from "./lib/consoleBoard.ts"
import { threadKey } from "./lib/threadKey.ts"
import { store } from "./store.ts"
import "./styles.css"

// THE DESKTOP SIDEBARS, under a board that keeps changing: the REAL project sidebar, or the REAL All projects
// sidebar in either grouping, over a board of running threads with live sub-agents, queued ones, a snoozed
// one and a pinned one. A running thread sends the board several deltas a second, and until 2026-12-18 each
// one re-rendered every row's sub-agent list, every band header, the status row, the prompt box and, on All
// projects, every project's header and running block. sidebarBoardPush.e2e.test.ts drives
// `window.__sidebarFixture` and counts renders with the dev render scan (`?scan=1`).
//
//   /sidebar-board-push-fixture.html?scan=1                               — a project's board
//   /sidebar-board-push-fixture.html?scan=1&surface=console&group=project — All projects, by project
//   /sidebar-board-push-fixture.html?scan=1&surface=console&group=status  — All projects, by status
document.documentElement.dataset.font = "sans"

const params = new URL(window.location.href).searchParams
const consoleSurface = params.get("surface") === "console"
const PROJECTS = ["alpha", "beta", "gamma"]

const base = {
  kind: "session",
  backend: "claude",
  titleAuto: false,
  permissionMode: "default",
  humanBlocked: false,
  pendingQuestion: false,
  crashed: false,
  archived: false,
  foreign: false,
  state: "open",
  status: "active",
  statusText: "",
  bgShells: [],
  watches: [],
  spawnedAt: "2026-12-01T09:00:00.000Z",
} as const

let tick = 0
const at = (seconds: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, seconds)).toISOString()
const idOf = (project: string, slug: string) => (consoleSurface ? threadKey(project, slug) : slug)
/** A running thread with one live sub-agent, so every row draws a SubAgentRows with a child in it. */
const running = (project: string, slug: string): ThreadView => ({
  ...base,
  id: idOf(project, slug),
  title: `Refactor the ${slug} module`,
  runtime: "running",
  needsYou: false,
  lastUserAt: at(0),
  lastAssistantAt: at(tick),
  lastActivityAt: at(tick),
  subAgents: [{ id: `toolu_${slug}`, label: `Audit ${slug}`, subagentType: "general-purpose", startedAt: at(0), state: "running" }],
}) as unknown as ThreadView
const queued = (project: string, slug: string): ThreadView => ({
  ...base,
  id: idOf(project, slug),
  title: `Review the ${slug} change`,
  runtime: "turn-idle",
  needsYou: true,
  plainReport: true,
  lastUserAt: at(0),
  lastAssistantAt: at(1),
  lastActivityAt: at(1),
  subAgents: [],
}) as unknown as ThreadView
const snoozed = (project: string, slug: string): ThreadView => ({
  ...queued(project, slug),
  needsYou: false,
  watches: [{ id: "tmr_1", kind: "timer", state: "armed", target: "tmr_1" }],
  waitStatus: "watching",
}) as unknown as ThreadView

/** A pinned thread at rest, so the Pinned band and its header are drawn too. */
const pinned = (project: string, slug: string): ThreadView => ({
  ...queued(project, slug),
  needsYou: false,
  pinnedAt: at(0),
}) as unknown as ThreadView

// Every project gets running threads, a queued one, a snoozed one and a pinned one; the project board shows
// alpha's alone.
const PER_PROJECT = 5
const ROWS: (() => ThreadView)[] = PROJECTS.flatMap((project) => [
  () => running(project, `${project}-upload`),
  () => running(project, `${project}-config`),
  () => queued(project, `${project}-review`),
  () => snoozed(project, `${project}-park`),
  () => pinned(project, `${project}-shelf`),
])
let threads: ThreadView[] = (consoleSurface ? ROWS : ROWS.slice(0, PER_PROJECT)).map((make) => make())

const projects = PROJECTS.map((slug, i) => ({
  id: `id-${slug}`,
  slug,
  name: slug[0]!.toUpperCase() + slug.slice(1),
  path: `/Users/me/code/${slug}`,
  lastOpenedAt: "2026-12-01T09:00:00.000Z",
  stale: false,
  iconStatus: "none",
  order: i,
}) as unknown as ProjectCard)

if (consoleSurface) {
  history.replaceState(null, "", `/console${window.location.search}`)
  setConsoleGroup(params.get("group") === "status" ? "status" : "project")
} else history.replaceState(null, "", `/project/alpha${window.location.search}`)
store.board = { projectDir: "/Users/me/code/alpha", projectSlug: "alpha", projectLabel: "acme/alpha", projectName: "alpha", threads } as BoardSnapshot
store.drawers = []

const json = (result: unknown) => new Response(JSON.stringify({ result }), { headers: { "content-type": "application/json" } })
const nativeFetch = window.fetch.bind(window)
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.origin)
  const rpc = /^\/_frizz\/(?:[\w-]+\/)?rpc\/(\w+)/.exec(url.pathname)?.[1]
  if (!rpc) return nativeFetch(input, init)
  if (rpc === "projectsList") return json(projects)
  if (rpc === "projectsRailCounts") return json(Object.fromEntries(projects.map((p) => [p.id, { queued: 1, running: 2, asks: 0 }])))
  if (rpc === "dispatchPreferencesGet") return json({ backend: "claude", claude: { permissionMode: "auto" }, codex: { permissionMode: "default" } })
  if (rpc === "codexModels" || rpc === "acpAgents") return json([])
  if (rpc === "settingsGet") return json({ permissionMode: "bypassPermissions", notifications: true })
  return json(null)
}

declare global {
  interface Window {
    __sidebarFixture: { delta(): void; start(): void }
  }
}
window.__sidebarFixture = {
  /** What a running thread's next record does: the same thread, a new object, a new array. No count moves. */
  delta() {
    tick++
    threads = threads.map((t, i) => (i === 0 ? running("alpha", "alpha-upload") : t))
    store.board = { ...store.board!, threads } as BoardSnapshot
  },
  /** A thread starts in beta: its block and the Running count move. */
  start() {
    threads = [...threads, running("beta", `beta-new-${threads.length}`)]
    store.board = { ...store.board!, threads } as BoardSnapshot
  },
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })}>
    <TooltipProvider>
      <MemoryRouter initialEntries={[consoleSurface ? "/console" : "/project/alpha"]}>
        <div className="relative min-h-screen bg-bg text-fg text-sm">
          <div className="flex min-h-screen justify-center gap-[clamp(28px,3.4vw,52px)] px-5">
            {consoleSurface ? <ConsoleSidebar /> : <Sidebar />}
            <main id="workpane" className="w-[720px] max-w-[62vw] min-w-0 py-5" />
          </div>
        </div>
      </MemoryRouter>
    </TooltipProvider>
  </QueryClientProvider>,
)
