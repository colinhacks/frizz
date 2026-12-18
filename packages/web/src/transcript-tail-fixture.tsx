import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createRoot } from "react-dom/client"
import type { BoardSnapshot, SocketServerMsg, ThreadView as ThreadViewModel, TranscriptMessage } from "@frizz/shared"
import { ThreadView } from "./components/ChatView.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { writeTranscriptPush } from "./api/transcript-push.ts"
import { TranscriptTails, cachedMessages } from "./api/wirePatch.ts"
import { store } from "./store.ts"
import "./styles.css"

// A RUNNING THREAD'S TRANSCRIPT, CHANGING UNDER THE READER: the real thread view (ThreadView, as the
// drawer and the full-screen page mount it, through the shell every surface shares) over a worker that
// narrates a step, runs a tool call and narrates the next, as the scripted worker does. Each change reaches
// the page as the socket delivers it: a `transcript-tail` frame, parsed from JSON, spliced onto the window
// held (api/wirePatch.ts) and written to the query cache (api/transcript-push.ts), exactly as api/socket.ts
// does. threadTranscriptRenders.e2e.test.ts drives `window.__tailFixture` and counts renders with the dev
// render scan (`?scan=1`).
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
step++
window_.push(narration(step))
// THE WINDOW IS FULL: as on a thread past the server's 300 messages, each new message pushes one off the
// head, so every message moves one place up on every change.
const CAP = window_.length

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
  subAgents: [],
  bgShells: [],
  watches: [],
  questions: [],
  spawnedAt: at(0),
} as unknown as ThreadViewModel

store.board = { projectDir: "/Users/me/code/acme", threads: [thread] } as BoardSnapshot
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

declare global {
  interface Window {
    __tailFixture: { narrate(): void; stream(): void; call(): void; finish(): void; messages(): number }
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
  messages: () => window_.length,
}

window.fetch = async (input) => {
  const url = new URL(typeof input === "string" ? input : ((input as Request).url ?? input.toString()), location.origin)
  if (url.pathname.startsWith("/_frizz/rpc/")) {
    return new Response(JSON.stringify({ result: url.pathname.endsWith("/threadSettledQuestions") ? { questions: [] } : {} }), { headers: { "content-type": "application/json" } })
  }
  return new Response("", { status: 404 })
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <div className="relative h-screen bg-bg text-fg text-sm">
        <div className="mx-auto flex h-screen w-[760px] max-w-full flex-col border-x border-border">
          <ThreadView slug={SLUG} />
        </div>
      </div>
    </TooltipProvider>
  </QueryClientProvider>,
)
