// THE question card — the single component every question in frizz renders through, whatever produced
// it. There are two producers and one look:
//
//   1. a ```question fence in an assistant message (lib/questionBlocks.ts parses the markdown), and
//   2. a NATIVE AskUserQuestion tool call from the Claude session broker, whose interaction record is
//      converted to the same model by lib/interactionQuestion.ts.
//
// They share a data model, which is why they can share a component: a question, options each with a
// one-line trade-off, an optional "select several" mode, and a free-text row at the bottom. The
// tool call's `multiSelect` IS the fence's `multi` tag; its `options[].label/description` ARE the
// fence's option lines. Anything that reads as a difference between them is a bug in a producer, not a
// reason for a second card (maintainer 2026-07-27).
//
// THE BODY IS ITS OWN COMPONENT (QuestionBody), so a registered question's follow-ups draw INSIDE their
// parent's card, indented behind a rule, rather than as cards nested in it (RegisteredQuestionCards).
// Every question keeps a card of its own: a card holding several, numbered, was tried on
// colinhacks/frizz#172 and dropped (maintainer 2026-12-02), and so were lettered keys no keypress picks.
//
// It lives in its own module rather than in ChatView so BOTH producers can reach it: the interaction
// surface (InteractionCards.tsx) is imported BY ChatView, so a question card defined inside ChatView
// could only have been shared through a module cycle.
import { Fragment, type MouseEvent, type ReactNode, useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { AlertTriangle, Check, CircleHelp, KeyRound, ListChecks, Star } from "lucide-react"
import { SECRET_ANSWER_MASK } from "@frizz/shared"
import { useInlineMarkdownHtml, useMarkdownHtml } from "../lib/useMarkdown.ts"
import { boxKey, shouldSubmitStagedEnter } from "../lib/composerKeyboard.ts"
import { armEnterAfterPick } from "../lib/pickEnter.ts"
import { parseQuestionBlock, splitOptionId, splitOptionTrade, type BlockAnswer, type ParsedQuestion, type QuestionKind } from "../lib/questionBlocks.ts"
import { fitTextareaHeight } from "../lib/textareaHeight.ts"
import { NO_AUTOFILL } from "../lib/autofill.ts"
import { clickIsSpokenFor, OptionHitRow } from "./OptionHitRow.tsx"
import { LinkedHtml } from "./LinkedHtml.tsx"
import { SecretCaption } from "./SecretCaption.tsx"
import { BLOCK_RADIUS, KindLabel, TranscriptCard } from "./TranscriptCard.tsx"
import { ExpandIcon } from "./ui/ExpandIcon.tsx"

/** A CLICK IN A BOX STILL HOLDING THE WORKER'S STARTING TEXT CONFIRMS IT, AT ONCE, unless the click leaves
 *  text selected: a drag that ends in the box still delivers a click, with a selection made (found by review
 *  on colinhacks/frizz#280). A double- or triple-click's later presses take back the confirmation its own
 *  first click made (`untouchPrefillOnMultiClick`), since that click confirmed before the second selected a
 *  word; a confirmation from an earlier gesture, or an edit, stands. No timer: waiting out the multi-click
 *  window lost to a slow double-click, and to a send made inside the wait. The desktop card's box and the
 *  phone sheet's both go through here. */
export function confirmPrefillOnClick(e: MouseEvent<HTMLTextAreaElement>, untouched: boolean, confirm: (text: string) => void): void {
  const box = e.currentTarget
  if (!untouched || e.detail > 1 || box.selectionStart !== box.selectionEnd) return
  confirm(box.value)
  confirmedThisGesture.add(box)
}

/** The boxes whose current multi-click began by confirming the starting text: only that confirmation is
 *  the gesture's to take back. A new gesture's first press forgets it. */
const confirmedThisGesture = new WeakSet<HTMLTextAreaElement>()

/** A press in the box: the first of a gesture starts it afresh, and a later one of a double- or
 *  triple-click (which selects a word or a line) returns the box to untouched if that gesture's own first
 *  click confirmed it (the controller also checks the text, so an edit is never undone). */
export function untouchPrefillOnMultiClick(e: MouseEvent<HTMLTextAreaElement>, untouch: (() => void) | undefined): void {
  const box = e.currentTarget
  if (e.detail <= 1) {
    confirmedThisGesture.delete(box)
    return
  }
  if (!confirmedThisGesture.has(box)) return
  confirmedThisGesture.delete(box)
  untouch?.()
}

export interface BlockInteractive {
  answer: BlockAnswer
  onChip: (optIdx: number, optText: string) => void
  /** The free-text box's content. CONTRACT for a single-select question: the producer must also drop
   *  `answer.chosen` — the card calls this with the text UNCHANGED when the box takes focus, and that
   *  call is what unselects the chip. Two producers wrote only the text and left the chip lit beside
   *  a focused box until 2026-08-28. MULTI keeps its toggled set. */
  onText: (text: string) => void
  /** Return a box still holding the question's starting text, unedited, to untouched (no answer). Only a
   *  question with a `prefill` passes it. */
  onUntouch?: () => void
  onSubmit: () => void
  /** No free-text row: a read-and-answer session picks listed options and types nothing. */
  optionsOnly?: boolean
}

/** What a question card's ANSWER says, when it is read back: the picked options (indices into the
 *  question's options) and any text that named none. Neither ⇒ the ask ended unanswered. */
export interface SettledAnswer {
  chosenIdxs: number[]
  text?: string
}

/** The kind line a card wears for one question: its glyph and its word, in sentence case. */
export function questionKindOf(q: Pick<ParsedQuestion, "danger" | "secret" | "kind">): { icon: typeof CircleHelp; label: string } {
  if (q.danger) return { icon: AlertTriangle, label: q.secret ? "Secret" : q.kind === "multi" ? "Select multiple" : "Question" }
  if (q.secret) return { icon: KeyRound, label: "Secret" }
  if (q.kind === "multi") return { icon: ListChecks, label: "Select multiple" }
  return { icon: CircleHelp, label: "Question" }
}

/** How many of a settled question's options the card keeps out of sight: every one nobody picked, once
 *  something was picked or typed. A question that ended unanswered shows them all, so nothing hides. */
function hiddenOptionCount(q: ParsedQuestion, settled: SettledAnswer): number {
  if (settled.chosenIdxs.length === 0 && !settled.text) return 0
  return q.options.length - settled.chosenIdxs.length
}

// A ```question block, set off from the surrounding prose: the shared card chrome with a muted kind line
// (NOT yellow — that's the focus motif). A `danger` block (the destructive gate — force-merge, deletion,
// rollback) layers the app's red risk language onto the kind line. The context renders as markdown; the
// options render as ONE bordered list of rows, each led by a radio or a checkbox mark, with the free-text
// row as its last row. When `interactive` is present (the live message), rows are clickable; otherwise everything is
// read-only. EVERY kind stages its answer the same way — pick and/or type, then Send answers. Nothing in
// a question card sends on a single click (maintainer 2026-07-26).
//
// THE MODEL IT RENDERS is `ParsedQuestion` (lib/questionBlocks.ts) — the neutral shape, not a
// fence-shaped one. A caller supplies EITHER the raw fence body (producer 1, parsed here) or an
// already-built `question` (producer 2, the native tool call). Everything below this line reads only
// from `parsed`, so neither producer can drift into its own styling.
export function QuestionBlockCard({
  raw,
  question,
  questionKind,
  danger,
  interactive,
  aside,
  label,
  settled,
  pending,
}: {
  /** Producer 1: the raw body of a ```question fence, parsed here. */
  raw?: string
  /** Producer 2: an already-built question (a native AskUserQuestion tool call). */
  question?: ParsedQuestion
  questionKind?: QuestionKind
  danger?: boolean
  interactive?: BlockInteractive
  /** A control for the card's kind line, at its far right (a registered question's ×). */
  aside?: ReactNode
  /** Overrides the card's kind word ("Question dismissed"). Absent ⇒ the kind's own word. */
  label?: string
  /** The SETTLED state of an ask read back out of the transcript. Read-only by definition (never
   *  combined with `interactive`): the picks draw as the record, the rest fold behind one row under
   *  them, and an ask that ended with neither a pick nor text folds to its question (FoldedQuestionCard). */
  settled?: SettledAnswer
  /** A question that is about to become answerable — a ```question fence in the second before the server
   *  registers its row (UnregisteredQuestionCard). Read-only, but drawn with the ROWS the answerable card
   *  has: the free-text row, disabled, so the card does not grow when it goes live. */
  pending?: boolean
}) {
  const parsed = useMemo(
    () => question ?? parseQuestionBlock(raw ?? "", questionKind ?? "question", danger),
    [question, raw, questionKind, danger],
  )
  // An ANSWERED card is headed as the record it now is, "Answered" with a check, like a registered
  // question's (RegisteredQuestionCards SettledQuestionCard); one that closed with no answer folds.
  const answered = settled !== undefined && (settled.chosenIdxs.length > 0 || !!settled.text?.trim())
  if (settled && !answered) return <FoldedQuestionCard question={parsed} settled={settled} label={label ?? "Question not answered"} aside={aside} />
  const kind = answered ? { icon: Check, label: "Answered" } : questionKindOf(parsed)
  const kindLabel = label ?? kind.label
  // `risk`, not `danger`: the neutral border with a red kind line. A destructive gate is a question nobody
  // has answered wrongly yet, not a thing that has broken (2026-08-26).
  return (
    <TranscriptCard
      tone={parsed.danger && !answered ? "risk" : "neutral"}
      surface="question"
      icon={kind.icon}
      kind={kindLabel}
      label={null}
      aside={aside}
      data-question-card=""
      // A card holding an answer says so, as the registered one does (SettledQuestionCard).
      {...(answered ? { "data-question-settled": "" } : {})}
    >
      <QuestionBody question={parsed} interactive={interactive} settled={settled} pending={pending} groupLabel={kindLabel} />
    </TranscriptCard>
  )
}

/** A question that CLOSED WITHOUT AN ANSWER: withdrawn, dismissed, moved to another thread, or steered past.
 *  Nobody is choosing any more, so the card is what happened and what was asked, and its context and
 *  options wait behind the expand icon. Drawn whole and greyed until 2026-12-29, a withdrawn question with
 *  a table and three options stood 456px tall (610 on a phone) between the paragraphs around it.
 *
 *  FOLDED, the whole card opens it; OPEN, only the kind line closes it, so the text under it can be read
 *  and selected. Nothing above the options moves either way. Composed from the shared card's own pieces
 *  rather than drawn as a TranscriptCard, whose kind head rules a body off below it. Never red: a
 *  destructive question that closed is no longer a gate. */
function FoldedQuestionCard({ question, settled, label, aside }: { question: ParsedQuestion; settled: SettledAnswer; label: string; aside?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const more = question.options.length > 0 || Boolean(question.detailMd || question.trailingMd)
  const toggle = () => setOpen((v) => !v)
  return (
    <div
      data-question-card=""
      onClick={(e) => {
        if (!more || clickIsSpokenFor(e)) return
        if (open && !(e.target as Element).closest("[data-question-fold]")) return
        toggle()
      }}
      className={`group/fold min-w-0 ${BLOCK_RADIUS} border border-question-border bg-question px-4 pt-3 ${open ? "pb-4" : "pb-3"} ${more && !open ? "cursor-pointer" : ""}`}
    >
      <div data-question-fold className={`flex min-w-0 items-center gap-3 ${more ? "cursor-pointer" : ""}`}>
        <KindLabel icon={questionKindOf(question).icon} evenInk>{label}</KindLabel>
        <span className="ml-auto flex min-w-0 shrink-0 items-center gap-3">
          {aside}
          {more && (
            <button
              type="button"
              aria-expanded={open}
              aria-label="Question details"
              onClick={toggle}
              onMouseDown={(e) => e.preventDefault()}
              // The box is trimmed to the glyph's ink: `p-1` for the hit area, and lucide's pair paints the
              // middle half of its 14px box, so 4 + 3.5 come off each side.
              className="-mx-[7.5px] -my-1 rounded-md p-1 text-[14px] text-muted outline-none transition-colors group-hover/fold:text-fg focus-visible:inset-ring focus-visible:inset-ring-focus-ink-60"
            >
              <ExpandIcon open={open} centered />
            </button>
          )}
        </span>
      </div>
      <div className="card-md mt-1 min-w-0 text-muted">
        <QuestionBody question={question} settled={settled} groupLabel={label} folded={!open} />
      </div>
    </div>
  )
}

/** The row under an answered question's picks that unfolds the options nobody picked, BELOW it, in the
 *  same list. It was a line at the card's foot until 2026-12-07, which opened the options in their old
 *  places up the card, above the line clicked, and summed a follow-up's options into its root's count
 *  (maintainer). Each list now carries its
 *  own row. A row of the list on the options' grid, so the expand icon takes the marks' column and the
 *  words start where the labels do. */
function OtherOptionsRow({ count, open, onToggle }: { count: number; open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      data-question-others
      aria-expanded={open}
      onClick={onToggle}
      onMouseDown={(e) => e.preventDefault()}
      className="flex w-full items-baseline gap-x-2.5 px-3 py-2 text-left text-[12px] leading-5 text-muted outline-none transition-colors hover:bg-hover hover:text-fg focus-visible:inset-ring focus-visible:inset-ring-focus-ink-60"
    >
      <ExpandIcon open={open} />
      <span>{open ? "Hide other options" : `${count} other option${count === 1 ? "" : "s"}`}</span>
    </button>
  )
}

/** ONE question's ask and its options, inside whatever card holds it. A card of one question draws one;
 *  a registered question draws one per live node of its tree, its follow-ups indented under the root. */
export function QuestionBody({
  question: parsed,
  interactive,
  settled,
  pending,
  groupLabel,
  folded,
}: {
  question: ParsedQuestion
  interactive?: BlockInteractive
  settled?: SettledAnswer
  pending?: boolean
  /** Names the options group when the question has no text of its own to name it by. */
  groupLabel: string
  /** Set by the card of a question that closed without an answer (FoldedQuestionCard), which says so in its
   *  own heading: true draws the ask alone, false the rest under it. */
  folded?: boolean
}) {
  const html = useMarkdownHtml(parsed.contextMd)
  const detailHtml = useMarkdownHtml(parsed.detailMd ?? "")
  const trailingHtml = useMarkdownHtml(parsed.trailingMd ?? "")
  const recIdxs = parsed.recommendedIdxs
  const recHtml = useInlineMarkdownHtml(parsed.recommendation ?? "")
  const isMulti = parsed.kind === "multi"
  const chosen = interactive?.answer.chosen ?? null
  const chosenSet = interactive?.answer.chosenSet ?? []
  const freetext = interactive?.answer.text ?? ""
  // A box still holding the question's starting text (`prefill`) untouched is no answer, so it is not
  // drawn as one; a click into it makes the text the human's (onFocus below), and it is staged from then
  // on (registeredQuestion typedAnswerText).
  const untouchedPrefill = interactive?.answer.prefilled === true
  const typed = freetext.trim() !== "" && !untouchedPrefill
  // The free-text answer is an AUTO-EXPANDING textarea: reset to `auto` so it can SHRINK when text is
  // deleted, then lock to the content height so the row grows line by line as the answer is typed.
  const taRef = useRef<HTMLTextAreaElement>(null)
  // The options list is the card's keyboard rest: a pick parks focus here so Enter sends the staged
  // answers right after it, without the free-text box having to hold focus. tabIndex=-1: reachable by
  // script, skipped by Tab.
  const gridRef = useRef<HTMLDivElement>(null)
  // The card's send as of its latest render, for the Enter a pick arms (lib/pickEnter): that Enter can come
  // after this card has been replaced, and it must send what the pick staged, not what this click saw.
  const submitRef = useRef(interactive?.onSubmit)
  submitRef.current = interactive?.onSubmit
  const questionId = useId()
  useLayoutEffect(() => {
    const ta = taRef.current
    if (!ta) return
    fitTextareaHeight(ta, (collapsed) => collapsed.scrollHeight + collapsed.offsetHeight - collapsed.clientHeight)
  }, [freetext])

  const answered = settled !== undefined && (settled.chosenIdxs.length > 0 || Boolean(settled.text))
  // A SETTLED card is a record of the answer: the picks draw, and the rest wait behind the "other options"
  // row under them, which unfolds them below itself (maintainer 2026-09-25). One that ended unanswered has
  // no picks, so every option it draws is dimmed.
  const [othersOpen, setOthersOpen] = useState(false)
  const hidden = answered ? hiddenOptionCount(parsed, settled!) : 0
  const isPick = (i: number) => !answered || settled!.chosenIdxs.includes(i)
  const textRow = interactive && !interactive.optionsOnly
  // The free-text row wears a mark only beside options: alone, a question asks for words, and a mark
  // would offer a choice there is none of.
  const textGrid = parsed.options.length > 0 ? ROW_GRID : "block"
  const textMark = (state: MarkState) => parsed.options.length > 0 && <OptionMark multi={isMulti} state={state} dashed />
  const hasRows = parsed.options.length > 0 || textRow || pending || (answered && settled!.text)
  const optionRow = (opt: string, i: number) => (
    <Fragment key={i}>
      {/* A group heading the worker wrote between choices ("Melee family:" over D–F) rides WITH its
          option rather than being stranded below the list as unanswerable prose. */}
      {parsed.optionHeadings?.[i] && <OptionHeading md={parsed.optionHeadings[i]!} />}
      <OptionRow
        label={opt}
        // The option's BODY — a multi-line trade-off, the diff, the message that would actually be
        // posted — rendered INSIDE the row, ALWAYS (maintainer 2026-09-01).
        bodyMd={parsed.optionBodies?.[i]}
        name={parsed.optionNames?.[i]}
        multi={isMulti}
        recommended={recIdxs.includes(i)}
        recTitle={recIdxs[0] === i ? parsed.recommendedNote : undefined}
        // MULTI: selected == toggled in the set. SINGLE: selected while the row is the staged
        // answer — picking it again lets it go, and the free-text box taking focus clears it.
        selected={isMulti ? chosenSet.includes(i) : chosen === i}
        picked={settled?.chosenIdxs.includes(i) ?? false}
        dimmed={settled !== undefined && !settled.chosenIdxs.includes(i)}
        disabled={!interactive}
        onClick={(clicks) => {
          if (!interactive) return
          // THE SECOND CLICK OF A DOUBLE-CLICK IS THE SAME PICK, not a change of mind: picking a
          // picked option lets it go, so a double-click would pick it and let it go again.
          const was = isMulti ? chosenSet.includes(i) : chosen === i
          if (!(clicks > 1 && was)) interactive.onChip(i, opt)
          // The next Enter sends, wherever the focus is by then (lib/pickEnter).
          armEnterAfterPick(() => submitRef.current?.(), gridRef.current)
          // Park keyboard focus on the list, so an Enter sends right after the click. MULTI with
          // the note box focused is the exception: picks and a note coexist there, so the caret
          // stays put. For SINGLE this also blurs the free-text box (its mousedown is prevented).
          if (isMulti && taRef.current && document.activeElement === taRef.current) return
          gridRef.current?.focus({ preventScroll: true })
        }}
      />
    </Fragment>
  )

  const ask = html && (
    <div id={questionId} data-question-text className={settled ? "text-muted" : "font-medium text-fg"}>
      <LinkedHtml className="md-body" html={html} />
    </div>
  )
  if (folded) return <div data-question-body className="min-w-0">{ask}</div>
  return (
    <div data-question-body className="min-w-0">
      {/* FULL-strength while it asks, against the card's stepped-down description color: this body is not
          a description of the kind line, it IS the ask. Settled, the ask steps back to muted, and an
          answered card's pick is the loudest thing on it. The color rides a WRAPPER because `.card-md .md-body`
          inherits color by design (and outranks a utility on the element). */}
      {ask}
      {/* Kept once answered: in a fence-asked thread the card is the only place the context is drawn. */}
      {parsed.detailMd && (
        <div data-question-context className={html ? "mt-[13px]" : undefined}>
          <LinkedHtml className="md-body" html={detailHtml} />
        </div>
      )}
      {hasRows && (
        <div
          ref={gridRef}
          tabIndex={-1}
          // Enter (or ⌘/Ctrl-Enter) sends the staged answers from inside the options — above all right
          // after a pick, which focuses the list. The free-text box handles the same keys itself and
          // stops propagation, so this never double-fires; a Tab-focused row or a link in one keeps its
          // native Enter, since the send only fires when the list ITSELF holds focus.
          onKeyDown={(e) => {
            if (!interactive || e.target !== e.currentTarget) return
            if (shouldSubmitStagedEnter(boxKey(e))) {
              e.preventDefault()
              e.stopPropagation()
              interactive.onSubmit()
            }
          }}
          data-question-grid
          // ONE control to assistive tech: a group named by the question. `group`, not `radiogroup`: see
          // the option's `aria-pressed`.
          role="group"
          aria-labelledby={html ? questionId : undefined}
          aria-label={html ? undefined : groupLabel}
          // ANSWERED, the picks keep the list they were picked from, marked, rather than turning into plain
          // lines.
          className="mt-3 flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border bg-bg/40 outline-none"
        >
          {parsed.options.map((opt, i) => isPick(i) && optionRow(opt, i))}
          {/* The free-text answer IS the final option: the last row of the same list, its mark dashed (the
              phone sheet's free-text row, RegisteredAnswerSheet's Mark), and an auto-growing textarea rather
              than a one-line input so a long "something else…" answer stays fully visible. */}
          {interactive && textRow && (
            <div
              data-question-text-row
              className={`relative ${textGrid} px-3 py-2.5 transition-colors ${
                typed && (isMulti || chosen === null) ? "bg-selection" : "focus-within:bg-hover"
              }`}
            >
              {textMark(typed && (isMulti || chosen === null) ? "selected" : "live")}
              {parsed.secret ? (
                // A SECRET IS A PASSWORD FIELD, not a masked textarea: `type="password"` is what tells a
                // phone keyboard to stop predicting and learning what is typed, and a password manager to
                // offer a fill. One line, because a code or a token is one line. Its value lives in the
                // answering state's memory, never the draft store (RegisteredQuestionCards).
                <input
                  type="password"
                  data-secret-answer
                  data-surface="questionAnswer"
                  data-claims-escape
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  aria-label="Secret value"
                  value={freetext}
                  onChange={(e) => interactive.onText(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation()
                    if (e.key === "Escape") {
                      e.preventDefault()
                      gridRef.current?.focus({ preventScroll: true })
                      return
                    }
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      interactive.onSubmit()
                    }
                  }}
                  placeholder="Paste the value…"
                  className={TEXT_INPUT}
                />
              ) : (
                <textarea
                  ref={taRef}
                  data-1p-ignore
                  {...NO_AUTOFILL}
                  rows={1}
                  // Its own surface tag, not the thread's prompt box. Escape climbs out onto this question's
                  // own options (where Enter sends the answers) and CLAIMS the key, so an enclosing drawer
                  // stays open (ThreadSheet reads `data-claims-escape`).
                  data-surface="questionAnswer"
                  data-claims-escape
                  aria-label={isMulti ? "Add a note" : parsed.options.length ? "Something else" : "Your answer"}
                  value={freetext}
                  onChange={(e) => interactive.onText(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation()
                    if (e.key === "Escape") {
                      e.preventDefault()
                      gridRef.current?.focus({ preventScroll: true })
                      return
                    }
                    // Enter (or ⌘/Ctrl-Enter) sends the staged answers; Shift/Option-Enter write a newline.
                    if (shouldSubmitStagedEnter(boxKey(e))) {
                      e.preventDefault()
                      if (!untouchedPrefill) return interactive.onSubmit()
                      // Enter on the worker's starting text untouched confirms it and sends it. The send
                      // waits for the render that stages it, and takes the card's send as of that render.
                      interactive.onText(freetext)
                      setTimeout(() => submitRef.current?.())
                    }
                  }}
                  // SINGLE: entering the box MOVES the selection here — a chosen row lets go. MULTI keeps its
                  // toggled set (the note only adds to it).
                  onFocus={() => {
                    if (!isMulti && chosen !== null) interactive.onText(freetext)
                  }}
                  // A CLICK in a box still holding the question's starting text untouched makes that text the
                  // human's, so it goes back as it stands. Focus alone does not: tabbing through the card on
                  // the way to the prompt box must not stage a guess nobody confirmed (found by review on
                  // colinhacks/frizz#280). Typing confirms it too, through onChange. A COMPLETED click, not a
                  // press: a right-click or a press dragged away is not one, and nor is a drag that selects
                  // text, which still ends in a click.
                  onClick={(e) => confirmPrefillOnClick(e, untouchedPrefill, interactive.onText)}
                  onMouseDown={(e) => untouchPrefillOnMultiClick(e, interactive.onUntouch)}
                  placeholder={isMulti ? "Add a note…" : parsed.options.length ? "Something else…" : "Type your answer…"}
                  className={`${TEXT_INPUT} resize-none overflow-hidden`}
                />
              )}
            </div>
          )}
          {/* THE SAME ROW BEFORE IT CAN BE TYPED IN (`pending`): the mark and the placeholder, at the
              textarea's own line height, so the card does not move when it becomes answerable. */}
          {!interactive && pending && (
            <div data-question-pending-text aria-hidden className={`${textGrid} px-3 py-2.5`}>
              {textMark("idle")}
              <span className="block truncate text-[13px] leading-5 text-muted-80">
                {parsed.secret ? "Paste the value…" : isMulti ? "Add a note…" : parsed.options.length ? "Something else…" : "Type your answer…"}
              </span>
            </div>
          )}
          {/* The SETTLED answer's own words, when it named no option or added a note: the last row, its mark
              dashed like the free-text row it was typed in. A secret draws the mask, never the delivery note. */}
          {answered && settled!.text && (
            <div data-question-settled-text className={`${textGrid} px-3 py-2.5`}>
              {textMark("picked")}
              <span className="block min-w-0 whitespace-pre-wrap text-[13px] leading-5 text-fg [overflow-wrap:anywhere]">
                {parsed.secret ? SECRET_ANSWER_MASK : settled!.text}
              </span>
            </div>
          )}
          {hidden > 0 && <OtherOptionsRow count={hidden} open={othersOpen} onToggle={() => setOthersOpen((v) => !v)} />}
          {othersOpen && parsed.options.map((opt, i) => !isPick(i) && optionRow(opt, i))}
        </div>
      )}
      {interactive && textRow && parsed.secret && <SecretCaption className="mt-2 text-[11px] leading-snug text-muted" />}
      {!interactive && pending && parsed.secret && <SecretCaption className="mt-2 text-[11px] leading-snug text-muted" />}
      {/* A follow-up nobody answered, inside a card that is headed "Answered". Without a word saying so the
          dimmed rows read as merely waiting. */}
      {settled && !answered && folded === undefined && <div className="mt-2 text-[12px] text-muted-70">Not answered</div>}
      {/* A "Note: …" footnote the worker wrote AFTER the options, below the list (muted) so the choices
          stay answerable instead of swallowing it. */}
      {parsed.trailingMd && (
        <div data-question-note className="mt-2 text-muted-70">
          <LinkedHtml className="md-body" html={trailingHtml} />
        </div>
      )}
      {/* The caption fallback survives ONLY when the recommendation didn't match an option. */}
      {parsed.recommendation && recIdxs.length === 0 && !answered && (
        <LinkedHtml className="md-inline mt-1.5 block text-[12px] text-muted-70" html={recHtml} />
      )}
    </div>
  )
}

// The free-text row's box: no border or fill of its own — the ROW is the box, like every option's.
const TEXT_INPUT = "block w-full min-w-0 bg-transparent p-0 text-[13px] leading-5 text-fg outline-none placeholder:text-muted-80"

// A group heading between options. Its own component only so the markdown parse can be memoized per
// heading — a hook can't be called inside the options .map().
function OptionHeading({ md }: { md: string }) {
  const html = useInlineMarkdownHtml(md.split("\n").join(" "))
  return (
    <div className="bg-question px-3 pb-1.5 pt-3 text-fg">
      <LinkedHtml className="md-body" html={html} />
    </div>
  )
}

// Every row of the options list: the mark's 16px column, then the label, on one left edge.
const ROW_GRID = "grid grid-cols-[16px_minmax(0,1fr)] items-start gap-x-2.5"

// A single answer choice: one row of the options list, led by its mark (a radio, or a checkbox on a
// `multi`), which fills with the accent while the row is the staged answer and with a quiet neutral once
// it is the recorded one.
//
// Its hit area, and how a click inside it is routed, are OptionHitRow's: the phone's answer sheet draws its
// rows on the same one.
function OptionRow({
  label,
  bodyMd,
  name,
  selected,
  picked,
  dimmed,
  disabled,
  multi = false,
  recommended,
  recTitle,
  onClick,
}: {
  /** The option line as the producer wrote it, identifier and trade-off included ("B. SQLite — …"). */
  label: string
  bodyMd?: string
  /** The option's own label, when the producer knows it (see splitOptionTrade). */
  name?: string
  selected: boolean
  /** The recorded answer of a SETTLED ask named this option. */
  picked: boolean
  /** An option the settled answer did NOT name, drawn only while the card shows every option. */
  dimmed: boolean
  disabled: boolean
  multi?: boolean
  recommended?: boolean
  recTitle?: string
  /** `clicks` is the click's `detail`: 2 for the second click of a double-click, 0 from the keyboard. */
  onClick: (clicks: number) => void
}) {
  // A producer's own identifier ("B.") comes off the label line and is not drawn: the mark leads the row.
  const { label: labelText, trade } = splitOptionTrade(splitOptionId(label).rest, name)
  const labelHtml = useInlineMarkdownHtml(labelText)
  const tradeHtml = useInlineMarkdownHtml(trade ?? "")
  const bodyHtml = useMarkdownHtml(bodyMd ?? "")
  const labelId = useId()
  const tradeId = useId()
  const live = !disabled
  return (
    <OptionHitRow
      data-question-option
      data-picked={picked || undefined}
      title={recTitle}
      disabled={disabled}
      onPick={onClick}
      className={`${ROW_GRID} px-3 py-2.5 transition-colors ${
        selected ? "bg-selection" : live ? "hover:bg-hover" : ""
      } ${dimmed ? "opacity-55" : ""}`}
      button={{
        "aria-labelledby": labelId,
        "aria-describedby": trade ? tradeId : undefined,
        // WHICH OPTION IS PICKED is said as well as drawn. A TOGGLE button, for a single choice as well
        // as a multi, and not `role="radio"`: picking the chosen option again lets it go, which a radio
        // cannot do, and a radio group promises arrow keys where these are reached by Tab.
        "aria-pressed": selected || picked,
        onMouseDown: (e) => e.preventDefault(),
        // `inset-ring`, never `ring-inset`: the theme has a color named `inset`, so `ring-inset` also painted
        // the ring in the card's own near-black (ui/SegmentedControl says the same).
        className: "focus-visible:inset-ring focus-visible:inset-ring-focus-ink-60",
      }}
    >
      <OptionMark multi={multi} state={selected ? "selected" : picked ? "picked" : live ? "live" : "idle"} />
      <div className="min-w-0">
        {/* The label is the button's accessible name and the trade-off its description; the body is detail. */}
        <div id={labelId} className={`text-[13px] font-medium leading-5 ${live || picked ? "text-fg" : "text-fg/70"}`}>
          <LinkedHtml as="span" className="md-inline" html={labelHtml} />
          {/* The worker's pick, and it stays once the row is picked or recorded, so the settled card still
              shows whether the answer took the recommendation (maintainer 2026-12-10, reversing 2026-12-02's
              hide-on-select). */}
          {recommended && <RecommendedStar />}
        </div>
        {trade && <div id={tradeId} className="mt-px"><LinkedHtml as="div" className="md-inline text-[12px] leading-[18px] text-muted" html={tradeHtml} /></div>}
        {bodyMd !== undefined && <LinkedHtml className="md-body mt-1.5 text-muted" html={bodyHtml} />}
      </div>
    </OptionHitRow>
  )
}

/** The worker's pick, marked by a small accent star after the label. It replaced a tracked-caps
 *  "RECOMMENDED" pill that floated over the label's first line (2026-12-02). A WORD JOINER ties it to the
 *  label's last word, so it never wraps onto a line alone; the word itself rides a tooltip and the
 *  accessible name. `-top-[0.07em]` centers the star's INK on the label's cap band: sitting on the baseline
 *  it rode 0.91px low on the 13px label (sans, dsf 2, 2026-12-02). In `em`, because the star is sized with
 *  its label everywhere it appears (11px on 13, 12 on 14, 13 on 15.5). */
export function RecommendedStar({ size = 11 }: { size?: number }) {
  return (
    <span data-recommended className="whitespace-nowrap">
      {"\u2060"}
      <Star role="img" aria-label="Recommended" size={size} strokeWidth={0} fill="currentColor" className="relative -top-[0.07em] ml-[5px] inline-block text-accent">
        <title>Recommended</title>
      </Star>
    </span>
  )
}

// An option's mark, in the row's first 16px column so every label in the list starts on one edge: a
// radio, or a checkbox on a `multi`, the shapes the phone's answer sheet draws (RegisteredAnswerSheet's
// Mark), and DASHED on the free-text row. Filled with the accent while the row is the staged answer (the
// awaiting-you motif), with the ink once it is the recorded one. No letter: nothing on the keyboard picks
// an option, and a lettered key promised it did (colinhacks/frizz#172).
type MarkState = "idle" | "live" | "selected" | "picked"
function OptionMark({ multi, state, dashed = false }: { multi: boolean; state: MarkState; dashed?: boolean }) {
  // Whole class names, never built from parts: Tailwind only generates the ones it can read in the source.
  // The CONTROL tokens, not the card's border ones: light mode's border-strong (#cecece) left an empty ring
  // barely there on white, where a control's edge wants the contrast of control-strong (#7d7d7d).
  const ring =
    state === "selected" ? (multi ? "border-accent-fill bg-accent-fill text-on-accent" : "border-accent-fill")
    : state === "picked" ? (multi ? "border-fg bg-fg text-bg" : "border-fg")
    : state === "live" ? "border-control-strong"
    : "border-control-border"
  const on = state === "selected" || state === "picked"
  return (
    <span
      aria-hidden
      data-option-key
      // `mt-0.5` centers the 16px mark on the 20px line; the label's cap band sits a little lower, and the
      // mark read 0.25–0.44px high against it (sans 13px, dsf 2, 2026-12-02), so half a pixel more.
      className={`mt-0.5 flex size-4 shrink-0 translate-y-[0.5px] items-center justify-center border-[1.5px] transition-colors ${multi ? "rounded-[4px]" : "rounded-full"} ${dashed && !on ? "border-dashed" : ""} ${ring}`}
    >
      {on && (multi
        ? <Check size={11} strokeWidth={3} />
        : <span className={`size-2 rounded-full ${state === "selected" ? "bg-accent-fill" : "bg-fg"}`} />)}
    </span>
  )
}
