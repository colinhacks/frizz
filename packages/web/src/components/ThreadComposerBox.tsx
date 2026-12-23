import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react"
import { useSnapshot } from "valtio"
import type { AccountBackend, ThreadView } from "@frizz/shared"
import { hasOpenAsk, hasStandingQuestion, questionAnswerMessage, withAnswersNote } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { fetchThreadSkills } from "../lib/skillSources.ts"
import { replaceContextItems, restoreContextItems, showToast, store, takeContextItems, threadSnapshotBySlug } from "../store.ts"
import { useThreadPick, useThreadSnapshot } from "../hooks.ts"
import { buildMessageWithContext, contextItemsDraft, contextItemsFromDraft, hasToken } from "../lib/composerContext.ts"
import { splitComposerValue } from "../lib/imagePaths.ts"
import { useThreadComposerControls } from "../hooks/useThreadComposerControls.tsx"
import { Composer } from "./Composer.tsx"
import { ReadAndAnswerNote } from "./ReadAndAnswerNote.tsx"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { LogoutConfirmModal, SignInModal } from "./SignInModal.tsx"
import { SheetPresence } from "../lib/sheetMotion.tsx"
import { draftKey, draftStore, mergeIntoDraft, useDraft, useProjectDir } from "../lib/drafts.ts"
import { noteFailedDraftOrigin, takeSupersededFailure } from "../lib/failedDelivery.ts"
import { agentCommand, agentSignInNote, parseAccountAlias } from "../lib/signIn.ts"
import { useEagerFollowUp, type EagerFollowUpCallbacks } from "../lib/eagerComposerSubmission.ts"
import { backendFollowUps } from "@frizz/shared"
import { canInterruptAndSend } from "../lib/composerKeyboard.ts"
import { useIsMobile } from "../lib/mobile.ts"
import { PhoneRestBar, phoneRestVerb, usePhoneDone } from "./PhoneDoneButton.tsx"
import { PhoneBarCaret } from "./PhoneBarControls.tsx"
import { PhoneBarMenu } from "./PhoneBarMenu.tsx"
import { SEND_MODE_WORD } from "./SendSplitButton.tsx"
import { leaveFiledThread, listedInPhoneQueue } from "../lib/mobileTriage.ts"
import { isOptimisticallySteering, useSteeredAt } from "../lib/steering.ts"
import { threadLifecycleAvailability } from "../lib/threadLifecycle.ts"
import { RecurringPromptControl } from "./RecurringPromptControl.tsx"
import type { PhoneBarApi } from "./Composer.tsx"
import { RegisteredAnsweringContext } from "./RegisteredQuestionCards.tsx"
import { SendScopeContext, useRecommendedPresent, type ComposerSendOptions } from "../lib/sendScope.tsx"
import { useStepsAnswer } from "../lib/stepsAnswer.ts"
import { sendPlaceholder, setSendMode, useSendMode, type SendMode } from "../lib/sendMode.ts"
import { QueueDismissContext, RestSnoozeInBarContext } from "../lib/threadContexts.ts"
import { QueuedRunContext } from "../lib/threadContexts.ts"
import { useThreadSurfaceBox } from "./ThreadSurface.tsx"
import { PhoneCommentsLine, useTranscriptComments } from "./TranscriptComments.tsx"
import { buildMessageWithComments } from "../lib/transcriptComments.ts"
import { offersFork } from "../lib/forkDividers.ts"
import { openStartedThread, screenNow } from "../lib/openStartedThread.ts"
import { parseThreadCommand, withThreadCommands } from "../lib/threadCommands.ts"
import { askAside } from "../lib/aside.ts"
import { noteTyping } from "../lib/typing.ts"
import { registerForkBox } from "../lib/forkBox.ts"
import { focusInTap } from "../lib/focusInTap.ts"
import { Popover, PopoverAnchor } from "./ui/Popover.tsx"
import { AsideAnswer, AsideSheet } from "./lazySurfaces.tsx"

// THE prompt box for a registered thread — the single block every "steer this thread" surface renders.
// The <Composer> leaf was already shared; the ~14 lines AROUND it were not, and the queue card's copy had
// silently drifted: it never intercepted the `/login` / `/logout` aliases, so typing `/login` into a cue
// card injected the literal string into the running worker's stdin while the same keystroke in the drawer
// opened the sign-in modal. Everything that must not diverge now lives here exactly once:
//
//   · the follow-up DRAFT key (so the pane, the drawer and /full are the same textarea, and a draft
//     typed in one is present in the others — in any tab — and survives a reload),
//   · the `/login` | `/logout` alias intercept + its SignInModal / LogoutConfirmModal,
//   · useThreadComposerControls (the model/effort footer and the backend busy fence),
//   · the {controls.status} line under the box.
//
// It has one call site since the queue card went (2026-11-10): ThreadActionBar, on every surface. What a
// surface still decides is a prop, never a forked tree: the padding wrapper (`className`) and whether the
// running-operations reading (`above` the box, the one line of counts) is drawn at all.

/**
 * The prompt box on a read-and-answer session: nothing to type in, and the one line saying where typing happens.
 * The answers staged on the cards still leave from here, since this is where the Send they use lives.
 */
function ReadAndAnswerComposerBox({ className, above, phoneBarOverride, phoneChrome, readAndAnswerHost }: {
  className?: string
  above?: ReactNode
  phoneBarOverride?: (api: PhoneBarApi) => ReactNode
  phoneChrome?: boolean
  readAndAnswerHost: string
}): ReactElement {
  const registered = useContext(RegisteredAnsweringContext)
  const isMobile = useIsMobile()
  const phoneBar = phoneChrome ?? isMobile
  return (
    <div
      data-thread-composer-box={SURFACE}
      data-remote-composer
      data-thread-action-bar=""
      className={phoneBar ? "flex flex-col gap-2 px-3 py-2.5" : className}
    >
      {above}
      {phoneBar && phoneBarOverride && <div className="flex items-center gap-2">{phoneBarOverride({ editReply: () => {} })}</div>}
      <div className={`flex items-center justify-between gap-3 ${phoneBar ? "" : "px-3 py-2"}`}>
        <ReadAndAnswerNote host={readAndAnswerHost} />
        {!phoneBar && (registered?.staged ?? 0) > 0 && (
          <button
            type="button"
            data-remote-send-answers
            disabled={registered!.sending}
            onClick={registered!.submit}
            className="shrink-0 rounded-md bg-fg px-3 py-1.5 text-[13px] font-medium text-bg outline-none disabled:opacity-40"
          >
            {registered!.sending ? "Sending…" : "Send answers"}
          </button>
        )}
      </div>
    </div>
  )
}

// The textarea's data- tag, which the e2e tests target a thread's prompt box by (Composer `surface`). It
// was one of two until the queue card went; the box's `data-thread-composer-box` carries it too.
const SURFACE = "chatComposer"

type ThreadComposerBoxProps = Parameters<typeof LocalThreadComposerBox>[0]

/** WHAT THE BOX READS OF ITS THREAD (hooks.ts useThreadPick), and only that. A running thread gets several
 *  board deltas a second, and the box re-rendered on each one, with its model picker, Goal and sheets:
 *  58 times in 13s on a phone with nobody typing (2026-12-18). What it decides from the thread is decided
 *  here, from the whole thread, and the box keeps the answers. A control that acts on the whole thread (Done,
 *  Snooze, the Goal) reads it itself (WithThread), and a send reads what it needs at the moment it sends. */
function boxView(thread: ThreadView) {
  return {
    id: thread.id,
    runtime: thread.runtime,
    backend: thread.backend,
    foreign: thread.foreign,
    kind: thread.kind,
    sessionId: thread.sessionId,
    humanTodos: thread.humanTodos,
    openQuestions: Boolean(thread.pendingQuestion) || hasStandingQuestion(thread),
    asking: hasOpenAsk(thread),
    forkable: offersFork(thread),
    canInterrupt: canInterruptAndSend(thread),
    restVerb: phoneRestVerb(thread),
    actionable: threadLifecycleAvailability(thread).archive,
  }
}

/** One of the box's controls that takes the whole thread, reading it on its own so the box does not. */
function WithThread({ slug, children }: { slug: string; children: (thread: ThreadView) => ReactNode }): ReactNode {
  const thread = useThreadSnapshot(slug)
  return thread ? children(thread) : null
}

export function ThreadComposerBox(props: ThreadComposerBoxProps): ReactElement {
  const readAndAnswerHost = useReadAndAnswerHost()
  if (readAndAnswerHost) return <ReadAndAnswerComposerBox {...props} readAndAnswerHost={readAndAnswerHost} />
  return <LocalThreadComposerBox {...props} />
}

const LocalThreadComposerBox = memo(function LocalThreadComposerBox({
  slug,
  className,
  id,
  above,
  phoneBarOverride,
  phoneBarDraftHeld,
  phoneChrome,
}: {
  slug: string
  // The padding around the box.
  className?: string
  // DOM id for the textarea. The drawer's is "followup-input".
  id?: string
  // Rendered INSIDE the padded box ABOVE the prompt: the line of live-op counts (QueueOpsSummary), rather
  // than rows hanging beneath it. Composed by the caller — this component does not decide which ops a
  // surface shows.
  above?: ReactNode
  // WHAT THE RESTING PHONE BAR DRAWS INSTEAD OF THE THREAD'S OWN VERB: its open questions' star and Answer, an
  // approval's pills. `api.editReply()` (the keyboard button) switches back to the prompt and focuses it inside
  // the same tap; the override returns once the field is empty and blurred. `api.caret` is the bar's caret, for
  // the end of its button. Ignored above the phone breakpoint. See PhoneComposerLayout in Composer.tsx.
  phoneBarOverride?: (api: PhoneBarApi) => ReactNode
  // Hold the bar's layout while a sheet edits its draft (PhoneComposerLayout).
  phoneBarDraftHeld?: boolean
  // Whether the thread around this box wears the PHONE's chrome (MobileThreadHeader and its ⋯ sheet),
  // which is what the phone bar is built to sit under. ChatView knows: a drawer below the breakpoint
  // does, and /full never does — it keeps the desktop header at every width. Absent, the breakpoint
  // alone decides, as it did before the caller could say.
  phoneChrome?: boolean
}): ReactElement {
  // THE SURFACE this box sits in (ThreadSurface) — a required parent, not an optional one. It is the
  // file drop zone: a file dropped anywhere on the pane, the drawer or the full-screen page comes
  // to this box, which draws the drop hint and owns the intake (see Composer's `fileDrop`).
  const { fileDrop } = useThreadSurfaceBox()
  const snap = useSnapshot(store)
  const thread = useThreadPick(slug, boxView)
  // THE ONE SEND (lib/sendScope). Everything staged on the surface's question cards leaves through
  // this box: the registered questions' answers (shared through their own context) and the fenced
  // ones (through the surface's scope). Either context may be absent — a box mounted with no question
  // surface around it simply has nothing staged.
  const registered = useContext(RegisteredAnsweringContext)
  const scope = useContext(SendScopeContext)
  const surfaceExit = useContext(QueueDismissContext)
  // …and the ticks on the human's to-do list, which are answered the same way (lib/stepsAnswer). It reads
  // the thread rather than a context: the list is the thread's, whichever surface drew the box.
  const stepsAnswer = useStepsAnswer(thread)
  // …and the inline comments on the transcript (TranscriptComments), which ride every send from this box.
  const transcriptComments = useTranscriptComments()
  const pendingComments = transcriptComments?.comments.length ?? 0
  const answersStaged = (registered?.staged ?? 0) + (scope?.fencedCount ?? 0) + (stepsAnswer.staged ? 1 : 0)
  const staged = answersStaged + pendingComments
  // "A turn is in flight" — the only time sending as a steer and sending to the queue differ…
  const running = thread?.runtime === "running"
  // …or messages already queued, which a new one waits behind even with the agent at rest: the queue
  // goes out one message per turn, and the agent rests for a moment between two of them.
  const held = useContext(QueuedRunContext)?.held ?? 0
  const behind = running || held > 0
  // A backend with no steer has one way to send, whichever row the operator keeps ticked for the others.
  const { steer: steerable } = backendFollowUps(thread?.backend)
  const pickedMode = useSendMode()
  const mode = steerable ? pickedMode : "queue"
  // ONE placeholder for every surface, decided here from the thread — the queue card said "Reply to the
  // agent…" and the drawer "Follow up…" until 2026-10-09, and only the card said when the box was the
  // way AROUND an open question. An external session keeps its own sentence: it says what sending does,
  // which is to take the session over (see ThreadActionBar). An open question is a registered one or a
  // fence the worker's last message still asks — a registered one only while it STANDS (the server's
  // word, shared hasStandingQuestion): one the human has already typed past is no longer what this box
  // goes around. With an answer staged the box is a note on it,
  // and with the menu shut this line is also what says how the button will send (sendPlaceholder).
  const placeholder = thread?.foreign
    ? "Send a message to take over this session…"
    : sendPlaceholder({ staged: answersStaged, comments: pendingComments, openQuestions: thread?.openQuestions ?? false, running: behind, mode, steerable })
  const projectDir = useProjectDir()
  const key = draftKey.followUp(projectDir, slug, thread?.sessionId)
  // THE WORDS ARE THE BOX'S, NOT THIS COMPONENT'S. The Composer reads and writes the draft under `key`
  // itself, so a keystroke renders the box and not this block, whose model picker, Goal, comments line and
  // sheets re-rendered on every character until 2026-12-18 (composerKeystrokeBudget.e2e.test.ts). What
  // needs the words reads them where it acts: a send, a fork, the sweep of staged context below.
  const setMessage = useCallback((value: string) => draftStore.set(key, value), [key])
  const clearMessage = useCallback(() => draftStore.clear(key), [key])
  // A sleeping thread wakes while its message is written (lib/typing).
  const onWrite = useCallback(() => noteTyping(slug), [slug])
  const controls = useThreadComposerControls(slug)
  const followUp = useEagerFollowUp(slug)
  const [signInFor, setSignInFor] = useState<AccountBackend | null>(null)
  // `/fork` and `/btw` (lib/threadCommands) head the list on a Claude thread, which is the one that has them.
  const forkable = thread?.forkable ?? false
  const slashSuggest = useMemo(() => (forkable ? () => fetchThreadSkills(slug).then(withThreadCommands) : () => fetchThreadSkills(slug)), [slug, forkable])
  const [logoutFor, setLogoutFor] = useState<AccountBackend | null>(null)

  // The ⌘I roster and its tokens. DELETING A TOKEN IS THE REMOVAL GESTURE: whenever the draft or
  // the roster changes, any staged item whose `@` token no longer appears in the prose is dropped —
  // so backspacing a reference out of the text retires its chip, exactly as the chip's × strips the
  // reference out of the text. Terminates: the write only fires when something is actually dropped.
  const stagedContext = snap.composerContext[slug]
  const contextTokens = useMemo(() => stagedContext?.map((item) => item.token) ?? [], [stagedContext])
  // THE ROSTER RIDES BESIDE THE TEXT. The tokens are in the box's draft, which is shared between devices
  // (lib/sharedDrafts.ts), so the excerpts they name are kept in a draft of their own next to it: a send
  // from the other device then carries the quoted lines, and a send from either clears both. Read first,
  // then written, so a page that opens with no roster in memory takes the stored one rather than erasing it.
  const contextKey = draftKey.followUpContext(projectDir, slug, thread?.sessionId)
  const [storedContext, setStoredContext] = useDraft(contextKey)
  useEffect(() => {
    if (storedContext !== contextItemsDraft(store.composerContext[slug])) replaceContextItems(slug, contextItemsFromDraft(storedContext))
  }, [slug, storedContext])
  useEffect(() => {
    const serialized = contextItemsDraft(store.composerContext[slug])
    if (serialized !== draftStore.get(contextKey)) setStoredContext(serialized)
  }, [slug, contextKey, stagedContext, setStoredContext])
  // An item goes when an EDIT takes its token out of the text: its token was in the last text this box
  // saw and is not in this one. Never on a token that has not arrived yet: the roster is shared beside the
  // text and may reach this device first, on mount above all, and dropping it there would share a clear
  // back to the device that staged it. An item whose token is not in the text is never sent anyway
  // (buildMessageWithContext), and a send clears the roster.
  // Subscribed to the draft rather than rendered from it (see `setMessage` above), so it runs on each edit.
  const sweptProse = useRef<{ slug: string; value: string; prose: string } | null>(null)
  useEffect(() => {
    const sweep = () => {
      const value = draftStore.get(key)
      const last = sweptProse.current
      if (last?.slug === slug && last.value === value) return
      const { prose } = splitComposerValue(value)
      const before = last?.slug === slug ? last.prose : null
      sweptProse.current = { slug, value, prose }
      const items = store.composerContext[slug]
      if (before === null || !items?.length) return
      const kept = items.filter((item) => hasToken(prose, item.token) || !hasToken(before, item.token))
      if (kept.length !== items.length) store.composerContext[slug] = kept
    }
    sweep()
    return draftStore.subscribe(sweep)
  }, [slug, key])

  // INTERRUPT AND SEND is offered only when there is something to interrupt AND a runtime that can be
  // preempted — `runtime === "running"` is exactly "process alive, turn in flight". The backend policy
  // (Claude only; Codex steers, ACP queues) lives in canInterruptAndSend, pinned by its test.
  const canInterrupt = thread?.canInterrupt ?? false
  // THE PHONE BAR — the thread's composer below the phone breakpoint. At rest it is the thread's one verb, Done
  // or Snooze (phoneRestVerb), or its reply field while a turn runs, each ending in the same caret
  // (PhoneBarControls has the whole set).
  const isMobile = useIsMobile()
  // NOT on /full at a narrow width: that page keeps the desktop header, so its box is the desktop box
  // too — the Goal rides this rail and nowhere else on desktop chrome, and the phone bar has no rail.
  const phoneBar = phoneChrome ?? isMobile
  // JUST SENT READS AS WORKING, before the board says so (lib/steering). The answers' Send is where Mark done
  // would come up: for the beat between the two, a second tap on it would have filed the thread.
  const steeredAt = useSteeredAt()[slug]
  const board = steeredAt === undefined ? undefined : threadSnapshotBySlug(slug)
  const justSent = board !== undefined && isOptimisticallySteering(board, steeredAt)
  const turnRunning = justSent || thread?.runtime === "running" || thread?.runtime === "spawning"
  // The resting row's ONE verb (phoneRestVerb): Done, or the resting card's Snooze where the rest wakes by
  // itself, never both.
  const restVerb = justSent ? null : thread?.restVerb ?? null
  const canSnooze = restVerb === "snooze"
  // …and the card drops its own button while it does (RestSnoozeInBarContext). Not while a `phoneBarOverride`
  // (the questions' Answer, an approval) takes the resting row: the bar draws no Snooze then, so the card's
  // stays. A layout effect, so the card never paints a frame with both. Focusing the field hides the bar's
  // for as long as the reply is being written, without handing it back to the card.
  const setSnoozeInBar = useContext(RestSnoozeInBarContext)?.setCarried
  const barSnooze = phoneBar && canSnooze && !phoneBarOverride
  useLayoutEffect(() => {
    if (!setSnoozeInBar || !barSnooze) return
    setSnoozeInBar(true)
    return () => setSnoozeInBar(false)
  }, [setSnoozeInBar, barSnooze])
  // THE CARET'S MENU (PhoneBarMenu) and the dialog Mark done can raise are held here, over every state of the bar:
  // the row the caret sat in can fold away under them.
  const phoneDone = usePhoneDone(slug)
  // What the resting row's white button does, so the menu leaves it out. As it stood when the caret was tapped:
  // a turn ending under the open menu would take a row out from under the finger.
  const barVerb = phoneBarOverride ? null : restVerb
  const [barMenu, setBarMenu] = useState<{ slug: string; at: "row" | "box"; verb: "done" | "snooze" | null; listed: boolean } | null>(null)
  const openMenu = barMenu?.slug === slug ? barMenu : null
  const menuOpen = openMenu !== null
  const openRowMenu = useCallback(() => setBarMenu({ slug, at: "row", verb: barVerb, listed: listedInPhoneQueue(slug) }), [slug, barVerb])
  const openBoxMenu = useCallback(() => setBarMenu({ slug, at: "box", verb: null, listed: listedInPhoneQueue(slug) }), [slug])
  const nothingToOpen = thread?.actionable ? undefined : thread?.foreign ? "This session is not Frizz’s yet: a message takes it over" : "This thread is done: a message reopens it"
  const caret = useCallback(
    (at: "button" | "field" | "box", armed: boolean) => at === "box"
      ? <PhoneBarCaret size="box" fill={armed ? "solid" : "dim"} open={menuOpen} disabledWhy={nothingToOpen} onOpen={openBoxMenu} />
      : <PhoneBarCaret size="row" fill={at === "button" ? "solid" : "field"} open={menuOpen} disabledWhy={nothingToOpen} onOpen={openRowMenu} />,
    [menuOpen, nothingToOpen, openBoxMenu, openRowMenu],
  )
  // While there is a turn to wait behind, the open box's Send says how the message goes out, and its caret has the
  // choice, as on the desktop (SendSplitButton). At rest both ways send at once, so there it is only "Send".
  const choosesMode = behind && steerable && thread?.foreign !== true
  const pickSendMode = (next: SendMode) => {
    setSendMode(next)
    focusInTap(() => boxRef.current?.querySelector("textarea"), { commit: () => setBarMenu(null) })
  }
  // THE GOAL rides the rail on every desktop surface that steers a Frizz-owned session — the same
  // threads the lifecycle verbs in the header serve. The phone reaches it from the header's ⋯ sheet.
  const goal = thread && thread.kind === "session" && thread.foreign !== true ? <WithThread slug={slug}>{(whole) => <RecurringPromptControl thread={whole} />}</WithThread> : undefined

  function send(interrupt = false, literal = false) {
    const message = draftStore.get(key)
    // `/fork` and `/btw` (lib/threadCommands) take the words after them, with the comments under them,
    // somewhere other than this turn, before anything staged is taken: the answers on the cards and the
    // ticks on the to-do list answer THIS thread, so they stay for its next send. Not on a `literal` send
    // (lib/sendScope ComposerSendOptions), whose words are a note on the answers whatever they start with.
    const command = forkable && !literal ? parseThreadCommand(message) : null
    if (command) {
      if (!command.text && !(transcriptComments?.comments.length)) {
        showToast(command.name === "fork" ? "Type the fork's first message after /fork" : "Type the question after /btw")
        return
      }
      if (command.name === "fork") sendAsFork(command.text)
      else askAsideNow(command.text)
      return
    }
    const text = message.trim()
    // The answers staged on the cards ride this send on every surface, the phone bar's included: a phone
    // picks them in its answer sheet (RegisteredAnswerSheet), whose Send is this same send (`scope.reply`,
    // below), so the picks and the words typed here leave as one turn, as on the desktop. Until 2026-12-09
    // the phone bar left them behind: its placeholder said "Add a note to send with your answer…" and the
    // words went alone, a turn ahead of the answers.
    const answers = registered?.take() ?? null
    const fenced = scope?.takeFenced() ?? null
    // The ticks on the list ride this send too, and the list's own Send on a phone is this same send, so
    // whichever is pressed, the ticks and the words leave as one reply.
    const steps = stepsAnswer.take()
    const commentsWaiting = (transcriptComments?.comments.length ?? 0) > 0
    if (!text && !answers && !fenced && !steps && !commentsWaiting) return
    // `/login` / `/logout` are frizz-owned account actions for THIS thread's backend — invoked
    // locally, never delivered to the worker as a prompt (a leading slash is not a stable provider
    // command transport across the live-paste vs dead-resume lifecycles).
    const alias = commentsWaiting || literal ? null : parseAccountAlias(text)
    if (alias) {
      clearMessage()
      if (thread?.backend === "acp") {
        showToast("An ACP agent signs in through its own CLI — Frizz holds no account for it")
        return
      }
      if (thread?.backend === "opencode" || thread?.backend === "antigravity") {
        // Either may be the copy Frizz fetched, which is on nobody's PATH, so the server names the command.
        const backend = thread.backend
        void agentCommand(rpc, backend).then((command) => showToast(agentSignInNote(backend, command)))
        return
      }
      const backend: AccountBackend = thread?.backend === "codex" ? "codex" : "claude"
      if (alias === "login") setSignInFor(backend)
      else setLogoutFor(backend)
      return
    }
    // Staged ⌘I context items ride the send: serialized into the text (before any trailing
    // attachment paths) and cleared with it — restored on a rejected send exactly like the draft.
    const context = takeContextItems(slug)
    // Pending inline comments go under the typed words, the words as the note on top of them; the ⌘I
    // context follows, under both, as it always has.
    const comments = transcriptComments?.take() ?? []
    const withComments = buildMessageWithComments(text, comments)
    const typed = withComments ? buildMessageWithContext(withComments, context, projectDir) : ""
    // Ticks on the list open the reply, with the typed words under them.
    const note = steps ? steps.compose(typed) : typed
    // ONE TURN. Fenced answers are composed here and the typed words go under them as the note; the
    // registered ones are settled and composed by the server, above all of it (FollowUpInput.answers),
    // so `outgoing` may be empty when only those ride. `shown` is what the optimistic bubble draws
    // until the server's own copy replaces it.
    const outgoing = fenced ? withAnswersNote(fenced.wire, note) : note
    const shown = answers ? withAnswersNote(questionAnswerMessage(answers.display), outgoing) : outgoing
    const callbacks: EagerFollowUpCallbacks = {
      onOptimistic: () => {
        clearMessage()
        answers?.onOptimistic()
        fenced?.onOptimistic()
        steps?.onOptimistic()
      },
      onSuccess: () => {
        answers?.onSuccess()
        steps?.onSuccess()
      },
      ...(answers ? { answers: answers.answers, displayText: shown } : {}),
      ...(steps ? { todos: steps.todos } : {}),
      // "Send to queue" is the ticked row AND there is something to queue behind. The forced send never
      // queues: ⌘/Ctrl-Enter means now. A message already handed over whose turn has not started (the
      // board's delivery in flight) counts too, since the queue gives each message a turn of its own;
      // the server is the judge of that one, and sends at once if nothing is ahead after all.
      ...(mode === "queue" && !interrupt && (behind || threadSnapshotBySlug(slug)?.deliveryInFlight === true) ? { hold: true } : {}),
      ...(steerable ? {} : { failureToast: (error: string) => `Send failed — ${error.slice(0, 160)}` }),
      // Re-sending words an earlier failure handed back replaces that failure's bubble — see
      // lib/failedDelivery.ts.
      supersedes: takeSupersededFailure(key, outgoing),
      // Never clobber a newer draft typed while the request was in flight — and never DROP the failed
      // message for it either. This used to restore only into an empty box, so a failed send was
      // silently discarded whenever the operator had typed anything since; the words now go above
      // whatever is there (mergeIntoDraft). The server keeps its own copy too when it can (`kept`),
      // because this draft lives in ONE browser's localStorage: clearing site data loses it, and no
      // other browser or device ever sees it.
      onRollback: (failure) => {
        mergeIntoDraft(key, message)
        restoreContextItems(slug, context)
        if (comments.length) transcriptComments?.restore(comments)
        noteFailedDraftOrigin(key, { ...failure, text: message })
        answers?.onRollback(failure.kept)
        fenced?.onRollback()
        steps?.onRollback()
      },
    }
    followUp.submit(outgoing, { ...callbacks, interrupt })
    surfaceExit?.sent?.()
  }

  // A send from OUTSIDE the box waits for an upload, as Enter and ↑ inside it do (Composer `canSend`): sent
  // mid-upload, the words would leave without the path, and the file would land in an emptied box.
  const uploadingRef = useRef(false)
  const onUploadingChange = (uploading: boolean) => { uploadingRef.current = uploading }

  // FORK and ASK ASIDE (2026-12-04, colinhacks/frizz#216): words sent once somewhere other than this thread's
  // turn, by `/fork` and `/btw` (lib/threadCommands): to a new thread that starts as a copy of this
  // conversation up to its latest finished turn (server router.ts forkThread), or as a read-only question
  // about it (lib/aside.ts). Composed as a send is, from the words, the pending comments under them and the
  // ⌘I context, and put back if the call fails. Claude threads only (offersFork), since both are a fork of
  // its Claude session.
  function compose(words: string): { text: string; putBack: () => void } {
    const draft = draftStore.get(key)
    const comments = transcriptComments?.take() ?? []
    const context = takeContextItems(slug)
    const withComments = buildMessageWithComments(words, comments)
    const text = withComments ? buildMessageWithContext(withComments, context, projectDir) : ""
    const putBack = () => {
      mergeIntoDraft(key, draft)
      restoreContextItems(slug, context)
      if (comments.length) transcriptComments?.restore(comments)
    }
    return { text, putBack }
  }
  function sendAsFork(words: string) {
    const composed = compose(words)
    clearMessage()
    const screen = screenNow()
    showToast("Forking…", { spinner: true, sticky: true })
    rpc.forkThread({ slug, prompt: composed.text }).then(
      (made) => {
        if (openStartedThread(made.slug, screen)) store.toast = null
        else showToast("Fork started", { link: { label: "Open fork", slug: made.slug } })
      },
      (error: Error) => {
        composed.putBack()
        showToast(`Fork failed: ${error.message.slice(0, 120)}`)
      },
    )
  }
  function askAsideNow(words: string) {
    const composed = compose(words)
    clearMessage()
    // On a phone the keyboard goes down, so the answer has the screen above the bar to itself.
    if (phoneBar && document.activeElement instanceof HTMLElement) document.activeElement.blur()
    void askAside(slug, composed.text, { putBack: composed.putBack })
  }
  // THE HEADER'S FORK (HeaderActions, and the phone's actions sheet) acts on this box: words in it are the
  // fork's first message and go now; an empty box starts `/fork ` for them, with the caret after it, focused
  // in the click or tap that asked (lib/focusInTap.ts). A `/fork` already typed is the same Fork: its words
  // go, or with none yet the caret goes after it.
  const boxRef = useRef<HTMLDivElement>(null)
  // Read from the draft when asked, not when drawn (see `setMessage` above).
  const forkTarget = () => {
    const message = draftStore.get(key)
    const typedCommand = parseThreadCommand(message)
    const typedFork = typedCommand?.name === "fork" ? typedCommand : null
    const words = typedFork ? typedFork.text : message.trim()
    return { typedFork, words, empty: !words && pendingComments === 0 }
  }
  const forkRef = useRef<{ fork: () => void; empty: () => boolean }>({ fork: () => {}, empty: () => true })
  forkRef.current = {
    empty: () => forkTarget().empty,
    fork: () => {
      const { typedFork, words, empty } = forkTarget()
      // Mid-upload the words would leave without the file's path, as a send from outside the box would.
      if (!empty && uploadingRef.current) return showToast("An attachment is still uploading — fork once it lands")
      if (!empty) return sendAsFork(words)
      focusInTap(() => boxRef.current?.querySelector("textarea"), { commit: () => { if (!typedFork) setMessage("/fork ") }, caretAtEnd: true })
    },
  }
  useEffect(() => (forkable ? registerForkBox(slug, { fork: () => forkRef.current.fork(), empty: () => forkRef.current.empty() }) : undefined), [slug, forkable])
  // The aside on screen, when it is this thread's: over this box, on whichever surface draws it.
  const aside = snap.aside?.slug === slug && !(snap.asideRails[slug] > 0) ? snap.aside : null
  const asideProps = (shown: NonNullable<typeof aside>) => ({
    slug,
    question: shown.question,
    id: shown.id,
    // Only the aside it was opened for: a newer one asked while this one slides out stays up.
    onClose: () => { if (store.aside?.id === shown.id && store.aside?.question === shown.question) store.aside = null },
    onAdd: (text: string) => {
      mergeIntoDraft(key, text)
      if (store.aside?.id === shown.id && store.aside?.question === shown.question) store.aside = null
      // The words are in the box to be edited and sent; on a phone, focusing would raise the keyboard unasked.
      if (!phoneBar) boxRef.current?.querySelector("textarea")?.focus({ preventScroll: true })
    },
  })
  const asidePanel = aside ? <AsideAnswer {...asideProps(aside)} /> : null
  const closeAsideOnEscape = (open: boolean) => {
    if (!open) store.aside = null
  }

  // Register this box as its surface's send, so Enter in a question card's own text box is this same
  // send, typed words included. Through a ref: `send`
  // closes over the current draft and staged answers, and is a new function every render.
  const sendRef = useRef(send)
  sendRef.current = send
  const composerHandle = phoneBar ? undefined : scope?.composer
  const replyHandle = scope?.reply
  useEffect(() => {
    const run = (options?: ComposerSendOptions) => {
      if (uploadingRef.current) showToast("An attachment is still uploading — send once it lands")
      else sendRef.current(false, options?.literal === true)
    }
    composerHandle?.set(run)
    replyHandle?.set(run)
    return () => {
      composerHandle?.set(null)
      replyHandle?.set(null)
    }
  }, [composerHandle, replyHandle])

  // ENTER IN THE EMPTY BOX PRESSES THE REST'S RECOMMENDATION (lib/sendScope): the done card's Mark as done
  // or the awaiting card's Snooze, whichever is drawn. The desktop box only: the phone bar's resting row
  // draws that verb as its own button, and Return on a phone is a newline.
  //
  // NEVER WHILE A QUESTION IS OPEN (maintainer 2026-12-07). A rest can ask and still name running work, so its resting card
  // draws a Snooze under the question cards, and Enter parked the thread on the questions it was waiting on.
  // A Mark as done there would end them unread. Staged answers arm the box, so Enter still sends those.
  const recommended = scope?.recommended
  const recommendation = useRecommendedPresent(recommended)
  const asking = thread?.asking ?? false
  const onEmptyEnter = !phoneBar && recommendation && recommended && !asking ? () => void recommended.run() : undefined
  // …and Enter anywhere else in the thread presses it too (lib/sendNowKey), while this box is as empty as the
  // Composer asks its own Enter to find it. Read when the key lands, as a send reads the draft.
  const enterFreeRef = useRef<() => boolean>(() => false)
  enterFreeRef.current = () => !asking && staged === 0 && !controls.busy && !uploadingRef.current && draftStore.get(key).trim() === ""
  useEffect(() => (phoneBar ? undefined : recommended?.gate(() => enterFreeRef.current())), [phoneBar, recommended])

  if (phoneBar) {
    return (
      <div data-thread-composer-box={SURFACE} data-thread-action-bar="" data-phone-thread-bar="">
        {/* The phone draws no line of counts (ChatView), so the comments get one of their own: the pending
            count, and on a touch screen the Comment button for a selected passage (TranscriptComments). */}
        <PhoneCommentsLine />
        <div ref={boxRef}>
          <Composer
            contextTokens={contextTokens}
            id={id}
            surface={SURFACE}
            draftKey={key}
            onWrite={onWrite}
            onSubmit={() => send()}
            onInterruptSubmit={canInterrupt ? () => send(true) : undefined}
            slashSuggest={slashSuggest}
            // An external session keeps its own sentence (it says what sending does); otherwise the verb
            // is what a send does now: a note on the answers staged on the cards, a steer or a queued message
            // while a turn runs, or a reply to a thread at rest.
            placeholder={thread?.foreign ? placeholder : answersStaged > 0 ? "Add a note…" : !turnRunning && !behind ? "Reply…" : mode === "queue" ? "Queue…" : turnRunning ? "Steer…" : "Reply…"}
            busy={controls.busy}
            fileDrop={fileDrop}
            onUploadingChange={onUploadingChange}
            phone={{
              layout: "bar",
              tools: controls.phoneTools,
              caret,
              sendWord: choosesMode ? SEND_MODE_WORD[mode] : undefined,
              // A comment saved on the transcript is a message with no words in the box: the resting row has no
              // Send for it, so the box stands open on its own. Over open questions the bar's own Send takes it.
              heldOpen: openMenu?.at === "box" || (staged > 0 && !phoneBarOverride),
              override: phoneBarOverride ?? (restVerb
                ? (api) => <WithThread slug={slug}>{(whole) => <PhoneRestBar thread={whole} verb={restVerb} done={phoneDone} onReply={api.editReply} caret={api.caret} />}</WithThread>
                : undefined),
              draftHeld: phoneBarDraftHeld,
              onLongPressSend: canInterrupt ? () => send(true) : undefined,
              armed: staged > 0,
            }}
          />
        </div>
        {/* A phone reads the answer in a bottom sheet, not the desktop's panel over the box (AsideAnswer.tsx
            says why). Keyed on the question, which an aside keeps once the server takes it and hands back its
            id, so a new one asked while one is up rises fresh and the one on screen does not rise twice. */}
        <SheetPresence>{aside && <AsideSheet key={aside.question} {...asideProps(aside)} />}</SheetPresence>
        <SheetPresence>
          {openMenu && (
            <PhoneBarMenu
              slug={slug}
              verb={openMenu.verb}
              send={openMenu.at === "box" && choosesMode ? { mode, onMode: pickSendMode } : undefined}
              onMarkDone={phoneDone.markDone}
              onClose={() => setBarMenu(null)}
              onFiled={() => leaveFiledThread(slug, openMenu.listed)}
            />
          )}
        </SheetPresence>
        {phoneDone.dialog}
        {controls.status}
        <SheetPresence>{signInFor && <SignInModal backend={signInFor} onClose={() => setSignInFor(null)} onAuthed={() => setSignInFor(null)} />}</SheetPresence>
        <SheetPresence>{logoutFor && <LogoutConfirmModal backend={logoutFor} onClose={() => setLogoutFor(null)} />}</SheetPresence>
      </div>
    )
  }

  return (
    // `data-thread-action-bar` stays the footer's stable anchor (fixtures/QA scripts measure the
    // prompt-box inset from it); `data-thread-composer-box` addresses the block.
    <Popover open={aside !== null} onOpenChange={closeAsideOnEscape}>
      <div data-thread-composer-box={SURFACE} data-thread-action-bar="" className={className}>
        {above}
        {/* The anchor of the aside's answer (AsideAnswer), which opens over the box itself, not its padding. */}
        <PopoverAnchor asChild>
          <div ref={boxRef}>
            <Composer
              contextTokens={contextTokens}
              id={id}
              surface={SURFACE}
              draftKey={key}
              onWrite={onWrite}
              onSubmit={() => send()}
              onInterruptSubmit={canInterrupt ? () => send(true) : undefined}
              onEmptyEnter={onEmptyEnter}
              slashSuggest={slashSuggest}
              placeholder={placeholder}
              // NOT `|| followUp.pending`. The send is already committed locally (draft cleared, bubble
              // appended), so gating the textarea on
              // its round-trip only made the box go dead — and, because the browser blurs a disabled element,
              // cost the caret — for the ~½s the injection takes. What remains is a genuine backend
              // fence: a permission/profile change owning the runtime.
              busy={controls.busy}
              footer={controls.footer}
              railLead={goal}
              fileDrop={fileDrop}
              onUploadingChange={onUploadingChange}
              // An external session keeps the ↑: sending there takes the session over, and there is no turn
              // of Frizz's to steer or queue behind until it has.
              send={thread?.foreign ? undefined : { mode, onMode: setSendMode, running: behind, staged, steerable }}
            />
          </div>
        </PopoverAnchor>
        {asidePanel}
        {controls.status}
        <SheetPresence>{signInFor && <SignInModal backend={signInFor} onClose={() => setSignInFor(null)} onAuthed={() => setSignInFor(null)} />}</SheetPresence>
        <SheetPresence>{logoutFor && <LogoutConfirmModal backend={logoutFor} onClose={() => setLogoutFor(null)} />}</SheetPresence>
      </div>
    </Popover>
  )
})
