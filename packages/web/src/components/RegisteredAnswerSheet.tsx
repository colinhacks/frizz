import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { Check } from "lucide-react"
import type { AskedOption, RegisteredQuestionView } from "@frizz/shared"
import { useBackDismiss } from "../lib/backDismiss.ts"
import { answerSteps, answerSummary, firstOpenStep, oneLineDescription, plainInline, stepAfter, stepAfterPick, type AnswerStep } from "../lib/answerSheet.ts"
import { nodeAnswered } from "../lib/registeredQuestion.ts"
import { useMarkdownHtml } from "../lib/useMarkdown.ts"
import { fitTextareaHeight } from "../lib/textareaHeight.ts"
import { draftKey, useDraft, useProjectDir, useThreadSessionId } from "../lib/drafts.ts"
import { joinComposerValue, splitComposerValue } from "../lib/imagePaths.ts"
import { usePromptBoxReply } from "../lib/sendScope.tsx"
import { LinkedHtml } from "./LinkedHtml.tsx"
import { SecretCaption } from "./SecretCaption.tsx"
import { MobileBottomSheet, SHEET_BUTTON, SHEET_BUTTON_QUIET, SHEET_BUTTON_SOLID, SheetKeyboardFooter } from "./MobileBottomSheet.tsx"
import { InlineLabel, QUESTION_PROSE } from "./PhoneQuestionCards.tsx"
import { OptionHitRow } from "./OptionHitRow.tsx"
import { RecommendedStar, confirmPrefillOnClick, untouchPrefillOnMultiClick } from "./QuestionBlockCard.tsx"
import { RegisteredAnsweringContext, type RegisteredAnswering } from "./RegisteredQuestionCards.tsx"

// ANSWERING REGISTERED QUESTIONS ON A PHONE (mockup v2 §3): a bottom sheet, one question per step, then
// a review step that is the only one that sends. Opened from the bottom bar's "Answer" (ChatView); the
// transcript keeps the questions in view behind it as compact, read-only cards (PhoneQuestionCards).
//
// IT OWNS NO ANSWER STATE. Every pick, toggle and typed answer goes through the thread's ONE
// RegisteredAnswering (the provider ChatView mounts), which is the same state the desktop cards read —
// so the send is the desktop's send (same RPC, same payload, same optimistic settle), and closing the
// sheet halfway keeps everything picked. All the sheet holds is which step is on screen.
//
// A SINGLE-CHOICE TAP ADVANCES. It is the whole saving over the 2026-08-18 sheet's Continue-per-step:
// the tap records the pick and the next step (a follow-up the pick opened, the next question, or the
// review) replaces it at once. A multi-select and a free-text step cannot know when the human is done,
// so they carry Continue. Nothing sends until the review — so a mis-tap never sends by itself, even on
// a thread with one question (that 2026-08-18 reason for "Continue" is kept without its extra tap).
//
// MOUNTED MEANS OPEN, and it takes its own history entry (lib/backDismiss): a phone's Back closes the
// sheet, not the thread under it. Back INSIDE the sheet (the footer's Back) walks the steps instead.
export function RegisteredAnswerSheet({ questions, startAt, onClose }: {
  questions: readonly RegisteredQuestionView[]
  /** The question to open at: the one whose card in the transcript was tapped. */
  startAt?: string
  onClose: () => void
}) {
  const a = useContext(RegisteredAnsweringContext)
  const dismiss = useBackDismiss(onClose)
  const steps = a ? answerSteps(questions, a.answersOf) : []
  // `null` is the review. Opens where the human left off: the first step with nothing staged on it. A
  // card's tap names its own question instead, and opens on that question's first step.
  const [at, setAt] = useState<string | null>(() => (a ? steps.find((s) => s.q.id === startAt)?.key ?? firstOpenStep(steps, a.answersOf) : null))
  // A step's free-text row, opened by "Write a different answer…". Per step, so moving on closes it.
  const [writing, setWriting] = useState(false)

  // Every question left the open list (answered in another tab, withdrawn by the worker): nothing to
  // answer, so the sheet goes rather than showing an empty review.
  const empty = questions.length === 0
  useEffect(() => {
    if (empty) dismiss()
  }, [empty, dismiss])

  if (!a || !a.slug || empty) return null
  // A step the list no longer holds (its branch closed under it) falls through to the review.
  const index = at === null ? -1 : steps.findIndex((s) => s.key === at)
  const step = index === -1 ? undefined : steps[index]
  const go = (key: string | null) => {
    setWriting(false)
    setAt(key)
  }

  const position = step ? index : steps.length
  const dots = (
    <span aria-hidden className="flex gap-[5px]">
      {Array.from({ length: steps.length + 1 }, (_, i) => (
        <i key={i} className={`size-[6px] rounded-full ${i <= position ? "bg-fg" : "bg-border-strong"}`} />
      ))}
    </span>
  )

  return (
    <MobileBottomSheet
      title={step ? `Question ${index + 1} of ${steps.length}` : "Review your answers"}
      onRequestClose={() => dismiss()}
      dataAttr="data-answer-sheet"
      scrollKey={step ? step.key : "review"}
      footer={
        step ? (
          <StepFooter a={a} step={step} first={index === 0} writing={writing} onBack={() => go(steps[index - 1]?.key ?? step.key)} onNext={() => go(stepAfter(steps, step.key))} />
        ) : (
          <ReviewFooter a={a} slug={a.slug} onSent={() => dismiss()} />
        )
      }
    >
      <div data-answer-step={step ? step.key : "review"} className="flex items-center gap-2 px-[18px] pb-1 text-[12.5px] text-muted">
        {dots}
        <span>
          {step ? `Question ${index + 1} of ${steps.length}` : "Review"}
          {step && step.depth > 1 && " · follow-up"}
          {step?.spec.danger && <span className="text-danger-soft"> · destructive</span>}
        </span>
      </div>
      {step ? (
        <QuestionStep
          key={step.key}
          a={a}
          step={step}
          writing={writing}
          onWrite={() => setWriting(true)}
          onPick={(optIdx) => {
            const next = stepAfterPick(questions, a.answersOf, step, optIdx)
            // Never a toggle-off: re-tapping the option already kept keeps it and moves on.
            if (a.answerFor(step.q, step.path).chosen !== optIdx) a.onChip(step.q, step.path, false, optIdx)
            go(next)
          }}
        />
      ) : (
        <ReviewStep a={a} steps={steps} onChange={(key) => go(key)} />
      )}
    </MobileBottomSheet>
  )
}

// ── a question step ─────────────────────────────────────────────────────────────────────────────

function QuestionStep({ a, step, writing, onWrite, onPick }: {
  a: RegisteredAnswering
  step: AnswerStep
  writing: boolean
  onWrite: () => void
  onPick: (optIdx: number) => void
}) {
  const html = useMarkdownHtml(step.spec.question)
  // A ```question fence's context below its `---` — the table or diff the human needs to answer cold.
  const contextHtml = useMarkdownHtml(step.spec.context?.trim() ?? "")
  const answer = a.answerFor(step.q, step.path)
  const options = step.spec.options ?? []
  const multi = step.spec.kind === "multi"
  // A free-text answer already typed on a single-choice step (and no chip over it) opens the box, so a
  // step revisited through Back or Change shows what was written rather than a closed row.
  const textOpen = !a.readAndAnswerHost && (options.length === 0 || writing || (!multi && answer.chosen === null && answer.text.trim() !== ""))
  return (
    <div data-answer-question>
      <LinkedHtml className={`px-[18px] pb-3 pt-1 text-[17px] font-semibold leading-[23px] text-fg ${QUESTION_PROSE}`} html={html} />
      {/* The context at the card body's scale and strength (`card-md` makes the markdown inherit both), so
          the question above stays the ask. Scrolls sideways rather than widening the sheet: a table is
          the commonest thing a worker puts here. */}
      {contextHtml && (
        <div data-question-context className="card-md min-w-0 overflow-x-auto px-[18px] pb-3 text-fg/75">
          <LinkedHtml className="md-body" html={contextHtml} />
        </div>
      )}
      {options.length > 0 && (
        <div role={multi ? "group" : "radiogroup"} className="border-b border-border">
          {options.map((option, i) => (
            <OptionRow
              key={i}
              option={option}
              multi={multi}
              on={multi ? (answer.chosenSet ?? []).includes(i) : answer.chosen === i}
              onClick={() => (multi ? a.onChip(step.q, step.path, true, i) : onPick(i))}
            />
          ))}
          {!textOpen && !a.readAndAnswerHost && (
            <button type="button" data-answer-write onClick={onWrite} className={`${ROW} text-left`}>
              <Mark multi={multi} on={false} dashed />
              <span className="text-[15.5px] font-medium leading-[21px] text-muted">{multi ? "Add a note…" : "Write a different answer…"}</span>
            </button>
          )}
        </div>
      )}
      {textOpen && step.spec.secret && <SecretText a={a} step={step} text={answer.text} />}
      {textOpen && !step.spec.secret && (
        <FreeText
          a={a}
          step={step}
          // Autofocus only when the human asked for the box (the row tap). A free-text QUESTION opening
          // on its own would raise the keyboard over the question before it has been read.
          autoFocus={writing}
          placeholder={options.length === 0 ? "Type your answer…" : multi ? "Add a note…" : "Write a different answer…"}
        />
      )}
    </div>
  )
}

const ROW_LAYOUT = "flex w-full items-start gap-3 border-t border-border px-[18px] py-3"
export const ROW = `${ROW_LAYOUT} outline-none active:bg-hover focus-visible:bg-hover`

// The row's hit area, and how a tap inside it is routed, are OptionHitRow's, the desktop card's own: a link
// in an option follows and picks nothing, and a tap on any other pixel of the row picks it.
function OptionRow({ option, multi, on, onClick }: { option: AskedOption; multi: boolean; on: boolean; onClick: () => void }) {
  const line = oneLineDescription(option.description)
  // A multi-line description (or a legacy `preview`) is the option's rich body — a list, a diff — and
  // it decides the choice, so it renders in full under the label, as the desktop card does.
  const body = [line ? undefined : option.description?.trim(), option.preview?.trim()].filter(Boolean).join("\n\n")
  const labelId = useId()
  const lineId = useId()
  const bodyId = useId()
  return (
    <OptionHitRow
      data-answer-option
      data-on={on || undefined}
      onPick={onClick}
      // The row lights while its BUTTON is pressed or keyboard-focused, not while anything in it is: a tap
      // on a link in the text would otherwise flash the row as if it were being picked.
      className={`${ROW_LAYOUT} has-[>button:active]:bg-hover has-[>button:focus-visible]:bg-hover`}
      button={{
        role: multi ? "checkbox" : "radio",
        "aria-checked": on,
        "aria-labelledby": labelId,
        // What the old wrapping button read out as part of its name: the trade-off line and the body, the
        // context a screen-reader user needs to choose, as the desktop row describes its own trade-off.
        "aria-describedby": [line && lineId, body && bodyId].filter(Boolean).join(" ") || undefined,
      }}
    >
      <Mark multi={multi} on={on} />
      <span className="min-w-0 flex-1">
        <span id={labelId} className="block text-[15.5px] font-medium leading-[21px] text-fg">
          <InlineLabel md={option.label} />
          {/* The worker's suggestion, kept once the row is picked, as on the desktop card. */}
          {option.recommended && <RecommendedStar size={13} />}
        </span>
        {/* Inline markdown, as the desktop card's trade-off line is: printed as text it showed a code span's
            backticks and left an `owner/repo#123` or a URL dead (2026-12-04). */}
        {line && <span id={lineId} className="mt-px block text-[13px] leading-[18px] text-muted"><InlineLabel md={line} /></span>}
        {body && <OptionBody id={bodyId} md={body} />}
      </span>
    </OptionHitRow>
  )
}

function OptionBody({ id, md }: { id: string; md: string }) {
  const html = useMarkdownHtml(md)
  // `card-md` puts md-body on the card's 13px scale with an inherited colour, so the body reads muted.
  return <div id={id} className="card-md mt-1 text-muted"><LinkedHtml className="md-body" html={html} /></div>
}

/** The radio (single) or checkbox (multi) at the head of a row. A dashed ring is the free-text row.
 *  CENTRED ON THE LABEL'S CAP BAND, by measurement (sans, 15.5px on a 21px line, dsf 8, 2026-09-30): at
 *  `mt-px` the 20px mark's centre sat 0.50px below the centre of the first line's cap ink; `mt-[0.5px]`
 *  measures 0.00 in both themes. The row is `items-start`, so this offset is the whole placement. */
export function Mark({ multi, on, dashed = false }: { multi: boolean; on: boolean; dashed?: boolean }) {
  const shape = multi ? "rounded-[5px]" : "rounded-full"
  return (
    <span
      aria-hidden
      className={`mt-[0.5px] flex size-5 shrink-0 items-center justify-center border-[1.5px] ${shape} ${dashed ? "border-dashed" : ""} ${
        on ? (multi ? "border-fg bg-fg text-bg" : "border-fg") : "border-control-strong"
      }`}
    >
      {on && (multi ? <Check size={14} strokeWidth={3} /> : <span className="size-2.5 rounded-full bg-fg" />)}
    </span>
  )
}

function FreeText({ a, step, autoFocus, placeholder }: { a: RegisteredAnswering; step: AnswerStep; autoFocus: boolean; placeholder: string }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const { text, prefilled } = a.answerFor(step.q, step.path)
  const untouched = prefilled === true
  const multi = step.spec.kind === "multi"
  // Auto-grow to the content, as the desktop card's box does (reset to auto first so it can shrink).
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    fitTextareaHeight(el, (collapsed) => collapsed.scrollHeight + collapsed.offsetHeight - collapsed.clientHeight)
  }, [text])
  useEffect(() => {
    if (autoFocus) ref.current?.focus()
  }, [autoFocus])
  return (
    // Under option rows it needs its own air; straight under the question, the question's 12px is it.
    <div className={`px-[18px] ${(step.spec.options ?? []).length === 0 ? "" : "pt-3"}`}>
      <textarea
        data-scroll-view="one"
        ref={ref}
        data-answer-text
        data-1p-ignore
        // The sheet, not the drawer under it, owns this Escape (see ThreadSheet's data-claims-escape).
        data-claims-escape
        // A free-text QUESTION opens with room to write; a "different answer" beside options is one line
        // that grows.
        rows={(step.spec.options ?? []).length === 0 ? 3 : 1}
        value={text}
        placeholder={placeholder}
        onChange={(e) => a.onText(step.q, step.path, multi, e.target.value)}
        // SINGLE: the box taking focus is the human choosing to write instead, and it drops the chip —
        // the producers' shared contract (RegisteredQuestionCards onText), so what the review shows and
        // what the payload carries cannot disagree.
        onFocus={() => {
          if (!multi && !untouched) a.onText(step.q, step.path, false, text)
        }}
        // The worker's starting text untouched is confirmed by a tap in the box (or by Continue), never by
        // focus alone, which a keyboard reaches by tabbing past (QuestionBlockCard's box does the same). A
        // completed tap, not a touch: a swipe that starts in the box scrolls the sheet and confirms nothing,
        // and a selection made in it copies rather than confirms.
        onClick={(e) => confirmPrefillOnClick(e, untouched, (value) => a.onText(step.q, step.path, multi, value))}
        onMouseDown={(e) => untouchPrefillOnMultiClick(e, () => a.untouch(step.q, step.path))}
        className={SHEET_TEXTAREA}
      />
    </div>
  )
}

/** The sheet's text box, for an answer typed in and for the note under the review: one look for both. */
const SHEET_TEXTAREA = "block max-h-[40vh] w-full resize-none overflow-y-auto rounded-[12px] border border-border-strong bg-bg px-3 py-[11px] text-[16px] leading-[22px] text-fg outline-none placeholder:text-faint focus:border-fg/40"

/** A SECRET step's box: a password field, so the phone keyboard neither predicts nor learns what is
 *  pasted, and its value stays in the answering state's memory (RegisteredQuestionCards). No autofocus,
 *  for the same reason as a free-text question: the keyboard would cover the question. */
function SecretText({ a, step, text }: { a: RegisteredAnswering; step: AnswerStep; text: string }) {
  return (
    <div className="px-[18px]">
      <input
        type="password"
        data-answer-text
        data-secret-answer
        data-claims-escape
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        aria-label="Secret value"
        value={text}
        placeholder="Paste the value…"
        onChange={(e) => a.onText(step.q, step.path, false, e.target.value)}
        className="block w-full rounded-[12px] border border-border-strong bg-bg px-3 py-[11px] text-[16px] leading-[22px] text-fg outline-none placeholder:text-faint focus:border-fg/40"
      />
      <SecretCaption className="mt-2 text-[13px] leading-[18px] text-muted" />
    </div>
  )
}

function StepFooter({ a, step, first, writing, onBack, onNext }: {
  a: RegisteredAnswering
  step: AnswerStep
  first: boolean
  writing: boolean
  onBack: () => void
  onNext: () => void
}) {
  const answer = a.answerFor(step.q, step.path)
  const answered = nodeAnswered(step.spec, answer)
  // The box still holds the worker's starting text untouched: no answer yet, but Continue confirms it as
  // it stands, which makes it the answer (registeredQuestion typedAnswerText).
  const untouched = answer.prefilled === true
  const options = step.spec.options ?? []
  const typedInstead = step.spec.kind !== "multi" && answer.chosen === null && answer.text.trim() !== ""
  // Continue where a tap cannot mean "done": a multi-select, a free-text question, and a single-choice
  // step the human is writing an answer on instead of picking one.
  const continues = step.spec.kind === "multi" || options.length === 0 || writing || typedInstead
  // THE QUIET BUTTON SAYS WHAT IT DOES TO THE ANSWER. It read "Skip", which beside a prefilled box was
  // taken for "send it as it is" (2026-12-12), so it names the outcome instead, in the words the review
  // then shows on that question's row (NO_ANSWER; "Leave unanswered" pushed Continue off a 390px screen).
  // Beside an untouched starting text it leaves the box as it is: that text is no answer until confirmed.
  // Once something the human chose is kept on a single-choice step, the same button is just "Next".
  return (
    <SheetFooter>
      <button type="button" data-answer-back disabled={first} onClick={onBack} className={`${BTN} ${QUIET} disabled:opacity-35`}>
        Back
      </button>
      <span className="flex-1" />
      {!(continues && answered) && (
        <button type="button" data-answer-skip onClick={onNext} className={`${BTN} ${QUIET}`}>
          {answered ? "Next" : NO_ANSWER}
        </button>
      )}
      {continues && (
        <button
          type="button"
          data-answer-continue
          disabled={!answered && !untouched}
          onClick={() => {
            if (untouched) a.onText(step.q, step.path, step.spec.kind === "multi", answer.text)
            onNext()
          }}
          className={`${BTN} ${SOLID} px-6 disabled:opacity-35`}
        >
          Continue
        </button>
      )}
    </SheetFooter>
  )
}

// ── the review ───────────────────────────────────────────────────────────────────────────────────

function ReviewStep({ a, steps, onChange }: { a: RegisteredAnswering; steps: readonly AnswerStep[]; onChange: (key: string) => void }) {
  const rows = steps.map((s) => ({ s, said: answerSummary(s.spec, a.answerFor(s.q, s.path)) }))
  const count = rows.filter((r) => r.said !== null).length
  // The review's Send is the prompt box's (ReviewFooter), so the note box exists only where there is one.
  const replies = usePromptBoxReply() !== null
  return (
    <div data-answer-review>
      <div className="px-[18px] pb-3 pt-1 text-[17px] font-semibold leading-[23px] text-fg">
        {count === 0 ? "No answers yet" : `${count} answer${count === 1 ? "" : "s"}`}
      </div>
      <div className="border-b border-border">
        {rows.map(({ s, said }) => (
          <button key={s.key} type="button" data-answer-change={s.key} onClick={() => onChange(s.key)} className="block w-full border-t border-border px-[18px] py-2.5 text-left outline-none active:bg-hover focus-visible:bg-hover">
            <span className="line-clamp-2 block text-[13px] leading-[18px] text-muted">{plainQuestion(s.spec.question)}</span>
            <span className="mt-0.5 flex items-baseline justify-between gap-2.5">
              <span className={`min-w-0 whitespace-pre-line break-words text-[15.5px] leading-[21px] ${said === null ? "text-muted" : "font-medium text-fg"}`}>{said ?? NO_ANSWER}</span>
              <span className="shrink-0 text-[13.5px] text-muted">Change</span>
            </span>
          </button>
        ))}
      </div>
      {replies && a.slug && <ReviewNote slug={a.slug} />}
    </div>
  )
}

/** THE NOTE IS THE PROMPT BOX'S DRAFT, edited from here (the approved mockup drew it; the desktop's box
 *  is the same note, its placeholder "Add a note to send with your answer…"). One draft, so words typed
 *  in the bar before opening the sheet show here, and a note written here is still in the bar if the sheet
 *  is closed unsent. Only the prose: attachment paths ride the draft's trailing lines (lib/imagePaths), and
 *  are kept as they are. */
function ReviewNote({ slug }: { slug: string }) {
  const projectDir = useProjectDir()
  const [draft, setDraft] = useDraft(draftKey.followUp(projectDir, slug, useThreadSessionId(slug)))
  const { prose, attachments } = splitComposerValue(draft)
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (el) fitTextareaHeight(el, (collapsed) => collapsed.scrollHeight + collapsed.offsetHeight - collapsed.clientHeight)
  }, [prose])
  return (
    <div className="px-[18px] pt-3">
      <textarea
        data-scroll-view="one"
        ref={ref}
        data-answer-note
        data-1p-ignore
        data-claims-escape
        rows={1}
        value={prose}
        placeholder="Add a note…"
        aria-label="Note to send with the answers"
        onChange={(e) => setDraft(joinComposerValue(e.target.value, attachments.map((attachment) => attachment.path)))}
        className={SHEET_TEXTAREA}
      />
    </div>
  )
}

function ReviewFooter({ a, slug, onSent }: { a: RegisteredAnswering; slug: string; onSent: () => void }) {
  const reply = usePromptBoxReply()
  // A NOTE GOES ON ITS OWN. Every question left at No answer and a note written under them used to leave
  // Send disabled, so the note could only go by closing the sheet and sending it from the bar (2026-12-16).
  // It leaves as the bar would send it: a message, with the questions still open behind it.
  const [draft] = useDraft(draftKey.followUp(useProjectDir(), slug, useThreadSessionId(slug)))
  const noteOnly = a.staged === 0 && reply !== null && draft.trim() !== ""
  const send = () => {
    // THE PROMPT BOX'S SEND, as on the desktop: the staged answers and the box's words (the note above)
    // leave as ONE turn, the server settling the answers and composing them above the note
    // (FollowUpInput.answers). Until 2026-12-09 this called answerQuestions on its own and the words in the
    // bar went as a separate reply; a surface with no prompt box still sends the answers alone. LITERAL:
    // the note is a note, so one that opens on `/login` or `/fork` is sent as words, never run as a
    // command that would take the send and leave the answers behind.
    if (!reply?.run({ literal: true })) a.submit()
    // Nothing advances after a send (unlike Done): the worker resumes on this thread.
    onSent()
  }
  return (
    <SheetFooter>
      <button type="button" data-answer-send disabled={(a.staged === 0 && !noteOnly) || a.sending} onClick={send} className={`${BTN} ${SOLID} flex-1 disabled:opacity-35`}>
        {a.sending ? "Sending…" : noteOnly ? "Send note" : a.staged === 1 ? "Send answer" : "Send answers"}
      </button>
    </SheetFooter>
  )
}

// ── chrome ───────────────────────────────────────────────────────────────────────────────────────

const BTN = SHEET_BUTTON
/** A step's quiet button and the review row of a question left without an answer: one wording, so the
 *  button says what the review will show. */
const NO_ANSWER = "No answer"
const QUIET = SHEET_BUTTON_QUIET
const SOLID = SHEET_BUTTON_SOLID

function SheetFooter({ children }: { children: ReactNode }) {
  return <SheetKeyboardFooter dataAttr="data-answer-footer">{children}</SheetKeyboardFooter>
}

/** The question as one plain line for the review row: its first paragraph, markdown marks dropped. */
function plainQuestion(md: string): string {
  return plainInline(md.trim().split(/\n\s*\n/)[0] ?? "")
}
