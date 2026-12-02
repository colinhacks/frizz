import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createRoot } from "react-dom/client"
import { prWatchWakeMessage, type AwaitingHint, type BoardSnapshot, type ThreadView as ThreadViewModel, type TranscriptMessage } from "@frizz/shared"
import { ThreadView } from "./components/ChatView.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { store } from "./store.ts"
import "./styles.css"

// Browser QA for ONE WAIT, ONE CARD (2026-12-02, lib/restatedFences restingCardFence). A worker signs off
// `needs_input` with a title and a body, a PR watch wakes it with "CI passed" and nothing new, and it rests
// again on the same fence with no body. The transcript drew two awaiting cards with one title; it draws one,
// the resting card at the tail, opening on the sign-off's body over its live PR row.
//
//   ?rest=body   the re-rest carries words of its own: a new sign-off, so the earlier one keeps its prose
//   ?rest=title  the re-rest names a different wait: two cards, as before
//   &snooze=1    the human snoozed the thread until a time: the snooze card takes the slot, so nothing is
//                carried and the sign-off keeps its own card (components/runtimeStatusRung restingCardWins)
//   &drawer=1    the drawer, the phone's thread page

const SLUG = "rest-one-card"
const PARAMS = new URLSearchParams(location.search)
const REST = PARAMS.get("rest") ?? "alone"
document.documentElement.dataset.font = "sans"

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const PR = "colinhacks/frizz#160"
const TITLE = "Phone approval bar PR colinhacks/frizz#160 waits on Colin's merge"
const BODY = "Green, mergeable and clean on review after Colin's own follow-ups; only his merge is left."
const head = (title: string) => ["```awaiting", `prs: [${PR}]`, "status: needs_input", "for: 180d", `title: ${title}`]
const SIGN_OFF = [...head(TITLE), "---", BODY, "```"].join("\n")
const RE_TITLE = REST === "title" ? "Phone approval bar PR colinhacks/frizz#160 needs a rebase" : TITLE
const RE_BODY = REST === "body" ? "Rebased onto main after #158 landed; still only the merge left." : ""
const RE_REST = [...head(RE_TITLE), ...(RE_BODY ? ["---", RE_BODY] : []), "```"].join("\n")
const hints: AwaitingHint[] = [{ kind: "pr", value: PR }, { kind: "status", value: "needs_input" }, { kind: "for", value: "180d" }, { kind: "title", value: RE_TITLE }] as AwaitingHint[]

const msg = (m: Record<string, unknown>) => ({ tools: [], parts: [], ...m }) as unknown as TranscriptMessage
const say = (sourceId: string, text: string, min: number, signOff = false) => msg({ sourceId, role: "assistant", text, parts: [{ kind: "text", text }], at: ago(min), ...(signOff ? { signOff: true } : {}) })

const messages: TranscriptMessage[] = [
  msg({ sourceId: "u1", role: "user", text: "Ship the phone approval bar.", at: ago(90) }),
  say("a1", `Opened ${PR} with the approval bar and its sheet.\n\n${SIGN_OFF}`, 60, true),
  msg({ sourceId: "w1", role: "user", wake: true, text: prWatchWakeMessage({ target: PR, checks: { verdict: "passing", passed: 7, failed: 0, failing: [] } }), at: ago(20) }),
  // The server stamps a fence-alone rest as no sign-off (server sign-offs.ts); one with words of its own is.
  say("a2", RE_REST, 19, REST === "body"),
]

const thread = {
  id: SLUG,
  title: "Ship the phone approval bar",
  status: "active",
  mechanism: null,
  humanBlocked: false,
  needsYou: true,
  awaitingBackground: true,
  ready: false,
  dependsOn: [],
  externalDeps: [],
  agents: [],
  errors: [],
  warnings: [],
  runtime: "turn-idle",
  sessionId: "sid-rest-one-card",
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
  watches: [{
    id: `github:${SLUG}:${PR}`, kind: "github", target: PR, state: "armed", createdAt: ago(60),
    github: { checks: "passing", running: 0, passed: 7, failed: 0, failing: [], merge: "mergeable", state: "open", polledAt: ago(1) },
  }],
  questions: [],
  lastFence: { kind: "awaiting", body: RE_BODY, hints },
  ...(PARAMS.has("snooze") ? { snoozedUntil: new Date(Date.now() + 3 * 3_600_000).toISOString() } : {}),
  lastActivityAt: ago(19),
  spawnedAt: ago(91),
} as unknown as ThreadViewModel

store.board = { projectDir: "/fixture/frizz", threads: [thread] } as BoardSnapshot

const json = (result: unknown) => new Response(JSON.stringify({ result }), { headers: { "content-type": "application/json" } })
const originalFetch = window.fetch
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : ((input as Request).url ?? input.toString()), location.origin)
  if (url.pathname === "/_frizz/rpc/threadTranscript" || url.pathname === "/_frizz/rpc/threadTranscriptEarlier") {
    return json({ messages, transcriptKey: `${SLUG}-${REST}`, hasEarlier: false, historyLoaded: true })
  }
  if (url.pathname === "/_frizz/rpc/threadSettledQuestions") return json({ questions: [] })
  if (url.pathname.startsWith("/_frizz/rpc/")) return json({})
  return originalFetch(input, init)
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient()}>
    <TooltipProvider>
      <div className="relative h-screen bg-bg text-fg text-sm">
        <div className="mx-auto flex h-screen w-[760px] max-w-full flex-col border-x border-border">
          <ThreadView slug={SLUG} onClose={PARAMS.has("drawer") ? () => {} : undefined} />
        </div>
      </div>
    </TooltipProvider>
  </QueryClientProvider>,
)
