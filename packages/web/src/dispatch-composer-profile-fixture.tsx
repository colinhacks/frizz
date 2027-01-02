import { useState } from "react"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { BoardSnapshot, CodexModel, DispatchPreferences, HelperAccount, SetDispatchPreferenceInput, ThreadSkill } from "@frizz/shared"
import { LightboxHost } from "./components/Lightbox.tsx"
import { DispatchForm, NewThreadDialog } from "./components/NewThreadModal.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { SheetPresence } from "./lib/sheetMotion.tsx"
import { holdKeyboard } from "./lib/focusInTap.ts"
import { useTapsSurviveDrift } from "./lib/tapDrift.ts"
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
// `?permission=auto` starts the project in Auto instead (the phone sheet's mark beside the Claude heading).
let settings: Record<string, unknown> = { permissionMode: params().get("permission") === "auto" ? "auto" : "bypassPermissions", notifications: true, autoCompactWindow: 500000, promptCacheTtl: "auto" }
const settingsWrites: Record<string, unknown>[] = []
function params() {
  return new URL(window.location.href).searchParams
}
// THE PHONE PAGE'S HEADER AND TOOL ROW (phoneNewThreadFacts.e2e.test.ts). `?github` puts the
// project in a GitHub repo, so the tool row carries its "Issue or PR" chip. `?project=<name>` names the project,
// with its square, in the page's header; `?project=long` names it something that has to truncate.
const projectParam = params().get("project")
const projectName = projectParam === "long" ? "a-project-with-a-name-long-enough-to-truncate" : projectParam
const fixtureProject = projectName
  ? { id: "id-fixture", slug: "fixture", name: projectName, path: "/fixture/dispatch-composer", lastOpenedAt: "2026-11-30T00:00:00.000Z", stale: false, iconStatus: "none" }
  : undefined
// `?console` opens the page on All projects, where the header's title is the project picker: the fixture's
// project and a second one, both open.
const consoleProjects = params().has("console") && fixtureProject
  ? [fixtureProject, { ...fixtureProject, id: "id-fixture-2", slug: "fixture-2", name: "frizz", path: "/fixture/frizz" }]
  : undefined
if (consoleProjects) window.history.replaceState(null, "", `/console${window.location.search}`)
const settingsDelay = Number(new URL(window.location.href).searchParams.get("settingsDelay") ?? 0)
const outcome = new URL(window.location.href).searchParams.get("outcome") === "failure" ? "failure" : "success"

declare global {
  interface Window { dispatchComposerProfileFixture?: { preferences: DispatchPreferences; writes: SetDispatchPreferenceInput[]; settingsWrites: Record<string, unknown>[] } }
}

window.dispatchComposerProfileFixture = { preferences, writes, settingsWrites }

// `?skills`: a `/` menu as long as a real one, which names a hundred skills, many with a description written
// for the model and running to the 1024-character cap (slashMenuPhone.e2e.test.ts).
const LONG_DESCRIPTION = "Read this skill before the first step of any request to do something in an app on the person's own computer (Notes, Finder, System Settings, any desktop app), to look at their screen, or for computer use. Computer use (desktop control) lets Claude take screenshots of the person's desktop and control it with clicks, typing and scrolling through the desktop app; its tools are named one way when the session runs in the desktop app and another when a cloud session is linked to the person's computer; before computer use is turned on for a conversation there may be no such tools, only one that turns it on. It covers turning it on, picking the right tool, the access flow, and the safety rules for tiered apps, links and financial actions. It is not for websites, which go through the browser and their own skills."
const FIXTURE_SKILLS: ThreadSkill[] = [
  { name: "anthropic-skills:computer-use", description: LONG_DESCRIPTION },
  { name: "code-review", description: "Review the current diff, or a PR number, branch or path, for correctness bugs at the effort level given first", source: "builtin", argumentHint: "[low|medium|high|xhigh|max|ultra] [--fix] [--comment] [<pr#>|<branch>|<path>]" },
  ...Array.from({ length: 18 }, (_, i): ThreadSkill => ({ name: `skill-${String(i + 1).padStart(2, "0")}`, description: `What skill ${i + 1} does, in a sentence of about the usual length for one`, source: i % 2 ? "project" : "user" })),
]

const FIXTURE_ACCOUNTS: HelperAccount[] = [
  { id: "a1", label: "me@example.com", state: "ok", windows: [] },
  { id: "a2", label: "research@example.com", state: "ok", windows: [] },
]

const nativeFetch = window.fetch.bind(window)
window.fetch = async (input, init) => {
  const requestUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  const url = new URL(requestUrl, window.location.origin)
  // On All projects a call about the picked project goes to that project's prefix; the fixture answers it the same.
  url.pathname = url.pathname.replace(/^\/_frizz\/[^/]+\/rpc\//, "/_frizz/rpc/")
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
  if (url.pathname === "/_frizz/rpc/threadSkills") return json({ skills: params().has("skills") ? FIXTURE_SKILLS : [] })
  if (url.pathname === "/_frizz/rpc/settingsGet") return json(settings)
  // `?signedOut` answers that Claude is signed out (the sheet's "Not signed in" beside the Claude heading).
  if (url.pathname === "/_frizz/rpc/authStatus" && params().has("signedOut")) return json({ claude: "signed-out", codex: "signed-in" })
  // `?accounts` is a board whose operator lets a thread name its Claude account: two to pick from.
  if (url.pathname === "/_frizz/rpc/threadAccounts") return json(params().has("accounts") ? { list: { active: "a1", accounts: FIXTURE_ACCOUNTS } } : {})
  if (url.pathname === "/_frizz/rpc/githubStatus") return json({ inRepo: params().has("github"), authed: true })
  if (url.pathname === "/_frizz/rpc/projectsList") return json(consoleProjects ?? (fixtureProject ? [fixtureProject] : []))
  if (url.pathname === "/_frizz/rpc/projectsRailCounts") return json(Object.fromEntries((consoleProjects ?? []).map((p) => [p.id, { queued: 0, running: 0 }])))
  if (url.pathname === "/_frizz/rpc/settingsSet") {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
    if (settingsDelay > 0) await new Promise((resolve) => window.setTimeout(resolve, settingsDelay))
    settings = body
    settingsWrites.push(body)
    return json(settings)
  }
  // An attachment the phone page's tray picks (phoneAttachTray.e2e.test.ts): stored nowhere, answered after
  // 400ms so "Uploading…" can be seen, and named back as the path the chip shows.
  // A large file goes up in pieces (lib/attachmentUpload.ts): each piece is taken, and the commit names the file.
  if (url.pathname === "/_frizz/attach/piece") return new Response(JSON.stringify({ piece: 0 }), { headers: { "content-type": "application/json" } })
  if (url.pathname === "/_frizz/attach" || url.pathname === "/_frizz/attach/commit") {
    // A file goes up as its own bytes with its name in the query (lib/attachmentUpload.ts); a commit is JSON.
    const { name } = url.searchParams.has("name")
      ? { name: url.searchParams.get("name") ?? undefined }
      : (JSON.parse(String(init?.body ?? "{}")) as { name?: string })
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
  // As PageHosts does: it keeps a drag's first pixels from the guard.
  useTapsSurviveDrift()
  const [open, setOpen] = useState(!sidebar)
  return (
    <main className="min-h-screen bg-bg p-6">
      <button type="button" data-fixture-open-new-thread onClick={() => { holdKeyboard(); setOpen(true) }} className="rounded-md border border-border px-3 py-1.5 text-[14px] text-fg">
        New
      </button>
      {/* As the phone board's long-press on its + opens it, after the tap: no keyboard is asked for. */}
      <button type="button" data-fixture-open-with-files onClick={() => setOpen(true)} className="ml-2 rounded-md border border-border px-3 py-1.5 text-[14px] text-fg">
        New with files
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
      {/* Held while it leaves, as App.tsx holds it: a phone's page slides away before it unmounts. */}
      <SheetPresence>{open && <NewThreadDialog onClose={() => setOpen(false)} />}</SheetPresence>
      {/* The picture viewer an attachment's tile opens, which PageHosts mounts on every page of the app. */}
      <LightboxHost />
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
