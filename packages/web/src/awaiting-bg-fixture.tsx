import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createRoot } from "react-dom/client"
import { MemoryRouter } from "react-router"
import type { BoardSnapshot, ThreadView as ThreadViewModel, TranscriptMessage } from "@frizz/shared"
import type { GithubRefCard } from "@frizz/shared"
import { GithubHovercards } from "./components/GithubHovercards.tsx"
import { Toaster } from "./components/Toaster.tsx"
import { ThreadView } from "./components/ChatView.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { store } from "./store.ts"
import { fixtureReopenHumanTodo, fixtureSetHumanTodo, fixtureTodos } from "./human-todos-fixture-stub.ts"
import "./styles.css"

// Browser QA for the RESTING CARD: a thread that came to rest while its OWN background work is still live
// and no human ask is outstanding renders the informational banner + the event "Snooze" button and its
// explainer (AwaitingBackgroundCard). snoozeAwaitingBackground is mocked so nothing real is hit. It is
// drawn in the thread view every surface draws; it was drawn on the queue card until the card went
// (2026-11-10).
//
// DEFAULT = THE SHELL-ONLY REST, because since 2026-08-04 that is the only shape the server actually puts
// in the queue: a rest on a live SUB-AGENT is excused from it (board.deriveNeedsYou). `?agents=1` renders
// it anyway — it is the same component and the same card, and the two voices are worth eyeballing side
// by side.

const SLUG = "awaiting-bg-demo"
const params = new URLSearchParams(location.search)
// ?watch=1 — the PR-WATCH PARK, which reaches this card as of 2026-08-13: its awaiting fence no longer
// offers a park action, so this card is where the wait is stated and its event-snooze is the one control.
// ?watch=both — a thread holding a shell AND a watcher, so the sentence has to name both kinds.
// ?watch=one — ONE green, mergeable PR and nothing else. The shape the maintainer actually meets on a
// real board, and the one they were looking at when they called the old three-line row busy (2026-08-14).
const watchMode = params.get("watch")
// THE APP RENDERS IN SANS, and the stylesheet still defaults to MONO without the attribute — a fixture
// that set neither silently took mono, which is how a glyph measured at a 0.00px residual once rode
// visibly high in the maintainer's sans window. index.html pins `data-font="sans"` since the mono
// option was dropped (2026-09-19), so this defaults the same way; `?font=mono` still shows the other.
document.documentElement.dataset.font = params.get("font") === "mono" ? "mono" : "sans"
// The card renders LIVE elapsed durations now, so a hardcoded instant reads as "550hr 27m" and the
// fixture stops being judgeable the day after it is written. Everything dates off NOW.
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
// ?all=1 — every kind at once (sub-agents AND shells AND PRs), which is the only way to see the three
// group headings together. Without it `agents=1` suppresses shells, as it always has.
const wantAll = params.get("all") === "1"
const wantAgents = wantAll || params.get("agents") === "1"
const wantWatch = wantAll || watchMode !== null
// ?steps=1 — STEPS FOR THE HUMAN (2026-10-03): a fence handing the reader things only they can do, with
// no live work beside it — the shape a worker parks on when it needs a sign-in. ?steps=titled adds the
// worker's own heading, and ?steps=earlier a list with two steps finished at earlier rests. The boxes are live because the thread rests on these steps, and
// the card's prompt box is what sends it.
const stepsMode = params.get("steps")
const LATEST_STEP = "Publish the release from the [GitHub releases page](https://github.com/acme/app/releases)."
// ?steps=body — steps with Markdown bodies under their titles (2026-11-09).
const BODY_STEPS = [
  {
    text: "Sign in to npm with the **acme-bot** account",
    body: "Run this in a terminal on this machine, then approve the browser prompt:\n\n```sh\nnpm login --auth-type=web\n```\n\n- The prompt opens in your default browser.\n- A code it refuses has expired: take the next one.",
  },
  { text: "Publish the [draft release](https://github.com/acme/app/releases)", body: "The **Publish release** button is at the bottom of the draft." },
  { text: "Reply once `npm whoami` prints `acme-bot`" },
]
const LONG_STEPS = [
  "Open [Cloudflare → R2 → API tokens](https://dash.cloudflare.com/0123456789abcdef0123456789abcdef/r2/api-tokens). If the list shows only names, click a token to see its Access Key ID.",
  "Delete the token with Access Key ID `aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa` (the old `acme-uploads-prod` key).",
  "Delete the token with Access Key ID `bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb` (the old `acme-private-prod` key).",
  "Delete the token with Access Key ID `cccccccccccccccccccccccccccccccc` (the old `acme-uploads-dev` key).",
  "Keep the two new tokens whose names end in `-2026-10-12`, and leave every other token alone. Tick the box when the three are gone.",
]
const wantSteps = stepsMode !== null
// ?remote=1 — A READ-AND-ANSWER SESSION (the supervisor's `remoteAccess`): its prompt box is the read-only
// one, with no Done and no bar Snooze, so the card keeps its own Snooze on a phone too.
const wantRemote = params.get("remote") === "1"
// ?activity=1 — the thread already parked UNTIL ACTIVITY (the card's event-snooze), so the ⋯ sheet's Snooze
// states that park and offers Wake now.
const wantActivityPark = params.get("activity") === "1"
// ?until=1 — the thread already snoozed on the CLOCK, an hour out: the snooze rung holds the slot, so the
// phone bar's verb is Done, not a second Snooze.
const wantClockPark = params.get("until") === "1"
// Shells are the DEFAULT shape; ?agents=1 swaps them for sub-agents, and ?watch=1 for a lone watcher.
// ?watching=1 — A WORKER'S OWN PARK (2026-11-13): a quiet `status: watching` fence on two timers, so the
// thread already sits in Snoozed and the card's footer states that park instead of offering a Snooze.
const wantWatching = params.get("watching") === "1"
const wantShells = wantAll || (!wantSteps && !wantAgents && !wantWatching && watchMode !== "1" && watchMode !== "one")
const shellOnly = wantShells && !wantAgents
// ?title=<text> — the WORKER'S OWN HEADING (2026-08-26), which replaces the derived "Awaiting" /
// "Background shells running". Bare `?title` seeds a heading that WRAPS at this card's narrowest (368px
// content box, i.e. a 500px viewport here), which is the case worth looking at: the cap was 40 until
// 2026-09-19 so the heading always fit one line, and cut real titles mid-thought; now the heading
// wraps and only a paragraph is trimmed (AWAITING_TITLE_MAX). The fence also carries the prose the
// card opens with, so the heading and the handoff can be judged together.
const titleParam = params.get("title")
const declaredTitle = titleParam === "" ? "Spread ask and soundness issue on two TypeScript issues" : titleParam

const tail = wantSteps
  ? "The 4.2.0 tag is cut and verified. The publish step runs as the acme-bot account, and no token for it is available to this thread."
  : shellOnly
  ? "Left the dev server and the CI poller running; I'll pick this back up when they report."
  : "Dispatched two audit sub-agents; I'll fold their findings in when they return."

const messages: TranscriptMessage[] = [
  { role: "user", text: "Refactor the pricing parser and verify it end-to-end.", tools: [], parts: [{ kind: "text", text: "Refactor the pricing parser and verify it end-to-end." }] },
  { role: "assistant", text: tail, tools: [], parts: [{ kind: "text", text: tail }] },
]

const thread = {
  id: SLUG,
  title: "Refactor the pricing parser",
  status: "active",
  mechanism: null,
  humanBlocked: false,
  needsYou: !wantWatching,
  awaitingBackground: true,
  snooze: wantActivityPark ? { kind: "activity" } : undefined,
  ...(wantClockPark ? { snooze: { kind: "until", until: new Date(Date.now() + 3_600_000).toISOString() } } : {}),
  ...(wantWatching ? { waitStatus: "watching" } : {}),
  ready: false,
  dependsOn: [],
  externalDeps: [],
  agents: [],
  errors: [],
  warnings: [],
  // `turn-idle` — the state showsRestingCard actually gates on. A plain "idle" renders the queue card
  // with NO resting card at all, which is what this fixture exists to show.
  runtime: "turn-idle",
  // The server's reading of whether anything but a person can end a park (board.wakesOnItsOwn): true for
  // every shape here with live work, which is what offers "Until activity" in the phone's ⋯ snooze sheet.
  // A steps rest waits on the reader alone.
  wakesOnItsOwn: !wantSteps,
  sessionId: "aaaaaaaa-bbbb-cccc-dddd-000000000001",
  unread: false,
  archived: false,
  hasPlan: false,
  pendingQuestion: false,
  kind: "session",
  foreign: false,
  backend: "claude",
  permissionMode: "default",
  subAgents: !wantAgents ? [] : [
    { id: "agent-a", label: "Audit the parser for edge cases", subagentType: "frizz:opus-high", startedAt: ago(2), state: "running" },
    { id: "agent-b", label: "Write property tests for the tiers", subagentType: "frizz:sonnet-high", startedAt: ago(6), state: "running" },
  ],
  // BOTH shells are always present; only ONE is declared (the fence's `shells:` below). That pairing is the
  // point — the card must list the declared one and say nothing about the dev server nobody tore down.
  bgShells: !wantShells ? [] : [
        { id: "toolu_vite", taskId: "b7k2m1xq0", label: "vite dev --host", startedAt: ago(18), state: "running" },
        { id: "toolu_ci", taskId: "bzvtnt3ig", label: "gh run watch 1842", startedAt: ago(4), state: "running" },
      ],
  // ?watch=1|both seeds FOUR PRs, one per check state, so the row's whole vocabulary is on screen at
  // once: running with counts, all-green-and-mergeable, red (whose failing jobs are now a `view failures`
  // link rather than a listed second line), and one frizz has not polled yet ("Checking…", which must not
  // read as "no checks").
  //
  // THE DECLARED SHELL WAIT rides the same array — a `watch: bzvtnt3ig` fence hint becomes a
  // `kind: "shell"` row server-side (board.fenceWatchViews). Seeded whenever shells are, because the
  // card's whole rule is that a shell is listed when the worker NAMED it: the CI poller is declared and
  // gets a row, the dev server beside it never does.
  watches: [
    ...(wantWatching
      ? [
          {
            id: "timer:demo:tmr_5f8c6757c9da", kind: "timer", target: "tmr_5f8c6757c9da", state: "armed", createdAt: ago(4),
            timer: { fireAt: new Date(Date.now() + 371 * 60_000).toISOString(), prompt: "Check whether the $10,000 SAFE wire has arrived. Read the checklist in this thread's scratch directory first." },
          },
          {
            id: "timer:demo:tmr_b17b6c892304", kind: "timer", target: "tmr_b17b6c892304", state: "armed", createdAt: ago(4),
            timer: { fireAt: new Date(Date.now() + 4301 * 60_000).toISOString(), prompt: "Check whether the $10,000 SAFE wire has arrived. Read the checklist in this thread's scratch directory first." },
          },
        ]
      : []),
    ...(wantShells
      ? [{ id: "shell:demo:bzvtnt3ig", kind: "shell", target: "bzvtnt3ig", state: "armed", createdAt: ago(4) }]
      : []),
    ...(watchMode === "one"
    ? [
        {
          id: "github:demo:colinhacks/zod#5928", kind: "github", target: "colinhacks/zod#5928", state: "armed", createdAt: ago(12),
          github: { checks: "passing", running: 0, passed: 7, failed: 0, failing: [], merge: "mergeable", state: "open", polledAt: ago(1) },
        },
      ]
    : wantWatch
    ? [
        {
          id: "github:demo:acme/app#391", kind: "github", target: "acme/app#391", state: "armed", createdAt: ago(12),
          github: { checks: "running", running: 3, passed: 12, failed: 0, failing: [], merge: "blocked", state: "open", polledAt: ago(1) },
        },
        {
          id: "github:demo:acme/app#392", kind: "github", target: "acme/app#392", state: "armed", createdAt: ago(21),
          github: { checks: "passing", running: 0, passed: 15, failed: 0, failing: [], merge: "mergeable", state: "open", polledAt: ago(1) },
        },
        {
          id: "github:demo:acme/app#393", kind: "github", target: "acme/app#393", state: "armed", createdAt: ago(33),
          github: { checks: "failing", running: 1, passed: 9, failed: 2, failing: ["lint", "e2e (chromium)"], merge: "blocked", state: "open", polledAt: ago(1) },
        },
        { id: "github:demo:acme/app#394", kind: "github", target: "acme/app#394", state: "armed", createdAt: ago(1) },
      ]
    : []),
    // ?all=1 holds a command watch and a timer too, so every kind the card and the counts over the prompt
    // box can name is on screen at once.
    ...(wantAll
      ? [
          {
            id: "command:demo:cmw_1a2b3c4d5e6f", kind: "command", target: "cmw_1a2b3c4d5e6f", state: "armed", createdAt: ago(9),
            command: { command: "npm view acme@4.2.0 version", every: "5m", expiresAt: new Date(Date.now() + 6 * 3_600_000).toISOString(), runs: 2, lastRun: { at: ago(4), outcome: "exit", exitCode: 1, output: "npm ERR! 404 No match found for version 4.2.0" } },
          },
          // …and a MONITOR (2026-11-02): the same section, named by its description, its events as status.
          {
            id: "command:demo:cmw_0a1b2c3d4e5f", kind: "command", target: "cmw_0a1b2c3d4e5f", state: "armed", createdAt: ago(14),
            command: {
              command: "tail -F /var/log/acme/deploy.log | grep --line-buffered -E 'ERROR|FATAL'", every: "0s",
              expiresAt: new Date(Date.now() + 20 * 3_600_000).toISOString(), runs: 1,
              monitor: { description: "errors in deploy.log", events: 3, lastEvent: { at: ago(2), text: "ERROR 502 from upstream api.internal" } },
            },
          },
          {
            id: "timer:demo:tmr_a1b2c3d4e5f6", kind: "timer", target: "tmr_a1b2c3d4e5f6", state: "armed", createdAt: ago(3),
            timer: { fireAt: new Date(Date.now() + 47 * 60_000).toISOString(), prompt: "Re-check the release run and the registry." },
          },
        ]
      : []),
  ],
  // The standing fence. Only seeded with ?title or ?steps, because a fence body renders as the card's
  // opening prose and the default fixture is deliberately the no-prose shape.
  ...(wantWatching ? {
    lastFence: {
      kind: "awaiting",
      body: "",
      hints: [{ kind: "timer", value: "tmr_5f8c6757c9da" }, { kind: "timer", value: "tmr_b17b6c892304" }, { kind: "status", value: "watching" }, { kind: "for", value: "1d" }],
    },
  } : wantSteps ? {
    lastFence: {
      kind: "awaiting",
      body: tail,
      hints: [
        ...(stepsMode === "titled" ? [{ kind: "title", value: "Sign in to npm so the acme 4.2.0 release can publish" }] : []),
        // ?steps=long — the shape of the card that prompted the stepper (2026-10-12): five steps, one
        // opening on a dashboard link, three carrying 32-character ids that wrap. The ids are made up.
        ...(stepsMode === "long" ? [
          { kind: "title", value: "Delete the three leaked R2 tokens" },
          ...LONG_STEPS.map((value) => ({ kind: "step", value })),
        ] : stepsMode === "body" ? [
          { kind: "title", value: "Sign in to npm so the acme 4.2.0 release can publish" },
          ...BODY_STEPS.map((step) => ({ kind: "step", value: step.text, ...(step.body ? { body: step.body } : {}) })),
        ] : stepsMode === "earlier" ? [
          { kind: "step", value: LATEST_STEP },
        ] : [
          { kind: "step", value: "Run `npm login --auth-type=web` in a terminal on this machine." },
          { kind: "step", value: "Approve the browser prompt with the **acme-bot** account." },
          { kind: "step", value: "Reply here once `npm whoami` prints `acme-bot`." },
        ]),
      ],
    },
    humanTodos: stepsMode === "earlier"
      ? [
          { id: "step-a", text: "Run `npm login --auth-type=web` in a terminal on this machine.", done: true, staged: false },
          { id: "step-b", text: "Approve the browser prompt with the **acme-bot** account.", done: true, staged: false },
          { id: "step-0", text: LATEST_STEP, done: false, staged: false },
        ]
      : stepsMode === "long"
      ? fixtureTodos(LONG_STEPS)
      : stepsMode === "body"
      ? BODY_STEPS.map((step, i) => ({ id: `step-${i}`, ...step, done: false, staged: false }))
      : fixtureTodos(["Run `npm login --auth-type=web` in a terminal on this machine.", "Approve the browser prompt with the **acme-bot** account.", "Reply here once `npm whoami` prints `acme-bot`."]),
  } : declaredTitle === null ? {} : {
    lastFence: {
      kind: "awaiting",
      body: tail,
      hints: [{ kind: "title", value: declaredTitle }, { kind: "for", value: "2h" }],
    },
  }),
  lastActivityAt: ago(1),
} as unknown as ThreadViewModel

store.board = { projectDir: "/fixture/frizz", threads: [thread] } as BoardSnapshot

// The wait ending while the page is open: the worker is running again, so its resting card leaves.
;(window as unknown as { __wakeThread: () => void }).__wakeThread = () => {
  const woken = { ...thread, runtime: "running", needsYou: false, awaitingBackground: false, subAgents: [], bgShells: [], watches: [], lastFence: undefined } as unknown as ThreadViewModel
  store.board = { projectDir: "/fixture/frizz", threads: [woken] } as BoardSnapshot
}

const transcriptPage = { messages, transcriptKey: "fixture-key", hasEarlier: false, historyLoaded: false }

// THE HOVERCARD BATCH, answered locally. Since 2026-08-25 every PR row carries `data-gh-ref`, so the
// app-wide hovercard layer opens the PR's card on it exactly as on a `#123` in prose. Only the answer is
// stubbed: the request is still harvested, batched and parsed by lib/githubHovercards.ts, so a row that
// stops stamping the attribute shows up here as a hover that opens nothing.
const HOVER_CARDS: GithubRefCard[] = [
  {
    ref: "acme/app#391", kind: "pr", repo: "acme/app", url: "https://github.com/acme/app/pull/391",
    title: "resolver: key the cache on the normalized id", body: "The lookup collided on two ids that normalize to one.",
    state: "OPEN", at: ago(240), authorLogin: "colinhacks", labels: [{ name: "bug", color: "d73a4a" }], comments: 2,
    additions: 41, deletions: 9, fetchedAt: Date.now(),
  },
  {
    ref: "colinhacks/zod#5928", kind: "pr", repo: "colinhacks/zod", url: "https://github.com/colinhacks/zod/pull/5928",
    title: "Add z.templateLiteral() recursion guard", body: "", state: "OPEN", at: ago(600), authorLogin: "colinhacks",
    labels: [], comments: 0, additions: 12, deletions: 3, fetchedAt: Date.now(),
  },
]

;(window as unknown as { __reopenHumanTodo: (id: string) => void }).__reopenHumanTodo = (id) => fixtureReopenHumanTodo(SLUG, id)

const originalFetch = window.fetch
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : (input as Request).url ?? input.toString(), location.origin)
  if (url.pathname === "/_frizz/rpc/githubRefPreview") {
    const refs: string[] = JSON.parse(url.searchParams.get("input") ?? "{}").refs ?? []
    const cards = HOVER_CARDS.filter((card) => refs.includes(card.ref)).map((card) => ({ ...card, fetchedAt: Date.now() }))
    const missing = refs.filter((ref) => !cards.some((card) => card.ref === ref))
    return new Response(JSON.stringify({ result: { cards, missing } }), { headers: { "content-type": "application/json" } })
  }
  if (url.pathname === "/_frizz/rpc/threadTranscript" || url.pathname === "/_frizz/rpc/threadTranscriptEarlier") {
    return new Response(JSON.stringify({ result: transcriptPage }), { headers: { "content-type": "application/json" } })
  }
  if (url.pathname === "/_frizz/rpc/snoozeAwaitingBackground") {
    window.dispatchEvent(new CustomEvent("fixture-rpc", { detail: { rpc: "snoozeAwaitingBackground", body: JSON.parse(String(init?.body ?? "{}")) } }))
    // A void mutation serializes as {result:null} (rpc/server.ts) — mirror that so the web client parses success.
    return new Response(JSON.stringify({ result: null }), { headers: { "content-type": "application/json" } })
  }
  // The steps' answer is an ordinary reply, so it arrives HERE, through the composer's send — recorded with
  // the exact message, so the e2e can read the words the worker would receive.
  // The reply starts the worker's turn in production, which takes the thread out of the queue; model
  // that by pruning it, so the queue's 8s un-hide guard does not bring the card back.
  if (url.pathname === "/_frizz/rpc/setHumanTodo") {
    const body = JSON.parse(String(init?.body ?? "{}"))
    window.dispatchEvent(new CustomEvent("fixture-rpc", { detail: { rpc: "setHumanTodo", body } }))
    fixtureSetHumanTodo(body)
    return new Response(JSON.stringify({ result: null }), { headers: { "content-type": "application/json" } })
  }
  if (url.pathname === "/_frizz/rpc/followUp") {
    window.dispatchEvent(new CustomEvent("fixture-rpc", { detail: { rpc: "followUp", body: JSON.parse(String(init?.body ?? "{}")) } }))
    return new Response(JSON.stringify({ result: {} }), { headers: { "content-type": "application/json" } })
  }
  if (url.pathname === "/_frizz/control/status" && wantRemote) {
    const status = { protocol: 1, state: "ready", remoteAccess: "read-and-answer", remoteHost: "studio.local" }
    return new Response(JSON.stringify(status), { headers: { "content-type": "application/json" } })
  }
  if (url.pathname === "/_frizz/rpc/setThreadSnooze") {
    window.dispatchEvent(new CustomEvent("fixture-rpc", { detail: { rpc: "setThreadSnooze", body: JSON.parse(String(init?.body ?? "{}")) } }))
    return new Response(JSON.stringify({ result: null }), { headers: { "content-type": "application/json" } })
  }
  if (url.pathname.startsWith("/_frizz/rpc/")) {
    return new Response(JSON.stringify({ result: null }), { headers: { "content-type": "application/json" } })
  }
  return originalFetch(input, init)
}

// ?phone=1 — THE PHONE'S THREAD PAGE: the thread mounted as the drawer mounts it, with an `onClose`, which
// is what turns on the phone chrome below the phone breakpoint (ChatView's `phone`). Open it at a phone
// viewport with touch, as the phone e2e tests do, to see the bottom bar's Snooze beside Done.
const wantPhone = params.get("phone") === "1"

function Fixture() {
  // A <main>, as the pane's column is: the panels that open off the prompt box take it as their boundary.
  return (
    <main className="mx-auto flex h-screen w-[760px] max-w-full flex-col border-x border-border bg-bg text-sm text-fg">
      <ThreadView slug={SLUG} onClose={wantPhone ? () => {} : undefined} />
    </main>
  )
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient()}>
    <TooltipProvider>
      {/* A SEND from this thread (the composer, with or without the steps' box ticked) marks the thread steered, and the working
          status row that then draws reads the router (StatusRow's project-scoped links) — outside a router
          context it throws on render. A MemoryRouter gives it that context without an address bar, as in
          the sidebar fixtures. */}
      <MemoryRouter>
        <Fixture />
        <GithubHovercards />
        {/* The phone's Snooze and Done answer with a toast carrying Undo, which the phone e2e taps. */}
        {wantPhone && <Toaster />}
      </MemoryRouter>
    </TooltipProvider>
  </QueryClientProvider>,
)
