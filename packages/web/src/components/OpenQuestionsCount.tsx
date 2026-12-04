import { createContext, useContext, useMemo, useRef, useState, type ReactElement } from "react"
import { ChevronDown, ChevronUp, CircleHelp } from "lucide-react"
import type { RegisteredQuestionView } from "@frizz/shared"
import type { QuestionPlacement } from "../lib/questionShadow.ts"
import { nextQuestionIndex, orderedOpenQuestions, type OrderedQuestionMessage } from "../lib/openQuestionNav.ts"
import { answerSteps } from "../lib/answerSheet.ts"
import { questionIsStaged, RegisteredAnsweringContext } from "./RegisteredQuestionCards.tsx"

// THE OPEN-QUESTIONS JUMP BAR, on the line above the prompt box (QueueOpsSummary), beside pending inline
// comments. A worker often places a ```question fence in the middle of a long message or an earlier rest;
// scrolled to the bottom of the thread, no sign-off card draws (the question IS the sign-off), so the count
// and arrows stay in sight over the box and jump straight back to each open question — the same way
// PendingCommentsCount jumps to inline comments.

export interface QuestionNav {
  /** Open questions drawn in this surface's transcript window, in top-to-bottom order. */
  readonly questions: readonly RegisteredQuestionView[]
  /** The question most recently jumped to, or null. */
  readonly currentId: string | null
  /** Step to the next (1) or previous (-1) open question, wrapping around. */
  nav(dir: 1 | -1, unansweredIds?: ReadonlySet<string>): void
  /** Jump directly to one open question. */
  jumpTo(id: string): void
  /** Latest scroll request, keyed by monotonic seq, consumed by VirtualizedThreadTranscript. */
  readonly reveal: { seq: number; id: string } | null
}

const QuestionNavContext = createContext<QuestionNav | null>(null)
export const QuestionNavProvider = QuestionNavContext.Provider

/** The surface's open-question navigation controller, or null outside a thread's surface (a fixture, a mockup). */
export function useQuestionNav(): QuestionNav | null {
  return useContext(QuestionNavContext)
}

function useStableQuestions(next: RegisteredQuestionView[]): RegisteredQuestionView[] {
  const previous = useRef(next)
  const same = previous.current.length === next.length && previous.current.every((q, i) => q.id === next[i].id && q === next[i])
  if (!same) previous.current = next
  return previous.current
}

export function useQuestionNavController(
  messages: readonly OrderedQuestionMessage[],
  openQuestions: readonly RegisteredQuestionView[],
  placement: QuestionPlacement<RegisteredQuestionView>,
  windowStart = 0,
): QuestionNav {
  const questions = useStableQuestions(
    useMemo(
      () => orderedOpenQuestions(messages, openQuestions, placement, { from: windowStart }),
      [messages, openQuestions, placement, windowStart],
    ),
  )
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [reveal, setReveal] = useState<{ seq: number; id: string } | null>(null)
  const questionsRef = useRef(questions)
  questionsRef.current = questions
  const currentRef = useRef(currentId)
  currentRef.current = currentId

  return useMemo<QuestionNav>(() => ({
    questions,
    currentId,
    nav: (dir, unansweredIds) => {
      const list = questionsRef.current
      const index = nextQuestionIndex(list.map((q) => q.id), currentRef.current, dir, unansweredIds)
      if (index < 0) return
      const target = list[index]
      setCurrentId(target.id)
      setReveal((prev) => ({ seq: (prev?.seq ?? 0) + 1, id: target.id }))
    },
    jumpTo: (id) => {
      setCurrentId(id)
      setReveal((prev) => ({ seq: (prev?.seq ?? 0) + 1, id }))
    },
    reveal,
  }), [questions, currentId, reveal])
}

// Same hit box and hover treatment as PendingCommentsCount's chevron controls.
const NAV_ICON = "flex h-5 w-3.5 items-center justify-center rounded text-muted-60 outline-none transition-colors hover:bg-panel-2 hover:text-fg focus-visible:bg-panel-2"

export function OpenQuestionsCount(): ReactElement | null {
  const controller = useQuestionNav()
  const registered = useContext(RegisteredAnsweringContext)
  const questions = controller?.questions
  const n = questions?.length ?? 0
  if (!controller || !questions || n === 0) return null
  // THE COUNT IS EVERY QUESTION ON SCREEN, not every registration: a pick that opens a follow-up draws
  // one more question in the same card, so "1 question" over two visible asks read as a duplicate
  // (maintainer 2026-12-04). The arrows still step card by card, since a follow-up sits in its root's card.
  const count = registered ? answerSteps(questions, registered.answersOf).length : n

  const step = (dir: 1 | -1) => {
    const unanswered = registered
      ? new Set(questions.filter((q) => !questionIsStaged(q, registered.answersOf(q))).map((q) => q.id))
      : undefined
    controller.nav(dir, unanswered)
  }

  return (
    <span data-open-questions={count} className="flex min-w-0 items-baseline text-[11.5px] text-accent">
      <button
        type="button"
        onClick={() => step(1)}
        onMouseDown={(event) => event.preventDefault()}
        className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap rounded-md px-1.5 py-0.5 outline-none transition-colors hover:bg-panel-2 focus-visible:ring-1 focus-visible:ring-focus-ink-60"
      >
        {/* On the cap band, as PendingCommentsCount and QueueOpsSummary's OpsCount are. CircleHelp sat
            +0.58px low against the cap band of the count digit in sans (dark and light, dsf 6, 2026-12-01);
            -0.5px lands it at +0.08px. */}
        <span aria-hidden className="relative block h-[1em] w-[1em] shrink-0 self-baseline translate-y-[calc(0.5em_-_0.5cap)]">
          <span className="absolute inset-0 flex items-center justify-center"><CircleHelp className="h-[1em] w-[1em] -translate-y-[0.5px]" strokeWidth={2.2} /></span>
        </span>
        <span><span className="font-medium tabular-nums">{count}</span> question{count === 1 ? "" : "s"}</span>
      </button>
      <span className="flex shrink-0 items-center self-center text-muted-60">
        <button
          type="button"
          title="Previous question"
          aria-label="Previous question"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => step(-1)}
          className={NAV_ICON}
        >
          <ChevronUp size={12} strokeWidth={2} />
        </button>
        <button
          type="button"
          title="Next question"
          aria-label="Next question"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => step(1)}
          className={NAV_ICON}
        >
          <ChevronDown size={12} strokeWidth={2} />
        </button>
      </span>
    </span>
  )
}
