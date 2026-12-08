import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createRoot } from "react-dom/client"
import { useState, type ReactNode } from "react"
import { ChevronDown, ChevronRight, ChevronUp, CircleHelp, Folders, House, PanelLeft, RefreshCw, Settings, ArrowDownNarrowWide, MessagesSquare, Rows3 } from "lucide-react"
import type { ProjectCard, QuestionAnswer, RegisteredQuestionView, SettledQuestionView, ThreadView } from "@frizz/shared"
import { SectionHeader, ThreadRow } from "./components/Sidebar.tsx"
import { ProjectSquare } from "./components/ProjectRail.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { openQuestionsOf, RegisteredQuestionStack, SettledQuestionStack, useSettledQuestions } from "./components/RegisteredQuestionCards.tsx"
import "./styles.css"

// MOCKUP SHEET — A QUESTIONS VIEW: EVERY OPEN QUESTION ON THE BOARD AS ONE SCROLLING FEED, AND SIX WAYS IN.
//
// Not shipped UI and not a test. The maintainer, 2026-12-08: "add back the queue view … show all of the open
// questions in cards … a scrolling panel of cards … I'm not sure how to enter the queue mode … give me a bunch
// of options here because it's a tricky problem … let's just make the question view like a scrollable infinite
// scroll thing right now."
//
// Every frame draws All projects, where the feed pays most, and the same feed in the pane; only the way in
// differs. The sidebar rows are the real ThreadRow and SectionHeader, and every card is the real
// RegisteredQuestionCard in the real RegisteredQuestionStack, answerable: picks stage, and Send answers greys the
// card in place against a fake server below.
//
//   nubx vite --port 5953 --strictPort   (from packages/web), then
//   http://localhost:5953/questions-view-mockup-fixture.html
document.documentElement.dataset.font = "sans"
document.documentElement.dataset.theme = "dark"

const now = Date.now()
const ago = (min: number) => new Date(now - min * 60_000).toISOString()
const age = (min: number) => (min < 60 ? `${min}m` : min < 1440 ? `${Math.floor(min / 60)}h` : `${Math.floor(min / 1440)}d`)

// ─── A fake server: Send answers records the answer, and the settled read returns it ──────────────────────

const settled = new Map<string, SettledQuestionView[]>()
const allQuestions = new Map<string, RegisteredQuestionView>()
const json = (result: unknown) => new Response(JSON.stringify({ result }), { headers: { "content-type": "application/json" } })
const originalFetch = window.fetch
window.fetch = async (input, init) => {
  // location.href, not origin: the page also ships as one file:// document, whose origin is "null".
  const url = new URL(typeof input === "string" ? input : (input as Request).url ?? input.toString(), location.href)
  if (!url.pathname.includes("/_frizz/")) return originalFetch(input, init)
  if (url.pathname.endsWith("/answerQuestions")) {
    const body = JSON.parse(String(init?.body ?? "{}")) as { slug: string; answers: QuestionAnswer[] }
    const list = settled.get(body.slug) ?? []
    for (const answer of body.answers) {
      const q = allQuestions.get(answer.questionId)
      if (q) list.push({ id: q.id, spec: q.spec, askedAt: q.askedAt, settledAt: new Date().toISOString(), answer } as SettledQuestionView)
    }
    settled.set(body.slug, list)
    return json({ answered: body.answers.map((a) => a.questionId), open: [] })
  }
  if (url.pathname.endsWith("/threadSettledQuestions")) {
    const input = JSON.parse(url.searchParams.get("input") ?? "{}") as { slug?: string }
    return json({ questions: settled.get(input.slug ?? "") ?? [], closed: [] })
  }
  return json(null)
}

// ─── The board ───────────────────────────────────────────────────────────────────────────────────────────

const project = (id: string, name: string) =>
  ({ id, slug: id, name, path: `/fixture/${id}`, lastOpenedAt: "2026-12-08T00:00:00.000Z", stale: false, iconStatus: "none" }) as unknown as ProjectCard
const FRIZZ = project("frizz", "frizz")
const PULLFROG = project("pullfrog", "pullfrog")
const ZOD = project("zod", "zod")

const base = {
  kind: "session", backend: "claude", model: "opus", titleAuto: false, humanBlocked: false, pendingAsk: false, pendingQuestion: false,
  archived: false, foreign: false, state: "open", status: "active", crashed: false, subAgents: [], agents: [], bgShells: [], dependsOn: [],
  externalDeps: [], errors: [], warnings: [], spawnedAt: ago(600),
}

interface Row {
  project: ProjectCard
  t: ThreadView
  min: number
}

let qn = 0
function q(min: number, spec: RegisteredQuestionView["spec"]): RegisteredQuestionView {
  const view: RegisteredQuestionView = { id: `qst_mock${String(++qn).padStart(4, "0")}`, askedAt: ago(min), spec, standing: true }
  allQuestions.set(view.id, view)
  return view
}
const waiting = (p: ProjectCard, id: string, title: string, min: number, questions: RegisteredQuestionView[] = []): Row => ({
  project: p,
  min,
  t: { ...base, id: `${p.slug}~${id}`, title, runtime: "turn-idle", needsYou: true, questions, lastAssistantAt: ago(min), lastActivityAt: ago(min) } as unknown as ThreadView,
})
const running = (p: ProjectCard, id: string, title: string, min: number): Row => ({
  project: p,
  min,
  t: { ...base, id: `${p.slug}~${id}`, title, runtime: "running", needsYou: false, questions: [], lastActivityAt: ago(min) } as unknown as ThreadView,
})

const QUEUE: Row[] = [
  waiting(PULLFROG, "webhooks", "Webhook retries double-count deliveries", 262, [
    q(262, {
      question: "Which customer's webhook log should the double-count fix in pullfrog/app be checked against?",
      kind: "question",
      context:
        "The fix dedupes deliveries on their id. Three customers saw double counts last week:\n\n| Customer | Doubled deliveries |\n|---|---|\n| acme-io | 412 |\n| birchwood | 38 |\n| nimbus | 7 |",
    }),
  ]),
  waiting(FRIZZ, "labels", "Prototype thread labels and sidebar label filter", 131, [
    q(131, {
      question: "Where should a thread's labels draw on its sidebar row in Frizz?",
      kind: "question",
      options: [
        { label: "After the title, as small pills", description: "Reads with the title and costs no height; three labels fit beside a 30-character title", recommended: true },
        { label: "On a second line under the title", description: "Room for any number, but every labeled row grows 16px" },
        { label: "Only in the row's hover card", description: "The rail stays names only; a label is one hover away" },
      ],
    }),
  ]),
  waiting(ZOD, "du-regression", "Triage the discriminated-union regression in 4.2", 96, [
    q(96, {
      question: "Which fixes for the zod 4.2 discriminated-union slowdown should ship in 4.2.1?",
      kind: "multi",
      context: "Parsing a 40-branch union went from 0.8ms to 31ms in 4.2.0:\n\n```ts\nconst Event = z.discriminatedUnion(\"type\", [/* 40 z.object({ type: z.literal(…) }) */])\nEvent.parse(payload) // 31ms, was 0.8ms\n```",
      options: [
        { label: "Restore the lookup table for literal discriminators", description: "Brings parsing back to 0.8ms; the cause of the slowdown", recommended: true },
        { label: "Name the failing branch in the error", description: "Asked for in colinhacks/zod#5120; 20 lines", recommended: true },
        { label: "Accept z.enum discriminators", description: "A new feature, so a minor rather than a patch" },
      ],
    }),
  ]),
  waiting(FRIZZ, "pr-269", "Review colinhacks/frizz#269: dialog height glide and icon list flash", 58, [
    q(58, {
      question: "Merge colinhacks/frizz#269, which makes the New thread dialog glide to its new height instead of jumping?",
      kind: "question",
      context: "Opening the profile grid grew the dialog by 212px in one frame. The pull request animates its height over 180ms and holds the icon list's last frame until the new one paints.",
      options: [
        { label: "Merge it", description: "Fixes the jump and the one-frame flash; 180ms matches the Settings sheet's own glide", recommended: true },
        { label: "Close it", description: "The dialog keeps jumping when the profile grid opens" },
      ],
    }),
  ]),
  waiting(PULLFROG, "secret", "Rotate the preview client secret", 41, [
    q(41, {
      question: "Revoke the old pullfrog preview client secret now that every deploy reads the new one?",
      kind: "question",
      danger: true,
      options: [
        { label: "Revoke it now", description: "All 14 preview deploys since 10:02 read the new secret, and the old one is in a public build log", recommended: true },
        { label: "Keep both for a day", description: "A deploy still holding the old secret keeps working; the leaked secret stays valid until tomorrow" },
      ],
    }),
  ]),
  waiting(FRIZZ, "quota", "Audit the quota read path", 24),
  waiting(ZOD, "changelog", "Draft the 4.2.1 changelog", 9),
]
const RUNNING: Row[] = [running(FRIZZ, "pins", "Console pins for the By status view", 1), running(PULLFROG, "verifier", "Migrate the webhook verifier", 2)]
const WITH_QUESTIONS = QUEUE.filter((r) => (r.t.questions ?? []).length > 0)
const QUESTION_COUNT = WITH_QUESTIONS.reduce((n, r) => n + (r.t.questions ?? []).length, 0)

// ─── Shared pieces ─────────────────────────────────────────────────────────────────────────────────────

function RowSquare({ p }: { p: ProjectCard }) {
  return (
    <span className="-mr-1 mt-[1.5px] shrink-0" title={p.name}>
      <ProjectSquare project={p} size={16} />
    </span>
  )
}

/** A bare icon in a hover square, as the status row's. */
function StatusIcon({ children, label, active = false, badge }: { children: ReactNode; label: string; active?: boolean; badge?: number }) {
  return (
    <span
      aria-label={label}
      title={label}
      className={`relative flex size-[26px] items-center justify-center rounded-md ${active ? "bg-hover-strong text-fg" : "text-muted-70"}`}
    >
      {children}
      {badge ? (
        <span className="absolute -right-[3px] -top-[3px] flex h-[14px] min-w-[14px] items-center justify-center rounded-full bg-accent px-[3px] text-[9.5px] font-semibold leading-none text-bg">
          {badge}
        </span>
      ) : null}
    </span>
  )
}

function StatusRowStandIn({ extra }: { extra?: ReactNode }) {
  return (
    <div className="mb-2 flex h-8 items-center justify-between px-0.5">
      <span className="flex items-center gap-1">
        <StatusIcon label="Hide sidebar">
          <PanelLeft size={15} />
        </StatusIcon>
        <StatusIcon label="Projects">
          <House size={15} />
        </StatusIcon>
      </span>
      <span className="flex items-center gap-1">
        {extra}
        <StatusIcon label="Restart">
          <RefreshCw size={15} />
        </StatusIcon>
        <StatusIcon label="Settings">
          <Settings size={15} />
        </StatusIcon>
      </span>
    </div>
  )
}

function PromptStandIn() {
  return (
    <div className="flex h-[92px] flex-col justify-between rounded-xl border border-border bg-fg/[0.025] px-3 pb-2 pt-2.5">
      <span className="flex items-center gap-2 text-[13px] text-muted-50">
        <span className="inline-flex items-center gap-1.5 rounded-md border border-border/50 py-[3px] pl-[5px] pr-2 text-[12px] leading-4 text-fg/85">
          <House size={12} className="text-muted-70" />
          Home
          <ChevronDown size={12} className="text-fg/60" />
        </span>
        Describe the task…
      </span>
      <span className="petite-caps inline-flex w-fit items-center gap-2 rounded-md border border-border/50 px-2 py-[3px] text-[11px] tracking-wide text-fg/70">
        opus 5.5 › xhigh <span className="text-muted-60">bypass</span>
      </span>
    </div>
  )
}

const CHIP = "inline-flex shrink-0 items-center whitespace-nowrap gap-1.5 rounded-md border border-border/50 py-1 pl-[5px] pr-2 text-[12px] leading-4 text-fg/90"
function ChipStandIn({ icon, children, open = false }: { icon: ReactNode; children: ReactNode; open?: boolean }) {
  return (
    <span className={`${CHIP} ${open ? "bg-hover-strong" : ""}`}>
      <span className="flex text-muted-70">{icon}</span>
      {children}
      <ChevronDown size={13} className="-ml-[1.5px] text-fg/65" />
    </span>
  )
}

const Rule = () => <hr className="my-3 border-border/50" />

/** The thread bands, as All projects draws them by status. */
function ThreadBands({ activeId }: { activeId?: string }) {
  return (
    <>
      <SectionHeader label="Queue" count={QUEUE.length} />
      {QUEUE.map((r) => (
        <ThreadRow key={r.t.id} t={r.t} active={r.t.id === activeId} restedAge leading={<RowSquare p={r.project} />} />
      ))}
      <Rule />
      <SectionHeader label="Running" count={RUNNING.length} collapsed={false} onToggle={() => {}} />
      {RUNNING.map((r) => (
        <ThreadRow key={r.t.id} t={r.t} leading={<RowSquare p={r.project} />} />
      ))}
      <Rule />
      <SectionHeader label="Done" count={463} collapsed onToggle={() => {}} />
    </>
  )
}

/** One row per open question: the questions mode's list, a table of contents for the feed beside it. */
function QuestionBands() {
  return (
    <>
      {WITH_QUESTIONS.map((r, i) => (
        <section key={r.t.id} className={i > 0 ? "mt-2" : ""}>
          <div className="flex min-w-0 items-start gap-2 pb-[2px] pl-5 pr-1.5 pt-1">
            <span className="mt-[1.5px] shrink-0">
              <ProjectSquare project={r.project} size={16} />
            </span>
            <span className="min-w-0 flex-1 truncate text-[12px] leading-[19px] text-muted-70">{r.t.title}</span>
            <span className="shrink-0 text-[11px] leading-[19px] text-muted-60">{age(r.min)}</span>
          </div>
          {(r.t.questions ?? []).map((question) => (
            <div
              key={question.id}
              className={`relative flex min-w-0 items-start gap-2 rounded-md pb-1 pl-5 pr-1.5 pt-1 ${i === 0 ? "rounded-l-none bg-hover" : ""}`}
            >
              {i === 0 ? <span className="absolute inset-y-0 left-0 w-[2px] bg-accent" /> : null}
              <span className="flex h-[19px] w-4 shrink-0 items-center justify-center text-muted-70">
                <CircleHelp size={13} />
              </span>
              <span className="line-clamp-2 min-w-0 flex-1 text-[13px] leading-[19px] text-fg/90">{question.spec.question}</span>
            </div>
          ))}
        </section>
      ))}
    </>
  )
}

// ─── The feed: the pane, whatever the way in ───────────────────────────────────────────────────────────

function FeedGroup({ r, current }: { r: Row; current: boolean }) {
  const answered = useSettledQuestions(r.t)
  const open = openQuestionsOf(r.t, answered)
  return (
    <section className="relative">
      {current ? <span className="absolute -left-5 inset-y-0 w-[2px] rounded-full bg-accent/70" /> : null}
      <div className="mb-2 flex min-w-0 items-baseline gap-2">
        <span className="relative top-[3px] shrink-0">
          <ProjectSquare project={r.project} size={16} />
        </span>
        <a href="#" onClick={(e) => e.preventDefault()} className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg/90 hover:underline">
          {r.t.title}
        </a>
        <span className="shrink-0 text-[11.5px] text-muted-60">{age(r.min)}</span>
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        {answered.length > 0 && <SettledQuestionStack questions={answered} />}
        {open.length > 0 && <RegisteredQuestionStack thread={r.t} questions={open} />}
      </div>
    </section>
  )
}

function Feed() {
  return (
    <main className="flex h-full w-[700px] shrink-0 flex-col border-x border-border bg-panel">
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-border px-5">
        <span className="flex items-baseline gap-1.5 text-[13px] font-medium text-fg/90">
          <CircleHelp size={14} className="relative top-[2px] text-accent" />
          <span className="tabular-nums">{QUESTION_COUNT}</span> questions
        </span>
        <span className="flex items-center gap-0.5 text-muted-60">
          <span className="flex size-6 items-center justify-center rounded-md hover:bg-hover" title="Previous question (k)">
            <ChevronUp size={14} />
          </span>
          <span className="flex size-6 items-center justify-center rounded-md hover:bg-hover" title="Next question (j)">
            <ChevronDown size={14} />
          </span>
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-8 pb-24 pt-6">
        <div className="flex flex-col gap-9">
          {WITH_QUESTIONS.map((r, i) => (
            <FeedGroup key={r.t.id} r={r} current={i === 0} />
          ))}
        </div>
      </div>
    </main>
  )
}

/** The project rail, for the option that puts the way in there. */
function RailStandIn() {
  return (
    <div className="flex h-full w-[57px] shrink-0 flex-col items-center gap-2.5 border-r border-border/60 pt-4">
      <span className="relative flex size-9 items-center justify-center rounded-[10px] bg-hover-strong text-fg ring-1 ring-accent/60">
        <MessagesSquare size={17} />
        <span className="absolute -right-1 -top-1 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-accent px-[3px] text-[9.5px] font-semibold leading-none text-bg">
          {QUESTION_COUNT}
        </span>
      </span>
      <span className="flex size-9 items-center justify-center rounded-[10px] border border-border/70 text-muted-70">
        <Folders size={16} />
      </span>
      <span className="my-0.5 h-px w-6 bg-border" />
      {[FRIZZ, PULLFROG, ZOD].map((p) => (
        <span key={p.id} className="flex size-9 items-center justify-center">
          <ProjectSquare project={p} size={32} />
        </span>
      ))}
    </div>
  )
}

// ─── The options ───────────────────────────────────────────────────────────────────────────────────────

interface Option {
  key: string
  title: string
  pitch: string
  notes: string[]
  sidebar: ReactNode
  rail?: boolean
  statusExtra?: ReactNode
}

const QUESTIONS_ROW = (
  <div className="relative mb-1 flex min-w-0 items-start gap-2 rounded-md rounded-l-none bg-hover pb-1 pl-5 pr-1.5 pt-1">
    <span className="absolute inset-y-0 left-0 w-[2px] bg-accent" />
    <span className="flex h-[19px] w-4 shrink-0 items-center justify-center text-fg/80">
      <MessagesSquare size={14} />
    </span>
    <span className="min-w-0 flex-1 text-[13px] leading-[19px] text-fg">Questions</span>
    <span className="shrink-0 text-[11.5px] leading-[19px] tabular-nums text-muted-60">{QUESTION_COUNT}</span>
  </div>
)

const TABS = (
  <div className="mx-0.5 mb-3 flex gap-[3px] rounded-[10px] border border-border bg-fg/[0.03] p-[3px]">
    <span className="flex h-[26px] flex-1 items-center justify-center rounded-md text-[12.5px] font-medium text-muted-70">Threads</span>
    <span className="flex h-[26px] flex-1 items-center justify-center gap-1.5 rounded-md bg-elevated text-[12.5px] font-medium text-fg shadow-sm shadow-shadow-ink/30">
      Questions <span className="tabular-nums text-muted-60">{QUESTION_COUNT}</span>
    </span>
  </div>
)

const CHIPS = (lead?: ReactNode) => (
  <div className="mb-3 flex items-center gap-1.5 pl-5">
    {lead}
    <ChipStandIn icon={<Rows3 size={13} />}>By status</ChipStandIn>
    <ChipStandIn icon={<ArrowDownNarrowWide size={13} />}>Oldest first</ChipStandIn>
  </div>
)

const OPTIONS: Option[] = [
  {
    key: "A",
    title: "A row at the top of the list",
    pitch: "“Questions” sits above the Queue band and opens the feed in the pane, the way a thread's row opens its thread.",
    notes: ["Nothing new to learn: a row, a count, a pane.", "A link, so ⌘-click opens the feed in a tab.", "Grayed with no count when nothing is open; never disappears."],
    sidebar: (
      <>
        {CHIPS()}
        {QUESTIONS_ROW}
        <Rule />
        <ThreadBands />
      </>
    ),
  },
  {
    key: "B",
    title: "A mode chip beside By status",
    pitch: "A third chip, Threads ▾ / Questions ▾. In Questions mode the sidebar lists every question and the pane is the feed they jump to.",
    notes: ["The switch you suggested, in the chip row All projects already has.", "The sidebar becomes the feed's table of contents.", "Two clicks to get there (open the chip, pick)."],
    sidebar: (
      <>
        {CHIPS(<ChipStandIn icon={<MessagesSquare size={13} />}>Questions</ChipStandIn>)}
        <QuestionBands />
      </>
    ),
  },
  {
    key: "C",
    title: "Two tabs under the prompt box",
    pitch: "Threads | Questions, always both on screen, one click either way. The sidebar's list follows the tab, as in B.",
    notes: ["One click, and the count is always visible.", "This is the segmented-control shape the chips replaced on 2026-11-03.", "Costs a full-width row above every band."],
    sidebar: (
      <>
        {TABS}
        <QuestionBands />
      </>
    ),
  },
  {
    key: "D",
    title: "An icon in the status row",
    pitch: "A questions icon beside Restart and Settings, wearing the count. Pressed, the pane shows the feed; the sidebar stays the thread list.",
    notes: ["Reachable from every board without scrolling the sidebar.", "Smallest footprint.", "The status row's icons are all machine controls today; this would be the first view switch among them."],
    statusExtra: (
      <StatusIcon label="Questions" active badge={QUESTION_COUNT}>
        <MessagesSquare size={15} />
      </StatusIcon>
    ),
    sidebar: (
      <>
        {CHIPS()}
        <ThreadBands />
      </>
    ),
  },
  {
    key: "E",
    title: "No control: the empty pane is the feed",
    pitch: "With no thread open, the pane shows every question instead of “5 threads are waiting on you · Open first item”. Esc or the project name gets back to it.",
    notes: ["Adds no control at all.", "The first thing a board shows becomes the work itself.", "From inside a thread there is no visible door back: only Esc or the project crumb."],
    sidebar: (
      <>
        {CHIPS()}
        <ThreadBands />
      </>
    ),
  },
  {
    key: "F",
    title: "A tile at the head of the project rail",
    pitch: "A questions tile above All projects on the far-left rail, badged with the count across every project. It opens All projects' feed.",
    notes: ["One place for every project's questions, from any page.", "The rail can be hidden, and a phone has none.", "Beside All projects, which already means “everything at once”."],
    rail: true,
    sidebar: (
      <>
        {CHIPS()}
        <ThreadBands />
      </>
    ),
  },
]

function Frame({ option }: { option: Option }) {
  return (
    <div data-option-frame={option.key} className="flex h-[780px] w-[1180px] overflow-hidden rounded-xl border border-border bg-bg">
      {option.rail ? <RailStandIn /> : null}
      <div className="flex min-w-0 flex-1 justify-center">
        <aside className="flex w-[360px] shrink-0 flex-col overflow-hidden px-4 py-3">
          <StatusRowStandIn extra={option.statusExtra} />
          <PromptStandIn />
          <div className="mt-4 min-h-0 flex-1 overflow-y-auto">{option.sidebar}</div>
        </aside>
        <Feed />
      </div>
    </div>
  )
}

function Sheet() {
  const [light, setLight] = useState(false)
  return (
    <div className="min-h-screen bg-bg px-10 py-9 text-fg">
      <div className="flex max-w-[1180px] items-start justify-between gap-6">
        <div>
          <h1 className="text-[22px] font-semibold">A questions view, and six ways into it</h1>
          <p className="mt-1.5 max-w-[860px] text-[13.5px] leading-[20px] text-muted-70">
            The pane is the same in every frame: every open question on the board, one scrolling feed, grouped under its thread's title, oldest
            first. Each card answers in place (try it: pick, then Send answers, and the card stays where it was, answered). j and k, or the arrows in
            its header, step from question to question. Only the way in differs.
          </p>
        </div>
        <button
          type="button"
          className="shrink-0 rounded-md border border-border px-2.5 py-1 text-[12.5px] text-fg/85 hover:bg-hover"
          onClick={() => {
            document.documentElement.dataset.theme = light ? "dark" : "light"
            setLight(!light)
          }}
        >
          {light ? "Dark theme" : "Light theme"}
        </button>
      </div>
      {OPTIONS.map((option) => (
        <section key={option.key} data-option={option.key} className="mt-12">
          <h2 className="flex items-baseline gap-2.5 text-[17px] font-semibold">
            <span className="text-accent">{option.key}</span>
            {option.title}
          </h2>
          <p className="mt-1 max-w-[900px] text-[13.5px] leading-[20px] text-fg/80">{option.pitch}</p>
          <ul className="mb-4 mt-1.5 flex max-w-[1000px] flex-wrap gap-x-6 gap-y-0.5 text-[12.5px] text-muted-70">
            {option.notes.map((note) => (
              <li key={note} className="flex items-baseline gap-1.5">
                <ChevronRight size={11} className="relative top-[1px] shrink-0" />
                {note}
              </li>
            ))}
          </ul>
          <Frame option={option} />
        </section>
      ))}
    </div>
  )
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <TooltipProvider>
      <Sheet />
    </TooltipProvider>
  </QueryClientProvider>,
)
