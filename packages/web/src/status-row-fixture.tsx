import { createRoot } from "react-dom/client"
import { MemoryRouter } from "react-router"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "./styles.css"

// STATUS-ROW FIXTURE — the row above the prompt box in its FULLY POPULATED state, which no sandboxed
// stack can produce: an adhoc stack has no restart-capable supervisor (so the reload button renders
// null) and no provider credentials under its temp HOME (so the fuel gauge has no reading to show).
// Stubbing the reads the row depends on is the only way to actually LOOK at the finished thing: the
// breadcrumb, reload, GitHub and settings on one line.
//
// It renders over the real new-thread form, because the row's two ends are supposed to land on that box's
// border and a row measured in a void cannot show that. The row holds the usage gauge while the rail is hidden
// (the default here): quotaGaugeHover.e2e.test.ts drives its hover and panel. The form holds the plug beside its
// model chip: agentMarksWidth.e2e.test.ts measures their line at the column's narrowest.
//
// Query params drive the states worth eyeballing:
//   ?model=opus|sonnet|codex|long|acp — the model the prompt box has selected, which picks the gauge's
//                       provider and, for Claude, its model's own weekly cap. acp: an empty dial.
//                       long: a Codex model with a name too long for the chip at 272px.
//   ?remaining=<0-100> — every window at this much left, to step the needle across the dial
//   ?state=low        — Claude in the amber warn zone, Codex critical
//   ?state=weeklywall — a HEALTHY 5h window behind a nearly-spent weekly one: the gauge reads the weekly
//   ?state=opuswall   — Opus's own weekly cap nearly spent, the general ones healthy: the gauge reads it
//                       for Opus and ignores it for Sonnet
//   ?state=signedout  — Codex signed out, which empties the dial while a Codex model is selected
//   ?state=longemail  — an account address past the popover's width, to check the truncation
//   ?state=accounts       — an account helper's accounts under Claude's windows: the one in use, one spent on
//                       its weekly and one on its 5h, one spent with no reading, one bound by a low weekly,
//                       one with no 5h reading, one whose plan has no 5h limit, one that needs a sign-in, one
//                       whose plan has ended, and an address long enough to truncate. The helper can switch to
//                       one the reader picks: it refuses the last two, and answers after ?usems (400)
//   ?state=weeklyaccounts
//                     — an account helper whose accounts report a weekly window and no 5h one: the list has one
//                       column. The helper keeps two of them back at 5%. Codex keeps its single account's bars below it
//   ?view=settings    — the phone Settings Usage group (the same card, at the phone scale) in place of the row
//   ?providers=all    — the board has run a thread on every provider the usage card knows, so it draws all four
//                       blocks: Claude, Codex, Antigravity and OpenCode
//   ?identity=loading|unavailable|gitlab|local|console
//                                  — gitlab: an owner/repo label with NO githubRepo (a non-GitHub
//                                    origin), whose crumb menu offers no GitHub link.
//                                    local: a remote-less directory. console: the Console's row,
//                                    which names the page rather than a project.
//   ?width=272                     — the column's width. 489 is the sidebar at a 1440px viewport; 272 is
//                                    its floor in the tablet band, where the crumb is what gives way.
//   ?download=live|stalled|connecting — a runtime the board opened without ("Open Frizz now"), still
//                                    downloading: the chip before the update button.
//   ?update=preparing|installing   — an update downloading ahead of its restart: the button's ring.
//   ?rail=on                       — the row while the project rail shows: the breadcrumb, no usage, no
//                                    reload, no gear (all three at the rail's foot).
//   ?font=mono                     — the stylesheet still keys its sans rules on html[data-font]; the
//                                    product pins sans, so mono is only for the day that attribute goes.

const params = new URLSearchParams(window.location.search)
const state = params.get("state") ?? "healthy"
const nowSeconds = Math.floor(Date.now() / 1000)

// Keep the two countdowns distinct, as they are across real sign-ins.
function windows(fiveHourUsed: number, weeklyUsed: number, opusUsed?: number, fiveHours = 2, weekDays = 3) {
  return [
    { key: "5h", label: "5h", usedPercent: fiveHourUsed, resetsAt: nowSeconds + Math.round(fiveHours * 3600) },
    { key: "weekly", label: "Weekly", usedPercent: weeklyUsed, resetsAt: nowSeconds + Math.round(weekDays * 86400) },
    ...(opusUsed === undefined ? [] : [{ key: "weekly-opus", label: "Weekly (Opus)", usedPercent: opusUsed, resetsAt: nowSeconds + 3 * 86400 }]),
  ]
}

const flat = params.get("remaining")
const quota =
  flat !== null
    ? {
        claude: { status: "ok", planType: "max", windows: windows(100 - Number(flat), 100 - Number(flat)) },
        codex: { status: "ok", planType: "pro", windows: windows(100 - Number(flat), 100 - Number(flat)) },
      }
    : state === "opuswall"
    ? {
        claude: { status: "ok", planType: "max", windows: windows(20, 30, 94) },
        codex: { status: "ok", planType: "pro", windows: windows(41, 29) },
      }
    : state === "low"
    ? {
        claude: { status: "ok", planType: "max", windows: windows(82, 64) },
        codex: { status: "ok", planType: "pro", windows: windows(95, 71) },
      }
    : state === "accounts"
    ? {
        claude: {
          status: "ok", planType: "max", windows: windows(17, 38, undefined, 1.25, 4.2),
          helperAccounts: {
            helper: "accounts-helper",
            active: "b",
            canUse: true,
            accounts: [
              { id: "a", label: "personal@example.com", state: "spent", detail: "weekly 100%", windows: windows(60, 100, undefined, 3.5, 1.3) },
              { id: "b", label: "work@example.com", state: "ok", windows: windows(17, 38, undefined, 1.25, 4.2) },
              { id: "c", label: "a-long-address-to-show-truncation@example.com", state: "ok", windows: windows(0, 0, undefined, 4.99, 0.999) },
              { id: "f", label: "burst@example.com", state: "spent", detail: "5h 100%", windows: windows(100, 45, undefined, 0.75, 2.4) },
              { id: "e", label: "new@example.com", state: "ok", windows: windows(0, 82, undefined, 2, 5.1).slice(1) },
              { id: "h", label: "team@example.com", state: "ok", unlimited: ["5h"], windows: windows(0, 30, undefined, 2, 3.6).slice(1) },
              { id: "g", label: "paused@example.com", state: "spent", windows: [] },
              { id: "d", label: "old@example.com", state: "needs-login", detail: "refresh token rejected", windows: [] },
              { id: "i", label: "ended@example.com", state: "error", problem: "no-plan", detail: "The plan has ended or a payment is past due. Checked again every 5 minutes.", windows: [] },
            ],
          },
        },
        codex: { status: "ok", planType: "pro", windows: windows(41, 29) },
      }
    : state === "weeklyaccounts"
    ? {
        claude: {
          status: "ok", planType: "max", windows: windows(0, 82, undefined, 2, 5.25).slice(1),
          helperAccounts: {
            helper: "accounts-helper",
            active: "a",
            accounts: [
              { id: "a", label: "work@example.com", state: "ok", windows: windows(0, 82, undefined, 2, 5.25).slice(1) },
              { id: "b", label: "personal@example.com", state: "ok", windows: windows(0, 0, undefined, 2, 6.88).slice(1) },
              { id: "c", label: "burst@example.com", state: "spent", windows: windows(0, 100, undefined, 2, 0.802).slice(1) },
              { id: "d", label: "build-team@example.org", state: "spent", windows: windows(0, 100, undefined, 2, 1.6).slice(1) },
              { id: "e", label: "test@example.com", state: "spent", windows: windows(0, 100, undefined, 2, 0.031).slice(1) },
              { id: "f", label: "archive@example.org", state: "reserved", windows: windows(0, 95, undefined, 2, 3.9).slice(1) },
              { id: "g", label: "ops@example.com", state: "reserved", windows: windows(0, 95, undefined, 2, 4.95).slice(1) },
            ],
          },
        },
        codex: { status: "ok", planType: "pro", windows: windows(41, 29) },
      }
    : state === "weeklywall"
      ? {
          claude: { status: "ok", planType: "max", windows: windows(18, 93) },
          codex: { status: "ok", planType: "pro", windows: windows(24, 88) },
        }
      : {
          claude: { status: "ok", planType: "max", windows: windows(17, 38) },
          codex: { status: "ok", planType: "pro", windows: windows(41, 29) },
        }

// `emails` is the account each credential belongs to — the popover's "signed in as who?" line. A
// signed-out provider carries none (the server omits it rather than leave a stale label under an em
// dash), and ?state=longemail pins the truncation at the popover's edge.
const emails =
  state === "signedout"
    ? { claude: "you@example.com" }
    : state === "longemail"
      ? { claude: "a.very.long.account.name@some-long-company-domain.example.com", codex: "you@example.org" }
      : { claude: "you@example.com", codex: "you@example.org" }

const auth =
  state === "signedout"
    ? { claude: "authed", codex: "signed-out", emails }
    : { claude: "authed", codex: "authed", emails }

const antigravityQuota = {
  status: "ok",
  planType: "Google AI Ultra",
  windows: [
    { key: "gemini-5h", label: "5h", usedPercent: 10, resetsAt: nowSeconds + 3600, models: ["gemini-4-neon"], group: "Gemini", span: "5h" },
    { key: "gemini-weekly", label: "Weekly", usedPercent: 8, resetsAt: nowSeconds + 4 * 86400, models: ["gemini-4-neon"], group: "Gemini", span: "weekly" },
  ],
}

// The prompt box's selection — the durable new-thread profile the gauge follows.
const model = params.get("model") ?? "opus"
const codexSlug = model === "long" ? "gpt-5.5-codex-max-preview" : "gpt-5.5-codex"
const preferences = {
  backend: model === "codex" || model === "long" ? "codex" : model === "acp" ? "acp" : "claude",
  claude: { model: model === "sonnet" ? "sonnet" : "opus", effort: "high" },
  codex: { model: codexSlug, effort: "high" },
  acp: { model: "acp:gemini" },
}
const codexModels = [{ slug: codexSlug, displayName: codexSlug, defaultEffort: "high", efforts: ["medium", "high", "xhigh"] }]

// The crumb's menu: every registered project, the grid's own cards. A stale one must be left out.
const projectCard = (slug: string, name: string, extra: Record<string, unknown> = {}) => ({
  id: `id-${slug}`, slug, name, path: `/Users/me/Documents/${slug}`, lastOpenedAt: "2026-10-26T00:00:00.000Z", stale: false, iconStatus: "none", ...extra,
})
const projects = [
  projectCard("frizz", "frizz"),
  projectCard("nub", "nub"),
  projectCard("zod", "zod"),
  projectCard("acme", "acme"),
  projectCard("gone", "gone", { stale: true }),
]

const download = params.get("download")
const downloadChips = download === "live"
  ? [{ backend: "codex", name: "Codex", state: "live", fraction: 0.64, reading: "64% · 3m", detail: "Downloading Codex 0.169.0: 223 of 348 MB · 700 KB/s · about 3m left. A new Codex thread waits for it." }]
  : download === "stalled"
    ? [{ backend: "codex", name: "Codex", state: "stalled", fraction: 0.64, reading: "stalled", detail: "Downloading Codex 0.169.0: No data for 42s · 223 MB kept. A new Codex thread waits for it." }]
    : download === "connecting"
      ? [{ backend: "codex", name: "Codex", state: "live", reading: "connecting", detail: "Downloading Codex 0.169.0. A new Codex thread waits for it." }]
      : []
const update = params.get("update")
const updateStatus = update
  ? {
      version: "0.15.55",
      updateVersion: "0.15.56",
      updateAvailable: true,
      prepareProgress: true,
      preparing: true,
      progress: {
        kind: "prepare",
        title: "Getting 0.15.56 ready",
        elapsedMs: 90_000,
        openNow: false,
        steps: update === "installing"
          ? [{ key: "release", label: "Frizz", version: "0.15.56", state: "live", note: "installing" }]
          : [
              { key: "release", label: "Frizz", version: "0.15.56", state: "done", note: "installed" },
              { key: "claude", label: "Claude Code", version: "2.1.325", state: "done", note: "on this Mac" },
              { key: "codex", label: "Downloading Codex", version: "0.169.0", state: "live", note: "41%", fraction: 0.41, meta: "143 of 348 MB · 520 KB/s · about 7m left" },
            ],
      },
    }
  : {}

const nativeFetch = window.fetch.bind(window)
window.fetch = async (input, init) => {
  const requestUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  const url = new URL(requestUrl, window.location.href)
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })
  if (url.pathname === "/_frizz/control/status") return json({ protocol: 1, state: "ready", updateRestart: true, ...updateStatus })
  if (url.pathname === "/_frizz/rpc/runtimeDownloadChips") return json({ result: downloadChips })
  // Every RPC response is the {result} envelope, never the payload bare.
  if (url.pathname === "/_frizz/rpc/quota") return json({ result: quota })
  if (url.pathname === "/_frizz/rpc/useAccount") {
    await new Promise((resolve) => setTimeout(resolve, Number(params.get("usems") ?? 400)))
    const { id } = JSON.parse(String(init?.body)) as { id: string }
    const list = quota.claude.helperAccounts!
    const account = list.accounts.find((a) => a.id === id)!
    if (account.state === "needs-login") return json({ result: { outcome: "none", reason: `${account.label} needs a sign-in: run \`accounts-helper login\`` } })
    if (account.state === "error") return json({ result: { outcome: "none", reason: `${account.label} was refused: its plan has ended or a payment is past due` } })
    list.active = id
    quota.claude.windows = account.windows
    return json({ result: { outcome: "switched", label: account.label } })
  }
  if (url.pathname === "/_frizz/rpc/authStatus") return json({ result: auth })
  if (url.pathname === "/_frizz/rpc/antigravityQuota") return json({ result: antigravityQuota })
  if (url.pathname === "/_frizz/rpc/opencodeUsage") return json({ result: { status: "ok", cost: 5.87, tokens: 807842, sessions: 3 } })
  if (url.pathname === "/_frizz/rpc/settingsGet") return json({ result: {} })
  if (url.pathname === "/_frizz/rpc/dispatchPreferencesGet") return json({ result: preferences })
  if (url.pathname === "/_frizz/rpc/projectsList") return json({ result: projects })
  // The Console's chip lists the projects with a board on the server, which these counts name.
  if (url.pathname === "/_frizz/rpc/projectsRailCounts") return json({ result: Object.fromEntries(projects.map((project) => [project.id, { queued: 0, running: 0 }])) })
  // The GitHub mark in the row (`?norepo` hides it), and the plug in the box.
  if (url.pathname === "/_frizz/rpc/githubStatus") return json({ result: { inRepo: !params.has("norepo"), authed: true } })
  if (url.pathname === "/_frizz/rpc/codexModels") return json({ result: codexModels })
  if (url.pathname === "/_frizz/rpc/claudeModels" || url.pathname === "/_frizz/rpc/acpAgents") return json({ result: [] })
  if (url.pathname === "/_frizz/rpc/mcpStatus") return json({ result: { backend: preferences.backend, supported: true, servers: [{ name: "linear", state: params.has("plugattention") ? "needs-auth" : "connected" }, { name: "sentry", state: "connected" }] } })
  if (url.pathname === "/_frizz/rpc/mcpSignInPoll") return json({ result: { state: "waiting" } })
  return nativeFetch(input, init)
}

document.documentElement.dataset.font = params.get("font") === "mono" ? "mono" : "sans"

const { StatusRow } = await import("./components/StatusRow.tsx")
const { useConsoleDispatchTarget } = await import("./components/ConsoleProjectChip.tsx")
const { DispatchForm } = await import("./components/NewThreadModal.tsx")
const { TooltipProvider } = await import("./components/Tooltip.tsx")
const { UsageCard } = await import("./components/UsageCard.tsx")
const { SettingsGroup } = await import("./components/SettingsParts.tsx")
const { store } = await import("./store.ts")
const identityMode = params.get("identity")
// The usage card draws a block for each provider a recent thread ran on (lib/usage.ts usageProviders).
const providerThreads = params.get("providers") === "all"
  ? ["claude", "codex", "antigravity", "opencode"].map((backend) => ({ slug: `ran-${backend}`, backend, lastActivityAt: new Date().toISOString() }))
  : []

// StatusRow reads identity off the store itself, so the fixture seeds the store rather
// than passing props — which is also the only way to exercise the real read path.
store.board = (identityMode === "loading"
  ? null
  : identityMode === "unavailable"
    ? { projectLabel: "", threads: [] }
    : identityMode === "local"
      ? { projectName: "scratch-pad", projectLabel: "scratch-pad", threads: [] }
      : identityMode === "gitlab"
        ? { projectName: "frizz", projectLabel: "colinhacks/frizz", projectSlug: "frizz", threads: [] }
        : { projectName: "frizz", projectLabel: "colinhacks/frizz", githubRepo: "colinhacks/frizz", projectSlug: "frizz", threads: providerThreads }) as never
const width = Number(params.get("width") ?? 489)
// The row cannot measure a rail in a fixture with none beside it, so the param answers for it, both ways:
// left to the live hook, the answer would come from this browser's localStorage mirror of the setting
// (lib/projectRail.ts), which a fixture has no business reading.
const railShown = params.get("rail") === "on"
// ?view=settings draws the phone Settings Usage group instead of the row, at ?width=390 for a phone.
const view = params.get("view")

/** The Console's row and box, with the chip ConsoleSidebar.tsx gives the box. */
function ConsoleRowAndBox() {
  const { chip } = useConsoleDispatchTarget()
  return (
    <>
      <StatusRow onConsole railShown={railShown} />
      <DispatchForm projectPicker={chip} pendingCard={false} />
    </>
  )
}

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    {/* The row's home crumb is a router Link (it hard-loaded the document until 2026-09-04), and a Link
        outside a router context throws on render. In the app the row always sits under RouterProvider;
        a MemoryRouter gives the fixture the same context without touching the address bar. */}
    <MemoryRouter>
      <TooltipProvider>
      <main className="min-h-screen bg-bg p-6 text-fg">
        {/* The sidebar column's real width at a 1440px viewport by default, so the row's split reads at the
            measure it actually ships at; `?width=272` is the column's floor. */}
        <div style={{ width }}>
          {view === "settings" ? <SettingsGroup label="Usage" phone><UsageCard phone /></SettingsGroup> : identityMode === "console" ? <ConsoleRowAndBox /> : (
            <>
              <StatusRow railShown={railShown} />
              <DispatchForm pendingCard={false} />
            </>
          )}
        </div>
      </main>
      </TooltipProvider>
    </MemoryRouter>
  </QueryClientProvider>,
)
