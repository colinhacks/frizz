import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createRoot } from "react-dom/client"
import type { BoardSnapshot, ThreadView as ThreadViewModel, TranscriptMessage } from "@frizz/shared"
import { ThreadView } from "./components/ChatView.tsx"
import { StandaloneThreadPage } from "./components/StandaloneThreadPage.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { store } from "./store.ts"
import "./styles.css"

// Browser QA for the QUEUED TAIL. Two things live here:
//  · SPACING — successive queued (optimistic) user bubbles must carry the same STEP rhythm as any other
//    pair of messages.
//  · THE PUSH-NOW CONTROL — the ↑ that appears left of a queued bubble on hover and preempts the turn
//    standing in front of the queue. It needs exactly what this fixture already sets up: `runtime:
//    "running"` on a claude thread plus queued bubbles. `deliveryId`s are set so the bubbles are also
//    UNQUEUEABLE, which is the real-app shape and the only way to see that the hover lift still fires
//    from the group rather than the bubble.
// `?surface=drawer` (the default) mounts ThreadView in a drawer-width column; `?surface=full` the
// full-screen page. The queue card built its own queued group and was the third, until it went
// (2026-11-10).

const SLUG = "queued-spacing"
const PARAMS = new URLSearchParams(location.search)
const QUEUED = PARAMS.get("queued") !== "0"
const INTERLEAVE = PARAMS.get("interleave") === "1"
// ?held=1 — the tail was sent TO THE QUEUE (the Send menu's "Send to queue"): Frizz holds each message
// until the agent rests, rather than handing it to the agent's next step.
const HELD = PARAMS.get("held") === "1"
// ?backend=codex — a runtime with no queue to push through: a steer there has no Send now, and a message
// held for the rest still does (Frizz releases it).
const BACKEND = PARAMS.get("backend") === "codex" ? "codex" : "claude"
// The app picks its prose face in `index.html` before first paint, and a fixture that leaves it unset
// renders the MONO default — so a reading fitted here would only ever be right in one of the two faces
// this app ships. `?font=sans` (the default here, matching the maintainer's own window) / `?font=mono`.
document.documentElement.dataset.font = PARAMS.get("font") === "mono" ? "mono" : "sans"

const thread = {
  id: SLUG,
  title: "Spacing between successive queued messages",
  status: "needs-human",
  statusText: "Waiting on your call",
  mechanism: null,
  humanBlocked: true,
  needsYou: true,
  ready: false,
  dependsOn: [],
  externalDeps: [],
  agents: [],
  errors: [],
  warnings: [],
  runtime: "running",
  unread: false,
  archived: false,
  hasPlan: false,
  pendingQuestion: false,
  kind: "session",
  foreign: false,
  backend: BACKEND,
  permissionMode: "default",
  subAgents: [],
  bgShells: [],
  lastActivityAt: "2026-07-18T10:00:00.000Z",
  spawnedAt: "2026-07-18T09:00:00.000Z",
  // The push-now click resolves this at CLICK time and refuses without it, so the control is only
  // driveable here if the fixture thread carries one — same as any live row.
  sessionId: "sid-queued-spacing",
} as unknown as ThreadViewModel

store.board = { projectDir: "/fixture/frizz", threads: [thread] } as BoardSnapshot

// ?long=1 — a transcript taller than the screen, so the reader sits at its end and "Jump to latest" can
// show: anything that takes height from the transcript while the reader is there must not push them off
// the end (scripts/verify-phone-thread-actions.mjs).
const LONG = PARAMS.get("long") === "1"
// Turns, not a run of replies: consecutive agent replies fold into one "Click to expand" row.
const filler = (LONG ? Array.from({ length: 24 }, (_, i) => i) : []).map((i) => ({
  sourceId: `f${i}`,
  role: i % 2 ? "assistant" : "user",
  text: `Earlier note ${i + 1}: the spacing between successive queued bubbles is measured from each bubble's box, and the run's own pitch keeps them apart.`,
  tools: [],
  parts: [{ kind: "text", text: `Earlier note ${i + 1}: the spacing between successive queued bubbles is measured from each bubble's box, and the run's own pitch keeps them apart.` }],
  at: "2026-07-18T16:00:00.000Z",
}))
const messages: TranscriptMessage[] = [
  ...(filler as unknown as TranscriptMessage[]),
  { sourceId: "u1", role: "user", text: "Look at the queued-message spacing.", tools: [], parts: [], at: "2026-07-18T17:15:00.000Z" },
  {
    sourceId: "a1",
    role: "assistant",
    text: "On it — reproducing the queued tail now.",
    tools: [],
    parts: [{ kind: "text", text: "On it — reproducing the queued tail now." }],
    at: "2026-07-18T17:16:00.000Z",
  },
  // The queued TAIL: three successive optimistic sends, the case in the report. ?queued=0 drops it
  // entirely — the no-regression control for the always-rendered queued GROUP wrapper, which must add
  // no height and no stray gap when nothing is queued.
  ...(QUEUED
    ? ([
        { sourceId: "q1", role: "user", text: "and  what's the fic", tools: [], parts: [], queued: true, deliveryId: "d-q1", at: "2026-07-18T17:17:00.000Z" },
        // A message that RENDERS NOTHING between two queued sends: the queued pass skips it, so the old
        // "previous array element is queued" margin test failed and the two bubbles butted together.
        ...(INTERLEAVE ? [{ sourceId: "ev1", role: "assistant", kind: "event", text: "", tools: [], parts: [] }] : []),
        { sourceId: "q2", role: "user", text: "I want to see both.", tools: [], parts: [], queued: true, deliveryId: "d-q2", at: "2026-07-18T17:18:00.000Z" },
        {
          sourceId: "q3",
          role: "user",
          text: "third one, deliberately long enough to wrap onto a second line so the multi-line case is covered too",
          tools: [],
          parts: [],
          queued: true,
          deliveryId: "d-q3",
          at: "2026-07-18T17:19:00.000Z",
        },
      ] as unknown as TranscriptMessage[]).map((m) => (HELD && m.role === "user" ? { ...m, deliveryState: "held" as const } : m))
    : []),
] as unknown as TranscriptMessage[]

const originalFetch = window.fetch
// Deliveries taken back, which the transcript no longer carries, as the server tombstones the row, and
// messages the worker has read (`__deliver`, below): the page polls the transcript, and a static copy
// brought a taken-back bubble back on the next poll.
const unqueued = new Set<string>()
const delivered = new Set<string>()
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : ((input as Request).url ?? input.toString()), location.origin)
  if (url.pathname === "/_frizz/rpc/threadTranscript" || url.pathname === "/_frizz/rpc/threadTranscriptEarlier") {
    const live = messages
      .filter((m) => !(m.deliveryId && unqueued.has(m.deliveryId)))
      .map((m) => (m.sourceId && delivered.has(m.sourceId) ? { ...m, queued: false, deliveryState: undefined } : m))
    return new Response(
      JSON.stringify({ result: { messages: live, transcriptKey: `${SLUG}-key`, hasEarlier: false, historyLoaded: true } }),
      { headers: { "content-type": "application/json" } },
    )
  }
  // Record the push-now call rather than swallowing it into the generic `{}` below: a control that
  // renders correctly and asks the server for nothing is the failure this fixture has to be able to see.
  if (url.pathname === "/_frizz/rpc/deliverQueuedNow") {
    const calls = ((window as unknown as { __pushNowCalls?: unknown[] }).__pushNowCalls ??= [])
    calls.push(JSON.parse(String(init?.body ?? "{}")))
    return new Response(JSON.stringify({ result: { interrupted: true } }), { headers: { "content-type": "application/json" } })
  }
  // Taking a queued bubble back: recorded, and granted, so the words come back to the prompt box as they
  // do against a live server (scripts/verify-phone-thread-actions.mjs).
  if (url.pathname === "/_frizz/rpc/unqueueFollowUp") {
    const calls = ((window as unknown as { __unqueueCalls?: unknown[] }).__unqueueCalls ??= [])
    const body = JSON.parse(String(init?.body ?? "{}")) as { deliveryId?: string }
    calls.push(body)
    if (body.deliveryId) unqueued.add(body.deliveryId)
    return new Response(JSON.stringify({ result: { unqueued: true } }), { headers: { "content-type": "application/json" } })
  }
  // A typed message sent from the prompt box — so a ⌘⏎ with words in the box can be told apart from one
  // that pressed Send now.
  if (url.pathname === "/_frizz/rpc/followUp") {
    const calls = ((window as unknown as { __followUpCalls?: unknown[] }).__followUpCalls ??= [])
    calls.push(JSON.parse(String(init?.body ?? "{}")))
    return new Response(JSON.stringify({ result: null }), { headers: { "content-type": "application/json" } })
  }
  if (url.pathname.startsWith("/_frizz/rpc/")) {
    return new Response(JSON.stringify({ result: {} }), { headers: { "content-type": "application/json" } })
  }
  return originalFetch(input, init)
}

// ?surface=drawer (the default) renders the thread drawer, ?surface=full the full-screen page. Both are
// the REAL components, so whichever surface drops the gap shows it here.
const surface = PARAMS.get("surface") ?? "drawer"

function Fixture() {
  if (surface === "full") {
    return (
      <div className="relative h-screen bg-bg text-fg text-sm">
        <StandaloneThreadPage slug={SLUG} />
      </div>
    )
  }
  return (
    <div className="relative h-screen bg-bg text-fg text-sm">
      <div className="mx-auto flex h-screen w-[760px] max-w-full flex-col border-x border-border">
        <ThreadView slug={SLUG} />
      </div>
    </div>
  )
}

const client = new QueryClient()
// `__deliver(sourceId)`: the worker reads a queued message, as a push would report it, so a test can see
// what a surface still showing that message's actions does once it is no longer queued.
;(window as unknown as { __deliver: (sourceId: string) => void }).__deliver = (sourceId) => {
  delivered.add(sourceId)
  client.setQueryData<{ messages: TranscriptMessage[] }>(["transcript", SLUG], (data) =>
    data && { ...data, messages: data.messages.map((m) => (m.sourceId === sourceId ? { ...m, queued: false, deliveryState: undefined } : m)) },
  )
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={client}>
    <TooltipProvider>
      <Fixture />
    </TooltipProvider>
  </QueryClientProvider>,
)
