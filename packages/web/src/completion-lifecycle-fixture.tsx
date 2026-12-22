import { createRoot } from "react-dom/client"
import { useEffect, useState } from "react"
import type { BoardSnapshot, ThreadView } from "@frizz/shared"
import { PhoneRestBar, usePhoneDone } from "./components/PhoneDoneButton.tsx"
import { ThreadLifecycleActions } from "./components/ThreadLifecycle.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { store } from "./store.ts"
import "./styles.css"

const params = new URLSearchParams(window.location.search)
const mode = params.get("mode") === "executing" ? "executing" : "resting"
// `ops=one` / `ops=many`: the server's hold names the live work, as it does for a resting thread whose
// background shell or sub-agents are still running (the dialog's rows). Absent: no evidence attached.
const ops = params.get("ops")
// `phone=1`: the phone thread bar's Mark done, whose dialog draws the same body at the phone's type size.
const phone = params.get("phone") === "1"
// `pinned=1`: a pinned thread, whose Done first asks whether to unpin it (UnpinAsk).
const pinned = params.get("pinned") === "1"
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const hold = ops === "one"
  ? { turnInFlight: false, unobservable: false, subAgents: [], subAgentCount: 0, bgShells: [{ label: "Watching main's CI run for the landing commit", state: "running", startedAt: ago(4) }], bgShellCount: 1 }
  : ops === "many"
  ? {
    turnInFlight: true,
    unobservable: false,
    subAgents: [
      { label: "Audit the resolver's cache keys", state: "running", startedAt: ago(12) },
      { label: "Reproduce the flaky upload on Linux", state: "running", startedAt: ago(3) },
    ],
    subAgentCount: 2,
    bgShells: [{ label: "Watching main's CI run for the landing commit", state: "running", startedAt: ago(41) }],
    bgShellCount: 4,
  }
  : undefined
const nativeFetch = window.fetch.bind(window)
const rpcResult = (result: unknown) => new Response(JSON.stringify({ result }), {
  headers: { "content-type": "application/json", "x-frizz-boot": "completion-lifecycle-fixture" },
})

window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input.toString(), window.location.origin)
  if (url.pathname === "/_frizz/rpc/completeThread") {
    const body = JSON.parse(String(init?.body ?? "{}")) as { terminateLive?: boolean }
    window.dispatchEvent(new CustomEvent("fixture-complete", { detail: body }))
    const needsConfirmation = mode === "executing" && body.terminateLive !== true
    return rpcResult({ needsConfirmation, ...(needsConfirmation && hold ? { hold } : {}) })
  }
  if (url.pathname === "/_frizz/rpc/snoozeAwaitingBackground") {
    window.dispatchEvent(new CustomEvent("fixture-snooze"))
    return rpcResult(null)
  }
  return nativeFetch(input, init)
}

const thread: ThreadView = {
  id: "completion-lifecycle-fixture",
  title: mode === "executing" ? "Actively analyzing a regression" : "Resting provider session",
  status: "active",
  mechanism: null,
  humanBlocked: false,
  ready: false,
  dependsOn: [],
  externalDeps: [],
  agents: [],
  errors: [],
  warnings: [],
  runtime: mode === "executing" ? "running" : "turn-idle",
  unread: false,
  archived: false,
  hasPlan: false,
  pendingQuestion: false,
  kind: "session",
  foreign: false,
  subAgents: [],
  bgShells: [],
  watches: [], questions: [],
  ...(pinned ? { pinnedAt: ago(60) } : {}),
}

// The bar reads its thread off the board at the tap (usePhoneDone), as it does in the app.
if (phone) store.board = { projectDir: "/fixture/frizz", threads: [thread] } as BoardSnapshot

function PhoneBar() {
  const done = usePhoneDone(thread.id)
  return (
    <div className="flex w-full gap-2">
      <PhoneRestBar thread={thread} verb="done" done={done} onReply={() => {}} />
      {done.dialog}
    </div>
  )
}

function Fixture() {
  const [calls, setCalls] = useState<string[]>([])
  const [done, setDone] = useState(false)
  const [snoozed, setSnoozed] = useState(false)
  useEffect(() => {
    const onComplete = ((event: CustomEvent<{ terminateLive?: boolean }>) => {
      setCalls((prior) => [...prior, event.detail.terminateLive ? "terminate" : "initial"])
    }) as EventListener
    const onSnooze = () => {
      setCalls((prior) => [...prior, "snooze"])
      setSnoozed(true)
    }
    window.addEventListener("fixture-complete", onComplete)
    window.addEventListener("fixture-snooze", onSnooze)
    return () => {
      window.removeEventListener("fixture-complete", onComplete)
      window.removeEventListener("fixture-snooze", onSnooze)
    }
  }, [])
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-xl items-center px-4 py-8">
      <section className="w-full overflow-hidden rounded-xl border border-border bg-panel shadow-2xl">
        <div className="border-b border-border px-4 py-4">
          <p className="petite-caps text-[10px] text-accent">Mark as done behavior</p>
          <h1 className="mt-1 text-[16px] font-semibold text-fg">{thread.title}</h1>
          <p className="mt-2 text-[12px] leading-relaxed text-muted">
            {mode === "executing" ? "The server reports an executing turn." : "The server reports a live but resting turn."}
          </p>
          <p data-fixture-complete-calls className="mt-3 text-[11px] text-muted">RPC calls: {calls.join(", ") || "none"}</p>
          {done && <p data-fixture-done className="mt-1 text-[11px] text-accent">Done applied</p>}
          {snoozed && <p data-fixture-snoozed className="mt-1 text-[11px] text-accent">Snoozed</p>}
        </div>
        {/* The header's lifecycle cluster — the check is what this fixture drives. */}
        <div className="flex justify-end px-4 py-2">
          {phone ? <PhoneBar /> : <ThreadLifecycleActions thread={thread} onArchived={() => setDone(true)} onSnoozed={() => setSnoozed(true)} />}
        </div>
      </section>
    </main>
  )
}

createRoot(document.getElementById("root")!).render(<TooltipProvider><Fixture /></TooltipProvider>)
