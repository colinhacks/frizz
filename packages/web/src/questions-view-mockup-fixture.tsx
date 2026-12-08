import * as RadixDropdown from "@radix-ui/react-dropdown-menu"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createRoot } from "react-dom/client"
import { useMemo, useRef, useState, type ReactNode } from "react"
import { ArrowDownNarrowWide, ArrowDownWideNarrow, Check, ChevronDown, ChevronUp, CircleHelp, Folders, House, List, PanelLeft, RefreshCw, Rows3, Settings, X } from "lucide-react"
import type { ProjectCard, QuestionAnswer, RegisteredQuestionView, SettledQuestionView, ThreadView } from "@frizz/shared"
import { SectionHeader, ThreadRow } from "./components/Sidebar.tsx"
import { ProjectSquare } from "./components/ProjectRail.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { RegisteredQuestionStack, useRegisteredAnswering, useSettledQuestions } from "./components/RegisteredQuestionCards.tsx"
import { QuestionBody, questionKindOf } from "./components/QuestionBlockCard.tsx"
import { TranscriptCard } from "./components/TranscriptCard.tsx"
import { LinkedHtml } from "./components/LinkedHtml.tsx"
import { useInlineMarkdownHtml } from "./lib/useMarkdown.ts"
import { ROOT_PATH, settledQuestionNodes, toParsedQuestion } from "./lib/registeredQuestion.ts"
import { OPAQUE_PORTAL_SURFACE_CLASS } from "./lib/overlaySurface.ts"
import "./styles.css"

// MOCKUP SHEET — THE QUESTIONS VIEW AS A VIEW CHIP BESIDE THE QUEUE'S ORDER, AND A CARD PER QUESTION.
//
// Not shipped UI and not a test. The maintainer, 2026-12-08, of the Questions row at the head of the sidebar's
// list: "a little too advanced to be as prominent as these … it just needs to be like a sibling thing with the
// oldest first to newest first … a view switcher between like threads versus questions. Mock that up." And of
// the feed: "Not a huge fan of the yellow left padding … a separate card for each question … a little header
// that says question in it … make the question title itself like cleanly rendered."
//
// The sidebar rows are the real ThreadRow and SectionHeader, the chips are the real chips' classes and Radix
// menu, and every card is built from the real QuestionBody and TranscriptCard, answerable: picks stage, and
// Send answer greys the card in place against a fake server below. The chips work: the view chip switches the
// list and the pane, and the order chip reorders both lists and the feed.
//
//   nubx vite --port 5953 --strictPort   (from packages/web), then
//   http://localhost:5953/questions-view-mockup-fixture.html
document.documentElement.dataset.font = "sans"
document.documentElement.dataset.theme = "dark"

const now = Date.now()
const ago = (min: number) => new Date(now - min * 60_000).toISOString()
const age = (min: number) => (min < 60 ? `${min}m` : min < 1440 ? `${Math.floor(min / 60)}h` : `${Math.floor(min / 1440)}d`)

// ─── A fake server: Send answer records the answer, and the settled read returns it ───────────────────────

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

// Oldest first.
const QUEUE: Row[] = [
  waiting(PULLFROG, "webhooks", "Webhook retries double-count deliveries", 262, [
    q(262, {
      question: "Which customer's webhook log should the double-count fix in pullfrog/app be checked against?",
      kind: "question",
      context:
        "The fix dedupes deliveries on their id. Three customers saw double counts last week:\n\n| Customer | Doubled deliveries |\n|---|---|\n| acme-io | 412 |\n| birchwood | 38 |\n| nimbus | 7 |",
    }),
  ]),
  waiting(FRIZZ, "settings-store", "Move settings out of the JSON file", 180, [
    q(180, {
      question: "Should Frizz's settings store use SQLite or keep `settings.json`?",
      kind: "question",
      context: "Settings are read on every request and written by the server and by every worker's `frizzctl` calls.\n\n| Store | Survives a crash mid-write | Concurrent writers |\n|---|---|---|\n| SQLite | yes | safe |\n| JSON file | no | last write wins |",
      options: [
        { label: "SQLite", description: "Every worker writes settings at once, and only SQLite survives a crash mid-write", recommended: true },
        { label: "Keep the JSON file", description: "No dependency and hand-editable, but the last of two concurrent writes wins" },
      ],
    }),
    q(179, {
      question: "Keep reading `settings.json` for one release after the move to SQLite?",
      kind: "question",
      options: [
        { label: "Read it once and import it", description: "A machine upgrading from any release keeps its settings, and the file is never read again", recommended: true },
        { label: "Drop it", description: "Simpler, but every upgraded machine starts on default settings" },
      ],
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
  waiting(FRIZZ, "flaky-e2e", "Triage the four flaky e2e tests", 75, [
    q(75, {
      question: "Which of Frizz's four flaky browser tests should be quarantined until their fixes land?",
      kind: "multi",
      options: [
        { label: "`threadSurfaceFileDrop.e2e`: the drop target", description: "Failed 6 of 40 runs; the fix is a day away", recommended: true },
        { label: "`stackingOrder.e2e`: the toast over the sheet", description: "Failed 4 of 40 runs; a timer race", recommended: true },
        { label: "`mobileThreadBack.e2e`: Back from a thread", description: "Failed once in 40; the only check on the phone's Back" },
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

type Order = "fifo" | "lifo"
type View = "threads" | "questions"
interface Board {
  queue: Row[]
  running: Row[]
  squares: boolean
}
const PROJECT_BOARD: Board = { queue: QUEUE.filter((r) => r.project === FRIZZ), running: RUNNING.filter((r) => r.project === FRIZZ), squares: false }
const ALL_PROJECTS: Board = { queue: QUEUE, running: RUNNING, squares: true }
const ordered = (rows: Row[], order: Order) => (order === "fifo" ? rows : [...rows].reverse())
const withQuestions = (rows: Row[]) => rows.filter((r) => (r.t.questions ?? []).length > 0)
const questionCount = (rows: Row[]) => rows.reduce((n, r) => n + (r.t.questions ?? []).length, 0)

// ─── The sidebar's chips: the real chips' classes and menu ────────────────────────────────────────────────

const CHIP =
  "group inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md border border-border/50 bg-transparent py-1 pl-[3.5px] pr-2 text-left text-[12px] leading-4 text-fg/90 outline-none transition-colors hover:bg-hover-strong data-[state=open]:bg-hover-strong"

interface Choice<V extends string> {
  value: V
  label: string
  icon: ReactNode
  count?: number
}

function ViewChip<V extends string>({ name, value, choices, onPick, kind }: { name: string; value: V; choices: Choice<V>[]; onPick: (v: V) => void; kind: string }) {
  const current = choices.find((c) => c.value === value) ?? choices[0]!
  return (
    <RadixDropdown.Root modal={false}>
      <RadixDropdown.Trigger asChild>
        <button type="button" aria-label={`${name}: ${current.label}`} data-rail-view-chip={kind} className={CHIP}>
          <span className="-mr-[1.5px] flex shrink-0 items-center text-muted-70">{current.icon}</span>
          <span className="min-w-0 truncate">{current.label}</span>
          <ChevronDown aria-hidden size={13} className="-ml-[1.5px] shrink-0 text-fg/65 transition-transform group-data-[state=open]:rotate-180" />
        </button>
      </RadixDropdown.Trigger>
      <RadixDropdown.Portal>
        <RadixDropdown.Content
          align="start"
          side="bottom"
          sideOffset={5}
          collisionPadding={8}
          className={`${OPAQUE_PORTAL_SURFACE_CLASS} min-w-[168px] overflow-hidden rounded-lg p-1.5`}
        >
          {choices.map((c) => (
            <RadixDropdown.Item
              key={c.value}
              onSelect={() => onPick(c.value)}
              data-rail-view-option={c.value}
              className={`flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[12.5px] outline-none data-[highlighted]:bg-panel-2 data-[highlighted]:text-fg ${c.value === value ? "text-fg" : "text-fg/80"}`}
            >
              <span className="flex w-4 shrink-0 items-center justify-center text-muted-70">{c.icon}</span>
              <span className="min-w-0 flex-1 truncate">{c.label}</span>
              {c.count !== undefined && <span className="shrink-0 tabular-nums text-[11.5px] text-muted-60">{c.count}</span>}
              <Check aria-hidden size={13} className={c.value === value ? "shrink-0 text-fg/70" : "invisible shrink-0"} />
            </RadixDropdown.Item>
          ))}
        </RadixDropdown.Content>
      </RadixDropdown.Portal>
    </RadixDropdown.Root>
  )
}

function RailChips({ view, onView, order, onOrder, count, console: onConsole }: { view: View; onView: (v: View) => void; order: Order; onOrder: (o: Order) => void; count: number; console: boolean }) {
  const [group, setGroup] = useState<"status" | "project">("status")
  return (
    <div className="mb-3 flex min-w-0 shrink-0 items-center gap-1.5 pl-5">
      <ViewChip
        kind="view"
        name="Show"
        value={view}
        onPick={onView}
        choices={[
          { value: "threads", label: "Threads", icon: <List size={13} aria-hidden /> },
          { value: "questions", label: "Questions", icon: <CircleHelp size={13} aria-hidden />, count },
        ]}
      />
      {onConsole && (
        <ViewChip
          kind="group"
          name="Group"
          value={group}
          onPick={setGroup}
          choices={[
            { value: "status", label: "By status", icon: <Rows3 size={13} aria-hidden /> },
            { value: "project", label: "By project", icon: <Folders size={13} aria-hidden /> },
          ]}
        />
      )}
      <ViewChip
        kind="order"
        name="Order"
        value={order}
        onPick={onOrder}
        choices={[
          { value: "fifo", label: "Oldest first", icon: <ArrowDownNarrowWide size={13} aria-hidden /> },
          { value: "lifo", label: "Newest first", icon: <ArrowDownWideNarrow size={13} aria-hidden /> },
        ]}
      />
    </div>
  )
}

// ─── The sidebar's lists ──────────────────────────────────────────────────────────────────────────────────

function RowSquare({ p }: { p: ProjectCard }) {
  return (
    <span className="-mr-1 mt-[1.5px] shrink-0" title={p.name}>
      <ProjectSquare project={p} size={16} />
    </span>
  )
}

const Rule = () => <hr className="my-3 border-border/50" />

function ThreadBands({ board, order, activeId, onOpen }: { board: Board; order: Order; activeId: string | null; onOpen: (id: string) => void }) {
  const leading = (r: Row) => (board.squares ? <RowSquare p={r.project} /> : undefined)
  return (
    <div onClickCapture={(e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>("[data-sidebar-item]")
      if (!row) return
      e.preventDefault()
      e.stopPropagation()
      onOpen(row.dataset.sidebarItem!)
    }}>
      <SectionHeader label="Queue" count={board.queue.length} />
      {ordered(board.queue, order).map((r) => (
        <ThreadRow key={r.t.id} t={r.t} active={r.t.id === activeId} restedAge leading={leading(r)} />
      ))}
      <Rule />
      <SectionHeader label="Running" count={board.running.length} collapsed={false} onToggle={() => {}} />
      {board.running.map((r) => (
        <ThreadRow key={r.t.id} t={r.t} leading={leading(r)} />
      ))}
      <Rule />
      <SectionHeader label="Done" count={463} collapsed onToggle={() => {}} />
    </div>
  )
}

/** Questions view: the list is the questions, under their threads' titles, a table of contents for the feed. */
function QuestionList({ board, order, current, onPick }: { board: Board; order: Order; current: string | null; onPick: (id: string) => void }) {
  return (
    <>
      {ordered(withQuestions(board.queue), order).map((r, i) => (
        <section key={r.t.id} className={i > 0 ? "mt-2.5" : ""}>
          <div className="flex min-w-0 items-start gap-2 pb-[2px] pl-5 pr-1.5 pt-1">
            {board.squares && <RowSquare p={r.project} />}
            <span className="min-w-0 flex-1 truncate text-[12px] leading-[19px] text-muted-70">{r.t.title}</span>
            <span className="shrink-0 text-[10.5px] leading-[19px] tabular-nums text-muted-55">{age(r.min)}</span>
          </div>
          {(r.t.questions ?? []).map((question) => {
            const active = question.id === current
            return (
              <button
                type="button"
                key={question.id}
                onClick={() => onPick(question.id)}
                className={`relative flex w-full min-w-0 items-start gap-2 rounded-md pb-1 pl-5 pr-1.5 pt-1 text-left transition-colors ${active ? "rounded-l-none bg-hover" : "hover:bg-hover"}`}
              >
                {active ? <span className="absolute inset-y-0 left-0 w-[2px] bg-accent" /> : null}
                {/* 0.38px high centered in the line box (sans, dsf 2); the built row would take onCapBand. */}
                <span className="flex h-[19px] w-4 shrink-0 translate-y-[0.375px] items-center justify-center text-muted-70">
                  <CircleHelp size={13} />
                </span>
                <QuestionLine md={question.spec.question} />
              </button>
            )
          })}
        </section>
      ))}
    </>
  )
}

function QuestionLine({ md }: { md: string }) {
  const html = useInlineMarkdownHtml(md)
  return <LinkedHtml as="span" className="md-inline line-clamp-2 min-w-0 flex-1 text-[13px] leading-[19px] text-fg/90" html={html} />
}

// ─── The pane ─────────────────────────────────────────────────────────────────────────────────────────────

/** One question, one card: the kind line names its thread, the question is the card's title, and the card
 *  sends its own answer. */
function FeedCard({ r, question, square, onFocus }: { r: Row; question: RegisteredQuestionView; square: boolean; onFocus: () => void }) {
  // The card's own answering state, over a thread holding this question alone, so its Send sends this answer.
  const thread = useMemo(() => ({ ...r.t, questions: [question] }) as ThreadView, [r.t, question])
  const a = useRegisteredAnswering(thread)
  const done = useSettledQuestions(r.t).find((s) => s.id === question.id)
  const root = useMemo(() => toParsedQuestion(question.spec).question, [question.spec])
  const settledRoot = useMemo(() => (done ? settledQuestionNodes(done.spec, done.answer)[0] : undefined), [done])
  const titleHtml = useInlineMarkdownHtml(question.spec.question)
  const kind = questionKindOf(root)
  const multi = root.kind === "multi"
  const untitled = { ...root, contextMd: "" }
  return (
    <article data-feed-card={question.id} onPointerDownCapture={onFocus} className="min-w-0 scroll-mt-6">
      <TranscriptCard
        tone={root.danger && !done ? "risk" : "neutral"}
        surface="question"
        icon={done ? Check : kind.icon}
        kind={
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0">{done ? "Answered" : kind.label}</span>
            <span className="shrink-0 font-normal text-muted-50">·</span>
            {square && <ProjectSquare project={r.project} size={14} />}
            <a href="#" onClick={(e) => e.preventDefault()} className="min-w-0 truncate font-normal text-muted-70 hover:text-fg hover:underline">
              {r.t.title}
            </a>
          </span>
        }
        label={<span data-feed-title=""><LinkedHtml as="span" className={`md-inline ${done ? "text-muted" : ""}`} html={titleHtml} /></span>}
        aside={
          <span className="flex items-center gap-3">
            <span className="text-[11.5px] font-normal tabular-nums text-muted-60">{age(r.min)}</span>
            {!done && !root.danger && (
              <button type="button" aria-label="Dismiss this question" className="-mx-2 -my-1 flex rounded-md p-1 text-muted-70 hover:bg-hover-strong hover:text-fg">
                <X size={16} />
              </button>
            )}
          </span>
        }
      >
        {done && settledRoot ? (
          <QuestionBody question={{ ...settledRoot.question, contextMd: "" }} settled={settledRoot.settled} groupLabel="Answered question" />
        ) : (
          <>
            <QuestionBody
              question={untitled}
              groupLabel={kind.label}
              interactive={{
                answer: a.answerFor(question, ROOT_PATH),
                onChip: (i) => a.onChip(question, ROOT_PATH, multi, i),
                onText: (text) => a.onText(question, ROOT_PATH, multi, text),
                onSubmit: a.submit,
              }}
            />
            <div className="-mx-4 mt-4 flex items-center gap-3 border-t border-border px-4 pt-3.5">
              <button
                type="button"
                disabled={a.staged === 0 || a.sending}
                onClick={a.submit}
                onMouseDown={(e) => e.preventDefault()}
                className="button-outline rounded-md bg-fg px-3 py-1.5 text-[12px] font-medium text-bg outline-none transition-all hover:opacity-90 active:scale-95 disabled:opacity-30"
              >
                Send answer
              </button>
              {a.sending && <span className="text-[11.5px] text-muted">Sending…</span>}
            </div>
          </>
        )}
      </TranscriptCard>
    </article>
  )
}

function Feed({ board, order, current, setCurrent }: { board: Board; order: Order; current: string | null; setCurrent: (id: string) => void }) {
  const items = ordered(withQuestions(board.queue), order).flatMap((r) => (r.t.questions ?? []).map((question) => ({ r, question })))
  const scroller = useRef<HTMLDivElement>(null)
  const step = (delta: 1 | -1) => {
    const i = Math.max(0, items.findIndex((x) => x.question.id === current))
    const next = items[Math.min(items.length - 1, Math.max(0, i + delta))]
    if (!next) return
    setCurrent(next.question.id)
    scroller.current?.querySelector(`[data-feed-card="${next.question.id}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" })
  }
  return (
    <main className="flex h-full w-[700px] shrink-0 flex-col border-x border-border bg-panel">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-5">
        <h2 className="text-[15px] font-semibold">{items.length} questions</h2>
        <span className="flex items-center gap-0.5 text-muted-60">
          <button type="button" onClick={() => step(-1)} className="flex size-7 items-center justify-center rounded-md hover:bg-hover hover:text-fg" title="Previous question (k)">
            <ChevronUp size={15} />
          </button>
          <button type="button" onClick={() => step(1)} className="flex size-7 items-center justify-center rounded-md hover:bg-hover hover:text-fg" title="Next question (j)">
            <ChevronDown size={15} />
          </button>
        </span>
      </div>
      <div ref={scroller} data-feed-scroller className="min-h-0 flex-1 overflow-y-auto px-8 pb-[40vh] pt-6">
        <div className="flex flex-col gap-5">
          {items.map(({ r, question }) => (
            <FeedCard key={question.id} r={r} question={question} square={board.squares} onFocus={() => setCurrent(question.id)} />
          ))}
        </div>
      </div>
    </main>
  )
}

/** Threads view: the open thread, as far as the mock needs it. */
function ThreadStandIn({ r }: { r: Row }) {
  return (
    <main className="flex h-full w-[700px] shrink-0 flex-col border-x border-border bg-panel">
      <div className="flex h-12 shrink-0 flex-col justify-center border-b border-border px-5">
        <h2 className="truncate text-[15px] font-semibold leading-5">{r.t.title}</h2>
        <span className="text-[11.5px] text-muted-60">Last active {age(r.min)} ago</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-8 pb-24 pt-6">
        <p className="mb-4 text-[14px] leading-[22px] text-fg/85">
          The settings file is written by the server and by every worker's <code className="rounded bg-fg/[0.06] px-1 font-mono text-[12.5px]">frizzctl</code> calls,
          and two writes within the same tick lose one of them. Two decisions before the move:
        </p>
        <RegisteredQuestionStack thread={r.t} />
      </div>
    </main>
  )
}

// ─── Frames ───────────────────────────────────────────────────────────────────────────────────────────────

function StatusIcon({ children, label }: { children: ReactNode; label: string }) {
  return (
    <span aria-label={label} title={label} className="relative flex size-[26px] items-center justify-center rounded-md text-muted-70">
      {children}
    </span>
  )
}

function StatusRowStandIn() {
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

function PromptStandIn({ squares }: { squares: boolean }) {
  return (
    <div className="flex h-[92px] flex-col justify-between rounded-xl border border-border bg-fg/[0.025] px-3 pb-2 pt-2.5">
      <span className="flex items-center gap-2 text-[13px] text-muted-50">
        {squares && (
          <span className="inline-flex items-center gap-1.5 rounded-md border border-border/50 py-[3px] pl-[5px] pr-2 text-[12px] leading-4 text-fg/85">
            <ProjectSquare project={FRIZZ} size={14} />
            frizz
            <ChevronDown size={12} className="text-fg/60" />
          </span>
        )}
        Describe the task…
      </span>
      <span className="petite-caps inline-flex w-fit items-center gap-2 rounded-md border border-border/50 px-2 py-[3px] text-[11px] tracking-wide text-fg/70">
        opus 5.5 › xhigh <span className="text-muted-60">auto</span>
      </span>
    </div>
  )
}

function Frame({ board, initial, name }: { board: Board; initial: View; name: string }) {
  const [view, setView] = useState<View>(initial)
  const [order, setOrder] = useState<Order>("fifo")
  const openRow = board.queue.find((r) => r.t.id.endsWith("settings-store"))!
  const [threadId, setThreadId] = useState<string | null>(openRow.t.id)
  const [current, setCurrent] = useState<string | null>(withQuestions(ordered(board.queue, "fifo"))[0]?.t.questions?.[0]?.id ?? null)
  const frame = useRef<HTMLDivElement>(null)
  const pick = (id: string) => {
    setCurrent(id)
    frame.current?.querySelector(`[data-feed-card="${id}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" })
  }
  const thread = board.queue.find((r) => r.t.id === threadId) ?? openRow
  return (
    <div ref={frame} data-frame={name} data-view={view} className="flex h-[780px] w-[1240px] overflow-hidden rounded-xl border border-border bg-bg">
      <div className="flex min-w-0 flex-1 justify-center">
        <aside className="flex w-[440px] shrink-0 flex-col overflow-hidden px-4 py-3">
          <StatusRowStandIn />
          <PromptStandIn squares={board.squares} />
          <div className="mt-5 min-h-0 flex-1 overflow-y-auto">
            <RailChips view={view} onView={setView} order={order} onOrder={setOrder} count={questionCount(board.queue)} console={board.squares} />
            {view === "threads" ? (
              <ThreadBands board={board} order={order} activeId={threadId} onOpen={setThreadId} />
            ) : (
              <QuestionList board={board} order={order} current={current} onPick={pick} />
            )}
          </div>
        </aside>
        {view === "threads" ? <ThreadStandIn key={thread.t.id} r={thread} /> : <Feed board={board} order={order} current={current} setCurrent={setCurrent} />}
      </div>
    </div>
  )
}

const FRAMES: { key: string; title: string; note: string; board: Board; initial: View }[] = [
  {
    key: "board-threads",
    title: "A project's board, Threads",
    note: "The first chip picks what the list shows, beside the queue's order. Open it: Questions carries its count.",
    board: PROJECT_BOARD,
    initial: "threads",
  },
  {
    key: "board-questions",
    title: "The same board, Questions",
    note: "The list is the open questions under their threads' titles, and the pane is one card per question. Oldest first orders both. Click a question in the list to scroll to its card; j and k, or the arrows, step card to card.",
    board: PROJECT_BOARD,
    initial: "questions",
  },
  {
    key: "console-questions",
    title: "All projects, Questions",
    note: "Three chips: what to show, how to group it, and its order. Every card names its project with the thread.",
    board: ALL_PROJECTS,
    initial: "questions",
  },
]

function Sheet() {
  const [light, setLight] = useState(false)
  return (
    <div className="min-h-screen bg-bg px-10 py-9 text-fg">
      {/* A code span in a card's title: a medium-weight chip with a fill, where the title's semibold mono with
          no fill drew a heavy word with a gap on each side. */}
      <style>{`[data-feed-title] code { font-weight: 500; font-size: 0.85em; background: color-mix(in srgb, var(--color-fg) 9%, transparent); padding: 0.1em 0.3em; }`}</style>
      <div className="flex max-w-[1240px] items-start justify-between gap-6">
        <div>
          <h1 className="text-[22px] font-semibold">Questions as a view chip, and a card per question</h1>
          <p className="mt-1.5 max-w-[860px] text-[13.5px] leading-[20px] text-muted-70">
            Every frame works: switch the first chip between Threads and Questions, flip Oldest first, pick an option and press Send answer (the card
            stays where it was, answered).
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
      {FRAMES.map((f) => (
        <section key={f.key} data-option={f.key} className="mt-12">
          <h2 className="text-[17px] font-semibold">{f.title}</h2>
          <p className="mb-4 mt-1 max-w-[900px] text-[13.5px] leading-[20px] text-fg/80">{f.note}</p>
          <Frame board={f.board} initial={f.initial} name={f.key} />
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
