import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, Route, Routes } from "react-router"
import type { BoardSnapshot, ProjectCard, ThreadView } from "@frizz/shared"
import { MobileBoard } from "./components/MobileBoard.tsx"
import { ConsoleSidebar } from "./components/ConsoleSidebar.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { plainArray, plainThreads, store, threadsWithDelta } from "./store.ts"
import { threadKey } from "./lib/threadKey.ts"
import { setConsoleGroup } from "./lib/consoleBoard.ts"
import { noteBoardKeyframe } from "./lib/doneHistory.ts"
import { prefs } from "./lib/prefs.ts"
import "./styles.css"

// THE PHONE'S TWO LISTS, under a board that keeps changing: the REAL phone board, on a project's address
// (`?scope=project`, the default) or on All projects' (`?scope=console`), whose rows name their project, and
// on its two other views: a status list (`?view=status`, the address `/status/active`) or the questions feed
// (`?view=questions`). The Done tab holds three threads and the foot of an older page it has not read. A
// running thread sends the board several deltas a second, and until 2026-12-18 each one re-rendered every
// row of the open list. phoneBoardPush.e2e.test.ts drives `window.__phoneFixture` and counts renders with
// the dev render scan (`?scan=1`). `&done=600` puts that many threads in Done, for phoneLongList.e2e.test.ts. `&surface=desktop` draws the desktop's All projects list (ConsoleSidebar)
// over the same board instead, with `&group=status` for the view whose every row wears its project's square.
//
//   http://localhost:5907/phone-board-push-fixture.html?scan=1&scope=console
//   http://localhost:5907/phone-board-push-fixture.html?scan=1&scope=console&surface=desktop&group=status
document.documentElement.dataset.font = "sans"

const params = new URLSearchParams(location.search)
const console_ = params.get("scope") === "console"
const desktop = console_ && params.get("surface") === "desktop"
// Picked here, not read off the address: the grouping reads it once as its module loads, before the
// address below names the Console.
if (desktop && params.get("group") === "status") setConsoleGroup("status")
const PROJECTS = 3
const projects: ProjectCard[] = Array.from({ length: PROJECTS }, (_, i) => ({
  id: `project-${i}`,
  slug: `p${i}`,
  name: `Project ${i}`,
  path: `/Users/me/code/p${i}`,
  lastOpenedAt: "2026-12-01T09:00:00.000Z",
  stale: false,
  iconStatus: "none",
}) as ProjectCard)

// The board's address, read off `location` as well as the router (lib/base-path.ts isConsolePath).
const path = console_ ? "/console" : "/project/p0"
history.replaceState(null, "", `${path}${location.search}`)

const base = {
  kind: "session",
  backend: "claude",
  status: "active",
  hasPlan: false,
  mechanism: null,
  humanBlocked: false,
  ready: false,
  dependsOn: [],
  externalDeps: [],
  agents: [],
  errors: [],
  warnings: [],
  unread: false,
  archived: false,
  subAgents: [],
  bgShells: [],
  watches: [],
  pendingQuestion: false,
  questions: [],
  titleAuto: false,
  pendingAsk: false,
  foreign: false,
  state: "open",
  crashed: false,
  spawnedAt: "2026-12-01T09:00:00.000Z",
} as const

// On All projects a thread is named by its project and its slug (lib/threadKey.ts), as the merged board
// names it.
const key = (slug: string, i: number) => (console_ ? threadKey(projects[i % PROJECTS]!.slug, slug) : slug)
let tick = 0
const stamp = () => new Date(Date.UTC(2026, 11, 1, 10, 0, tick)).toISOString()
const running = (id: string, title = `Running ${id}`): ThreadView =>
  ({ ...base, id, title, runtime: "running", needsYou: false, lastAssistantAt: stamp() }) as unknown as ThreadView
const rested = (id: string, title = `Waiting ${id}`): ThreadView =>
  ({ ...base, id, title, runtime: "turn-idle", needsYou: true, lastAssistantAt: "2026-12-01T09:30:00.000Z" }) as unknown as ThreadView

const ids = {
  running: ["r0", "r1", "r2", "r3"].map(key),
  queued: ["q0", "q1", "q2", "q3", "q4"].map(key),
  // A pin, so the Queue tab draws the Pinned shelf, and with it the Pinned and Queue heads.
  pinned: ["pin0"].map(key),
  done: Array.from({ length: Number(params.get("done") ?? 3) }, (_, i) => key(`d${i}`, i)),
}
// Two of the queued threads ask a question each, for the questions feed.
const asking = new Set(ids.queued.slice(0, 2))
const asked = (id: string) =>
  asking.has(id) ? { questions: [{ id: `ask-${id}`, askedAt: "2026-12-01T09:30:00.000Z", spec: { question: `Which way for ${id}?`, kind: "question" } }] } : {}
const initial = [
  ...ids.running.map((id) => running(id)),
  ...ids.queued.map((id) => ({ ...rested(id), ...asked(id) })),
  ...ids.pinned.map((id) => ({ ...rested(id, `Pinned ${id}`), pinnedAt: "2026-12-01T09:00:00.000Z" })),
  // Every other one ended on words, so the list holds rows of both heights: with a second line and without.
  ...ids.done.map((id, i) => ({ ...rested(id, `Done ${id}`), ...(i % 2 ? { lastAssistantLine: `Finished ${id}, with every check green and a note on what is left to do, ending in last-${id}` } : {}), needsYou: false, state: "archived", archivedAt: "2026-12-01T09:40:00.000Z" })),
] as ThreadView[]
store.board = {
  projectSlug: console_ ? undefined : "p0",
  projectDir: console_ ? "" : "/Users/me/code/p0",
  projectName: console_ ? "All projects" : "Project 0",
  errors: [],
  warnings: [],
  threads: plainArray(plainThreads(initial)),
} as unknown as BoardSnapshot

// The board's window of Done stopped short of older threads, so the Done tab draws its foot (MobileBoard
// DoneMore). Its read of the next page fails against a fixture vite, once, and the foot then offers to try
// again: a foot that holds still, which is what a delta must leave alone.
noteBoardKeyframe("", { olderDone: { before: { at: Date.UTC(2026, 0, 1), id: "older" }, count: 40 }, doneCount: 43 } as unknown as BoardSnapshot)
// `&landing=1` opens the page on a thread's address, which the board places as soon as it has drawn.
if (params.has("landing")) {
  store.routeThreadSlug = ids.queued[0]!
  setTimeout(() => { store.routeThreadSlug = null }, 100)
}
// `&questions=switch` draws the Threads | Questions switch over the Queue, as Settings' experiment does.
if (params.get("questions") === "switch") prefs.questionsRow = true
if (params.get("view") === "status") store.view = "status:active"
if (params.get("view") === "questions") store.paneQuestions = true

/** One delta, as the server sends it: the upserted threads replace their slots in a new array. */
function push(upserts: ThreadView[]): void {
  const board = store.board!
  board.threads = threadsWithDelta(board.threads as ThreadView[], plainThreads(upserts), [])
}
const find = (id: string) => (store.board!.threads as ThreadView[]).find((t) => t.id === id)!

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchInterval: false } } })
queryClient.setQueryData(["projectsList"], projects)
queryClient.setQueryData(["projectsRailCounts"], Object.fromEntries(projects.map((p) => [p.id, { queued: 0, running: 0, asks: 0 }])))

declare global {
  interface Window {
    __phoneFixture: {
      ids: typeof ids
      /** What a running thread's next record does: the same thread, a new object, its counts unchanged. */
      delta(id: string): void
      /** A thread's title moves: its row must show it. */
      rename(id: string, title: string): void
      /** A thread starts: the Running count moves. */
      start(): void
      /** The rail counts' poll, as its interval runs it: a read that a fixture vite answers with an error. */
      poll(): Promise<void>
      /** A thread is marked done: the Done list grows by a row. */
      finish(id: string): void
    }
  }
}
let started = 0
window.__phoneFixture = {
  ids,
  delta(id) {
    tick++
    const t = find(id)
    push([{ ...t, lastAssistantAt: t.runtime === "running" ? stamp() : t.lastAssistantAt }])
  },
  rename(id, title) {
    push([{ ...find(id), title }])
  },
  start() {
    push([running(key(`n${started++}`, started))])
  },
  async poll() {
    await queryClient.refetchQueries({ queryKey: ["projectsRailCounts"] })
  },
  finish(id) {
    push([{ ...find(id), runtime: "turn-idle", needsYou: false, state: "archived", archivedAt: "2026-12-01T09:50:00.000Z" }])
  },
}

// `data-page-root` is what a pinned page lifts to hold the reader's place (lib/pageScrollLock), as routes.tsx marks it.
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <MemoryRouter initialEntries={[path]}>
      <TooltipProvider>
        <div data-page-root>
        <Routes>
          <Route path="/project/:slug" element={<MobileBoard />} />
          <Route path="/console" element={desktop ? <div className="w-[360px] text-sm"><ConsoleSidebar /></div> : <MobileBoard />} />
        </Routes>
        </div>
      </TooltipProvider>
    </MemoryRouter>
  </QueryClientProvider>,
)
