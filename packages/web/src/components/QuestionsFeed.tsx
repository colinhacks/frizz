import { memo, useCallback, useEffect, useMemo, useRef } from "react"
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
import { useHeldQuestionsOf } from "../lib/heldQuestions.ts"
import { feedCards, registerFeedStepper, type FeedQuestion } from "../lib/questionsFeed.ts"
import { toParsedQuestion } from "../lib/registeredQuestion.ts"
import { keyProject } from "../lib/threadKey.ts"
import { useLabelFilter, useLabelFiltered } from "../lib/threadLabels.ts"
import { openThreadFocused } from "../lib/threadPane.ts"
import { useInlineMarkdownHtml } from "../lib/useMarkdown.ts"
import { AppLink, threadLinkHref } from "./AppLink.tsx"
import { LinkedHtml } from "./LinkedHtml.tsx"
import { ProjectSquare } from "./ProjectRail.tsx"
import { questionKindOf } from "./QuestionBlockCard.tsx"
import { DismissQuestion, LiveSection, questionIsStaged, useKnownSettledQuestions, useRegisteredAnswering } from "./RegisteredQuestionCards.tsx"
import { CARD_PRIMARY_ACTION, CardActions, TranscriptCard } from "./TranscriptCard.tsx"

// THE QUESTIONS VIEW'S FEED: every open question on the board, one card each, one scrolling column in the pane
// (ThreadPane.tsx QuestionsPane draws the header above it; lib/questionsFeed.ts has the rest). On a project's
// board it is that project's questions, on All projects every project's, each card wearing its project's
// square. A card's kind line names the thread that asked it, and the question itself is the card's title
// (maintainer 2026-12-08,
// in place of a group per thread under a marked edge).
//
// AN ANSWERED CARD LEAVES THE FEED (maintainer 2026-12-08). It goes the
// moment its Send commits, on the same optimistic settle the thread's own card greys on
// (useKnownSettledQuestions), and stays mounted until the board drops the question, so a send the server
// refuses brings it back with the refusal under its Send.
//
// EACH CARD SENDS FOR ITS THREAD. The card's answering state is its thread's, whose drafts are the ones the
// thread's own cards read, so a pick staged here is staged there too. Its Send goes once this card's question is
// answered, and carries every other answer staged on the thread with it: one send per thread wakes the worker
// once, with everything it asked for (RegisteredQuestionCards useRegisteredAnswering).
//
// ON A PHONE IT IS THE QUEUE'S OTHER VIEW, under the Threads | Questions switch atop it (MobileBoard.tsx), at the same address, with the same cards, Send and
// leaving: the phone's page is the feed's scroller, so it draws no scroller of its own, and the board says
// "No open questions" on its empty stage. Its header's label filter narrows it, as it does the other lists. The cards are the desktop's, not the phone thread's read-only list
// and its answer sheet: in a feed of every question the card IS the answer, picked and sent where it stands.

const NO_LABELS: readonly string[] = []

/** Where a card sits once a step has scrolled it in: the scroller's top padding, which `scroll-mt-5` keeps. */
const CARD_TOP = 24

export function QuestionsFeed({ phone = false }: { /** The phone board's view: the page scrolls, and the board draws the empty state. */ phone?: boolean }) {
  // THE PHONE'S HEADER LABEL FILTER NARROWS THE TAB, as it narrows whichever list the bar shows; the desktop's filter
  // sits in the sidebar beside the lists it narrows, not over the pane, so the desktop feed keeps every question.
  const labelFilter = useLabelFilter()
  // A question being answered here keeps its card (lib/heldQuestions).
  const threads = useHeldQuestionsOf(useLabelFiltered(useBoardThreads(), phone ? labelFilter : NO_LABELS))
  const direction = useSnapshot(prefs).queueOrder
  const onConsole = isConsolePath()
  const { bySlug } = useConsoleProjectList(onConsole)
  const cards = useMemo(() => feedCards(threads, direction), [threads, direction])

  // j/k and the header's arrows step from the CURRENT card: the one holding the focus (a click on its options
  // puts it there, and so does a step), or else the last one scrolled up to the feed's top. Read off the page
  // at the step, since an answered card is simply gone from it.
  const scroller = useRef<HTMLDivElement>(null)
  const step = useCallback((delta: 1 | -1) => {
    const root = scroller.current
    if (!root) return
    const els = [...root.querySelectorAll<HTMLElement>("[data-questions-feed-card]")]
    if (els.length === 0) return
    let at = els.findIndex((el) => el.contains(document.activeElement))
    if (at === -1) {
      const line = root.getBoundingClientRect().top + CARD_TOP + 1
      for (let i = 0; i < els.length; i++) if (els[i].getBoundingClientRect().top <= line) at = i
    }
    const next = els[at === -1 ? 0 : Math.min(els.length - 1, Math.max(0, at + delta))]
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    next.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" })
    next.focus({ preventScroll: true })
  }, [])
  useEffect(() => registerFeedStepper(step), [step])

  if (cards.length === 0) {
    if (phone) return null
    return (
      <div data-questions-feed-empty className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-[13px] text-muted-80">
        No open questions
      </div>
    )
  }
  return (
    <div
      ref={scroller}
      data-questions-feed
      data-scroll-view={phone ? undefined : "one"}
      className={phone ? "px-4 pt-4" : "min-h-0 flex-1 overflow-y-auto px-8 pb-[40vh] pt-6"}
    >
      <div className={`flex flex-col ${phone ? "gap-4" : "gap-5"}`}>
        {cards.map(({ t, q }) => (
          <FeedItem key={`${t.id}\u0000${q.id}`} t={t} q={q} project={onConsole ? bySlug.get(keyProject(t.id) ?? "") : undefined} />
        ))}
      </div>
    </div>
  )
}

/**
 * A card in its thread's scope, memoized: the feed is cut from every thread, so it re-renders on every board
 * delta, and until 2026-12-18 it drew every card again with it, a running thread's deltas included. A delta
 * keeps the object of every thread it did not touch (store.ts threadsWithDelta), and the question with it.
 */
const FeedItem = memo(function FeedItem({ t, q, project }: { t: ThreadView; q: FeedQuestion; project: ProjectCard | undefined }) {
  return (
    <ProjectScope project={keyProject(t.id)}>
      <FeedCard t={t} q={q} project={project} />
    </ProjectScope>
  )
})

/** One question's card. Inside its thread's ProjectScope, so its drafts and its Send are its own project's on
 *  All projects. */
function FeedCard({ t, q, project }: { t: ThreadView; q: FeedQuestion; project: ProjectCard | undefined }) {
  const a = useRegisteredAnswering(t)
  const answered = useKnownSettledQuestions(t.id).some((s) => s.id === q.id)
  const root = useMemo(() => toParsedQuestion(q.spec).question, [q.spec])
  const titleHtml = useInlineMarkdownHtml(q.spec.question)
  if (answered) return null
  const kind = questionKindOf(root)
  const ready = questionIsStaged(q, a.answersOf(q))
  return (
    <article data-questions-feed-card={q.id} tabIndex={-1} aria-label={q.spec.question} className="min-w-0 scroll-mt-5 outline-none">
      <TranscriptCard
        tone={root.danger ? "risk" : "neutral"}
        surface="question"
        icon={kind.icon}
        kind={
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0">{kind.label}</span>
            <span aria-hidden className="shrink-0 font-normal text-muted-50">·</span>
            {project ? (
              <span className="flex shrink-0" title={project.name}>
                <ProjectSquare project={project} size={14} />
              </span>
            ) : null}
            <AppLink
              href={threadLinkHref(t.id)}
              onNavigate={() => openThreadFocused(t.id)}
              data-questions-feed-thread=""
              className="min-w-0 truncate font-normal text-muted-70 outline-none hover:text-fg hover:underline focus-visible:underline"
            >
              {displayTitle(t)}
            </AppLink>
          </span>
        }
        label={
          <span data-feed-title="">
            <LinkedHtml as="span" className="md-inline" html={titleHtml} />
          </span>
        }
        aside={
          <span className="flex items-center gap-3">
            <AskedAge at={q.askedAt} />
            <DismissQuestion q={q} a={a} />
          </span>
        }
        data-question-card=""
      >
        <LiveSection q={q} a={a} titled />
        <CardActions>
          <button
            type="button"
            data-send-answers
            disabled={!ready || a.sending}
            onClick={a.submit}
            onMouseDown={(e) => e.preventDefault()}
            className={`${CARD_PRIMARY_ACTION} disabled:opacity-40`}
          >
            {ready && a.staged > 1 ? `Send ${a.staged} answers` : "Send answer"}
          </button>
          {/* No "Sending…": the card has left the feed by then. A refusal brings it back, and says why here. */}
          {a.error && <span role="alert" className="min-w-0 flex-1 break-words text-[11px] leading-snug text-danger-soft">{a.error}</span>}
        </CardActions>
      </TranscriptCard>
    </article>
  )
}

/** How long the question has waited, in the sidebar's rest-time grammar. On the kind word's cap band: centred by
 *  its box it sat 0.54px high (sans, dsf 2, dark and light, 2026-12-08), and a transform lands the half pixel. */
function AskedAge({ at }: { at: string }) {
  const now = useNowMs()
  const span = ageSpan(at, now)
  if (!span) return null
  return (
    <time dateTime={at} title={relativeAge(at, now) ?? undefined} className="shrink-0 translate-y-[0.5px] text-[11.5px] font-normal tabular-nums text-muted-60">
      {span}
    </time>
  )
}
