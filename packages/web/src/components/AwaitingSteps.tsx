// THE HUMAN'S TO-DO LIST (2026-11-09, maintainer: "a checklist component for the awaiting human stuff.
// The user can indicate which things they've completed and which ones they haven't, and it's a single,
// coherent, human-facing to-do list for the entire session"). One box per step, and no other control.
//
// It replaced a numbered stepper over ONE box, "I have completed this" (2026-10-12), which could say only
// all or nothing and forgot itself at every new fence. The list itself is the server's (human-todos.ts),
// and the ticks and what a send says are lib/stepsAnswer.
//
// Four shapes of it live here: the resting card's (LiveSteps), the flat one every other surface lists
// (HumanTodoList: the panel over the prompt box, the full-screen rail, the phone's ⋯ sheet), the
// settled card's record of one past rest (StepsList), whose boxes are controls only for what the list
// still owes, and the human's reply (StepsReportCard), what one send said.
import { useContext, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react"
import { Check } from "lucide-react"
import type { AwaitingStep, HumanTodo } from "@frizz/shared"
import { useRestingCardCarriesSteps, useThreadHumanTodos } from "../hooks.ts"
import { boxKey, shouldSubmitStagedEnter } from "../lib/composerKeyboard.ts"
import { useEagerFollowUp } from "../lib/eagerComposerSubmission.ts"
import { LONG_PRESS_MS } from "../lib/longPress.ts"
import { SendScopeContext, usePromptBoxSends } from "../lib/sendScope.tsx"
import { sameStep, tickHumanTodo, useHumanTodos, useStepsAnswer, type StepsReply } from "../lib/stepsAnswer.ts"
import { ThreadSlugContext } from "../lib/threadContexts.ts"
import { useMarkdownHtml } from "../lib/useMarkdown.ts"
import { ReplyCard } from "./AnswersCard.tsx"
import { LinkedHtml } from "./LinkedHtml.tsx"
import { CARD_PRIMARY_ACTION, CardActions, WRAP_ANYWHERE } from "./TranscriptCard.tsx"
import { ExpandIcon } from "./ui/ExpandIcon.tsx"

type TodoThread = { readonly id: string; readonly humanTodos?: readonly HumanTodo[] }

// THE FRAME EVERY SHAPE SHARES, `md-body` so a step's code span and link read as they do in the prose
// above it, in the prose's own colour (maintainer 2026-10-05: "the paragraphs looks like they're a
// slightly lighter color than the text in the ol"). The gap above is the paragraph break the prose uses
// (`--md-step`), so the two read as one handoff in two pieces.
const LIST_FRAME = `md-body ${WRAP_ANYWHERE} mt-[var(--md-step)] first:mt-0`

/** What the list still asks of the human: open, or ticked and not yet sent. */
const owed = (todo: HumanTodo) => !todo.done || todo.staged

/** The record of one past rest: the steps as that rest listed them, ticked as its reply said.
 *
 *  A STEP THE LIST STILL OWES STAYS A BOX TO TICK (2026-11-11, maintainer: "this 'Awaiting Human to Do'
 *  list is showing up but isn't clickable, and I don't know why"). The card is a record because its rest is
 *  over, but the list is the whole session's, and a rest ends on far more than the human's reply: a watch
 *  firing, a timer, a message in words, a send that set the worker running again. Each of those left the
 *  steps unticked on the list and drew them here as boxes that did nothing, beside a count over the prompt
 *  box saying they were owed. So a step the list still owes is that list's item, ticked as on every other
 *  surface. What was sent as done stays the record, ticked and inert, as does a step the list no longer
 *  holds (the worker dropped it, or signed off).
 *
 *  AND THE CARD KEEPS EVERY ROW ITS REPLY SENT (2026-11-11, maintainer: "It seemed to remove the first
 *  item of three from the rendered to-do list, despite the fact that all of them were checked"). The
 *  resting card draws the whole list, so a box ticked at an earlier rest and not yet sent rides on it
 *  beside this rest's own steps, and the human ticks and sends them together. Drawing only the fence's
 *  own steps once the rest was over took that row away the moment Send was pressed. So the card the
 *  reply answered (`done`) also draws, first, as the list orders them, every other box that one send
 *  reported, which the list stamps with the same instant.
 *
 *  NOT WHILE THE RESTING CARD CARRIES THE LIST (2026-12-02, lib/awaitingPresentation carriesOwedSteps).
 *  A quiet park after a steps rest now draws the owed list live on the card at the thread's tail, so this
 *  card, a day up the transcript or held just above it, is the record of the rest that asked: one live
 *  copy of the list on a surface, and one Send on a phone, not two (pullfrog on colinhacks/frizz#163).
 *  Its boxes take ticks again the moment the tail stops carrying them. */
/** The card-level state of a settled steps list: at least one box on this card is still interactive
 *  (`live`), every box was completed (`completed`), the live list moved down to the resting card below
 *  (`carried`), or the steps were dropped/cleared/finished without being ticked (`closed`). */
export type StepsListStatus = "live" | "completed" | "carried" | "closed"

export interface StepsListState {
  thread: TodoThread | undefined
  rows: readonly { step: AwaitingStep; todo: HumanTodo | undefined; done: boolean }[]
  carriedBelow: boolean
  status: StepsListStatus
}

/** Resolves a settled steps card's rows against the thread's live to-do list, and classifies whether any
 *  control on this card is still interactive. Shared by AwaitingBackgroundCard (to dim and relabel dead
 *  cards so they never look interactive) and StepsList (to render the rows). Pass `active: false` when
 *  the card is not drawing a settled list, to skip looking up the thread. */
export function useStepsList(steps: readonly AwaitingStep[], done?: StepsReply | null, active = true): StepsListState {
  // From the surface, not a prop: a settled card is drawn inside a memoized message, and the list moves
  // without the message changing. Null in a tree that is no thread's own (a sub-agent's transcript).
  const slug = useContext(ThreadSlugContext)
  const watchedSlug = active ? slug : undefined
  const listed = useThreadHumanTodos(watchedSlug)
  const carriedBelow = useRestingCardCarriesSteps(watchedSlug)
  const thread = useMemo(() => (watchedSlug && listed ? { id: watchedSlug, humanTodos: listed } : undefined), [watchedSlug, listed])
  const todos = useHumanTodos(thread)
  if (!active || steps.length === 0) return { thread: undefined, rows: [], carriedBelow: false, status: "live" }
  const own = steps.map((step) => ({ step, todo: todos.find((todo) => sameStep(todo.text, step.text)) }))
  const raw = done ? [...sentAlongside(todos, own.map(({ todo }) => todo)), ...own] : own
  const rows = raw.map(({ step, todo }) => ({
    step,
    todo,
    done: todo?.done === true || done === "all" || done?.has(step.text) === true,
  }))
  const live = Boolean(thread && !carriedBelow && rows.some(({ todo }) => todo && owed(todo)))
  const status: StepsListStatus = live
    ? "live"
    : rows.every((row) => row.done)
    ? "completed"
    : carriedBelow
    ? "carried"
    : "closed"
  return { thread, rows, carriedBelow, status }
}

export function StepsList({ steps, done, state }: { steps: readonly AwaitingStep[]; done?: StepsReply | null; state?: StepsListState }) {
  const own = useStepsList(steps, done, state === undefined)
  const { thread, rows, carriedBelow, status } = state ?? own
  const list = (onTicked?: (event: MouseEvent<HTMLElement>) => void) => (
    <ul className="frizz-todos">
      {rows.map(({ step, todo, done: stepDone }, i) => thread && todo && owed(todo) && !carriedBelow
        ? <TodoRow key={i} slug={thread.id} todo={todo} onTicked={onTicked} />
        : <RecordRow key={i} step={step} done={stepDone} inert={!stepDone} />)}
    </ul>
  )
  if (!thread || status !== "live") return <div data-awaiting-steps className={LIST_FRAME}>{list()}</div>
  return <TickFrame thread={thread}>{list}</TickFrame>
}

/** THE REPORT A SEND CARRIED, on the human's side of the conversation: "Done 1 of 4" over the boxes it
 *  sent, ticked as it said, in the order it said them. It is the to-do list's answer the way the Answers
 *  card is a question's, so it wears that card's frame and this list's rows. It was the wire text in a
 *  bubble until 2026-11-17, every `- [ ]` and `- [x]` printed as typed (maintainer: "it comes back
 *  looking so shitty"). A report of every step done ("Done 3 of 3") draws the same way since 2026-11-23:
 *  it was the bare word until then, a bubble saying "Done" and nothing of what was done. */
export function StepsReportCard({ rows, queued, sourceId }: { rows: readonly { text: string; done: boolean }[]; queued?: boolean; sourceId?: string }) {
  return (
    <ReplyCard label={`Done ${rows.filter((row) => row.done).length} of ${rows.length}`} queued={queued} sourceId={sourceId} data-steps-report>
      <div className={LIST_FRAME}>
        <ul className="frizz-todos">
          {rows.map((row, i) => <RecordRow key={i} step={{ text: row.text }} done={row.done} />)}
        </ul>
      </div>
    </ReplyCard>
  )
}

/** The boxes the send that reported this rest's own steps also reported: the newest report among them
 *  names the send. */
function sentAlongside(todos: readonly HumanTodo[], own: readonly (HumanTodo | undefined)[]): { step: AwaitingStep; todo: HumanTodo }[] {
  const sent = Math.max(...own.map((todo) => todo?.reportedAt ?? Number.NEGATIVE_INFINITY))
  if (!Number.isFinite(sent)) return []
  return todos
    .filter((todo) => todo.reportedAt === sent && !own.some((mine) => mine?.id === todo.id))
    .map((todo) => ({ step: { text: todo.text, ...(todo.body ? { body: todo.body } : {}) }, todo }))
}

// A STEP'S BODY (2026-11-09, maintainer: "a full Markdown body that renders underneath each item"), in the
// title's column. It is how to do the act, so it stays while the act is owed or its tick is still the
// human's to send — a tick never moves the rows under the pointer — and folds once the worker has heard
// it was done, leaving the title as the record.
function StepBody({ md }: { md: string }) {
  const html = useMarkdownHtml(md)
  return <LinkedHtml className="md-body frizz-todo-body" html={html} />
}

function RecordRow({ step, done, inert = false }: { step: AwaitingStep; done: boolean; inert?: boolean }) {
  const html = useMarkdownHtml(step.text)
  const labelId = useId()
  return (
    <li data-human-todo data-done={done} data-inert={inert || undefined} className="frizz-todo">
      <span role="checkbox" aria-checked={done} aria-disabled="true" aria-labelledby={labelId} className={boxClass(done, false, false)}>
        {done && <BoxCheck />}
      </span>
      <div className="min-w-0">
        {/* The title alone labels the box: the body is how to do it, not its name, and a settled or
            retired row folds its how-to body away, leaving the title as the record. */}
        <div id={labelId}><LinkedHtml className="md-body frizz-todo-text" html={html} /></div>
      </div>
    </li>
  )
}

function TodoRow({ slug, todo, onTicked }: { slug: string; todo: HumanTodo; onTicked?: (event: MouseEvent<HTMLElement>) => void }) {
  const html = useMarkdownHtml(todo.text)
  const labelId = useId()
  const press = useRef<{ type: string; at: number } | null>(null)
  const tick = (event: MouseEvent<HTMLElement>) => {
    tickHumanTodo(slug, todo.id, !todo.done)
    onTicked?.(event)
  }
  return (
    // THE WHOLE ROW IS THE TARGET, UNDER BOTH A MOUSE AND A FINGER (2026-12-03 for phones on #186, and
    // 2026-12-10 for desktop too: clicking the step's text had stayed inert under a mouse). Clicking or
    // tapping the title, or the gutter beside and below the box, ticks it. Links, local-file refs and the
    // step's body keep their own clicks (the body holds commands to copy and links to follow), dragging
    // across the title to select text does not tick, and a touch held past LONG_PRESS_MS is a hold rather
    // than a tap.
    <li
      data-human-todo
      data-done={todo.done}
      data-staged={todo.staged}
      onPointerDown={(event) => { press.current = { type: event.pointerType, at: event.timeStamp } }}
      onPointerCancel={() => { press.current = null }}
      onClick={(event) => {
        const down = press.current
        press.current = null
        if (down && down.type !== "mouse" && event.timeStamp - down.at >= LONG_PRESS_MS) return
        if (isRowTap(event)) tick(event)
      }}
      className="frizz-todo cursor-pointer [-webkit-tap-highlight-color:transparent]"
    >
      <span className={boxClass(todo.done, todo.staged, true)}>
        {todo.done && <BoxCheck />}
        {/* The box is the control a keyboard and a screen reader reach; the row's click above is the pointer
            and finger shortcut to it. The button hangs past the box so a 16px square is not a 16px target:
            26px under a pointer, 36px under a finger. */}
        <button
          type="button"
          role="checkbox"
          aria-checked={todo.done}
          aria-labelledby={labelId}
          onClick={tick}
          onMouseDown={(event) => event.preventDefault()}
          className="absolute -inset-[5px] rounded-md outline-none focus-visible:ring-1 focus-visible:ring-focus-ink-60 pointer-coarse:-inset-[10px]"
        />
      </span>
      <div className="min-w-0">
        <div id={labelId}><LinkedHtml className="md-body frizz-todo-text" html={html} /></div>
        {todo.body && (!todo.done || todo.staged) && <StepBody md={todo.body} />}
      </div>
    </li>
  )
}

/** The list on its own, where nothing but the list is the point. `sends` draws a Send under it, for the
 *  one such surface with no prompt box in reach: the phone's sheet. */
export function HumanTodoList({ thread, sends }: { thread: TodoThread; sends?: boolean }) {
  const todos = useHumanTodos(thread)
  return (
    <div data-human-todo-list className={LIST_FRAME}>
      <ul className="frizz-todos">
        {todos.map((todo) => <TodoRow key={todo.id} slug={thread.id} todo={todo} />)}
      </ul>
      {sends && <StepsSend thread={thread} />}
    </div>
  )
}

/** The resting card's list. What was finished at an earlier rest folds away, because what matters on this
 *  card is what the human does next (maintainer 2026-10-15: "All that really matters is what the human is
 *  supposed to do next"), and it stays one click off because this is still the whole session's list.
 *
 *  A surface with no prompt box to send it (a phone thread page, a collapsed queue card) draws the card's
 *  own Send under it, the same fallback the question cards keep. */
export function LiveSteps({ thread, onReplied, onReplyFailed }: {
  thread: TodoThread
  /** The queue's optimistic card exit, as for its Snooze; absent off the queue. The prompt box's own
   *  send dissolves the card itself, so these serve the fallback Send alone. */
  onReplied?: () => void
  onReplyFailed?: () => void
}) {
  const todos = useHumanTodos(thread)
  const [showEarlier, setShowEarlier] = useState(false)
  const earlier = todos.filter((todo) => !owed(todo))
  const current = todos.filter(owed)
  // The server hands the steps over with the fence, so this is only a server older than the list.
  if (todos.length === 0) return null
  return (
    <TickFrame thread={thread} onReplied={onReplied} onReplyFailed={onReplyFailed}>
      {(onTicked) => (
        <>
          {earlier.length > 0 && (
            <button
              type="button"
              data-todos-earlier
              aria-expanded={showEarlier}
              onClick={() => setShowEarlier((shown) => !shown)}
              onMouseDown={(event) => event.preventDefault()}
              className="mb-2 flex w-fit items-baseline gap-2 rounded text-[12px] leading-[18px] text-muted-70 outline-none transition-colors hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60"
            >
              {/* In the boxes' 16px column, so the words start where the steps' do (ui/ExpandIcon). */}
              <ExpandIcon open={showEarlier} />
              <span>{showEarlier ? "Hide completed" : `Show ${earlier.length} completed`}</span>
            </button>
          )}
          <ul className="frizz-todos">
            {showEarlier && earlier.map((todo) => <TodoRow key={todo.id} slug={thread.id} todo={todo} onTicked={onTicked} />)}
            {current.map((todo) => <TodoRow key={todo.id} slug={thread.id} todo={todo} onTicked={onTicked} />)}
          </ul>
        </>
      )}
    </TickFrame>
  )
}

/** A list whose boxes answer: Enter on a ticked box sends, and with no prompt box in reach the list draws
 *  its own Send. The resting card's and a settled card's, which differ only in which rows they hold. */
function TickFrame({ thread, onReplied, onReplyFailed, children }: {
  thread: TodoThread
  onReplied?: () => void
  onReplyFailed?: () => void
  children: (onTicked: (event: MouseEvent<HTMLElement>) => void) => ReactNode
}) {
  const { staged } = useStepsAnswer(thread)
  const promptBoxSends = usePromptBoxSends()
  const send = useStepsSend(thread, onReplied, onReplyFailed)
  const frame = useRef<HTMLDivElement>(null)

  // ENTER ON A TICKED BOX IS THE SURFACE'S SEND, as on a ticked option. Enter on an open box keeps the
  // button's own activation and ticks it, and a link keeps its own Enter.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!staged || !shouldSubmitStagedEnter(boxKey(event))) return
    const target = event.target as Element
    if (target.closest("a, [role=button]") || target.closest("button[aria-expanded]")) return
    if (target.closest("button[role=checkbox]")?.getAttribute("aria-checked") === "false") return
    event.preventDefault()
    event.stopPropagation()
    send()
  }
  // A mouse tick parks focus on the list, so Enter sends right after it. Not when the box already holds
  // focus (a keyboard tick keeps its ring), and not out of a text box: a caret there is the human writing
  // the note that rides this answer.
  const onTicked = (event: MouseEvent<HTMLElement>) => {
    const active = document.activeElement
    if (active !== event.currentTarget && !isTextEntry(active)) frame.current?.focus()
  }
  return (
    <>
      <div ref={frame} data-awaiting-steps tabIndex={-1} onKeyDown={onKeyDown} className={`${LIST_FRAME} outline-none`}>
        {children(onTicked)}
      </div>
      {!promptBoxSends && <SendBar staged={staged} send={send} />}
    </>
  )
}

// The phone's ⋯ sheet. It is not a card, and CardActions' band is cut to a card's padding, so it stopped
// short of the sheet's edges: this is the sheet's own submit, the one its Snooze has.
function StepsSend({ thread }: { thread: TodoThread }) {
  const { staged } = useStepsAnswer(thread)
  const send = useStepsSend(thread)
  return (
    <button
      type="button"
      data-steps-send
      disabled={!staged}
      onClick={send}
      className="mt-3.5 flex h-[46px] w-full items-center justify-center rounded-xl bg-fg text-[15.5px] font-semibold text-bg outline-none disabled:opacity-45"
    >
      Send
    </button>
  )
}

function SendBar({ staged, send }: { staged: boolean; send: () => void }) {
  return (
    <CardActions data-awaiting-steps-reply>
      <button
        type="button"
        data-steps-send
        disabled={!staged}
        onClick={send}
        onMouseDown={(event) => event.preventDefault()}
        className={`${CARD_PRIMARY_ACTION} disabled:opacity-40`}
      >
        Send
      </button>
    </CardActions>
  )
}

/** EVERY SEND OF THE LIST: the Enter on a ticked box, the card's Send, the phone sheet's Send. Through the
 *  surface's prompt box whenever one is mounted (lib/sendScope `reply`), so the ticks and whatever is in
 *  the box leave as one reply, built in one place (ThreadComposerBox `send`), on the desktop and the phone
 *  bar alike. Until 2026-12-02 the phone's list sent a reply of its own, and a screenshot attached in the
 *  bar for the step that asked for it stayed behind while the "Done" went out. */
function useStepsSend(thread: TodoThread, onReplied?: () => void, onReplyFailed?: () => void): () => void {
  const reply = useContext(SendScopeContext)?.reply
  const sendAlone = useSendAlone(thread, onReplied, onReplyFailed)
  return () => {
    if (!reply?.run()) sendAlone()
  }
}

/** The report on its own, with no prompt box to carry it. `useStepsAnswer` stops staging it the moment the
 *  send commits, which is what stops a second click sending twice. */
function useSendAlone(thread: TodoThread, onReplied?: () => void, onReplyFailed?: () => void): () => void {
  const { take } = useStepsAnswer(thread)
  const followUp = useEagerFollowUp(thread.id)
  return () => {
    const report = take()
    if (!report) return
    followUp.submit(report.compose(""), {
      todos: report.todos,
      onOptimistic: () => {
        report.onOptimistic()
        onReplied?.()
      },
      onSuccess: report.onSuccess,
      onRollback: () => {
        report.onRollback()
        onReplyFailed?.()
      },
    })
  }
}

/** A click or tap on a step's row outside its box: not on a link, local-file ref or another control, not
 *  in the body, and not the click that ends a text selection. */
function isRowTap(event: MouseEvent<HTMLElement>): boolean {
  const target = event.target as Element
  if (target.closest("a, button, [role=button], input, summary, [data-local-path], [data-lightbox-strip], .frizz-todo-body")) return false
  const selection = window.getSelection()
  return !selection || selection.isCollapsed || !event.currentTarget.contains(selection.anchorNode)
}

function isTextEntry(el: Element | null): boolean {
  return el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement || (el instanceof HTMLElement && el.isContentEditable)
}

// A STAGED TICK WEARS THE SELECTION'S FILL AND A REPORTED ONE THE OUTLINE, the two treatments a question's
// option has: picked and not sent, or a past pick (QuestionBlockCard's `settledPick`). An UNCHECKED live
// box wears the solid control border and input-well fill (`bg-panel`); an inert unchecked record wears a
// dashed quiet border with no fill so a dead row never reads as a clickable checkbox.
function boxClass(done: boolean, staged: boolean, live: boolean): string {
  const state = !done
    ? (live ? "border-control-strong bg-panel" : "border-dashed border-border-strong")
    : staged
    ? "border-accent bg-accent-fill text-on-accent"
    : "border-control-strong text-fg"
  return `frizz-todo-box border transition-colors ${state}`
}

function BoxCheck() {
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center">
      <Check size={12} strokeWidth={3} />
    </span>
  )
}
