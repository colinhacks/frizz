import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { useEffect } from "react"
import { createRoot } from "react-dom/client"
import { prWatchExpiredWakeMessage, runWatchWakeMessage, type BoardSnapshot, type GithubRunStatus, type ThreadView as ThreadViewModel, type ThreadWatchView } from "@frizz/shared"
import { AwaitingWaitTable } from "./components/AwaitingBackgroundCard.tsx"
import { BackgroundOpsStrip } from "./components/ChatView.tsx"
import { FrizzWake } from "./components/FrizzWake.tsx"
import { QueueOpsSummary } from "./components/QueueOpsSummary.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { store } from "./store.ts"
import "./styles.css"

// Browser QA for a WATCHED WORKFLOW RUN (`frizzctl watch-run`, 2026-11-27), in every state its row has,
// on each surface that draws one:
//   - the count over the prompt box, and the ⤷ rows in its panel (BackgroundOpsStrip);
//   - the resting card's wait table, which the full-screen rail also draws (GithubWatchRow);
//   - the chat's hairlines for a run wake (FrizzWake).
// `?theme=light` for the light theme. The app renders in sans, so the fixture does too.

const params = new URLSearchParams(location.search)
document.documentElement.dataset.font = "sans"
document.documentElement.dataset.theme = params.get("theme") === "light" ? "light" : "dark"

const SLUG = "run-watch-demo"
const polledAt = new Date(Date.now() - 20_000).toISOString()
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const run = (over: Partial<GithubRunStatus>): GithubRunStatus => ({
  status: "in_progress", workflow: "CI", runNumber: 41, attempt: 1, head: "3f9e2c1aa0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5",
  jobs: 46, done: 41, failing: [], held: [], polledAt, ...over,
})
const watch = (id: string, target: string, reading: GithubRunStatus | undefined, minutes: number, workflow?: string): ThreadWatchView => ({
  id: `github:${SLUG}:run:${id}`, kind: "github", subject: "run", target, state: "armed", createdAt: ago(minutes),
  ...(reading ? { run: reading } : {}), ...(workflow ? { workflow } : {}),
})

const watches: ThreadWatchView[] = [
  watch("1", "acme/app/actions/runs/901", run({ url: "https://github.com/acme/app/actions/runs/901" }), 12),
  watch("2", "reylosql/reylo/actions/runs/45656829814", run({ status: "waiting", workflow: "Release on npm", runNumber: 20, attempt: 2, jobs: 48, done: 47, held: ["npm"] }), 64),
  watch("3", "acme/app/actions/runs/903", run({ status: "completed", conclusion: "failure", workflow: "Rust", runNumber: 118, done: 46, failing: ["crates"] }), 31),
  watch("4", "acme/app/actions/runs/904", run({ status: "completed", conclusion: "success", workflow: "Test Linux", runNumber: 7302, done: 46 }), 88),
  watch("5", "acme/app@3f9e2c1", undefined, 4, "test.yml"),
]

const thread = {
  id: SLUG, title: "Run watch", status: "active", kind: "session", foreign: false, backend: "claude", permissionMode: "default",
  runtime: "turn-idle", archived: false, state: "open", subAgents: [], bgShells: [], pendingQuestion: false, needsYou: true,
  lastActivityAt: polledAt, watches,
} as unknown as ThreadViewModel

store.board = { projectDir: "/fixture/frizz", threads: [thread] } as BoardSnapshot

window.fetch = async () => new Response(JSON.stringify({ result: null }), { headers: { "content-type": "application/json" } })

const base = { target: "acme/app/actions/runs/901", owner: "acme", repo: "app", runId: 901, watchId: "rnw_demo", workflow: "CI", runNumber: 41 }
const wakes = [
  runWatchWakeMessage({ ...base, target: "reylosql/reylo/actions/runs/45656829814", owner: "reylosql", repo: "reylo", runId: 45656829814, workflow: "Release on npm", runNumber: 20, holds: [{ environment: "npm", environmentId: 24971536236, reviewers: ["colinhacks"], canApprove: true }] }),
  runWatchWakeMessage({ ...base, jobsFailed: { jobs: [{ id: 12, name: "crates", conclusion: "failure", step: "Run cargo test" }], running: 5 } }),
  runWatchWakeMessage({ ...base, end: { conclusion: "success", jobs: [], total: 46 } }),
  // A PR watcher's hairline in the same chrome, the control the run hairlines are measured against.
  ...(params.get("control") === "1" ? [prWatchExpiredWakeMessage("acme/app#391", "pull")] : []),
]

// `?ink=1` tags each row's mark-and-name pair for ink-align.mjs (optical-spacing), which cannot tell a
// row's mark from its siblings by itself: the wait table's rows, and each hairline's octocat and label.
function useInkTags() {
  useEffect(() => {
    if (params.get("ink") !== "1") return
    const id = setTimeout(() => {
      document.querySelectorAll("[data-wait-row]").forEach((row, i) => row.setAttribute("data-ink", `row ${i}`))
      document.querySelectorAll("[data-wake-divider]").forEach((row, i) => row.setAttribute("data-ink", `divider ${i}`))
    }, 300)
    return () => clearTimeout(id)
  }, [])
}

function Fixture() {
  useInkTags()
  return (
    <main className="mx-auto flex w-[680px] max-w-full flex-col gap-8 bg-bg py-8 text-sm text-fg">
      <section data-fixture="count" className="px-4">
        <QueueOpsSummary thread={thread} only={["run"]} />
      </section>
      <section data-fixture="panel" className="mx-4 w-[420px] rounded-lg border border-border bg-elevated py-1">
        <BackgroundOpsStrip slug={SLUG} includeAgents={false} only="run" className="" density="panel" />
      </section>
      <section data-fixture="table" className="mx-4 w-[520px]">
        <AwaitingWaitTable thread={thread} divider={false} />
      </section>
      <section data-fixture="wakes" className="flex flex-col gap-3 px-4">
        {(params.get("reverse") === "1" ? [...wakes].reverse() : wakes).map((text, i) => <FrizzWake key={i} text={text} at={ago(i + 1)} />)}
      </section>
    </main>
  )
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient()}>
    <TooltipProvider>
      <Fixture />
    </TooltipProvider>
  </QueryClientProvider>,
)
