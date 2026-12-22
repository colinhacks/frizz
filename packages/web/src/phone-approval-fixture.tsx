import { useMemo, useState } from "react"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { InteractionRecord, ThreadView } from "@frizz/shared"
import { Composer } from "./components/Composer.tsx"
import { InteractionStack } from "./components/InteractionCards.tsx"
import { PhoneApprovalBar, PhoneApprovalSheet } from "./components/PhoneApprovals.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { usePendingInteractions } from "./hooks.ts"
import { initFont } from "./lib/font.ts"
import { PhoneApprovalsContext, phoneApprovalForBar, phoneApprovalRecords, type PhoneApprovals } from "./lib/phoneApprovals.ts"
import { setThemePreference } from "./lib/theme.ts"
import "./styles.css"

// A PHONE THREAD PAGE WITH APPROVALS WAITING: the real cards (InteractionStack), the real bar in the real
// <Composer>'s "bar" layout, and the real sheet, wired the way ChatView wires them on a phone, over a fake
// RPC that holds the pending list and records every response. For phoneApprovals.e2e.test.ts and its
// screenshots. `?theme=light` for the light palette; `?only=claude` for one request; `?fail=<id>` fails
// the first response to that request, as a lost or refused response does, and its re-read finds it still
// waiting. `?form=1` for MCP forms (`&forms=2` for two) with a text field, in the stack a thread draws (`autoFocusFirst`).
const params = new URLSearchParams(location.search)
setThemePreference(params.get("theme") === "light" ? "light" : "dark")
initFont()

const base = {
  protocolVersion: 1, contentFormat: "plain-text",
  owner: { projectId: "p", threadSlug: "thread", sessionId: "session", turnId: "turn", itemId: "item", sessionEpoch: 0, capabilityRevision: 0 },
  providerRequestId: "r", lifecycle: "pending", recordRevision: 0, updatedAt: "2026-12-02T12:00:00.000Z",
  expiresAt: null, completedAt: null, resolution: null, cancellationReason: null,
} as const
let pending: InteractionRecord[] = [
  { ...base, id: "bash", createdAt: "2026-12-02T12:00:00.000Z", provider: { kind: "claude", name: "Claude session broker" }, source: { kind: "tool", id: "Bash", label: "Bash" },
    allowedDecisions: [{ id: "grant-turn", semantic: "approve", label: "Grant for turn" }, { id: "deny", semantic: "deny", label: "Deny" }],
    payload: { kind: "permission-approval", title: "Run a command?", permission: "Bash", message: "Check forge's open pull requests and their CI status",
      preview: "gh pr list -R forge-dev/forge --state open --json number,title,statusCheckRollup --limit 50", promptLabel: "~/git/forge" } },
  { ...base, id: "tests", createdAt: "2026-12-02T12:01:00.000Z", provider: { kind: "codex" }, source: { kind: "runtime", id: "runtime" },
    allowedDecisions: [{ id: "accept", semantic: "approve", label: "Approve once" }, { id: "acceptForSession", semantic: "approve", label: "Approve for session" }, { id: "decline", semantic: "deny", label: "Deny" }],
    payload: { kind: "command-approval", title: "Run the verification suite", command: { summary: "Tests", preview: "nub run test", redacted: true } } },
  { ...base, id: "write", createdAt: "2026-12-02T12:02:00.000Z", provider: { kind: "claude", name: "Claude session broker" }, source: { kind: "tool", id: "Write", label: "Write" },
    allowedDecisions: [{ id: "grant-turn", semantic: "approve", label: "Grant for turn" }, { id: "deny", semantic: "deny", label: "Deny" }],
    payload: { kind: "permission-approval", title: "Approve Write?", permission: "Write", preview: "forge/notes/ci-status.md", workingDirectoryLabel: "~/git/forge" } },
  { ...base, id: "read", createdAt: "2026-12-02T12:03:00.000Z", provider: { kind: "claude", name: "Claude session broker" }, source: { kind: "tool", id: "Read", label: "Read" },
    allowedDecisions: [{ id: "grant-turn", semantic: "approve", label: "Grant for turn" }, { id: "deny", semantic: "deny", label: "Deny" }],
    payload: { kind: "permission-approval", title: "Approve Read?", permission: "Read", preview: "~/.ssh/config", workingDirectoryLabel: "~/git/forge" } },
] as unknown as InteractionRecord[]
if (params.get("only") === "claude") pending = pending.slice(0, 1)
const form = params.get("form") === "1"
if (form) pending = ["form", "form-2"].slice(0, Number(params.get("forms") ?? 1)).map((id, i) => (
  { ...base, id, createdAt: `2026-12-02T12:0${i}:00.000Z`, provider: { kind: "claude", name: "Claude session broker" }, source: { kind: "mcp-server", id: "browser", label: "browser" },
    allowedDecisions: [{ id: "accept", semantic: "accept", label: "Submit" }, { id: "decline", semantic: "decline", label: "Decline" }],
    payload: { kind: "mcp-elicitation-form", title: "Which profile?", message: "A profile is needed first.", protocolVersion: "2025-06-18",
      fields: [{ id: "profile", label: "Profile", input: "text", required: true, secret: false }] } }
)) as unknown as InteractionRecord[]

const resolved: { id: string; decisionId: string }[] = []
let failing = params.get("fail")
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
// `answerElsewhere` is another client (the desktop, another tab) answering a request: it leaves the list
// on the next read, which the e2e forces at once.
const answerElsewhere = (id: string) => {
  pending = pending.filter((r) => r.id !== id)
  void queryClient.invalidateQueries()
}
;(window as unknown as { phoneApprovalFixture: unknown }).phoneApprovalFixture = { resolved, answerElsewhere }
const json = (result: unknown) => new Response(JSON.stringify({ result }), { headers: { "content-type": "application/json" } })
const nativeFetch = window.fetch.bind(window)
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin)
  if (!url.pathname.startsWith("/_frizz/rpc/")) return nativeFetch(input, init)
  const method = url.pathname.split("/").at(-1)
  // A mutation posts its input; a query (interactionGet) carries it in the URL.
  const body = JSON.parse(String(init?.body ?? url.searchParams.get("input") ?? "{}")) as { interactionId?: string; decisionId?: string }
  if (method === "pendingInteractions") return json({ interactions: pending })
  if (method === "interactionGet") return json({ interaction: pending.find((r) => r.id === body.interactionId) })
  if (method === "interactionResolve") {
    if (body.interactionId === failing) {
      failing = null
      return new Response(JSON.stringify({ error: "The runtime did not answer." }), { status: 500, headers: { "content-type": "application/json" } })
    }
    const record = pending.find((r) => r.id === body.interactionId)!
    resolved.push({ id: body.interactionId!, decisionId: body.decisionId! })
    pending = pending.filter((r) => r.id !== body.interactionId)
    const now = new Date().toISOString()
    return json({ effect: "resolved", interaction: { ...record, lifecycle: "resolved", recordRevision: record.recordRevision + 1, updatedAt: now, completedAt: now, resolution: { decisionId: body.decisionId } } })
  }
  return json({})
}

const thread = { id: "thread", kind: "session", sessionId: "session", pendingInteraction: true } as unknown as ThreadView

function Page() {
  const [value, setValue] = useState("")
  const interactions = usePendingInteractions(thread).data?.interactions
  const list = useMemo(() => phoneApprovalRecords(interactions ?? []), [interactions])
  const bar = phoneApprovalForBar(list)
  const [sheetId, setSheetId] = useState<string | undefined>(undefined)
  const ctx = useMemo<PhoneApprovals | null>(() => (list.length > 0
    ? {
        positionOf: (id) => {
          const index = list.findIndex((r) => r.id === id)
          return index === -1 ? undefined : { index: index + 1, count: list.length }
        },
        open: setSheetId,
      }
    : null), [list])
  return (
    <PhoneApprovalsContext.Provider value={ctx}>
      <div data-fixture-thread-page className="fixed inset-0 flex flex-col bg-bg text-fg">
        <header className="flex min-h-[56px] shrink-0 items-center border-b border-border px-4 text-[15px] font-semibold">Checking forge PRs</header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <p className="px-6 pt-4 text-[15px] leading-[22px] text-fg/85">I'll list the open pull requests and read their CI state.</p>
          <InteractionStack thread={thread} className="px-6 pt-5" autoFocusFirst={form} />
        </div>
        <div data-thread-composer-box="fixture" data-phone-thread-bar="">
          <Composer
            surface="chatComposer"
            value={value}
            onChange={setValue}
            onSubmit={() => setValue("")}
            placeholder="Reply…"
            phone={{
              layout: "bar",
              override: bar
                ? (api) => <PhoneApprovalBar key={bar.id} record={bar} siblings={interactions ?? []} position={ctx?.positionOf(bar.id)} onMore={() => setSheetId(bar.id)} onReply={api.editReply} />
                : undefined,
            }}
          />
        </div>
        {sheetId !== undefined && (
          <PhoneApprovalSheet record={list.find((r) => r.id === sheetId)} siblings={interactions ?? []} onClose={() => setSheetId(undefined)} />
        )}
      </div>
    </PhoneApprovalsContext.Provider>
  )
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Page />
    </TooltipProvider>
  </QueryClientProvider>,
)
