import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { BoardSnapshot, ClaudeModel, CodexModel, DispatchPreferences, GithubItem } from "@frizz/shared"
import { GithubPickerModal } from "./components/GithubPickerModal.tsx"
import { Toaster } from "./components/Toaster.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { store } from "./store.ts"
import "./styles.css"

// Drives the REAL GitHub picker against a stubbed /rpc seam (same idiom as
// dispatch-composer-profile-fixture) so shift-click range selection and LAZY LOADING can be exercised
// in a real browser: real React state, real rows, real mouse events, a real seam between fetched pages.
// Row numbers are deliberately NON-contiguous and descending, which is what the list really looks like,
// and it catches any code that confuses a row's key with its index.
//
// 74 rows at the picker's 30-per-fetch = three pages (30 / 30 / 14), so the e2e can prove that
// scrolling loads the rest, that a range runs across a page seam, and that the batch is uncapped.
// Query knobs, each for one path the list has to survive:
//   ?rows=N          shortens the list (N ≤ 30 is the one-page case, with nothing more to load; 0 is empty)
//   ?listDelay=N     holds every page after the first for N ms, so the loader row is observable
//   ?firstDelay=N    holds the FIRST page for N ms, so the loading skeleton is observable
//   ?failPage=N      fails page N's FIRST request, so the Retry row is observable
//   ?drift=1         serves every later page one row early, as GitHub does when an issue is opened
//                    between two fetches: each page's first row repeats the previous page's last
//   ?searchTotal=N   reports N matching items, more than GitHub's search will page through
//   ?opencode=1      a machine whose saved profile is native OpenCode
//   ?antigravity=1   a machine whose saved profile is Antigravity
//   ?acp=1           a machine with one ACP agent, Cursor, whose model list the menu reads
const PAGE_SIZE = 30
const params = new URLSearchParams(location.search)
const HEAD = [412, 409, 407, 400, 398, 395, 390, 388, 381, 377, 370, 366, 361, 359, 352, 348, 344, 340, 337, 333, 330, 328, 321, 318]
const ALL = [...HEAD, ...Array.from({ length: 50 }, (_, i) => 314 - i * 3)]
const NUMBERS = ALL.slice(0, params.has("rows") ? Number(params.get("rows")) : ALL.length)

const items: GithubItem[] = NUMBERS.map((number, i) => ({
  kind: "issue",
  number,
  title: `Fixture issue ${number} — an issue title long enough to truncate in the row`,
  url: `https://github.com/fixture/repo/issues/${number}`,
  state: "OPEN",
  author: i % 3 === 0 ? "octocat" : "hubot",
  createdAt: new Date(Date.now() - (i + 1) * 3 * 60 * 60 * 1000).toISOString(),
  updatedAt: new Date(Date.now() - (i + 1) * 60 * 60 * 1000).toISOString(),
  labels: i % 4 === 0 ? [{ name: "bug", color: "d73a4a" }] : [],
  comments: (i * 3) % 7,
  reactions: (i * 5) % 11,
  // Every 4th row carries linked PRs, cycling open → merged → draft and single → multiple, so the
  // badge is observable in every shape next to rows that have none (the common case must stay
  // uncluttered) and beside the comment/reaction badges it has to tone-match.
  ...(i % 4 === 0
    ? {
        linkedPrs: {
          count: i % 8 === 0 ? 1 : 2,
          number: number + 1,
          url: `https://github.com/fixture/repo/pull/${number + 1}`,
          state: i % 12 === 4 ? "MERGED" : "OPEN",
          isDraft: i % 12 === 8,
        },
      }
    : {}),
}))

const codexModels: CodexModel[] = []
// The Claude catalogue as the claudeModels RPC answers it, so the model selector reads "Opus 5.5" as the
// app does rather than the bare family name a picker with no catalogue falls back to.
const claudeModels: ClaudeModel[] = [
  { alias: "fable", label: "Fable 5.1", resolvedModel: "claude-fable-5-1", edition: "5.1" },
  { alias: "opus", label: "Opus 5.5", resolvedModel: "claude-opus-5-5", edition: "5.5" },
  { alias: "sonnet", label: "Sonnet 5", resolvedModel: "claude-sonnet-5", edition: "5" },
  { alias: "haiku", label: "Haiku 4.5", resolvedModel: "claude-haiku-4-5-20251001", edition: "4.5" },
]
const opencode = params.get("opencode") === "1"
const antigravity = params.get("antigravity") === "1"
const acp = params.get("acp") === "1"
const preferences: DispatchPreferences = {
  backend: opencode ? "opencode" : antigravity ? "antigravity" : "claude",
  claude: { model: "opus", effort: "high", permissionMode: "auto" },
  codex: { permissionMode: "default" },
  ...(opencode ? { opencode: { model: "opencode:" } } : {}),
  ...(antigravity ? { antigravity: { model: "antigravity:gemini-4-neon", effort: "high" } } : {}),
} as DispatchPreferences

const dispatched: unknown[] = []
// Every model or effort the picker's selector saved, so a test can prove the control still writes from
// inside the settings panel.
const preferenceWrites: unknown[] = []
// The project settings the header gear edits (GithubPromptPopover): every settingsSet is recorded so
// a test can prove a typing burst writes ONCE, and `?settingsDelay=N` holds each write for N ms to
// drive the dispatch gate.
let settings: Record<string, unknown> = { permissionMode: "bypassPermissions", notifications: true }
const settingsWrites: Record<string, unknown>[] = []
const settingsDelay = Number(params.get("settingsDelay") ?? 0)

// Every page the picker asked for, in order, so a test can prove the list fetched only what scrolling
// needed.
const listRequests: number[] = []
const listDelay = Number(params.get("listDelay") ?? 0)
const firstDelay = Number(params.get("firstDelay") ?? 0)
const failPage = Number(params.get("failPage") ?? 0)
let failedOnce = false
const drift = params.get("drift") === "1"
const searchTotal = Number(params.get("searchTotal") ?? 0)

declare global {
  interface Window { githubPickerRangeFixture?: { dispatched: unknown[]; settingsWrites: Record<string, unknown>[]; listRequests: number[]; preferenceWrites: unknown[] } }
}
window.githubPickerRangeFixture = { dispatched, settingsWrites, listRequests, preferenceWrites }

const nativeFetch = window.fetch.bind(window)
window.fetch = async (input, init) => {
  const requestUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  const url = new URL(requestUrl, window.location.origin)
  if (url.pathname === "/_frizz/rpc/githubStatus") return json({ inRepo: true, authed: true, nameWithOwner: "fixture/repo" })
  if (url.pathname === "/_frizz/rpc/githubList") {
    // Serve a real PAGE, exactly as the server does: queries carry their input as ?input=<json>, and
    // the response reports which page was served plus the totals the pager renders.
    const input = JSON.parse(url.searchParams.get("input") ?? "{}") as { page?: number; perPage?: number }
    const perPage = input.perPage ?? PAGE_SIZE
    const pageCount = Math.max(1, Math.ceil(items.length / perPage))
    const page = Math.min(Math.max(1, input.page ?? 1), pageCount)
    listRequests.push(page)
    if (page > 1 && listDelay > 0) await new Promise((resolve) => window.setTimeout(resolve, listDelay))
    if (page === 1 && firstDelay > 0) await new Promise((resolve) => window.setTimeout(resolve, firstDelay))
    if (page === failPage && !failedOnce) {
      failedOnce = true
      return new Response(JSON.stringify({ error: "gh: API rate limit exceeded" }), { status: 500, headers: { "content-type": "application/json", "x-frizz-boot": "fixture" } })
    }
    // One more issue opened before each later fetch shifts that page's window up by one more row.
    const from = (page - 1) * perPage - (drift ? page - 1 : 0)
    return json({ items: items.slice(from, from + perPage), total: searchTotal || items.length, page, pageCount })
  }
  if (url.pathname === "/_frizz/rpc/codexModels") return json(codexModels)
  if (url.pathname === "/_frizz/rpc/claudeModels") return json(claudeModels)
  if (url.pathname === "/_frizz/rpc/acpAgents") {
    return json([
      ...(opencode ? [{ id: "opencode", label: "OpenCode", command: "opencode", available: true, native: true }] : []),
      ...(acp ? [{ id: "cursor", label: "Cursor", command: "cursor-agent", args: ["acp"], available: true }] : []),
    ])
  }
  if (url.pathname === "/_frizz/rpc/acpAgentModels") {
    return json({
      agentId: "cursor",
      models: [{ id: "auto", name: "Auto" }, { id: "gpt-5.5", name: "OpenAI/GPT-5.5" }, { id: "sonnet-5", name: "Anthropic/Sonnet 5" }],
      current: "auto",
      probedAt: "2026-11-10T00:00:00.000Z",
    })
  }
  // Two of OpenCode's free models, one with reasoning levels, for the menu's OpenCode dropdowns.
  if (url.pathname === "/_frizz/rpc/opencodeModels") {
    return json({
      available: true,
      defaultModel: "opencode:opencode/big-pickle",
      models: [
        { providerID: "opencode", id: "big-pickle", name: "Big Pickle", variants: [] },
        { providerID: "opencode", id: "flint-40b-free", name: "Flint 40B Free", variants: ["low", "high"] },
      ],
    })
  }
  if (url.pathname === "/_frizz/rpc/antigravityModels") {
    return json(antigravity
      ? {
          available: true,
          defaultModel: "gemini-4-neon",
          models: [{ id: "gemini-4-neon", name: "Gemini 4 Neon", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high" }],
        }
      : { available: false, models: [] })
  }
  if (url.pathname === "/_frizz/rpc/dispatchPreferencesGet") return json(preferences)
  if (url.pathname === "/_frizz/rpc/dispatchPreferenceSet") {
    preferenceWrites.push(JSON.parse(String(init?.body ?? "{}")))
    return json(preferences)
  }
  if (url.pathname === "/_frizz/rpc/settingsGet") return json(settings)
  if (url.pathname === "/_frizz/rpc/githubPromptDefaults") return json({ prompt: "Triage {repo}#{n}: {title}\n{url}\n\nRead the whole thread and say what you actually checked." })
  if (url.pathname === "/_frizz/rpc/settingsSet") {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
    if (settingsDelay > 0) await new Promise((resolve) => window.setTimeout(resolve, settingsDelay))
    settings = body
    settingsWrites.push(body)
    return json(settings)
  }
  if (url.pathname === "/_frizz/rpc/githubDispatchBatch") {
    // Isolated seam: the fixture never starts a worker. It records the payload so a test can assert
    // that what dispatches is exactly what the human watched themselves check.
    dispatched.push(JSON.parse(String(init?.body ?? "{}")))
    return json({ dispatched: [], failed: [] })
  }
  return nativeFetch(input, init)
}

function json(result: unknown): Response {
  return new Response(JSON.stringify({ result }), { headers: { "content-type": "application/json", "x-frizz-boot": "fixture" } })
}

store.board = { projectDir: "/fixture/github-picker-range" } as BoardSnapshot

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <GithubPickerModal onClose={() => {}} />
      {/* Mounted so any toast the picker raises is observable, exactly as it is in the app. */}
      <Toaster />
    </TooltipProvider>
  </QueryClientProvider>,
)
