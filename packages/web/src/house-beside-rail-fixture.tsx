import { createRoot } from "react-dom/client"
import { MemoryRouter } from "react-router"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ProjectCard, ThreadView } from "@frizz/shared"
import "./styles.css"

// FIXTURE — THE STATUS ROW'S HOUSE BESIDE THE PROJECT SIDEBAR, with invented projects and threads.
//
// The real project sidebar (ProjectRail), its show/hide knob, the real status row, prompt box and thread rows,
// laid out as RootLayout lays them out (routes.tsx), against a stubbed server. The sidebar's "Projects" row and
// the status row's house are the same link to the grid; while the sidebar shows the row draws none, and hidden
// the house comes back (StatusRow.tsx). The knob works: click it to flip between the two.
//
//   nubx vite --port 5962 --strictPort   (from packages/web), then
//   http://localhost:5962/house-beside-rail-fixture.html?page=console|board&rail=shown|hidden

document.documentElement.dataset.font = "sans"
document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") === "light" ? "light" : "dark"

const params = new URLSearchParams(location.search)
const onConsole = params.get("page") === "console"
const railHidden = params.get("rail") === "hidden"

const project = (slug: string, extra: Partial<ProjectCard> = {}) =>
  ({ id: `id-${slug}`, slug, name: slug, path: `/Users/sample/code/${slug}`, lastOpenedAt: "2026-12-01T00:00:00.000Z", stale: false, iconStatus: "none", ...extra }) as unknown as ProjectCard
const projects = [
  project("home", { name: "Home", path: "/Users/sample", builtin: "home" } as Partial<ProjectCard>),
  project("acme-web"),
  project("billing-api"),
  project("docs-site"),
  project("mobile-app"),
  project("design-system"),
  project("data-pipeline"),
]
const queued: Record<string, number> = { "id-acme-web": 3, "id-billing-api": 1, "id-mobile-app": 2 }

const nativeFetch = window.fetch.bind(window)
window.fetch = async (input, init) => {
  const requestUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  const url = new URL(requestUrl, window.location.href)
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })
  if (url.pathname.endsWith("/_frizz/control/status")) return json({ protocol: 1, state: "ready", updateRestart: true })
  if (url.pathname.endsWith("/_frizz/rpc/runtimeDownloadChips")) return json({ result: [] })
  if (url.pathname.endsWith("/_frizz/rpc/quota")) return json({ result: {} })
  if (url.pathname.endsWith("/_frizz/rpc/authStatus")) return json({ result: { claude: "authed", codex: "authed", emails: {} } })
  if (url.pathname.endsWith("/_frizz/rpc/settingsGet")) return json({ result: {} })
  if (url.pathname.endsWith("/_frizz/rpc/dispatchPreferencesGet")) return json({ result: { backend: "claude", claude: { model: "opus", effort: "high" } } })
  if (url.pathname.endsWith("/_frizz/rpc/projectsList")) return json({ result: projects })
  if (url.pathname.endsWith("/_frizz/rpc/projectsRailCounts")) return json({ result: Object.fromEntries(projects.map((p) => [p.id, { queued: queued[p.id] ?? 0, running: 0 }])) })
  if (url.pathname.endsWith("/_frizz/rpc/githubStatus")) return json({ result: { inRepo: true, authed: true } })
  if (url.pathname.endsWith("/_frizz/rpc/codexModels") || url.pathname.endsWith("/_frizz/rpc/claudeModels") || url.pathname.endsWith("/_frizz/rpc/acpAgents")) return json({ result: [] })
  if (url.pathname.endsWith("/_frizz/rpc/mcpStatus")) return json({ result: { backend: "claude", servers: [] } })
  if (url.pathname.includes("/_frizz/")) return json({ result: null })
  return nativeFetch(input, init)
}

const { StatusRow } = await import("./components/StatusRow.tsx")
const { useConsoleDispatchTarget } = await import("./components/ConsoleProjectChip.tsx")
const { DispatchForm } = await import("./components/NewThreadModal.tsx")
const { TooltipProvider } = await import("./components/Tooltip.tsx")
const { ProjectRail, ProjectRailEdgeToggle, railInsetClass } = await import("./components/ProjectRail.tsx")
const { SectionHeader, ThreadRow } = await import("./components/Sidebar.tsx")
const { useProjectRailAddress, useProjectRailStyle, useProjectRailVisible } = await import("./lib/projectRail.ts")
const { pickConsoleDispatchProject } = await import("./lib/consoleDispatchProject.ts")
const { store } = await import("./store.ts")

store.board = { projectName: "acme-web", projectLabel: "sample/acme-web", githubRepo: "sample/acme-web", projectSlug: "acme-web", threads: [] } as never
pickConsoleDispatchProject("acme-web")

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const base = {
  kind: "session", backend: "claude", model: "opus", titleAuto: false, humanBlocked: false, pendingAsk: false, pendingQuestion: false,
  archived: false, foreign: false, state: "open", status: "active", crashed: false, subAgents: [], agents: [], bgShells: [], dependsOn: [],
  externalDeps: [], errors: [], warnings: [], spawnedAt: ago(600),
}
const waiting = (id: string, title: string, min: number) =>
  ({ ...base, id: `acme-web~${id}`, title, runtime: "turn-idle", needsYou: true, questions: [], lastAssistantAt: ago(min), lastActivityAt: ago(min) }) as unknown as ThreadView
const queue = [
  waiting("t1", "Add a dark mode toggle to the settings page", 4),
  waiting("t2", "Fix the flaky checkout test on CI", 38),
  waiting("t3", "Draft release notes for version 2.4", 130),
]

function ConsoleBox() {
  const { chip } = useConsoleDispatchTarget()
  return <DispatchForm projectPicker={chip} pendingCard={false} />
}

function Layout() {
  useProjectRailAddress()
  const railOn = useProjectRailVisible()
  const railStyle = useProjectRailStyle()
  return (
    <TooltipProvider>
      {railOn ? <ProjectRail /> : <ProjectRailEdgeToggle />}
      <div data-page-root="" className={railOn ? railInsetClass(railStyle) : undefined}>
        <aside className="w-[489px] px-4 py-3">
          <StatusRow onConsole={onConsole} />
          {onConsole ? <ConsoleBox /> : <DispatchForm pendingCard={false} />}
          <div className="mt-5">
            <SectionHeader label="Queue" count={queue.length} />
            {queue.map((t) => <ThreadRow key={t.id} t={t} restedAge />)}
          </div>
        </aside>
      </div>
    </TooltipProvider>
  )
}

const entry = `${onConsole ? "/console" : "/project/acme-web"}${railHidden ? "?projects=hidden" : ""}`
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <MemoryRouter initialEntries={[entry]}>
      <main className="min-h-screen bg-bg text-fg">
        <Layout />
      </main>
    </MemoryRouter>
  </QueryClientProvider>,
)
