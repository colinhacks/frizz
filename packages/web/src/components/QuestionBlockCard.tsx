// THE question card — the single component every question in frizz renders through, whatever produced
// it. There are two producers and one look:
//
//   1. a ```question fence in an assistant message (lib/questionBlocks.ts parses the markdown), and
//   2. a NATIVE AskUserQuestion tool call from the Claude session broker, whose interaction record is
//      converted to the same model by lib/interactionQuestion.ts.
//
// They share a data model, which is why they can share a component: a question, lettered options each
// with a one-line trade-off, an optional "select several" mode, and a free-text row at the bottom. The
// tool call's `multiSelect` IS the fence's `multi` tag; its `options[].label/description` ARE the
// fence's option lines. Anything that reads as a difference between them is a bug in a producer, not a
// reason for a second card (maintainer 2026-07-27: "Ideally, they could share a component").
//
// THE BODY IS ITS OWN COMPONENT (QuestionBody), so a card can hold more than one question. A registered
// question's follow-ups draw INSIDE their parent's card, on the same left edge, and several questions a
// rest asked together share one card in numbered sections (RegisteredQuestionCards). Follow-ups were
// separate cards behind an indented rule until 2026-12-02, which read as stitched together and was the
// part the reviewer called ugly ("I don't like the nesting").
//
// It lives in its own module rather than in ChatView so BOTH producers can reach it: the interaction
// surface (InteractionCards.tsx) is imported BY ChatView, so a question card defined inside ChatView
// could only have been shared through a module cycle.
import { Fragment, type ReactNode, useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { AlertTriangle, Check, ChevronRight, CircleHelp, KeyRound, ListChecks, ListPlus, PencilLine, Star } from "lucide-react"
import { SECRET_ANSWER_MASK } from "@frizz/shared"
import { useInlineMarkdownHtml, useMarkdownHtml } from "../lib/useMarkdown.ts"
import { boxKey, shouldSubmitStagedEnter } from "../lib/composerKeyboard.ts"
import { armEnterAfterPick } from "../lib/pickEnter.ts"
import { optionLetter, parseQuestionBlock, splitOptionId, type BlockAnswer, type ParsedQuestion, type QuestionKind } from "../lib/questionBlocks.ts"
import { LinkedHtml } from "./LinkedHtml.tsx"
import { SecretCaption } from "./SecretCaption.tsx"
import { TranscriptCard } from "./TranscriptCard.tsx"

export interface BlockInteractive {
  answer: BlockAnswer
  onChip: (optIdx: number, optText: string) => void
  /** The free-text box's content. CONTRACT for a single-select question: the producer must also drop
   *  `answer.chosen` — the card calls this with the text UNCHANGED when the box takes focus, and that
   *  call is what unselects the chip. Two producers wrote only the text and left the chip lit beside
   *  a focused box until 2026-08-28. MULTI keeps its toggled set. */
  onText: (text: string) => void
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
export function hiddenOptionCount(q: ParsedQuestion, settled: SettledAnswer): number {
  if (settled.chosenIdxs.length === 0 && !settled.text) return 0
  return q.options.length - settled.chosenIdxs.length
}

// A ```question block, set off from the surrounding prose: the shared card chrome with a muted kind line
// (NOT yellow — that's the focus motif). A `danger` block (the destructive gate — force-merge, deletion,
// rollback) layers the app's red risk language onto the kind line. The context renders as markdown; the
// options render as ONE bordered list of rows, each lettered in a key, with the free-text row as its last
// row. When `interactive` is present (the live message), rows are clickable; otherwise everything is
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
   *  combined with `interactive`): the picks draw as the record, the rest fold behind one line, and an
   *  ask that ended with neither a pick nor text says "Not answered". */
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
  const [showAll, setShowAll] = useState(false)
  // An ANSWERED card is headed as the record it now is, "Answered" with a check, like a registered
  // question's (RegisteredQuestionCards AnsweredCard); one settled with no answer keeps its kind.
  const answered = settled !== undefined && (settled.chosenIdxs.length > 0 || !!settled.text?.trim())
  const kind = answered ? { icon: Check, label: "Answered" } : questionKindOf(parsed)
  const kindLabel = label ?? kind.label
  const hidden = settled ? hiddenOptionCount(parsed, settled) : 0
  // `risk`, not `danger`: the neutral border with a red kind line. A destructive gate is a question nobody
  // has answered wrongly yet, not a thing that has broken (maintainer 2026-08-26: they "look way too scary").
  return (
    <TranscriptCard
      tone={parsed.danger && !answered ? "risk" : "neutral"}
      surface="question"
      icon={kind.icon}
      kind={kindLabel}
      label={null}
      aside={aside}
      {...(settled ? { "data-question-settled": "" } : {})}
    >
      <QuestionBody question={parsed} interactive={interactive} settled={settled} pending={pending} showAll={showAll} groupLabel={kindLabel} />
      {hidden > 0 && <OtherOptionsToggle count={hidden} open={showAll} onToggle={() => setShowAll((v) => !v)} />}
    </TranscriptCard>
  )
}

/** The line under an answered card that brings back the options nobody picked, dimmed in their places. */
export function OtherOptionsToggle({ count, open, onToggle }: { count: number; open: boolean; onToggle: () => void }) {
  return (
    <div className="-mx-4 mt-4 border-t border-border px-4 pt-3">
      <button
        type="button"
        data-question-others
        aria-expanded={open}
        onClick={onToggle}
        className="-my-1 flex items-center gap-1 rounded-md py-1 pr-1.5 text-[12px] leading-4 text-muted outline-none transition-colors hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60"
      >
        <ChevronRight aria-hidden size={13} className={`-ml-[3px] shrink-0 transition-transform ${open ? "rotate-90" : ""}`} />
        {open ? "Hide other options" : `${count} other option${count === 1 ? "" : "s"}`}
      </button>
    </div>
  )
}

/** ONE question's ask and its options, inside whatever card holds it. A card of one question draws one;
 *  a registered question draws one per live node of its tree, and a merged card one per section. */
export function QuestionBody({
  question: parsed,
  interactive,
  settled,
  pending,
  number,
  aside,
  indent = false,
  showAll = false,
  groupLabel,
}: {
  question: ParsedQuestion
  interactive?: BlockInteractive
  settled?: SettledAnswer
  pending?: boolean
  /** The question's place in a card of several, drawn as a hanging numeral. Absent on a card of one and
   *  on a FOLLOW-UP, which belongs to the numbered question above it and takes no number of its own. */
  number?: number
  /** A control at the right of the question's first line (a merged card's per-question ×). */
  aside?: ReactNode
  /** A follow-up inside a NUMBERED section: its ask starts on the numbered ask's text edge, not under
   *  the numeral. The options still run the card's full width, as every question's do. */
  indent?: boolean
  /** A settled body draws its unpicked options too, dimmed, where they were (OtherOptionsToggle). */
  showAll?: boolean
  /** Names the options group when the question has no text of its own to name it by. */
  groupLabel: string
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
    ta.style.height = "auto"
    ta.style.height = `${ta.scrollHeight + ta.offsetHeight - ta.clientHeight}px`
  }, [freetext])

  const answered = settled !== undefined && (settled.chosenIdxs.length > 0 || Boolean(settled.text))
  // A SETTLED card is a record of the answer: the picks draw, the rest wait behind the card's "other
  // options" line (maintainer 2026-09-25: "show the selected answer, as opposed to showing all the
  // answers"). An ask that ended unanswered keeps every option, dimmed, under its "Not answered".
  const shown = (i: number) => !answered || showAll || settled!.chosenIdxs.includes(i)
  const textRow = interactive && !interactive.optionsOnly
  const hasRows = parsed.options.some((_, i) => shown(i)) || textRow || pending || (answered && settled!.text)

  return (
    <div data-question-body className="min-w-0">
      <div className="flex min-w-0 items-start gap-2.5">
        {number !== undefined && (
          <span aria-hidden data-question-number className="flex size-5 shrink-0 items-center justify-center rounded-full border border-border-strong text-[11px] font-semibold tabular-nums leading-none text-muted">
            {number}
          </span>
        )}
        <div className={`min-w-0 flex-1 ${indent ? "pl-[30px]" : ""}`}>
          {/* FULL-strength while it asks, against the card's stepped-down description color: this body is
              not a description of the kind line, it IS the ask. Answered, the ask steps back to muted and
              the pick under it is the loudest thing on the card. The color rides a WRAPPER because
              `.card-md .md-body` inherits color by design (and outranks a utility on the element). */}
          {html && (
            <div id={questionId} data-question-text className={answered ? "text-muted" : "font-medium text-fg"}>
              <LinkedHtml className="md-body" html={html} />
            </div>
          )}
          {/* Kept once answered: in a fence-asked thread the card is the only place the context is drawn. */}
          {parsed.detailMd && (
            <div data-question-context className={html ? "mt-[13px]" : undefined}>
              <LinkedHtml className="md-body" html={detailHtml} />
            </div>
          )}
        </div>
        {aside && <span className="flex shrink-0 items-center">{aside}</span>}
      </div>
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
          // ANSWERED, the list loses its box: the record is the picks themselves, key and label, and a box
          // around one line read as a control still waiting.
          className={answered
            ? "mt-2 flex flex-col gap-1.5 outline-none"
            : "mt-3 flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border bg-bg/40 outline-none"}
        >
          {parsed.options.map((opt, i) => shown(i) && (
            <Fragment key={i}>
              {/* A group heading the worker wrote between choices ("Melee family:" over D–F) rides WITH its
                  option rather than being stranded below the list as unanswerable prose. */}
              {parsed.optionHeadings?.[i] && <OptionHeading md={parsed.optionHeadings[i]!} />}
              <OptionRow
                label={opt}
                index={i}
                // The option's BODY — a multi-line trade-off, the diff, the message that would actually be
                // posted — rendered INSIDE the row, ALWAYS (maintainer 2026-09-01: "you should just be
                // rendering it as part of the answer before I click on it").
                bodyMd={parsed.optionBodies?.[i]}
                opens={parsed.optionFollowUps?.[i] ?? 0}
                multi={isMulti}
                recommended={recIdxs.includes(i)}
                recTitle={recIdxs[0] === i ? parsed.recommendedNote : undefined}
                // MULTI: selected == toggled in the set. SINGLE: selected while the row is the staged
                // answer — picking it again lets it go, and the free-text box taking focus clears it.
                selected={isMulti ? chosenSet.includes(i) : chosen === i}
                picked={settled?.chosenIdxs.includes(i) ?? false}
                dimmed={answered && !settled!.chosenIdxs.includes(i)}
                record={answered}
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
                  gridRef.current?.focus()
                }}
              />
            </Fragment>
          ))}
          {/* The free-text answer IS the final option: the last row of the same list, with a pencil in
              the key where a letter would be, and an auto-growing textarea rather than a one-line input so
              a long "something else…" answer stays fully visible. */}
          {interactive && textRow && (
            <div
              data-question-text-row
              className={`relative grid grid-cols-[20px_minmax(0,1fr)] items-start gap-x-2.5 px-3 py-2.5 transition-colors ${
                freetext.trim() && (isMulti || chosen === null) ? "bg-selection" : "focus-within:bg-hover"
              }`}
            >
              <OptionKey state={freetext.trim() && (isMulti || chosen === null) ? "selected" : "live"} dashed>
                <PencilLine size={11} strokeWidth={2.2} />
              </OptionKey>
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
                      gridRef.current?.focus()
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
                      gridRef.current?.focus()
                      return
                    }
                    // Enter (or ⌘/Ctrl-Enter) sends the staged answers; Shift/Option-Enter write a newline.
                    if (shouldSubmitStagedEnter(boxKey(e))) {
                      e.preventDefault()
                      interactive.onSubmit()
                    }
                  }}
                  // SINGLE: entering the box MOVES the selection here — a chosen row lets go. MULTI keeps its
                  // toggled set (the note only adds to it).
                  onFocus={() => {
                    if (!isMulti && chosen !== null) interactive.onText(freetext)
                  }}
                  placeholder={isMulti ? "Add a note…" : parsed.options.length ? "Something else…" : "Type your answer…"}
                  className={`${TEXT_INPUT} resize-none overflow-hidden`}
                />
              )}
            </div>
          )}
          {/* THE SAME ROW BEFORE IT CAN BE TYPED IN (`pending`): the key and the placeholder, at the
              textarea's own line height, so the card does not move when it becomes answerable. */}
          {!interactive && pending && (
            <div data-question-pending-text aria-hidden className="grid grid-cols-[20px_minmax(0,1fr)] items-start gap-x-2.5 px-3 py-2.5">
              <OptionKey state="idle" dashed>
                <PencilLine size={11} strokeWidth={2.2} />
              </OptionKey>
              <span className="truncate text-[13px] leading-5 text-muted-80">
                {parsed.secret ? "Paste the value…" : isMulti ? "Add a note…" : parsed.options.length ? "Something else…" : "Type your answer…"}
              </span>
            </div>
          )}
          {/* The SETTLED answer's own words, when it named no option or added a note: the last row, with
              the pencil where a letter would be. A secret draws the mask, never the delivery note. */}
          {answered && settled!.text && (
            <div data-question-settled-text className="grid grid-cols-[20px_minmax(0,1fr)] items-start gap-x-2.5">
              <OptionKey state="picked">
                <PencilLine size={11} strokeWidth={2.2} />
              </OptionKey>
              <span className="min-w-0 whitespace-pre-wrap text-[13px] leading-5 text-fg [overflow-wrap:anywhere]">
                {parsed.secret ? SECRET_ANSWER_MASK : settled!.text}
              </span>
            </div>
          )}
        </div>
      )}
      {interactive && textRow && parsed.secret && <SecretCaption className="mt-2 text-[11px] leading-snug text-muted" />}
      {!interactive && pending && parsed.secret && <SecretCaption className="mt-2 text-[11px] leading-snug text-muted" />}
      {/* A settled ask nobody answered — the operator steered past it, or the session moved on. Without a
          word saying so the dimmed rows read as merely waiting. */}
      {settled && !answered && <div className="mt-2 text-[12px] text-muted-70">Not answered</div>}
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

/** "B. Postgres — one more service to run" → the label and its trade-off. A one-line trade-off rides the
 *  option line after an em dash in every producer's grammar (the fence convention, a registered option's
 *  `description`, a native ask's description), so the row splits it back out at the FIRST em dash and
 *  draws it on its own line, in a quieter tone, under the label. */
export function splitOptionTrade(text: string): { label: string; trade?: string } {
  const at = text.indexOf(" — ")
  if (at <= 0) return { label: text }
  const trade = text.slice(at + 3).trim()
  return trade ? { label: text.slice(0, at), trade } : { label: text.slice(0, at) }
}

// A single answer choice: one row of the options list. Its key (the letter) fills with the accent while
// it is the staged answer, and with a quiet neutral once it is the recorded one.
//
// THE HIT AREA IS A STRETCHED, EMPTY BUTTON LAID OVER THE ROW — not a button wrapped around the text.
// The option text is worker-authored markdown, and it carries the same live things a paragraph does: a
// link, a `#123` reference, a bare URL, a file path (maintainer 2026-08-25). None of those may sit INSIDE
// a `<button>`: interactive-in-interactive is invalid HTML, and Gecko retargets a click inside a button
// to the button, so the link would never open. So the row is a plain `<div>`; the button is `absolute
// inset-0` beside the text, named by the label through `aria-labelledby`; and styles.css positions each
// live element in the text ABOVE the button. A click on a link follows it and selects nothing; a click
// on any other pixel of the row picks the option.
function OptionRow({
  label,
  index,
  bodyMd,
  opens,
  selected,
  picked,
  dimmed,
  disabled,
  multi,
  recommended,
  recTitle,
  record = false,
  onClick,
}: {
  /** The option line as the producer wrote it, identifier and trade-off included ("B. SQLite — …"). */
  label: string
  index: number
  bodyMd?: string
  /** How many follow-ups picking this option opens. */
  opens: number
  selected: boolean
  /** The recorded answer of a SETTLED ask named this option. */
  picked: boolean
  /** An option the settled answer did NOT name, drawn only while the card shows every option. */
  dimmed: boolean
  disabled: boolean
  multi?: boolean
  recommended?: boolean
  recTitle?: string
  /** A row of an ANSWERED card: key and label alone, with no padding, trade-off or body. The record says
   *  what was picked; why it was worth picking was the question's business. */
  record?: boolean
  /** `clicks` is the click's `detail`: 2 for the second click of a double-click, 0 from the keyboard. */
  onClick: (clicks: number) => void
}) {
  // The identifier comes OFF the label line and goes into the key. It is the label's OWN identifier
  // whenever it has one — else the option's position, lettered.
  const split = splitOptionId(label)
  const id = split.id ?? optionLetter(index).slice(0, -1)
  const { label: name, trade } = splitOptionTrade(split.rest)
  const labelHtml = useInlineMarkdownHtml(name)
  const tradeHtml = useInlineMarkdownHtml(trade ?? "")
  const bodyHtml = useMarkdownHtml(bodyMd ?? "")
  const labelId = useId()
  const tradeId = useId()
  const live = !disabled
  const described = trade && !record
  return (
    <div
      data-question-option
      data-picked={picked || undefined}
      title={recTitle}
      // The div-level click exists for the body's ELEVATED, non-link content — a code block sits above
      // the stretched button so it can h-scroll, which takes its pixels out of the button's hit area. The
      // guards keep it from double-firing (a click the BUTTON caught bubbles here), from taking a link's
      // or a picture's or a `<summary>`'s own click, and from turning a text selection into a pick.
      onClick={(e) => {
        if (disabled) return
        if ((e.target as Element).closest("a, button, summary, img[data-local-path], .local-file-action, .local-file-code")) return
        if (window.getSelection()?.toString()) return
        onClick(e.detail)
      }}
      className={`relative grid grid-cols-[20px_minmax(0,1fr)] items-start gap-x-2.5 ${record ? "" : "px-3 py-2.5"} transition-colors ${
        selected ? "bg-selection" : live ? "hover:bg-hover" : ""
      } ${dimmed ? "opacity-55" : ""}`}
    >
      <button
        type="button"
        disabled={disabled}
        aria-labelledby={labelId}
        aria-describedby={described ? tradeId : undefined}
        // WHICH OPTION IS PICKED is said as well as drawn. A TOGGLE button, for a single choice as well
        // as a multi, and not `role="radio"`: picking the chosen option again lets it go, which a radio
        // cannot do, and a radio group promises arrow keys where these are reached by Tab.
        aria-pressed={selected || picked}
        onClick={(e) => onClick(e.detail)}
        onMouseDown={(e) => e.preventDefault()}
        className="absolute inset-0 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-focus-ink-60"
      />
      <OptionKey state={selected ? "selected" : picked ? "picked" : live ? "live" : "idle"}>
        {multi && (selected || picked) ? <Check size={12} strokeWidth={3} /> : id}
      </OptionKey>
      <div className="min-w-0">
        {/* The label is the button's accessible name and the trade-off its description; the body is detail. */}
        <div id={labelId} className={`text-[13px] font-medium leading-5 ${live || picked ? "text-fg" : "text-fg/70"}`}>
          <LinkedHtml as="span" className="md-inline" html={labelHtml} />
          {recommended && <RecommendedStar />}
        </div>
        {described && <div id={tradeId} className="mt-px"><LinkedHtml as="div" className="md-inline text-[12px] leading-[18px] text-muted" html={tradeHtml} /></div>}
        {bodyMd !== undefined && !record && <LinkedHtml className="md-body mt-1.5 text-muted" html={bodyHtml} />}
        {opens > 0 && !record && (
          <div data-question-opens className="mt-1.5 flex items-center gap-1 text-[12px] leading-4 text-muted-70">
            <ListPlus aria-hidden size={13} strokeWidth={2} className="-ml-px shrink-0" />
            Asks {opens === 1 ? "1 more question" : `${opens} more questions`}
          </div>
        )}
      </div>
    </div>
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
      {"⁠"}
      <Star role="img" aria-label="Recommended" size={size} strokeWidth={0} fill="currentColor" className="recommended-star relative -top-[0.07em] ml-[5px] inline-block text-accent">
        <title>Recommended</title>
      </Star>
    </span>
  )
}

// An option's key: its letter in a small rounded square, the shape a key on a keyboard has, set in the
// row's first 20px column so every label in the list starts on one edge. Filled with the accent while it
// is the staged answer (the awaiting-you motif), with a quiet neutral once it is the recorded one.
type KeyState = "idle" | "live" | "selected" | "picked"
function OptionKey({ state, dashed = false, children }: { state: KeyState; dashed?: boolean; children: ReactNode }) {
  const tone = state === "selected"
    ? "border-accent-fill bg-accent-fill text-on-accent"
    : state === "picked"
      ? "border-transparent bg-muted-15 text-fg"
      : state === "live"
        ? "border-border-strong text-muted"
        : "border-border text-muted-70"
  return (
    <span
      aria-hidden
      data-option-key
      className={`relative flex size-5 shrink-0 items-center justify-center rounded-[5px] border text-[11px] font-semibold leading-none tabular-nums transition-colors ${dashed && state !== "selected" && state !== "picked" ? "border-dashed" : ""} ${tone}`}
    >
      {children}
    </span>
  )
}
