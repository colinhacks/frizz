import { useState } from "react"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { BoardSnapshot, CodexModel, DispatchPreferences, SetDispatchPreferenceInput } from "@frizz/shared"
import { DispatchForm, NewThreadDialog } from "./components/NewThreadModal.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { useKeyboardPanGuard } from "./lib/touchPanGuard.ts"
import { store } from "./store.ts"
import "./styles.css"

const codexModels: CodexModel[] = [
  { slug: "gpt-5.6-sol", displayName: "GPT-5.6 Sol", defaultEffort: "medium", efforts: ["low", "medium", "high"] },
  { slug: "gpt-5.3-codex-spark", displayName: "GPT-5.3-Codex-Spark", defaultEffort: "low", efforts: ["low", "medium"] },
]

let preferences: DispatchPreferences = {
  // `?backend=claude` opens on a Claude model, where the prompt box has its permission selector.
  backend: new URL(window.location.href).searchParams.get("backend") === "claude" ? "claude" : "codex",
  claude: { permissionMode: "auto" },
  codex: { model: "gpt-5.6-sol", effort: "medium", permissionMode: "default" },
}
const writes: SetDispatchPreferenceInput[] = []
// The project settings the model picker's gear edits (AgentSettingsPopover). Every settingsSet the
// panel makes is recorded, in order, so a test can prove a pick writes once and writes the whole
// object — and `?settingsDelay=N` holds each write for N ms, which is how the dispatch gate is driven.
// `?permission=auto` starts the project in Auto instead (the phone page's PhonePermissionNote).
let settings: Record<string, unknown> = { permissionMode: params().get("permission") === "auto" ? "auto" : "bypassPermissions", notifications: true, autoCompactWindow: 500000, promptCacheTtl: "auto" }
const settingsWrites: Record<string, unknown>[] = []
function params() {
  return new URL(window.location.href).searchParams
}
// THE PHONE PAGE'S FACTS (phoneNewThreadFacts.e2e.test.ts). `?quota` answers a quota reading for both providers,
// signed in, so the gauge after the model chip draws; without it the read 404s and the gauge draws nothing, as
// it does for a machine with no reading. `?remaining=N` sets what every window has left. `?github` puts the
// project in a GitHub repo, so the tool row carries its "Issue or PR" chip. `?project=<name>` names the project,
// with its square, in the page's header; `?project=long` names it something that has to truncate.
const quotaRemaining = Number(params().get("remaining") ?? 62)
const quotaWindows = () => {
  const now = Math.floor(Date.now() / 1000)
  return [
    { key: "5h", label: "5h", usedPercent: 100 - quotaRemaining, resetsAt: now + 2 * 3600 },
    { key: "weekly", label: "Weekly", usedPercent: Math.min(100, 100 - quotaRemaining + 20), resetsAt: now + 3 * 86400 },
  ]
}
const projectParam = params().get("project")
const projectName = projectParam === "long" ? "a-project-with-a-name-long-enough-to-truncate" : projectParam
const fixtureProject = projectName
  ? { id: "id-fixture", slug: "fixture", name: projectName, path: "/fixture/dispatch-composer", lastOpenedAt: "2026-11-30T00:00:00.000Z", stale: false, iconStatus: "none" }
  : undefined
const settingsDelay = Number(new URL(window.location.href).searchParams.get("settingsDelay") ?? 0)
const outcome = new URL(window.location.href).searchParams.get("outcome") === "failure" ? "failure" : "success"

declare global {
  interface Window { dispatchComposerProfileFixture?: { preferences: DispatchPreferences; writes: SetDispatchPreferenceInput[]; settingsWrites: Record<string, unknown>[] } }
}

window.dispatchComposerProfileFixture = { preferences, writes, settingsWrites }

const nativeFetch = window.fetch.bind(window)
window.fetch = async (input, init) => {
  const requestUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  const url = new URL(requestUrl, window.location.origin)
  if (url.pathname === "/_frizz/rpc/dispatchPreferencesGet") return json(preferences)
  if (url.pathname === "/_frizz/rpc/codexModels") return json(codexModels)
  if (url.pathname === "/_frizz/rpc/acpAgents") return json([])
  if (url.pathname === "/_frizz/rpc/dispatchPreferenceSet") {
    const update = JSON.parse(String(init?.body ?? "{}")) as SetDispatchPreferenceInput
    writes.push(update)
    if (update.field === "profile") {
      preferences = {
        ...preferences,
        backend: update.backend,
        [update.backend]: { ...preferences[update.backend], model: update.model, effort: update.effort },
      }
    }
    window.dispatchComposerProfileFixture = { preferences, writes, settingsWrites }
    return json(preferences)
  }
  if (url.pathname === "/_frizz/rpc/settingsGet") return json(settings)
  if (params().has("quota") && url.pathname === "/_frizz/rpc/quota") {
    return json({ claude: { status: "ok", planType: "max", windows: quotaWindows() }, codex: { status: "ok", planType: "pro", windows: quotaWindows() } })
  }
  if (params().has("quota") && url.pathname === "/_frizz/rpc/authStatus") {
    return json({ claude: "authed", codex: "authed", emails: { claude: "someone@example.com", codex: "someone@example.com" } })
  }
  if (url.pathname === "/_frizz/rpc/githubStatus") return json({ inRepo: params().has("github"), authed: true })
  if (url.pathname === "/_frizz/rpc/projectsList") return json(fixtureProject ? [fixtureProject] : [])
  if (url.pathname === "/_frizz/rpc/settingsSet") {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
    if (settingsDelay > 0) await new Promise((resolve) => window.setTimeout(resolve, settingsDelay))
    settings = body
    settingsWrites.push(body)
    return json(settings)
  }
  // An attachment the phone page's tray picks (phoneAttachTray.e2e.test.ts): stored nowhere, answered after
  // 400ms so "Uploading…" can be seen, and named back as the path the chip shows.
  if (url.pathname === "/_frizz/attach") {
    const { name } = JSON.parse(String(init?.body ?? "{}")) as { name?: string }
    await new Promise((resolve) => window.setTimeout(resolve, 400))
    return new Response(JSON.stringify({ path: `/tmp/frizz-att/${name ?? "file"}` }), { headers: { "content-type": "application/json" } })
  }
  if (url.pathname === "/_frizz/rpc/dispatch") {
    // A deliberately isolated RPC seam for visual QA: no local server state, worker, terminal, or
    // live thread can be touched from this fixture. The short delay leaves the optimistic task card
    // visible long enough to inspect before either acknowledgement or rollback.
    await new Promise((resolve) => window.setTimeout(resolve, 900))
    if (outcome === "failure") return new Response(JSON.stringify({ error: "Fixture dispatch rejected" }), { status: 500, headers: { "content-type": "application/json" } })
    return json({ slug: "fixture-started-thread", sessionId: "fixture-session" })
  }
  return nativeFetch(input, init)
}

function json(result: unknown): Response {
  return new Response(JSON.stringify({ result }), { headers: { "content-type": "application/json", "x-frizz-boot": "fixture" } })
}

store.board = { projectDir: "/fixture/dispatch-composer", ...(fixtureProject ? { projectSlug: fixtureProject.slug, projectLabel: fixtureProject.name } : {}) } as BoardSnapshot

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })

// `?phone` mounts the whole new-thread dialog instead, which below the phone breakpoint is the phone's
// full-screen new-thread page (phoneNewThreadPan.e2e.test.ts), with the keyboard's pan guard that
// PageHosts mounts on every page of the app. It opens with the page; × or Escape closes it, and the "New"
// button under it opens it again, as the phone's tab bar does (newThreadCaret.e2e.test.ts).
//
// `?phone&sidebar` starts with the dialog closed and puts the sidebar's prompt box under it, on the same
// draft, as a project's page does, with a button that points the page at another project (its draft key
// follows the board's directory, and the sidebar's box stays mounted across the change).
const phone = new URL(window.location.href).searchParams.has("phone")
const sidebar = new URL(window.location.href).searchParams.has("sidebar")
const PROJECT_DIRS = ["/fixture/dispatch-composer", "/fixture/other-project"]

function PhonePage() {
  useKeyboardPanGuard()
  const [open, setOpen] = useState(!sidebar)
  return (
    <main className="min-h-screen bg-bg p-6">
      <button type="button" data-fixture-open-new-thread onClick={() => setOpen(true)} className="rounded-md border border-border px-3 py-1.5 text-[14px] text-fg">
        New
      </button>
      {sidebar && (
        <>
          <button
            type="button"
            data-fixture-switch-project
            onClick={() => { store.board = { projectDir: PROJECT_DIRS[(PROJECT_DIRS.indexOf(store.board?.projectDir ?? "") + 1) % PROJECT_DIRS.length] } as BoardSnapshot }}
            className="ml-2 rounded-md border border-border px-3 py-1.5 text-[14px] text-fg"
          >
            Switch project
          </button>
          <section data-fixture-sidebar className="mt-4 max-w-sm">
            <DispatchForm pendingCard={false} />
          </section>
        </>
      )}
      {open && <NewThreadDialog onClose={() => setOpen(false)} />}
    </main>
  )
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      {phone ? <PhonePage /> : (
        <main className="min-h-screen bg-bg p-6">
          <section className="mx-auto max-w-xl rounded-xl border border-border bg-panel p-5">
            <h1 className="mb-3 text-sm font-medium">New thread</h1>
            <DispatchForm />
          </section>
        </main>
      )}
    </TooltipProvider>
  </QueryClientProvider>,
)
