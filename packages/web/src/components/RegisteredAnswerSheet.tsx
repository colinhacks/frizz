import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { Check, X } from "lucide-react"
import type { AskedOption, RegisteredQuestionView } from "@frizz/shared"
import { useBackDismiss } from "../lib/backDismiss.ts"
import { answerSteps, answeredCount, firstOpenStep, oneLineDescription, type AnswerStep } from "../lib/answerSheet.ts"
import { focusInTap } from "../lib/focusInTap.ts"
import { usePresence } from "../lib/presence.ts"
import { useMarkdownHtml } from "../lib/useMarkdown.ts"
import { fitTextareaHeight } from "../lib/textareaHeight.ts"
import { draftKey, useDraft, useProjectDir, useThreadSessionId } from "../lib/drafts.ts"
import { joinComposerValue, splitComposerValue } from "../lib/imagePaths.ts"
import { usePromptBoxReply } from "../lib/sendScope.tsx"
import { NO_AUTOFILL } from "../lib/autofill.ts"
import { LinkedHtml } from "./LinkedHtml.tsx"
import { SecretCaption } from "./SecretCaption.tsx"
import { MobileBottomSheet } from "./MobileBottomSheet.tsx"
import { InlineLabel, QUESTION_PROSE, RecommendedButton, useSendAnswers } from "./PhoneQuestionCards.tsx"
import { OptionHitRow } from "./OptionHitRow.tsx"
import { RecommendedStar, confirmPrefillOnClick, untouchPrefillOnMultiClick } from "./QuestionBlockCard.tsx"
import { FollowUpRow, RegisteredAnsweringContext, SupersededNote, type RegisteredAnswering } from "./RegisteredQuestionCards.tsx"

// ANSWERING REGISTERED QUESTIONS ON A PHONE: one full page with every open question on it, each with its
// options, a box for an answer of your own, and one Send under them all (approved 2026-12-22). Opened from the
// bottom bar's "Answer", or at its own question by a tap on a card (ChatView); the transcript keeps the
// questions in view behind it as compact, read-only cards (PhoneQuestionCards).
//
// Until then it was a sheet that asked one question per step and ended on a review of them all (mockup v2 §3).
// Three questions were four screens, and what one question said was out of sight while the next was answered.
// The page is the review: every answer is on it, and changing one is a tap where it stands.
//
// IT OWNS NO ANSWER STATE. Every pick, toggle and typed answer goes through the thread's ONE
// RegisteredAnswering (the provider ChatView mounts), which is the same state the desktop cards read —
// so the send is the desktop's send (same RPC, same payload, same optimistic settle), and closing the
// page halfway keeps everything picked, on the cards and for the bar's own Send.
//
// MOUNTED MEANS OPEN, and it takes its own history entry (lib/backDismiss): a phone's Back closes the
// page, not the thread under it.
export function RegisteredAnswerSheet({ questions, startAt, onClose }: {
  questions: readonly RegisteredQuestionView[]
  /** The question to open at: the one whose card in the transcript was tapped. */
  startAt?: string
  onClose: () => void
}) {
  const a = useContext(RegisteredAnsweringContext)
  const dismiss = useBackDismiss(onClose)
  const steps = a ? answerSteps(questions, a.answersOf) : []
  // Opens where the human left off: the first question with nothing on it. A card's tap names its own instead.
  const [first] = useState(() => (a ? steps.find((s) => s.q.id === startAt)?.key ?? firstOpenStep(steps, a.answersOf) : null))

  // Every question left the open list (answered in another tab, withdrawn by the worker): nothing to
  // answer, so the page goes rather than standing empty.
  const empty = questions.length === 0
  useEffect(() => {
    if (empty) dismiss()
  }, [empty, dismiss])

  if (!a || !a.slug || empty) return null
  const title = steps.length === 1 ? "1 question" : `${steps.length} questions`
  return (
    <MobileBottomSheet
      title={title}
      onRequestClose={() => dismiss()}
      dataAttr="data-answer-sheet"
      scrollKey="answers"
      opensAt={(scroller) => {
        const at = [...scroller.querySelectorAll<HTMLElement>("[data-answer-step]")].findIndex((el) => el.dataset.answerStep === first)
        // The first question is read from the top of the page, with the space over it.
        if (at < 1) return 0
        return scroller.querySelectorAll("[data-answer-step]")[at].getBoundingClientRect().top - scroller.getBoundingClientRect().top
      }}
      page={{
        header: (
          // The thread header's row (MobileThreadHeader), so the × is where the ← it covers was.
          <header className="flex min-h-14 shrink-0 items-center gap-0.5 border-b border-border bg-panel py-1 pl-1 pr-[18px]">
            <button type="button" aria-label="Close" data-answer-close onClick={() => dismiss()} className="flex size-11 shrink-0 items-center justify-center rounded-full text-fg/90 outline-none active:bg-hover focus-visible:bg-hover">
              <X aria-hidden size={21} strokeWidth={2.1} />
            </button>
            <div className="min-w-0 flex-1 truncate pl-0.5 text-[16.5px] font-semibold tracking-[-0.01em]">{title}</div>
          </header>
        ),
      }}
      footer={<AnswerFooter a={a} slug={a.slug} questions={questions} steps={steps} onSent={() => dismiss()} />}
    >
      {questions.map((q, i) => {
        const [root, ...followUps] = steps.filter((s) => s.q.id === q.id)
        return (
          <div key={q.id} data-answer-registration={q.id}>
            <Question a={a} step={root} n={i + 1} />
            <FollowUps a={a} steps={followUps} />
            <SupersededNote q={q} className="px-[18px] pt-3" />
          </div>
        )
      })}
      <AnswerNote slug={a.slug} />
    </MobileBottomSheet>
  )
}

// ── a question ──────────────────────────────────────────────────────────────────────────────────

const followUpKey = (step: AnswerStep) => step.key

/** The questions a pick opened, right under it, each opening and closing with the pick (lib/presence). */
function FollowUps({ a, steps }: { a: RegisteredAnswering; steps: readonly AnswerStep[] }) {
  const { entries, settle } = usePresence(steps, followUpKey)
  return entries.map(({ key, item: step, phase }) => (
    <FollowUpRow key={key} rowKey={key} phase={phase} settle={settle}>
      <Question a={a} step={step} />
    </FollowUpRow>
  ))
}

function Question({ a, step, n }: { a: RegisteredAnswering; step: AnswerStep; n?: number }) {
  const html = useMarkdownHtml(step.spec.question)
  // A ```question fence's context below its `---` — the table or diff the human needs to answer cold.
  const contextHtml = useMarkdownHtml(step.spec.context?.trim() ?? "")
  const ref = useRef<HTMLElement>(null)
  // The box is open because its row was tapped. Closed again by a pick, which is the answer then.
  const [writing, setWriting] = useState(false)
  const answer = a.answerFor(step.q, step.path)
  const options = step.spec.options ?? []
  const multi = step.spec.kind === "multi"
  // An answer already typed keeps its box open: on a single choice while no option is picked over it, on a
  // `multi` beside whatever is.
  const textOpen = !a.readAndAnswerHost && (options.length === 0 || writing || (answer.text.trim() !== "" && (multi || answer.chosen === null)))
  const write = () => focusInTap(() => ref.current?.querySelector<HTMLTextAreaElement>("[data-answer-text]"), { commit: () => setWriting(true), caretAtEnd: true })
  const caption = [n === undefined && "Follow-up", step.spec.danger && "Destructive"].filter(Boolean)
  return (
    <section ref={ref} data-answer-step={step.key} data-answer-question className="pt-6">
      {caption.length > 0 && (
        <div className="px-[18px] pb-0.5 text-[12.5px] leading-[17px] text-muted">
          {caption.map((word, i) => <span key={word as string} className={word === "Destructive" ? "text-danger-soft" : ""}>{i > 0 && " · "}{word}</span>)}
        </div>
      )}
      <div data-answer-ask className="flex gap-2.5 px-[18px] pb-3 text-[17px] font-semibold leading-[23px] text-fg">
        {n !== undefined && <span className="shrink-0 tabular-nums text-accent">{n}</span>}
        <LinkedHtml className={`min-w-0 flex-1 ${QUESTION_PROSE}`} html={html} />
      </div>
      {/* The context at the card body's scale and strength (`card-md` makes the markdown inherit both), so
          the question above stays the ask. Scrolls sideways rather than widening the page: a table is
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
              onClick={() => {
                a.onChip(step.q, step.path, multi, i)
                if (!multi) setWriting(false)
              }}
            />
          ))}
          {!textOpen && !a.readAndAnswerHost && (
            <button type="button" data-answer-write onClick={write} className={`${ROW} text-left`}>
              <Mark multi={multi} on={false} dashed />
              <span className="text-[15.5px] font-medium leading-[21px] text-muted">{OWN_ANSWER}</span>
            </button>
          )}
          {textOpen && <FreeText a={a} step={step} placeholder={OWN_ANSWER} />}
        </div>
      )}
      {textOpen && options.length === 0 && (step.spec.secret ? <SecretText a={a} step={step} text={answer.text} /> : <FreeText a={a} step={step} placeholder="Type your answer…" />)}
      {/* THE WORKER'S STARTING TEXT IS NO ANSWER UNTIL IT IS CONFIRMED (registeredQuestion typedAnswerText), and a
          filled box over a dim Send reads as a broken page. A tap in the box confirms it, as the desktop's does,
          but nothing says so; this says so. */}
      {textOpen && step.spec.prefill !== undefined && answer.text === step.spec.prefill && (
        <button
          type="button"
          role="checkbox"
          aria-checked={!answer.prefilled}
          data-answer-as-written
          data-on={!answer.prefilled || undefined}
          onClick={() => (answer.prefilled ? a.onText(step.q, step.path, multi, answer.text) : a.untouch(step.q, step.path))}
          className="flex w-full items-start gap-3 px-[18px] py-3 text-left outline-none active:bg-hover focus-visible:bg-hover"
        >
          <Mark multi on={!answer.prefilled} />
          <span className="text-[15.5px] font-medium leading-[21px] text-fg">Use as written</span>
        </button>
      )}
    </section>
  )
}

/** One wording for every question's own box, a `multi`'s included: "Add a note…" is the page's, under them all. */
const OWN_ANSWER = "Write your own answer…"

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

function FreeText({ a, step, placeholder }: { a: RegisteredAnswering; step: AnswerStep; placeholder: string }) {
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
  const alone = (step.spec.options ?? []).length === 0
  return (
    // The last row of the options' list, in their place; straight under the question, the question's 12px is its air.
    <div className={`px-[18px] ${alone ? "" : "border-t border-border py-3"}`}>
      <textarea
        data-scroll-view="one"
        ref={ref}
        data-answer-text
        data-1p-ignore
        {...NO_AUTOFILL}
        // The sheet, not the drawer under it, owns this Escape (see ThreadSheet's data-claims-escape).
        data-claims-escape
        // A free-text QUESTION has room to write; an answer of your own beside options is one line that grows.
        rows={alone ? 3 : 1}
        value={text}
        placeholder={placeholder}
        onChange={(e) => a.onText(step.q, step.path, multi, e.target.value)}
        // SINGLE: the box taking focus is the human choosing to write instead, and it drops the chip —
        // the producers' shared contract (RegisteredQuestionCards onText), so what the page shows and
        // what the payload carries cannot disagree.
        onFocus={() => {
          if (!multi && !untouched) a.onText(step.q, step.path, false, text)
        }}
        // The worker's starting text untouched is confirmed by a tap in the box, never by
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

/** The page's text box, for an answer typed in and for the note under them all: one look for both. */
const SHEET_TEXTAREA = "block max-h-[40vh] w-full resize-none overflow-y-auto rounded-[12px] border border-border-strong bg-bg px-3 py-[11px] text-[16px] leading-[22px] text-fg outline-none placeholder:text-faint focus:border-fg/40"

/** A SECRET question's box: a password field, so the phone keyboard neither predicts nor learns what is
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

// ── the note and the send ─────────────────────────────────────────────────────────────────────

/** THE NOTE IS THE PROMPT BOX'S DRAFT, edited from here (the approved mockup drew it; the desktop's box
 *  is the same note, its placeholder "Add a note to send with your answer…"). One draft, so words typed
 *  in the bar before opening the sheet show here, and a note written here is still in the bar if the sheet
 *  is closed unsent. Only the prose: attachment paths ride the draft's trailing lines (lib/imagePaths), and
 *  are kept as they are. */
function useNoteDraft(slug: string) {
  return useDraft(draftKey.followUp(useProjectDir(), slug, useThreadSessionId(slug)))
}

function AnswerNote({ slug }: { slug: string }) {
  const replies = usePromptBoxReply() !== null
  const [draft, setDraft] = useNoteDraft(slug)
  const { prose, attachments } = splitComposerValue(draft)
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (el) fitTextareaHeight(el, (collapsed) => collapsed.scrollHeight + collapsed.offsetHeight - collapsed.clientHeight)
  }, [prose])
  // The page's Send is the prompt box's (useSendAnswers), so the note box exists only where there is one.
  if (!replies) return <div className="h-6" />
  return (
    <div className="px-[18px] py-6">
      <textarea
        data-scroll-view="one"
        ref={ref}
        data-answer-note
        data-1p-ignore
        {...NO_AUTOFILL}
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

/** The bar's own star and white button (PhoneAnswerBar), where the bar has them, so neither moves under the
 *  thumb as the page comes up over it. Send says how much of the page is answered while some of it is not: what
 *  is left goes unanswered, and the worker reads it as that. */
function AnswerFooter({ a, slug, questions, steps, onSent }: {
  a: RegisteredAnswering
  slug: string
  questions: readonly RegisteredQuestionView[]
  steps: readonly AnswerStep[]
  onSent: () => void
}) {
  const send = useSendAnswers()
  const count = answeredCount(steps, a.answersOf)
  // A NOTE GOES ON ITS OWN. With nothing answered and a note written, Send used to stay disabled, so the note
  // could only go by closing the page and sending it from the bar (2026-12-16). It leaves as the bar would send
  // it: a message, with the questions still open behind it.
  const [draft] = useNoteDraft(slug)
  const reply = usePromptBoxReply()
  const noteOnly = a.staged === 0 && reply !== null && draft.trim() !== ""
  return (
    <div data-answer-footer className="flex shrink-0 items-center gap-2 border-t border-border/60 px-2.5 pt-2">
      <RecommendedButton questions={questions} />
      <button
        type="button"
        data-answer-send
        disabled={(a.staged === 0 && !noteOnly) || a.sending}
        onClick={() => {
          send()
          // Nothing advances after a send (unlike Mark done): the worker resumes on this thread.
          onSent()
        }}
        className="flex h-[42px] min-w-0 flex-1 items-center justify-center rounded-full bg-fg px-4 text-[15px] font-semibold text-bg active:opacity-90 disabled:opacity-35"
      >
        <span className="-translate-y-[0.045em]">{a.sending ? "Sending…" : noteOnly ? "Send note" : count > 0 && count < steps.length ? `Send ${count} of ${steps.length}` : "Send"}</span>
      </button>
    </div>
  )
}
