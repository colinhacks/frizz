import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentPropsWithRef, type ReactElement } from "react"
import { isDirectSubAgent, questionFencesLive } from "@frizz/shared"
import type { BgShellView, RegisteredQuestionView, ThreadView } from "@frizz/shared"
import { useChildThreads, useForksOf, type ChatMessage } from "../hooks.ts"
import { withForkDividers } from "../lib/forkDividers.ts"
import { useLiveAnswering, type LiveAnswering } from "../lib/answering.ts"
import type { MessageAnswering } from "../lib/questionBlocks.ts"
import { pairAllAnswers, unrenderedAnswers, type PairedAnswer } from "../lib/answersMessage.ts"
import type { TranscriptShellRecord } from "../lib/childOps.ts"
import { heldHandoffIndex, liveRestIndex } from "../lib/fenceBlocks.ts"
import { useFileDropZone, useFileIntakeHandle, type FileDropZone, type SurfaceFileDrop } from "../lib/fileDrop.ts"
import { lastAssistantIndex } from "../lib/lastAssistant.ts"
import { useRegisteredDoneBody } from "../lib/registeredDoneBody.ts"
import { lastHumanTurnIndex } from "../lib/messagePresentation.ts"
import { useOpsHeldForTranscript } from "../lib/opsAhead.ts"
import { namesOnlyClosedQuestions, placeQuestions, registeredStandingAt, suppressedQuestionIdsByMessage, type QuestionPlacement } from "../lib/questionShadow.ts"
import { sameItems, shareLists, shareMap, useSameWhileEqual, useShared } from "../lib/sameWhileEqual.ts"
import { sameContent } from "../lib/transcript-sync.ts"
import { useTranscriptHeldForBoard } from "../lib/restAhead.ts"
import { queuedRunOf, type QueuedRun } from "../lib/restReply.ts"
import { restOf, restingStatement } from "../lib/restatedFences.ts"
import { useSendNowKey } from "../lib/sendNowKey.ts"
import { ComposerSendContext, SendScopeContext, useComposerSendHandle, useComposerSendPresent, useSendScope, type SendScope } from "../lib/sendScope.tsx"
import { settledQuestionPositions, type SettledPlacement } from "../lib/settledQuestions.ts"
import { latestSignOffs, restingDoneIndex, stretchSignOffs } from "../lib/signOffs.ts"
import { keptSignOffIndices } from "../lib/stretchFolds.ts"
import { stepsDoneReplies, type StepsReply } from "../lib/stepsAnswer.ts"
import { replaceEqualDeep } from "@tanstack/react-query"
import { QueueDismissContext, QueuedRunContext, RestSnoozeInBarContext, ThreadSlugContext, type RestSnoozeInBar, type SurfaceExit } from "../lib/threadContexts.ts"
import { transcriptBackgroundShells, withoutLiveTranscriptBackgroundTools } from "../lib/transcriptShells.ts"
import { withDispatchesListedLive } from "../lib/toolActivity.ts"
import { TranscriptCommentLayer, TranscriptCommentsProvider, useTranscriptCommentsController, type TranscriptComments } from "./TranscriptComments.tsx"
import { QuestionNavProvider, useQuestionNavController, type QuestionNav } from "./OpenQuestionsCount.tsx"
import { useThreadPageZone } from "./ThreadPageZone.tsx"
import { RegisteredAnsweringProvider, openQuestionsOf, useArrivedQuestions, useFenceQuestions, useQuestionOwners, useRefusedFences, useClosedQuestionSpecs, useSettledQuestions, type FenceQuestionRow, type SettledQuestion } from "./RegisteredQuestionCards.tsx"
import { learnImageSizes } from "../lib/imageSizes.ts"

// THE THREAD SURFACE — the one shell around a thread, wherever it is drawn. A thread is drawn in three
// places: the board's one-thread pane, its drawer and its full-screen page, all three through ChatView's
// ThreadView (the queue's cards, TodosView, were a second component until 2026-11-10). What a surface
// decides is its layout — which rows it shows, and where it sits on the page — and nothing else. Everything that is true of THE THREAD rather than of a layout is wired here, once:
//
//   · the file drop zone: a file dropped anywhere on the surface goes into its prompt box (lib/fileDrop).
//     On a page that IS one thread — the full-screen page, the board's pane — "anywhere" is the whole page
//     (ThreadPageZone, in its own module so the board's first paint can mount it without this one),
//   · the one send: the prompt box's handle and the scope its Send gathers answers through (lib/sendScope),
//   · the fenced-question controller (lib/answering useLiveAnswering) and the registered questions'
//     shared answering state (RegisteredAnsweringProvider),
//   · WHAT EACH MESSAGE MEANS (ThreadTranscript, below): which fences are settled, which registered
//     question a message carries or restates, which answers it pairs with. A surface draws a message as
//     `<ThreadMessage meaning={transcript.meaningOf(m, index)}>` (ChatView.tsx), which takes all of it from here,
//   · the thread's slug, for everything in the transcript that acts on its thread (ThreadSlugContext),
//   · how the surface leaves the page when its thread is handed back, where it does (QueueDismissContext),
//   · ⌘⏎ with nothing typed pressing Send now under the queued messages, from anywhere in the surface
//     (lib/sendNowKey),
//   · inline comments: a passage of an agent message selected and commented on, painted over its prose
//     while it waits, and carried by the prompt box's next send (TranscriptComments).
//
// It exists because those were wired by hand in each shell, so a feature built in one was simply absent
// from the other and nothing said so: a file dropped anywhere on a queue card went into its prompt box
// from 2026-10-12, and the same drop on the drawer or the full-screen page opened the file in place of
// the app (maintainer 2026-10-13). The `/login` alias, the status ladder, the gap rule and the box's placeholder
// had each drifted the same way before it and each been pulled into a shared piece; this is the shell
// those pieces are assembled in.
//
// SO A NEW THREAD BEHAVIOUR GOES HERE, not into a surface's own component. The prompt box and a
// transcript message both refuse to mount outside this shell (useThreadSurfaceBox, useThreadTranscript),
// and ThreadSurface.guard.test.ts fails when a surface wires one of these for itself.

/** What a surface has loaded of its thread. The shell derives the rest. */
export interface ThreadSurfaceSource {
  slug: string
  /** The thread as this surface draws it. */
  thread: ThreadView | undefined
  /** The list this surface renders. Every index the transcript model answers is an index into it, and a
   *  question's controller is found by the identity of the message it sits in. */
  messages: ChatMessage[]
  /** The open registered questions this surface draws (useArrivedQuestions)… */
  openQuestions: readonly RegisteredQuestionView[]
  /** …and the answered ones it keeps where their cards stood (useSettledQuestions). */
  settledQuestions: readonly SettledQuestion[]
  /** Optional first message index drawn (the one-thread pane's queue window); defaults to 0. */
  windowStart?: number
}

/** WHAT A SURFACE DRAWS OF THE TRANSCRIPT IT LOADED — the `messages`, `openQuestions` and
 *  `settledQuestions` of its ThreadSurfaceSource, and the shells the line of counts over its prompt box
 *  lists. The queue card and the thread view each built this list until 2026-10-14, from the same steps
 *  in two orders, so the thread view's model read the running background calls the card's had taken out.
 *  In order, every step keeping the indices, so an index into `messages` addresses the server's list:
 *
 *   1. less a rest the board has not reached yet (lib/restAhead), so the reply and the Working row's
 *      departure land in one render;
 *   2. less every background call still running, which leaves the conversation for the line of counts —
 *      read off first, as `transcriptShells` (lib/transcriptShells);
 *   3. the registered questions it draws: an open one once the message that asked it has arrived
 *      (useArrivedQuestions), an answered one where its card stood (useSettledQuestions);
 *   4. with every question fence the server refused marked on its message (useRefusedFences), and every
 *      id the thread asked more than once resolved to the row it meant in each message (useQuestionOwners);
 *   5. with every sign-off since the human last spoke marked on a thread at rest (useKeptSignOffs).
 *
 *  What a surface does on top of this is its own: the thread view draws a send that ends a rest where it
 *  will land (after this). */
export interface ThreadMessages {
  messages: ChatMessage[]
  openQuestions: readonly RegisteredQuestionView[]
  settledQuestions: readonly SettledQuestion[]
  transcriptShells: readonly (BgShellView & TranscriptShellRecord)[]
}

export function useThreadMessages(thread: ThreadView | undefined, loaded: ChatMessage[]): ThreadMessages {
  // Every picture's size, before any row draws one (lib/imageSizes): during render, so the rows this
  // commit mounts already lay their pictures out at their own shapes.
  useMemo(() => { for (const m of loaded) learnImageSizes(m.imageSizes) }, [loaded])
  const settledQuestions = useSettledQuestions(thread)
  // Read beside the transcript: the done card at its bottom needs an archived thread's whole body, which
  // the board view cuts to its head (lib/registeredDoneBody). The card reads the same cache.
  useRegisteredDoneBody(thread)
  const boardQuestions = useMemo(() => openQuestionsOf(thread, settledQuestions), [thread, settledQuestions])
  // FORKS first, on the transcript as loaded: a fork's copied history folds into one line, and an
  // original gains a line under each turn it was forked at (lib/forkDividers). Before every step below,
  // so the copy's questions and sign-offs never reach them.
  const forks = useForksOf(thread?.id)
  const forked = useMemo(() => withForkDividers(loaded, thread, forks), [loaded, thread, forks])
  const held = useTranscriptHeldForBoard(thread, forked)
  // Held while equal: `held` is new on every board delta to the thread, and the line of counts the prompt box
  // draws takes these (ChatView opsLine).
  const transcriptShells = useShared(useMemo(() => transcriptBackgroundShells(held), [held]), replaceEqualDeep)
  // A child the awaiting card is listing as running is drawn there alone: its dispatch folds into the run
  // (lib/toolActivity withDispatchesListedLive). Keyed by the ids, so a board delta that changes nothing
  // about them keeps the list's identity.
  const listedKey = useCardListedDispatches(thread, held).join(" ")
  const shown = useMemo(() => withDispatchesListedLive(withoutLiveTranscriptBackgroundTools(held), new Set(listedKey ? listedKey.split(" ") : [])), [held, listedKey])
  // Held while they say the same: the thread's questions come as a new list on every board delta to it, and
  // what reads them (the phone's question context, the answer sheet) would be new on each.
  const openQuestions = useShared(useArrivedQuestions(boardQuestions, held), replaceEqualDeep)
  const refused = useRefusedFences(shown, thread, openQuestions, settledQuestions)
  const owned = useQuestionOwners(refused, thread, openQuestions, settledQuestions)
  const messages = useKeptSignOffs(owned, thread)
  return { messages, openQuestions, settledQuestions, transcriptShells }
}

/** The dispatch ids of the running children a drawn awaiting card rows: every running direct child
 *  (AwaitingBackgroundCard liveAgents) while the resting card takes the slot at rest (lib/restatedFences restOf), or while a
 *  running turn keeps the last rest's card in place (lib/fenceBlocks liveRestIndex). None otherwise: then no
 *  card lists them, and the dispatch rows in the transcript are where a phone sees them. */
function useCardListedDispatches(thread: ThreadView | undefined, messages: readonly ChatMessage[]): string[] {
  const children = useChildThreads(thread?.id ?? "")
  return useMemo(() => {
    if (!thread) return []
    const running = thread.runtime === "running" || thread.runtime === "spawning"
    const cardDrawn = running ? liveRestIndex(messages, thread, children) >= 0 : restOf(thread, false).cardWins
    if (!cardDrawn) return []
    return (thread.subAgents ?? []).flatMap((agent) => (isDirectSubAgent(agent) && agent.state === "running" && agent.id ? [agent.id] : [])).sort()
  }, [thread, messages, children])
}

/** Step 5: every sign-off since the human last spoke, marked `keptSignOff` on a thread AT REST, so each
 *  one's ```awaiting fence still says what it said after a later round has made it stale (lib/signOffs). A
 *  sign-off says what is new since the one before it, so an earlier one's words are not a copy of the
 *  newest: a worker that writes its hand-off in the fence body, under `---`, says it there and nowhere else.
 *  Only the NEWEST keeps its card (`"newest"`, lib/signOffs latestSignOffs): it is the wait the thread rests
 *  on. An earlier one's wait is over, so its fence draws its words and no card (`"earlier"`), and the queue
 *  never shows two awaiting cards for one rest (signOffCard.e2e.test.ts).
 *  Not while the thread runs: a spinning thread is resting on nothing, and no awaiting card is drawn then
 *  (maintainer 2026-09-24). */
function useKeptSignOffs(messages: ChatMessage[], thread: ThreadView | undefined): ChatMessage[] {
  const running = thread?.runtime === "running" || thread?.runtime === "spawning"
  return useMemo(() => {
    if (running) return messages
    const from = lastHumanTurnIndex(messages)
    const keep = stretchSignOffs(messages, from)
    if (keep.length === 0) return messages
    const newest = new Set(latestSignOffs(messages, from))
    const out = [...messages]
    for (const i of keep) out[i] = { ...out[i], keptSignOff: newest.has(i) ? "newest" : "earlier" }
    return out
  }, [messages, running])
}

export interface ThreadSurfaceOptions {
  /** THE SURFACE MOVES ON WHEN ITS THREAD IS HANDED BACK — the board's pane, which brings up the next
   *  thread at Mark as done or a snooze (and stays on a reply, `sent`), and comes back when the server
   *  declines. Absent on a surface that stays (the drawer, the full-screen page). */
  exit?: SurfaceExit
}

/** WHAT THE THREAD SAYS ABOUT EACH MESSAGE — one answer for every surface, keyed by the message's index
 *  in the surface's own list. These were derived three times (the queue card and both of the thread
 *  view's columns), from the same functions in the same order, and held together by tests that grepped
 *  each copy for the same line. */
export interface ThreadTranscript {
  thread: ThreadView | undefined
  /** The list every index below addresses: the surface's own (ThreadSurfaceSource.messages). */
  messages: readonly ChatMessage[]
  running: boolean
  /** The last thing the agent SAID (lib/lastAssistant), or -1. */
  lastAgentIdx: number
  /** NO AWAITING CARD WHILE THE THREAD RUNS. An awaiting card states a REST, and a spinning thread is not
   *  at rest on anything, so the cut sits past the last message and every fence in the window is stale.
   *  At rest it is the last thing the agent said, which the resting card at the tail keys on too
   *  (maintainer 2026-09-24).
   *  One exception since 2026-12-07: the last rest's card, in place, while the work it named still runs
   *  (`liveRestIdx`), because on a phone that card is the only place the work is shown. */
  awaitingCut: number
  /** The one message before the cut whose fence is NOT stale: the `needs_input` handoff the board is holding
   *  the thread in the queue for (ThreadView.heldHandoff, lib/fenceBlocks heldHandoffIndex), or -1. */
  heldIdx: number
  /** …and, while the thread runs, the last rest's message whose fence names work still running, or -1
   *  (lib/fenceBlocks liveRestIndex): spared from the cut as the held handoff is, so its card stays. */
  liveRestIdx: number
  /** The resting card at the tail states the last message's wait, so that message's fence draws nothing. */
  restingShown: boolean
  /** The earlier messages, since the human last came in, whose ```awaiting card the resting card restates
   *  (lib/restatedFences): their fences draw nothing either, as the last message's does. */
  restated: ReadonlySet<number>
  /** The body of the kept sign-off a title-only resting fence stands on (lib/restatedFences restingCardFence):
   *  the resting card opens on it, and that sign-off, which is in `restated`, draws nothing. */
  restingHandoff: string | undefined
  /** The two reasons the awaiting fence in the message at `index` draws nothing: the worker has spoken
   *  since (stale), or the resting card states it (stated). Message takes them as separate props, and so
   *  do the emptiness predicates — a settled fence that handed the human steps keeps its card, a stated
   *  one does not. */
  hidesAwaiting: (index: number) => readonly [stale: boolean, stated: boolean]
  /** Everything above, read for the message `m` at `index`: what ThreadMessage hands Message. The same
   *  object while every part of it is, so a push that did not touch a message leaves it alone (see
   *  MessageMeaning). */
  meaningOf: (m: ChatMessage, index: number) => MessageMeaning
  /** The message whose ```done card draws Mark as done, or -1: on a thread at rest that ended on a done
   *  fence, that one, or the sign-off it only repeated (lib/signOffs restingDoneIndex). Every other done
   *  card is a record the thread has moved past, and draws its card without the verb. The fold never hides
   *  it (ChatView's `keeps`). */
  doneIdx: number
  /** What the human's reply said was done, by the message whose rest on steps it answered
   *  (lib/stepsAnswer stepsDoneReplies), so that message's settled steps card can draw it ticked. */
  stepsDone: ReadonlyMap<number, StepsReply>
  openQuestions: readonly RegisteredQuestionView[]
  /** A thread dispatched after the free-form fence was retired never gets a fence controller: a
   *  ```question with a body is prose there, and the registered card is the only answerable thing
   *  (shared QUESTION_FENCE_RETIRED_AT). A legacy thread keeps the whole fence path. */
  fencesLive: boolean
  /** Every row the thread knows, when it speaks the question fence (useFenceQuestions); else undefined. */
  fenceQuestions: readonly FenceQuestionRow[] | undefined
  /** The registered questions standing at each message — its rest and every later one — so a fence
   *  restating or naming one folds into its card (lib/questionShadow). */
  shadowedByMessage: Map<number, RegisteredQuestionView[]>
  /** Where the worker PLACED its registered questions: the message whose empty ```question qst_… marker
   *  names each one. A placed card renders in that slot and leaves its anchor group. Over the whole
   *  list — a surface that draws only a window of it narrows this with `placedFrom`. */
  placement: QuestionPlacement<RegisteredQuestionView>
  /** Where each ANSWERED question's card stood when it was answered (lib/settledQuestions). */
  settledPlacement: SettledPlacement<SettledQuestion>
  /** Question row ids suppressed in each message (same-stretch duplicates after automation wakes, and
   *  post-answer `id:` references — lib/questionShadow suppressedQuestionIdsByMessage). */
  suppressedQuestionIds: ReadonlyMap<number, ReadonlySet<string>>
  /** Question↔answer pairing for "Answers:" user messages, over the whole list because the lookback
   *  needs it. null — a stable primitive — at every ordinary index, so the memoized Message only sees a
   *  `paired` prop change on an actual answers-message. */
  paired: (PairedAnswer[] | null)[]
  /** What the human's in-flight answer still has to SAY: the rows of it no message is already drawing. */
  inFlightAnswers: PairedAnswer[] | null
  /** The fenced-question controller for the message, or undefined for an ordinary one. */
  answeringForMessage: LiveAnswering["answeringForMessage"]
  /** The thread as the op counts over the prompt box present it: the board's sub-agents, each launch and
   *  finish held until the transcript draws it (lib/opsAhead), so the counts and the Agent rows move in
   *  one frame. Read through useSurfaceOpsThread. */
  opsThread: ThreadView | undefined
}

declare const meant: unique symbol
/** WHAT THE THREAD SAYS ABOUT ONE MESSAGE, as `Message` takes it: everything but what a layout decides.
 *  Only the shell makes one (ThreadTranscript.meaningOf), which is what keeps a surface from handing a
 *  message half of it, and ThreadMessage is what draws one.
 *
 *  IT KEEPS ITS IDENTITY WHILE ITS PARTS DO (2026-12-18). A running thread's transcript changes several times
 *  a second, and each change is a new transcript model, so a message that read the model itself re-rendered
 *  on every one: on a phone watching a running thread, ThreadMessage rendered 639 times in 15s for 41 changes,
 *  every message on screen for each. Held per message object, the meaning is the one from the last change
 *  until one of its parts moves, and the memoized ThreadMessage skips the rest. */
export type MessageMeaning = {
  readonly m: ChatMessage
  readonly answering: MessageAnswering | undefined
  readonly paired: PairedAnswer[] | null | undefined
  readonly staleAwaiting: boolean
  readonly restingCardShown: boolean
  readonly doneLive: boolean
  readonly stepsDone: StepsReply | undefined
  readonly shadowedBy: readonly RegisteredQuestionView[] | undefined
  readonly placed: readonly RegisteredQuestionView[] | undefined
  readonly settledPlaced: readonly SettledQuestion[] | undefined
  readonly suppressedQuestionIds: ReadonlySet<string> | undefined
  readonly fenceQuestions: readonly FenceQuestionRow[] | undefined
  readonly [meant]: true
}

/** The meaning `held` while every part of `next` is the identical value, a list of the same items or a set of
 *  the same members, else `next`. The lists and sets are shared by the message's INDEX (shareLists, shareMap,
 *  replaceEqualDeep), so once a full window slides, each message is handed the list its neighbor had: the
 *  same questions in another array, or its answers rebuilt (pairAllAnswers), which an identity check took for
 *  a change on every message they stand over or pair with. */
function sameMeaning(held: MessageMeaning, next: Omit<MessageMeaning, typeof meant>): boolean {
  for (const key in next) if (!samePart(held[key as keyof typeof next], next[key as keyof typeof next])) return false
  return true
}

function samePart(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a) && Array.isArray(b)) return sameItems(a, b) || sameContent(a, b)
  if (a instanceof Set && b instanceof Set) return a.size === b.size && [...a].every((x) => b.has(x))
  return false
}

export interface ThreadSurfaceState {
  slug: string
  /** The fenced-question controller for this surface's transcript. */
  answering: LiveAnswering
  /** What the thread says about each message this surface draws. */
  transcript: ThreadTranscript
  /** Is this surface's prompt box mounted, so that its Send carries the staged answers? */
  promptBoxSends: boolean
  /** A file is being dragged over the surface right now. */
  fileOver: boolean
  /** The queued tail, as the one Send now under it reads it (QueuedRunContext). */
  queuedRun: QueuedRun
  /** The pending inline comments on this thread's transcript, which the prompt box's send carries. */
  comments: TranscriptComments
  /** Navigation over this surface's open questions, from the line above the prompt box. */
  questionNav: QuestionNav
  /** The rest is `<ThreadSurface>`'s wiring, not a caller's. */
  exit: SurfaceExit | null
  sendScope: SendScope
  zone: FileDropZone["handlers"]
  box: ThreadSurfaceBox
}

/** What the surface hands its prompt box. */
export interface ThreadSurfaceBox {
  fileDrop: SurfaceFileDrop
}

const ThreadSurfaceBoxContext = createContext<ThreadSurfaceBox | null>(null)
const ThreadTranscriptContext = createContext<ThreadTranscript | null>(null)
/** The thread's prompt box reads its surface here. It throws rather than degrade: a prompt box mounted
 *  outside the shell would silently lack whatever the shell wires, which is the defect this exists to end. */
export function useThreadSurfaceBox(): ThreadSurfaceBox {
  const box = useContext(ThreadSurfaceBoxContext)
  if (!box) throw new Error("A thread's prompt box must be rendered inside a <ThreadSurface>")
  return box
}

/** A transcript message reads what its thread says about it here, and throws outside the shell for the
 *  same reason the prompt box does. */
export function useThreadTranscript(): ThreadTranscript {
  const transcript = useContext(ThreadTranscriptContext)
  if (!transcript) throw new Error("A thread's transcript must be rendered inside a <ThreadSurface>")
  return transcript
}

/** Is the surface's thread running? Its own reading, which a send flips in the render that draws the reply
 *  (lib/steering steeredSinceRest), while the board's snapshot still reads the rest for a moment. False
 *  outside a surface (a sub-agent's transcript, a fixture). */
export function useSurfaceRunning(): boolean {
  return useContext(ThreadTranscriptContext)?.running ?? false
}

/** The thread the op counts over a prompt box should draw (ThreadTranscript.opsThread): inside a thread's
 *  surface, the surface's — in the pane, in the drawer and on the full page alike — and outside one
 *  (a fixture, a mockup), the thread as given. */
export function useSurfaceOpsThread(thread: ThreadView): ThreadView {
  const transcript = useContext(ThreadTranscriptContext)
  const held = transcript?.opsThread
  return held && held.id === thread.id ? held : thread
}

const sameStepsReply = (a: StepsReply, b: StepsReply) => a === b || (a !== "all" && b !== "all" && a.size === b.size && [...a].every((step) => b.has(step)))
const shareStepsDone = (previous: ReadonlyMap<number, StepsReply>, next: ReadonlyMap<number, StepsReply>) => shareMap(previous, next, sameStepsReply)

/** One per surface, called by the component that draws the transcript. */
export function useThreadSurface(source: ThreadSurfaceSource, options: ThreadSurfaceOptions = {}): ThreadSurfaceState {
  const { slug, thread, messages } = source
  // WHAT A MESSAGE IS HANDED KEEPS ITS IDENTITY WHILE ITS CONTENT DOES (lib/sameWhileEqual.ts has the
  // counts). The board hands over new question rows on every delta of the thread, so the rows are shared
  // by content here, once; everything below derives from the shared ones and is shared in its turn.
  const openQuestions = useShared(source.openQuestions, replaceEqualDeep)
  const settledQuestions = useShared(source.settledQuestions, replaceEqualDeep)
  const { exit } = options
  // Created BEFORE the answering controller, which sends through it.
  const composer = useComposerSendHandle()
  const promptBoxSends = useComposerSendPresent(composer)
  // A send from a surface that leaves takes it out of the page in the same gesture, and a refused one
  // puts it back (useLiveAnswering's onSent / onSendFailed). The focused control goes with the surface.
  const answering = useLiveAnswering(
    slug,
    messages,
    exit
      ? () => {
          if (exit.sent) {
            exit.sent()
            return
          }
          ;(document.activeElement as HTMLElement | null)?.blur()
          exit.dismiss()
        }
      : undefined,
    { onSendFailed: exit?.cancel, composer },
  )
  const { stagedCount, takeAnswers, answeringForMessage } = answering
  const sendScope = useSendScope(composer, { stagedCount, takeAnswers })

  const running = thread?.runtime === "running" || thread?.runtime === "spawning"
  const lastAgentIdx = useMemo(() => lastAssistantIndex(messages), [messages])
  // While the thread runs, every fence settles, except the last rest's while the work it named still runs
  // (lib/fenceBlocks liveRestIndex): spared as the held handoff is, its card stays where it was, the same
  // card with no Snooze, and a fence the running turn writes stays settled until that turn rests.
  const children = useChildThreads(thread?.id ?? "")
  const liveRestIdx = useMemo(() => (running ? liveRestIndex(messages, thread, children) : -1), [running, messages, thread, children])
  const awaitingCut = running ? messages.length : lastAgentIdx
  // A handoff the board is holding the thread in the queue for stays drawn above the quiet park that
  // could not take it back (lib/fenceBlocks heldHandoffIndex); every other fence before the cut settles.
  const heldIdx = useMemo(() => (thread?.heldHandoff ? heldHandoffIndex(messages, awaitingCut) : -1), [thread?.heldHandoff, messages, awaitingCut])
  // THE RESTING CARD STATES A FENCE ONLY WHILE IT TAKES THE SLOT (lib/restatedFences restOf): the ladder's
  // own answer, so under a snooze, a fault or a frozen ask every fence keeps a card of its own.
  const rest = useMemo(() => restOf(thread, running), [thread, running])
  const restingShown = rest.cardWins
  const doneIdx = useMemo(() => (running ? -1 : restingDoneIndex(messages, lastAgentIdx, lastHumanTurnIndex(messages))), [running, messages, lastAgentIdx])
  const fencesLive = questionFencesLive(thread?.spawnedAt)
  const closedSpecs = useClosedQuestionSpecs(thread)
  // Two values go to EVERY message whole; the rest are maps a message reads its own entry of.
  const fenceQuestions = useSameWhileEqual(useFenceQuestions(fencesLive, openQuestions, settledQuestions, thread, closedSpecs), sameItems)
  // One kept-sign-off reading shared with collapsing (lib/stretchFolds keptSignOffIndices), honoring both
  // `closedOnly` and `doneTurnStart` so placement, question dedup, and steps dedup never disagree with folds.
  const closedOnly = useMemo(
    () => (fenceQuestions ? (i: number) => namesOnlyClosedQuestions(messages[i], fenceQuestions) : undefined),
    [messages, fenceQuestions],
  )
  const keptSignOffs = useMemo(() => keptSignOffIndices(messages, closedOnly), [messages, closedOnly])
  // One card for one wait: a re-rest on the same title with no words of its own carries the sign-off's body
  // down into the resting card, and the sign-off joins the fences the card restates (lib/restatedFences).
  const { restated, handoff: restingHandoff } = useMemo(
    () => restingStatement(messages, awaitingCut, rest.fence, rest.cardWins, keptSignOffs),
    [messages, awaitingCut, rest.fence, rest.cardWins, keptSignOffs],
  )
  const shadowedByMessage = useShared(useMemo(() => registeredStandingAt(messages, openQuestions), [messages, openQuestions]), shareLists)
  const placedNow = useMemo(() => placeQuestions(messages, openQuestions, { keptSignOffs }), [messages, openQuestions, keptSignOffs])
  const placed = useShared(placedNow.placed, shareLists)
  const placement = useMemo(() => ({ ...placedNow, placed }), [placedNow, placed])
  const settledNow = useMemo(() => settledQuestionPositions(messages, settledQuestions, { closedOnly }), [messages, settledQuestions, closedOnly])
  const settledPlaced = useShared(settledNow.placed, shareLists)
  const settledPlacement = useMemo(() => ({ ...settledNow, placed: settledPlaced }), [settledNow, settledPlaced])
  const suppressedQuestionIds = useShared(
    useMemo(() => suppressedQuestionIdsByMessage(messages, fenceQuestions, { keptSignOffs }), [messages, fenceQuestions, keptSignOffs]),
    (prev, next) => shareMap(prev, next, (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((x) => b.has(x))),
  )
  const paired = useShared(useMemo(() => pairAllAnswers(messages), [messages]), replaceEqualDeep)
  const stepsDone = useShared(useMemo(() => stepsDoneReplies(messages), [messages]), shareStepsDone)
  // Held while equal: a fork's messages are rebuilt on every board delta to it (withForkDividers), and the
  // question stack at the tail compares this by identity (RegisteredQuestionStack).
  const inFlightAnswers = useShared(useMemo(() => unrenderedAnswers(messages, thread?.answersInFlight), [messages, thread?.answersInFlight]), replaceEqualDeep)
  const opsThread = useOpsHeldForTranscript(thread, messages)
  const run = useMemo(() => queuedRunOf(messages), [messages])
  const queuedRun = useMemo<QueuedRun>(() => ({ held: run.held, steered: run.steered }), [run.held, run.steered])
  const comments = useTranscriptCommentsController(slug, messages)
  const questionNav = useQuestionNavController(messages, openQuestions, placement, source.windowStart)
  // The meaning each message was last handed, by the message object (MessageMeaning). Read and written
  // while the rows render, as useShared does: what it hands back always equals what the model says now.
  const meanings = useRef(new WeakMap<ChatMessage, MessageMeaning>())
  const transcript = useMemo<ThreadTranscript>(() => {
    const hidesAwaiting = (index: number) => [awaitingCut >= 0 && index < awaitingCut && index !== heldIdx && index !== liveRestIdx, (index === lastAgentIdx && restingShown) || restated.has(index)] as const
    const meaningOf = (m: ChatMessage, index: number): MessageMeaning => {
      const [staleAwaiting, restingCardShown] = hidesAwaiting(index)
      const next = {
        m,
        answering: fencesLive ? answeringForMessage(m) : undefined,
        paired: paired[index],
        staleAwaiting,
        restingCardShown,
        doneLive: index === doneIdx,
        stepsDone: stepsDone.get(index),
        shadowedBy: shadowedByMessage.get(index),
        placed: placement.placed.get(index),
        settledPlaced: settledPlacement.placed.get(index),
        suppressedQuestionIds: suppressedQuestionIds.get(index),
        fenceQuestions,
      }
      const held = meanings.current.get(m)
      if (held && sameMeaning(held, next)) return held
      const made = next as MessageMeaning
      meanings.current.set(m, made)
      return made
    }
    return {
      thread,
      messages,
      running,
      lastAgentIdx,
      awaitingCut,
      heldIdx,
      liveRestIdx,
      restingShown,
      restated,
      restingHandoff,
      hidesAwaiting,
      meaningOf,
      doneIdx,
      stepsDone,
      openQuestions,
      fencesLive,
      fenceQuestions,
      shadowedByMessage,
      placement,
      settledPlacement,
      suppressedQuestionIds,
      paired,
      inFlightAnswers,
      answeringForMessage,
      opsThread,
    }
  }, [thread, messages, running, lastAgentIdx, awaitingCut, heldIdx, liveRestIdx, restingShown, restated, restingHandoff, doneIdx, stepsDone, openQuestions, fencesLive, fenceQuestions, shadowedByMessage, placement, settledPlacement, suppressedQuestionIds, paired, inFlightAnswers, answeringForMessage, opsThread])

  // The surface is the zone and its prompt box the intake (lib/fileDrop). Files given while no box is
  // mounted wait on the handle.
  const intake = useFileIntakeHandle()
  const drop = useFileDropZone((files) => intake.give(files))
  const box = useMemo<ThreadSurfaceBox>(() => ({ fileDrop: { over: drop.over, intake } }), [drop.over, intake])
  const dismiss = exit?.dismiss
  const cancel = exit?.cancel
  // Stable while the two callbacks are, so the fence buttons reading it do not re-render every frame.
  const sent = exit?.sent
  const stableExit = useMemo<SurfaceExit | null>(() => (dismiss && cancel ? { dismiss, cancel, sent } : null), [dismiss, cancel, sent])
  return { slug, answering, transcript, promptBoxSends, fileOver: drop.over, queuedRun, comments, questionNav, exit: stableExit, sendScope, zone: drop.handlers, box }
}

/** The surface's root element, inside everything the shell provides. Every other prop is the root
 *  `<div>`'s own; the drag handlers are the shell's. */
export function ThreadSurface({
  surface,
  children,
  ...root
}: {
  surface: ThreadSurfaceState
} & Omit<ComponentPropsWithRef<"div">, "onDragOver" | "onDragLeave" | "onDrop">): ReactElement {
  // Inside a page that is this thread's alone, the PAGE is the zone (ThreadPageZone): the handlers go
  // up to it, and this root binds none. Handed over after every render, since they close over it.
  const pageZone = useThreadPageZone()
  // ⌘⏎ for Send now, after whatever the surface itself does with the key.
  const sendNowKey = useSendNowKey(surface.slug, surface.queuedRun)
  const zone = surface.zone
  // The comment layer reads the surface's own element: the selection it takes a comment on, and the
  // passages it paints, are this surface's and no other's.
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  // Set by the phone bar while it carries the resting card's Snooze (RestSnoozeInBarContext).
  const [snoozeInBar, setSnoozeInBar] = useState(false)
  const restSnooze = useMemo<RestSnoozeInBar>(() => ({ carried: snoozeInBar, setCarried: setSnoozeInBar }), [snoozeInBar])
  const forwarded = root.ref
  const ref = useCallback((node: HTMLDivElement | null) => {
    setElement(node)
    if (typeof forwarded === "function") forwarded(node)
    else if (forwarded) forwarded.current = node
  }, [forwarded])
  useEffect(() => {
    if (!pageZone) return
    pageZone.current = zone
    return () => {
      if (pageZone.current === zone) pageZone.current = null
    }
  })
  return (
    <ThreadSlugContext.Provider value={surface.slug}>
      {/* OUTSIDE the answering provider, whose send reads it. */}
      <QueueDismissContext.Provider value={surface.exit}>
        <SendScopeContext.Provider value={surface.sendScope}>
        <ComposerSendContext.Provider value={surface.sendScope.composer}>
          <RegisteredAnsweringProvider thread={surface.transcript.thread}>
            <ThreadTranscriptContext.Provider value={surface.transcript}>
              <QueuedRunContext.Provider value={surface.queuedRun}>
                <RestSnoozeInBarContext.Provider value={restSnooze}>
                <ThreadSurfaceBoxContext.Provider value={surface.box}>
                  <TranscriptCommentsProvider value={surface.comments}>
                    <QuestionNavProvider value={surface.questionNav}>
                      <div {...root} {...(pageZone ? null : zone)} data-thread-surface={surface.slug} ref={ref} onKeyDown={(e) => { root.onKeyDown?.(e); sendNowKey(e) }}>
                        {children}
                        <TranscriptCommentLayer root={element} />
                      </div>
                    </QuestionNavProvider>
                  </TranscriptCommentsProvider>
                </ThreadSurfaceBoxContext.Provider>
                </RestSnoozeInBarContext.Provider>
              </QueuedRunContext.Provider>
            </ThreadTranscriptContext.Provider>
          </RegisteredAnsweringProvider>
        </ComposerSendContext.Provider>
        </SendScopeContext.Provider>
      </QueueDismissContext.Provider>
    </ThreadSlugContext.Provider>
  )
}
