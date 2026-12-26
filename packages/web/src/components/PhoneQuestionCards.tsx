import { createContext, useContext, type ReactNode } from "react"
import { Pencil, Star } from "lucide-react"
import type { AskedQuestion, RegisteredQuestionView } from "@frizz/shared"
import { useInlineMarkdownHtml, useMarkdownHtml } from "../lib/useMarkdown.ts"
import { optionLetter, type BlockAnswer } from "../lib/questionBlocks.ts"
import { SECRET_MASK, answerSteps, firstOpenStep } from "../lib/answerSheet.ts"
import { usePromptBoxReply } from "../lib/sendScope.tsx"
import { LinkedHtml } from "./LinkedHtml.tsx"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { ROOT_PATH, liveQuestionNodes, nodeAnswered, questionNeedsMachine, typedAnswerText } from "../lib/registeredQuestion.ts"
import { ReadAndAnswerCardNote } from "./ReadAndAnswerNote.tsx"
import { PHONE_BAR_LABEL, PhoneReplyButton, PhoneSplitButton } from "./PhoneBarControls.tsx"
import { RecommendedStar } from "./QuestionBlockCard.tsx"
import { RegisteredAnsweringContext, SupersededNote } from "./RegisteredQuestionCards.tsx"

// ON A PHONE THE TRANSCRIPT'S QUESTIONS ARE A READING SURFACE (mockup v2 §3, "The questions in the
// transcript"; the maintainer's 2026-08-17 review: the questions stay visible in the context that
// produced them, and answering slides up over them). So each open registered
// question draws here as its number, its text, its option LABELS and what is picked so far — no descriptions,
// no chips, no free-text box, no per-card Send. The descriptions live in the page (RegisteredAnswerSheet), where
// a thumb-sized row has room for them; the verb that opens it is the bottom bar's "Answer".
//
// The accent is on the numbers and the recommended stars and nowhere else (not a card border): the
// accent means "awaiting you", and on this card that is the question and the worker's own pick.
//
// PROVIDED, NOT DETECTED. The phone thread page (ChatView with `phone`) provides this context; every
// registered card under it reads it and draws compactly. Detecting the width inside the card instead
// would also compact the /full page on a narrow window, which keeps the desktop chrome — and its own
// per-card Send — on every width. `numberOf` numbers a question by its place among the thread's open
// questions, so a card placed inside a message and its sibling at the rest still count 1, 2.
//
// A TAP ON A CARD OPENS THE PAGE AT ITS QUESTION (`open`, 2026-11-19). The card lists the options by
// letter, which reads as a thing to tap, and until then a tap did nothing: the only way in was the bar's
// Answer, two thumbs below. The card is still read-only, and Answer is still the control (a pointer's
// shortcut over it, so the row takes no role). A link in the question keeps its own tap.
export interface PhoneQuestions {
  numberOf: (id: string) => number
  /** Open the answer page at this question. Absent when no question here can be answered in it. */
  open?: (id: string) => void
}

export const PhoneQuestionsContext = createContext<PhoneQuestions | null>(null)

export function usePhoneQuestions(): PhoneQuestions | null {
  return useContext(PhoneQuestionsContext)
}

/** Several open registered questions in ONE bordered card, a hairline between each — the mockup's
 *  shape for the questions a rest asked together. A placed card (inside a message) is a list of one. */
export function CompactQuestionList({ questions }: { questions: readonly RegisteredQuestionView[] }) {
  const phone = usePhoneQuestions()
  if (questions.length === 0) return null
  return (
    <div
      data-compact-questions
      className="min-w-0 overflow-hidden rounded-[12px] border border-border-strong bg-panel pb-2.5 text-[14px] leading-5"
    >
      {questions.map((q, i) => (
        <div
          key={q.id}
          data-question-id={q.id}
          onClick={phone?.open ? (event) => { if (!(event.target as Element).closest("a, button, [role=button]")) phone.open?.(q.id) } : undefined}
          className={`${i > 0 ? "mt-2.5 border-t border-border" : ""}${phone?.open ? " cursor-pointer" : ""}`}
        >
          <CompactQuestion q={q} n={phone?.numberOf(q.id) ?? i + 1} />
        </div>
      ))}
    </div>
  )
}

// WHAT IS PICKED SHOWS ON THE CARD. The star answers from the bar, with no page opened, so the card is where its
// picks are read before Send: the picked options stand at full strength, the ones passed over fade, and an answer
// typed on the page is quoted under them. A pick that asks more draws what it asked, answered the same way.
function CompactQuestion({ q, n }: { q: RegisteredQuestionView; n: number }) {
  const a = useContext(RegisteredAnsweringContext)
  const readAndAnswerHost = useReadAndAnswerHost()
  const answers = a?.slug ? a.answersOf(q) : NO_ANSWERS
  return (
    <>
      {liveQuestionNodes(q.spec, answers).map((node) => (
        <CompactNode key={node.path} spec={node.spec} answer={answers.get(node.path)} n={node.path === ROOT_PATH ? n : undefined} />
      ))}
      <SupersededNote q={q} className="px-3.5 pt-1.5" />
      {readAndAnswerHost && questionNeedsMachine(q.spec) && <ReadAndAnswerCardNote className="px-3.5 pt-1 text-[13px] text-muted">This question has to be answered on {readAndAnswerHost}.</ReadAndAnswerCardNote>}
    </>
  )
}

const NO_ANSWERS: ReadonlyMap<string, BlockAnswer> = new Map()

function CompactNode({ spec, answer, n }: { spec: AskedQuestion; answer: BlockAnswer | undefined; n: number | undefined }) {
  const html = useMarkdownHtml(spec.question)
  const options = spec.options ?? []
  const answered = nodeAnswered(spec, answer)
  const picked = (i: number) => (spec.kind === "multi" ? (answer?.chosenSet ?? []).includes(i) : answer?.chosen === i)
  // Text beside a single pick is a draft left behind, not the answer (registeredAnswer).
  const typed = answered && (spec.kind === "multi" || answer?.chosen === null) ? typedAnswerText(answer) : ""
  return (
    <div data-compact-answered={answered ? "" : undefined} className={n === undefined ? "pl-[21px]" : undefined}>
      <div className="flex gap-2 px-3.5 pb-1 pt-[11px] font-semibold">
        {n !== undefined && <span className="shrink-0 tabular-nums text-accent">{n}</span>}
        <LinkedHtml className={`min-w-0 flex-1 ${QUESTION_PROSE}`} html={html} />
      </div>
      {options.map((option, i) => (
        <div key={i} data-compact-option data-on={picked(i) || undefined} className={`flex gap-2 py-0.5 pr-3.5 transition-colors ${n === undefined ? "pl-3.5" : "pl-[30px]"} ${picked(i) ? "text-fg" : answered ? "text-muted-70" : "text-muted"}`}>
          <span className="w-3 shrink-0 font-bold">{optionLetter(i).slice(0, -1)}</span>
          <span className="min-w-0">
            <InlineLabel md={option.label} />
            {option.recommended && (!answered || picked(i)) && <RecommendedStar size={12} />}
          </span>
        </div>
      ))}
      {typed && (
        <div data-compact-typed className={`flex gap-2 py-0.5 pr-3.5 text-fg ${n === undefined ? "pl-3.5" : "pl-[30px]"}`}>
          <Pencil aria-hidden size={12} strokeWidth={2.2} className="mt-1 shrink-0 text-muted" />
          <span className="line-clamp-3 min-w-0 whitespace-pre-line break-words">{spec.secret ? SECRET_MASK : typed}</span>
        </div>
      )}
    </div>
  )
}

/** A question's markdown at the SURROUNDING type, not the transcript's prose scale: `md-body` pins its
 *  own 14px/1.7 and outranks any utility here (it is unlayered CSS), so the question is rendered bare —
 *  preflight zeroes a paragraph's margins — with just enough block rhythm for a worker that wrote two
 *  paragraphs or a list. `md-inline` keeps inline code monospace. Shared with the sheet. */
export const QUESTION_PROSE =
  "md-inline break-words [&_p+*]:mt-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_li+li]:mt-1 [&_pre]:[white-space:var(--code-wrap,pre-wrap)] [&_pre]:overflow-x-auto [&_pre]:text-[0.85em] [&_code]:text-[0.9em] [&_a]:underline"

/** THE BAR WHILE QUESTIONS ARE OPEN: [keyboard] [star] [Answer | ⌃] (PhoneBarControls has the whole set).
 *  Answer opens the page that asks them (RegisteredAnswerSheet), and turns to Send, in place, once every one
 *  has an answer, however it got it. Rendered through ThreadComposerBox's `phoneBarOverride`, so it shows only
 *  while the prompt is empty and blurred. */
export function PhoneAnswerBar({ questions, onAnswer, onReply, caret }: {
  questions: readonly RegisteredQuestionView[]
  onAnswer: () => void
  onReply?: () => void
  caret?: ReactNode
}) {
  const a = useContext(RegisteredAnsweringContext)
  const send = useSendAnswers()
  const ready = a !== null && firstOpenStep(answerSteps(questions, a.answersOf), a.answersOf) === null
  return (
    <>
      {onReply && <PhoneReplyButton onClick={onReply} />}
      <RecommendedButton questions={questions} />
      <PhoneSplitButton {...(ready ? { "data-phone-answer-send": "" } : { "data-phone-answer-open": "" })} disabled={a?.sending} onClick={ready ? send : onAnswer} caret={caret}>
        <span className={PHONE_BAR_LABEL}>{a?.sending ? "Sending…" : ready ? "Send" : "Answer"}</span>
      </PhoneSplitButton>
    </>
  )
}

/** THE STAR: accept every recommendation at once, where the picks can be seen on the cards and changed before
 *  they are sent. A second tap takes back what it picked and nothing else (RegisteredQuestionCards
 *  toggleRecommended). It is in the bar and on the answer page, which are two views of one set of answers.
 *
 *  ON THE PHONE ALONE. A phone answers in a page over the thread, so accepting three recommendations there was
 *  three taps with the reasons for them out of sight; a desktop has every option in the transcript, one click
 *  from being picked beside the paragraph it belongs to. */
export function RecommendedButton({ questions }: { questions: readonly RegisteredQuestionView[] }) {
  const a = useContext(RegisteredAnsweringContext)
  const state = a?.recommended(questions) ?? "none"
  return (
    <button
      type="button"
      data-phone-answer-star={state}
      aria-label="Use the recommended answers"
      aria-pressed={state === "on"}
      title={state === "on" ? "Take the recommended answers back" : state === "off" ? "Use the recommended answers" : "No recommended answers left to use"}
      disabled={state === "none" || a?.sending}
      onClick={() => a?.toggleRecommended(questions)}
      className={`flex size-[42px] shrink-0 items-center justify-center rounded-full border transition-colors disabled:opacity-35 ${
        state === "on" ? "border-accent-fill bg-accent-fill text-on-accent active:brightness-90" : "border-border-strong bg-panel text-accent active:bg-hover"
      }`}
    >
      {/* Centered as a box on purpose: a star's mass sits below the middle of its extent, so its points read
          0.4px high and its body 0.4px low, which is level. */}
      <Star aria-hidden size={20} strokeWidth={0} fill="currentColor" />
    </button>
  )
}

/** SEND WHAT IS STAGED, from the bar or from the answer page: the prompt box's own send, as on the desktop, so
 *  the answers and the box's words leave as ONE turn, the server settling the answers and composing them above
 *  the note (FollowUpInput.answers). Until 2026-12-09 the phone called answerQuestions on its own and the words
 *  in the bar went as a separate reply; a surface with no prompt box still sends the answers alone. LITERAL: the
 *  note is a note, so one that opens on `/login` or `/fork` is sent as words, never run as a command that would
 *  take the send and leave the answers behind. */
export function useSendAnswers(): () => void {
  const a = useContext(RegisteredAnsweringContext)
  const reply = usePromptBoxReply()
  return () => {
    if (!reply?.run({ literal: true })) a?.submit()
  }
}

/** An option's label as the INLINE markdown it is — a worker writes `SQLite` or **Keep both** in a label
 *  and the desktop chip renders it (QuestionBlockCard's Chip). Printed as text, the phone's sheet and list showed the
 *  backticks and asterisks themselves (2026-10-13; the grammar's own example label has a code span). */
export function InlineLabel({ md }: { md: string }) {
  const html = useInlineMarkdownHtml(md)
  return <LinkedHtml as="span" className="md-inline" html={html} />
}
