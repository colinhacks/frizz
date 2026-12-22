// THE PHONE ANSWER PAGE'S QUESTIONS (components/RegisteredAnswerSheet.tsx), kept pure so the list is testable
// without a browser.
//
// One STEP per live question node, across every open registration on the thread, in the order the
// desktop cards draw them: each root, then the follow-ups its taken option opens (lib/registeredQuestion
// liveQuestionNodes — the same walk, so a follow-up is on the page exactly while the desktop would draw its
// card).
//
// The list is DERIVED FROM THE STAGED ANSWERS, so it changes under the page: picking an option that
// carries follow-ups inserts steps right after it, and picking a different option removes them. So a step
// is addressed by its KEY (`<question id>|<node path>`), never by its index.
import type { AskedQuestion, RegisteredQuestionView } from "@frizz/shared"
import type { BlockAnswer } from "./questionBlocks.ts"
import { liveQuestionNodes, nodeAnswered } from "./registeredQuestion.ts"

export interface AnswerStep {
  /** `<question id>|<node path>` — the address that survives the list growing or shrinking. */
  key: string
  q: RegisteredQuestionView
  path: string
  spec: AskedQuestion
  /** 1 for a root, 2+ for a follow-up. */
  depth: number
}

type AnswersOf = (q: RegisteredQuestionView) => ReadonlyMap<string, BlockAnswer>

export const stepKey = (id: string, path: string) => `${id}|${path}`

export function answerSteps(questions: readonly RegisteredQuestionView[], answersOf: AnswersOf): AnswerStep[] {
  return questions.flatMap((q) =>
    liveQuestionNodes(q.spec, answersOf(q)).map((node) => ({ key: stepKey(q.id, node.path), q, path: node.path, spec: node.spec, depth: node.depth })),
  )
}

/** How many of `steps` have an answer. A box still holding the worker's starting text untouched is no answer
 *  yet: the human confirms a guess, never sends it unseen. */
export function answeredCount(steps: readonly AnswerStep[], answersOf: AnswersOf): number {
  return steps.filter((s) => nodeAnswered(s.spec, answersOf(s.q).get(s.path))).length
}

/** The first step with no answer yet, or null once every one has. It is where the page opens, so closing it
 *  halfway and reopening it lands where the human left off, and it is what turns the bar's Answer into Send. */
export function firstOpenStep(steps: readonly AnswerStep[], answersOf: AnswersOf): string | null {
  return steps.find((s) => !nodeAnswered(s.spec, answersOf(s.q).get(s.path)))?.key ?? null
}

/** How a staged secret reads wherever the value itself must not: a fixed run, so it says nothing about
 *  the value's length either. */
export const SECRET_MASK = "••••••••"

/** An option's description as the page's muted line, when it is ONE line. A multi-line description is
 *  the option's rich body (a list, a diff) and renders as markdown instead — see optionParts. */
export function oneLineDescription(description: string | undefined): string | undefined {
  const trimmed = description?.trim()
  return trimmed && !trimmed.includes("\n") ? trimmed : undefined
}
