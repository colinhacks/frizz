import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router"
import type { BoardSnapshot, ThreadView } from "@frizz/shared"
import { SubAgentRows, ThreadRow } from "./components/Sidebar.tsx"
import { SidebarRowHovercards } from "./components/SidebarRowHovercards.tsx"
import { Toaster } from "./components/Toaster.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { store } from "./store.ts"
import "./styles.css"

// THE SIDEBAR'S HOVER CARD over every row that stands for a thread: ordinary rows, a row with something before
// its status mark (All projects' square), and the child threads drawn under their parent, one per state the
// sidebar draws. sidebarHoverCard.e2e.test.ts points a real mouse at them.
document.documentElement.dataset.font = "sans"

const minsAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()

const base = {
  kind: "session",
  backend: "claude",
  model: "opus",
  effort: "xhigh",
  runningModelLabel: "Opus 4.6",
  runtime: "turn-idle",
  status: "active",
  titleAuto: false,
  needsYou: false,
  humanBlocked: false,
  pendingAsk: false,
  pendingQuestion: false,
  crashed: false,
  archived: false,
  foreign: false,
  state: "open",
  subAgents: [],
  bgShells: [],
  watches: [],
  questions: [],
  dependsOn: [],
  spawnedAt: minsAgo(95),
  lastUserAt: minsAgo(12),
  lastAssistantAt: minsAgo(4),
  lastActivityAt: minsAgo(0),
  context: { tokens: 210_000, window: 500_000 },
}
const thread = (fields: Record<string, unknown>) => ({ ...base, ...fields }) as unknown as ThreadView

const PARENT = "ship-the-port"
const parent = thread({
  id: PARENT,
  title: "Ship the port",
  runtime: "running",
  subAgents: [{ id: "op-1", label: "Reading the old driver", state: "running", startedAt: minsAgo(3) }],
})
const child = (id: string, title: string, fields: Record<string, unknown>) => thread({ id, title, parentSlug: PARENT, ...fields })
const children = [
  child("child-running", "Fix the CI matrix", { runtime: "running", liveTool: { name: "Bash", desc: "Running the focused tests" } }),
  child("child-long", "Port the connection pool to the new driver and keep its retry behavior", { runtime: "running" }),
  child("child-waiting", "Land the docs PR", {
    waitStatus: "watching",
    lastFence: { kind: "awaiting", hints: [{ kind: "pr", value: "acme/app#391" }] },
  }),
  child("child-asking", "Approve the push", { runtime: "perm-prompt", needsYou: true }),
  child("child-crashed", "Port the tests", { runtime: "exited", crashed: true }),
]
const others = [
  thread({ id: "first", title: "Persist the settings store", needsYou: true }),
  thread({ id: "second", title: "Fix the cache collision in the resolver", needsYou: true }),
  thread({ id: "third", title: "Rename the export flag", needsYou: true }),
]
/** Below the list, near the window's foot, so its card is lifted to stay on screen. */
const labeled = thread({ id: "labeled", title: "Cache the board's labels", needsYou: true, labels: ["bug", "performance", "release blocker"] })
/** Enough that the list scrolls. */
const more = Array.from({ length: 12 }, (_, i) => thread({ id: `more-${i}`, title: `Port the driver, part ${i + 1}`, runtime: "running" }))

store.board = {
  projectDir: "/fixture",
  threads: [parent, ...children, ...others, ...more, labeled],
  labels: labeled.labels!.map((name) => ({ name, count: 1 })),
} as unknown as BoardSnapshot

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
// Labels are an experiment, off until the machine's settings switch them on.
queryClient.setQueryData(["settingsGet"], { threadLabels: true })

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <MemoryRouter>
        <main className="min-h-screen bg-bg pl-16 pt-10 text-fg">
          <aside className="w-[320px]">
            <div data-sidebar-rail className="max-h-[440px] overflow-y-auto overflow-x-hidden">
              {others.map((t) => <ThreadRow key={t.id} t={t} restedAge leading={t.id === "third" ? <span className="mt-0.5 size-4 shrink-0 rounded bg-hover-strong" /> : undefined} />)}
              <ThreadRow t={parent} />
              <SubAgentRows parent={parent.id} subAgents={parent.subAgents} />
              {more.map((t) => <ThreadRow key={t.id} t={t} />)}
            </div>
            <div data-sidebar-rail className="mt-24">
              <ThreadRow t={labeled} restedAge />
            </div>
          </aside>
        </main>
      </MemoryRouter>
      <SidebarRowHovercards />
      <Toaster />
    </TooltipProvider>
  </QueryClientProvider>,
)
