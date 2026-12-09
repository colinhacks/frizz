import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useSnapshot } from "valtio"
import type { ProjectCard, ThreadView } from "@frizz/shared"
import { displayTitle } from "../groups.ts"
import { useBoardThreads } from "../hooks.ts"
import { isConsolePath } from "../lib/base-path.ts"
import { useConsoleProjectList } from "../lib/consoleProjects.ts"
import { ageSpan, relativeAge } from "../lib/activityTime.ts"
import { useNowMs } from "../lib/liveClock.ts"
import { prefs } from "../lib/prefs.ts"
import { ProjectScope } from "../lib/projectScope.tsx"
import { feedsQuestions, oldestAsk, orderFeed, registerFeedStepper } from "../lib/questionsFeed.ts"
import { keyProject } from "../lib/threadKey.ts"
import { openThreadFocused } from "../lib/threadPane.ts"
import { AppLink, threadLinkHref } from "./AppLink.tsx"
import { ProjectSquare } from "./ProjectRail.tsx"
import { openQuestionsOf, RegisteredQuestionStack, SettledQuestionStack, useKnownSettledQuestions } from "./RegisteredQuestionCards.tsx"

// THE QUESTIONS VIEW'S FEED: every open question on the board, grouped under its thread, one scrolling column in
// the pane (ThreadPane.tsx QuestionsPane draws the header above it; lib/questionsFeed.ts has the rest). On a
// project's board it is that project's questions, on All projects every project's, each group wearing its
// project's square.
//
// EACH GROUP IS THE THREAD'S OWN QUESTION STACK (RegisteredQuestionStack), mounted with no provider and no
// prompt box above it, so it carries the one Send the thread's answers go in together, and its picks and typed
// text are the same drafts the thread's own cards read: a pick staged here is staged in the thread too.
//
// NOTHING MOVES UNDER THE READER. A group stays where it stood once its questions are answered, its cards
// greyed in place (useKnownSettledQuestions), until the feed is left: a question answered here leaves the
// board's open list a moment later, and dropping its group then would pull every card below it up the page.
// A question that closes any other way (withdrawn by its worker, answered in another tab) goes, since nothing
// here holds its answer.

interface Group {
  id: string
  askedAt: string
  /** Every question id this feed has drawn for the thread, open or since answered. */
  ids: ReadonlySet<string>
}

export function QuestionsFeed() {
  const threads = useBoardThreads()
  const direction = useSnapshot(prefs).queueOrder
  const onConsole = isConsolePath()
  const { bySlug } = useConsoleProjectList(onConsole)
  // What the feed has drawn since it mounted, by thread: membership is kept, so an answered group holds its place.
  const drawn = useRef(new Map<string, { askedAt: string; ids: Set<string> }>())
  const byId = useMemo(() => new Map(threads.map((t) => [t.id, t])), [threads])
  const groups = useMemo(() => {
    for (const t of threads) {
      if (!feedsQuestions(t)) continue
      const entry = drawn.current.get(t.id) ?? { askedAt: oldestAsk(t), ids: new Set<string>() }
      for (const q of t.questions ?? []) entry.ids.add(q.id)
      drawn.current.set(t.id, entry)
    }
    const kept: Group[] = []
    for (const [id, entry] of drawn.current) if (byId.has(id)) kept.push({ id, askedAt: entry.askedAt, ids: entry.ids })
    return orderFeed(kept, direction)
  }, [threads, byId, direction])

  // THE CURRENT CARD: where j/k and the header's arrows step from, marked at its edge. It follows the reader's
  // hand too: a click or a focus inside a group makes it current.
  const [current, setCurrent] = useState<string | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const currentId = current !== null && groups.some((g) => g.id === current) ? current : (groups[0]?.id ?? null)
  const step = useCallback(
    (delta: 1 | -1) => {
      // A group with nothing left to answer is passed over: its cards are only the record of what was sent.
      const live = groups.filter((g) => feedsQuestions(byId.get(g.id)!))
      if (live.length === 0) return
      const at = live.findIndex((g) => g.id === currentId)
      const next = at === -1 ? live[delta === 1 ? 0 : live.length - 1] : live[Math.min(live.length - 1, Math.max(0, at + delta))]
      if (!next) return
      setCurrent(next.id)
      const el = scroller.current?.querySelector<HTMLElement>(`[data-questions-feed-group="${CSS.escape(next.id)}"]`)
      if (!el) return
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
      el.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" })
      el.focus({ preventScroll: true })
    },
    [groups, byId, currentId],
  )
  useEffect(() => registerFeedStepper(step), [step])

  if (groups.length === 0) {
    return (
      <div data-questions-feed-empty className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-[13px] text-muted-80">
        No open questions
      </div>
    )
  }
  return (
    <div ref={scroller} data-questions-feed data-scroll-view="one" className="min-h-0 flex-1 overflow-y-auto px-8 pb-[40vh] pt-6">
      <div className="flex flex-col gap-9">
        {groups.map((g) => (
          <FeedGroup
            key={g.id}
            t={byId.get(g.id)!}
            ids={g.ids}
            project={onConsole ? bySlug.get(keyProject(g.id) ?? "") : undefined}
            current={g.id === currentId}
            onEnter={() => setCurrent(g.id)}
          />
        ))}
      </div>
    </div>
  )
}

function FeedGroup({ t, ids, project, current, onEnter }: { t: ThreadView; ids: ReadonlySet<string>; project: ProjectCard | undefined; current: boolean; onEnter: () => void }) {
  return (
    <ProjectScope project={keyProject(t.id)}>
      <FeedGroupBody t={t} ids={ids} project={project} current={current} onEnter={onEnter} />
    </ProjectScope>
  )
}

/** Inside the thread's ProjectScope, so its drafts and its Send are its own project's on All projects. */
function FeedGroupBody({ t, ids, project, current, onEnter }: { t: ThreadView; ids: ReadonlySet<string>; project: ProjectCard | undefined; current: boolean; onEnter: () => void }) {
  const known = useKnownSettledQuestions(t.id)
  const open = openQuestionsOf(t, known)
  const answered = useMemo(() => known.filter((s) => ids.has(s.id) && !open.some((q) => q.id === s.id)), [known, ids, open])
  if (open.length === 0 && answered.length === 0) return null
  return (
    <section
      data-questions-feed-group={t.id}
      data-current={current || undefined}
      tabIndex={-1}
      aria-label={displayTitle(t)}
      onPointerDownCapture={onEnter}
      onFocusCapture={onEnter}
      className="relative scroll-mt-5 outline-none"
    >
      {/* The current card's mark: a line down its left edge, in the gutter, as the open row's in the sidebar. */}
      <span aria-hidden className={`absolute -left-5 inset-y-0 w-[2px] rounded-full bg-accent/70 transition-opacity ${current ? "opacity-100" : "opacity-0"}`} />
      <div className="mb-2 flex min-w-0 items-baseline gap-2">
        {project ? (
          // On the title's cap band: a transform, so it lands in fractions. MEASURED 2026-12-08 (sans, dsf 2, dark
          // and light, ink-align): `top-[3px]` sat 0.38px high; 3.375px puts it at 0.0.
          <span className="shrink-0 translate-y-[3.375px]" title={project.name}>
            <ProjectSquare project={project} size={16} />
          </span>
        ) : null}
        <AppLink
          href={threadLinkHref(t.id)}
          onNavigate={() => openThreadFocused(t.id)}
          data-questions-feed-thread=""
          className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg/90 outline-none hover:underline focus-visible:underline"
        >
          {displayTitle(t)}
        </AppLink>
        <AskedAge at={oldestAsk(t) || undefined} />
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        {answered.length > 0 && <SettledQuestionStack questions={answered} />}
        {open.length > 0 && <RegisteredQuestionStack thread={t} questions={open} />}
      </div>
    </section>
  )
}

/** How long the thread's oldest question has waited, in the sidebar's rest-time grammar. */
function AskedAge({ at }: { at: string | undefined }) {
  const now = useNowMs()
  const span = ageSpan(at, now)
  if (!at || !span) return null
  return (
    <time dateTime={at} title={relativeAge(at, now) ?? undefined} className="shrink-0 tabular-nums text-[11.5px] text-muted-60">
      {span}
    </time>
  )
}
