// PRODUCER 3 of the shared question model. A ```question fence is parsed into a `ParsedQuestion` by
// questionBlocks.ts; an `agent-question` INTERACTION is converted into one by interactionQuestion.ts;
// and a REGISTERED question — a row a worker created with the `ask` tool — is converted here. All
// three reach QuestionBlockCard as the same thing, which is the whole reason there is one card.
//
// What a registration adds over the other two producers is a STATIC TREE: an option may carry
// `followUps`, questions that become live only once the human picks that option. So a registration is
// not one card but a walk — the root is always live, and a follow-up is live exactly while its parent
// option is chosen. `liveQuestionNodes` performs that walk against the answers staged so far, and
// `registeredAnswer` folds the same walk back into the `QuestionAnswer` payload the worker receives.
//
// A BRANCH NOT TAKEN CONTRIBUTES NOTHING. Deselecting an option does not blank its follow-ups' staged
// answers (the human may come back), but they stop being live, so they never reach the payload: an
// absent follow-up means "not asked", never "asked and skipped".
import type { AskedOption, AskedQuestion, RegisteredQuestionView, QuestionAnswer } from "@frizz/shared"
import { optionLetter, type BlockAnswer, type ParsedQuestion } from "./questionBlocks.ts"
import type { QuestionPick } from "./registeredPicks.ts"


/** How one option renders: the chip's LABEL LINE, and optionally a block-markdown BODY inside the chip.
 *  A one-line `description` is the fence convention's trade-off, joined with the em dash the fence
 *  itself uses, so an option written either way renders identically. A MULTI-LINE description is the
 *  option's rich body instead — a list, a code block, a diff — always visible, because it is what the
 *  human is choosing between. A legacy `preview` (reveal-on-select, retired 2026-09-01) folds into the
 *  same body so stored questions keep rendering, just no longer behind a click. */
function optionParts(index: number, opt: AskedOption): { line: string; body?: string } {
  const trade = opt.description?.trim()
  const inline = trade && !trade.includes("\n") ? trade : undefined
  const body = [inline ? undefined : trade, opt.preview?.trim()].filter(Boolean).join("\n\n") || undefined
  return { line: `${optionLetter(index)} ${opt.label}${inline ? ` — ${inline}` : ""}`, ...(body ? { body } : {}) }
}

/** One question of a registration that is CURRENTLY live — the root, or a follow-up whose parent option
 *  is chosen. The path is its address in the staged-answer map; see `childPath`. */
export interface LiveQuestionNode {
  /** `"root"`, then `"root/1.0"` for follow-up 0 under option 1, and so on. Stable across renders and
   *  independent of which branch is taken, so staged text survives a deselect-and-reselect. */
  path: string
  spec: AskedQuestion
  question: ParsedQuestion
  /** The RAW option labels, parallel to `question.options`. The display string carries a letter and a
   *  trade-off; the answer must carry the worker's own label, or it reads its answer back as prose. */
  optionLabels: string[]
  /** 1 for the root. Only for indenting — the limit is enforced at registration. */
  depth: number
}

export const ROOT_PATH = "root"
export function childPath(parent: string, optionIndex: number, followUpIndex: number): string {
  return `${parent}/${optionIndex}.${followUpIndex}`
}

/** Convert one question node into the neutral model the card renders. */
export function toParsedQuestion(spec: AskedQuestion): { question: ParsedQuestion; optionLabels: string[] } {
  const options = spec.options ?? []
  const parts = options.map((o, i) => optionParts(i, o))
  return {
    question: {
      kind: spec.kind,
      danger: spec.danger === true,
      ...(spec.secret ? { secret: true } : {}),
      // The ask, alone, at full strength; a fence's context below its `---` rides beneath it (detailMd).
      // The answer restates only the ask.
      contextMd: spec.question,
      ...(spec.context?.trim() ? { detailMd: spec.context.trim() } : {}),
      options: parts.map((p) => p.line),
      recommendedIdxs: options.flatMap((o, i) => (o.recommended ? [i] : [])),
      ...(parts.some((p) => p.body) ? { optionBodies: parts.map((p) => p.body) } : {}),
      optionNames: options.map((o) => o.label),
    },
    optionLabels: options.map((o) => o.label),
  }
}

/** Does this question have to be answered on the machine? A read-and-answer session picks listed options, so a
 *  secret, a free-text box and a `danger` gate anywhere in the tree all keep it there (the server's
 *  remoteAnswerRefusal is the rule, and judges only the branch taken; this asks before any is). */
export function questionNeedsMachine(spec: AskedQuestion): boolean {
  if (spec.secret || spec.danger || !spec.options?.length) return true
  return spec.options.some((option) => option.followUps?.some(questionNeedsMachine))
}

/** Which option a staged answer has taken, for the purpose of opening a branch. Only a SINGLE-select
 *  question can open one (a `multi` option cannot carry follow-ups — several picked options would open
 *  several branches at once, refused at registration). The chip governs while set: focusing or typing
 *  the free-text box clears `chosen` (the producers' shared contract), so text left in the box beside
 *  a chosen chip is an unselected draft, not an override — the branch stays open. Committing to the
 *  box closes it, because that commit is what nulls the chip. */
function takenOption(spec: AskedQuestion, answer: BlockAnswer | undefined): number | null {
  if (!answer || spec.kind === "multi") return null
  return answer.chosen
}

/** Every question of this registration that is live given what is staged so far, in render order:
 *  the root, then the follow-ups under the option it took, depth-first. */
export function liveQuestionNodes(
  spec: AskedQuestion,
  answers: ReadonlyMap<string, BlockAnswer>,
): LiveQuestionNode[] {
  const out: LiveQuestionNode[] = []
  const walk = (node: AskedQuestion, path: string, depth: number) => {
    const { question, optionLabels } = toParsedQuestion(node)
    out.push({ path, spec: node, question, optionLabels, depth })
    const taken = takenOption(node, answers.get(path))
    if (taken === null) return
    const followUps = node.options?.[taken]?.followUps ?? []
    followUps.forEach((child, i) => walk(child, childPath(path, taken, i), depth + 1))
  }
  walk(spec, ROOT_PATH, 1)
  return out
}

/** The text a node's answer carries: what is in its box, trimmed. A box still holding the question's
 *  starting text (`prefill`) untouched carries nothing, so a template nobody filled in never rides a send
 *  made for something else: a note in the prompt box, or another question's answer. Once the human has
 *  been in the box (a click into it, or the phone page's "Use as written"), the same text is theirs and is the
 *  answer. Until 2026-12-12 even that counted as nothing, so a right guess could not be confirmed as it
 *  stood; the human typed a stray "." onto it to get past. */
export function typedAnswerText(answer: BlockAnswer | undefined): string {
  return answer?.prefilled ? "" : answer?.text.trim() ?? ""
}

/** Has this node been answered at all? A pick, a toggle, or typed text — any one is an answer. */
export function nodeAnswered(spec: AskedQuestion, answer: BlockAnswer | undefined): boolean {
  if (!answer) return false
  if (typedAnswerText(answer)) return true
  if (spec.kind === "multi") return (answer.chosenSet ?? []).length > 0
  return answer.chosen !== null
}

/** What the star puts on one question: its recommended option, or on a `multi` every recommended one. Null
 *  where there is nothing to accept: no recommendation, a value only the human holds, or a `danger` question,
 *  whose card exists so that somebody reads it before picking. */
function recommendedPick(spec: AskedQuestion): QuestionPick | null {
  if (spec.secret || spec.danger) return null
  const recommended = (spec.options ?? []).flatMap((option, i) => (option.recommended ? [i] : []))
  if (recommended.length === 0) return null
  return spec.kind === "multi" ? { chosen: null, chosenSet: recommended } : { chosen: recommended[0], chosenSet: [] }
}

/** ACCEPTING THE RECOMMENDATIONS, by path: a pick for every live question nothing has been answered on yet
 *  that carries one, and for the follow-ups those picks open. A question already answered, by hand or by an
 *  earlier tap, is left alone. */
export function recommendedPicks(spec: AskedQuestion, answers: ReadonlyMap<string, BlockAnswer>): Map<string, QuestionPick> {
  const picks = new Map<string, QuestionPick>()
  const filled = new Map(answers)
  // Each pick can open follow-ups, so the live list is read again after every one. It ends: a pick answers
  // the question it lands on.
  for (;;) {
    const next = liveQuestionNodes(spec, filled).find((node) => !nodeAnswered(node.spec, filled.get(node.path)) && recommendedPick(node.spec))
    if (!next) return picks
    const pick = recommendedPick(next.spec)!
    picks.set(next.path, pick)
    filled.set(next.path, { text: "", ...filled.get(next.path), ...pick })
  }
}

/** Fold the staged answers back into the payload the worker receives, or undefined when the ROOT is
 *  unanswered — a registration whose root is blank has said nothing, whatever was typed further down a
 *  branch that is no longer live.
 *
 *  Note the asymmetry with `liveQuestionNodes`: a live-but-unanswered FOLLOW-UP is included with an
 *  empty `chosen`, because the human seeing a question and leaving it blank is itself information the
 *  worker should have. Only a branch that was never opened is absent. */
export function registeredAnswer(
  view: Pick<RegisteredQuestionView, "id" | "spec">,
  answers: ReadonlyMap<string, BlockAnswer>,
): QuestionAnswer | undefined {
  if (!nodeAnswered(view.spec, answers.get(ROOT_PATH))) return undefined
  const build = (node: AskedQuestion, path: string): QuestionAnswer => {
    const answer = answers.get(path)
    const labels = (node.options ?? []).map((o) => o.label)
    const taken = takenOption(node, answer)
    const chosen = node.kind === "multi"
      ? (answer?.chosenSet ?? []).slice().sort((a, b) => a - b).flatMap((i) => (labels[i] === undefined ? [] : [labels[i]]))
      : taken !== null ? [labels[taken]].filter((l) => l !== undefined) : []
    // Single-select: the text rides only when it IS the answer (no chip taken) — text beside a chosen
    // chip is an unselected draft the human kept, not part of the reply. Multi: always colour on top.
    const text = node.kind === "multi" || taken === null ? typedAnswerText(answer) : undefined
    const followUps = taken === null
      ? []
      : (node.options?.[taken]?.followUps ?? []).map((child, i) => build(child, childPath(path, taken, i)))
    return {
      questionId: view.id,
      question: node.question,
      chosen,
      ...(text ? { text } : {}),
      ...(followUps.length > 0 ? { followUps } : {}),
    }
  }
  return build(view.spec, ROOT_PATH)
}

/** One question of an ANSWERED registration as its settled card draws it: the ask, the option(s) the
 *  human picked, lettered as they were, and whatever they typed beside them. The card draws ONLY the
 *  picks (maintainer 2026-09-25) and
 *  folds the rest behind one "other options" line, so the node keeps the WHOLE option list and says which
 *  were picked — the card, not this walk, decides what is out of sight. */
export interface SettledQuestionNode {
  path: string
  question: ParsedQuestion
  /** QuestionBlockCard's settled state over `question`'s options: the indices that were picked. */
  settled: { chosenIdxs: number[]; text?: string }
  depth: number
}

/** Walk an answered registration the way the human answered it: the root, then the follow-ups under the
 *  option it took, each paired with its own answer. A follow-up the answer does not carry was never
 *  asked, and draws nothing. A chosen label the spec no longer names (it cannot, today — the spec is
 *  stored verbatim — but an answer outliving a schema change must still read) folds into the text. */
export function settledQuestionNodes(spec: AskedQuestion, answer: QuestionAnswer): SettledQuestionNode[] {
  const out: SettledQuestionNode[] = []
  const walk = (node: AskedQuestion, said: QuestionAnswer, path: string, depth: number) => {
    const options = node.options ?? []
    const { question } = toParsedQuestion(node)
    const kept: number[] = []
    const unmatched: string[] = []
    for (const label of said.chosen) {
      const i = options.findIndex((o) => o.label === label)
      if (i === -1) unmatched.push(label)
      else if (!kept.includes(i)) kept.push(i)
    }
    kept.sort((a, b) => a - b)
    const text = [unmatched.join(", "), said.text?.trim()].filter(Boolean).join(" — ") || undefined
    out.push({ path, question, settled: { chosenIdxs: kept, ...(text ? { text } : {}) }, depth })
    // Only a single-select can open a branch (see takenOption), and registeredAnswer lists the taken
    // option's follow-ups in order — so the i-th follow-up answer IS the i-th follow-up.
    if (node.kind === "multi" || kept.length !== 1) return
    const taken = kept[0]
    ;(options[taken]?.followUps ?? []).forEach((child, i) => {
      const childSaid = said.followUps?.[i]
      if (childSaid) walk(child, childSaid, childPath(path, taken, i), depth + 1)
    })
  }
  walk(spec, answer, ROOT_PATH, 1)
  return out
}
