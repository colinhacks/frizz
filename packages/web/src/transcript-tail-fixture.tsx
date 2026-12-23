import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createRoot } from "react-dom/client"
import { MemoryRouter } from "react-router"
import type { BoardDelta, BoardSnapshot, SocketServerMsg, ThreadView as ThreadViewModel, TranscriptMessage } from "@frizz/shared"
import { ThreadView } from "./components/ChatView.tsx"
import { DrawerStack } from "./components/DrawerStack.tsx"
import { PaneLayout } from "./components/ThreadPane.tsx"
import { StandaloneThreadPage } from "./components/StandaloneThreadPage.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { writeTranscriptPush } from "./api/transcript-push.ts"
import { TranscriptTails, cachedMessages } from "./api/wirePatch.ts"
import { applyDelta, setBoard, store, threadSnapshotBySlug } from "./store.ts"
import "./styles.css"

// A RUNNING THREAD'S TRANSCRIPT, CHANGING UNDER THE READER: the real thread view (ThreadView, as the
// drawer and the full-screen page mount it, through the shell every surface shares) over a worker that
// narrates a step, runs a tool call and narrates the next, as the scripted worker does. Each change reaches
// the page as the socket delivers it: a `transcript-tail` frame, parsed from JSON, spliced onto the window
// held (api/wirePatch.ts) and written to the query cache (api/transcript-push.ts), exactly as api/socket.ts
// does. threadTranscriptRenders.e2e.test.ts drives `window.__tailFixture` and counts renders with the dev
// render scan (`?scan=1`).
//
// `?surface=drawer` mounts the thread as a phone opens it, in its drawer (DrawerStack → ThreadSheet),
// `?surface=pane` as a desktop board does, in its pane (PaneLayout → PaneThread), and `?surface=page` as its
// own full-screen page (StandaloneThreadPage, with the side rail beside it from the split width up); with
// none it is the bare ThreadView. Every host re-renders on every board delta to the thread, as on a live board.
//
// `?ops=1` gives the thread work running beside it, so the rows that list it are drawn: sub-agents and
// background shells (running, and one of each settled, which carries a ×), a child thread, a watched pull
// request, a monitor and a timer, with an answered aside and two checkouts' changes on its side rail. Each
// delta then moves that work on as well, in what no row draws. threadSideRailRenders.e2e.test.ts counts what
// those rows render on board deltas.
//
//   http://localhost:5907/transcript-tail-fixture.html?scan=1
document.documentElement.dataset.font = "sans"

const SLUG = "tail-fixture"
const START = Date.UTC(2026, 11, 1, 9, 0, 0)
const at = (s: number) => new Date(START + s * 1000).toISOString()

let step = 0
let clock = 0
const narration = (n: number): TranscriptMessage => {
  const text = `Step ${n}. Reading the upload module and the retry helper it calls before changing how a failed chunk is retried.`
  return { sourceId: `s${n}`, role: "assistant", text, tools: [], parts: [{ kind: "text", text }], at: at(clock++) } as TranscriptMessage
}
const call = (n: number, status: "running" | "completed"): TranscriptMessage => {
  const tool = { name: "Bash", detail: "sleep 3", command: "sleep 3", desc: `Running step ${n}`, status, ...(status === "completed" ? { durationMs: 2500 } : {}) }
  return { sourceId: `c${n}`, role: "assistant", text: "", tools: [tool], parts: [{ kind: "tools", tools: [tool] }], at: at(clock++) } as TranscriptMessage
}

// The window as it opens: the human's ask, eleven finished steps, a twelfth whose words and first call came
// in one message and whose next two calls came on their own (drawn as one run, coalesced: a new object on
// every change, lib/toolActivity coalesceToolActivityMessages), and the words that begin the next.
let window_: TranscriptMessage[] = [
  { sourceId: "u0", role: "user", text: "Refactor the upload module so a failed chunk is retried with backoff.", tools: [], parts: [], at: at(clock++) } as TranscriptMessage,
]
for (step = 1; step <= 11; step++) window_.push(narration(step), call(step, "completed"))
{
  const words = narration(step)
  const first = call(step, "completed")
  window_.push({ ...words, tools: first.tools, parts: [...words.parts!, ...first.parts!] } as TranscriptMessage, { ...call(step, "completed"), sourceId: "c12a" } as TranscriptMessage, { ...call(step, "completed"), sourceId: "c12b" } as TranscriptMessage)
}
// Then the worker asked a fenced question and the human answered it: the answer is paired with the question
// (pairAllAnswers), a list rebuilt and shared by position, like the ones below. The answer is the human's
// word after the question the worker left standing (STANDING, below), which puts that question's card in
// place rather than at the tail.
{
  const ask = "```question\nHow many tries before a chunk gives up?\n- A. Three\n- B. Five\n```"
  window_.push(
    { sourceId: "q12", role: "assistant", text: ask, tools: [], parts: [{ kind: "text", text: ask }], at: new Date(START + 26_600).toISOString() } as TranscriptMessage,
    { sourceId: "u1", role: "user", text: "Answers:\n1. A. Three", tools: [], parts: [], at: new Date(START + 26_800).toISOString() } as TranscriptMessage,
  )
}
step++
window_.push(narration(step))
// THE WINDOW IS FULL: as on a thread past the server's 300 messages, each new message pushes one off the
// head, so every message moves one place up on every change.
const CAP = window_.length

// A question the worker asked after the twelfth step's calls and left standing while it works on: its card
// stands in place under that run, since the human has spoken after it, and every message since stands
// under the question (ThreadSurface shadowedByMessage). Both are lists shared by position, so a change that
// slides the window hands each message the list its neighbor had, and the in-place row a list built afresh.
const STANDING = {
  id: "qst_0001aaaa",
  askedAt: new Date(START + 26_500).toISOString(),
  spec: { kind: "question", question: "Should a failed chunk retry with backoff, or give up after one try?", options: [{ label: "Back off" }, { label: "Give up" }] },
}

const OPS = new URLSearchParams(location.search).has("ops")
const ago = (s: number) => new Date(START - s * 1000).toISOString()
const subAgents = OPS
  ? [
      ...Array.from({ length: 6 }, (_, i) => ({ id: `toolu_agent${i}`, label: `Audit part ${i + 1} of the upload module`, subagentType: "general-purpose", startedAt: ago(600 + i * 60), state: "running", depth: 1, activity: "Read", toolUses: 3 })),
      { id: "toolu_agent_done", label: "Map the retry helper's callers", subagentType: "general-purpose", startedAt: ago(3600), state: "stale", depth: 1 },
    ]
  : []
const bgShells = OPS
  ? [
      ...Array.from({ length: 4 }, (_, i) => ({ id: `toolu_shell${i}`, taskId: `bsh${i}`, label: `npm run test -- shard ${i + 1}`, startedAt: ago(300 + i * 30), state: "running" })),
      { id: "toolu_shell_done", taskId: "bshdone", label: "vite dev --port 5173", startedAt: ago(7200), state: "stale" },
    ]
  : []
const watches = OPS
  ? [
      { id: "github:tail:octocat/acme#12", kind: "github", target: "octocat/acme#12", state: "armed", createdAt: ago(900), github: { checks: "pending", running: 2, passed: 5, failed: 0, failing: [], merge: "blocked", state: "open", polledAt: ago(30) } },
      { id: "command:tail:1", kind: "command", target: "cmw_tail1", state: "armed", createdAt: ago(800), command: { command: "curl -sf https://example.com/health", every: "1m", runs: 4 } },
      { id: "timer:tail:1", kind: "timer", target: "tmr_tail1", state: "armed", createdAt: ago(700), timer: { fireAt: new Date(START + 40 * 60_000).toISOString(), prompt: "Check whether the shards finished" } },
    ]
  : []

// `?rest=1` puts the thread at rest on those waits, its fence naming its shells, so the resting card's table
// draws their rows (AwaitingBackgroundCard), and drops the standing question, which would hold the tail.
const REST = OPS && new URLSearchParams(location.search).has("rest")
const resting = REST
  ? {
      runtime: "turn-idle",
      awaitingBackground: true,
      needsYou: true,
      wakesOnItsOwn: true,
      lastFence: { kind: "awaiting", body: "", hints: bgShells.filter((shell) => shell.state === "running").map((shell) => ({ kind: "shell", value: shell.taskId })) },
      // The rows the server makes of a standing fence's shells (board.fenceWatchViews).
      watches: [...watches, ...bgShells.filter((shell) => shell.state === "running").map((shell) => ({ id: `shell:${SLUG}:${shell.taskId}`, kind: "shell", target: shell.taskId, state: "armed", createdAt: shell.startedAt }))],
    }
  : {}

const thread = {
  id: SLUG,
  title: "Refactor the upload module",
  titleAuto: false,
  state: "open",
  status: "active",
  runtime: "running",
  sessionId: "sid-tail-fixture",
  unread: false,
  archived: false,
  hasPlan: false,
  pendingQuestion: false,
  kind: "session",
  foreign: false,
  backend: "claude",
  permissionMode: "default",
  subAgents,
  bgShells,
  watches,
  questions: REST ? [] : [STANDING],
  spawnedAt: at(0),
  ...resting,
} as unknown as ThreadViewModel

// Through the door the board stream uses, so the fixture's deltas (`touch`) apply as a live board's do.
// With `?ops=1`, a child thread it started, working: a row of the board of its own, drawn under this one.
const CHILD = "tail-fixture-child"
const child = OPS
  ? ({
      id: CHILD, parentSlug: SLUG, title: "Check the retry docs", titleAuto: false, state: "open", status: "active", runtime: "running",
      sessionId: "sid-tail-fixture-child", unread: false, archived: false, hasPlan: false, pendingQuestion: false, kind: "session",
      foreign: false, backend: "claude", permissionMode: "default", subAgents: [], bgShells: [], watches: [], questions: [],
      spawnedAt: ago(1200), lastUserAt: ago(1200),
    } as unknown as ThreadViewModel)
  : undefined

setBoard({ projectDir: "/Users/me/code/acme", threads: child ? [thread, child] : [thread] } as unknown as BoardSnapshot)
// The transcript comes down the socket, as on a live page: no interval poll stands beside it.
store.socketTranscripts = true

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
// The window as the socket's first frame left it.
const tails = new TranscriptTails()
const wire = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const first = wire(window_)
tails.whole(SLUG, first)
writeTranscriptPush(queryClient, SLUG, { t: "transcript", slug: SLUG, messages: first })
tails.adopt(SLUG, cachedMessages(queryClient, SLUG))

// With `?ops=1`, the file groups the side rail lists: two checkouts the thread registered, each folding on its
// own. Carried in the transcript's cache entry (transcript pushes leave them as they are), and what a read of
// the groups returns.
const ROOT = "/Users/me/code/acme/.frizz/worktrees"
const FILES = {
  editedFiles: [],
  worktreeChanges: OPS
    ? ["retry-backoff", "retry-docs"].map((name) => ({ root: `${ROOT}/${name}`, base: "main", files: [{ path: `${ROOT}/${name}/src/upload.ts`, status: "modified", added: 12, removed: 3 }] }))
    : [],
}
if (OPS) queryClient.setQueryData(["transcript", SLUG], (prev: object | undefined) => prev && { ...prev, ...FILES })
// …and an aside the human asked, answered.
const ASIDES = OPS ? [{ id: "asd_tail1", question: "Why does a failed chunk retry at all?", at: ago(60), status: "done", answer: "Because the upload service drops a chunk under load, and a second try usually lands.", steps: [] }] : []

/** One frame, handled as api/socket.ts handles `transcript-tail`: the window's first `keepEnd` messages stay,
 *  less what the cap drops off the head, and `sent` follows them (a message sent again, changed, or a new one). */
function frame(keepEnd: number, sent: TranscriptMessage[]): void {
  const drop = Math.max(0, keepEnd + sent.length - CAP)
  const msg = wire({ t: "transcript-tail", slug: SLUG, from: window_.length, drop, keep: keepEnd - drop, messages: sent } as Extract<SocketServerMsg, { t: "transcript-tail" }>)
  window_ = window_.slice(drop, keepEnd).concat(sent)
  const messages = tails.tail(msg)
  if (!messages) throw new Error("the fixture's tail did not splice onto the window held")
  writeTranscriptPush(queryClient, SLUG, { t: "transcript", slug: SLUG, messages })
  tails.adopt(SLUG, cachedMessages(queryClient, SLUG))
}

type ThreadPatch = Partial<ThreadViewModel> | ((thread: ThreadViewModel) => Partial<ThreadViewModel>)
declare global {
  interface Window {
    __tailFixture: { narrate(): void; stream(): void; call(): void; finish(): void; touch(patch?: ThreadPatch): void; messages(): number }
  }
}
window.__tailFixture = {
  /** The worker says what it does next: one new message at the tail. */
  narrate() {
    step++
    frame(window_.length, [narration(step)])
  },
  /** The line it is saying grows: the last message is sent again, longer. */
  stream() {
    const last = window_[window_.length - 1]!
    const text = `${last.text} And then the next part of it.`
    frame(window_.length - 1, [{ ...last, text, parts: [{ kind: "text", text }] } as TranscriptMessage])
  },
  /** …and makes the call: one new message, running. */
  call() {
    frame(window_.length, [call(step, "running")])
  },
  /** The call's result lands: the last message is sent again, completed. */
  finish() {
    const last = window_[window_.length - 1]!
    frame(window_.length - 1, [{ ...call(step, "completed"), at: last.at } as TranscriptMessage])
    clock--
  },
  /** A board delta to this thread that changes nothing its surface draws, as a running turn sends several a
   *  second: the thread arrives again as a new object, every list in it new, with its last line and its
   *  activity time moved on. `patch` changes the thread's fields besides, and they stay changed: an object, or
   *  a function of the thread as the board holds it. */
  touch(patch = {}) {
    const now = threadSnapshotBySlug(SLUG)!
    const patched = { ...now, ...(typeof patch === "function" ? patch(now) : patch) }
    // The work it lists moves on too, in what no row draws: each sub-agent's activity and count of calls, each
    // shell's last output, and the child thread's last line and activity time.
    const moved = OPS
      ? {
          subAgents: patched.subAgents.map((agent) => ({ ...agent, lastActivityAt: at(clock), toolUses: (agent.toolUses ?? 0) + 1 })),
          bgShells: patched.bgShells.map((shell) => ({ ...shell, lastActivityAt: at(clock) })),
        }
      : {}
    const upsert = wire({ ...patched, ...moved, lastActivityAt: at(clock), lastAssistantLine: `Step ${step}, line ${clock}` })
    const kid = OPS ? threadSnapshotBySlug(CHILD) : undefined
    const upserts = kid ? [upsert, wire({ ...kid, lastActivityAt: at(clock), lastAssistantLine: `Child line ${clock}` })] : [upsert]
    clock++
    if (!applyDelta({ type: "board-delta", seq: ++seq, upserts, removed: [] } as unknown as BoardDelta)) throw new Error("the fixture's delta did not apply")
  },
  messages: () => window_.length,
}
let seq = 1

window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : ((input as Request).url ?? input.toString()), location.origin)
  if (url.pathname.startsWith("/_frizz/rpc/")) {
    // Every call, by its method, for a test to count (`window.__rpcCalls`).
    ;((window as unknown as { __rpcCalls?: string[] }).__rpcCalls ??= []).push(url.pathname.slice("/_frizz/rpc/".length))
    // A shell's line count is read once and holds (`running: false` stops its poll), so a render a panel of
    // shells takes is a board delta's or nothing's.
    const ids = url.pathname.endsWith("/backgroundShellActivity") ? (JSON.parse(String(init?.body ?? "{}")) as { ids?: string[] }).ids ?? [] : []
    const result = url.pathname.endsWith("/threadSettledQuestions") ? { questions: [] }
      : url.pathname.endsWith("/threadAsides") ? { asides: ASIDES }
      : url.pathname.endsWith("/threadFiles") ? FILES
      : url.pathname.endsWith("/backgroundShellActivity") ? { shells: ids.map((id) => ({ id, running: false, lines: 42 })) }
      : {}
    return new Response(JSON.stringify({ result }), { headers: { "content-type": "application/json" } })
  }
  return new Response("", { status: 404 })
}

const surface = new URLSearchParams(location.search).get("surface")
if (surface === "drawer") store.drawers = [{ id: 1, kind: "thread", slug: SLUG, routed: true }]
if (surface === "pane") store.paneSlug = SLUG
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    {surface === "page" ? (
      // The page's own frame and providers, as routes.tsx mounts it.
      <StandaloneThreadPage slug={SLUG} />
    ) : (
      <TooltipProvider>
        <div className="relative h-screen bg-bg text-fg text-sm">
          {surface === "drawer" ? (
            <DrawerStack />
          ) : surface === "pane" ? (
            // The pane's column controls are links, which read the page's address.
            <MemoryRouter>
              <div className="flex h-screen">
                <PaneLayout sidebar={<aside className="w-full" />} />
              </div>
            </MemoryRouter>
          ) : (
            <div className="mx-auto flex h-screen w-[760px] max-w-full flex-col border-x border-border">
              <ThreadView slug={SLUG} />
            </div>
          )}
        </div>
      </TooltipProvider>
    )}
  </QueryClientProvider>,
)
