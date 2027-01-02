import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router"
import type { BoardSnapshot, ProjectCard, ThreadView } from "@frizz/shared"
import { ConsoleSidebar } from "./components/ConsoleSidebar.tsx"
import { Sidebar } from "./components/Sidebar.tsx"
import { PaneLayout } from "./components/ThreadPane.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { SUPERVISOR_STATUS_KEY } from "./api/supervisorStatus.ts"
import { setConsoleGroup } from "./lib/consoleBoard.ts"
import { threadKey } from "./lib/threadKey.ts"
import { store } from "./store.ts"
import "./styles.css"

// THE DESKTOP SIDEBARS, under a board that keeps changing: the REAL project sidebar, or the REAL All projects
// sidebar in either grouping, over a board of running threads with live sub-agents, queued ones, a snoozed
// one and a pinned one. A running thread sends the board several deltas a second, and until 2026-12-18 each
// one re-rendered every row's sub-agent list, every band header, the status row, the prompt box and, on All
// projects, every project's header and running block. sidebarBoardPush.e2e.test.ts drives
// `window.__sidebarFixture` and counts renders with the dev render scan (`?scan=1`). The sidebar stands in the
// real pane layout, as the app draws it, so the pane beside it is counted too.
//
//   /sidebar-board-push-fixture.html?scan=1                               — a project's board
//   /sidebar-board-push-fixture.html?scan=1&surface=console&group=project — All projects, by project
//   /sidebar-board-push-fixture.html?scan=1&surface=console&group=status  — All projects, by status
//   &pane=questions                                                       — the Questions view in the pane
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
store.paneQuestions = params.get("pane") === "questions"

const json = (result: unknown) => new Response(JSON.stringify({ result }), { headers: { "content-type": "application/json" } })
const nativeFetch = window.fetch.bind(window)
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.origin)
  if (url.pathname === "/_frizz/control/status") return new Response(JSON.stringify({ protocol: 1, state: "ready", updateRestart: false }), { headers: { "content-type": "application/json" } })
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
    __sidebarFixture: { delta(): void; retitle(): void; rest(): void; subagent(): void; start(): void; poll(): void }
  }
}
/** Thread `i` with `fields` changed and every other field the same object, as a patched delta leaves it. */
function patch(i: number, fields: Partial<ThreadView> | Record<string, unknown>) {
  threads = threads.map((t, j) => (j === i ? ({ ...t, ...fields } as ThreadView) : t))
  store.board = { ...store.board!, threads } as BoardSnapshot
}
window.__sidebarFixture = {
  /** What a running thread's next record does (measured on a stack: these five fields, and nothing else). */
  delta() {
    tick++
    patch(0, { lastActivityAt: at(tick), lastAssistantAt: at(tick), liveTool: { name: "Bash", desc: `step ${tick}` }, lastAssistant: `Step ${tick}`, lastAssistantLine: `Step ${tick}` })
  },
  /** The running thread is renamed: its row draws the title. */
  retitle() {
    patch(0, { title: `Refactor the upload module, take ${++tick}` })
  },
  /** The queued thread rests again later: its row draws the rest time. */
  rest() {
    patch(2, { lastAssistantAt: new Date(Date.now() - 60_000 * ++tick).toISOString(), lastActivityAt: new Date().toISOString() })
  },
  /** The running thread starts a second sub-agent. */
  subagent() {
    const t = threads[0]!
    patch(0, { subAgents: [...t.subAgents, { id: `toolu_more_${++tick}`, label: "Audit more", subagentType: "general-purpose", startedAt: at(0), state: "running" }] })
  },
  /** The launcher answers its status poll again, with the same state. The page asks every 8s. */
  poll() {
    void queryClient.refetchQueries({ queryKey: SUPERVISOR_STATUS_KEY })
  },
  /** A thread starts in beta: its block and the Running count move. */
  start() {
    threads = [...threads, running("beta", `beta-new-${threads.length}`)]
    store.board = { ...store.board!, threads } as BoardSnapshot
  },
}

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <MemoryRouter initialEntries={[consoleSurface ? "/console" : "/project/alpha"]}>
        <div className="relative h-dvh overflow-clip bg-bg text-fg text-sm">
          <PaneLayout sidebar={consoleSurface ? <ConsoleSidebar /> : <Sidebar />} />
        </div>
      </MemoryRouter>
    </TooltipProvider>
  </QueryClientProvider>,
)
