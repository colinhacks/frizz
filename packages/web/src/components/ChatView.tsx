import { createContext, Fragment, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentPropsWithoutRef, type CSSProperties, type Dispatch, type SetStateAction, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type SyntheticEvent } from "react"
import { SheetPresence } from "../lib/sheetMotion.tsx"
import { createPortal } from "react-dom"
import { subscribe, useSnapshot } from "valtio"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual"
import { AlarmClock, AlertTriangle, ArrowDown, ArrowUp, Bot, Check, ChevronRight, FileText, Globe, HelpCircle, Hourglass, KeyRound, ListChecks, Loader2, Radar, TerminalSquare, WifiOff, type LucideIcon } from "lucide-react"
import { awaitingFenceTitle, displayTitle, githubReadingStale, readSignOffSteps, RETRY_FOLLOW_UP, runAt, sentByAnotherAgent, stepsReportOf } from "@frizz/shared"
import type { AskQuestion, AwaitingHint, BgShellView, PendingAsk, ProviderError, RegisteredQuestionView, SignOffStep, SubAgentView, ThreadView as ThreadViewData, TranscriptEdit, TranscriptMessage, TranscriptTodo, TranscriptToolCall } from "@frizz/shared"
import { store, threadBySlug, pushDrawer, pushSubAgentDrawer, pushBackgroundShellDrawer, showToast } from "../store.ts"
import { useBackgroundShellLines, usePendingInteractions, useProjectDir, useThreadSnapshot, useTranscript, type ChatMessage, type TranscriptData } from "../hooks.ts"
import { rpc } from "../api/rpc.ts"
import { stripFrontmatter } from "../lib/markdown.ts"
import { useMarkdownHtml, useInlineMarkdownHtml, useProseLength } from "../lib/useMarkdown.ts"
import { splitComposerValue, splitProseAttachments } from "../lib/imagePaths.ts"
import { localImageUrl } from "../lib/markdownTargets.ts"
import { useFramedPictureWidth } from "../lib/pictureWidth.ts"
import { useProjectScope } from "../lib/projectScope.tsx"
import { basename } from "../lib/paths.ts"
import { apiBase, projectApiBase } from "../lib/base-path.ts"
import { splitThreadKey } from "../lib/threadKey.ts"
import { DiffBlock, PathLink } from "./DiffBlock.tsx"
import { LinkedHtml } from "./LinkedHtml.tsx"
import { CodeBody } from "./CodeBody.tsx"
import { LiveDot } from "./LiveDot.tsx"
import { resolveFileLanguage } from "../lib/syntaxHighlight.ts"
import { TodoBlock } from "./TodoBlock.tsx"
import { followUpParentsIn, splitMessageQuestions, parseQuestionBlock, type QuestionKind, type BlockAnswer, type MessageAnswering } from "../lib/questionBlocks.ts"
import { awaitingDisplay, splitFenceBlocks, type FenceKind } from "../lib/fenceBlocks.ts"
import { showsRegisteredDoneCard } from "../lib/registeredDone.ts"
import { useRegisteredDoneBody } from "../lib/registeredDoneBody.ts"
import { RestedCard, showsRestedCard } from "./RestedCard.tsx"
import { ProviderErrorCard, providerErrorVisible } from "./ProviderErrorCard.tsx"
import { providerNameFor } from "./providerMark.ts"
import { answersNote, isAnswersMessage, parseAnswersCard, userSendShown, type PairedAnswer } from "../lib/answersMessage.ts"
import { questionsByAnchor } from "../lib/questionAnchor.ts"
import { fenceStandsFor, namesOnlyClosedQuestions, placedFrom, placedRestEnds, resolveQuestionName } from "../lib/questionShadow.ts"
import { previousUserBoundary } from "../lib/transcriptPagination.ts"
import { FrizzWake } from "./FrizzWake.tsx"
import { LinkifiedText } from "./LinkifiedText.tsx"
import { parseSentContext, splitProseByTokens, tokenLabel, type SentContextItem } from "../lib/composerContext.ts"
import { parseSentComments } from "../lib/transcriptComments.ts"
import { DiffCommentScope, EditsCommentScope, SentCommentsList, useOpensForDiffComments } from "./TranscriptComments.tsx"
import { AnswersCard } from "./AnswersCard.tsx"
import { StepsReportCard } from "./AwaitingSteps.tsx"
import { DividerHint, DividerQuotedTitle, WAKE_DIVIDER_WIDE_ONLY, WakeDivider } from "./WakeDivider.tsx"
import { usePromptBoxSends } from "../lib/sendScope.tsx"
import { QueueDismissContext, QueuedRunContext, ThreadSlugContext, TranscriptOverlayContext, TranscriptStaticGrowthContext, type SurfaceExit } from "../lib/threadContexts.ts"
import { lastAssistantIndex } from "../lib/lastAssistant.ts"
import { sameItems, useSameWhileEqual, useShared } from "../lib/sameWhileEqual.ts"
import { sameContent } from "../lib/transcript-sync.ts"
import { ThreadSurface, useSurfaceRunning, useThreadMessages, useThreadSurface, useThreadTranscript, type MessageMeaning, type ThreadTranscript } from "./ThreadSurface.tsx"
import { useIsMobile } from "../lib/mobile.ts"
import { MobileAnswerSheet } from "./MobileAnswerSheet.tsx"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { questionNeedsMachine } from "../lib/registeredQuestion.ts"
import { PhoneAnswerBar, PhoneQuestionsContext, type PhoneQuestions } from "./PhoneQuestionCards.tsx"
import { PhoneApprovalBar, PhoneApprovalSheet } from "./PhoneApprovals.tsx"
import { PhoneApprovalsContext, phoneApprovalForBar, phoneApprovalRecords, type PhoneApprovals } from "../lib/phoneApprovals.ts"
import { RegisteredAnswerSheet } from "./RegisteredAnswerSheet.tsx"
import { sendEagerFollowUp } from "../lib/eagerComposerSubmission.ts"
import { limitPauseLabel, limitResumeWhen, networkBlockLabel, networkResumeWhen } from "../lib/stopReason.ts"
import { dayAndTime, messageStamp, restGapAt } from "../lib/messageTime.ts"
import { useUnqueueFollowUp, useUnqueueSupported } from "../lib/unqueueFollowUp.ts"
import { useFailedDeliveryActions } from "../lib/failedDelivery.ts"
import { pressSendNow, sendNowStep, useDeliverQueuedNowSupported, useSendNowPending, useThreadCanSteer } from "../lib/deliverQueuedNow.ts"
import { isTouchPrimary, useTouchPrimary } from "../lib/touch.ts"
import { QueuedMessageSheet } from "./QueuedMessageSheet.tsx"
import { Fold } from "./ui/Fold.tsx"
import { PresenceFrame } from "./ui/PresenceFrame.tsx"
import { usePresence } from "../lib/presence.ts"
import { ContinuationLine } from "./ContinuationLine.tsx"
import { SessionMessageLine } from "./SessionMessageLine.tsx"
import { lastHumanTurnIndex, messagePresentationText } from "../lib/messagePresentation.ts"
import { foldCounts, stretchFoldRanges, type FoldRange } from "../lib/stretchFolds.ts"
import { SIGN_OFF_CHAT_FOLD, signOffChat } from "../lib/signOffFile.ts"
import { readSignOffPlace, signOffDrift, type SignOffPlace } from "../lib/signOffPlace.ts"
import { ChatFoldLine, SignOffRule, SignOffSaveLine, SignOffSteps } from "./SignOffRows.tsx"
import { FoldGlyph } from "./FoldGlyph.tsx"
import { leadOffset, turnChanges, turnFileCards, type TurnChanges } from "../lib/turnChanges.ts"
import { DIFF_COPY_ATTR } from "../lib/transcriptComments.ts"
import { showsPicture } from "../lib/messagePictures.ts"
import { landingOffset, landingRows, opensAtRest } from "../lib/openLanding.ts"
import { inQueuedTail, withRestReplyInline } from "../lib/restReply.ts"
import { steeredSinceRest, useSteeredAt, useTurnHeldForTranscript } from "../lib/steering.ts"
import type { StepsReply } from "../lib/stepsAnswer.ts"
import { snoozePresetInstant, formatSnoozeWake } from "../lib/snooze.ts"
import { noteGithubRefs } from "../lib/githubHovercards.ts"
import { ICON_LABEL_NUDGE } from "../lib/iconAlign.ts"
import { prefs } from "../lib/prefs.ts"
import { getThemeSnapshot, subscribeTheme } from "../lib/theme.ts"
import { getThemePresetSnapshot, subscribeThemePreset } from "../lib/themePreset.ts"
import { isVisualizationThemeAck, visualizationThemeMessage } from "../lib/visualizationThemeProtocol.ts"
import { canAdoptThread } from "../lib/adoption.ts"
import { emptyTranscriptState } from "../lib/emptyTranscript.ts"
import { useDispatchedPrompt, withDispatchedPrompt } from "../lib/dispatchedPrompt.ts"
import { ExpiredTranscript } from "./ExpiredTranscript.tsx"
import { THREAD_HEADER_CLASS, THREAD_HEADER_CONTROLS_CLASS, THREAD_HEADER_TITLE_CLASS } from "../lib/threadHeaderLayout.ts"
import { SheetClose } from "./ui/SheetHeader.tsx"
import { ThreadActionBar } from "./ThreadActionBar.tsx"
import { QueueOpsSummary } from "./QueueOpsSummary.tsx"
import { useQuestionNav } from "./OpenQuestionsCount.tsx"
import { questionCardScrollTop } from "../lib/openQuestionNav.ts"
import type { QueueOpsKind } from "../lib/queueOpsCounts.ts"
import type { PhoneBarApi } from "./Composer.tsx"
import { SHELL_WATCHED_NOTE, shellWatched, threadOps } from "../lib/threadOps.ts"
import { MobileThreadHeader } from "./MobileThreadHeader.tsx"
import { HeaderActions } from "./HeaderActions.tsx"
import { ForkDivider } from "./ForkDivider.tsx"
import { forkDividerOf } from "../lib/forkDividers.ts"
import { ThreadLifecycleActions, StateButton } from "./ThreadLifecycle.tsx"
import { ThreadHeaderFacts } from "./ThreadHeaderFacts.tsx"
import { ThreadTitle } from "./ThreadTitle.tsx"
import { threadLifecycleAvailability } from "../lib/threadLifecycle.ts"
import { ToolDisclosureHeader } from "./ToolDisclosureHeader.ts"
import { shortenTarget, ToolPathText, ToolRowChevron } from "./ToolRow.tsx"
import { TOOL_ROW_LEAD, TOOL_ROW_TAIL, toolRailNode } from "../lib/toolRow.ts"
import { subAgentProfileCell } from "../lib/subAgentProfile.ts"
import { FOREGROUND_MARK_AFTER_MS, foregroundToolIsRunning, hasRunningToolIndicator, isPendingForegroundTool, liveBackgroundOperationState } from "../lib/operationIndicators.ts"
import { formatRuntimeElapsed, formatToolDuration } from "../lib/durationLabels.ts"
import { githubRefUrl } from "../lib/githubRef.ts"
import { runCounterDanger, runCounterLabel, runRefUrl, runStatusLine, runWatchName } from "../lib/runWatch.ts"
import { useNowMs } from "../lib/liveClock.ts"
import { CHILD_OPEN_TITLE, CHILD_RESTED_DOT_CLASS, CHILD_RESTED_TITLE, CHILD_STALE_DOT_CLASS, CHILD_STALE_SHELL_TITLE, CHILD_STALE_TITLE, checksCounterLabel, childOpSubtree, issueCounterLabel, monitorEventsLabel, shellLinesLabel, visibleChildOps, type TranscriptShellRecord } from "../lib/childOps.ts"
import { useChildOpDismisser } from "../lib/dismissChildOp.ts"
import { heldCallback, heldKey, useHeldCallback } from "../lib/heldCallback.ts"
import { useAnswering, useHeldQuestions } from "../lib/heldQuestions.ts"
import { agentCompletionCall, subAgentCompletionOutcome } from "../lib/subAgentCompletion.ts"
import { agentReading } from "../lib/agentReading.ts"
import { awaitingProseBlock, carriesOwedSteps } from "../lib/awaitingPresentation.ts"
import { ChildOpRow } from "./ChildOpRow.tsx"
import { ThreadLinks } from "./ThreadLinks.tsx"
import { TRANSCRIPT_META_LABEL_CLASS, transcriptMetaChevronClass } from "../lib/transcriptMetaLabels.ts"
import { InteractionStack } from "./InteractionCards.tsx"
import { flashQuestionCard } from "../lib/questionFlash.ts"
import { answeredRow, ClosedQuestionCard, InvalidQuestionFence, RefusedQuestionCard, RefusedQuestionReference, RegisteredQuestionCard, RegisteredQuestionStack, SettledQuestionCard, SettledQuestionStack, UnregisteredQuestionCard, type FenceQuestionRow, type SettledQuestion } from "./RegisteredQuestionCards.tsx"
// The shared card chrome and THE question card both live in their own modules now, so every
// surface can render them without importing the thread view. QuestionBlockCard in particular is
// shared with the native-AskUserQuestion path, which reaches it through InteractionCards.tsx —
// a file THIS one imports, so the card could not have stayed here without a module cycle.
import { BLOCK_RADIUS, CARD_ACTION_EXPLAINER, CARD_ACTION_RADIUS, CARD_BODY, CARD_LINK, CARD_PRIMARY_ACTION, CARD_PRIMARY_BUTTON, CardActions, CardContent, CardHead, TranscriptCard, WRAP_ANYWHERE } from "./TranscriptCard.tsx"
import { QuestionBlockCard } from "./QuestionBlockCard.tsx"
import { settledAskView } from "../lib/interactionQuestion.ts"
// ONE frame for every image the chat renders — border, inset mat, centered picture. See its module
// header for why it spans the message width rather than shrink-wrapping each picture.
import { FRAMED_IMAGE, IMAGE_FRAME_MAT, ImageFrame, PICTURE_PENDING } from "./ImageFrame.tsx"
import { framedImageProps, knownImageSize, learnLoadedImageSize } from "../lib/imageSizes.ts"
import { usePictureWait } from "../lib/picturePending.ts"
// The resting card (see its module header for the actions each surface hands it).
import { AwaitingBackgroundCard, AwaitingWaitTable, issueStatusLine, watchStatusLine } from "./AwaitingBackgroundCard.tsx"
import { SnoozeCard } from "./SnoozeCard.tsx"
import { frozenPendingAsk } from "../lib/operatorBlock.ts"
import { restingCardWins, runtimeStatusRung, type RuntimeStatusRung, type RuntimeStatusState } from "./runtimeStatusRung.ts"
// Re-exported from their new homes so existing importers (the fixtures) keep one import path while
// the definitions live where both question producers can reach them.
export { CARD_BODY, CARD_PRIMARY_BUTTON, CardActions, TranscriptCard } from "./TranscriptCard.tsx"
export { QuestionBlockCard } from "./QuestionBlockCard.tsx"
import { SignInModal } from "./SignInModal.tsx"
import { PROVIDER_LABEL } from "../lib/signIn.ts"
import { takeFullscreenEnterAnchor, type FullscreenAnchorCandidate } from "../lib/fullscreenHandoff.ts"
import {
  rememberedAnchor,
  rememberedTranscriptOpenFolds,
  rememberTranscriptScroll,
  resolveRememberedTranscriptScroll,
  transcriptLandingEpoch,
} from "../lib/transcriptScrollMemory.ts"
import { fetchEarlierPage } from "../lib/loadEarlier.ts"
import { flashMessageRow, settleMessageJump, useMessageJump } from "../lib/messageJump.ts"
import { TRANSCRIPT_TOP_EVENT } from "../lib/transcriptTop.ts"
import { applyHeldCorrectionsUnlessReaderScrolls, isIOSWebKit } from "../lib/iosWebKit.ts"
import { markSmoothScroll, smoothScrollInFlight } from "../lib/smoothScroll.ts"
import { buildVirtualTranscriptMessageRows, earlierLoadGate, initialTranscriptOffset, NO_READER_SCROLL, nextReaderScroll, nextTailFollow, readerMovement, TAIL_FOLLOW_PX, tailFollowBand, tailHold, type ReaderScroll, type VirtualTranscriptMessageRow } from "../lib/virtualTranscript.ts"
import { withoutRedundantRestDividers } from "../lib/restDividers.ts"
import { coalesceToolActivityMessages, editedFileCount, historicalToolActivityMessages, isPictureTool, isSettledAsk, isToolActivityException, liveRuntimeStartedAt, liveToolActivityRun, liveToolActivityTail, settledToolActivityLabel, thinkingToolActivityLabel, toolActivityLabel, type ListedLive, type ToolActivityMessage } from "../lib/toolActivity.ts"
import { CodexDirectiveCard } from "./CodexRichOutput.tsx"
import { TranscriptDiagram } from "./TranscriptDiagram.tsx"
import { LightboxGallery } from "./Lightbox.tsx"
import { lightboxEntryForPath } from "../lib/lightbox.ts"
import { TranscriptSkeleton } from "./ThreadSkeleton.tsx"
import { ShimmerText } from "./ShimmerText.tsx"
import { HUMAN_RUN_STEP, META_CARD_STEP, PICTURE_STEP, STEP, USER_TAIL_EXTRA, VSpace } from "./rhythm.tsx"

// Answer types moved to lib/questionBlocks.ts (shared by the thread view and the answering
// controller). Re-exported here so existing importers keep working.
export type { BlockAnswer, MessageAnswering }

// ThreadSlugContext and QueueDismissContext are the thread surface's (components/ThreadSurface.tsx
// provides both). Re-exported here so existing importers keep working.
export { ThreadSlugContext, QueueDismissContext }

// The slug a rendered SUB-AGENT REFERENCE resolves its drill-in against, for message trees that are
// NOT the thread's own transcript. Only the sub-agent drawer sets it (with the PARENT thread's slug),
// so an Agent card or completion divider nested inside a child's transcript is still a live link
// instead of dead text.
//
// Deliberately SEPARATE from ThreadSlugContext rather than reusing it: that context also authorizes
// whole-thread lifecycle actions (FenceCard's Mark-as-done / park buttons resolve their thread from
// it). Handing the sub-agent drawer the parent's ThreadSlugContext would have put a button on a
// ```done fence inside a CHILD's transcript that archives the PARENT thread. Drill-in is a read; the
// fence buttons are writes, and only the thread's own surfaces may offer them.
export const ChildDrillSlugContext = createContext<string | null>(null)

// The slug to resolve a sub-agent id against, from either surface. ThreadSlugContext wins: on a thread
// or queue surface it is both the drill root and the live-lookup root.
function useChildDrillSlug(): string | null {
  const threadSlug = useContext(ThreadSlugContext)
  const drillSlug = useContext(ChildDrillSlugContext)
  return threadSlug ?? drillSlug
}

// The default thread surface: the session transcript (parsed server-side from the JSONL) rendered
// as a conversation — assistant prose as markdown, tool calls as compact one-liners, a spinner
// while the turn is in flight. The raw terminal is the ⌘T power-user toggle.
//
// LAYOUT: the whole thing is ONE scroll container (the work column itself scrolls) — the chat has NO
// inner overflow region. Content flows at its natural height; the header STICKS to the top and the
// composer STICKS to the bottom (both opaque, so content scrolls cleanly under/over them and replying
// never means scrolling to the end). The scrollbar is hidden. Auto-scroll drives THIS container.
// A thread's full view — the shared composition used BOTH by the main workpane (App, terminal driven by
// the focus machine) and the Open-thread side drawer (ThreadSheet, terminal driven by its own local
// state). Chat is a single scroll column (sticky header + composer); terminal is a fixed-box pane.
// ONE SURFACE. There was a Chat|Doc toggle here until 2026-08-06, where Doc rendered the thread's
// canonical `scratch.md`. That document is gone (see dispatch.ts), and a tab strip whose only job was
// to reach it is a control that now points at nothing — so the toggle, the Radix tab shell it needed,
// and the per-thread persisted tab preference all go with it. The thread is its conversation.
//
// ON A PHONE (below 700px: the drawer, and the thread's own page, which passes `onClose` there) the chrome
// is the phone's own (mockup v2 §2): a 56px MobileThreadHeader in place of the two-row header and its icon
// strip — Snooze, Goal, the context reading and Restart worker live in the header's ⋯ sheet, and the one
// lifecycle verb that matters at rest belongs to the bottom bar. A surface with no way to close (a fixture,
// the pane) keeps the desktop chrome. (Desktop had a lifecycle footer under the
// prompt box until 2026-10-05; its verbs and the context reading moved into ThreadHeader, and the Goal
// into the prompt box's rail.)
/** What the one-thread pane hands the thread view it hosts: where acting on the thread takes
 *  the human, whether the rail stands beside it (full screen or in the three columns, unless the human put
 *  it away), and whether the thread was in the queue when it was opened, which draws it as its card does. */
export interface ThreadPaneHooks {
  exit: SurfaceExit
  railBeside?: boolean
  queueWindow?: boolean
}

export function ThreadView({ slug, onStatusApplied, onClose, showReturnToQueue = false, pane }: { slug: string; onStatusApplied?: () => void; onClose?: () => void; showReturnToQueue?: boolean; pane?: ThreadPaneHooks }) {
  const thread = useThreadSnapshot(slug)
  const phone = useIsMobile() && onClose !== undefined
  // THE RAIL IS BESIDE THIS THREAD — the /full page's own column (`showReturnToQueue` is passed by
  // StandaloneThreadPage alone), at a width that draws its side pane. `splitFileViewer` is that width:
  // the page sets it off the same SPLIT_MIN_PX the `split:` variant shows the pane at. A thread opened
  // in a drawer over /full is not the rail's thread, so it keeps its own ops strip. The one-thread pane
  // says for itself (`pane.railBeside`), because it can put the rail away.
  const { splitFileViewer } = useSnapshot(store)
  // The header is handed to ChatView, which owns the thread's surface (ThreadSurface): the surface is
  // the whole thread, header included.
  return (
    <ChatView
      slug={slug}
      phone={phone}
      railBeside={(pane ? pane.railBeside === true : showReturnToQueue) && splitFileViewer}
      pane={pane}
      header={phone ? (
        <MobileThreadHeader slug={slug} onClose={onClose} />
      ) : (
        <ThreadHeader slug={slug} onStatusApplied={onStatusApplied} onClose={onClose} showReturnToQueue={showReturnToQueue} pane={pane} />
      )}
    />
  )
}

const TODO_ONLY = ["todo"] as const
const NO_OPEN_QUESTIONS: readonly RegisteredQuestionView[] = []

/** The line of live-op counts over the prompt box, reading its thread by slug so its surface can hold the
 *  element still across board deltas (ChatView `opsLine`); the counts follow the transcript's own copy of
 *  the thread inside a surface (QueueOpsSummary useSurfaceOpsThread). */
function SurfaceOpsSummary({ slug, transcriptShells, only }: { slug: string; transcriptShells: ComponentPropsWithoutRef<typeof QueueOpsSummary>["transcriptShells"]; only?: readonly QueueOpsKind[] }) {
  const thread = useThreadSnapshot(slug)
  return thread ? <QueueOpsSummary thread={thread} transcriptShells={transcriptShells} only={only} /> : null
}

/** The longest a revisit waits for the board's newer transcript before it opens on the copy it has. */
const TRANSCRIPT_CATCH_UP_MS = 1000

/** Whether `slug`'s transcript may mount: once it is not `behind` the board, or has waited
 *  TRANSCRIPT_CATCH_UP_MS, and from then on for as long as this view shows `slug`, so a later refetch
 *  (a window focus, the watchdog) never takes a mounted transcript down. */
function useCaughtUpTranscript(slug: string, behind: boolean): boolean {
  const [ready, setReady] = useState<string | null>(null)
  useEffect(() => {
    if (ready === slug) return
    if (!behind) return void setReady(slug)
    const timer = setTimeout(() => setReady(slug), TRANSCRIPT_CATCH_UP_MS)
    return () => clearTimeout(timer)
  }, [slug, behind, ready])
  return ready === slug || !behind
}

function ChatView({ slug, phone = false, railBeside = false, header, pane }: { slug: string; phone?: boolean; railBeside?: boolean; header: ReactNode; pane?: ThreadPaneHooks }) {
  const boardThread = useHeldQuestions(useThreadSnapshot(slug))
  // Freshness is centrally managed (transcript-live.ts keeps every observed transcript live); `poll`
  // only gates the SSE-fallback interval for a running thread.
  const q = useTranscript(slug, { poll: boardThread?.runtime === "running" || boardThread?.runtime === "spawning" })
  const queryClient = useQueryClient()
  const loadingEarlierRef = useRef(false)
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const [earlierError, setEarlierError] = useState<string | null>(null)
  // A THREAD THIS TAB JUST STARTED opens on the words that started it, with the Working row under them,
  // rather than on "Session starting…" until the session has written them (lib/dispatchedPrompt). Not over
  // a read that failed, which says so, nor past a first page: a thread with earlier pages landed its first
  // message long ago.
  const dispatched = useDispatchedPrompt(slug)
  const starting = q.isPending || boardThread?.runtime === "running" || boardThread?.runtime === "spawning"
  const dispatchedShown = q.isError || q.data?.hasEarlier === true ? undefined : dispatched
  // Raw server order — each message renders its `parts` in block order (fidelity). Memoized so
  // useLiveAnswering's `liveMsg` identity check compares objects from THIS same list.
  const liveMessages = useMemo(
    () => withDispatchedPrompt(q.data?.messages ?? [], dispatchedShown, starting),
    [q.data, dispatchedShown, starting],
  )
  // What this surface draws of it, built by the thread surface's one pipeline (ThreadSurface
  // useThreadMessages): the rest the board has not reached held back, the running background calls moved
  // to the line of counts, the registered questions that have arrived, the refused fences marked.
  const { messages, openQuestions, settledQuestions, transcriptShells } = useThreadMessages(boardThread, liveMessages)
  const [answerSheetOpen, setAnswerSheetOpen] = useState(false)
  // SheetPresence keeps the sheet on screen after a close, until its exit ends.
  const [answerSheetDrawn, setAnswerSheetDrawn] = useState(false)
  // The open sheet is every one of its questions being answered (lib/heldQuestions).
  useAnswering(answerSheetOpen && boardThread?.signOffFile !== undefined ? openQuestions : NO_OPEN_QUESTIONS)
  // The question a tap on its card opened the sheet at; the bar's Answer opens it where the human left off.
  const [answerSheetAt, setAnswerSheetAt] = useState<string | undefined>(undefined)
  // A QUEUED THREAD OPENS AS ITS CARD DOES (the one-thread pane, maintainer 2026-11-09): from the human's
  // most recent steer on, with what is above it one click away. Decided once, when the transcript lands,
  // and held by id for as long as the thread stays open, so a reply sent from here adds to what is on
  // screen rather than cutting the window at itself. Undefined until then; null is the whole transcript.
  const [windowStartId, setWindowStartId] = useState<string | null | undefined>(undefined)
  if (pane?.queueWindow && windowStartId === undefined && messages.length > 0) {
    const at = lastHumanTurnIndex(messages)
    setWindowStartId(at > 0 ? messages[at]?.sourceId ?? null : null)
  }
  // Trimmed off the head of a long thread's live window, the anchor is gone: show everything still held.
  // And a thread that keeps one sign-off has its own line over the chat (lib/signOffFile), so it is never cut here.
  const windowStart = windowStartId && !messages.some((m) => m.signOffFile !== undefined)
    ? Math.max(0, messages.findIndex((m) => m.sourceId === windowStartId))
    : 0
  // A read-and-answer session's page asks what it may answer. The rest stay in the list, saying where.
  const readAndAnswerHost = useReadAndAnswerHost()
  const sheetQuestions = useMemo(
    () => (readAndAnswerHost ? openQuestions.filter((q) => !questionNeedsMachine(q.spec)) : openQuestions),
    [readAndAnswerHost, openQuestions],
  )
  // ON A PHONE the registered cards are read-only and answering is a page of its own (PhoneQuestionCards,
  // RegisteredAnswerSheet), opened from the bottom bar's "Answer" or by a tap on a card it can answer. Null
  // off the phone page. A card is numbered by its place among the questions drawn.
  const phoneQuestions = useMemo<PhoneQuestions | null>(
    () => (phone
      ? {
          numberOf: (id) => openQuestions.findIndex((q) => q.id === id) + 1,
          open: sheetQuestions.length > 0
            ? (id) => {
                setAnswerSheetAt(sheetQuestions.some((q) => q.id === id) ? id : undefined)
                setAnswerSheetOpen(true)
              }
            : undefined,
        }
      : null),
    [phone, openQuestions, sheetQuestions],
  )
  const steerStamp = useSteeredAt()[slug]
  // The send that ends a rest draws where it will land, stamped with the instant this tab sent it — see
  // lib/restReply.
  const presentationMessages = useMemo(
    () => withRestReplyInline(messages, steerStamp === undefined ? undefined : new Date(steerStamp).toISOString()),
    [messages, steerStamp],
  )
  // Cut over presentationMessages, not messages: the coalesced entries below carry a messageIndex into
  // THIS list, and comparing the two index spaces is how a live fence gets marked settled.
  const lastAgentIdx = useMemo(() => lastAssistantIndex(presentationMessages), [presentationMessages])
  // A SEND ENDS THE REST IN THE RENDER THAT DRAWS ITS GHOST BUBBLE — not seconds later, when the board
  // reports the turn (lib/steering.ts steeredSinceRest). Everything below reads this thread, so the
  // resting card, the awaiting fence and the sign-off rung all give way to Working… in that same render.
  const steered = useMemo(
    () => steeredSinceRest(boardThread, presentationMessages, lastAgentIdx, steerStamp),
    [boardThread, presentationMessages, lastAgentIdx, steerStamp],
  )
  // …and at the turn's other end, a rest the board reports before the transcript carries the reply leaves
  // the turn on screen until it does, so the Working row and the reply trade places in one render
  // (lib/steering.ts useTurnHeldForTranscript).
  const thread = useTurnHeldForTranscript(steered, presentationMessages)
  const running = thread?.runtime === "running" || thread?.runtime === "spawning"
  // ON A PHONE AN APPROVAL IS ANSWERED FROM THE BOTTOM BAR (lib/phoneApprovals): the bar answers the oldest
  // waiting request, a tap on a card or the bar's ⌃ opens a sheet of every choice, and the cards drop their
  // buttons. The list is the one InteractionStack reads (the same query key), and all of it is the siblings
  // that decide whether a response releases the turn. A read-and-answer session cannot answer one at all, so
  // its cards keep saying where to.
  const pendingInteractions = usePendingInteractions(phone ? thread : undefined).data?.interactions
  const phoneApprovalList = useMemo(
    () => (phone && !readAndAnswerHost ? phoneApprovalRecords(pendingInteractions ?? []) : []),
    [phone, readAndAnswerHost, pendingInteractions],
  )
  const barApproval = phoneApprovalForBar(phoneApprovalList)
  const [approvalSheetId, setApprovalSheetId] = useState<string | undefined>(undefined)
  const phoneApprovals = useMemo<PhoneApprovals | null>(
    () => (phoneApprovalList.length > 0
      ? {
          positionOf: (id) => {
            const index = phoneApprovalList.findIndex((record) => record.id === id)
            return index === -1 ? undefined : { index: index + 1, count: phoneApprovalList.length }
          },
          open: setApprovalSheetId,
        }
      : null),
    [phoneApprovalList],
  )
  // WHAT THE SURFACE HANDS ITS PROMPT BOX IS HELD STILL. The box is memoized (ThreadComposerBox), and this
  // component re-renders on every board delta to the thread, several a second while it runs; a fresh
  // element or function here each time re-rendered the box and its whole footer on every one, 58 times in
  // 13s on a phone with nobody typing (2026-12-18). The line of counts reads its thread itself
  // (SurfaceOpsSummary), and the bar's third state is made again only when what it draws changes.
  const hasThread = thread !== undefined
  const opsOnly = railBeside ? TODO_ONLY : undefined
  const opsLine = useMemo(
    () => (phone || !hasThread ? undefined : <SurfaceOpsSummary slug={slug} transcriptShells={transcriptShells} only={opsOnly} />),
    [phone, hasThread, slug, transcriptShells, opsOnly],
  )
  const answersInSheet = sheetQuestions.length > 0
  const phoneBarOverride = useMemo<((api: PhoneBarApi) => ReactNode) | undefined>(
    () => (phone && barApproval
      ? (api) => <PhoneApprovalBar key={barApproval.id} record={barApproval} siblings={pendingInteractions ?? []} position={phoneApprovals?.positionOf(barApproval.id)} onMore={() => setApprovalSheetId(barApproval.id)} onReply={api.editReply} />
      : phone && answersInSheet
      ? (api) => <PhoneAnswerBar questions={sheetQuestions} onAnswer={() => { setAnswerSheetAt(undefined); setAnswerSheetOpen(true) }} onReply={readAndAnswerHost ? undefined : api.editReply} caret={api.caret} />
      : undefined),
    [phone, barApproval, pendingInteractions, phoneApprovals, answersInSheet, sheetQuestions, readAndAnswerHost],
  )
  // …and the Working line's clock starts at that send. Until the turn lands, the newest landed message
  // is the rest's own, which would caption the fresh run with the hours since the agent last spoke.
  const steerSince = steered !== boardThread ? steered?.lastUserAt : undefined
  // THE SURFACE (ThreadSurface) owns everything that is the thread's rather than this layout's: the
  // fenced-question controller, the send scope, the drop zone, every context the transcript reads, and
  // what each message MEANS (surface.transcript) — which fence is settled, which registered question a
  // message carries, which answers it pairs with. This component decides only how the drawer and the
  // full-screen page lay those out. `messages` and `presentationMessages` share their indices, so the
  // model's answers address the rows below directly.
  const surface = useThreadSurface({ slug, thread, messages, openQuestions, settledQuestions, windowStart }, pane ? { exit: pane.exit } : undefined)
  const { inFlightAnswers } = surface.transcript
  // Question-block interactivity in the thread view: EVERY ask stays answerable, wherever it sits —
  // scroll back to a question a sub-agent return / the agent's own continuation buried and answer it in
  // place. The surface's controller wires each ask's chips AND its own bottom Send button (scoped to just
  // that message's blocks).
  // THE PROMPT BOX SENDS THEM (lib/sendScope): with the thread's prompt box mounted under this
  // transcript, Enter in a block is that box's send, and no message draws a Send answers of its own.
  // (The SSE-mode lastActivityAt refetch effect that lived here moved into transcript-live.ts: the
  // manager applies the same activity-edge pull to EVERY observed transcript that the push channel
  // doesn't cover, so no surface has to wire its own.)

  // The drawer transcript is the only scrolling region. The composer, selectors, and running
  // operation rows are siblings, so a long draft cannot push any footer control under a boundary.
  const transcriptRef = useRef<HTMLDivElement>(null)
  // The "Jump to latest" affordance floats in the OUTER frame — a sibling of the scroller, not a
  // child of it — so it is genuinely stationary while the transcript scrolls underneath. Held as
  // state (not a ref) so the portal renders as soon as the node mounts.
  const [jumpOverlay, setJumpOverlay] = useState<HTMLDivElement | null>(null)
  const count = liveMessages.length
  // A REVISIT LANDS ON THE TRANSCRIPT THE BOARD DESCRIBES, not the copy the tab cached. A transcript no
  // surface shows is not kept live (api/transcript-live.ts), so coming back to a thread that moved while the
  // reader was away paints the old copy while the board's newer one is read (hooks.ts transcriptStaleTime),
  // and a thread at rest decides where it opens once, on the first copy it has (lib/openLanding, lib/
  // transcriptScrollMemory). On the old copy, a message typed in another tab opened on the steer before it,
  // and what arrived under a reader who left on the tail was not there to open on. So that read is waited
  // for, the transcript's placeholder drawn as on a first open, for at most TRANSCRIPT_CATCH_UP_MS.
  const movedAt = Date.parse(boardThread?.lastActivityAt ?? "")
  const caughtUp = useCaughtUpTranscript(slug, opensAtRest(thread) && q.data !== undefined && q.isFetching && movedAt > q.dataUpdatedAt)
  const empty = emptyTranscriptState({ pending: q.isPending, failed: q.isError, expired: !!q.data?.expired }, { running, adoptable: canAdoptThread(thread) })

  const loadEarlier = useCallback(async () => {
    if (loadingEarlierRef.current) return
    const current = queryClient.getQueryData<TranscriptData>(["transcript", slug])
    const cursor = current?.beforeCursor
    const expectedKey = current?.transcriptKey
    if (!current?.hasEarlier || !cursor || !expectedKey) return
    loadingEarlierRef.current = true
    setLoadingEarlier(true)
    setEarlierError(null)
    try {
      await fetchEarlierPage({ slug, cursor, expectedKey, queryClient, refetch: () => q.refetch() })
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not load earlier transcript history"
      setEarlierError(message)
    } finally {
      loadingEarlierRef.current = false
      setLoadingEarlier(false)
    }
  }, [q, queryClient, slug])
  // A SEARCH HIT OPENS ON ITS MESSAGE (lib/messageJump): one older than the loaded window is read back to in
  // one page, and one above the queue window opens the window at its turn. The transcript below scrolls to it
  // once it is drawn. A message the thread does not have, or one too far back, leaves the thread opening
  // where it would have.
  const jump = useMessageJump(slug)
  useEffect(() => {
    if (!jump || q.data === undefined) return
    const at = messages.findIndex((m) => m.sourceId === jump.sourceId)
    if (at >= 0) {
      if (at < windowStart) {
        const boundary = previousUserBoundary(messages, at + 1)
        setWindowStartId(boundary !== null && boundary > 0 ? messages[boundary]?.sourceId ?? null : null)
      }
      return
    }
    const cursor = q.data.beforeCursor
    const expectedKey = q.data.transcriptKey
    if (!q.data.hasEarlier || !cursor || !expectedKey) return settleMessageJump(jump)
    if (loadingEarlierRef.current) return
    loadingEarlierRef.current = true
    setLoadingEarlier(true)
    fetchEarlierPage({ slug, cursor, expectedKey, queryClient, refetch: () => q.refetch(), through: jump.sourceId })
      .catch(() => settleMessageJump(jump))
      .finally(() => {
        loadingEarlierRef.current = false
        setLoadingEarlier(false)
      })
  }, [jump, messages, q, queryClient, slug, windowStart])
  // The window opens back one steer at a time, as the card's does, and only then reaches for the server.
  const showEarlier = useCallback(() => {
    if (windowStart === 0) return void loadEarlier()
    const boundary = previousUserBoundary(messages, windowStart)
    setWindowStartId(boundary !== null && boundary > 0 ? messages[boundary]?.sourceId ?? null : null)
  }, [loadEarlier, messages, windowStart])

  return (
    <ThreadSurface surface={surface} className="flex-1 min-h-0 flex flex-col">
    {header}
    <PhoneQuestionsContext.Provider value={phoneQuestions}>
    <PhoneApprovalsContext.Provider value={phoneApprovals}>
    <div
      data-drawer-scroll-ready={q.isPending ? "false" : "true"}
      className="flex-1 min-h-0 flex flex-col overflow-clip outline-none"
    >
      {/* The scroll viewport's own coordinate frame: `relative` here (rather than on the scroller) is
          what lets the floating "Jump to latest" overlay below sit still while the transcript scrolls.
          The scroller itself carries data-virtualized-transcript-scroll — the drawer virtualizes now
          too, so the old "standalone" name would be a lie.

          `[overflow-anchor:none]` on the scroller below leaves ONE authority over its offset. The
          virtualizer already corrects scrollTop itself every time a row above the reader is re-measured;
          Chrome's native scroll anchoring corrects it too, off its own anchor node, and neither knows
          about the other — so both firing on one layout change moves the reader by that correction
          TWICE. The queue's cards suspended native anchoring around exactly this hazard
          (suspendNativeAnchoring, "THE one owner"); the drawer transcript is the same hazard and was
          simply never given the same treatment. */}
      <div className="relative min-h-0 flex-1 flex flex-col">
      <div
        data-scroll-view="one"
        ref={transcriptRef}
        // Slides with the phone's prompt while its attach tray rises or falls (PhoneAttachTray), when the
        // tray's change in layout would scroll it; the column's overflow-clip hides its top edge meanwhile.
        data-composer-follower
        data-drawer-transcript-scroll
        data-virtualized-transcript-scroll
        tabIndex={0}
        role="region"
        aria-label="Thread conversation"
        aria-busy={loadingEarlier ? true : undefined}
        // pb-3 is the transcript viewport's OWN bottom air, on the scroller rather than on the content:
        // the virtualized transcript sizes its content div to the virtualizer's exact totalSize (no room
        // for a trailing pad there). 20px of trailing space read as the last row crowding the prompt
        // box; 32px reads as an ending.
        // overflow-x-hidden: `overflow-y: auto` alone makes the x axis `auto` too, so one line of a message
        // that cannot wrap scrolled the WHOLE transcript sideways (an unclosed `<kbd>` in a steps card,
        // 1015px in a 462px column, colinhacks/frizz#209). Nothing in a message is meant to reach past the
        // column: a code block, a table or a diff scrolls inside its own box.
        className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-3 outline-none [overflow-anchor:none] focus-visible:inset-ring focus-visible:inset-ring-focus-ink-60"
      >
      {count > 0 ? (
        !caughtUp ? <TranscriptSkeleton /> : <VirtualizedThreadTranscript
          // One transcript per thread, as the pane has it (PaneThread is keyed by slug): the phone's full-
          // screen page keeps this view mounted when a link takes it to another thread, and a transcript
          // carried across read where it opens, its folds and its hold from the thread before.
          key={slug}
          slug={slug}
          transcriptRef={transcriptRef}
          transcriptKey={q.data?.transcriptKey}
          messages={presentationMessages}
          steerSince={steerSince}
          transportFallback={q.transportFallback}
          isFetching={q.isFetching}
          refresh={() => void q.refetch()}
          retryLiveUpdates={q.retryLiveUpdates}
          hasEarlier={q.data?.hasEarlier === true}
          beforeCursor={q.data?.beforeCursor}
          loadingEarlier={loadingEarlier}
          earlierError={earlierError}
          loadEarlier={showEarlier}
          jumpOverlay={jumpOverlay}
          openAtRest={opensAtRest(thread)}
          windowStart={windowStart}
          sentAt={steerStamp}
        />
      ) : empty === "loading" ? (
        // THE FIRST READ: the conversation's first turns as placeholders where they will land, between the
        // header and the prompt box this thread already draws for real (ThreadSkeleton.tsx).
        <TranscriptSkeleton />
      ) : (
      <>
        <InteractionStack
          thread={thread}
          className="px-6 pt-5"
          autoFocusFirst
        />
        {/* A REGISTERED question sits with the pending interactions rather than in the transcript: both are
            things the human still owes an answer to, and neither may scroll out of reach. Not drawn while
            the transcript is still loading (the placeholder above stands there instead), or opening a thread
            from the sidebar renders only those bottom-of-chat cards at the top of an empty pane — over the
            placeholder — and then unmounts and shifts the whole conversation when the messages arrive. */}
        <RegisteredQuestionStack thread={thread} inFlight={inFlightAnswers} className="px-6 pt-5" />
        {q.transportFallback && (
          <TranscriptSyncFallbackBanner fallback={q.transportFallback} isFetching={q.isFetching} onRefresh={() => void q.refetch()} onRetryLive={q.retryLiveUpdates} className="mx-6 mt-3" />
        )}
      {/* AN EMPTY TRANSCRIPT, the one thing this branch draws: VirtualizedThreadTranscript draws every
          message the thread has, and it needs at least one to hang its rows on. The thread view drew the
          whole transcript a second way here until 2026-10-14, a non-virtualized column no production
          surface reached once the drawer and the full-screen page both virtualized. */}
      <div className="flex min-h-full flex-col px-6 py-5">
        <div className="flex-1 flex items-center justify-center text-sm text-muted">
          {/* Which of the six, and why in that order: lib/emptyTranscript.ts. "loading" draws the placeholder above. */}
          {empty === "failed" ? (
            <TranscriptReadFailed error={q.error} retry={() => q.refetch()} />
          ) : empty === "starting" ? (
            <span className="flex items-center gap-2"><Dots /> Session starting…</span>
          ) : empty === "expired" && q.data?.expired ? (
            <ExpiredTranscript retentionDays={q.data.expired.retentionDays} />
          ) : empty === "adopt" ? (
            // A thread frizz never originated (pre-existing .frizz board): no session, no
            // transcript. Cold-adopt it — a fresh worker reads the thread FILE and continues;
            // per the frizz contract the doc, not the conversation, is the durable context.
            // (Session language, not "agent": the thing that attaches IS an agent process, but the
            // UI's thread/session vocabulary keeps "agent" for genuine child sub-agents only.)
            <div className="text-center">
              <p className="mb-3">No session is attached to this thread yet.</p>
              <button
                className="btn-ghost border border-border text-[12px]"
                onClick={() => rpc.adoptThread({ slug }).catch(() => {})}
              >
                Start a session on this thread
              </button>
            </div>
          ) : (
            "No conversation yet."
          )}
        </div>
      </div>
      </>
      )}
      </div>
      {/* Floating-affordance layer, pinned to the bottom-right of the scroll VIEWPORT. It is a
          sibling of the scroller, so nothing here moves when the transcript scrolls; the layer
          itself is click-through and only its children take pointer events. A column, so the phone's
          Comment bar (TranscriptOverlayContext) runs the width under "Jump to latest" when both show.
          The bar's buttons reach their hit halos over this `p-4` and `gap-2` (TranscriptComments
          PhoneCommentsLine), so a change to either moves those insets too. */}
      <div
        ref={setJumpOverlay}
        data-transcript-overlay
        className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex flex-col items-end gap-2 p-4 [&>*]:pointer-events-auto"
      />
      </div>
      {/* This entire footer is deliberately non-scrolling: transcript history alone overflows. */}
      {/* ONE hairline, at the header's weight. `border-border/60` is exactly the rule the queue card
          drew under its header; the chat footer used to draw full-strength
          `border-border` AND have ThreadActionBar draw a second one under it, which stacked into a
          2px rule. Keep the separator on THIS wrapper only — the bar inside is padding-only. */}
      {/* The device's bottom inset is the LAST thing in the column, under the prompt box — the drawer
          reaches the physical bottom edge of a tablet or a notched screen. The lifecycle footer used to
          sit under this and carried it, until the footer went on 2026-10-05. Not on a phone: its bar
          (Composer's phone layout) pads itself for the inset and the keyboard together. */}
      <div data-thread-chat-footer data-composer-dock className={`z-10 shrink-0 border-t border-border/60 bg-panel ${phone ? "" : "pb-[env(safe-area-inset-bottom)]"}`}>
        <TranscriptOverlayContext.Provider value={jumpOverlay}>
        <ThreadActionBar
          slug={slug}
          // THE LIVE OPS AS ONE LINE OF COUNTS over the prompt box, their rows one hover away
          // (QueueOpsSummary), the line the queue card drew, so a thread reads the same on every surface
          // (maintainer 2026-10-09). The rows hung under the prompt box until then (2026-07-09).
          // The phone draws no line of its own over the prompt box: its ⋯ sheet lists the same work, a row
          // to each kind, and the registered files and links beside it (MobileThreadActionsSheet). Nor does /full while
          // its rail stands beside the column (maintainer 2026-10-02). The rail (FocusRail) lists every
          // row the line counts, its saved links and Codex shells included, except the human's to-dos: those
          // are the reader's own work, not the agent's, so beside the rail the line keeps their count alone
          // (maintainer 2026-11-11).
          above={opsLine}
          // An approval comes before the questions: the turn is blocked on it, and a question waits for a rest.
          phoneBarOverride={phoneBarOverride}
          // The review writes into the bar's own draft. Keep the transcript still through the sheet's exit.
          phoneBarDraftHeld={phone && answerSheetDrawn}
          // The box matches the header above it: the phone bar under the phone's chrome, the desktop box
          // (and its rail's Goal) under the desktop header — which /full keeps at every width.
          phoneChrome={phone}
        />
        </TranscriptOverlayContext.Provider>
      </div>
      <SheetPresence onPresenceChange={setAnswerSheetDrawn}>
        {phone && answerSheetOpen && <RegisteredAnswerSheet questions={sheetQuestions} startAt={answerSheetAt} onClose={() => setAnswerSheetOpen(false)} />}
      </SheetPresence>
      <SheetPresence>
        {phone && approvalSheetId !== undefined && (
          <PhoneApprovalSheet
            record={phoneApprovalList.find((record) => record.id === approvalSheetId)}
            siblings={pendingInteractions ?? []}
            onClose={() => setApprovalSheetId(undefined)}
          />
        )}
      </SheetPresence>
    </div>
    </PhoneApprovalsContext.Provider>
    </PhoneQuestionsContext.Provider>
    </ThreadSurface>
  )
}

// How long after a wheel/touch/key gesture the reader still owns the scroller. Long enough to cover
// trackpad momentum between discrete events, short enough that it never outlives the gesture itself.
const READER_GESTURE_MS = 700

// …and a press or a key ON A CONTROL in the transcript is not one. Done, Send answers, an option, a
// question's text box: each starts the very changes the tail follow exists to absorb — the card folding
// into its message, the bubble, the Working row — and a click read as the reader taking the scroller
// left all of them to land inside the 700ms gesture window, where any distance from the bottom counts as
// the reader's own choice. A reader at the tail who pressed Done was detached by the first transient
// frame and shown "Jump to latest" (measured on a real worker, 2026-10-12). A press on the scrollbar
// targets the scroller itself, and a drag that starts on a control still arrives as touchmove/wheel.
const TRANSCRIPT_CONTROL = "button, a[href], input, textarea, select, summary, label, [role='button'], [role='checkbox'], [role='radio'], [contenteditable='true']"
function onTranscriptControl(event: Event): boolean {
  return event.target instanceof Element && event.target.closest(TRANSCRIPT_CONTROL) !== null
}

// How long the full-screen hand-off and a fold opening hold the reader's row while the rows they disturbed
// settle. The settling lands on a ResizeObserver pass one or more frames after the commit, so the restore
// has to outlive the commit — but it must stay far under READER_GESTURE_MS, since a reader who scrolls
// during it should win the moment it ends.
const ANCHOR_RESTORE_MS = 250

// How long the landing a thread at rest opens on (lib/openLanding) holds its place while the rows around it
// measure (see VirtualizedThreadTranscript's initial scroll). A cold open measures every row from its
// estimate, and markdown, code and images keep settling for several frames after mount.
const OPEN_AT_MESSAGE_HOLD_MS = 900

// How long "Jump to latest" holds the scroller against the momentum of the scroll it interrupted (see
// holdAgainstMomentum): at least MIN, until the wheel has been quiet for QUIET, and never past MAX. A
// trackpad's momentum keeps arriving as wheel events for as long as it lasts, a second or two on a hard
// flick. A touch fling sends nothing, so after a finger moved the scroller the hold lasts until MAX.
const JUMP_MOMENTUM_MIN_MS = 150
const JUMP_MOMENTUM_QUIET_MS = 100
const JUMP_MOMENTUM_MAX_MS = 2000

// How long after a conditional follow-up finishes its expand/collapse animation (or snaps under reduced
// motion) ResizeObserver notifications from its final layout still count as that static growth.
const STATIC_GROWTH_SETTLE_MS = 100

// The air the virtualized transcript keeps above its first row and under its last.
const TRANSCRIPT_PAD_PX = 20

// Last measured transcript scroller box, carried across sidebar thread switches so a warm remount's
// first virtualized render sizes its initial window against the real pane height instead of 0x0.
let lastTranscriptRect: { width: number; height: number } | null = null

// How many never-measured rows above the reader an iPhone mounts at once to measure while the reader rests
// (THE ROWS ABOVE, MEASURED BEFORE THE READER REACHES THEM). The next batch waits out the library's 150ms
// quiet after the correction this one writes, so a batch is about a sixth of a second: eight rows there
// measure a 60-message window in about 1.3s.
const PREMEASURE_ROWS_PER_BATCH = 8

// Opt-in drift diagnostic: `localStorage["frizz.debugScroll"] = "1"`, then reload.
//
// The mid-scroll drift this file works to prevent does NOT reproduce headlessly — a scripted wheel has
// no momentum, and a seeded transcript has no images or async-settling cards — so a harness that goes
// green proves only that it did not reproduce, not that the reader is safe. This is the way to catch a
// real occurrence on the machine where it happens: it warns whenever the row under the reader's eye
// moves while the reader is not touching the scroller, and names the pin at that moment, so a live
// sighting comes with its size and its trigger instead of "it jumped again".
const DEBUG_SCROLL = (() => {
  try { return localStorage.getItem("frizz.debugScroll") === "1" } catch { return false }
})()

type TranscriptTransportFallback = ReturnType<typeof useTranscript>["transportFallback"]

// LIVE UPDATES PAUSED — the transcript fell back from push to HTTP, so what is on screen may lag. ONE
// banner for every surface that draws a transcript. The queue card drew none until 2026-10-09 and so went
// quietly stale with no way to refresh (maintainer). `className` is the caller's placement.
export function TranscriptSyncFallbackBanner({ fallback, isFetching, onRefresh, onRetryLive, className = "" }: {
  fallback: NonNullable<TranscriptTransportFallback>
  isFetching: boolean
  onRefresh: () => void
  onRetryLive: () => void
  className?: string
}) {
  return (
    <div
      data-transcript-sync-fallback
      className={`flex flex-wrap items-center gap-2.5 ${BLOCK_RADIUS} border border-border-strong bg-panel-2 px-4 py-2.5 text-[12px] ${className}`}
      title={fallback.kind === "payload-too-large"
        ? `Live payload ${fallback.actualBytes} bytes; socket limit ${fallback.maxBytes} bytes`
        : `Transcript read budget reached (${fallback.scope}); retry after about ${fallback.retryAfterMs}ms`}
    >
      <AlertTriangle size={13} className="shrink-0 text-muted" />
      <div className="min-w-[180px] flex-1 leading-snug text-fg/85">
        <span className="font-medium">Live transcript updates paused.</span>{" "}
        {fallback.kind === "payload-too-large"
          ? "The transcript is too large for push; it refreshes over HTTP each time the thread moves."
          : "The live read budget was reached; the last complete copy remains visible. Retry in a moment."}
      </div>
      <button type="button" disabled={isFetching} onClick={onRefresh} className="shrink-0 rounded-md border border-border px-2 py-1 text-[11px] text-fg/90 transition-colors hover:bg-panel disabled:opacity-40">
        {isFetching ? "Refreshing…" : "Refresh once"}
      </button>
      <button type="button" onClick={onRetryLive} className="shrink-0 rounded-md border border-border px-2 py-1 text-[11px] text-fg/90 transition-colors hover:bg-panel">
        Retry live
      </button>
    </div>
  )
}
/**
 * The transcript's read failed and there is nothing to draw: say that, and why. When the server answers
 * again the transcript arrives by itself, pushed on the socket; Retry is for a read that failed with the
 * server up. It reads "Retrying…" only for a retry the reader asked for, so the hook's own background
 * reads do not make the line flicker.
 */
function TranscriptReadFailed({ error, retry }: { error: unknown; retry: () => Promise<unknown> }) {
  const [retrying, setRetrying] = useState(false)
  const reason = (error instanceof Error ? error.message : String(error ?? "")).slice(0, 200)
  return (
    <div data-transcript-read-failed role="status" className="text-center">
      <p>Could not load this conversation.</p>
      {reason && <p className="font-mono-keep mt-1.5 break-words text-[11.5px]">{reason}</p>}
      <button
        type="button"
        disabled={retrying}
        className="btn-ghost mt-3 border border-border text-[12px] disabled:opacity-40"
        onClick={() => {
          setRetrying(true)
          void retry().finally(() => setRetrying(false))
        }}
      >
        {retrying ? "Retrying…" : "Retry"}
      </button>
    </div>
  )
}
// The row "load earlier" keeps under the reader's eye (see VirtualizedThreadTranscript's prepend restore),
// and the anchorable rows mounted under it, each with its place and its index at the last reading: they
// stand in for it if a live trim takes the anchored row itself while the page is on its way.
// `beforeCursor` and `windowStart` record where pagination stood when the load was asked for, so a page
// that folds into the leading hairline or inserts below `questions:head` (leaving the anchor's row index
// unchanged) still registers as landed.
type RowPlace = { rowKey: string; viewportTop: number }
type PrependAnchor = RowPlace & {
  index: number
  under: (RowPlace & { index: number })[]
  beforeCursor: string | null | undefined
  windowStart: number
  /** When anchored on `questions:head`, the topmost visible question card inside it, so if the earlier
   *  page brings in its asking rest and removes `questions:head`, the restore follows that card to its
   *  in-place row instead of falling back to an off-screen message below it. */
  hoistedQuestion?: { id: string; viewportTop: number }
}

// WHETHER THE EARLIER PAGE IS IN, read off the pagination state as well as the anchored row itself. A page
// that prepends visible rows above the anchor grows its index; one whose messages all fold into the leading
// fold hairline or land below `questions:head` leaves the anchor's index unchanged, but still advances
// `beforeCursor` (or lowers `windowStart`). A live push only trims the head without moving either, so its
// baseline shrinks with it and never reads as the page landing.
function prependPageLanded(
  anchor: PrependAnchor,
  rows: readonly { key: string }[],
  beforeCursor: string | null | undefined,
  windowStart: number,
): boolean {
  if (beforeCursor !== anchor.beforeCursor || windowStart < anchor.windowStart) return true
  const at = rows.findIndex((row) => row.key === anchor.rowKey)
  if (at < 0) return false
  if (anchor.index < 0 || at < anchor.index) anchor.index = at
  return at > anchor.index
}

// One hold on the transcript's scroller (see claimScroller in VirtualizedThreadTranscript).
type ScrollClaim = {
  // What tail-follow does while it holds: stand ASIDE for a hold that is putting the reader somewhere, since
  // the height it would reconcile against is in transit, or PIN the reader to the tail for one taking them there,
  // or keep them at the TOP for one taking them there. A move to the tail leaves a PIN hold and ends any other
  // (releaseHoldsForTail).
  tail: "aside" | "pin" | "top"
  // Runs `step` on the next frame if this claim still holds the scroller then. Every hold's frames go through
  // here, so none can outlive its claim: a newer claim, a move to the tail and the unmount all end them
  // (ChatView.scrollClaims.guard.test.ts fails on a frame loop that does not).
  frame: (step: () => void) => void
  // Stops the hold: its pending frame, its listeners, and whatever it set on the scroller. Run once, by
  // whichever comes first: the hold letting go, a newer claim, a move to the tail, or the unmount.
  end: () => void
  // Run on every commit while it holds, after the measuring pass (the opening landing).
  onCommit?: () => void
  // An earlier page's: the row kept under the reader's eye from the ask until it has settled…
  prepend?: PrependAnchor
  // …and, once the restore has started holding it there, when that restore first saw the page in.
  settle?: { landedAt: number | null }
}
// What a hold hands claimScroller: `end` stops whatever the hold set up beyond its frames.
type ScrollClaimSpec = Pick<ScrollClaim, "tail" | "onCommit" | "prepend"> & { end?: () => void }

type VirtualThreadRow =
  // A zero-height sentinel that is ALWAYS row 0, so `getItemKey(0)` is a constant for the list's whole
  // life. That is load-bearing, not decoration — see the head-trim realignment below, which is only
  // correct while TanStack's own `anchorTo:"end"` preservation stays dormant. It renders nothing.
  | { key: "head-anchor"; kind: "head-anchor" }
  | { key: "interactions"; kind: "interactions" }
  // A REGISTERED question, dropped at the REST IT WAS ASKED AT rather than at the tail — see
  // lib/questionAnchor. Its own row because it belongs BETWEEN two messages, which the tail cannot be.
  | { key: string; kind: "questions"; questions: RegisteredQuestionView[]; send?: boolean }
  // ANSWERED registered questions, greyed, in the slot the open card filled when it was answered — see
  // lib/settledQuestions. Its own row for the same reason: it sits between two messages.
  | { key: string; kind: "settled-questions"; questions: SettledQuestion[] }
  | { key: "transport-fallback"; kind: "transport-fallback" }
  | { key: string; kind: "earlier-history" }
  | ({ kind: "message"; restGap: string | null } & VirtualTranscriptMessageRow)
  // THE WORK BETWEEN THE WORKER'S FIRST WORDS AND ITS SIGN-OFF, as one elision hairline — see
  // lib/stretchFolds. It expands one way, into the rows it stood for.
  | { key: string; kind: "fold"; rounds: number; messages: number; calls: number; gap: number }
  // THE WHOLE CHAT, behind one line over the thread's one sign-off, and where that sign-off starts — see
  // lib/signOffFile. `more`: the counts are of the loaded part of a longer chat.
  | { key: string; kind: "chat-fold"; rounds: number; calls: number; more: boolean; gap: number }
  | { key: "sign-off-rule"; kind: "sign-off-rule"; gap: number }
  // WHAT ONE SETTLED TURN CHANGED, as one `Edited N files` disclosure under its sign-off — see lib/turnChanges.
  // `drawn`: the messages whose own cards the transcript draws (not behind a shut fold, nor a lead drawn as
  // its words alone), which a pending comment opens there rather than here.
  | { key: string; kind: "turn-changes"; turn: TurnChanges<TranscriptToolCall>; drawn: ReadonlySet<string>; gap: number }
  | { key: "runtime-status"; kind: "runtime-status" }
  | { key: string; kind: "queued"; message: ChatMessage; messageIndex: number; gap: number }
  | { key: "queued-send-now"; kind: "queued-send-now" }

// A MESSAGE ROW KEEPS ITS MESSAGE'S OBJECT WHILE THE MESSAGE SAYS THE SAME (2026-12-18). The query cache keeps
// every unchanged message's object across a push (lib/transcript-sync preserveMessageIdentity), but what a row
// draws is often not that object: a run of tool calls is drawn as one message coalesced from several
// (lib/toolActivity coalesceToolActivityMessages), the live run's tail is cut off its message, and a fold's
// lead is drawn as its words alone. Each of those is built afresh on every change, so on a running thread
// every such row re-rendered for every push: on a phone, every message on screen, several times a second.
// Each row is handed the previous list's object for its key while the content is equal. A message object the
// cache kept compares as itself, and a rebuilt one mostly holds the cache's objects, so `sameContent` stops
// at the first level. A row of questions standing in place is the same: its list is built afresh too, and it
// keeps the one it drew while it holds the same questions, so its memoized stack stands still.
function sharedRows(previous: readonly VirtualThreadRow[], next: VirtualThreadRow[]): VirtualThreadRow[] {
  if (previous.length === 0) return next
  const before = new Map<string, VirtualThreadRow>()
  for (const row of previous) if (row.kind === "message" || row.kind === "questions") before.set(row.key, row)
  let out: VirtualThreadRow[] | null = null
  for (let i = 0; i < next.length; i++) {
    const row = next[i]
    const held = before.get(row.key)
    let shared: VirtualThreadRow | undefined
    if (row.kind === "message" && held?.kind === "message" && held.message !== row.message && sameContent(held.message, row.message)) {
      shared = { ...row, message: held.message }
    } else if (row.kind === "questions" && held?.kind === "questions" && held.questions !== row.questions && sameItems(held.questions, row.questions)) {
      shared = { ...row, questions: held.questions }
    }
    if (shared) (out ??= next.slice())[i] = shared
  }
  return out ?? next
}

// THE GAP UNDER A ROW THAT IS NOT A MESSAGE. A message or fold row's gap is measured against the MESSAGE
// above it (messageGap), and the first row of the list, with no message above it, opens at 0. But this list
// also draws rows of its own between messages, and they pad only their top: a stack of question cards, the
// sync banner. Under one of those the message seam is the wrong measure, and at the head of a window it was
// none at all. The board's one-thread pane opens a queued thread at the human's last message, so a question
// asked above that cut is drawn at the head, over the human's Answers card, and the two cards sat flush
// against each other (maintainer 2026-11-29). So every row kind says whether it
// ends in a block of its own, and a row under one opens at least STEP below it. A Record over the kinds,
// so a new kind of row has to answer before it compiles.
const ENDS_IN_BLOCK: { [K in VirtualThreadRow["kind"]]: (row: Extract<VirtualThreadRow, { kind: K }>) => boolean } = {
  // Cards, unless the stack holds none: it is mounted only to carry a Send, which a prompt box usually
  // takes over, and then it draws nothing (RegisteredQuestionStack).
  questions: (row) => row.questions.length > 0,
  "settled-questions": (row) => row.questions.length > 0,
  "transport-fallback": () => true,
  // Its 40px band centres the Load earlier button, so the space under the button is part of the row.
  "earlier-history": () => false,
  // The rows below are measured against these by messageGap already, or come after every message and
  // fold row and charge their own gaps (the runtime slot, the queued tail).
  message: () => false,
  fold: () => false,
  "chat-fold": () => false,
  "sign-off-rule": () => false,
  // A meta row, measured against by messageGap's probe (TURN_PROBE) like a digest.
  "turn-changes": () => false,
  "head-anchor": () => false,
  interactions: () => false,
  "runtime-status": () => false,
  queued: () => false,
  "queued-send-now": () => false,
}
function rowGapUnder(above: VirtualThreadRow | undefined, gap: number): number {
  if (!above) return gap
  const endsInBlock = ENDS_IN_BLOCK[above.kind] as (row: VirtualThreadRow) => boolean
  return endsInBlock(above) ? Math.max(gap, STEP) : gap
}

// THE RUNTIME-STATUS LADDER is components/runtimeStatusRung.ts: `runtimeStatusRung` decides which rung
// wins, and everything below is derived from that answer rather than re-deriving it.
export type { RuntimeStatusRung, RuntimeStatusState }

/** The SPACE above the slot. Only the Working… rung is a quiet meta line rather than a card, so only it
 *  joins the tight run under a meta tail; every card rung keeps STEP. */
export function runtimeStatusGapFor(state: RuntimeStatusState, messages: readonly ChatMessage[]): number {
  return runtimeStatusRung(state) === "working" ? workingIndicatorGap(messages) : STEP
}

export function RuntimeStatusLadder({
  state,
  slug,
  liveRuntimeStart,
  liveActivityLabel,
  liveToolRun,
  onRestingExit,
  onRestingExitFailed,
  onRestingReplied,
}: {
  state: RuntimeStatusState
  slug: string
  liveRuntimeStart: string | undefined
  liveActivityLabel: string | undefined
  liveToolRun: { tools: readonly TranscriptToolCall[]; at?: string } | undefined
  /** THE SURFACE'S optimistic exit: the resting card's snooze moves the pane on the instant it is sent,
   *  and puts the thread back if the server declines. RuntimeStatusSlot passes the surface's exit; a
   *  drawer or the full-screen page has none. */
  onRestingExit?: () => void
  onRestingExitFailed?: () => void
  /** The steps reply, which does not move the pane on: the human just replied to this thread. */
  onRestingReplied?: () => void
}) {
  const thread = state.thread
  switch (runtimeStatusRung(state)) {
    case "provider-fault":
      return <ProviderFaultCard slug={slug} sessionId={thread!.sessionId} fault={thread!.providerFault!} account={thread!.account} />
    case "provider-error":
      return <ThreadProviderErrorCard error={thread!.providerError!} />
    case "limit-pause":
      return <LimitPauseCard slug={slug} sessionId={thread!.sessionId} pause={thread!.limitPause!} account={thread!.account} />
    case "network-block":
      return <NetworkBlockCard slug={slug} block={thread!.networkBlock!} />
    case "pending-ask":
      return <PendingAskCard ask={frozenPendingAsk(thread)!} />
    case "working":
      return <WorkingIndicator since={thread?.lastUserAt} startedAt={liveRuntimeStart} activityLabel={liveActivityLabel} run={liveToolRun} />
    case "snooze":
      return <SnoozeCard thread={thread!} />
    case "resting":
      return <AwaitingBackgroundCard thread={thread!} handoff={state.restingHandoff} onSnooze={onRestingExit} onSnoozeFailed={onRestingExitFailed} onReplied={onRestingReplied ?? onRestingExit} onReplyFailed={onRestingExitFailed} />
    // THE THREAD'S OWN ENDING, for a sign-off that came in as a tool call rather than a fence: the same
    // card the fence draws, in the slot the fence would have occupied at the transcript's end. Below
    // everything because `done` refuses while anything above could still be true — an open question or an
    // armed watch blocks the verb — so a thread showing this is at rest with nothing left to wait on.
    case "registered-done":
      return <RegisteredDoneCard thread={thread!} />
    // NOTHING ELSE APPLIES, and the bottom of the thread still has to say so — see RestedCard.
    case "rested":
      return <RestedCard thread={thread!} />
    default:
      return null
  }
}

/** A registered done's card. An archived thread's board view carries only the head of the body, so the
 *  body comes through lib/registeredDoneBody, and the card waits for it rather than drawing the head. */
function RegisteredDoneCard({ thread }: { thread: ThreadViewData }) {
  const body = useRegisteredDoneBody(thread)
  if (body === undefined) return null
  return <FenceCard fenceKind="done" body={body} hints={thread.lastFence!.hints} />
}

/** WHAT THE SLOT DRAWS, worked out once for every surface: which rung wins, whether the slot draws at
 *  all, the space above it, and what its Working… line reads. The queue card (the board's surface until
 *  2026-11-09) and the thread view each derived all of this from the same predicates, in the same order,
 *  until 2026-10-14 — and the thread view twice, once per transcript column. */
export interface RuntimeTail {
  state: RuntimeStatusState
  rung: RuntimeStatusRung | null
  /** The owed to-do list draws on a steps card of its own, under whatever rung won (or alone): the thread
   *  is at rest owing steps its newest rest does not list (lib/awaitingPresentation carriesOwedSteps), and
   *  the resting card, which carries the list itself, is not the rung that won. */
  owedSteps: boolean
  /** A rung won, or the owed list or the policy-denial card stands without one. A surface whose slot is a
   *  row of its own (the virtualized transcript) adds that row on this. */
  shown: boolean
  /** The space above the slot (runtimeStatusGapFor). */
  gap: number
  liveRuntimeStart: string | undefined
  liveActivityLabel: string | undefined
  liveToolRun: { tools: readonly TranscriptToolCall[]; at?: string } | undefined
}

/** The slot's model, from the surface's transcript model (useThreadSurface's `transcript`) and the two
 *  lists only the surface has: `coalesced`, the messages it draws through coalesceToolActivityMessages,
 *  and `drawn`, that list as it finally draws it, whose last row decides the space above a Working… line.
 *  `steerSince` is the send that opened a turn the board has not reported yet. */
export function useRuntimeTail(
  transcript: ThreadTranscript,
  coalesced: readonly ToolActivityMessage[],
  drawn: readonly ToolActivityMessage[],
  steerSince?: string,
): RuntimeTail {
  const { thread, messages, running, lastAgentIdx, restingHandoff } = transcript
  const projectDir = useProjectDir()
  // The same tail while it says the same thing (shareRuntimeTail): it is rebuilt on every change to the
  // transcript, and the slot it is handed to is memoized.
  return useShared(useMemo(() => {
    // A completion the worker REGISTERED rather than fenced, and the residual rested card, are both keyed
    // on the final assistant message (lib/registeredDone, RestedCard): a worker that also wrote the fence
    // gets one card, from the message, not two — and a rest whose only fence the server refused is a bare
    // one (lib/questionFaults).
    const last = lastAgentIdx >= 0 ? messages[lastAgentIdx] : undefined
    // `errorVisible` reads what the surface draws, where a provider-error row survives every fold, so the
    // row and the ladder's card never double up.
    const state: RuntimeStatusState = {
      thread,
      showWorking: running,
      registeredDone: showsRegisteredDoneCard(thread, last?.text),
      restedCard: showsRestedCard(thread, last?.text, last?.refusedFences),
      errorVisible: providerErrorVisible(coalesced.map((entry) => entry.message), thread?.providerError),
      restingHandoff,
    }
    const rung = runtimeStatusRung(state)
    const owedSteps = rung !== "resting" && carriesOwedSteps(thread)
    // The run the shimmer stands for, and its newest call (the one it NAMES): the run is what expanding
    // the shimmer opens — the same calls history is withholding. The clock counts this stretch of work,
    // not the turn (liveRuntimeStartedAt).
    const liveToolActivity = running ? liveToolActivityTail(coalesced) : undefined
    return {
      state,
      rung,
      owedSteps,
      shown: rung !== null || owedSteps || Boolean(thread?.permPolicy),
      gap: runtimeStatusGapFor(state, drawn.map((entry) => entry.message)),
      liveRuntimeStart: running ? laterInstant(liveRuntimeStartedAt(coalesced), steerSince) : undefined,
      liveActivityLabel: liveToolActivity ? toolActivityLabel(liveToolActivity, projectDir) : undefined,
      liveToolRun: running ? liveToolActivityRun(coalesced) : undefined,
    }
  }, [thread, messages, running, lastAgentIdx, restingHandoff, coalesced, drawn, steerSince, projectDir]), shareRuntimeTail)
}

/** `previous` while `next` says the same: each field and each of its state's the identical value, and the
 *  live run the same calls. A running thread's transcript changes several times a second, and most changes
 *  leave the slot as it was (a narrating line, a result for a call the slot no longer names). It walks
 *  every field rather than a list of them, so a field added to RuntimeTail is compared too, by identity,
 *  instead of riding the previous tail unseen. */
function shareRuntimeTail(previous: RuntimeTail, next: RuntimeTail): RuntimeTail {
  if (previous === next) return previous
  const same = sameFields(previous, next, {
    state: (a, b) => sameFields(a, b),
    liveToolRun: (a, b) => a === b || (!!a && !!b && a.at === b.at && sameItems(a.tools, b.tools)),
  })
  return same ? previous : next
}

/** Two objects with the same keys, each holding the identical value, or one its key's `compare` calls the same. */
function sameFields<T extends object>(a: T, b: T, compare: { [K in keyof T]?: (x: T[K], y: T[K]) => boolean } = {}): boolean {
  const keys = Object.keys(b) as (keyof T)[]
  if (keys.length !== Object.keys(a).length) return false
  for (const key of keys) {
    const same = compare[key]
    if (!(same ? same(a[key], b[key]) : Object.is(a[key], b[key]))) return false
  }
  return true
}

/** THE SLOT, as every surface draws it: the space above it, the one rung that won, and the policy-denial
 *  card. The denial is the ladder's SIBLING, not a rung: the rungs are mutually exclusive because each
 *  describes the one thing blocking now, while a denial already happened and blocks nobody, so it sits
 *  under whatever card won and stands alone without one. The resting card's snooze and steps reply take
 *  the surface's exit (QueueDismissContext): the pane moves on at a snooze and comes back if the server
 *  declines; a drawer or the full-screen page has no exit. */
export const RuntimeStatusSlot = memo(function RuntimeStatusSlot({ tail }: { tail: RuntimeTail }) {
  const slug = useContext(ThreadSlugContext)
  const exit = useContext(QueueDismissContext)
  const thread = tail.state.thread
  if (!tail.shown || !slug) return null
  return (
    <>
      <VSpace h={tail.gap} />
      <RuntimeStatusLadder
        state={tail.state}
        slug={slug}
        liveRuntimeStart={tail.liveRuntimeStart}
        liveActivityLabel={tail.liveActivityLabel}
        liveToolRun={tail.liveToolRun}
        onRestingExit={exit?.dismiss}
        onRestingExitFailed={exit?.cancel}
        onRestingReplied={exit?.sent}
      />
      {/* THE OWED LIST, at any rest the resting card does not state (lib/awaitingPresentation carriesOwedSteps):
          the same card with no fence of its own, so it draws the live list, its Send and nothing else. Under
          the rung that won, as the denial is: a done card or a snooze says how the thread stands, and the list
          is still the human's to do. */}
      {tail.owedSteps && thread ? (
        <div className={tail.rung !== null ? "mt-3" : ""}>
          <AwaitingBackgroundCard thread={thread} owedOnly onReplied={exit?.sent ?? exit?.dismiss} onReplyFailed={exit?.cancel} />
        </div>
      ) : null}
      {thread?.permPolicy ? (
        <div className={tail.rung !== null || tail.owedSteps ? "mt-3" : ""}>
          <PermPolicyDenialCard policy={thread.permPolicy} denies={thread.permDenies} />
        </div>
      ) : null}
    </>
  )
})

function VirtualizedThreadTranscript({
  slug,
  transcriptRef,
  transcriptKey,
  messages,
  steerSince,
  transportFallback,
  isFetching,
  refresh,
  retryLiveUpdates,
  hasEarlier,
  beforeCursor,
  loadingEarlier,
  earlierError,
  loadEarlier,
  jumpOverlay,
  openAtRest = false,
  windowStart = 0,
  sentAt,
}: {
  slug: string
  transcriptRef: React.RefObject<HTMLDivElement | null>
  transcriptKey?: string
  messages: ChatMessage[]
  // The send that ended the rest, while the board has yet to report its turn — the parent's copy says why.
  steerSince?: string
  transportFallback: TranscriptTransportFallback
  isFetching: boolean
  refresh: () => void
  retryLiveUpdates: () => void
  hasEarlier: boolean
  beforeCursor?: string | null
  loadingEarlier: boolean
  earlierError: string | null
  loadEarlier: () => void
  jumpOverlay: HTMLElement | null
  // A thread at rest opens on the human's latest message and the first sign-off under it rather than on
  // its tail (lib/openLanding) — see the initial-scroll effect below. Read once, when the transcript first
  // lands.
  openAtRest?: boolean
  // The one-thread pane's queue window: the first message drawn, by index into `messages`.
  windowStart?: number
  // When this tab last sent to the thread. A send takes the reader to the tail, wherever the landing left them.
  sentAt?: number
}) {
  // What the thread says about each message, from the surface this transcript is drawn in.
  // `messages` here is the presentation list, which shares its indices with
  // the list the model was built over.
  const transcript = useThreadTranscript()
  const { thread, running, lastAgentIdx, hidesAwaiting, doneIdx, paired, inFlightAnswers, settledPlacement, openQuestions } = transcript
  // A marker in a message above the window has no message to render in, so its card goes back to its
  // anchor group.
  const placement = useMemo(() => placedFrom(transcript.placement, windowStart), [transcript.placement, windowStart])
  const placementRef = useRef(placement)
  placementRef.current = placement
  const beforeCursorRef = useRef(beforeCursor)
  beforeCursorRef.current = beforeCursor
  const windowStartRef = useRef(windowStart)
  windowStartRef.current = windowStart
  // Presentation-only coalescing: provider batching must not mint one loader per pure tool turn. Original
  // indices ride beside the display message, so paired answers keep addressing server truth. Everything
  // below draws from this list, so the window is cut here; the steer it opens on ends any run before it.
  // The whole list as well as the window's: a turn's changed files read every message it has loaded, drawn or
  // not (lib/turnChanges).
  const allActivityMessages = useMemo(() => coalesceToolActivityMessages(messages, hidesAwaiting), [messages, hidesAwaiting])
  const coalescedActivityMessages = useMemo(
    () => (windowStart > 0 ? allActivityMessages.filter((entry) => entry.messageIndex >= windowStart) : allActivityMessages),
    [allActivityMessages, windowStart],
  )
  // A live tool run belongs to the runtime slot, never to history; once it settles the whole run returns
  // as one `Ran N tool calls` disclosure. Then the rest hairlines that only restate their surroundings
  // drop out (isRedundantRestDivider) — LAST, so "the next thing the reader sees" is what this list
  // draws. Hidden waits have already dropped out before the live run and history split.
  const activityMessages = useMemo(() => {
    const entries = running ? historicalToolActivityMessages(coalescedActivityMessages) : coalescedActivityMessages
    return withoutRedundantRestDividers(entries, messageRendersNothing)
  }, [coalescedActivityMessages, running])
  const messageRows = useMemo(() => {
    const rows = buildVirtualTranscriptMessageRows(
      activityMessages.map((entry) => entry.message),
      messageRendersNothing,
      messageGap,
    )
    // A rest the human came back to after a long wait draws as the instant they came back (restGapOf).
    // The next ROW is the next thing drawn, which is what the redundancy filter above already measured.
    return rows.map((row, i) => ({
      ...row,
      messageIndex: activityMessages[row.messageIndex].messageIndex,
      restGap: restGapOf(row.message, rows[i + 1]?.message),
    }))
  }, [activityMessages])
  // The slot at the end, off the surface's one model (useRuntimeTail). Its ROW exists
  // whenever the slot draws anything — a rung, or the policy-denial card a rest with no rung still owes.
  const runtimeTail = useRuntimeTail(transcript, coalescedActivityMessages, activityMessages, steerSince)
  const hasRuntimeRow = runtimeTail.shown
  // EVERY OPEN QUESTION, at the newest rest that CLAIMS it — the rest that asked it, or a later one whose
  // ```awaiting fence names it under `questions:` (lib/questionAnchor) — minus the ones a marker PLACED
  // inside a message (placeQuestions). Never pulled under a newer handoff that says nothing about it: that
  // was the 2026-08-31..2026-10-05 rule, and it let a stale ask supersede the worker's own sign-off.
  // `byRow` keys into `messageRows` (the coalesced list actually rendered, which drops messages the
  // transcript does not draw), so the group hangs off the last row at or before its anchor; -1 means the
  // rest is older than the loaded window and it goes above everything rather than back at the bottom,
  // lying about being current. `tail` is the ordinary case — the worker asked and rested.
  const questionGroups = useMemo(() => {
    const tail: RegisteredQuestionView[] = []
    const byRow = new Map<number, RegisteredQuestionView[]>()
    const tailAnchor = messages.length - 1
    const rowOf = (anchor: number) => {
      let rowIdx = -1
      for (let i = 0; i < messageRows.length; i++) {
        if (messageRows[i].messageIndex > anchor) break
        rowIdx = i
      }
      return rowIdx
    }
    const unplaced = openQuestions.filter((q) => !placement.placedIds.has(q.id))
    // `from`: a question the human has typed past, asked above what this draws, is not hoisted over
    // everything — it draws where its message is once that is loaded (lib/questionAnchor questionsByAnchor).
    for (const [anchor, group] of questionsByAnchor(messages, unplaced, { from: windowStart })) {
      if (anchor >= tailAnchor) { tail.push(...group); continue }
      const rowIdx = rowOf(anchor)
      const at = byRow.get(rowIdx)
      if (at) at.push(...group)
      else byRow.set(rowIdx, [...group])
    }
    // A question a marker PLACED renders inside its message and leaves its anchor group, but its REST
    // still needs a Send: the stack at that rest's end draws one even with no card of its own. Only at a
    // rest that holds a placed card — a Send at the tail with nothing above it is the 2026-09-13 report.
    let tailSend = false
    const sendRows = new Set<number>()
    for (const end of placedRestEnds(messages, placement)) {
      if (end >= tailAnchor) { tailSend = true; continue }
      const rowIdx = rowOf(end)
      sendRows.add(rowIdx)
      if (!byRow.has(rowIdx)) byRow.set(rowIdx, [])
    }
    return { byRow, tail, tailSend, sendRows }
  }, [messageRows, messages, openQuestions, placement, windowStart])
  // The tail's questions, the same list while they are the same questions: rebuilt above on every change to
  // the transcript, and handed to the memoized stack at the tail.
  const questionsAtTail = useSameWhileEqual<readonly RegisteredQuestionView[]>(questionGroups.tail, sameItems)
  // The ANSWERED questions' anchors, keyed into `messageRows` the same way: the last row at or before
  // the anchor. No tail special case — a settled card is not an ask, so it never rides the
  // interactions row; anchored at the last message it simply follows that message's row.
  const settledByRow = useMemo(() => {
    const byRow = new Map<number, SettledQuestion[]>()
    for (const [anchor, group] of settledPlacement.anchored) {
      let rowIdx = -1
      for (let i = 0; i < messageRows.length; i++) {
        if (messageRows[i].messageIndex > anchor) break
        rowIdx = i
      }
      if (rowIdx < 0) continue
      const at = byRow.get(rowIdx)
      if (at) at.push(...group)
      else byRow.set(rowIdx, [...group])
    }
    return byRow
  }, [messageRows, settledPlacement.anchored])
  // The work between each human message and the sign-off that answers it, folded (lib/stretchFolds). A
  // fold the reader opened stays open, by its key, and is open again when they come back to a thread that
  // has not moved since (lib/transcriptScrollMemory). An earlier sign-off whose questions were all
  // withdrawn folds away once a later one follows it
  // (lib/signOffs stretchSignOffs), read off the thread's fence rows, which say how each question closed.
  const fenceQuestions = transcript.fenceQuestions
  const closedOnly = useMemo(() => (fenceQuestions ? (i: number) => namesOnlyClosedQuestions(messages[i], fenceQuestions) : undefined), [messages, fenceQuestions])
  const folds = useMemo(() => stretchFoldRanges(messages, { running, closedOnly }), [messages, running, closedOnly])
  // WHAT EACH SETTLED TURN CHANGED, one `Edited N files` row under the sign-off its fold keeps in view
  // (lib/turnChanges, 2026-12-08), keyed here by the ROW it goes under: the last row drawn at or before that
  // sign-off (one whose fence the resting card states draws no row of its own), and never one before the
  // stretch's own first message. A sign-off above the window has no row to go under, and its turn none.
  const turnRows = useMemo(() => {
    const byRow = new Map<number, TurnChanges<TranscriptToolCall>[]>()
    for (const turn of turnChanges(messages, allActivityMessages, { running, closedOnly })) {
      let at = -1
      for (let i = 0; i < messageRows.length && messageRows[i].messageIndex <= turn.signOff; i++) at = i
      if (at < 0 || messageRows[at].messageIndex < turn.start) continue
      byRow.set(at, [...(byRow.get(at) ?? []), turn])
    }
    return byRow
  }, [messages, allActivityMessages, running, closedOnly, messageRows])
  // The messages that put a picture in front of the human, which no fold hides (lib/messagePictures).
  const pictures = useMemo(() => new Set(messages.flatMap((m, i) => (showsPicture(m) ? [i] : []))), [messages])
  // The steer and sign-off the thread is at, and the board's last activity on it and last message from the
  // human: what the reader's remembered place belongs to.
  const activityAt = thread?.lastActivityAt
  const humanAt = thread?.lastHumanAt
  const epoch = useMemo(() => transcriptLandingEpoch(messages, activityAt, humanAt), [messages, activityAt, humanAt])
  const epochRef = useRef(epoch)
  useLayoutEffect(() => { epochRef.current = epoch }, [epoch])
  const [openFolds, setOpenFolds] = useState<ReadonlySet<string>>(() => rememberedTranscriptOpenFolds(slug, epoch))
  const openFoldsRef = useRef(openFolds)
  useLayoutEffect(() => { openFoldsRef.current = openFolds }, [openFolds])
  // NOTHING FOLDS UNDER THE READER'S EYE (2026-12-09). A stretch folds when the human types past it, a
  // sign-off lands in it or the thread rests, and each of those can come while its rows are on screen: a
  // steer sent from the tail of a live thread folded the work the human had just been reading into a
  // hairline above their own message (maintainer). So a row that was drawn in the pane's view when a change would have hidden it stays drawn for as
  // long as this transcript is mounted, and the fold closes over the rest of its run. Rows drawn off screen
  // still fold, as does everything on the next visit, which is the cold read the fold is for. `drawnRowsRef`:
  // the message rows the last list drew in full, so only a row going from drawn to hidden costs a look at
  // the page, never a fold that was already shut.
  const heldRowsRef = useRef<ReadonlySet<string>>(new Set())
  const drawnRowsRef = useRef<ReadonlySet<string>>(new Set())
  // A SEARCH HIT'S MESSAGE IS NEVER FOLDED AWAY (lib/messageJump): held like a row the reader is looking at,
  // so the jump below has a row to land on, and it stays drawn once the jump is done.
  const jump = useMessageJump(slug)
  const revealId = jump?.sourceId
  // A THREAD THAT KEEPS ONE SIGN-OFF draws its chat behind one line over it (lib/signOffFile). A search hit in
  // what the line hides opens the chat, as a click on it does.
  const chat = useMemo(() => signOffChat(messages, { running }), [messages, running])
  const chatClosed = chat !== undefined && !openFolds.has(SIGN_OFF_CHAT_FOLD)
  useLayoutEffect(() => {
    if (!chatClosed || revealId === undefined) return
    const at = messages.findIndex((m) => m.sourceId === revealId)
    if (at >= 0 && !chat.kept.has(at)) setOpenFolds((open) => new Set(open).add(SIGN_OFF_CHAT_FOLD))
  }, [chat, chatClosed, messages, revealId])
  const built = useMemo(() => {
    const next: VirtualThreadRow[] = [{ key: "head-anchor", kind: "head-anchor" }]
    if (transportFallback) next.push({ key: "transport-fallback", kind: "transport-fallback" })
    // Behind the closed chat's one line with everything else it holds.
    if (!chatClosed && (hasEarlier || loadingEarlier || earlierError || windowStart > 0)) {
      next.push({ key: "earlier-history", kind: "earlier-history" })
    }
    const before = chatClosed ? undefined : questionGroups.byRow.get(-1)
    if (before) next.push({ key: "questions:head", kind: "questions", questions: before, send: questionGroups.sendRows.has(-1) })
    // The gap a message or fold row opens with, against the ROW above it (rowGapUnder).
    const under = (gap: number) => rowGapUnder(next[next.length - 1], gap)
    const pushMessage = (i: number, gap: number, message = messageRows[i].message) => {
      const row = messageRows[i]
      next.push({ ...row, message, gap: under(gap), kind: "message" as const })
      // Answered before anything still open at the same slot was, so drawn above it.
      const settledGroup = chatClosed ? undefined : settledByRow.get(i)
      if (settledGroup) next.push({ key: `settled-questions:${row.key}`, kind: "settled-questions", questions: settledGroup })
      const group = questionGroups.byRow.get(i)
      if (group) next.push({ key: `questions:${row.key}`, kind: "questions", questions: group, send: questionGroups.sendRows.has(i) })
    }
    // The message rows drawn in full, for the next list to tell a row going from drawn to hidden.
    const drawnRows = new Set<string>()
    // THE ASK GOES AT THE TAIL. It was row 0 until 2026-08-02, which put an answerable card ABOVE the
    // operator's own first message — a transcript scrolled to its end (this list anchors there) left it
    // 5,000px up and unmounted by the virtualizer, so a thread blocked on a question rendered as nothing
    // but a tool call that never finished. It belongs where the block actually happened: after the last
    // message, above the runtime status and the queued sends that are stuck behind it.
    const pushTail = () => {
      next.push({ key: "interactions", kind: "interactions" })
      if (hasRuntimeRow) next.push({ key: "runtime-status", kind: "runtime-status" })
      let previousQueued: ChatMessage | null = null
      messages.forEach((message, messageIndex) => {
        if (!inQueuedTail(message)) return
        const key = `queued:${message.deliveryId ?? message.sourceId ?? messageIndex}`
        // The first one clears whatever stands above the tail; each after it takes the pitch of the
        // run it continues (messageGap — the human's own sends stack at HUMAN_RUN_STEP).
        const gap = previousQueued ? messageGap(previousQueued, message) : hasRuntimeRow || messageRows.length > 0 ? STEP : 0
        next.push({ key, kind: "queued", message, messageIndex, gap })
        previousQueued = message
      })
      if (previousQueued) next.push({ key: "queued-send-now", kind: "queued-send-now" })
    }
    if (chat) {
      // Closed, a row stays drawn when the sign-off cannot say it (lib/signOffFile `kept`), or when the reader had
      // it on screen when the change that folds it arrived (NOTHING FOLDS UNDER THE READER'S EYE, above). Except the
      // work of a turn Frizz started, while the sign-off is on screen with it: held, that work would push the
      // sign-off down the page under the reader every time the thread woke up and went back to rest.
      const held = new Set(heldRowsRef.current)
      const hidden = (r: number) => chatClosed && !chat.kept.has(messageRows[r].messageIndex) && !held.has(messageRows[r].key)
      const folding = messageRows.flatMap((row, r) => (hidden(r) && drawnRowsRef.current.has(row.key) && !row.message.signOffSave ? [r] : []))
      if (folding.length > 0 && document.visibilityState === "visible") {
        const inView = rowKeysInView(transcriptRef.current)
        const signOffRow = messageRows.find((row) => row.messageIndex === chat.file)
        const readingSignOff = signOffRow !== undefined && inView.has(signOffRow.key)
        for (const r of folding) {
          if (inView.has(messageRows[r].key) && !(readingSignOff && chat.wakes.has(messageRows[r].messageIndex))) held.add(messageRows[r].key)
        }
      }
      if (chatClosed) next.push({ key: SIGN_OFF_CHAT_FOLD, kind: "chat-fold", rounds: chat.rounds, calls: chat.calls, more: hasEarlier, gap: 0 })
      const opens = next.length
      const drawn = new Set<string>()
      const turns: TurnChanges<TranscriptToolCall>[] = []
      const pushTurn = (turn: TurnChanges<TranscriptToolCall>, after: ChatMessage) => {
        next.push({ key: `turn-changes:${messages[turn.start]?.sourceId ?? turn.start}`, kind: "turn-changes", turn, drawn, gap: rowGapUnder(next[next.length - 1], messageGap(after, TURN_PROBE)) })
      }
      let above: ChatMessage | null = chatClosed ? FOLD_PROBE : null
      messageRows.forEach((row, r) => {
        if (hidden(r)) {
          turns.push(...(turnRows.get(r) ?? []))
          return
        }
        // Where the chat ends and the sign-off starts, or the reply above it reads as its first lines.
        if (row.messageIndex === chat.file && next.length > opens) {
          next.push({ key: "sign-off-rule", kind: "sign-off-rule", gap: under(above ? messageGap(above, FOLD_PROBE) : 0) })
          above = FOLD_PROBE
        }
        pushMessage(r, above ? messageGap(above, row.message) : 0)
        if (row.message.sourceId) drawn.add(row.message.sourceId)
        drawnRows.add(row.key)
        above = row.message
        if (chatClosed) turns.push(...(turnRows.get(r) ?? []))
        else for (const turn of turnRows.get(r) ?? []) {
          pushTurn(turn, above)
          above = TURN_PROBE
        }
      })
      if (chatClosed) {
        // What the newest turn changed, under everything it left in view.
        for (const turn of turns) if (turn.start >= chat.human && above) pushTurn(turn, above)
        // An open question the sign-off does not ask (one a child thread handed up, one from before the thread was
        // taken over), and the Send of a rest the line hides, stand under it: both are still the human's to answer.
        const owed = [...questionGroups.byRow].filter(([r]) => r < 0 || hidden(r))
        const send = owed.some(([r]) => questionGroups.sendRows.has(r))
        const questions = owed.flatMap(([, group]) => group)
        if (send || questions.length > 0) next.push({ key: "questions:chat", kind: "questions", questions, send })
      }
      pushTail()
      return { rows: next, held, drawnRows }
    }
    // A row a fold never hides: one an open question's stack (or its rest's Send) hangs off, or a message
    // holding a question's HOME card (lib/questionShadow placeQuestions). Every other naming draws the card
    // live too, and folds freely: the home is the newest sign-off naming it. Every sign-off of the stretch
    // is kept already (lib/stretchFolds), so this only catches a question asked where no sign-off names it.
    // Nor the done card Mark as done rides on (ThreadTranscript doneIdx): it is the sign-off the fold keeps
    // already, except where a thread ended on an empty ```done after a sign-off of another kind, and then
    // the card that files the thread away is the one the reader needs in view. Nor a message that shows
    // the human a picture: a worker only ever does that on purpose (lib/messagePictures). Nor a fork's
    // line (lib/forkDividers): it is Frizz's, not the worker's work, and it is the only place the original
    // says where it was forked, which a fold drew as a bare "Click to expand" (2026-12-04).
    const keeps = (i: number) => questionGroups.byRow.has(i) || placement.placed.has(messageRows[i].messageIndex) || messageRows[i].messageIndex === doneIdx || (pictures.has(messageRows[i].messageIndex) && !closedOnly?.(messageRows[i].messageIndex)) || forkDividerOf(messageRows[i].message) !== undefined
    // Which runs of rows each range hides, first: a shut fold's LEAD (the worker's first words) is drawn as
    // its words alone, its tool calls counted on the hairline under it, so the lead's row has to know.
    const shut = new Map<number, { end: number; key: string; range: FoldRange; to: number }>()
    const leads = new Set<number>()
    // A held row is one no fold hides (NOTHING FOLDS UNDER THE READER'S EYE, above), and a held lead keeps
    // its tool calls. `inView` is read off the page at most once, and only when a drawn row would hide.
    const held = new Set(heldRowsRef.current)
    const revealed = revealId === undefined ? undefined : messageRows.find((row) => row.message.sourceId === revealId)
    if (revealed) held.add(revealed.key)
    const drawnBefore = drawnRowsRef.current
    let inView: ReadonlySet<string> | null = null
    const holds = (r: number) => held.has(messageRows[r].key)
    let range = 0
    for (let i = 0; i < messageRows.length;) {
      const at = messageRows[i].messageIndex
      while (range < folds.length && folds[range].to < at) range++
      const fold = folds[range]
      let end = i
      if (fold && at >= fold.from) {
        while (end < messageRows.length && messageRows[end].messageIndex <= fold.to && !keeps(end) && !holds(end)) end++
      }
      const lead = fold?.lead !== undefined && i > 0 && messageRows[i - 1].messageIndex === fold.lead && !holds(i - 1) ? i - 1 : -1
      const key = `fold:${messageRows[i].key}`
      // One row standing in for one row hides nothing, unless the lead's calls fold with it. An OPEN fold
      // still claims its run, or the run's second row would start a fold of its own.
      if (end - i >= (lead >= 0 ? 1 : 2)) {
        if (!openFolds.has(key)) {
          const shown: number[] = []
          for (let r = lead >= 0 ? lead : i; r < end; r++) if (drawnBefore.has(messageRows[r].key)) shown.push(r)
          if (shown.length > 0 && document.visibilityState === "visible") {
            inView ??= rowKeysInView(transcriptRef.current)
            const seen = shown.filter((r) => inView?.has(messageRows[r].key))
            if (seen.length > 0) {
              for (const r of seen) held.add(messageRows[r].key)
              // The run again, without them: what is left of it may still fold.
              continue
            }
          }
          const to = end < messageRows.length && messageRows[end].messageIndex <= fold.to ? messageRows[end].messageIndex - 1 : fold.to
          shut.set(i, { end, key, range: fold, to })
          if (lead >= 0) leads.add(lead)
        }
        i = end
      } else i++
    }
    // What the next message row is measured against, where the row above it is not a message: a fold's
    // hairline, or a turn's changed files.
    let above: ChatMessage | null = null
    // The messages whose cards this list draws, as it goes: each turn's own come before its row.
    const drawn = new Set<string>()
    // A turn's row goes under the row its sign-off draws in (turnRows), or, where that row is inside a shut
    // fold, under the fold.
    const pushTurns = (from: number, to: number, after: ChatMessage) => {
      for (let r = from; r < to; r++) {
        for (const turn of turnRows.get(r) ?? []) {
          next.push({ key: `turn-changes:${messages[turn.start]?.sourceId ?? turn.start}`, kind: "turn-changes", turn, drawn, gap: under(messageGap(above ?? after, TURN_PROBE)) })
          above = TURN_PROBE
        }
      }
    }
    for (let i = 0; i < messageRows.length;) {
      const fold = shut.get(i)
      if (!fold) {
        const gap = above ? messageGap(above, messageRows[i].message) : messageRows[i].gap
        const message = messageRows[i].message
        if (leads.has(i)) pushMessage(i, gap, { ...message, tools: [], parts: (message.parts ?? []).filter((part) => part.kind !== "tools") })
        else {
          pushMessage(i, gap)
          if (message.sourceId) drawn.add(message.sourceId)
          drawnRows.add(messageRows[i].key)
        }
        above = null
        pushTurns(i, i + 1, message)
        i++
        continue
      }
      const counts = foldCounts(messages, { from: messageRows[i].messageIndex, to: fold.to, lead: leads.has(i - 1) ? fold.range.lead : undefined })
      next.push({ key: fold.key, kind: "fold", ...counts, gap: under(i === 0 ? 0 : messageGap(messageRows[i - 1].message, FOLD_PROBE)) })
      above = FOLD_PROBE
      pushTurns(i, fold.end, FOLD_PROBE)
      i = fold.end
    }
    pushTail()
    return { rows: next, held, drawnRows }
  }, [chat, chatClosed, doneIdx, earlierError, folds, hasEarlier, hasRuntimeRow, loadingEarlier, messageRows, messages, openFolds, pictures, placement, questionGroups, revealId, settledByRow, transcriptRef, transportFallback, turnRows, windowStart])
  // Each message row carries the object the last list drew while its message says the same thing
  // (sharedRows), so the memoized row only renders for a message a change touched.
  const sharedRowsRef = useRef<VirtualThreadRow[]>([])
  const rows = useMemo(() => (sharedRowsRef.current = sharedRows(sharedRowsRef.current, built.rows)), [built.rows])
  useLayoutEffect(() => {
    heldRowsRef.current = built.held
    drawnRowsRef.current = built.drawnRows
  }, [built])

  // THE SCROLLER HAS ONE OWNER AT A TIME. Every hold that writes the scroller across frames claims it here: a
  // thread opening on its landing or its full-screen hand-off, a fold opening, an earlier page landing, and
  // "Jump to latest" holding against momentum. A claim ends the one before it, and a move to the tail ends any
  // that would keep the reader elsewhere (releaseHoldsForTail), so two holds never write the scroller at once
  // and tail-follow has one thing to ask. Until 2026-11-29 each hold kept refs of its own, tail-follow checked
  // three of them, and each move to the tail kept its own list of which to cancel: the send's named the anchor
  // restore alone, so a reply sent inside a thread's 900ms opening hold was put back on the landing, 1,012px
  // above it (colinhacks/frizz#90). The head trim's restore is the one writer that claims nothing (see there).
  const claimRef = useRef<ScrollClaim | null>(null)
  // The rows mounted this frame only to be measured (THE ROWS ABOVE, MEASURED BEFORE THE READER REACHES THEM).
  const premeasureRef = useRef<string[]>([])
  const claimScroller = useCallback((spec: ScrollClaimSpec): ScrollClaim => {
    let pending = 0
    const claim: ScrollClaim = {
      tail: spec.tail,
      onCommit: spec.onCommit,
      prepend: spec.prepend,
      frame: (step) => {
        cancelAnimationFrame(pending)
        pending = requestAnimationFrame(() => {
          pending = 0
          if (claimRef.current === claim) step()
        })
      },
      end: () => {
        cancelAnimationFrame(pending)
        spec.end?.()
      },
    }
    const previous = claimRef.current
    claimRef.current = claim
    previous?.end()
    return claim
  }, [])
  // Lets go of a claim if it still holds the scroller: one a newer claim replaced is over already.
  const releaseClaim = useCallback((claim: ScrollClaim | null) => {
    if (!claim || claimRef.current !== claim) return
    claimRef.current = null
    claim.end()
  }, [])
  // WHERE THE READER LEFT THIS THREAD, if they moved in it and it has not moved since (lib/transcriptScrollMemory).
  // Only a thread at rest opens there: one whose turn is in flight opens on its tail, where the live line or
  // the prompt waiting on the human is, wherever the reader was.
  const rememberedPlace = () => (openAtRest && transcriptKey ? resolveRememberedTranscriptScroll(slug, epochRef.current, rows, messages) : null)
  // A thread at rest is still being put where it opens (lib/openLanding, or the reader's remembered row):
  // from the first render until the initial-scroll effect below lets go. State, because the virtualizer
  // reads it as an option. A thread that goes back to its tail is not held.
  const [opening, setOpening] = useState(() => openAtRest && rememberedPlace()?.kind !== "tail")
  const openingRef = useRef(opening)
  openingRef.current = opening
  // Tail-follow state, in refs because syncTailFollow and virtualizer callbacks must read CURRENT
  // values, not ones closed over from the render that scheduled them.
  const followingTailRef = useRef(true)
  // Which way the reader's own last scroll went, which picks how close to the bottom counts as attached
  // (tailFollowBand: 24px on the way down, the 4px epsilon after a scroll up). Set by syncTailFollow from the
  // scroller's movement under a gesture, and at once by the wheel, a finger and the scrolling keys; cleared
  // by every move that is not the reader's own scroll (a new transcript, "Jump to latest", a jump to the top
  // or to a question), so a band they earned scrolling down never outlives the scroll. A turn back up counts
  // only past REVERSAL_PX, so the wobble of a lifting finger keeps a reader going down (readerMovement).
  const readerScrollRef = useRef<ReaderScroll>(NO_READER_SCROLL)
  const tailBand = () => tailFollowBand(readerScrollRef.current.direction)
  // Active conditional-question expand/collapse transitions (RegisteredQuestionCards FollowUpRow).
  // While any is running — and through the trailing ResizeObserver pass right after it settles — the
  // transcript must not scroll or fire scroll events to follow the growth.
  const staticGrowthCountRef = useRef(0)
  const staticGrowthEndedAtRef = useRef(-Infinity)
  const staticGrowthActive = () =>
    staticGrowthCountRef.current > 0 || performance.now() - staticGrowthEndedAtRef.current < STATIC_GROWTH_SETTLE_MS
  const estimateRow = (index: number) => {
    const row = rows[index]
    if (!row) return 80
    if (row.kind === "head-anchor" || row.kind === "interactions") return 1
    if (row.kind === "queued-send-now") return 22
    if (row.kind === "earlier-history") return 42
    if (row.kind === "transport-fallback") return 76
    if (row.kind === "runtime-status") return 54
    if (row.kind === "questions") return 220
    if (row.kind === "settled-questions") return 140
    if (row.kind === "fold" || row.kind === "chat-fold" || row.kind === "sign-off-rule") return 28 + row.gap
    if (row.kind === "turn-changes") return 20 + row.gap
    return row.kind === "message" ? 108 + row.gap : 82 + row.gap
  }
  const [initialRect] = useState(() => {
    const scroller = transcriptRef.current
    if (scroller && scroller.clientWidth > 0 && scroller.clientHeight > 0) {
      return { width: scroller.clientWidth, height: scroller.clientHeight }
    }
    if (lastTranscriptRect) return lastTranscriptRect
    if (typeof window !== "undefined") return { width: 720, height: Math.max(300, window.innerHeight - 160) }
    return { width: 0, height: 0 }
  })
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => transcriptRef.current,
    getItemKey: (index) => rows[index]?.key ?? index,
    estimateSize: estimateRow,
    initialRect,
    // THE FIRST FRAME IS DRAWN WHERE THE THREAD OPENS. The library reads this once, for its first range,
    // and puts the scroller there when it attaches, so a thread mounts the rows around its landing
    // (lib/openLanding) or its tail and paints them first. Without it (and without `initialRect`) a
    // running thread mounted rows 0..N and painted blank while waiting for the scroll event to catch up,
    // and a tail revisit mounted only `overscan` rows at the very bottom. An estimate, from estimates:
    // the measuring pass and initial-scroll effect below measure the real rows before paint.
    initialOffset: () => {
      const remembered = rememberedAnchor(rememberedPlace(), initialRect.height)
      const landing = openAtRest && transcriptKey && !remembered ? landingRows(rows, messages, lastAgentIdx) : null
      const landingIndex = landing
        ? (landing.steerLeads ? -1 : [landing.steer, landing.signOff, landing.fallback].find((index) => index >= 0) ?? -1)
        : -1
      return initialTranscriptOffset({
        openAtRest,
        hasTranscriptKey: Boolean(transcriptKey),
        remembered,
        landingIndex,
        rowCount: rows.length,
        estimateRow,
        padPx: TRANSCRIPT_PAD_PX,
        viewportHeight: initialRect.height,
      })
    },
    overscan: 8,
    // A PREPEND KEEPS THE READER'S ROW MOUNTED. "Load earlier" inserts a whole page above the row the
    // reader is looking at, so in the commit that lands it the visible range (still computed for the old
    // offset, near 0) holds the new page's first rows and not theirs. Rendering the anchored row and the
    // rows under it as well lets the prepend's layout effect find it in the DOM and put it back under
    // the reader's eye before that commit paints — instead of a frame of the wrong page, or of nothing.
    // A live trim can take the anchored row in that same commit, so the first row under it that is left,
    // which the head-trim restore anchors on instead, is the one kept.
    rangeExtractor: (range) => {
      let indexes = defaultRangeExtractor(range)
      if (premeasureRef.current.length > 0) {
        const measuring = premeasureRef.current.map((key) => rows.findIndex((row) => row.key === key)).filter((index) => index >= 0)
        indexes = [...new Set([...measuring, ...indexes])].sort((a, b) => a - b)
      }
      const pending = claimRef.current?.prepend
      let anchor = -1
      if (pending?.hoistedQuestion) {
        const qid = pending.hoistedQuestion.id
        anchor = rows.findIndex((row) =>
          (row.kind === "questions" && row.questions.some((q) => q.id === qid))
          || (row.kind === "message" && placementRef.current.placed.get(row.messageIndex)?.some((q) => q.id === qid)),
        )
      }
      if (anchor < 0) {
        for (const key of pending ? [pending.rowKey, ...pending.under.map((place) => place.rowKey)] : []) {
          anchor = rows.findIndex((row) => row.key === key)
          if (anchor >= 0) break
        }
      }
      if (anchor < 0) return indexes
      const extra: number[] = []
      for (let i = Math.max(0, anchor - 2); i <= Math.min(rows.length - 1, anchor + 24); i++) extra.push(i)
      return [...new Set([...indexes, ...extra])].sort((a, b) => a - b)
    },
    paddingStart: TRANSCRIPT_PAD_PX,
    paddingEnd: TRANSCRIPT_PAD_PX,
    anchorTo: "end",
    // NO `followOnAppend`. The tail follow is syncTailFollow's, below, on every commit; the library's own
    // follow fired on exactly one event here — the runtime-status row (or a queued bubble) being APPENDED,
    // the only time the last row's key changes — and it follows by `scrollToEnd`, which is
    // `scrollToIndex(count - 1)` plus a reconcile loop that re-aims at THAT INDEX on each frame until the
    // offset holds still. A turn that starts outside this tab appends the Working row on the board's
    // `running` delta and inserts its "Agent rested" hairline and the human's bubble ABOVE that row on the
    // transcript push ~25ms later, so on a run where the loop was still alive the index it held now
    // named the hairline: it scrolled a reader at the tail up to that row's end — 69px, the hairline's
    // 108px estimate less its 39px — and left them detached under "Jump to latest" for the whole turn,
    // reply included. 4 of 180 scripted turn starts on a tall thread at 820x900 and 17 of 40 on a short
    // one at 1400x900 (2026-10-13), every one written by `reconcileScroll`; 0 of 180 without it.
    // syncTailFollow follows by the scroller's own height, so it has no index to go stale. (The option
    // came with the virtualized view, 2026-07-21, three days before syncTailFollow replaced what it was
    // for; it had been a second, redundant follower ever since.)
    // …EXCEPT WHILE A THREAD AT REST IS OPENING (`opening`, below). `anchorTo: "end"` also keeps a list
    // that is within this threshold of its end AT its end as rows measure, and every list is within it on
    // its first commit, when its rows are still estimates shorter than the pane. So the first measuring
    // pass walked a thread that had just opened at its top down to its tail (0 to 480 of 484px on a stack,
    // 2026-11-18), a frame before the landing could put it back. No offset is within -1 of the end.
    scrollEndThreshold: opening || staticGrowthActive() || !followingTailRef.current ? -1 : tailBand(),
    // THE SWALLOWED WHEEL NOTCH — why scrolling back through a long thread stutters.
    //
    // A row above the reader that has never been measured mounts at its ESTIMATE and then corrects to
    // its real height, which on this transcript is routinely 300-750px against a 108px estimate. Every
    // one of those corrections makes the virtualizer compensate, and its compensation is written as
    // `scrollTo(getScrollOffset() + delta)` — where `getScrollOffset()` is the virtualizer's own CACHED
    // offset, refreshed only when a scroll EVENT runs. The event fires at the top of the frame and the
    // ResizeObserver that triggers the correction fires at the bottom of it, so anything the reader
    // scrolled in between — every compositor-driven wheel notch — is simply not in that cached value.
    // The correction therefore lands at (where the reader WAS) + delta and throws their scroll away.
    // Measured by replaying a real transcript (verify-full-scroll-jitter.mjs): 34 of 196 upward frames
    // moved the content 0px instead of the 40px asked for, and a wrapped `scrollTo` caught writes
    // landing 84px BEHIND the live offset while every correction in flight was positive.
    //
    // So apply a correction as what it actually is — a RELATIVE nudge against wherever the reader has
    // got to — and leave real destinations (`scrollToEnd`, `scrollToIndex`) absolute. `adjustments` is
    // set only on the correction path, and is a per-call delta: virtual-core folds it into its cached
    // offset and resets it to 0 immediately after each call, so it never accumulates across calls.
    //
    // AND A CORRECTION NEVER RUNS INTO A BOX ONE RENDER BEHIND. The library also measures a row the moment
    // React attaches it, before this commit's measuring pass (THE STALE FRAME) can grow the content box to
    // fit, so a correction for a row above that grew was cut off at the old bottom. A reader on the tail of
    // a thread whose rows above an iPhone measures while they rest (THE ROWS ABOVE, MEASURED BEFORE THE
    // READER REACHES THEM) was left 757px above it, under "Jump to latest". So the box takes the height
    // the sizes now add up to first, as the measuring pass does.
    scrollToFn: (offset, { adjustments, behavior }, instance) => {
      const element = instance.scrollElement
      if (!element) return
      const content = contentRef.current
      if (adjustments !== undefined && content && content.offsetHeight < instance.getTotalSize()) content.style.height = `${instance.getTotalSize()}px`
      element.scrollTo({ top: adjustments === undefined ? offset : element.scrollTop + adjustments, behavior })
      // AND A CORRECTION IS SPENT THE MOMENT IT IS WRITTEN. virtual-core zeroes its pending adjustment after
      // a correction it applies at once, and otherwise only on the next scroll event. On iOS it HOLDS a
      // correction back while it thinks a scroll is moving, which our own writes during the opening hold
      // look like, and then hands the whole held sum over here without zeroing it. A write that moved
      // nothing (the hold puts the reader back, or the bottom clamps it) fires no scroll event, so the sum
      // stayed pending and rode along with the next row the premeasure sized: the reader's row slid 56px
      // just after the hold let go. So zero it here and give the library the offset that was actually
      // reached, which is also what a correction cut short by the clamp should leave it believing.
      if (adjustments !== undefined) {
        ;(instance as unknown as { scrollAdjustments: number }).scrollAdjustments = 0
        instance.scrollOffset = element.scrollTop
      }
    },
  })
  const [atEnd, setAtEnd] = useState(true)
  const holdForStaticGrowth = useCallback(() => {
    staticGrowthCountRef.current += 1
    followingTailRef.current = false
    virtualizer.options.scrollEndThreshold = -1
    let released = false
    return () => {
      if (released) return
      released = true
      staticGrowthCountRef.current = Math.max(0, staticGrowthCountRef.current - 1)
      staticGrowthEndedAtRef.current = performance.now()
    }
  }, [virtualizer])
  const tailHeightRef = useRef(-1)
  const tailViewportRef = useRef(-1)
  // The scrollTop at the last reconciliation, which the reader's direction is read against.
  const tailScrollTopRef = useRef(-1)
  const readerScrollUntilRef = useRef(0)
  // When the reader last touched the scroller (a wheel, a touch, a key), for the restores that must yield
  // to a gesture made AFTER they began rather than to one still in its 700ms window.
  const readerInputAtRef = useRef(0)
  // And when a finger last moved it: a fling may still be running for a while after (holdAgainstMomentum).
  const touchInputAtRef = useRef(-Infinity)
  // The virtualizer's total-size box. Its height IS getTotalSize(), so observing it catches every way
  // the transcript can grow: a row inserted at its estimate, and each later measurement correction. (Or,
  // while a turn runs, the height it is held at under a reader who is not following: tailHold.)
  const contentRef = useRef<HTMLDivElement>(null)
  // THE HOLD UNDER A READER WHO IS NOT FOLLOWING (lib/virtualTranscript tailHold): where the held bottom
  // stands, null for none, and where the box's bottom and the bottom of the reader's view stood at the last
  // reconciliation, which a render reads to decide whether a shrink would pull the reader down. A render
  // must not read the layout itself: the read would clamp the scroller to the shrunken box before the hold
  // could stop it.
  //
  // Each is a distance below the START of a row, the last one above the tail's furniture (the row a reply
  // lands under), never a height: on a thread past the window's cap every reply also drops a message off the
  // head (the head trim, below), and a bottom kept as a height slid that message's height further below the
  // rows: a hold started in the commit a reply landed in stood 45px under the place the reader had left
  // (phone fixture), and one held across replies would have grown its strip of nothing instead of filling
  // it. Kept below a row, each moves with the rows above it, and only what lands under the row fills the hold.
  const holdRef = useRef<{ key: string; offset: number } | null>(null)
  const lastPlaceRef = useRef<{ key: string; box: number; reader: number } | null>(null)
  const turnRunningRef = useRef(false)
  turnRunningRef.current = runtimeTail.state.showWorking
  // Where the row keyed `key` starts in `list`. `getTotalSize` first: it is what brings the public
  // measurement cache up to date. `shift` is how far the rows above a row have changed height in a pass that
  // has not handed their sizes to the virtualizer yet (the stale frame, below).
  const rowStart = (list: VirtualThreadRow[], key: string, shift: (index: number) => number = () => 0): number | undefined => {
    let index = list.length - 1
    while (index >= 0 && list[index].key !== key) index--
    if (index < 0) return undefined
    virtualizer.getTotalSize()
    const start = virtualizer.measurementsCache[index]?.start
    return start === undefined ? undefined : start + shift(index)
  }
  // `estimated`: a render, whose total still counts a row that just mounted at its estimated height. The hold
  // keeps through it: a reply estimated 60px taller than it drew let the hold go in the render, and only a
  // fresh start in the same commit put the box back, which a reader still flinging would not have had.
  const heldHeight = (natural: number, list: VirtualThreadRow[], estimated: boolean, shift?: (index: number) => number) => {
    const hold = holdRef.current
    const holdStart = hold ? rowStart(list, hold.key, shift) : undefined
    const place = lastPlaceRef.current
    const placeStart = place ? rowStart(list, place.key, shift) : undefined
    const next = tailHold({
      natural,
      hold: hold && holdStart !== undefined ? holdStart + hold.offset : 0,
      boxHeight: place && placeStart !== undefined ? placeStart + place.box : -1,
      readerBottom: place && placeStart !== undefined ? placeStart + place.reader : -1,
      estimated,
      canStart: turnRunningRef.current && !followingTailRef.current && !openingRef.current && claimRef.current === null
        && performance.now() >= readerScrollUntilRef.current && !staticGrowthActive(),
    })
    if (next === 0) {
      holdRef.current = null
      return natural
    }
    // Started: at the box's bottom as the last reconciliation left it, which is the place it reads from.
    if (holdStart === undefined && place) holdRef.current = { key: place.key, offset: place.box }
    return Math.max(natural, next)
  }
  // Every move that puts the reader somewhere lets go of it at once: "Jump to latest", the jump to the top, to
  // a question, a new transcript.
  const letGoOfTailHold = () => {
    if (!holdRef.current) return
    holdRef.current = null
    const content = contentRef.current
    if (content) content.style.height = `${virtualizer.getTotalSize()}px`
  }
  const tailReadyRef = useRef(false)
  const readerMovedRef = useRef(false)
  const nearTopLoadArmedRef = useRef(true)
  const initialTranscriptKeyRef = useRef<string | undefined>(undefined)
  // THE HEAD TRIM (see the layout effect below). `readerAnchorRef` is refreshed at the END of every
  // tail-follow pass, so a layout effect that runs BEFORE that pass still reads the PREVIOUS commit's
  // position — which is exactly the place a head trim has to put the reader back.
  const readerAnchorRef = useRef<(RowPlace & { fallback?: RowPlace }) | null>(null)
  const firstMessageKeyRef = useRef<string | undefined>(undefined)
  // Where the reader stands in the thread's one sign-off, read as `readerAnchorRef` is (THE SIGN-OFF, HELD, below).
  const signOffPlaceRef = useRef<SignOffPlace | null>(null)
  const signOffAtRef = useRef<string | undefined>(undefined)
  const signOffClaimRef = useRef<ScrollClaim | null>(null)
  const syncTailFollowRef = useRef(() => {})
  // Where a content row stands in the pane, and the next few mounted under it (see PrependAnchor).
  // Anchors on any stable content row (`message`, `questions`, `settled-questions`) — not messages alone:
  // `questions:head` renders ABOVE all prepended messages and can be taller than the pane, so skipping it
  // anchored on an off-screen message below it and yanked a reader scrolled to the top halfway down the
  // page every time an earlier page loaded below `questions:head`.
  const readPrependAnchor = useCallback((rowKey: string): Omit<PrependAnchor, "index" | "beforeCursor" | "windowStart"> | null => {
    const scroller = transcriptRef.current
    if (!scroller) return null
    const scrollerTop = scroller.getBoundingClientRect().top
    const anchors = Array.from(scroller.querySelectorAll<HTMLElement>("[data-transcript-prepend-anchor]"))
    const at = anchors.findIndex((element) => element.dataset.transcriptRowKey === rowKey)
    if (at < 0) return null
    const place = (element: HTMLElement): RowPlace => ({
      rowKey: element.dataset.transcriptRowKey ?? "",
      viewportTop: element.getBoundingClientRect().top - scrollerTop,
    })
    if (rowKey === "questions:head") {
      // `questions:head` is never removed by a live head-trim, so never fall back to off-screen rows below
      // it. Record its topmost visible question card so if the earlier page brings in the asking rest, the
      // restore follows that card to its in-place row.
      const cards = Array.from(anchors[at].querySelectorAll<HTMLElement>("[data-question-id]"))
      const card = cards.find((element) => element.getBoundingClientRect().bottom > scrollerTop + 1) ?? cards[0]
      const hoistedQuestion = card?.dataset.questionId
        ? { id: card.dataset.questionId, viewportTop: card.getBoundingClientRect().top - scrollerTop }
        : undefined
      return { ...place(anchors[at]), under: [], hoistedQuestion }
    }
    const under = anchors.slice(at + 1, at + 9).map((element) => {
      const below = place(element)
      return { ...below, index: rowsRef.current.findIndex((row) => row.key === below.rowKey) }
    })
    return { ...place(anchors[at]), under, hoistedQuestion: undefined }
  }, [transcriptRef])

  // The topmost visible content row in the pane, as a prepend anchor target.
  const capturePrependAnchor = useCallback((): Omit<PrependAnchor, "beforeCursor" | "windowStart"> | null => {
    const scroller = transcriptRef.current
    if (!scroller) return null
    const scrollerTop = scroller.getBoundingClientRect().top
    const firstVisible = Array.from(scroller.querySelectorAll<HTMLElement>("[data-transcript-prepend-anchor]"))
      .find((element) => element.getBoundingClientRect().bottom > scrollerTop + 1)
    const rowKey = firstVisible?.dataset.transcriptRowKey
    const place = rowKey ? readPrependAnchor(rowKey) : null
    if (!rowKey || !place) return null
    return { ...place, index: rowsRef.current.findIndex((row) => row.key === rowKey) }
  }, [readPrependAnchor, transcriptRef])

  // A TRANSCRIPT THAT HAS UNMOUNTED NEVER TOUCHES THE SCROLLER AGAIN. The scroller is ThreadView's, and the
  // phone's full-screen page keeps it for the next thread's transcript, which mounts in the same commit; this
  // one's observers and listener are let go only after that commit, and in the gap they read the next
  // thread's rows as this one's. Tail-follow then recorded the next thread's tail as this one's place:
  // back on a thread left mid-way, the reader found its tail, 3 times in 6 on a stack (2026-11-27). Set
  // in a layout effect, whose cleanup runs inside the commit, before any of those callbacks can; a hold's
  // frames, which write the scroller too, end there for the same reason, and so does "Jump to latest"'s hold
  // against momentum, since the scroller it froze is the one the next thread's transcript gets.
  const aliveRef = useRef(true)
  useLayoutEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      releaseClaim(claimRef.current)
    }
  }, [releaseClaim])

  // THE JUMP STOPS THE SCROLL IT INTERRUPTED. "Jump to latest" pressed while a trackpad flick or a touch
  // fling is still carrying the reader up put them on the tail, and the momentum carried on from there: it
  // is the browser's, not ours, and a programmatic scroll does not end it, so the reader landed on the tail
  // and was carried straight back up (a headless touch fling jumped to the tail mid-flight came to rest
  // 1,092px above it, 2026-11-28; jumpToLatestMomentum.e2e.test.ts). A scroller that cannot scroll ends a
  // fling, and drops a trackpad's momentum events for as long as they arrive, so the jump holds it with
  // `overflow-y: hidden` until the momentum is spent. The gutter stays reserved
  // (styles.css, `scrollbar-gutter: stable`), so nothing reflows, and a write of our own still scrolls it.
  // And `overscroll-behavior-y: none` for as long: a wheel that starts while the scroller cannot scroll
  // passes it by for the page, and macOS rubber-banded the whole app with every one (up to 8px down and
  // back, replayed wheel events in headless Chromium, 2026-11-27).
  // A new gesture ends the hold at once: a touch, a press, or a wheel that turns or picks up again.
  // The phone header's jump to the top is the same at the other end, but for two things. A wheel that turns
  // can only be on its way up, where there is nowhere to go, so it ends nothing. And what the virtualizer saved
  // up meanwhile goes with the hold (jumpToTop says why): a fling's last frame off the top has it measure rows
  // above the reader. `settled` runs once the hold has run out on its own.
  const holdAgainstMomentum = useCallback((scroller: HTMLElement, end: "tail" | "top", settled?: () => void) => {
    let timer = 0
    const claim = claimScroller({
      tail: end === "tail" ? "pin" : "top",
      end: () => {
        window.clearTimeout(timer)
        scroller.removeEventListener("wheel", onWheel)
        scroller.removeEventListener("touchstart", release)
        scroller.removeEventListener("pointerdown", release)
        scroller.style.overflowY = overflowY
        scroller.style.overscrollBehaviorY = overscrollBehaviorY
        if (end === "top" && aliveRef.current) virtualizer.scrollToOffset(scroller.scrollTop, { behavior: "instant" })
      },
    })
    // Read once the claim is in: a hold from an earlier press has put back what it set.
    const { overflowY, overscrollBehaviorY } = scroller.style
    const release = () => releaseClaim(claim)
    const started = performance.now()
    let lastWheel = started
    let lastDelta = Infinity
    // A touch fling reaches the page as nothing at all: no wheel events, and no scroll while the hold stops it.
    // Nor does stopping it always end it. Held for the minimum, one fling in eight picked up where it was the
    // moment the scroller could scroll again, and carried the reader 390-470px back off the tail (the board at a
    // phone's width in headless Chromium, 16 presses on main and 16 here, 2026-11-30). So after a finger moved
    // the scroller the hold waits out the longest fling; the reader's next touch still ends it at once.
    const flinging = started - touchInputAtRef.current < JUMP_MOMENTUM_MAX_MS
    const onWheel = (event: WheelEvent) => {
      const delta = Math.abs(event.deltaY)
      if ((end === "tail" && event.deltaY > 0) || delta > lastDelta * 1.5 + 2) return release()
      lastWheel = performance.now()
      lastDelta = delta
    }
    // A hold that runs out on its own leaves no reader gesture behind. Each wheel it dropped still reached
    // the reader-intent listener, which opened the 700ms window that tells tail-follow the reader moved,
    // so a running thread that grew in the ~600ms after the hold detached a reader sitting on the tail and
    // brought "Jump to latest" back. The jump cleared that window for this reason, and the dropped
    // momentum must not reopen it. A hold a new gesture ends keeps it: that gesture is the reader's.
    const check = () => {
      const now = performance.now()
      if (now - started >= JUMP_MOMENTUM_MAX_MS || (!flinging && now - started >= JUMP_MOMENTUM_MIN_MS && now - lastWheel >= JUMP_MOMENTUM_QUIET_MS)) {
        readerScrollUntilRef.current = 0
        release()
        settled?.()
      } else timer = window.setTimeout(check, 16)
    }
    scroller.style.overflowY = "hidden"
    scroller.style.overscrollBehaviorY = "none"
    scroller.addEventListener("wheel", onWheel, { passive: true })
    scroller.addEventListener("touchstart", release, { passive: true })
    scroller.addEventListener("pointerdown", release, { passive: true })
    timer = window.setTimeout(check, 16)
  }, [claimScroller, releaseClaim, virtualizer])

  // A WHEEL OVER "JUMP TO LATEST" SCROLLS THE TRANSCRIPT UNDER IT. The pill floats outside the scroller, so
  // every wheel that reached it scrolled nothing: a reader wheeling up from the tail brought it back under the
  // pointer with the first notch, and the rest stopped dead there (ten 40px notches moved the transcript 40px,
  // in headless Chromium, 2026-11-30). The scroller's own listeners — the reader's intent, a hold against
  // momentum — read the wheel first, then it moves by it, unless a hold has stopped it scrolling. A sideways
  // swipe and a pinch are left to the browser. A touch drag that starts on the pill still scrolls nothing.
  const passWheelToTranscript = useCallback((event: WheelEvent) => {
    const scroller = transcriptRef.current
    if (!scroller || event.ctrlKey || event.deltaY === 0) return
    event.preventDefault()
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 40 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? scroller.clientHeight : 1
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaX: event.deltaX, deltaY: event.deltaY, deltaMode: event.deltaMode }))
    if (scroller.style.overflowY !== "hidden") scroller.scrollBy({ top: event.deltaY * unit, behavior: "instant" })
  }, [transcriptRef])

  const requestEarlier = useCallback(() => {
    const captured = capturePrependAnchor()
    if (captured) {
      // Claimed from the ask, not the landing: `index`, `beforeCursor` and `windowStart` record where
      // pagination stood while the page is on its way (see prependPageLanded), and tail-follow must not
      // reconcile a height the page is about to change.
      claimScroller({
        tail: "aside",
        prepend: { ...captured, beforeCursor: beforeCursorRef.current, windowStart: windowStartRef.current },
      })
    }
    loadEarlier()
  }, [capturePrependAnchor, claimScroller, loadEarlier])

  // Put a message back at a given HEIGHT ON SCREEN — window coordinates, not an offset within the
  // scroller, because the hand-off measured the reader's place in a surface whose scroller starts
  // somewhere else entirely.
  //
  // Deliberately NOT clamped into the pane. The anchor is the topmost message the reader could see, so
  // it is usually running off the top of their view with the thing they are actually reading below it;
  // pinning its top edge to the pane instead pushed the whole screen down by however much of it was
  // already scrolled past — measured at 226px on a 900px window, which is the layout shift this is
  // here to remove. Landing it exactly where it was leaves every line at the height it already had,
  // and the part above the pane is clipped here exactly as it was clipped there.
  // Whether the message is mounted, and so was put there.
  const alignToScreenTop = useCallback((candidate: FullscreenAnchorCandidate): boolean => {
    const scroller = transcriptRef.current
    if (!scroller) return false
    const node = (candidate.sourceId !== undefined
      ? Array.from(scroller.querySelectorAll<HTMLElement>("[data-transcript-source-id]"))
          .find((element) => element.dataset.transcriptSourceId === candidate.sourceId)
      : undefined)
      ?? (candidate.rowKey !== undefined
        ? Array.from(scroller.querySelectorAll<HTMLElement>("[data-transcript-row-key]"))
            .find((element) => element.dataset.transcriptRowKey === candidate.rowKey)
        : undefined)
    if (!node) return false
    scroller.scrollTop += node.getBoundingClientRect().top - candidate.screenTop
    return true
  }, [transcriptRef])

  // The rows as the newest commit has them: the opening landing outlives the render it began in.
  const rowsRef = useRef(rows)
  useLayoutEffect(() => { rowsRef.current = rows })

  // THE ROWS ABOVE, MEASURED BEFORE THE READER REACHES THEM — on an iPhone or iPad (lib/iosWebKit).
  //
  // A row above the reader that has never been measured mounts at its estimate and corrects to its real
  // height, 300-750px against 108 here (THE SWALLOWED WHEEL NOTCH, above). Everywhere else the virtualizer
  // moves the scroll by the difference in the frame that measures the row, and nothing on screen moves.
  // Safari on iOS runs a flick's glide itself and drops a scroll position the page writes during it, so
  // there the library saves each correction up and applies the sum 150ms after the scroll ends. The reader
  // saw both halves: the content lurched by each row's difference while it glided, then jumped back by all
  // of them at once after it stopped — 1,070px in iOS 27 Safari, one flick up the scroll-back fixture, and
  // 1,712px headless on the library's iOS path (2026-11-30).
  //
  // So on iOS the rows above the reader are measured while nothing scrolls, a few a frame, mounted out of
  // sight above the pane, where the correction lands in the frame that measures them (the measuring pass,
  // THE STALE FRAME, below). A flick then glides past rows of known height. And a correction that comes
  // due while the reader's finger, or the glide it left, is moving the scroll — a row they reached before
  // it was measured, a page that landed mid-flick — is dropped rather than saved: the content has already
  // moved under them by then, and moving it back once they stop is the jump. A correction during a scroll
  // the page made itself (a correction just before it, the tail follow) is applied in its frame, as
  // everywhere else (THE PAGE'S OWN SCROLL HOLDS NOTHING BACK, below). Dropping those lost 757px at the tail
  // of a thread that had just opened, which left the reader under "Jump to latest". Android and the desktop
  // correct in the frame and need none of this, so none of it runs there.
  const iosTouchRef = useRef({ finger: false, liftedAt: -Infinity, lastScrollAt: -Infinity })
  // The reader's finger is moving the scroll, or the glide it left is: a finger on the screen, or a lift
  // under 150ms ago with every scroll since then under 150ms after the one before (the library's own quiet
  // period for a scroll's end, isScrollingResetDelay).
  const readerTouchScrolling = useCallback(() => {
    const touch = iosTouchRef.current
    if (touch.finger) return true
    if (performance.now() - Math.max(touch.liftedAt, touch.lastScrollAt) < 150) return true
    touch.liftedAt = -Infinity
    return false
  }, [])
  // THE PAGE'S OWN SCROLL HOLDS NOTHING BACK. The library saves a correction up while ANY scroll is in flight,
  // and it cannot tell the reader's from the page's: every correction it writes is a scroll, so it reads as
  // scrolling for 150ms after each one. A batch of rows above the reader measures over more than one pass (a
  // row's first measurement, then the observer's, then a picture or a highlighted code block settling), so
  // the first pass's corrections were written and every later one was held back: the reader's row drew
  // 200-500px down the pane for 150ms and jumped back. An iPhone recorded it on nearly every open of a long
  // thread at rest (logs/open-jumps.jsonl, 2026-12-04 to 12-08: 267px, 392px, 534px), and a headless open of
  // a copy of one did it twice in its first 2.2s (472px, then 267px). Safari drops a write only while a
  // flick glides, so a correction is held back only while the reader's finger or its glide moves the scroll,
  // or while a smooth jump the page asked for (to a question, to a comment) is on its way, which an instant
  // write would cut short (lib/smoothScroll). Otherwise it is written in the frame that asked for it, which is
  // what the library's own flush writes.
  const holdCorrections = useCallback(() => readerTouchScrolling() || smoothScrollInFlight(transcriptRef.current), [readerTouchScrolling, transcriptRef])
  useLayoutEffect(
    () => (isIOSWebKit() ? applyHeldCorrectionsUnlessReaderScrolls(virtualizer, holdCorrections) : undefined),
    [holdCorrections, virtualizer],
  )
  // When the premeasure waits: any scroll in flight, the page's own included (the library's `isScrolling`,
  // though a correction during the page's own scroll is no longer held back, above), a finger down, or the
  // glide one left.
  const iosHoldsCorrections = useCallback(
    () => isIOSWebKit() && (virtualizer.isScrolling || readerTouchScrolling()),
    [readerTouchScrolling, virtualizer],
  )
  // The library's default — first measure above the fold, or a re-measure ENTIRELY above the fold while
  // not scrolling back (an already-measured item that merely spans the fold changes size below the anchor,
  // e.g. a conditional question expanding inside a tall message, so adjusting scrollTop would drag the
  // viewport down) — except while a conditional follow-up is transitioning or the reader's touch moves the
  // scroll on iOS.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
    if (staticGrowthActive()) return false
    const scrollOffset = instance.scrollOffset ?? 0
    const firstMeasure = !instance.itemSizeCache.has(item.key)
    const aboveFold = firstMeasure
      ? item.start < scrollOffset
      : item.start + (instance.itemSizeCache.get(item.key) ?? item.size) <= scrollOffset && instance.scrollDirection !== "backward"
    return aboveFold && !(isIOSWebKit() && readerTouchScrolling())
  }
  // Mounted once to be measured already, for a row whose estimate was exact and so never entered the cache.
  const premeasuredRef = useRef(new Set<string>())
  const premeasureFrameRef = useRef(0)
  const [, setPremeasureStep] = useState(0)
  const premeasureStep = useCallback(() => {
    premeasureFrameRef.current = 0
    if (!aliveRef.current) return
    const next: string[] = []
    if (!iosHoldsCorrections()) {
      // A hold has the scroller (the opening landing, an earlier page, Jump to latest): it ends without
      // a commit, so look again shortly rather than waiting for the reader's next move.
      if (claimRef.current) {
        window.setTimeout(() => schedulePremeasureRef.current(), 200)
      } else {
        const rows = rowsRef.current
        for (let index = (virtualizer.getVirtualItems()[0]?.index ?? 0) - 1; index >= 0 && next.length < PREMEASURE_ROWS_PER_BATCH; index--) {
          const key = rows[index]?.key
          if (key && !virtualizer.itemSizeCache.has(key) && !premeasuredRef.current.has(key)) next.push(key)
        }
      }
    }
    if (next.length === 0 && premeasureRef.current.length === 0) return
    for (const key of next) premeasuredRef.current.add(key)
    premeasureRef.current = next
    setPremeasureStep((step) => step + 1)
  }, [iosHoldsCorrections, virtualizer])
  const schedulePremeasureRef = useRef(() => {})
  schedulePremeasureRef.current = () => {
    if (!isIOSWebKit() || premeasureFrameRef.current) return
    premeasureFrameRef.current = requestAnimationFrame(premeasureStep)
  }
  // After every commit: the reader may have just come to rest (the library re-renders when a scroll ends).
  useEffect(() => schedulePremeasureRef.current())
  useEffect(() => () => cancelAnimationFrame(premeasureFrameRef.current), [])
  useEffect(() => {
    const scroller = transcriptRef.current
    if (!scroller || !isIOSWebKit()) return
    // The same events the library listens to for this, on the same scroller: a touchcancel ends nothing.
    const down = () => { iosTouchRef.current.finger = true }
    // A tap scrolls nothing, so nothing re-renders once the finger has been up long enough: ask then.
    const lift = () => {
      iosTouchRef.current = { finger: false, liftedAt: performance.now(), lastScrollAt: -Infinity }
      window.setTimeout(() => schedulePremeasureRef.current(), 160)
    }
    const glide = () => {
      if (readerTouchScrolling()) iosTouchRef.current.lastScrollAt = performance.now()
    }
    scroller.addEventListener("touchstart", down, { passive: true })
    scroller.addEventListener("touchend", lift, { passive: true })
    scroller.addEventListener("scroll", glide, { passive: true })
    return () => {
      scroller.removeEventListener("touchstart", down)
      scroller.removeEventListener("touchend", lift)
      scroller.removeEventListener("scroll", glide)
    }
  }, [readerTouchScrolling, transcriptRef])

  // Where the reader is actually looking: the first stable content row whose box reaches the pane top,
  // and the offset it sits at. Skips chrome sentinels (`head-anchor`, `earlier-history`) and unstable
  // leading fold keys so head-trim preservation and scroll memory still work in the top ~85px; also
  // records the next content row as a fallback in case a live head-trim drops the topmost row itself.
  const captureReaderAnchor = useCallback((): (RowPlace & { fallback?: RowPlace }) | null => {
    const scroller = transcriptRef.current
    if (!scroller) return null
    const scrollerTop = scroller.getBoundingClientRect().top
    const contentRows = Array.from(scroller.querySelectorAll<HTMLElement>("[data-transcript-prepend-anchor]"))
    const at = contentRows.findIndex((element) => element.getBoundingClientRect().bottom > scrollerTop + 1)
    if (at >= 0) {
      const first = contentRows[at]
      const rowKey = first.dataset.transcriptRowKey
      if (rowKey) {
        const next = contentRows[at + 1]
        const nextKey = next?.dataset.transcriptRowKey
        return {
          rowKey,
          viewportTop: first.getBoundingClientRect().top - scrollerTop,
          ...(next && nextKey ? { fallback: { rowKey: nextKey, viewportTop: next.getBoundingClientRect().top - scrollerTop } } : {}),
        }
      }
    }
    const first = Array.from(scroller.querySelectorAll<HTMLElement>("[data-transcript-row-key]"))
      .find((element) => element.getBoundingClientRect().bottom > scrollerTop + 1)
    const rowKey = first?.dataset.transcriptRowKey
    if (!first || !rowKey) return null
    return { rowKey, viewportTop: first.getBoundingClientRect().top - scrollerTop }
  }, [transcriptRef])

  useLayoutEffect(() => {
    if (!transcriptKey || rows.length === 0 || initialTranscriptKeyRef.current === transcriptKey) return
    initialTranscriptKeyRef.current = transcriptKey
    tailReadyRef.current = false
    readerMovedRef.current = false
    readerScrollRef.current = NO_READER_SCROLL
    letGoOfTailHold()
    nearTopLoadArmedRef.current = true
    // ONE FRAME CHAIN, ENDED ONLY BY A NEW TRANSCRIPT OR THE UNMOUNT. This effect re-runs whenever the row
    // count moves (the status row, a question's card) and returns at once, because the key is the same. So
    // it has no cleanup: until 2026-11-18 the landing waited a frame and the cleanup cancelled that frame,
    // which left a thread whose row count moved inside it with no landing at all, on its tail (read off
    // the code, never caught on a stack). Each hold below claims the scroller, which ends a hold from the
    // transcript before.
    // THE FULLSCREEN HAND-OFF. The door records which message the reader had at the top of the card or
    // drawer it was pressed in (lib/fullscreenHandoff); land on THAT instead of the tail, so expanding a
    // thread reads as the same page getting bigger rather than a jump to the end of a conversation the
    // reader was deliberately not at. Absent, stale, or aimed at a message this window does not hold,
    // the landing below is still the answer — and it always is when the reader could already see the end,
    // which the capture side refuses to anchor on.
    const handoff = takeFullscreenEnterAnchor(slug)
    const matchHandoffRow = (candidate: FullscreenAnchorCandidate, list: readonly VirtualThreadRow[]) =>
      list.findIndex((row) =>
        (candidate.sourceId !== undefined && row.kind === "message" && row.message.sourceId === candidate.sourceId)
        || (candidate.rowKey !== undefined && row.key === candidate.rowKey),
      )
    // The topmost row the reader had that THIS window can place. Anything above it is a row the
    // board surface drew and this one does not.
    const anchor = handoff?.candidates
      .map((candidate) => ({ candidate, index: matchHandoffRow(candidate, rows) }))
      .find((hit) => hit.index >= 0)
    // A THREAD THE READER ALREADY MOVED IN OPENS WHERE THEY LEFT IT, if nothing has happened in it since
    // (lib/transcriptScrollMemory): on its tail if they were following it, as a thread in flight does, or
    // with the row that was at the top of their pane back at the height it had. Until then
    // every switch back to a thread re-ran the landing below, which hauled a reader who had pressed "Jump to
    // latest" back up to the steer. The fullscreen hand-off above outranks it: the reader's place, just now.
    // A reader who left on the tail and finds new rows under it opens on the first of them, a landing's lead
    // below the top (lib/transcriptScrollMemory `since`), which clamps to the tail when all of it fits.
    const remembered = anchor ? null : rememberedAnchor(rememberedPlace(), transcriptRef.current?.clientHeight || initialRect.height)
    if (remembered) readerMovedRef.current = true
    const placed = remembered?.kind === "anchor" ? remembered.anchor : null
    // A THREAD AT REST OPENS ON THE HUMAN'S LATEST MESSAGE AND THE FIRST SIGN-OFF UNDER IT, on every
    // surface (lib/openLanding has the rule and what it replaced). One whose turn is in flight opens on
    // its tail, where the live line or the prompt waiting on the human is. The fullscreen hand-off above
    // outranks it: that is the reader's own place, carried over.
    const landing = !anchor && !remembered && openAtRest ? landingRows(rows, messages, lastAgentIdx) : null
    const keyOf = (index: number | undefined) => (index !== undefined && index >= 0 ? rows[index].key : undefined)
    const steerKey = keyOf(landing?.steer)
    const signOffKey = keyOf(landing?.signOff)
    const fallbackKey = keyOf(landing?.fallback)
    if (placed || (landing && (steerKey ?? signOffKey ?? fallbackKey) !== undefined)) {
      // Claimed HERE, before this commit's tail-follow pass (declared below, so it runs after this): a
      // transcript starts attached to its tail, and that pass would otherwise put the first frame there.
      followingTailRef.current = false
      tailReadyRef.current = true
      if (placed) readerAnchorRef.current = placed
      const until = performance.now() + OPEN_AT_MESSAGE_HOLD_MS
      // Where a row is now, as an offset into the content: null while the virtualizer has not mounted it.
      const topOf = (scroller: HTMLElement, key: string | undefined) => {
        if (key === undefined) return undefined
        const row = scroller.querySelector<HTMLElement>(`[data-transcript-row-key="${CSS.escape(key)}"]`)
        return row ? row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop : null
      }
      // A LANDING THAT CLAMPS AGAINST THE BOTTOM HOLDS WHAT IT PAINTED. Its target is below the last
      // screenful (the steer and a short sign-off are the end of the thread), so the reader is shown the
      // tail, and that is where they start reading. Kept aiming at the target, the rest of the hold slid
      // the pane toward it as soon as anything measured or arrived underneath — the turn that had just
      // ended, a card, a row's real height — 274px on a phone 300ms after the thread drew (2026-12-04,
      // recorded frame by frame in the reader's browser). So once the clamp has SETTLED, the hold turns into
      // one on the row at the top of the pane, at the height it was painted. Settled means read on a frame,
      // the same scroll height two frames running, and every mounted row measured AND drawn at the offset
      // its measurement gives it: in the commit that mounts them the rows still sit at their estimated
      // offsets, and the measured ones can wait a while to be drawn. A row taken from that layout held the
      // pane 304px above the bottom once the measurements landed (Pullfrog on colinhacks/frizz#227).
      // Measured means the drawn height is the size the virtualizer holds, rounded as the measuring pass
      // rounds it, not that its size cache has the row: the library caches only a size that differs from
      // the estimate, so a sign-off that measured exactly its 125px estimate never counted, and the clamp
      // never settled (Pullfrog again).
      const drawnAsMeasured = (scroller: HTMLElement) => virtualizer.getVirtualItems().every((item) => {
        const row = scroller.querySelector<HTMLElement>(`[data-transcript-row-key="${CSS.escape(String(item.key))}"]`)
        return row !== null && Math.round(row.getBoundingClientRect().height) === item.size && row.style.transform === `translateY(${item.start}px)`
      })
      let painted: RowPlace | null = null
      // The scroll height the last frame clamped at, while it has not yet settled.
      let clampedAt: number | null = null
      const land = (scroller: HTMLElement, frame = false) => {
        let top: number | undefined
        // A row the place is measured from that the virtualizer has not mounted.
        let reach: string | undefined
        const held = painted ?? placed
        if (held) {
          const at = topOf(scroller, held.rowKey)
          if (at == null) reach = held.rowKey
          else top = at - held.viewportTop
        } else if (landing) {
          const next = landingOffset({
            // The list's own first message opens at the list's top, "Load earlier" in view over it.
            steer: landing.steerLeads ? 0 : topOf(scroller, steerKey),
            signOff: topOf(scroller, signOffKey),
            fallback: topOf(scroller, fallbackKey),
            paneHeight: scroller.clientHeight,
          })
          if ("top" in next) top = next.top
          else reach = next.reach === "steer" ? steerKey : next.reach === "signOff" ? signOffKey : fallbackKey
        }
        if (reach !== undefined) {
          // A virtual row out of reach: go to where the virtualizer places it, which mounts it, and
          // measure it on the next frame. Written to the scroller directly, never `scrollToIndex`: the
          // library would keep re-aiming at that index for as long as this hold aims anywhere else.
          const index = rowsRef.current.findIndex((row) => row.key === reach)
          const offset = index >= 0 ? virtualizer.getOffsetForIndex(index, "start")?.[0] : undefined
          top = offset === undefined ? undefined : offset - ((painted ?? placed)?.viewportTop ?? 0)
        }
        const max = scroller.scrollHeight - scroller.clientHeight
        const clamped = frame && !painted && !placed && reach === undefined && top !== undefined && top > max + 0.5
        // Clamped to where the scroller can go: a landing past the bottom (its sign-off is the last thing in
        // the thread) is the bottom. Unclamped, every frame of the hold wrote a scrollTop the browser threw
        // away, about 50 writes per open (measured 2026-12-04).
        if (top !== undefined) top = Math.max(0, Math.min(top, max))
        if (top !== undefined && Math.abs(scroller.scrollTop - top) >= 0.5) scroller.scrollTop = top
        if (clamped && clampedAt === scroller.scrollHeight && drawnAsMeasured(scroller)) painted = captureReaderAnchor()
        else if (frame) clampedAt = clamped ? scroller.scrollHeight : null
        // "Jump to latest" says where the reader IS, from the first frame: a thread that fits its pane
        // lands on its tail. Until 2026-11-18 a landing called itself off the tail for the whole hold and
        // took that back when it ended, so every such thread opened with the button over it for 900ms.
        setAtEnd(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= tailBand())
      }
      // Then every frame while the rows around the landing correct from their estimates: nothing above it
      // has ever been measured on a cold open. A touch on the scroller ends the hold at once. And on every
      // commit in between its frames too (see the pass after the measuring one) — where a gesture ends it as
      // well: the rows a wheel brings into range re-render before the hold's next frame, and landing in that
      // commit took the reader's first notch back.
      const claim = claimScroller({
        tail: "aside",
        onCommit: () => {
          const scroller = transcriptRef.current
          if (performance.now() < readerScrollUntilRef.current || staticGrowthActive()) letGo()
          else if (scroller) land(scroller)
        },
        end: () => setOpening(false),
      })
      // Again, when this claim has just ended a landing from the transcript before.
      setOpening(true)
      const letGo = () => {
        releaseClaim(claim)
        // A thread shorter than the pane, or one whose landing clamps at the bottom, IS at its tail — so
        // say so, or "Jump to latest" would sit over a reader who is already there until something else
        // happened to re-run the tail reconciliation.
        const scroller = transcriptRef.current
        if (scroller && !staticGrowthActive() && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= tailBand()) {
          followingTailRef.current = true
          virtualizer.options.scrollEndThreshold = tailBand()
          tailHeightRef.current = scroller.scrollHeight
          tailScrollTopRef.current = scroller.scrollTop
          setAtEnd(true)
        }
      }
      // The first call runs in this effect, before any frame; every later one is a frame of the hold.
      let frames = 0
      const hold = () => {
        if (performance.now() >= until || performance.now() < readerScrollUntilRef.current || staticGrowthActive()) return letGo()
        // No scroller yet on the commit that mounts it along with this transcript (a thread whose
        // transcript was already loaded): its ref is set after this effect has run, so the hold waits for
        // it rather than ending. Ending there handed such a thread to tail-follow.
        const scroller = transcriptRef.current
        if (scroller) land(scroller, frames++ > 0)
        claim.frame(hold)
      }
      hold()
      return
    }
    setOpening(false)
    // Until its first frame the transcript is on its tail, where every transcript starts. A claim that ends
    // this one before that frame still leaves the transcript past its opening. By the scroller's own height,
    // like every other write here (see the guard test on claimScroller): tail-follow keeps the reader there
    // as the rows around them measure.
    if (!anchor) {
      const start = claimScroller({ tail: "pin", end: () => { tailReadyRef.current = true } })
      start.frame(() => {
        releaseClaim(start)
        followingTailRef.current = true
        const scroller = transcriptRef.current
        if (scroller) scroller.scrollTop = scroller.scrollHeight
        setAtEnd(true)
      })
      return
    }
    // The hand-off claims the scroller from here, not from its first frame, and stands ASIDE: a reply sent
    // or "Jump to latest" pressed before that frame takes the reader to the tail, and the hand-off must not
    // then take them back up. Until 2026-11-30 the frame before it was a hold of its own that kept them on
    // the tail, which a move to the tail leaves to finish (releaseHoldsForTail).
    const claim = claimScroller({ tail: "aside", end: () => { tailReadyRef.current = true } })
    claim.frame(() => {
      // Release tail-follow first — `nextTailFollow` starts attached, so the settling growth below would
      // otherwise read as content arriving under a reader at the bottom and haul the page back there.
      followingTailRef.current = false
      setAtEnd(false)
      tailReadyRef.current = true
      // HOLD IT THERE WHILE THE TRANSCRIPT MEASURES. Every row above the anchor mounts at its 108px
      // estimate and corrects to its real height — routinely 300-750px on this transcript — and each
      // correction moves the anchor under the reader's eye. One align lands on estimates; re-aligning
      // every frame through the restore window lands on the truth. The claim keeps syncTailFollow aside
      // for the same span, so it reconciles against a settled height rather than one in transit, and
      // the hold stops the moment the reader touches the scroller — their gesture outranks the restore.
      const until = performance.now() + ANCHOR_RESTORE_MS
      const hold = () => {
        if (performance.now() >= until || performance.now() < readerScrollUntilRef.current) return releaseClaim(claim)
        if (!alignToScreenTop(anchor.candidate)) {
          // The row is VIRTUAL and not mounted (it may be thousands of estimated pixels away): go to where the
          // virtualizer places it, which mounts it, and align it on the next frame. Written to the scroller,
          // never `scrollToIndex`, which starts virtual-core's own frames, and nothing here can end those (see
          // the guard test on claimScroller). A row already mounted is aligned in the first frame, where
          // `scrollToIndex` first jumped to its estimate and painted a frame without it (on a stack, 2026-11-30).
          const scroller = transcriptRef.current
          const index = matchHandoffRow(anchor.candidate, rowsRef.current)
          const offset = index >= 0 ? virtualizer.getOffsetForIndex(index, "start")?.[0] : undefined
          if (scroller && offset !== undefined) scroller.scrollTop = offset - (anchor.candidate.screenTop - scroller.getBoundingClientRect().top)
        }
        claim.frame(hold)
      }
      hold()
    })
  }, [alignToScreenTop, captureReaderAnchor, claimScroller, releaseClaim, rows.length, slug, transcriptKey, virtualizer])

  // A MOVE TO THE TAIL OUTRANKS A HOLD KEEPING THE READER ELSEWHERE: the opening landing, the full-screen
  // hand-off, a fold opening, or an earlier page still landing, whose restore would otherwise put them back on
  // the row they had at the top once it arrived. "Jump to latest" and a reply's send both let go of it here. A
  // hold already keeping them on the tail is left to finish: the send would otherwise hand the momentum a
  // press of "Jump to latest" is holding off straight back to the browser. The two still move the scroller
  // their own ways, said at each.
  const releaseHoldsForTail = useCallback(() => {
    const claim = claimRef.current
    if (claim?.tail !== "pin") releaseClaim(claim)
    readerScrollUntilRef.current = 0
    staticGrowthEndedAtRef.current = -Infinity
    followingTailRef.current = true
    readerScrollRef.current = NO_READER_SCROLL
    letGoOfTailHold()
    virtualizer.options.scrollEndThreshold = openingRef.current ? -1 : tailBand()
    setAtEnd(true)
  }, [releaseClaim, virtualizer])

  // A reply sent from the top of the queue's window lands below everything the reader has not scrolled to,
  // so the send takes them there. The stamp already standing when the thread opened is someone's old send.
  // By the scroller's own height, never `scrollToEnd`: a send starts a turn, and that rows insert above
  // the last one is what leaves the library's index-aimed reconcile on a stale row (see `anchorTo` above).
  const sentAtRef = useRef(sentAt)
  useEffect(() => {
    const changed = sentAt !== sentAtRef.current
    sentAtRef.current = sentAt
    const scroller = transcriptRef.current
    if (!changed || sentAt === undefined || !scroller) return
    releaseHoldsForTail()
    scroller.scrollTop = scroller.scrollHeight
  }, [releaseHoldsForTail, sentAt, transcriptRef])

  // Put a remembered anchor back under the reader's eye. ABSOLUTE, not a delta: it scrolls to wherever
  // that row now is, so running it after some other corrector already got it right is a no-op rather
  // than a second correction. Falls back to `anchor.fallback` when a live head-trim removed the primary row.
  const alignToAnchor = useCallback((anchor: RowPlace & { fallback?: RowPlace }) => {
    const scroller = transcriptRef.current
    if (!scroller) return
    const rowsInDom = Array.from(scroller.querySelectorAll<HTMLElement>("[data-transcript-row-key]"))
    const find = (key: string) => rowsInDom.find((element) => element.dataset.transcriptRowKey === key)
    const primary = find(anchor.rowKey)
    const target = primary ? { row: primary, viewportTop: anchor.viewportTop }
      : anchor.fallback ? (() => {
          const row = find(anchor.fallback.rowKey)
          return row ? { row, viewportTop: anchor.fallback.viewportTop } : null
        })()
      : null
    if (!target) return
    const nextTop = target.row.getBoundingClientRect().top - scroller.getBoundingClientRect().top
    scroller.scrollTop += nextTop - target.viewportTop
  }, [transcriptRef])

  // THE SIGN-OFF, HELD WHERE THE READER HAS IT (lib/signOffPlace). A save writes the thread's one sign-off again and
  // moves it below what its turn said, and behind the closed chat's line the rows above it trade places with others,
  // all in one commit. The reader keeps the block they had: the card they are answering first, else the topmost one
  // still there. Not one following the tail, which is tail-follow's; a card being answered takes them off it (see
  // syncTailFollow). The rows measure on later frames, so the hold runs until the block has stood still for two.
  const signOffIndex = rows.findIndex((row) => row.kind === "message" && row.message.signOffFile !== undefined)
  const signOffRow = signOffIndex < 0 ? undefined : rows[signOffIndex] as Extract<VirtualThreadRow, { kind: "message" }>
  // What moves it: its own text, and the rows over it. In the open chat the nearest one says that, so a trim at the
  // far head does not read as a move.
  const signOffAt = signOffRow && `${rows.slice(chatClosed ? 0 : Math.max(0, signOffIndex - 2), signOffIndex + 1).map((row) => row.key).join(" ")} ${signOffRow.message.signOffFile} ${signOffRow.message.text.length}`
  const signOffKeyRef = useRef<string | undefined>(undefined)
  signOffKeyRef.current = signOffRow?.key
  const signOffElement = useCallback(
    () => (signOffKeyRef.current === undefined ? null : transcriptRef.current?.querySelector<HTMLElement>(`[data-transcript-row-key="${CSS.escape(signOffKeyRef.current)}"]`) ?? null),
    [transcriptRef],
  )
  useLayoutEffect(() => {
    const before = signOffAtRef.current
    signOffAtRef.current = signOffAt
    const place = signOffPlaceRef.current
    const scroller = transcriptRef.current
    if (before === undefined || signOffAt === undefined || before === signOffAt || !place || !scroller) return
    if (!tailReadyRef.current || followingTailRef.current || claimRef.current) return
    const startedAt = performance.now()
    // Whether it already stood where the reader had it.
    const align = (): boolean => {
      const row = signOffElement()
      if (!row) {
        // Moved further than the rows this commit drew: go to where it is, which mounts it for the next frame.
        const index = rowsRef.current.findIndex((entry) => entry.key === signOffKeyRef.current)
        const offset = index < 0 ? undefined : virtualizer.getOffsetForIndex(index, "start")?.[0]
        if (offset !== undefined) scroller.scrollTop = offset - place.rowTop
        return false
      }
      const drift = signOffDrift(scroller, row, place)
      if (Math.abs(drift) < 0.5) return true
      const was = scroller.scrollTop
      scroller.scrollTop += drift
      return scroller.scrollTop === was
    }
    const claim = claimScroller({ tail: "aside", onCommit: () => void align() })
    signOffClaimRef.current = claim
    align()
    let steady = 0
    let frames = 0
    const step = () => {
      if (readerInputAtRef.current <= startedAt) steady = align() ? steady + 1 : 0
      if (readerInputAtRef.current > startedAt || steady >= 2 || ++frames >= 10) {
        releaseClaim(claim)
        syncTailFollowRef.current()
        return
      }
      claim.frame(step)
    }
    claim.frame(step)
  }, [claimScroller, releaseClaim, signOffAt, signOffElement, transcriptRef, virtualizer])

  // THE HEAD TRIM — the other event that moves content ABOVE a reader parked mid-thread, and the one the
  // virtualizer is structurally unable to see.
  //
  // The server projects at most MAX_MESSAGES (300), so on any thread past that cap every new message also
  // pushes one off the HEAD of the live window. Those rows vanish from above the reader, the content above
  // them shrinks by exactly their height, and scrollTop is left untouched — so the whole transcript slides
  // UP past their eye, which is indistinguishable from being scrolled down. Measured on a real saturated
  // thread at 62-185px per append, cumulative: -975px over 25 appends (verify-full-window-slide.mjs).
  //
  // TanStack cannot compensate it. Its `anchorTo: "end"` preservation is gated on `didEdgeKeysChange` —
  // `count changed || getItemKey(0) changed || getItemKey(count - 1) changed` — and on THIS list row 0 is
  // always the fixed-key `head-anchor` row, the last row is always the runtime-status row, and `count` is
  // pinned by the cap. A trim is therefore entirely interior to the key list, so the library sees nothing,
  // rebuilds no measurements and adjusts no offset. Every other surface that changes the rows above the
  // reader (a prepend, a fold opening) already restores the reader explicitly; this one simply never was.
  //
  // That head sentinel exists FOR this invariant. Row 0 used to be the interactions row, which happened to
  // be a constant key; when the ask moved to the tail (2026-08-02) row 0 would otherwise have become
  // `earlier-history:${beforeCursor}` — a key that CHANGES on exactly this trim — waking TanStack's
  // correction to fire alongside the one below, the same double-correction hazard `[overflow-anchor:none]`
  // exists to prevent. So the sentinel keeps row 0's key constant and renders nothing.
  //
  // The trim has already landed by the time this runs, so realign synchronously — then again across the
  // next frames, because the rows below the removed ones re-measure on later ResizeObserver passes.
  const firstMessageKey = messageRows[0]?.key
  useLayoutEffect(() => {
    const previousKey = firstMessageKeyRef.current
    firstMessageKeyRef.current = firstMessageKey
    // The sign-off's hold, above, has this commit.
    if (signOffClaimRef.current && claimRef.current === signOffClaimRef.current) return
    // First commit establishes the baseline. A reader AT the tail is tail-follow's to move; a prepend owns
    // the scroller through its own anchor; and the initial scroll-to-end must not be fought.
    if (previousKey === undefined || previousKey === firstMessageKey) return
    if (!tailReadyRef.current || followingTailRef.current) return
    // A trim while an earlier page is on its way holds the row that page will be restored around, at the
    // place the reader has it now (the scroll listener keeps that current). Nothing held them through it
    // until 2026-11-28: the prepend owned the scroller from the moment the page was asked for, so each
    // append during the fetch slid the transcript up under the reader. Once the page is in, it is the
    // prepend restore's.
    const pending = claimRef.current?.prepend
    if (pending) {
      // The trim can take the anchored row itself: it is the first message the reader could see, and at the
      // top of the window that is the head. Nothing then held the landing at all, and the page went in above
      // a reader left at the top: what they were reading pushed a whole page down (the live case of
      // transcriptScrollBack.e2e.test.ts, 4 runs in 4 before this). The first row under it that is left
      // takes its place, at the height the reader had it.
      const keys = new Set(rowsRef.current.map((row) => row.key))
      if (!keys.has(pending.rowKey)) {
        const next = pending.under.find(({ rowKey }) => keys.has(rowKey))
        if (!next) return
        // With its index from BEFORE the trim, so a page that lands in this same commit still reads as
        // growth past it and the prepend restore below puts it back.
        Object.assign(pending, { rowKey: next.rowKey, viewportTop: next.viewportTop, index: next.index })
      }
      if (prependPageLanded(pending, rowsRef.current, beforeCursorRef.current, windowStartRef.current)) return
      alignToAnchor(pending)
      // Then read where it ended up. With too little above the reader to scroll into, the hold falls short,
      // and the landing must not put back a place there was no room to reach: that came in as a jump.
      const place = readPrependAnchor(pending.rowKey)
      if (place) Object.assign(pending, place)
      return
    }
    const anchor = readerAnchorRef.current
    if (!anchor) return
    // Deliberately NO claim on the scroller here (claimScroller). A trim lands on EVERY append once the
    // window is full — several times a second on a live turn — and a 250ms claim that often would keep
    // syncTailFollow from refreshing the reader anchor at all, so a reader who scrolled mid-stream would be
    // realigned to where they were BEFORE they moved: their own scroll undone by the next append. Letting
    // the anchor refresh on every pass instead makes this restore a fixed point, and the follow-ups below
    // re-read it, so the reader's live intent always wins.
    alignToAnchor(anchor)
    // The rows below the removed ones re-measure on later ResizeObserver passes, so hold once more across
    // the next frames — against the reader's CURRENT anchor, and never while their own gesture is in flight.
    const holdStill = () => {
      if (performance.now() < readerScrollUntilRef.current) return
      const current = readerAnchorRef.current
      if (current) alignToAnchor(current)
    }
    let secondFrame = 0
    const firstFrame = requestAnimationFrame(() => {
      holdStill()
      secondFrame = requestAnimationFrame(holdStill)
    })
    return () => {
      cancelAnimationFrame(firstFrame)
      cancelAnimationFrame(secondFrame)
    }
  }, [alignToAnchor, firstMessageKey, readPrependAnchor])

  // TAIL FOLLOW — keep a reader who is AT the bottom at the bottom as the conversation grows.
  //
  // TanStack's own `followOnAppend` cannot do this job here: it only fires when the count grows AND the
  // LAST row's key changes (virtual-core setOptions). A live thread's last row is almost never a
  // message — it's the runtime-status row (Working…) or a queued bubble — so a landing reply is
  // INSERTED ABOVE a tail whose key never changes and the follow silently no-ops. `resizeItem` then
  // PRESERVES the distance from the end while the row measures, so the gap that opened at insert time
  // is held forever: the reader is left exactly one row ESTIMATE short of the bottom (122px for a
  // message; ~50-70px for a queued→landed flip, which leaves the row count unchanged and so cannot
  // trigger the library follow at all) — the "it auto-scrolled but stopped 50px short" bug.
  //
  // So own it. Reconciled by nextTailFollow (which decides reader-moved vs content-grew) and driven
  // from three places, because content settles across several frames: the scroll listener, every
  // commit, and every resize of the virtualizer's total-size box.
  const syncTailFollow = useCallback(() => {
    const scroller = transcriptRef.current
    if (!aliveRef.current || !scroller) return
    // FIRST, THE HOLD (tailHold): let go of one the rows have grown back past, then note where the box and
    // the bottom of the reader's view stand, for the next render to judge a shrink against.
    const content = contentRef.current
    if (content) {
      const list = rowsRef.current
      const viewBottom = () => content.offsetHeight - (scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop)
      const hold = holdRef.current
      const holdStart = hold ? rowStart(list, hold.key) : undefined
      if (hold && tailHold({ natural: virtualizer.getTotalSize(), hold: holdStart === undefined ? 0 : holdStart + hold.offset, boxHeight: content.offsetHeight, readerBottom: viewBottom(), estimated: false, canStart: false }) === 0) letGoOfTailHold()
      const under = list.findIndex((row) => row.key === "interactions") - 1
      const start = under > 0 ? rowStart(list, list[under].key) : undefined
      lastPlaceRef.current = start === undefined ? null : { key: list[under].key, box: content.offsetHeight - start, reader: viewBottom() - start }
    }
    // A HOLD THAT HAS THE SCROLLER (claimScroller) OUTRANKS THIS PASS. One putting the reader somewhere — a
    // thread opening on its landing, a fold opening, an earlier page landing — has the rows around them
    // mid-settle, so the scroll height this would reconcile against is a value in transit, and following that
    // growth would race it. Let the hold land, then resume — and do NOT refresh the reader anchor from a
    // position it is still correcting.
    const claim = claimRef.current
    // Where a hold moves the scroller is the hold's doing, never the reader's direction: the pass after it
    // reads the reader's movement from where the hold left them.
    if (claim?.tail === "aside") {
      tailScrollTopRef.current = scroller.scrollTop
      return
    }
    // The phone header's jump keeps them at the top, for the reason the tail's does below.
    if (claim?.tail === "top") {
      if (scroller.scrollTop > 0) virtualizer.scrollToOffset(0, { behavior: "instant" })
      tailScrollTopRef.current = scroller.scrollTop
      return
    }
    // One taking the reader to the tail keeps them there. A scroller "Jump to latest" holds is not the
    // reader's to move (holdAgainstMomentum): what moves it is the momentum the jump interrupted, in the
    // frame before the hold reaches the compositor. That frame read as the reader leaving the tail and left
    // them under "Jump to latest", 44-116px up. Put it back.
    if (claim?.tail === "pin") {
      followingTailRef.current = true
      const max = scroller.scrollHeight - scroller.clientHeight
      if (max - scroller.scrollTop > 1) scroller.scrollTop = max
    }
    // Nor do the rows a worker adds under a card being answered push it up the pane (lib/heldQuestions).
    const signOff = signOffElement()
    if (claim?.tail !== "pin" && (staticGrowthActive() || (signOff && readSignOffPlace(scroller, signOff)?.answering))) {
      followingTailRef.current = false
      virtualizer.options.scrollEndThreshold = -1
      tailHeightRef.current = scroller.scrollHeight
      tailViewportRef.current = scroller.clientHeight
      tailScrollTopRef.current = scroller.scrollTop
      // The epsilon, not the reader's band: this pass has detached them, and the next one judges a reader who
      // has not scrolled by the epsilon too (nextTailFollow), so the button does not flicker off and on.
      const atTail = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= TAIL_FOLLOW_PX
      setAtEnd((current) => current === atTail ? current : atTail)
      readerAnchorRef.current = captureReaderAnchor() ?? readerAnchorRef.current
      signOffPlaceRef.current = signOff ? readSignOffPlace(scroller, signOff) : null
      return
    }
    const fitPaneBefore = tailHeightRef.current >= 0 && tailHeightRef.current <= scroller.clientHeight && scroller.scrollTop <= TAIL_FOLLOW_PX
    const readerMoved = performance.now() < readerScrollUntilRef.current
    // Which way the reader went since the last pass, before the band is chosen from it: the pass a scroll
    // event runs is the one that has to judge that scroll by its own direction.
    readerScrollRef.current = nextReaderScroll({
      previous: readerScrollRef.current,
      scrollTop: scroller.scrollTop,
      previousScrollTop: tailScrollTopRef.current,
      scrollHeight: scroller.scrollHeight,
      previousScrollHeight: tailHeightRef.current,
      clientHeight: scroller.clientHeight,
      previousClientHeight: tailViewportRef.current,
      readerMoved,
    })
    const next = nextTailFollow({
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      previousScrollHeight: tailHeightRef.current,
      previousClientHeight: tailViewportRef.current,
      following: followingTailRef.current || fitPaneBefore,
      readerMoved,
      lastReaderDirection: readerScrollRef.current.direction,
      previousScrollTop: tailScrollTopRef.current,
    })
    followingTailRef.current = next.following
    // Nor does the virtualizer keep the end while the box is held (tailHold): it judges "at the end" against the
    // rows' total, which a reader in the held space is already past, so a reply measuring shorter than its
    // estimate scrolled them up by the difference, out of the space the box still kept (60px, phone fixture).
    virtualizer.options.scrollEndThreshold = openingRef.current || !next.following || holdRef.current ? -1 : tailBand()
    if (next.scrollTop !== null) scroller.scrollTop = next.scrollTop
    tailHeightRef.current = scroller.scrollHeight
    tailViewportRef.current = scroller.clientHeight
    tailScrollTopRef.current = scroller.scrollTop
    // "Jump to latest" is exactly the negation of attachment, so the affordance can never disagree
    // with the behavior — and it no longer flickers for one frame while a message lands.
    setAtEnd((current) => current === next.following ? current : next.following)
    // Did the row under the reader's eye move while they weren't touching anything? (see DEBUG_SCROLL)
    if (DEBUG_SCROLL && !next.following && performance.now() >= readerScrollUntilRef.current) {
      const previous = readerAnchorRef.current
      const row = previous && Array.from(scroller.querySelectorAll<HTMLElement>("[data-transcript-row-key]"))
        .find((element) => element.dataset.transcriptRowKey === previous.rowKey)
      if (previous && row) {
        const drift = Math.round(row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - previous.viewportTop)
        if (Math.abs(drift) > 2) console.warn(`[frizz] transcript moved ${drift}px under a still reader — row=${previous.rowKey}`)
      }
    }
    // LAST: refresh where the reader is looking. This runs on every commit, every settle and every
    // scroll, so the head-trim effect above — which is declared EARLIER and therefore runs before this
    // pass — always reads the position from before the trim.
    readerAnchorRef.current = captureReaderAnchor() ?? readerAnchorRef.current
    signOffPlaceRef.current = signOff ? readSignOffPlace(scroller, signOff) : null
    // And keep it for when they come back to this thread, once they have moved in it themselves: a scroll,
    // "Jump to latest", a fold opened (lib/transcriptScrollMemory). A place the landing alone put them in
    // is the landing's to find again.
    if (tailReadyRef.current && readerMovedRef.current) {
      const place = readerAnchorRef.current
      const rows = rowsRef.current
      const at = next.following ? rows.length : rows.findIndex((row) => row.key === place?.rowKey)
      const message = rows.findLast((row, i) => i <= at && row.kind === "message") as Extract<VirtualThreadRow, { kind: "message" }> | undefined
      rememberTranscriptScroll(slug, {
        epoch: epochRef.current,
        followingTail: next.following,
        anchor: next.following || !place ? null : { rowKey: place.rowKey, viewportTop: place.viewportTop },
        openFolds: openFoldsRef.current,
        // The last message the reader has under them: what arrives below it while they are away is new.
        tailKey: next.following ? message?.key : undefined,
        message: message?.message.sourceId,
      })
    }
  }, [captureReaderAnchor, signOffElement, slug, transcriptRef, virtualizer])
  syncTailFollowRef.current = syncTailFollow

  // OPENING A FOLD KEEPS THE PAGE WHERE IT WAS. The rows it stood for mount under the row above it, and a
  // reader at the tail is otherwise tail-follow's: the growth read as content arriving under them, the
  // bottom stayed put, and what they had been reading went up past the top of the pane (measured on a stack,
  // 2026-11-11: the clicked row from 84px to -597px). So the click claims the scroller (claimScroller) and
  // holds the row ABOVE the hairline at its height while the new rows measure — the hairline itself
  // unmounts, one way, as the queue card's did; tail-follow reconciles once the hold ends.
  const openFold = useCallback((key: string) => {
    readerMovedRef.current = true
    const scroller = transcriptRef.current
    const at = rows.findIndex((row) => row.key === key)
    // The whole chat goes in ABOVE what the reader has: the line is the top of the page, and what they are reading is
    // the message and the sign-off under it. So the hold is an earlier page's, on the first row under the line.
    if (key === SIGN_OFF_CHAT_FOLD) {
      const under = Array.from(scroller?.querySelectorAll<HTMLElement>("[data-transcript-prepend-anchor]") ?? []).find((element) => Number(element.dataset.index) > at)
      const place = under?.dataset.transcriptRowKey ? readPrependAnchor(under.dataset.transcriptRowKey) : null
      if (place && !claimRef.current?.prepend) {
        followingTailRef.current = false
        claimScroller({ tail: "aside", prepend: { ...place, index: rows.findIndex((row) => row.key === place.rowKey), beforeCursor: beforeCursorRef.current, windowStart: windowStartRef.current } })
      }
      setOpenFolds((open) => new Set(open).add(key))
      return
    }
    const above = at > 0 ? rows[at - 1].key : null
    const row = above ? scroller?.querySelector<HTMLElement>(`[data-transcript-row-key="${CSS.escape(above)}"]`) : null
    // An earlier page on its way or still settling holds the reader's row already, and keeps tail-follow aside.
    // A hold of the fold's own would end that one (claimScroller), and the page would go in with nothing
    // holding the reader.
    if (scroller && above && row) followingTailRef.current = false
    if (scroller && above && row && !claimRef.current?.prepend) {
      const anchor = { rowKey: above, viewportTop: row.getBoundingClientRect().top - scroller.getBoundingClientRect().top }
      const until = performance.now() + ANCHOR_RESTORE_MS
      const claim = claimScroller({ tail: "aside" })
      const hold = () => {
        if (performance.now() >= until || performance.now() < readerScrollUntilRef.current) {
          releaseClaim(claim)
          syncTailFollow()
          return
        }
        alignToAnchor(anchor)
        claim.frame(hold)
      }
      claim.frame(hold)
    }
    setOpenFolds((open) => new Set(open).add(key))
  }, [alignToAnchor, claimScroller, readPrependAnchor, releaseClaim, rows, syncTailFollow, transcriptRef])
  // What a fold's hairline is handed: one function for the transcript's life, calling the newest openFold,
  // so a change to the rows does not re-render every memoized hairline (it reads `rows`).
  const openFoldRef = useRef(openFold)
  useLayoutEffect(() => { openFoldRef.current = openFold }, [openFold])
  const expandFold = useCallback((key: string) => openFoldRef.current(key), [])

  // THE STALE FRAME. A row that is already mounted and changes height in a commit — the resting card
  // folding into its message the moment the worker picks up a Done, an answered question greying in
  // place — is otherwise measured only by the virtualizer's ResizeObserver. That runs after this commit
  // has laid out, and the re-render its measurement asks for goes to React's scheduler, so the browser
  // paints one frame with every row below at its OLD offset: the "Done" bubble drawn over the corner of
  // the card it answers, the tail 64-147px off the bottom (measured on a real worker, 2026-10-12).
  // Measuring the mounted rows here instead puts the new sizes in before paint — a state update
  // scheduled from a layout effect renders synchronously — and the tail follow below then reconciles
  // against the true height in that same frame. A row that changes on its own (an image decoding, a
  // child's own state) still reaches the virtualizer through the observer, as before.
  //
  // `resizeItem` with a height read here, NOT `measureElement(row)`: without an observer entry the
  // library's measurement answers from its own cache for any row it has sized before — exactly the rows
  // this is for — and it skips measuring altogether while it thinks the list is scrolling, which the
  // tail follow's own write makes it think for 150ms after every append. The reading is the observer's
  // (border-box height, rounded), so when the observer then reports the same row it finds nothing to do.
  //
  // And the content box is set to the height those sizes add up to BEFORE they are handed over:
  // `resizeItem` corrects the scroll offset itself (a row above the reader, or a reader at the end), and
  // it writes that correction against whatever box the DOM has — still the old height until the
  // re-render — so a growth at the tail was clamped away and a reader at the bottom was left 90-400px
  // above it, with the library believing otherwise.
  //
  // The same stale frame is what scripts/verify-full-scroll-flash.mjs counts while a reader scrolls back
  // through rows correcting from their estimates: 70 of 300 frames painted the correction with the rows
  // not yet moved, and 0 with this pass (2026-10-12, same stack, same seed).
  useLayoutEffect(() => {
    const content = contentRef.current
    if (!content) return
    const known = new Map(virtualizer.getVirtualItems().map((item) => [item.index, item.size]))
    const changed: { index: number; size: number; delta: number }[] = []
    let delta = 0
    for (const row of content.querySelectorAll<HTMLElement>(":scope > [data-index]")) {
      const index = virtualizer.indexFromElement(row)
      const size = Math.round(row.getBoundingClientRect().height)
      const was = known.get(index)
      if (index < 0 || was === undefined || was === size) continue
      changed.push({ index, size, delta: size - was })
      delta += size - was
    }
    if (changed.length === 0) return
    const above = (index: number) => changed.reduce((sum, row) => row.index < index ? sum + row.delta : sum, 0)
    content.style.height = `${heldHeight(virtualizer.getTotalSize() + delta, rows, false, above)}px`
    for (const { index, size } of changed) virtualizer.resizeItem(index, size)
  })

  // THE OPENING LANDING, ON EVERY COMMIT WHILE IT HOLDS, and declared after the measuring pass above for
  // the prepend restore's reason: that pass resizes the rows that just mounted and re-renders before
  // paint, so a place taken against their estimates is off by the time the frame is drawn.
  useLayoutEffect(() => { claimRef.current?.onCommit?.() })

  // THE PREPEND RESTORE: "load earlier" put a page above the reader, so put the row they were reading
  // back where it was. On EVERY commit while one is pending, and declared after the measuring pass
  // above, because that pass resizes the new rows and re-renders before paint — an alignment made in
  // the first commit, against rows still at their estimates, was undone by the second, and the reader
  // was shown a frame ~1,800px further down the page (a 250-step transcript, 2026-10-14). The frames
  // after paint then hold it while rows measured by the ResizeObserver settle.
  //
  // …UNTIL THE READER SCROLLS AGAIN. The page lands under a reader who is usually still wheeling up — the
  // load is armed by reaching the top — and every alignment after the landing put the row back where it
  // was, so each notch they wheeled was taken back on the next frame: the transcript stuttered 20px down
  // and up for ten frames at every page boundary (transcriptScrollBack.e2e.test.ts, 2026-11-28). Once
  // the page is in and the reader has moved since, the virtualizer's own correction keeps the rows above
  // them in place as they measure, so the hold lets go.
  useLayoutEffect(() => {
    const claim = claimRef.current
    const anchor = claim?.prepend
    const scroller = transcriptRef.current
    if (!claim || !anchor || !scroller || loadingEarlier) return
    if (earlierError) return releaseClaim(claim)
    const landed = prependPageLanded(anchor, rows, beforeCursor, windowStart)
    const readerMovedSince = (since: number | null | undefined) => since != null && readerInputAtRef.current > since
    if (readerMovedSince(claim.settle?.landedAt)) return releaseClaim(claim)
    // Whether the anchored row (or a hoisted question that moved into its asking rest) was on screen and
    // needed no correction. Returns null when the anchor no longer exists anywhere (e.g. a hoisted question
    // settled while the page was in flight), so the claim releases instead of jumping elsewhere.
    const alignAnchor = (): boolean | null => {
      const currentRows = rowsRef.current
      if (anchor.hoistedQuestion) {
        const { id, viewportTop } = anchor.hoistedQuestion
        const targetIndex = currentRows.findIndex((row) =>
          (row.kind === "questions" && row.questions.some((q) => q.id === id))
          || (row.kind === "message" && placementRef.current.placed.get(row.messageIndex)?.some((q) => q.id === id)),
        )
        if (targetIndex < 0) return null
        const rowKey = currentRows[targetIndex].key
        const card = scroller.querySelector<HTMLElement>(
          `[data-transcript-row-key="${CSS.escape(rowKey)}"] [data-question-id="${CSS.escape(id)}"]`,
        )
        if (!card) {
          const offset = virtualizer.getOffsetForIndex(targetIndex, "start")?.[0]
          if (offset !== undefined) scroller.scrollTop = offset - viewportTop
          return false
        }
        const drift = card.getBoundingClientRect().top - scroller.getBoundingClientRect().top - viewportTop
        if (Math.abs(drift) < 0.5) return true
        scroller.scrollTop += drift
        return false
      }
      const index = currentRows.findIndex((row) => row.key === anchor.rowKey)
      if (index < 0) return null
      const anchoredRow = Array.from(scroller.querySelectorAll<HTMLElement>("[data-transcript-row-key]"))
        .find((element) => element.dataset.transcriptRowKey === anchor.rowKey)
      if (!anchoredRow) {
        // The row is virtual and not mounted (rangeExtractor keeps it mounted, so this is a fallback):
        // scroll to where the virtualizer places it, which mounts it, and align it on the next frame.
        const offset = virtualizer.getOffsetForIndex(index, "start")?.[0]
        if (offset !== undefined) scroller.scrollTop = offset - anchor.viewportTop
        return false
      }
      const drift = anchoredRow.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.viewportTop
      if (Math.abs(drift) < 0.5) return true
      scroller.scrollTop += drift
      return false
    }
    if (alignAnchor() === null) return releaseClaim(claim)
    if (claim.settle) {
      if (landed && claim.settle.landedAt === null) claim.settle.landedAt = performance.now()
      return
    }
    // Then every frame until the row has held still for two frames running (at most ten), counting only
    // frames after the page is in: the loading flag can clear a task before the rows it fetched commit.
    let steady = 0
    let frames = 0
    const settle = { landedAt: landed ? performance.now() : null }
    claim.settle = settle
    const step = () => {
      if (readerMovedSince(settle.landedAt)) return releaseClaim(claim)
      const aligned = alignAnchor()
      if (aligned === null) return releaseClaim(claim)
      steady = aligned && settle.landedAt != null ? steady + 1 : 0
      frames++
      if (steady >= 2 || frames >= 10) return releaseClaim(claim)
      claim.frame(step)
    }
    claim.frame(step)
  })

  // Every commit: a row that just mounted at its ESTIMATED height has already pushed the bottom away.
  // A layout effect (not an effect) so the correction lands in the same frame — no visible slip.
  useLayoutEffect(syncTailFollow)

  // Every settle after that: TanStack measures the real DOM one or more frames later, and a big
  // markdown/tool row can keep growing for several. The observed box's height IS getTotalSize().
  useEffect(() => {
    const content = contentRef.current
    if (!content) return
    const scroller = transcriptRef.current
    const recordRect = () => {
      if (scroller && scroller.clientWidth > 0 && scroller.clientHeight > 0) {
        lastTranscriptRect = { width: scroller.clientWidth, height: scroller.clientHeight }
      }
    }
    recordRect()
    const observer = new ResizeObserver(() => {
      recordRect()
      syncTailFollow()
    })
    observer.observe(content)
    // …and the scroller's own box: the footer under it grows and shrinks (the op counts over the prompt
    // box, a question card's answer bar), and that moves the tail without the content changing at all.
    if (scroller) observer.observe(scroller)
    return () => observer.disconnect()
  }, [syncTailFollow, transcriptRef])

  useEffect(() => {
    const scroller = transcriptRef.current
    if (!scroller) return
    const inspect = () => {
      if (!aliveRef.current) return
      // WHILE THE PAGE IS ON ITS WAY, THE ANCHOR MOVES WITH THE READER. Re-pick the topmost visible
      // content row (not only the old key's offset) so scrolling up into `questions:head` or past the
      // original row while the fetch is in flight keeps what is actually on screen anchored.
      const pending = claimRef.current?.prepend
      if (pending && !prependPageLanded(pending, rowsRef.current, beforeCursorRef.current, windowStartRef.current)) {
        const captured = capturePrependAnchor()
        if (captured) Object.assign(pending, captured)
      }
      syncTailFollow()
      const gate = earlierLoadGate({
        armed: nearTopLoadArmedRef.current,
        scrollTop: scroller.scrollTop,
        readerMoved: tailReadyRef.current && readerMovedRef.current,
        // While the queue's window is cut, more of the thread is the reader's to ask for.
        hasEarlier: hasEarlier && windowStart === 0,
        // And not while a hold has the scroller (claimScroller): where it is then is the hold's doing, not the
        // reader reaching the top, and a page asked for then would end the hold: a thread reopened near its
        // top would lose its landing on the first frame.
        loading: loadingEarlier || claimRef.current !== null,
      })
      nearTopLoadArmedRef.current = gate.armed
      if (gate.shouldLoad) requestEarlier()
    }
    // A gesture is in flight: for the next beat, treat every scroll as the READER's, so a transcript
    // that happens to be growing at that moment can't claim the movement and haul them back down.
    const markReaderIntent = () => {
      readerMovedRef.current = true
      readerInputAtRef.current = performance.now()
      readerScrollUntilRef.current = readerInputAtRef.current + READER_GESTURE_MS
      requestAnimationFrame(inspect)
    }
    // The reader's direction, from the input itself as well as from the movement syncTailFollow reads: a
    // notch, a drag or a key that lands in the same frame as content growing moves a scroller whose height
    // changed, and that movement is not read (nextReaderScroll). The wheel and the finger each keep their
    // own reading of the same rule (readerMovement), so one wobble is never counted twice, once as the
    // finger and again as the scroll it moved; each starts from the direction in force when it moves, and
    // writes only a change of direction.
    let wheelScroll: ReaderScroll = NO_READER_SCROLL
    let fingerScroll: ReaderScroll = NO_READER_SCROLL
    const fromInput = (own: ReaderScroll, delta: number): ReaderScroll => {
      const current = readerScrollRef.current.direction
      const next = readerMovement(own.direction === current ? own : { direction: current, upSince: 0 }, delta)
      if (next.direction !== current) readerScrollRef.current = { direction: next.direction, upSince: 0 }
      return next
    }
    // Only re-arm near-top auto-loading on an intentional UPWARD scroll once no load or settle hold is
    // active: a tap, a downward scroll (Space or downward drag), or coasting notches during an in-flight
    // fetch must never trigger or queue an unwanted earlier-page load.
    const rearmNearTop = () => {
      if (scroller.scrollTop <= 480 && !loadingEarlier && claimRef.current === null) {
        nearTopLoadArmedRef.current = true
      }
    }
    let lastTouchY: number | null = null
    const markKeyboardIntent = (event: KeyboardEvent) => {
      if (onTranscriptControl(event)) return
      // A key is one deliberate step, 40px or more: no wobble to allow for.
      const up = ["ArrowUp", "PageUp", "Home"].includes(event.key) || (event.key === " " && event.shiftKey)
      const down = ["ArrowDown", "PageDown", "End"].includes(event.key) || (event.key === " " && !event.shiftKey)
      if (!up && !down) return
      readerScrollRef.current = { direction: up ? "up" : "down", upSince: 0 }
      if (up) rearmNearTop()
      markReaderIntent()
    }
    const markWheelIntent = (event: WheelEvent) => {
      // In pixels: a line is about 40, a page the pane.
      const unit = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? scroller.clientHeight : 1
      wheelScroll = fromInput(wheelScroll, event.deltaY * unit)
      if (event.deltaY < 0) rearmNearTop()
      markReaderIntent()
    }
    const markTouchIntent = (event: TouchEvent) => {
      if (event.type === "touchstart" && onTranscriptControl(event)) return
      // `touches` is absent on a TouchEvent built by hand (a test's, a polyfill's): read it as no finger.
      const y = event.touches?.[0]?.clientY ?? null
      // A finger moving UP the screen scrolls the transcript DOWN. A new touch measures its turn back up from
      // its own furthest-down point.
      if (event.type === "touchstart") fingerScroll = { direction: readerScrollRef.current.direction, upSince: 0 }
      let delta = 0
      if (event.type === "touchmove" && y !== null && lastTouchY !== null) {
        delta = lastTouchY - y
        fingerScroll = fromInput(fingerScroll, delta)
      }
      lastTouchY = y
      if (delta < 0) rearmNearTop()
      touchInputAtRef.current = performance.now()
      markReaderIntent()
    }
    const markPointerIntent = (event: PointerEvent) => {
      if (!onTranscriptControl(event)) markReaderIntent()
    }
    scroller.addEventListener("scroll", inspect, { passive: true })
    scroller.addEventListener("wheel", markWheelIntent, { passive: true })
    scroller.addEventListener("touchstart", markTouchIntent, { passive: true })
    scroller.addEventListener("touchmove", markTouchIntent, { passive: true })
    scroller.addEventListener("pointerdown", markPointerIntent, { passive: true })
    scroller.addEventListener("keydown", markKeyboardIntent)
    const frame = requestAnimationFrame(inspect)
    return () => {
      cancelAnimationFrame(frame)
      scroller.removeEventListener("scroll", inspect)
      scroller.removeEventListener("wheel", markWheelIntent)
      scroller.removeEventListener("touchstart", markTouchIntent)
      scroller.removeEventListener("touchmove", markTouchIntent)
      scroller.removeEventListener("pointerdown", markPointerIntent)
      scroller.removeEventListener("keydown", markKeyboardIntent)
    }
  }, [capturePrependAnchor, hasEarlier, loadingEarlier, requestEarlier, syncTailFollow, transcriptRef, windowStart])

  // THE PHONE HEADER'S TAP (lib/transcriptTop) takes the reader to the top of what is loaded at once, the way
  // "Jump to latest" takes them to the tail, and outranks any hold in flight the same way. Their own move, so
  // tail-follow leaves them there, and a trim of the window's head has no earlier place to put them back on.
  // Through the virtualizer, never a bare `scrollTop`: on an iPhone it saves up the corrections for rows
  // measured during a scroll and applies them 150ms after the scroll ends, and only `scrollToOffset` drops
  // what is saved up. A scroll that climbed there over frames, measuring rows on the way, came back down by
  // 2,158px on a 14,000px thread (iOS 27 Safari, 2026-11-30; mobileThreadTop.e2e.test.ts).
  // It does not ask for an earlier page: one landing over a reader who has just asked for the top would put
  // the top somewhere else. Their next touch there does, as any touch near the top does.
  const jumpToTop = useCallback(() => {
    const scroller = transcriptRef.current
    if (!scroller) return
    readerMovedRef.current = true
    readerInputAtRef.current = performance.now()
    readerAnchorRef.current = null
    nearTopLoadArmedRef.current = false
    readerScrollRef.current = NO_READER_SCROLL
    letGoOfTailHold()
    followingTailRef.current = scroller.scrollHeight - scroller.clientHeight <= tailBand()
    setAtEnd(followingTailRef.current)
    holdAgainstMomentum(scroller, "top", syncTailFollow)
    virtualizer.scrollToOffset(0, { behavior: "instant" })
  }, [holdAgainstMomentum, syncTailFollow, transcriptRef, virtualizer])
  useEffect(() => {
    const scroller = transcriptRef.current
    scroller?.addEventListener(TRANSCRIPT_TOP_EVENT, jumpToTop)
    return () => scroller?.removeEventListener(TRANSCRIPT_TOP_EVENT, jumpToTop)
  }, [jumpToTop, transcriptRef])

  // JUMP TO AN OPEN QUESTION (OpenQuestionsCount): scroll the target question's home card into view,
  // centering it (or top-aligning a tall card so its heading stays visible) and pulsing its outline once.
  // Mounted cards smooth-scroll directly; virtualized-out rows claim the scroller, jump to the row's
  // estimated offset so it mounts, and hold its centered position through ANCHOR_RESTORE_MS while
  // surrounding rows measure.
  const questionNav = useQuestionNav()
  const questionReveal = questionNav?.reveal
  const questionGroupsRef = useRef(questionGroups)
  useLayoutEffect(() => { questionGroupsRef.current = questionGroups })
  useEffect(() => {
    if (!questionReveal) return
    const scroller = transcriptRef.current
    if (!scroller) return
    const { id } = questionReveal
    const rowOfQuestion = () => rowsRef.current.findIndex((row) => {
      if (row.kind === "questions") return row.questions.some((q) => q.id === id)
      if (row.kind === "interactions") return questionGroupsRef.current.tail.some((q) => q.id === id)
      if (row.kind === "message") return placementRef.current.placed.get(row.messageIndex)?.some((q) => q.id === id) ?? false
      return false
    })
    const findCard = (rowKey?: string): HTMLElement | null => {
      const escaped = CSS.escape(id)
      if (rowKey) {
        const scoped = scroller.querySelector<HTMLElement>(`[data-transcript-row-key="${CSS.escape(rowKey)}"] [data-question-id="${escaped}"]`)
        if (scoped) return scoped
      }
      return scroller.querySelector<HTMLElement>(`[data-question-id="${escaped}"]`)
    }
    const targetTopFor = (card: HTMLElement) => {
      const rect = card.getBoundingClientRect()
      const scrollerRect = scroller.getBoundingClientRect()
      return questionCardScrollTop({
        scrollTop: scroller.scrollTop,
        scrollerTop: scrollerRect.top,
        viewportHeight: scroller.clientHeight,
        cardTop: rect.top,
        cardHeight: rect.height,
      })
    }

    readerMovedRef.current = true
    followingTailRef.current = false
    nearTopLoadArmedRef.current = false
    readerScrollRef.current = NO_READER_SCROLL
    letGoOfTailHold()
    virtualizer.options.scrollEndThreshold = -1
    const startedAt = performance.now()
    readerInputAtRef.current = startedAt

    const initialIdx = rowOfQuestion()
    const initialKey = initialIdx >= 0 ? rowsRef.current[initialIdx]?.key : undefined
    const mounted = findCard(initialKey)
    if (mounted) {
      releaseClaim(claimRef.current)
      const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
      // A smooth jump holds the corrections that would cut it short (lib/smoothScroll).
      if (!reduced) markSmoothScroll(scroller)
      scroller.scrollTo({ top: targetTopFor(mounted), behavior: reduced ? "instant" : "smooth" })
      flashQuestionCard(mounted)
      if (reduced) syncTailFollow()
      return
    }
    if (initialIdx < 0) return

    const until = startedAt + ANCHOR_RESTORE_MS
    let flashed = false
    const claim = claimScroller({ tail: "aside" })
    const step = () => {
      if (!aliveRef.current || performance.now() >= until || readerInputAtRef.current > startedAt) {
        releaseClaim(claim)
        syncTailFollow()
        return
      }
      const idx = rowOfQuestion()
      const key = idx >= 0 ? rowsRef.current[idx]?.key : undefined
      const card = findCard(key)
      if (card) {
        const nextTop = targetTopFor(card)
        if (Math.abs(scroller.scrollTop - nextTop) >= 0.5) scroller.scrollTop = nextTop
        if (!flashed) {
          flashed = true
          flashQuestionCard(card)
        }
      } else if (idx >= 0) {
        const offset = virtualizer.getOffsetForIndex(idx, "start")?.[0]
        if (offset !== undefined) scroller.scrollTop = offset
      }
      claim.frame(step)
    }
    step()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one jump per reveal seq
  }, [questionReveal?.seq])

  // Stable for the memoized button: everything it reads is.
  const jumpToLatest = useCallback(() => {
    // JUMP TO LATEST TAKES THE READER THERE AT ONCE, and outranks any hold in flight (releaseHoldsForTail).
    // The button is portalled outside the scroller, so no reader-intent listener sees the press, and the
    // opening landing's 900ms hold put the scroller back on the landing the next frame: a press while a
    // thread at rest was opening did nothing. It was a SMOOTH jump until 2026-11-27, and a smooth scroll
    // across rows still at their estimates restarts from rest each time one measures, because
    // virtual-core's reconcile re-aims at the new end with another smooth `scrollTo`: 59-65 restarts and
    // 5.5-6s to cross a 16,000px folded thread on a stack (colinhacks/frizz#85; openLanding.e2e.test.ts
    // pins both). And `scrollToEnd`, the one move here not written to the scroller (see the guard test on
    // claimScroller), as colinhacks/frizz#90 shipped it: its loop writes only when the tail's offset moves,
    // and the hold and tail-follow keep the reader there meanwhile. A write of the scroller's height measured
    // no different once the fling the hold let go too early was found (holdAgainstMomentum, 2026-11-30).
    releaseHoldsForTail()
    readerMovedRef.current = true
    tailHeightRef.current = -1
    const scroller = transcriptRef.current
    if (scroller) holdAgainstMomentum(scroller, "tail")
    virtualizer.scrollToEnd({ behavior: "instant" })
  }, [holdAgainstMomentum, releaseHoldsForTail, transcriptRef, virtualizer])

  // JUMP TO A SEARCH HIT'S MESSAGE (lib/messageJump), once ChatView has loaded back to it and it is drawn:
  // the question jump's hold above, aimed at the message, through the opening's longer settling (a thread
  // opened from the palette is measuring every row from its estimate), and its body tinted once.
  useEffect(() => {
    if (!jump) return
    const scroller = transcriptRef.current
    const index = rows.findIndex((row) => row.kind === "message" && row.message.sourceId === jump.sourceId)
    if (!scroller || index < 0) return
    settleMessageJump(jump)
    const key = rows[index].key
    const findBody = () => scroller.querySelector<HTMLElement>(`[data-transcript-row-key="${CSS.escape(key)}"] [data-transcript-message]`)
    readerMovedRef.current = true
    followingTailRef.current = false
    nearTopLoadArmedRef.current = false
    readerScrollRef.current = NO_READER_SCROLL
    letGoOfTailHold()
    virtualizer.options.scrollEndThreshold = -1
    setAtEnd(false)
    const startedAt = performance.now()
    readerInputAtRef.current = startedAt
    const until = startedAt + OPEN_AT_MESSAGE_HOLD_MS
    let flashed = false
    const claim = claimScroller({ tail: "aside" })
    const step = () => {
      if (!aliveRef.current || performance.now() >= until || readerInputAtRef.current > startedAt) {
        releaseClaim(claim)
        syncTailFollow()
        return
      }
      const body = findBody()
      if (body) {
        const rect = body.getBoundingClientRect()
        const top = questionCardScrollTop({ scrollTop: scroller.scrollTop, scrollerTop: scroller.getBoundingClientRect().top, viewportHeight: scroller.clientHeight, cardTop: rect.top, cardHeight: rect.height })
        if (Math.abs(scroller.scrollTop - top) >= 0.5) scroller.scrollTop = top
        if (!flashed) {
          flashed = true
          flashMessageRow(body)
        }
      } else {
        // Not mounted: go to where the virtualizer places it, which mounts it, and aim on the next frame.
        const idx = rowsRef.current.findIndex((row) => row.key === key)
        const offset = idx >= 0 ? virtualizer.getOffsetForIndex(idx, "start")?.[0] : undefined
        if (offset !== undefined) scroller.scrollTop = offset
      }
      claim.frame(step)
    }
    step()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refs and stable callbacks; one landing per jump
  }, [jump, rows])

  const virtualItems = virtualizer.getVirtualItems()
  const totalSize = virtualizer.getTotalSize()

  return (
    <TranscriptStaticGrowthContext.Provider value={holdForStaticGrowth}>
    <div
      ref={contentRef}
      data-virtualized-transcript
      data-virtual-row-count={virtualItems.length}
      className="relative w-full"
      style={{ height: heldHeight(totalSize, rows, true) }}
    >
      {virtualItems.map((virtualRow) => {
        const row = rows[virtualRow.index]
        if (!row) return null
        return (
          <div
            key={row.key}
            ref={virtualizer.measureElement}
            data-index={virtualRow.index}
            data-transcript-row-key={row.key}
            data-transcript-source-id={row.kind === "message" ? row.message.sourceId : undefined}
            data-transcript-prepend-anchor={row.kind === "message" || row.kind === "questions" || row.kind === "settled-questions" ? "" : undefined}
            className="absolute left-0 top-0 w-full"
            style={{ transform: `translateY(${virtualRow.start}px)` }}
          >
            {row.kind === "head-anchor" ? null
            : row.kind === "interactions" ? (
              <>
                <InteractionStack thread={thread} className="px-6 pt-5" autoFocusFirst />
                {/* The TAIL group only — questions asked at an older rest render up there, in place. The
                    in-flight answer stays here whatever the questions do: it is the human's newest turn,
                    and the delivered copy of it lands at the tail a second later. */}
                <RegisteredQuestionStack thread={thread} questions={questionsAtTail} inFlight={inFlightAnswers} showSend={questionGroups.tailSend} className="px-6 pt-5" />
              </>
            )
            : row.kind === "questions" ? (
              <RegisteredQuestionStack thread={thread} questions={row.questions} showSend={row.send} className="px-6 pt-5" />
            )
            : row.kind === "settled-questions" ? (
              <SettledQuestionStack questions={row.questions} className="px-6 pt-5" />
            ) : row.kind === "transport-fallback" ? (
              transportFallback ? (
                <div className="px-6 pt-3">
                  <TranscriptSyncFallbackBanner fallback={transportFallback} isFetching={isFetching} onRefresh={refresh} onRetryLive={retryLiveUpdates} />
                </div>
              ) : null
            ) : row.kind === "earlier-history" ? (
              <div className="flex min-h-10 items-center justify-center px-6 text-[11px] text-muted" role="status">
                {earlierError ? (
                  <span className="flex flex-wrap items-center justify-center gap-2 text-center">
                    <span>{earlierError}</span>
                    <button type="button" onClick={requestEarlier} className="rounded-md border border-border px-2 py-1 text-fg/90 hover:bg-panel-2">Retry</button>
                  </span>
                ) : loadingEarlier ? (
                  <span className="flex items-center gap-2"><Loader2 size={12} className="animate-spin" /> Loading earlier messages…</span>
                ) : (
                  <button type="button" data-load-earlier onClick={requestEarlier} className="button-outline rounded-md px-2 py-1 outline-none hover:bg-panel-2 hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60">
                    Load earlier messages
                  </button>
                )}
              </div>
            ) : row.kind === "message" ? (
              <div data-transcript-message className="relative flex flex-col px-6" style={{ paddingTop: row.gap, "--message-flash-top": `${row.gap}px` } as CSSProperties}>
                {row.restGap
                  ? <RestGapLine rest={row.message} at={row.restGap} />
                  : <ThreadMessage meaning={transcript.meaningOf(row.message, row.messageIndex)} showSendButton />}
              </div>
            ) : row.kind === "fold" ? (
              <div className="flex flex-col px-6" style={{ paddingTop: row.gap }}>
                <StretchFold foldKey={row.key} rounds={row.rounds} messages={row.messages} calls={row.calls} onExpand={expandFold} />
              </div>
            ) : row.kind === "chat-fold" ? (
              <div className="flex flex-col px-6" style={{ paddingTop: row.gap }}>
                <ChatFoldLine foldKey={row.key} rounds={row.rounds} calls={row.calls} more={row.more} onExpand={expandFold} />
              </div>
            ) : row.kind === "sign-off-rule" ? (
              <div className="flex flex-col px-6" style={{ paddingTop: row.gap }}>
                <SignOffRule />
              </div>
            ) : row.kind === "turn-changes" ? (
              <div className="flex flex-col px-6" style={{ paddingTop: row.gap }}>
                <TurnChangesRow turn={row.turn} drawn={row.drawn} />
              </div>
            ) : row.kind === "runtime-status" ? (
              <div className="px-6">
                <RuntimeStatusSlot tail={runtimeTail} />
              </div>
            ) : row.kind === "queued-send-now" ? (
              <div className="flex flex-col px-6">
                <QueuedSendNow />
              </div>
            ) : (
              // The QUEUED branch: built straight from `messages`, never through the tool-activity coalescer.
              <div className="relative flex flex-col px-6" style={{ paddingTop: row.gap }}>
                <Message m={row.message} paired={paired[row.messageIndex]} />
              </div>
            )}
          </div>
        )
      })}
      <JumpToLatest
        overlay={jumpOverlay}
        hidden={atEnd}
        onWheel={passWheelToTranscript}
        onJump={jumpToLatest}
      />
    </div>
    </TranscriptStaticGrowthContext.Provider>
  )
}

// "Jump to latest" belongs to the transcript's scroll STATE but not to its scroll CONTENT: it is
// portalled into ChatView's viewport-anchored overlay so it simply floats, motionless, over the
// scrolling column. (It used to render inside the virtualized content and chase the viewport by
// recomputing a content-space `top` every render — which meant it drifted with the content on every
// scroll and snapped back a frame later.)
const JumpToLatest = memo(function JumpToLatest({ overlay, hidden, onJump, onWheel }: { overlay: HTMLElement | null; hidden: boolean; onJump: () => void; onWheel: (event: WheelEvent) => void }) {
  // Not React's `onWheel`, which listens passively: the button's must keep the wheel from the page.
  const wheelTarget = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return
    button.addEventListener("wheel", onWheel, { passive: false })
    return () => button.removeEventListener("wheel", onWheel)
  }, [onWheel])
  // It rises in and sinks out (ui/PresenceFrame) rather than popping, and stays drawn while it leaves.
  // `data-jump-to-latest` marks it only while it is showing, so "is it there?" — which every tail-follow
  // check and e2e asks — reads false the moment the reader reaches the tail, not when the fade ends.
  const presence = usePresence(hidden ? [] : ["jump"], (key) => key)
  if (!overlay) return null
  return (
    <>
      {presence.entries.map(({ key, phase }) => createPortal(
        <PresenceFrame key={key} phase={phase} onSettled={() => presence.settle(key)}>
          <button
            ref={wheelTarget}
            type="button"
            {...(phase === "leaving" ? {} : { "data-jump-to-latest": "" })}
            onClick={onJump}
            // A finger's size on a touch screen: 36px tall at 13px where the desktop pill is 31 at 11 (measured
            // 2026-11-19 at 393px: a 44x28 hit, floating over text the reader is trying to scroll past).
            className="flex items-center gap-1.5 rounded-full border border-border-strong bg-elevated px-3 py-1.5 text-[11px] font-medium text-fg shadow-lg shadow-shadow-ink/30 hover:bg-panel-2 pointer-coarse:min-h-9 pointer-coarse:px-3.5 pointer-coarse:text-[13px] pointer-coarse:active:bg-panel-2"
          >
            {/* Lifted half a pixel at the touch size: centred as a box the 14px arrow's ink read 0.5px below
                the 13px label's cap band (ink-align, 2026-11-19). */}
            <ArrowDown size={12} className="pointer-coarse:size-[14px] pointer-coarse:-translate-y-[0.5px]" />
            Jump to latest
          </button>
        </PresenceFrame>,
        overlay,
        key,
      ))}
    </>
  )
})

// The thread's top bar: title, then "Last active · context" (ThreadHeaderFacts), and at the far right the
// shared HeaderActions closed by the two lifecycle verbs, snooze and mark as done (ThreadLifecycleActions)
// — the same strip on every surface. It carried a Chat|Doc tab strip until 2026-08-06; see
// ThreadView for why that went.
export function ThreadHeader({ slug, onStatusApplied, onClose, showReturnToQueue = false, pane }: { slug: string; onStatusApplied?: () => void; onClose?: () => void; showReturnToQueue?: boolean; pane?: ThreadPaneHooks }) {
  const thread = useThreadSnapshot(slug)
  const markComplete = useMutation({ mutationFn: () => rpc.markComplete({ slug }) })
  // The "Frizz document" header affordance opens .frizz/<slug>.md (threadBody). Many session threads have
  // no such file — a session thread's working files are its own business — so it would dead-end on
  // "No thread file found". Gate it on the doc actually having body content (same stripFrontmatter the
  // drawer renders through), so it shows iff there's a real doc to open. Shares the drawer's cached query
  // (identical key), so opening the drawer adds no extra round-trip.
  const docQ = useQuery({ queryKey: ["threadBody", slug], queryFn: () => rpc.threadBody({ slug }) })
  const hasDoc = stripFrontmatter(docQ.data?.markdown ?? "").trim().length > 0
  // THE CONTROLS BELOW ARE HANDED FUNCTIONS THAT HOLD STILL. This header re-renders on every board delta to
  // the thread, several a second while it runs, and the title, the action strip and the lifecycle verbs are
  // memoized to render only when what they draw changes (ThreadTitle, HeaderActions, SnoozeMenu,
  // StateButton). A function written inline here is a new prop on every delta, and each of them took every
  // delta again with it (2026-12-18).
  const leave = onStatusApplied ?? pane?.exit.dismiss
  const onDoc = useHeldCallback(hasDoc && thread ? () => pushDrawer("doc", thread.id) : undefined)
  const onDone = useHeldCallback(() => markComplete.mutate(undefined, { onSuccess: leave }))!
  const onApplied = useHeldCallback(onStatusApplied)
  const onLeave = useHeldCallback(leave)
  const onDismissCancel = useHeldCallback(pane?.exit.cancel)
  if (!thread) return null
  return (
    <header
      data-thread-header
      className={THREAD_HEADER_CLASS}
    >
      <div className={THREAD_HEADER_TITLE_CLASS}>
        {/* NO THREAD VERB BEFORE THE TITLE. The way out of /full used to be an ArrowLeft standing here,
            which put a whole-thread verb at the one end of the header no other verb lives at, and said
            "previous page" about a control whose job is to change how this thread is SHOWN. It is now
            the closing half of the fullscreen door, in the door's own slot in the action strip below
            (HeaderActions `collapse`).
            The drawer's close is the one thing that does stand here, because it is not a thread verb:
            it is the sheet's own chrome, the same SheetClose every drawer's SheetHeader leads with (see
            there for why it leads, and for its spacing). Wired to the SAME animated close() as the
            backdrop/Esc path (markDrawerClosing + the 210ms slide-out), never an instant unmount.
            Absent in the main workpane (no onClose → no drawer to close). Inside the title group, so
            the ≤640px wrap keeps it on the title's line. */}
        {onClose && <SheetClose onClose={onClose} />}
        <div className="min-w-0 flex-1 leading-tight">
          {/* The name and both rename verbs — click to type, hover for the Claude refresh — are the
              shared ThreadTitle. */}
          {/* The name reads the clock as well as the thread, so it is worked out here at every render, not in
              the title's memo (ThreadTitle.tsx). */}
          <ThreadTitle thread={thread} title={displayTitle(thread)} />
          <ThreadHeaderFacts thread={thread} />
        </div>
      </div>
      {/* At constrained drawer widths, controls get their own deliberate row. This keeps the
          clickable title and its activity stamp readable instead of competing with fixed-width
          tabs/actions, while the control row itself remains a single unbroken cluster. */}
      <div className={THREAD_HEADER_CONTROLS_CLASS}>
        {/* `gap-0.5` — the action strip's own distance (HeaderActions spaces its icons on the same one),
            so the lifecycle verbs that close the strip stand in the row's rhythm. */}
        <div className="flex shrink-0 items-center gap-0.5">
          <HeaderActions
            thread={thread}
            // One fullscreen control, in one slot, on every surface that has a header: the pane toggles in
            // place, a drawer opens the thread full screen, and the phone's full-screen page leaves the way
            // it was entered. The pane had none from 2026-12-04 to 2026-12-22 (PaneFullScreenLink.tsx). The
            // drawer mounted its own after the whole strip until 2026-10-09, so the icon sat on the other
            // side of Retry here.
            fullScreen={pane ? "toggle" : onClose ? "open" : showReturnToQueue ? "close" : undefined}
            onDoc={onDoc}
            onDone={onDone}
            doneBusy={markComplete.isPending}
            onStatusApplied={onApplied}
          />
          {/* Snooze leaves the drawer the way Mark as done does — both take the thread off the reader's
              plate, and the pane moves on at both (maintainer 2026-10-09). The snooze left the drawer
              open until then. */}
          <ThreadLifecycleActions thread={thread} onArchived={onLeave} onDismissCancel={onDismissCancel} onSnoozed={onLeave} />
        </div>
      </div>
    </header>
  )
}

// The transcript's between-block RHYTHM — STEP, the tight run, the picture gap, and the VSpace element
// that draws them — lives in ./rhythm.tsx, and is re-exported here because every caller already reaches
// for it through ChatView. It moved out so the frizz wake renderer can charge the same STEP between the
// two hairlines of a two-part delivery: ChatView imports that renderer, so it cannot import ChatView.
export { STEP, META_CARD_STEP, PICTURE_STEP, USER_TAIL_EXTRA, HUMAN_RUN_STEP, VSpace } from "./rhythm.tsx"
// Adjacent tool activity must read at the SAME tight run whether it's batched in one message or split
// across messages (the tailer chunks a burst of tool calls arbitrarily). The boundary between two
// messages joins that run iff the FIRST ends with a tool band AND the SECOND begins with one (tool-tail
// → tool-head) — so a "let me check:" text-then-tool message sits at the run pitch above the next
// message's leading tool, exactly like two batched tools. Any prose at the boundary keeps STEP (14px).
// …and whether that boundary is a tight run at all, or the ordinary step, is the label question below.
// messageTailIsTool / messageHeadIsTool inspect the LAST / FIRST rendered block; the legacy (no-parts)
// path renders the tool band FIRST then prose, so its head is tools-if-any and its tail is
// tools-only-if-no-prose.
// A sub-agent COMPLETION MARKER message (see lib/subAgentCompletion.ts) is transcript punctuation, not
// a tool band: Message renders it as a wake divider, so every spacing predicate must treat it like the
// boundary event it is now a peer of — never as a tool card.
// The tools this message ENDS / BEGINS with, or null when the rendered edge is prose (or nothing at
// all). Returning the calls rather than a boolean is what lets the label predicates below ask the one
// further question the gap depends on: does that edge draw a one-line digest or a bordered card?
function messageTailTools(m: ChatMessage): TranscriptToolCall[] | null {
  if (m.kind === "event" || m.kind === "reasoning" || m.role === "user") return null
  if (agentCompletionCall(m)) return null
  if (m.parts && m.parts.length > 0) {
    for (let i = m.parts.length - 1; i >= 0; i--) {
      const p = m.parts[i]
      if (p.kind === "tools" ? p.tools.length > 0 : p.text.trim()) return p.kind === "tools" ? p.tools : null
    }
    return null
  }
  return (m.tools?.length ?? 0) > 0 && !m.text.trim() ? m.tools : null
}
function messageHeadTools(m: ChatMessage): TranscriptToolCall[] | null {
  if (m.kind === "event" || m.kind === "reasoning" || m.role === "user") return null
  if (agentCompletionCall(m)) return null
  if (m.parts && m.parts.length > 0) {
    for (const p of m.parts) {
      if (p.kind === "tools" ? p.tools.length > 0 : p.text.trim()) return p.kind === "tools" ? p.tools : null
    }
    return null
  }
  return (m.tools?.length ?? 0) > 0 ? m.tools : null
}
export function messageTailIsTool(m: ChatMessage): boolean {
  return messageTailTools(m) !== null
}
export function messageHeadIsTool(m: ChatMessage): boolean {
  return messageHeadTools(m) !== null
}
// A lightweight single-line META label — an "Agent … finished"/compaction event or a collapsed Codex
// reasoning row. Thoughts and the minimal tool disclosure share one regular light-grey treatment
// (TRANSCRIPT_META_LABEL_CLASS); all remain subordinate transcript activity and therefore join the tight
// run instead of forcing a full STEP break on both sides. A BOUNDARY event is a section-break divider,
// not a quiet label.
function isMetaLabelMessage(m: ChatMessage): boolean {
  return (m.kind === "event" && !m.boundary) || m.kind === "reasoning"
}
// Tail/head predicates for the tight-run spacer: a tool band OR a meta label. An event/reasoning
// message is a single row, so its head and tail are the same meta label.
export function messageTailIsMeta(m: ChatMessage): boolean {
  return isMetaLabelMessage(m) || messageTailIsTool(m)
}
export function messageHeadIsMeta(m: ChatMessage): boolean {
  return isMetaLabelMessage(m) || messageHeadIsTool(m)
}
// The narrower question the tight run turns on: does this edge draw a bare one-line LABEL, or a bordered
// card? A tools part renders as alternating runs (ToolCalls) — ordinary calls collapse into one
// `Ran N tool calls` digest, while a dispatch / background op keeps its own card
// (isToolActivityException) — so the edge's OWN call decides, not the run as a whole.
export function messageTailIsLabel(m: ChatMessage): boolean {
  if (isMetaLabelMessage(m)) return true
  const tools = messageTailTools(m)
  return tools !== null && !isToolActivityException(tools[tools.length - 1])
}
export function messageHeadIsLabel(m: ChatMessage): boolean {
  if (isMetaLabelMessage(m)) return true
  const tools = messageHeadTools(m)
  return tools !== null && !isToolActivityException(tools[0])
}
// …and the OTHER thing an edge can be: a rendered PICTURE, which outweighs both the label and the
// compact card and therefore sets its own gap (PICTURE_STEP) against whatever it neighbours.
export function messageTailIsPicture(m: ChatMessage): boolean {
  const tools = messageTailTools(m)
  return tools !== null && isPictureTool(tools[tools.length - 1])
}
export function messageHeadIsPicture(m: ChatMessage): boolean {
  const tools = messageHeadTools(m)
  return tools !== null && isPictureTool(tools[0])
}
// THE WAIT, DATED (lib/messageTime). A rest the human came back to REST_GAP_MS or more later draws as
// the instant they came back — `Today · 8:33 AM` — in place of "Agent rested · 3d ago": the same hairline
// at the same seam, saying when the new stretch began rather than how long ago the old one ended. Only a
// rest whose next drawn row is the human's own send: one above a wake has already been dropped as a
// restatement (lib/restDividers), and the next row is what both surfaces pass as `next`.
export function restGapOf(rest: ChatMessage, next: ChatMessage | undefined): string | null {
  if (rest.kind !== "event" || rest.boundary !== "rest" || !next || !humanSend(next)) return null
  return restGapAt(rest.at, next.at)
}
// Both surfaces draw it through this. The hover names the END of the wait the label no longer shows; the
// `·` is DividerAge's, so the day and the clock sit the same 4px either side of it as an age does.
export function RestGapLine({ rest, at }: { rest: ChatMessage; at: string }) {
  const { day, time } = dayAndTime(at)
  const wentQuiet = messageStamp(rest.at)?.replace(/^(Today|Yesterday)/, (word) => word.toLowerCase())
  return (
    <div title={wentQuiet ? `Agent rested ${wentQuiet}` : undefined} className="contents">
      <WakeDivider sourceId={rest.sourceId} marker="rest-gap" ariaLabel={`${day}, ${time}`}>
        <time dateTime={at} className="flex shrink-0 items-center gap-1 tabular-nums">
          <span>{day}</span>
          <span aria-hidden="true" className="opacity-50">·</span>
          <span>{time}</span>
        </time>
      </WakeDivider>
    </div>
  )
}

// THE between-message gap, in one function. Both spacing implementations (this file's plain column and
// the virtualized row builder) call it, so neither can drift from the other.
export function messageGap(previous: ChatMessage, next: ChatMessage): number {
  // Two things the human sent in a row stack as one utterance — see HUMAN_RUN_STEP.
  if (humanSend(previous) && humanSend(next)) return HUMAN_RUN_STEP
  // The tight run needs a CARD on at least one side of the seam — that is the whole of it. Two bare
  // label rows fall through to the ordinary STEP, which is what stops a `Ran N tool calls` / thought /
  // shimmer column from painting as one block of grey. See META_CARD_STEP.
  // A picture on either side outranks both of those: it is neither a compact card (so the tight run's
  // premise fails) nor an ordinary block (so STEP under-spaces it). See PICTURE_STEP.
  const picture = messageTailIsPicture(previous) || messageHeadIsPicture(next)
  const tightRun = !picture
    && messageTailIsMeta(previous)
    && messageHeadIsMeta(next)
    && !(messageTailIsLabel(previous) && messageHeadIsLabel(next))
  const base = picture ? PICTURE_STEP : tightRun ? META_CARD_STEP : STEP
  // ...and a little extra under the human's own words, but only where the run of them ENDS — see
  // USER_TAIL_EXTRA. Measured against the NEXT rendered message, so a user message followed by another
  // user message keeps the plain step between them.
  return base + (previous.role === "user" && next.role !== "user" ? USER_TAIL_EXTRA : 0)
}
// Did the HUMAN send this, as the transcript draws it — their bubble or their answers card? `role` alone
// does not say: a Frizz wake, another thread's message and a sub-agent's report all ride in as user
// turns and draw as hairlines (Message's user branch). A wake that carries answers is the exception,
// because Message draws it as the human's answers card.
function humanSend(m: ChatMessage): boolean {
  if (m.role !== "user" || m.kind === "event" || m.kind === "reasoning" || m.providerError) return false
  if (sentByAnotherAgent(m)) return false
  return !m.wake || isAnswersMessage(m)
}
// Matches exactly when Message returns null (an empty/thinking-only assistant turn) — such a message
// takes no slot, so the adjacency-spacer walk must SKIP it (else two spacers stack into a double gap).
export function messageRendersNothing(m: ChatMessage): boolean {
  if (m.kind === "event" || m.kind === "reasoning" || m.role === "user") return false
  if (m.parts?.length) return m.parts.every((p) => (p.kind === "tools" ? !p.tools.length : !p.text.trim()))
  return !m.tools.length && !m.text.trim()
}

// The later of two ISO instants, either of which may be missing or unparseable.
function laterInstant(a: string | undefined, b: string | undefined): string | undefined {
  const ta = Date.parse(a ?? "")
  const tb = Date.parse(b ?? "")
  if (!Number.isFinite(tb)) return a
  return Number.isFinite(ta) && ta >= tb ? a : b
}
// The leading gap for the shimmer that tails a live transcript. The shimmer is a quiet single-line row
// — the LIVE continuation of the very meta column that the reasoning rows and tool bands form above
// it — so it joins their tight run rather than breaking to STEP whenever the last rendered message ends
// in a CARD. (Maintainer 2026-07-31 — the shimmer sat at STEP under a pair of agent cards that were
// themselves at the run pitch under the thought label.) It is itself a bare LABEL, so under ANOTHER
// label it takes the ordinary step instead, exactly as messageGap charges that pair. Prose above it
// still gets the full break, and every other occupant of the runtime-status slot is a card, which
// keeps STEP.
// Returns 0 when nothing rendered above — a leading spacer would then indent the whole column.
export function workingIndicatorGap(messages: readonly ChatMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (inQueuedTail(m) || messageRendersNothing(m)) continue
    // Under a PICTURE it takes the picture's own gap — the pair the maintainer reported (a picture card
    // with the shimmer under it; an image `Read` then, a delivery now). See PICTURE_STEP.
    if (messageTailIsPicture(m)) return PICTURE_STEP
    // The shimmer is itself a bare LABEL, so it joins the tight run only under a CARD — under another
    // label it takes the ordinary step, exactly as messageGap charges that pair.
    if (messageTailIsMeta(m) && !messageTailIsLabel(m)) return META_CARD_STEP
    return STEP + (m.role === "user" ? USER_TAIL_EXTRA : 0)
  }
  return 0
}

// USER_TAIL_EXTRA (the extra air under the last user message of a run) lives in ./rhythm.tsx with the
// rest of them — the VIRTUALIZED row builder is the production path, and both spacing implementations
// have to charge the same number.

// The plain (non-virtualized) message column — the sub-agent drawer. Every surface that stacks messages
// charges its gaps through messageGap, so no surface can invent its own rhythm. That is the whole
// point: the sub-agent drawer used to lay its messages out with a flat `gap-3.5`, which gave a child's
// transcript 14px between successive tool-only turns and 6px inside a batch, i.e. exactly the batch
// seam the tight run exists to erase (maintainer 2026-07-27). A container `gap` CANNOT express this rule — the gap depends
// on the two rows it sits between — so the spacing is explicit VSpace elements and the container must
// stay gap-less.
//
// Messages that render nothing are SKIPPED (no orphan or doubled spacer); `skip` drops messages the
// caller renders elsewhere (the queued tail). Nothing rendered yet → no leading spacer.
export function withMessageSpacers(
  messages: readonly ChatMessage[],
  render: (m: ChatMessage, i: number) => ReactNode,
  skip?: (m: ChatMessage, i: number) => boolean,
): ReactNode[] {
  const out: ReactNode[] = []
  let prev: ChatMessage | null = null
  messages.forEach((m, i) => {
    if (skip?.(m, i)) return
    if (messageRendersNothing(m)) return
    if (prev !== null) out.push(<VSpace key={`s${i}`} h={messageGap(prev, m)} />)
    out.push(render(m, i))
    prev = m
  })
  return out
}

// Interleave a list of block-level nodes with explicit spacers. Nullish entries (e.g. an empty prose
// run) are dropped BEFORE interleaving so a spacer never leads, trails, or doubles.
//
// `h` may be a FUNCTION of the seam — it receives the index of the block BELOW it — for the one rhythm
// a single number cannot express: a picture takes PICTURE_STEP against whatever it neighbours while its
// neighbours keep their own pitch with each other. A caller passing the function form is therefore
// keying on positions the filter above must not shift, so it must pass real nodes only. A seam of 0 draws
// no spacer at all, so the two blocks are true DOM neighbours, which is how two tool rows share a rail.
function withSpacers(blocks: ReactNode[], h: number | ((index: number) => number) = STEP): ReactNode[] {
  const real = blocks.filter((b) => b !== null && b !== undefined && b !== false)
  const out: ReactNode[] = []
  real.forEach((b, i) => {
    const gap = i === 0 ? 0 : typeof h === "number" ? h : h(i)
    if (gap > 0) out.push(<VSpace key={`vs${i}`} h={gap} />)
    out.push(b)
  })
  return out
}
// The seam between two stacked blocks: a picture's own gap where either side of it IS a picture, the
// caller's ordinary pitch otherwise. `edges` runs parallel to the block list. See PICTURE_STEP.
type PictureEdges = { head: boolean; tail: boolean }
const NO_PICTURE: PictureEdges = { head: false, tail: false }
function pictureAwareGap(edges: readonly PictureEdges[], ordinary: number): (index: number) => number {
  return (i) => (edges[i - 1]?.tail || edges[i]?.head ? PICTURE_STEP : ordinary)
}
// A tool BAND's outer edges: the first and last card it draws. Same question messageHeadIsPicture /
// messageTailIsPicture ask across a message boundary, asked inside one message instead.
function toolBandEdges(tools: readonly CollapsedTool[]): PictureEdges {
  return { head: isPictureTool(tools[0]), tail: isPictureTool(tools[tools.length - 1]) }
}

export interface CollapsedTool extends ListedLive {
  name: string
  detail?: string
  // Set for Edit/Write/MultiEdit entries: the (same-file) edits merged into one diff block. Distinct
  // files never merge; a plain tool call has no edits.
  edits?: TranscriptEdit[]
  // Every path a multi-file codex apply_patch named (TranscriptToolCall.files), carried so the run's
  // digest counts each of them (@frizz/shared editedFilesOfCall).
  files?: string[]
  // Set for a multi-line / long Bash call: the raw command, rendered as its own code block. Like
  // edits, a command entry stands alone (never folds into a repeat count).
  command?: string
  // The model-authored one-line description for a Bash command block (the collapsed block's header).
  // Falls back to `detail` (the command's first line) when the model gave no description.
  desc?: string
  // A shell command's captured stdout/stderr (codex's exec_command/shell ships its result in the
  // rollout; Claude Bash results aren't recorded). Rendered as a second pane below the command in the
  // BashBlock. Absent for Claude Bash calls → the command shows alone (the prior behavior).
  output?: string
  // Set for a tool whose result carried an image (e.g. chrome-devtools `take_screenshot`): the absolute
  // path to the decoded screenshot, shown via /local-image once its collapsed ToolImageCard is opened.
  // Like the read/command entries it stands alone — never folds into a ×N repeat count.
  outputImage?: string
  // Generic tool input/source plus terminal result metadata. These fields also retain failure context
  // for specialized cards such as Edit, which normally renders only its diff.
  input?: string
  status?: TranscriptToolCall["status"]
  backgroundState?: TranscriptToolCall["backgroundState"]
  exitCode?: number
  cwd?: string
  sessionId?: string | number
  durationMs?: number
  // Set for a Read call whose result shipped an excerpt: the (capped) file content, rendered as its
  // own collapsed card. Like edits/command, a read entry stands alone (never folds into a repeat
  // count). Absent pre-restart / for older transcripts → the Read renders as a header-only card.
  read?: string
  // Set for an Agent dispatch that shipped a prompt: the AgentBlock card (expands to the dispatch
  // prompt; live/finished state + drill-in in the header). Stands alone — never folds into a ×N count.
  prompt?: string
  subagentType?: string
  agentId?: string
  agentStatus?: "completed" | "failed" | "killed"
  agentElapsedMs?: number
  // Set for a SendMessage (peer/agent-to-agent) call: the SendMessageCard. Like the prompt/read/command
  // entries it stands alone — never folds into a ×N count.
  sendTo?: string
  sendSummary?: string
  sendBody?: string
  sendType?: string
  sendDispatchId?: string
  sendTargetLabel?: string
  // Set for a SendUserFile (file delivery) call: the SentFilesCard renders the delivered files inline —
  // `sentImages` are servable cache paths shown as pictures, `sentFiles` non-image basenames as openable
  // chips, `caption` the label. Stands alone — never folds into a ×N count.
  sentImages?: string[]
  sentFiles?: string[]
  caption?: string
  // Set for a call that carries the whole to-do list (see TranscriptTodo). Renders as a TodoBlock and,
  // like the prompt/read/command entries, stands alone — two consecutive lists are two different list
  // states and must never fold into a ×2 count.
  todos?: TranscriptTodo[]
  // Set for a native AskUserQuestion carrying its structured questions (see TranscriptToolCall.ask).
  // A SETTLED ask renders as read-only question cards — the durable record of a question the human saw,
  // answered or not — and stands alone; a pending one folds like any generic call (the interaction
  // stack owns the answerable copy while it is live).
  ask?: AskQuestion[]
  askAnswers?: (string | null)[]
  count: number
}

// Fold runs of identical (name, detail) tool calls into one entry carrying a repeat count, so a
// burst of e.g. 5 identical Reads renders as one line with a ×5 suffix rather than five rows. Edit
// calls don't fold that way; instead, consecutive edits to the SAME file merge into one entry so a
// MultiEdit fan-out (or adjacent Edits to one file) renders as a single diff block, not a stack of
// near-touching ones. A different file breaks the run.
function collapseTools(tools: TranscriptMessage["tools"]): CollapsedTool[] {
  const out: CollapsedTool[] = []
  for (const t of tools) {
    const last = out[out.length - 1]
    if (t.edit) {
      const hasResultContext = Boolean(t.input || t.output || t.status || t.exitCode !== undefined)
      if (last && last.edits && !hasResultContext && !last.input && !last.output && !last.status && last.edits[0].file === t.edit.file) last.edits.push(t.edit)
      else out.push({ name: t.name, detail: t.detail, edits: [t.edit], input: t.input, output: t.output, status: t.status, backgroundState: t.backgroundState, exitCode: t.exitCode, cwd: t.cwd, sessionId: t.sessionId, durationMs: t.durationMs, count: 1 })
    } else if (t.command) {
      out.push({ name: t.name, detail: t.detail, command: t.command, desc: t.desc, input: t.input, output: t.output, status: t.status, backgroundState: t.backgroundState, exitCode: t.exitCode, cwd: t.cwd, sessionId: t.sessionId, durationMs: t.durationMs, count: 1 })
    } else if (t.outputImage) {
      // A tool whose result carried a PICTURE (an image `Read`, chrome-devtools `take_screenshot`) renders
      // as its own ToolImageCard, the picture one click in — never folds into a ×N run. Ahead of the
      // `read` branch on purpose: a Read of a `.png` is an image first and an excerpt second, so if a
      // result ever ships both, the picture wins and the text rides along in the card's body rather than
      // replacing it.
      out.push({ name: t.name, detail: t.detail, outputImage: t.outputImage, output: t.output ?? t.read, status: t.status, durationMs: t.durationMs, count: 1 })
    } else if (t.read) {
      // A Read that shipped an excerpt renders as its own expandable card — never folds into a ×N run.
      out.push({ name: t.name, detail: t.detail, read: t.read, status: t.status, durationMs: t.durationMs, count: 1 })
    } else if (t.prompt || t.agentId) {
      // An Agent dispatch renders as its own expandable card — never folds into a ×N run. Keyed on
      // EITHER signal, the same pair ToolCardRouter renders on: a Claude dispatch brings a prompt, a
      // codex one brings only the correlation id (its dispatch message is encrypted) and carries the
      // call's own `input` as the expandable body. Keying on the prompt alone dropped agentId here,
      // silently demoting every codex dispatch to a generic card even after the router accepted it.
      out.push({ name: t.name, detail: t.detail, prompt: t.prompt, input: t.input, subagentType: t.subagentType, agentId: t.agentId, agentStatus: t.agentStatus, agentElapsedMs: t.agentElapsedMs, output: t.output, status: t.status, durationMs: t.durationMs, count: 1, ...((t as ListedLive).listedLive ? { listedLive: true as const } : {}) })
    } else if (t.sendTo !== undefined || t.sendBody !== undefined) {
      // A SendMessage (peer message) renders as its own SendMessageCard — never folds into a ×N run.
      out.push({ name: t.name, detail: t.detail, sendTo: t.sendTo, sendSummary: t.sendSummary, sendBody: t.sendBody, sendType: t.sendType, sendDispatchId: t.sendDispatchId, sendTargetLabel: t.sendTargetLabel, status: t.status, durationMs: t.durationMs, count: 1 })
    } else if (t.todos) {
      // A to-do list renders as its own TodoBlock — never folds into a ×N run. Checked BEFORE the
      // input/output branch below, which would otherwise claim a codex plan (its `explanation` rides
      // `input`) and render it as a generic card.
      out.push({ name: t.name, detail: t.detail, todos: t.todos, input: t.input, status: t.status, durationMs: t.durationMs, count: 1 })
    } else if (isSettledAsk(t)) {
      // A settled native ask renders as its own read-only question card(s) — never folds into a ×N
      // run. A PENDING ask deliberately falls through to the generic branches: while it is live the
      // interaction stack draws the answerable copy, and history must not draw it twice.
      out.push({ name: t.name, detail: t.detail, ask: t.ask, askAnswers: t.askAnswers, status: t.status, durationMs: t.durationMs, count: 1 })
    } else if (t.sentImages || t.sentFiles) {
      // A SendUserFile delivery renders as its own SentFilesCard (images inline + caption) — never folds.
      out.push({ name: t.name, detail: t.detail, sentImages: t.sentImages, sentFiles: t.sentFiles, caption: t.caption, status: t.status, durationMs: t.durationMs, count: 1 })
    } else if (t.input || t.output) {
      out.push({ name: t.name, detail: t.detail, files: t.files, input: t.input, output: t.output, status: t.status, backgroundState: t.backgroundState, exitCode: t.exitCode, cwd: t.cwd, sessionId: t.sessionId, durationMs: t.durationMs, count: 1 })
    } else if (
      last &&
      !last.edits && !last.files && !t.files && !last.command && !last.input && !last.output && !last.read && !last.prompt &&
      !last.outputImage && !last.sentImages && !last.sentFiles &&
      last.sendTo === undefined && last.sendBody === undefined &&
      last.name === t.name && last.detail === t.detail &&
      last.status === t.status && last.backgroundState === t.backgroundState && last.exitCode === t.exitCode && last.cwd === t.cwd &&
      last.sessionId === t.sessionId && last.durationMs === t.durationMs
    ) {
      last.count++
    } else {
      out.push({ name: t.name, detail: t.detail, files: t.files, status: t.status, backgroundState: t.backgroundState, exitCode: t.exitCode, cwd: t.cwd, sessionId: t.sessionId, durationMs: t.durationMs, count: 1 })
    }
  }
  return out
}

// Prettify the raw tool name: MCP tools arrive as `mcp__Server__do_thing` — show the last segment.
function prettyToolName(name: string): string {
  const seg = name.split("__").pop() || name
  return seg
}

// `at` is the emitting assistant message's ISO timestamp — the moment the model issued this batch of
// calls, and therefore the clock a pending FOREGROUND card times itself against. Optional: a pre-restart
// server projects messages without it, and a card with no clock marks itself immediately.
// The fold (lib/stretchFolds): the work between the worker's first words and its sign-off, as ONE elision
// hairline, which is what the queue card drew there until the one-thread pane replaced it (maintainer
// 2026-11-12, choosing it back over a meta-label row). Its
// words are the card's: the rounds the worker went round (each begun by a wake), the messages other threads
// sent in, and the tool calls folded, then the hint. It expands ONE WAY and unmounts, as the card's did, so
// it carries no disclosure state.
/** The keys of the rows drawn inside the scroller's view right now (NOTHING FOLDS UNDER THE READER'S EYE). */
function rowKeysInView(scroller: HTMLElement | null): ReadonlySet<string> {
  const keys = new Set<string>()
  if (!scroller) return keys
  const view = scroller.getBoundingClientRect()
  for (const row of scroller.querySelectorAll<HTMLElement>("[data-transcript-row-key]")) {
    const box = row.getBoundingClientRect()
    const key = row.dataset.transcriptRowKey
    if (key && box.height > 0 && box.bottom > view.top && box.top < view.bottom) keys.add(key)
  }
  return keys
}

const StretchFold = memo(function StretchFold({ foldKey, rounds, messages, calls, onExpand }: { foldKey: string; rounds: number; messages: number; calls: number; onExpand: (key: string) => void }) {
  const labels = [
    rounds > 0 ? `${rounds} more round${rounds === 1 ? "" : "s"}` : "",
    messages > 0 ? `${messages} incoming message${messages === 1 ? "" : "s"}` : "",
    calls > 0 ? `${calls} tool call${calls === 1 ? "" : "s"}` : "",
  ].filter(Boolean)
  return (
    <WakeDivider
      icon={FoldGlyph}
      marker="stretch-fold"
      onClick={() => onExpand(foldKey)}
      ariaLabel={`Expand ${labels.join(" and ") || "the work"} before the sign-off`}
    >
      {labels.length > 0 ? (
        <>
          {labels.map((label, i) => (
            <Fragment key={label}>
              {/* Wide only past the first, as the card's was: on a phone's row the first count is the one
                  this line is for. */}
              {i > 0 && <span aria-hidden="true" className={`shrink-0 opacity-50 ${WAKE_DIVIDER_WIDE_ONLY}`}>·</span>}
              <span className={`shrink-0 tabular-nums ${i > 0 ? WAKE_DIVIDER_WIDE_ONLY : ""}`}>{label}</span>
            </Fragment>
          ))}
          <DividerHint />
        </>
      ) : (
        <span className="shrink-0">Click to expand</span>
      )}
    </WakeDivider>
  )
})
// What the hairline is to messageGap: a Frizz wake, the other thing drawn as a hairline here, so it takes
// the rhythm a wake's line takes on either side.
const FOLD_PROBE: ChatMessage = { role: "user", wake: true, text: "", tools: [], parts: [] }
// What a turn's changed files are to messageGap: a tool run's digest, the row it is drawn as (TurnChangesRow).
const TURN_PROBE_TOOLS: TranscriptToolCall[] = [{ name: "Edit" }]
const TURN_PROBE: ChatMessage = { role: "assistant", text: "", tools: TURN_PROBE_TOOLS, parts: [{ kind: "tools", tools: TURN_PROBE_TOOLS }] }

function MinimalToolActivity({ tools, at }: { tools: CollapsedTool[]; at?: string }) {
  const [expanded, setExpanded] = useState(false)
  // An Edit card in here holding a pending comment on its lines opens the fold, so the card can open too.
  const edits = useMemo(() => tools.flatMap((t) => t.edits ?? []), [tools])
  useOpensForDiffComments(edits, () => setExpanded(true))
  const total = tools.reduce((n, t) => n + t.count, 0)
  const label = settledToolActivityLabel(total, editedFileCount(tools))
  return (
    <SettledDisclosure
      mark="tool-activity"
      rootProps={{ "data-tool-activity": "", "data-tool-activity-state": "settled" }}
      label={label}
      ariaLabel={`${expanded ? "Collapse" : "Expand"} ${total} tool ${total === 1 ? "call" : "calls"}: ${label}`}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      <ToolRailRows tools={tools} at={at} />
    </SettledDisclosure>
  )
}

/**
 * A SETTLED DISCLOSURE in the transcript's meta column: one muted label and its chevron, the whole width a
 * button, over a body that mounts only while it is open. A run's `Ran N tool calls` digest and a turn's
 * `Edited N files` row draw this one row, so the two read as one family wherever they stack (2026-12-08;
 * the digest's own until then). `mark` names its data attributes (`data-<mark>-label`, `-chevron`).
 */
function SettledDisclosure({ mark, rootProps, label, ariaLabel, expanded, onToggle, children }: {
  mark: string
  rootProps?: Record<string, string>
  label: string
  ariaLabel: string
  expanded: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  const bodyId = useId()
  return (
    <div {...rootProps} className="flex min-w-0 flex-col">
      <button
        type="button"
        onClick={onToggle}
        onMouseDown={(e) => e.preventDefault()}
        aria-controls={bodyId}
        aria-expanded={expanded}
        aria-label={ariaLabel}
        // Shares TRANSCRIPT_META_LABEL_CLASS rather than restating its type scale — this row and
        // the reasoning label alternate in one column, and the two drifted apart while the size was
        // copied here by hand. Its `py-0.5` (the focus ring's room) is cancelled in layout by
        // `-my-0.5`, so the row is the same 20px line as the reasoning label and as the live Working row
        // it replaces when a run settles — with the padding counted, the settle grew the tail 3px and
        // moved this label 2px below where the shimmer had it (measured on real workers, 2026-10-13).
        className={`group flex w-full min-w-0 items-baseline gap-1.5 rounded -my-0.5 py-0.5 text-left outline-none transition-colors hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60 pointer-coarse:-my-1.5 pointer-coarse:py-1.5 ${TRANSCRIPT_META_LABEL_CLASS}`}
      >
        <span
          {...{ [`data-${mark}-label`]: "" }}
          title={label}
          className="min-w-0 truncate text-muted"
        >
          {label}
        </span>
        <ChevronRight {...{ [`data-${mark}-chevron`]: "" }} aria-hidden="true" size={13} className={transcriptMetaChevronClass(expanded)} />
      </button>
      <Fold open={expanded} id={bodyId}>
        <div className="flex flex-col pt-1.5">
          {children}
        </div>
      </Fold>
    </div>
  )
}

// WHAT ONE SETTLED TURN CHANGED (lib/turnChanges, 2026-12-08): `Edited N files` under the stretch's newest
// sign-off, opening onto one Edit card per file, every edit the turn made to it in one card. The cards start
// shut, as every Edit card does, so the open row reads as a list of files with their +/− counts. A file whose
// calls left no diff to draw (a patch the server could not read back as one file's diff) draws its last call
// as the run drew it, under the file's own name: one multi-file patch is several entries here, each headed
// by its file and each opening onto the whole patch, so the list holds every file the count does. A file the
// turn wrote both ways draws both, the merged card and the patch beside it (lib/turnChanges turnFileCards).
//
// Its cards' lines take comments as the cards in the messages do (EditsCommentScope): each edit names its own
// message. A pending comment opens the row (useOpensForDiffComments) only on an edit whose card in its message
// is NOT drawn: behind the stretch's shut fold, which no comment opens, or in a lead drawn as its words alone,
// or above the window. There the row is the one place the comment can be seen at all. Where the message's own
// card is drawn it opens itself, as it always has, and the row stays shut, so a reload does not draw every
// commented edit twice. Where the reader opens both copies anyway, the comment card stands at one of them,
// the one last worked in (TranscriptComments DIFF_COPY_ATTR), and the rows tint in both.
function TurnChangesRow({ turn, drawn }: { turn: TurnChanges<TranscriptToolCall>; drawn: ReadonlySet<string> }) {
  const [expanded, setExpanded] = useState(false)
  // Each edit's place in its message's prose (DiffAnchor.at), measured as the page sets that prose, so a
  // comment written here is ordered among the message's comments exactly as one on the card in it is. Only
  // while the row is open, the one time its cards are drawn to write on: a long transcript has a row under
  // every settled turn, and measuring is a markdown render per block.
  const measure = useProseLength()
  const edits = useMemo(() => {
    const scoped = turn.files.flatMap((file) => file.edits)
    if (!expanded) return scoped
    const lengths = new Map<string, number>()
    const length = (md: string) => lengths.get(md) ?? lengths.set(md, measure(md)).get(md)!
    return scoped.map((edit) => (edit.lead ? { ...edit, at: leadOffset(edit.lead, length) } : edit))
  }, [turn, expanded, measure])
  return (
    <EditsCommentScope edits={edits}>
      <TurnChangesDisclosure turn={turn} drawn={drawn} expanded={expanded} setExpanded={setExpanded} />
    </EditsCommentScope>
  )
}

function TurnChangesDisclosure({ turn, drawn, expanded, setExpanded }: {
  turn: TurnChanges<TranscriptToolCall>
  drawn: ReadonlySet<string>
  expanded: boolean
  setExpanded: Dispatch<SetStateAction<boolean>>
}) {
  const files = useMemo<CollapsedTool[]>(() => turn.files.flatMap((file) => turnFileCards(file).map((card) => (
    card.kind === "edits"
      ? { name: "Edit", detail: file.file, edits: file.edits.map((scoped) => scoped.edit), count: 1 }
      : { ...collapseTools([card.tool])[0], detail: file.file }
  ))), [turn])
  const unseen = useMemo(() => turn.files.flatMap((file) => file.edits.filter((scoped) => !scoped.sourceId || !drawn.has(scoped.sourceId)).map((scoped) => scoped.edit)), [turn, drawn])
  useOpensForDiffComments(unseen, () => setExpanded(true))
  const n = turn.files.length
  const label = `Edited ${n} file${n === 1 ? "" : "s"}`
  return (
    <SettledDisclosure
      mark="turn-changes"
      rootProps={{ "data-turn-changes": "", [DIFF_COPY_ATTR]: "" }}
      label={label}
      ariaLabel={`${expanded ? "Collapse" : "Expand"} the ${n} file${n === 1 ? "" : "s"} this turn edited`}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      <ToolRailRows tools={files} />
    </SettledDisclosure>
  )
}

// A run of tool rows on one rail: consecutive rows are true DOM neighbours with no gap, so the line in
// lib/diff/diff.css runs unbroken from the first node to the last. Two things end the rail. A picture keeps
// its own air on both sides (see PICTURE_STEP). And a row that is not a row at all, a settled question or a
// thread chat's steer divider, stands apart from the rail at the tight run. A steer draws its divider only
// in a thread's own chat (SendMessageBlock), so in the sub-agent drawer it is an ordinary row on the rail.
function ToolRailRows({ tools, at }: { tools: readonly CollapsedTool[]; at?: string }) {
  const inThreadChat = useContext(ThreadSlugContext) !== null
  const drawsRow = (t: CollapsedTool) => !isSettledAsk(t) && !(inThreadChat && (t.sendTo !== undefined || t.sendBody !== undefined))
  return (
    <>
      {withSpacers(tools.map((tool, i) => <ToolCardRouter key={i} t={tool} startedAt={at} />), (i) => {
        if (isPictureTool(tools[i - 1]) || isPictureTool(tools[i])) return PICTURE_STEP
        return drawsRow(tools[i - 1]) && drawsRow(tools[i]) ? 0 : META_CARD_STEP
      })}
    </>
  )
}

// Default-minimal tool rendering. Ordinary calls become one gerund disclosure regardless of provider
// batching. Dedicated block tools split the run and remain visible: sub-agent and send cards, and — as
// of 2026-08-01 — every LIVE background/detached lifecycle; a finished one folds back in as of
// 2026-09-13 (see lib/toolActivity.isToolActivityException).
function ToolCalls({ tools, at }: { tools: CollapsedTool[]; at?: string }) {
  const runs: { exceptional: boolean; tools: CollapsedTool[] }[] = []
  for (const tool of tools) {
    const exceptional = isToolActivityException(tool)
    const previous = runs[runs.length - 1]
    if (previous?.exceptional === exceptional) previous.tools.push(tool)
    else runs.push({ exceptional, tools: [tool] })
  }

  // A PICTURE sets its own gap against both its neighbours here — the rows batched beside it and the digest
  // below the batch alike. See PICTURE_STEP.
  return (
    <div className="flex flex-col">
      {withSpacers(runs.map((run, runIndex) => (
        run.exceptional
          ? (
              <div key={`exceptions-${runIndex}`} className="flex flex-col">
                <ToolRailRows tools={run.tools} at={at} />
              </div>
            )
          : <MinimalToolActivity key={`activity-${runIndex}`} tools={run.tools} at={at} />
      )), pictureAwareGap(runs.map((run) => toolBandEdges(run.tools)), META_CARD_STEP))}
    </div>
  )
}

// Route a collapsed tool entry to its row. Edit/Bash/Read/Agent get expandable bodies (chevron);
// everything else (Grep, Glob, Read-without-excerpt, MCP, Monitor, a pre-restart Bash with no command)
// is a header-only row. All of them draw on the rail (lib/diff/diff.css).
export function ToolCardRouter({ t, startedAt }: { t: CollapsedTool; startedAt?: string }) {
  const slug = useContext(ThreadSlugContext)
  const thread = useThreadSnapshot(slug)
  const liveBackgroundState = liveBackgroundOperationState(t, thread?.bgShells ?? [])
  if (t.edits && t.status !== "failed" && t.status !== "cancelled") {
    return <DiffBlock edits={t.edits} meta={<ToolStatusMeta status={t.status} backgroundState={t.backgroundState} liveBackgroundState={liveBackgroundState} exitCode={t.exitCode} durationMs={t.durationMs} />} />
  }
  if (t.command) {
    return <BashBlock command={t.command} desc={t.desc ?? t.detail} literalDesc={t.desc === undefined} output={t.output} status={t.status} backgroundState={t.backgroundState} liveBackgroundState={liveBackgroundState} exitCode={t.exitCode} sessionId={t.sessionId} durationMs={t.durationMs} startedAt={startedAt} />
  }
  // The picture comes BEFORE the excerpt: a Read of a `.png` is an image first (see collapseTools).
  if (t.outputImage) return <ToolImageCard name={t.name} detail={t.detail} outputImage={t.outputImage} output={t.output} status={t.status} durationMs={t.durationMs} />
  if (t.read) return <ReadBlock detail={t.detail} read={t.read} status={t.status} durationMs={t.durationMs} />
  // A dispatch renders as an AgentBlock on EITHER signal: a prompt (Claude) or just the correlation id
  // (codex — it encrypts the dispatch message, so there is no prompt to show, but the child is still
  // tracked and drillable). Gating on the prompt alone left every codex sub-agent as a mute generic card.
  if (t.prompt || t.agentId) return <AgentBlock detail={t.detail} prompt={t.prompt} subagentType={t.subagentType} agentId={t.agentId} agentStatus={t.agentStatus} agentElapsedMs={t.agentElapsedMs} status={t.status} durationMs={t.durationMs} />
  if (t.sendTo !== undefined || t.sendBody !== undefined) return <SendMessageBlock to={t.sendTo} summary={t.sendSummary} body={t.sendBody ?? ""} type={t.sendType} dispatchId={t.sendDispatchId} targetLabel={t.sendTargetLabel} status={t.status} durationMs={t.durationMs} at={startedAt} />
  if (t.sentImages || t.sentFiles) return <SentFilesCard images={t.sentImages ?? []} files={t.sentFiles ?? []} caption={t.caption} status={t.status} durationMs={t.durationMs} />
  // The built-in to-do list, ahead of the generic input/output card (a codex plan's `explanation` rides
  // `input`, which that branch would claim first).
  if (t.todos) return <TodoBlock todos={t.todos} note={t.input} node={toolRailNode(t.status)} meta={<ToolStatusMeta status={t.status} durationMs={t.durationMs} />} />
  // A settled native ask: the read-only question card(s), answered or not — see SettledAskBlock.
  if (isSettledAsk(t)) return <SettledAskBlock ask={t.ask ?? []} askAnswers={t.askAnswers} />
  if (t.input || t.output) {
    return <BashBlock name={t.name} command={t.input ?? ""} desc={t.detail} literalDesc output={t.output} status={t.status} backgroundState={t.backgroundState} liveBackgroundState={liveBackgroundState} exitCode={t.exitCode} sessionId={t.sessionId} durationMs={t.durationMs} inputLabel="Input" startedAt={startedAt} />
  }
  return <ToolCard name={t.name} detail={t.detail} count={t.count} status={t.status} backgroundState={t.backgroundState} liveBackgroundState={liveBackgroundState} exitCode={t.exitCode} cwd={t.cwd} sessionId={t.sessionId} durationMs={t.durationMs} startedAt={startedAt} />
}

// A SETTLED native AskUserQuestion, read back out of the transcript: the same question card the
// interaction stack drew while the ask was answerable, now read-only at the place the call happened.
// This is what keeps a question the human saw from vanishing — a follow-up sent instead of an answer
// retires the pending card, and until 2026-08-30 the transcript then held only a generic tool line
// inside a "Ran N tool calls" disclosure (maintainer). An answered ask is headed
// "Answered" and shows the recorded choice, the rest behind "other options"; an unanswered one is headed
// "Question not answered" and folds to its question.
function SettledAskBlock({ ask, askAnswers }: { ask: AskQuestion[]; askAnswers?: (string | null)[] }) {
  return (
    <div data-settled-ask className="flex flex-col gap-1.5">
      {ask.map((q, i) => {
        const view = settledAskView(q, askAnswers?.[i])
        return (
          <QuestionBlockCard
            key={i}
            question={view.question}
            settled={{ chosenIdxs: view.chosenIdxs, text: view.text }}
          />
        )
      })}
    </div>
  )
}

type ToolStatus = NonNullable<TranscriptToolCall["status"]>

// THE TRANSCRIPT'S RIGHT-HAND READING — one renderer for every row's meta slot.
//
// It exists because the slot had TWO of them and they diverged on every axis at once. A column of
// dispatch cards read "3m", "stopped 41m", "failed 12m" in lowercase sans at three alphas, directly
// above "CANCELLED" in amber petite-caps and "FAILED · 12 SEC" in red petite-caps — two typographic
// systems, four saturations, two duration formatters and two separators, for eight readings of the same
// kind (maintainer 2026-07-29).
//
// So the typography and the `·` separator now live HERE, once, and a caller may only choose its WORDS and
// its TONE. Consistency by construction: a new reading cannot invent a second treatment without editing
// this function. `leading-none` keeps the smaller type's box inside the row's line, so a reading cannot
// grow the row it sits on.
function ToolMetaReading({ tone, indicator, label, duration, title }: {
  tone: string
  indicator?: ReactNode
  label?: string
  duration?: string
  title: string
}) {
  return (
    <span className={`flex shrink-0 items-baseline gap-1 whitespace-nowrap text-[11.5px] leading-none tabular-nums ${tone}`} title={title} aria-label={title}>
      {indicator}
      <span>{[label, duration].filter(Boolean).join(" · ")}</span>
    </span>
  )
}

// A foreground call crosses the "long enough to mark" threshold while it is ON SCREEN, so the card has
// to reach that moment ITSELF: it is not a data change, nothing pushes, and the shared 30s liveClock is
// far too coarse to land a 2s edge. One timer per pending card, armed for exactly the remaining time and
// cleared on resolve/unmount — so a batch of fast Reads arms and drops its timers without ever painting,
// and a `sleep 30` lights up 2s in and stays lit.
function useForegroundRunning(status: ToolStatus | undefined, backgroundState: TranscriptToolCall["backgroundState"], startedAt: string | undefined): boolean {
  const [now, setNow] = useState(() => Date.now())
  const pending = isPendingForegroundTool(status, backgroundState)
  const running = foregroundToolIsRunning(status, backgroundState, startedAt, now)
  useEffect(() => {
    // Already marked, or nothing to mark: no timer at all. `running` is what makes this terminate —
    // once it flips true the effect re-runs and returns without arming again.
    if (!pending || running) return
    const started = startedAt ? Date.parse(startedAt) : Number.NaN
    if (!Number.isFinite(started)) return
    // `runAt`, not a bare timer: one that woke a millisecond early stored a `now` just short of the mark,
    // `running` stayed false, the deps did not change, and the mark never lit for that command.
    return runAt(started + FOREGROUND_MARK_AFTER_MS, () => setNow(Date.now()))
  }, [pending, running, startedAt])
  return running
}

// THE LIVENESS MARK, IN THE ROW'S NODE — the same box the dispatch row uses (AgentBlock, below), because it
// is the same statement: something is alive behind this row. It sat in the RIGHT-hand reading instead,
// which put a shell card's blue dot at the
// opposite edge from a sub-agent card's accent one for no reason a reader could name (maintainer
// 2026-07-30).
//
// The glyphs are the shared child-op vocabulary (lib/childOps.ts + BackgroundOpsStrip), so a detached
// shell is marked the SAME way on its transcript card and in the ops panels over the prompt box:
// pulsing blue = running, breathing muted blue = alive but quiet. A row with nothing live behind it keeps
// its ordinary node.
//
// A pending FOREGROUND command marks itself here too, on elapsed time (lib/operationIndicators.ts) —
// the spinner it used to get at the far right is gone. Detached or not, a shell that is running right
// now is the same fact to a reader, and splitting it across two glyphs at two edges meant the LONGEST
// commands — the ones you actually wait on — were the least visible thing on screen.
//
// A finished operation never needs a mark. The mark means the thread still has live work;
// the node and the right-hand
// reading already carry the outcome and the runtime. A briefly
// shipped static "done" dot is what that ruling overturned: marking every settled card meant the column
// was occupied on nearly every row in a scrolled transcript, which is noise wearing the costume of
// information — and a still frame cannot show a pulse, so the finished mark had to be muted to avoid
// reading as live, i.e. it was already conceding it had no business being there.
function ToolLiveMark({ status, backgroundState, liveBackgroundState, startedAt }: { status?: ToolStatus; backgroundState?: TranscriptToolCall["backgroundState"]; liveBackgroundState?: "running" | "stale"; startedAt?: string }) {
  const foregroundRunning = useForegroundRunning(status, backgroundState, startedAt)
  // Precedence follows the READING beside it, exactly: a tracked op's own observed state outranks the
  // call's pending-ness, so a shell whose process the OS has confirmed gone draws the flat stale dot next
  // to the word "stale" — the same mark the dispatch card gives a stale child — even while its call still
  // reads pending. The old right-hand indicator tested `running || pending-background` first and so
  // pulsed at full brightness beside its own "stale" — the same self-contradiction the agent rows had
  // to unlearn. `pending && background` is the fallback: detached, but no live op correlated to it.
  const mark =
    liveBackgroundState === "running" ? (
      <LiveDot aria-hidden hue="shell" data-running-indicator="tool-disclosure" />
    ) : liveBackgroundState === "stale" ? (
      <span className={CHILD_STALE_DOT_CLASS} title={CHILD_STALE_SHELL_TITLE} />
    ) : hasRunningToolIndicator(status, backgroundState) || foregroundRunning ? (
      <LiveDot aria-hidden hue="shell" data-running-indicator="tool-disclosure" />
    ) : null
  if (!mark) return null
  return <span className="frizz-tool-mark">{mark}</span>
}

export function ToolStatusMeta({ status, backgroundState, liveBackgroundState, exitCode, durationMs }: { status?: ToolStatus; backgroundState?: TranscriptToolCall["backgroundState"]; liveBackgroundState?: "running" | "stale"; exitCode?: number; durationMs?: number }) {
  if (!status && durationMs === undefined) return null
  // The GLYPH carries "background", so the words no longer have to. "BACKGROUND RUNNING" in petite-caps
  // beside a dot that already says background was the longest string in the header and pushed the command
  // it annotates into truncation for a fact it was stating twice (maintainer 2026-07-29). The drawn label is the short form; `longLabel` keeps the
  // explicit phrasing for the tooltip and the accessible name, where length costs nothing.
  //
  // A call that finished normally draws no word at all, only its time: a column of "done" said what every
  // settled node already says, and a word only marks an outcome worth stopping on.
  const [label, longLabel] =
    liveBackgroundState === "running"
      ? ["running", "background running"]
      : liveBackgroundState === "stale"
        ? ["stale", "background stale"]
        : status === "pending"
      ? backgroundState === "unknown"
        ? ["unknown", "background / unknown"]
        : ["running", backgroundState === "background" ? "background running" : "running"]
      : status === "failed"
        ? exitCode !== undefined
          ? [`exit ${exitCode}`, `exit ${exitCode}`]
          : ["failed", "failed"]
        : status === "cancelled"
          ? ["cancelled", "cancelled"]
          : status === "completed"
            ? [undefined, "done"]
            : [undefined, undefined]
  const duration = durationMs !== undefined ? formatToolDuration(durationMs) : undefined
  if (!label && !duration) return null
  const title = [longLabel, duration].filter(Boolean).join(" · ")
  const tone = status === "failed" ? "frizz-tool-failed" : status === "cancelled" ? "text-attention" : "text-faint"
  return (
    <ToolMetaReading
      tone={tone}
      title={title}
      label={label}
      duration={duration}
      // NO indicator: every liveness glyph this family draws now leads the row (ToolLiveMark), the
      // detached and the foreground alike. The reading is words only. (The dispatch card still spins
      // here, for the one thing elapsed time cannot say — see AgentBlock: no child record at all.)
    />
  )
}

// A yielded command's result reports how long the INITIAL tool budget ran before yielding. That is
// not the command's duration: rendering it on a still-RUNNING Bash card froze the readout at values
// such as "11 sec" for hours. Pending Bash cards measure from their original transcript timestamp and
// tick live; completed cards keep the provider-derived fixed duration.
function useBashDuration(status: ToolStatus | undefined, startedAt: string | undefined, fixedDurationMs: number | undefined): number | undefined {
  const started = startedAt ? Date.parse(startedAt) : Number.NaN
  const live = status === "pending" && Number.isFinite(started)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!live) return
    const tick = () => setNow(Date.now())
    let interval: ReturnType<typeof setInterval> | undefined
    const first = setTimeout(() => {
      tick()
      interval = setInterval(tick, 1_000)
    }, 1_000 - (Date.now() % 1_000))
    return () => {
      clearTimeout(first)
      if (interval) clearInterval(interval)
    }
  }, [live, startedAt])
  return live ? Math.max(now - started, 0) : fixedDurationMs
}

function contextualDetail(detail?: string, cwd?: string, sessionId?: string | number): string | undefined {
  // "in <dir>" earns its space only when the command ran somewhere OTHER than the project root. codex
  // stamps every exec_command with an absolute `workdir`, which for the overwhelming majority of calls
  // IS the project root — and shortenTarget can't strip that, because it only strips the `root + "/"`
  // PREFIX and an exact match has no trailing slash. So every card carried the same absolute path, and
  // once codex cards gained a reasoning caption that redundant suffix was truncating the caption away.
  const where = cwd && cwd !== store.board?.projectDir ? `in ${shortenTarget(cwd)}` : undefined
  const context = cwd ? where : sessionId !== undefined && !detail?.includes(String(sessionId)) ? `session ${sessionId}` : undefined
  return [detail, context].filter(Boolean).join(" · ") || undefined
}

// A tool detail reads as a file path we can open in the editor when it's a single absolute-path
// token (starts with "/", no spaces, and not the server's 80-char "…" truncation). Commands like
// "git status" and truncated details stay plain text.
function isFilePath(detail: string): boolean {
  return detail.startsWith("/") && !detail.includes(" ") && !detail.includes("…")
}

// What a row is about when that is a target rather than a sentence: a plain absolute path opens in the
// editor and draws repo-relative, anything else (a pattern, a query, an MCP argument) is literal mono text.
function ToolTarget({ detail, shown = detail }: { detail?: string; shown?: string }) {
  if (!shown) return null
  if (detail && isFilePath(detail)) {
    return (
      <span className="min-w-0">
        <PathLink path={detail}>
          <ToolPathText path={shortenTarget(detail)} />
        </PathLink>
      </span>
    )
  }
  return <span className="frizz-tool-detail frizz-tool-detail--mono" title={shown}>{shortenTarget(shown)}</span>
}

// A header-only tool row: the IDENTICAL row as Bash/Read/Edit/Agent (same .frizz-bash container and
// .frizz-bash-header) but with NO expandable body, so its chevron is only the reserved column. This is the
// fallback for every call without a payload — Grep, Glob, a pre-restart command-less Bash / excerpt-less
// Read, MCP tools, Monitor — the COMMON case pre-restart, so it must be indistinguishable from a real row.
// Label left, detail middle, ×N fold right. No call ever reads as bare `Name(detail)` text again.
function ToolCard({ name, detail, count, status, backgroundState, liveBackgroundState, exitCode, cwd, sessionId, durationMs, startedAt }: { name: string; detail?: string; count: number; status?: ToolStatus; backgroundState?: TranscriptToolCall["backgroundState"]; liveBackgroundState?: "running" | "stale"; exitCode?: number; cwd?: string; sessionId?: string | number; durationMs?: number; startedAt?: string }) {
  const shownDetail = contextualDetail(detail, cwd, sessionId)
  return (
    <div className="frizz-bash" title={shownDetail} data-tool-node={toolRailNode(status)}>
      <div className="frizz-bash-header">
        <span className={TOOL_ROW_LEAD}>
          <ToolLiveMark status={status} backgroundState={backgroundState} liveBackgroundState={liveBackgroundState} startedAt={startedAt} />
          <span className="frizz-bash-label shrink-0">{prettyToolName(name)}</span>
          <ToolTarget detail={detail} shown={shownDetail} />
        </span>
        <span className={TOOL_ROW_TAIL}>
          <ToolStatusMeta status={status} backgroundState={backgroundState} liveBackgroundState={liveBackgroundState} exitCode={exitCode} durationMs={durationMs} />
          {count > 1 && <span className="tabular-nums text-[11.5px] leading-none text-faint">×{count}</span>}
          <ToolRowChevron shown={false} />
        </span>
      </div>
    </div>
  )
}

// A tool whose result carried an image (chrome-devtools `take_screenshot`, a Read of a `.png`, codex's
// `view_image`): a row like ReadBlock, COLLAPSED by default, whose body is the picture. A worker takes
// these to check its own work, and the human sees a picture only where the worker chose to SHOW one, in
// a ```lightbox fence (maintainer 2026-10-03). So the call folds into the `Ran N tool calls` digest like any other
// (lib/toolActivity.isToolActivityException), and the picture is one click further in. It reverses
// 2026-08-02, which drew every one of them open.
//
// The one Read the server does NOT hand a picture is a Read of the human's own prompt attachment, whose
// bubble already shows it (server/frizz-paths.ts isPromptAttachmentPath); that call keeps its plain
// header. Opened, the picture sits in the shared frame's mat (ImageFrame) and clicks through to the
// lightbox viewer like any picture; any accompanying text result prints below it.
function ToolImageCard({ name, detail, outputImage, output, status, durationMs }: { name: string; detail?: string; outputImage: string; output?: string; status?: ToolStatus; durationMs?: number }) {
  const [open, setOpen] = useState(false)
  const [broken, setBroken] = useState(false)
  const wait = usePictureWait(outputImage)
  const project = useProjectScope()
  const [frameRef, width] = useFramedPictureWidth()
  const pictureRef = useCallback((img: HTMLImageElement | null) => {
    frameRef(img)
    wait.ref(img)
  }, [frameRef, wait.ref])
  const onLoad = useLoadedImageSize(outputImage)
  const bodyId = useId()
  const label = prettyToolName(name)
  const short = detail ? shortenTarget(detail) : undefined
  return (
    <div data-tool-image className="frizz-bash" data-tool-node={toolRailNode(status)}>
      <ToolDisclosureHeader
        className="frizz-bash-header"
        controls={bodyId}
        expanded={open}
        label={`${open ? "Collapse" : "Expand"} ${label}${detail ? `: ${detail}` : ""}`}
        onToggle={() => setOpen((v) => !v)}
        meta={<ToolStatusMeta status={status} durationMs={durationMs} />}
      >
        <span className="frizz-bash-label shrink-0">{label}</span>
        <ToolTarget detail={detail} />
      </ToolDisclosureHeader>
      <Fold open={open} id={bodyId}>
        <div className="frizz-tool-body">
          <>
            {broken ? (
              <div className="frizz-bash-body break-all text-muted-70">{outputImage}</div>
            ) : (
              <div className={IMAGE_FRAME_MAT}>
                {/* `outputImage` is ALWAYS a hash-named copy in the screenshot cache, so its basename
                    would read "9f2c…c1.png". The alt names the real target instead, and the lightbox
                    viewer titles the picture from it (lib/lightbox.lightboxImageFor). */}
                <img
                  ref={pictureRef}
                  src={width === undefined ? undefined : localImageUrl(outputImage, { project, width })}
                  decoding="async"
                  alt={short ? `${label}: ${short}` : label}
                  data-local-path={outputImage}
                  data-local-project={project}
                  data-local-image="true"
                  {...framedImageProps(outputImage)}
                  onLoad={(e) => {
                    wait.loaded()
                    onLoad(e)
                  }}
                  onError={() => setBroken(true)}
                  className={`cursor-zoom-in ${FRAMED_IMAGE} ${wait.pending ? PICTURE_PENDING : ""}`}
                />
              </div>
            )}
            {output && <pre className="frizz-bash-body frizz-bash-output-body">{output}</pre>}
          </>
        </div>
      </Fold>
    </div>
  )
}

// A SendUserFile delivery — the worker surfacing files to the human. Same row (`frizz-bash`) and header as
// ToolImageCard so it reads as one of the tool rows, but OPEN by default: seeing the delivered
// images IS the point. Body: the images as ONE lightbox gallery — the same object a ```lightbox fence
// draws, because a delivery is the other way a worker SHOWS a picture (via the gated /local-image route)
// — non-image files as openable chips (BlockFile → the gated opener), and the `caption` below in muted
// prose (capped ~65% wide so long captions stay readable against the wide body, not one edge-to-edge line).
function SentFilesCard({ images, files, caption, status, durationMs }: { images: string[]; files: string[]; caption?: string; status?: ToolStatus; durationMs?: number }) {
  const [open, setOpen] = useState(true)
  const bodyId = useId()
  // Uncaptioned tiles: the one `caption` describes the delivery as a whole and prints once, below. It
  // still names each picture in the viewer, whose file is a hash-named cache copy.
  const galleryEntries = useMemo(() => images.map((target) => ({ target, title: caption ?? "Delivered image" })), [images, caption])
  const summary = [
    images.length ? `${images.length} image${images.length === 1 ? "" : "s"}` : "",
    files.length ? `${files.length} file${files.length === 1 ? "" : "s"}` : "",
  ].filter(Boolean).join(" · ")
  return (
    <div className="frizz-bash" data-tool-node={toolRailNode(status)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onMouseDown={(e) => e.preventDefault()}
        aria-controls={bodyId}
        aria-expanded={open}
        aria-label={`${open ? "Collapse" : "Expand"} files sent to you${summary ? `: ${summary}` : ""}`}
        className="frizz-bash-header w-full text-left outline-none focus-visible:outline-solid focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-focus-ink-60"
      >
        <span className={TOOL_ROW_LEAD}>
          <span className="frizz-bash-label shrink-0">Sent to you</span>
          {summary && <span className="frizz-tool-detail">{summary}</span>}
        </span>
        <span className={TOOL_ROW_TAIL}>
          <ToolStatusMeta status={status} durationMs={durationMs} />
          <ToolRowChevron open={open} />
        </span>
      </button>
      <Fold open={open} id={bodyId}>
        <div className="frizz-tool-body">
          <>
            {/* The body's border is the gallery's frame, as ToolImageCard's is its picture's: a framed
                gallery in here drew a bordered box 10px inside the body's own. */}
            {images.length > 0 && <LightboxGallery entries={galleryEntries} framed={false} />}
            {(files.length > 0 || caption) && (
              <div className="flex flex-col gap-1.5 px-2.5 pb-2.5 pt-1.5">
                {files.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {files.map((f, i) => <BlockFile key={`f${i}`} path={f} />)}
                  </div>
                )}
                {caption && <div className="max-w-[65%] font-sans text-[12px] leading-snug text-muted">{caption}</div>}
              </div>
            )}
          </>
        </div>
      </Fold>
    </div>
  )
}

// A multi-line / long Bash command rendered as its own block, COLLAPSED by default: the header is
// the model-authored `description` of the command (falling back to its first line), and clicking
// the header reveals the raw command in mono — pre-wrapped so long lines wrap (wide unbreakable
// content scrolls INSIDE the block, never the page). Past ~16 lines the open body clamps too.
const BASH_MAX_LINES = 16
function BashBlock({
  command,
  desc,
  literalDesc,
  output,
  name = "Bash",
  status,
  backgroundState,
  liveBackgroundState,
  exitCode,
  sessionId,
  durationMs,
  inputLabel,
  startedAt,
}: {
  command: string
  desc?: string
  // The detail is not a sentence the model wrote but a literal: a command's first line, a tool's argument.
  literalDesc?: boolean
  output?: string
  name?: string
  status?: ToolStatus
  backgroundState?: TranscriptToolCall["backgroundState"]
  liveBackgroundState?: "running" | "stale"
  exitCode?: number
  sessionId?: string | number
  durationMs?: number
  inputLabel?: string
  startedAt?: string
}) {
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [outExpanded, setOutExpanded] = useState(false)
  const bodyId = useId()
  const shownDurationMs = useBashDuration(status, startedAt, durationMs)
  const lineCount = useMemo(() => command.split("\n").length, [command])
  const long = lineCount > BASH_MAX_LINES
  // Codex ships the command's stdout/stderr in the same rollout (Claude doesn't), so a codex Bash row
  // carries an `output` pane below the command — clamped + independently expandable like the command.
  const outLineCount = useMemo(() => (output ? output.split("\n").length : 0), [output])
  const outLong = outLineCount > BASH_MAX_LINES
  // A command's working directory is execution metadata, not useful header copy. Keep yielded-session
  // context when present, but let the authored description stand on its own for ordinary Bash calls.
  const shownDesc = contextualDetail(desc, undefined, sessionId)
  const expandable = Boolean(command || output)
  return (
    <div className="frizz-bash" data-tool-node={toolRailNode(status)}>
      <button
        type="button"
        onClick={() => expandable && setOpen((v) => !v)}
        onMouseDown={(e) => e.preventDefault()}
        aria-controls={expandable ? bodyId : undefined}
        aria-expanded={expandable ? open : undefined}
        aria-label={`${expandable ? `${open ? "Collapse" : "Expand"} ` : ""}${prettyToolName(name)}${shownDesc ? `: ${shownDesc}` : ""}`}
        className="frizz-bash-header w-full text-left outline-none focus-visible:outline-solid focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-focus-ink-60"
      >
        <span className={TOOL_ROW_LEAD}>
          <ToolLiveMark status={status} backgroundState={backgroundState} liveBackgroundState={liveBackgroundState} startedAt={startedAt} />
          <span className="frizz-bash-label shrink-0">{prettyToolName(name)}</span>
          <span className={`frizz-tool-detail${literalDesc ? " frizz-tool-detail--mono" : ""}`} title={shownDesc}>{shownDesc ?? ""}</span>
        </span>
        <span className={TOOL_ROW_TAIL}>
          <ToolStatusMeta status={status} backgroundState={backgroundState} liveBackgroundState={liveBackgroundState} exitCode={exitCode} durationMs={shownDurationMs} />
          <ToolRowChevron shown={expandable} open={open} />
        </span>
      </button>
      {expandable && (
        <Fold open={open} id={bodyId}>
          <div className="frizz-tool-body">
            {command && (
              <>
                {inputLabel && <div className="frizz-bash-output-label">{inputLabel}</div>}
                {/* A Bash row's body is a shell command, so it highlights as one and leads with a prompt. A
                    row carrying an `inputLabel` is NOT shell — that is codex's structured tool input reusing
                    this row — and stays plaintext rather than being painted in a grammar it isn't. */}
                <CodeBody
                  text={command}
                  language={inputLabel ? "plaintext" : "bash"}
                  className={`frizz-bash-body${inputLabel ? "" : " frizz-bash-command"}${long && !expanded ? " frizz-bash-clamp" : ""}`}
                />
                {long && (
                  <button
                    type="button"
                    onClick={() => setExpanded((v) => !v)}
                    onMouseDown={(e) => e.preventDefault()}
                    className="frizz-bash-expand px-2.5 pb-1.5"
                  >
                    {expanded ? "Collapse" : `Show all ${lineCount} lines`}
                  </button>
                )}
              </>
            )}
            {output && (
              <>
                {inputLabel && <div className="frizz-bash-output-label">Output</div>}
                <pre className={`frizz-bash-body frizz-bash-output-body${outLong && !outExpanded ? " frizz-bash-clamp" : ""}`}>{output}</pre>
                {outLong && (
                  <button
                    type="button"
                    onClick={() => setOutExpanded((v) => !v)}
                    onMouseDown={(e) => e.preventDefault()}
                    className="frizz-bash-expand px-2.5 pb-1.5"
                  >
                    {outExpanded ? "Collapse" : `Show all ${outLineCount} lines`}
                  </button>
                )}
              </>
            )}
          </div>
        </Fold>
      )}
    </div>
  )
}

// A Read call rendered as a sibling of BashBlock/DiffBlock: a row, COLLAPSED by default, whose header is
// the "Read" label + the repo-relative path (an editor deep-link when the detail is a plain absolute
// path). Expanding reveals WHAT was read — the (server-capped) file excerpt in mono, with the same clamp +
// "Show all N lines" affordance as a long Bash body. Reuses the frizz-bash classes so Bash / Edit / Read
// read as one system.
const READ_MAX_LINES = 16
function ReadBlock({ detail, read, status, durationMs }: { detail?: string; read: string; status?: ToolStatus; durationMs?: number }) {
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const bodyId = useId()
  const lineCount = useMemo(() => read.split("\n").length, [read])
  const long = lineCount > READ_MAX_LINES
  return (
    <div className="frizz-bash" data-tool-node={toolRailNode(status)}>
      <ToolDisclosureHeader
        className="frizz-bash-header"
        controls={bodyId}
        expanded={open}
        label={`${open ? "Collapse" : "Expand"} Read${detail ? `: ${detail}` : ""}`}
        onToggle={() => setOpen((v) => !v)}
        meta={<ToolStatusMeta status={status} durationMs={durationMs} />}
      >
        <span className="frizz-bash-label shrink-0">Read</span>
        <ToolTarget detail={detail} />
      </ToolDisclosureHeader>
      <Fold open={open} id={bodyId}>
        <div className="frizz-tool-body">
          <>
            {/* The excerpt highlights in the grammar of the file that was READ — the same path the
                header links to. An unrecognized extension stays plaintext (no guessing), and the
                `cat -n` line numbers are separated out before the grammar sees them. */}
            <CodeBody
              text={read}
              language={resolveFileLanguage(detail)}
              className={`frizz-bash-body${long && !expanded ? " frizz-bash-clamp" : ""}`}
            />
            {long && (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                onMouseDown={(e) => e.preventDefault()}
                className="frizz-bash-expand px-2.5 pb-1.5"
              >
                {expanded ? "Collapse" : `Show all ${lineCount} lines`}
              </button>
            )}
          </>
        </div>
      </Fold>
    </div>
  )
}

// An Agent dispatch rendered as a sibling of BashBlock/ReadBlock: a row COLLAPSED by default;
// the chevron expands the dispatch PROMPT. TWO affordances, kept distinct: the chevron toggles the
// prompt body, while the DESCRIPTION itself is an underlined link (PathLink treatment) that drills INTO
// that sub-agent's own transcript in a new drawer — for LIVE and COMPLETED children alike (the drawer
// resolves both; an aged-out one degrades to "unavailable").
//
// THE HEADER MIRRORS THE PROMPT-BOX CHILD LINES (maintainer 2026-07-29). A dispatch card and the
// `ChildOpRow` lines under the prompt box name the SAME running child, so they now read the same way,
// in the same order: the liveness MARK first, then the kind ("Agent"), then the title, then the RUNTIME
// right-justified at the far edge. What that cost, deliberately:
//   • the "[subagent_type]" tag went, on the same ruling as the child lines two days earlier — but it
//     came BACK on 2026-08-27, as a resolved model+effort CELL rather than a raw profile name
//     (maintainer). The ruling it
//     overturns was about repeating the PARENT's profile: a dispatch card names a different runtime
//     from the one the prompt box is set to, and after the effort-only split (frizz:high, the model on
//     the Agent tool's own parameter) the model was on no surface at all. The cell is resolved server
//     side — see subagent-profile.ts — so the card, the drawer, the rail tooltip and the resting
//     card's child line all read the same pair;
//   • the state VERB is gone for the two nominal outcomes. A pulsing dot already says "running" and NO
//     mark at all already says "not running any more", so "running 3 min" / "finished 35m" became a
//     bare runtime. A NON-nominal outcome keeps its verb ("stopped · 4m", "failed · 12m"): a mark
//     cannot say that, and losing it would delete the one fact the reader most needs.
//
// The reading itself is `ToolMetaReading` — the transcript's shared right-hand slot — so this row's
// reading, and the one on the Bash row under it, are the same treatment by construction. The MIRROR with
// the child lines is about order and content, not typography: those lines live in the sidebar, the queue
// card and the ops strip, where the compact "41m" form earns its horizontal budget; this row sits in a
// column of tool rows and speaks their language. See lib/agentReading.ts.
// Exported for operation-indicators-fixture.tsx: the agent row is the one card family with TWO
// independent status sources (its own state reading + the shared meta slot), so it needs live fixture
// coverage — the double-indicator bug shipped precisely because the fixture skipped it.
const AGENT_MAX_LINES = 16
export function AgentBlock({
  detail,
  prompt,
  subagentType,
  agentId,
  agentStatus,
  agentElapsedMs,
  status,
  durationMs,
}: {
  detail?: string
  // Only the initial instruction belongs in this disclosure, never fork settings or the spawn ACK.
  // Codex may encrypt it; an unavailable prompt must not be replaced by unrelated tool metadata.
  prompt?: string
  subagentType?: string
  agentId?: string
  agentStatus?: "completed" | "failed" | "killed"
  agentElapsedMs?: number
  status?: ToolStatus
  durationMs?: number
}) {
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const bodyId = useId()
  const body = prompt || "Initial prompt unavailable."
  const lineCount = useMemo(() => (body ? body.split("\n").length : 0), [body])
  const long = lineCount > AGENT_MAX_LINES
  // Thread surface OR sub-agent drawer (a nested dispatch inside a child's own transcript still drills
  // in — the router maps an id it can no longer resolve to "gone", which the drawer states plainly).
  const slug = useChildDrillSlug()
  const thread = useThreadSnapshot(slug)
  // The live tracked sub-agent for this dispatch (matched by tool_use id) — drives the "running Nm"
  // header + spinner. Only present before the transcript records a completion (a finished child has
  // left the live set). The DRAWER, though, resolves live AND completed children, so the title links
  // regardless — it just needs the correlation id + a slug to resolve against.
  const live = !agentStatus && agentId ? (thread?.subAgents ?? []).find((s) => s.id === agentId) : undefined
  // Only "running" animates. Tested positively rather than as "not stale": a RESTED child (its run over,
  // its own fan-out still going — see the shared SubAgentView) is a third reading, and the old negative
  // test would have spun a header for an agent that has stopped.
  const running = live?.state === "running"
  const canDrill = !!(slug && agentId)
  const title = detail ?? "sub-agent"
  // The child's runtime, in the same words the drawer's readout uses. Absent only when the provider
  // recorded nothing at all about it — a legacy transcript, where the column silently collapses.
  const profile = subAgentProfileCell(subagentType)
  // Drives the live runtime, on the same shared 30s tick the child rows use — so the dispatch card's
  // reading and the prompt-box line naming the same child never disagree about how long it has been up.
  const now = useNowMs()

  // THE READING — one derivation for every case (lib/agentReading.ts), so a dispatch card says the same
  // thing in the same words, tone and typography whether or not the client still holds a live record for
  // the child. Two renderers used to split that by data availability and diverged on every visible axis;
  // that module's header documents what each of them got wrong.
  //
  // ONE running indicator per row (maintainer 2026-07-18) still holds, now trivially: the reading never
  // claims liveness at all. A tracked child is marked on the LEFT and reads a bare runtime; an untracked
  // dispatch reads its terminal outcome or nothing. AT MOST one, in every branch, and never a second
  // opinion about whether the child is alive.
  const reading = agentReading({
    agentStatus,
    agentElapsedMs,
    liveState: live?.state,
    liveElapsedMs: live?.startedAt ? Math.max(now - Date.parse(live.startedAt), 0) : undefined,
    status,
    durationMs,
  })

  // The liveness MARK. Every glyph is the shared child-op vocabulary (lib/childOps.ts), so this card and
  // the line under the prompt box mark the same child the same way: pulsing accent = running, flat gray =
  // stale, hollow = rested (its run over, its own fan-out still going). A background SHELL row draws the
  // same way in the same place (ToolLiveMark), in shell blue — one liveness column for the whole
  // transcript, whichever kind of thing is alive behind the row.
  //
  // A RESOLVED child gets no mark (maintainer 2026-08-01). It keeps the ordinary node like every other tool
  // row in the transcript, and the runtime in the right-hand column is what says it ran and stopped.
  const mark =
    running ? (
      <LiveDot aria-hidden hue="agent" data-running-indicator="subagent-disclosure" />
    ) : live?.state === "stale" ? (
      <span className={CHILD_STALE_DOT_CLASS} title={CHILD_STALE_TITLE} />
    ) : live?.state === "rested" ? (
      <span className={CHILD_RESTED_DOT_CLASS} title={CHILD_RESTED_TITLE} />
    ) : null

  function openDrawer() {
    if (!slug || !agentId) return
    pushSubAgentDrawer(slug, agentId, { label: title, subagentType, startedAt: live?.startedAt })
  }

  return (
    <div className="frizz-bash" data-tool-node={reading?.tone === "failed" ? "failed" : undefined}>
      <ToolDisclosureHeader
        className="frizz-bash-header"
        controls={bodyId}
        expanded={open}
        label={`${open ? "Collapse" : "Expand"} Agent dispatch: ${title}`}
        onToggle={() => setOpen((v) => !v)}
        meta={
          // THE READOUT: the child's PROFILE, then its RUNTIME — the order the resting card's own child
          // line already uses ("opus-high · 23m", AwaitingBackgroundCard), parted here by space rather than
          // a dot. Two spans and not one string, because only the runtime half changes tone: a failed child
          // turns that half red, and the model it ran at did not fail.
          //
          // The profile sits HERE rather than beside the "Agent" label, where it was first put. Every
          // tool row in the transcript — Bash, Read, Edit — starts its detail immediately after the kind
          // label, so a variable-width cell in that position made the Agent row the one row whose title
          // began somewhere else: `opus › High`, `sonnet › Medium` and a legacy card with no cell at all
          // each pushed it to a different x, and a column of them read with a ragged left edge. The
          // right-hand slot already varies row to row, so it absorbs a second reading without moving
          // anything the eye scans down.
          (profile || reading) && (
            <span className="flex shrink-0 items-baseline gap-2.5">
              {profile && (
                <span
                  data-subagent-profile
                  // Not on a phone: there "opus 5.5 › High" took the width of the title beside it, which
                  // read "Audit every retry pa…" five rows running. The child's sheet says its profile.
                  className="shrink-0 whitespace-nowrap text-[11.5px] leading-none text-faint phone:hidden"
                  title={`Sub-agent profile: ${profile}`}
                >
                  {profile}
                </span>
              )}
              {reading && (
                <ToolMetaReading
                  tone={reading.tone === "failed" ? "frizz-tool-failed" : "text-faint"}
                  title={reading.title}
                  label={reading.label}
                  duration={reading.duration}
                  // No indicator, ever. This slot is words only: the liveness mark in the node is the one
                  // place the row may claim a child is alive.
                />
              )}
            </span>
          )
        }
      >
        {/* The mark sits in the row's node, so the label stays on one edge whichever state the child is
            in. Same box and same class as a background shell row's mark. */}
        {mark && <span className="frizz-tool-mark">{mark}</span>}
        <span className="frizz-bash-label shrink-0">Agent</span>
        {canDrill ? (
          <button
            type="button"
            aria-label={`Open sub-agent transcript: ${title}`}
            // The profile renders in the header now, so this tooltip is back to naming its own action.
            title="Open sub-agent transcript"
            onClick={openDrawer}
            className="frizz-tool-detail frizz-tool-drill min-w-[4rem] flex-1 text-left outline-none"
          >
            {title}
          </button>
        ) : (
          <span className="frizz-tool-detail min-w-[4rem] flex-1" title={title}>{title}</span>
        )}
      </ToolDisclosureHeader>
      <Fold open={open} id={bodyId}>
        <div className="frizz-tool-body">
          <>
            {body && <pre className={`frizz-bash-body frizz-tool-prose${long && !expanded ? " frizz-bash-clamp" : ""}`}>{body}</pre>}
            {long && (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                onMouseDown={(e) => e.preventDefault()}
                className="frizz-bash-expand px-2.5 pb-1.5"
              >
                {expanded ? "Collapse" : `Show all ${lineCount} lines`}
              </button>
            )}
          </>
        </div>
      </Fold>
    </div>
  )
}

// THE VERB A PEER MESSAGE READS AS — one authority, because two surfaces render it (the parent's
// divider and the drawer's card) and a drift between them would report the same event two ways.
//
// "Steered", not "Sent → <recipient>" (maintainer 2026-07-28). The recipient was rendered as the
// salient token, but a SendMessage to a background agent addresses it by raw agentId — so the most
// prominent thing on the card was a meaningless hash. What the reader needs is the VERB: this turn
// steered another agent.
//
// …except when the recipient is `main`, which INVERTS the direction: that is a background child
// reporting UP to the conversation that dispatched it, so the verb must not claim the child steered its
// own parent. Seen in a sub-agent's drawer, which is exactly where an upward report is read from (the
// chat's report line drills in here), the card read "Steered" for a message the child had sent to its
// dispatcher.
// …and a codex `followup_task` is neither: it QUEUES more work onto an existing sub-agent rather
// than steering the turn in flight, so it gets its own verb instead of borrowing "Steered".
function sendMessageVerb(to: string | undefined, type: string | undefined): string {
  if (type === "shutdown_request") return "Shutdown"
  if (type === "codex_followup") return "Followed up"
  return to === "main" ? "Reported" : "Steered"
}

// WHICH OF THE TWO PEER-MESSAGE RENDERINGS THIS SURFACE GETS.
//
// In a THREAD's chat the maintainer's ruling (2026-07-31) applies. A steer is the same class of event as a completion or an upward report — a child
// this turn touched reaching a notable state — so it draws the same divider and carries no body.
//
// In the SUB-AGENT DRAWER it must stay the CARD, and that is not an inconsistency — it is the other
// half of the same design. The divider's whole contract is "click the title and read it there": a
// steer's text lands in the child's transcript as an incoming message, and an upward report's text is
// read off the child's own `SendMessage` record, which is exactly this card. Hollowing the card out too
// would leave the message unreadable on every surface. `ThreadSlugContext` is set only on a real
// thread's chat (the drawer deliberately provides ChildDrillSlugContext instead), so it is the honest
// test for which surface this is.
function SendMessageBlock({ to, summary, body, type, dispatchId, targetLabel, status, durationMs, at }: { to?: string; summary?: string; body: string; type?: string; dispatchId?: string; targetLabel?: string; status?: ToolStatus; durationMs?: number; at?: string }) {
  const inThreadChat = useContext(ThreadSlugContext) !== null
  if (inThreadChat) return <SendMessageLine to={to} type={type} dispatchId={dispatchId} targetLabel={targetLabel} at={at} />
  return <SendMessageCard to={to} summary={summary} body={body} type={type} status={status} durationMs={durationMs} />
}

// A SendMessage (peer / agent-to-agent messaging) rendered as a sibling of AgentBlock/BashBlock: the
// SAME row, but purpose-built to read as "this agent steered that one" rather than a generic
// SendMessage(...) tool line. The header leads with the kind label ("Steered", or "Shutdown" for a
// shutdown_request), then the model's one-line `summary` (truncated). The
// chevron expands the MESSAGE BODY, rendered as markdown in a quiet indented block (long bodies clamp
// with a "Show all N lines" affordance, exactly like the Bash/Read/Agent bodies). Default state mirrors
// AgentBlock: COLLAPSED when a summary already conveys the gist, OPEN when there's no summary so a
// bodied message isn't hidden behind a chevron showing nothing but the recipient.
//
// This is now the DRAWER-ONLY rendering — see SendMessageBlock for why the thread's own chat draws a
// divider instead, and why this one has to keep its body.
const SEND_MAX_LINES = 16
function SendMessageCard({ to, summary, body, type, status, durationMs }: { to?: string; summary?: string; body: string; type?: string; status?: ToolStatus; durationMs?: number }) {
  const [open, setOpen] = useState(!summary)
  const [expanded, setExpanded] = useState(false)
  const bodyId = useId()
  const html = useMarkdownHtml(body)
  const lineCount = useMemo(() => body.split("\n").length, [body])
  const long = lineCount > SEND_MAX_LINES
  const hasBody = !!body.trim()
  const label = sendMessageVerb(to, type)
  return (
    <div className="frizz-bash" data-tool-node={toolRailNode(status)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onMouseDown={(e) => e.preventDefault()}
        aria-controls={hasBody ? bodyId : undefined}
        aria-expanded={hasBody ? open : undefined}
        aria-label={`${hasBody ? `${open ? "Collapse" : "Expand"} ` : ""}${label}${to ? ` to ${to}` : ""}`}
        className="frizz-bash-header w-full text-left outline-none focus-visible:outline-solid focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-focus-ink-60"
        disabled={!hasBody}
      >
        <span className={TOOL_ROW_LEAD}>
          <span className="frizz-bash-label shrink-0">{label}</span>
          {summary && <span className="frizz-tool-detail">{summary}</span>}
        </span>
        <span className={TOOL_ROW_TAIL}>
          <ToolStatusMeta status={status} durationMs={durationMs} />
          <ToolRowChevron shown={hasBody} open={open} />
        </span>
      </button>
      {hasBody && (
        <Fold open={open} id={bodyId}>
          <div className="frizz-tool-body">
            <>
              {/* The 10px/8px padding mirrors .frizz-bash-body, but the content is MARKDOWN (md-body — sans,
                  13px) so a peer message reads like prose, not a code dump — through LinkedHtml, so a gallery
                  or a diagram in it is drawn as one. The clamp caps a long body at ~320px until "Show all"
                  expands it. */}
              <div className={`px-2.5 py-2 ${long && !expanded ? "frizz-bash-clamp" : ""}`}>
                <LinkedHtml className="md-body" html={html} />
              </div>
              {long && (
                <button
                  type="button"
                  onClick={() => setExpanded((v) => !v)}
                  onMouseDown={(e) => e.preventDefault()}
                  className="frizz-bash-expand px-2.5 pb-1.5"
                >
                  {expanded ? "Collapse" : `Show all ${lineCount} lines`}
                </button>
              )}
            </>
          </div>
        </Fold>
      )}
    </div>
  )
}

// The user chat bubble, right-justified — plain and uncapped. Its own component so the unqueue /
// deliver-now hooks stay out of memoized Message.
// A sent message that carries ⌘I selected context (lib/composerContext.ts — inline `@file:line`
// references over definitions) renders as the HUMAN COMPOSED IT: the prose with a chip at each
// reference, and the definitions dump hidden behind them. The serialized text underneath is untouched
// — this is presentation over the same bytes the worker read (maintainer 2026-09-02). Clicking a chip unfolds that item's quote (and comment)
// under the prose; clicking again, or another chip, folds it. Everything stops propagation because
// the QUEUED bubble is itself a click target (click-to-unqueue).
function SentContextBody({ body, items }: { body: string; items: SentContextItem[] }) {
  const [open, setOpen] = useState<string | null>(null)
  const byToken = useMemo(() => new Map(items.map((item) => [item.token, item])), [items])
  const openItem = open === null ? undefined : byToken.get(open)
  // The same splitter the composer's backdrop uses, over the DEFINED tokens only — a `@thing` with
  // no definition (one the human typed by hand) stays plain text.
  const runs = useMemo(() => splitProseByTokens(body, [...byToken.keys()]), [body, byToken])
  return (
    <>
      {runs.map((run, i) => {
        const item = run.token ? byToken.get(run.token) : undefined
        if (!item) return <LinkifiedText key={i} text={run.text} />
        const isOpen = open === item.token
        return (
          <button
            key={i}
            type="button"
            title={item.display}
            aria-expanded={isOpen}
            onClick={(e) => {
              e.stopPropagation()
              setOpen(isOpen ? null : item.token)
            }}
            onKeyDown={(e) => e.stopPropagation()}
            // Baseline-aligned so the chip reads as part of the sentence; the tints are the bubble's own
            // ink thinned, so they read on its fill in every palette and appearance (the panel/border
            // tokens are fitted to the page and would vanish here).
            className={`inline-flex max-w-56 items-baseline rounded border px-1 align-baseline font-mono-keep text-[11px] leading-snug transition-colors ${
              isOpen ? "border-user-bubble-fg/40 bg-user-bubble-fg/15" : "border-user-bubble-fg/25 bg-user-bubble-fg/[0.08] hover:bg-user-bubble-fg/15"
            }`}
          >
            <span className="truncate">{tokenLabel(item.token)}</span>
          </button>
        )
      })}
      {openItem && (
        // Keyed by the item, quote box and all: another chip's quote opens at its top.
        <span key={openItem.token} className="mt-2 block cursor-auto rounded-md border border-user-bubble-fg/20 bg-user-bubble-fg/[0.06] px-2 py-1.5" onClick={(e) => e.stopPropagation()}>
          <span className="block truncate font-mono-keep text-[11px] text-user-bubble-fg/60">{openItem.display}{openItem.startLine !== undefined ? ` · ${openItem.startLine === openItem.endLine ? `line ${openItem.startLine}` : `lines ${openItem.startLine}-${openItem.endLine}`}` : ""}</span>
          <span className="mt-1 block max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-mono-keep text-[11.5px] leading-4 text-user-bubble-fg/80">{openItem.text}</span>
        </span>
      )}
    </>
  )
}

// A FAILED SEND's row, under its bubble: why it failed, then the operator's three ways out (see
// lib/failedDelivery.ts for what each does and why none of them is automatic). Its own component so the
// hooks behind the actions — one of which reads the board snapshot — mount only for a failed bubble,
// never for every user bubble in the transcript.
//
// The actions need a thread to act on, so they render only inside ThreadSlugContext — the same
// authorization boundary unqueue uses. Without one (a sub-agent's transcript) the error still shows.
function FailedSendRow({ deliveryId, text, rawText, error }: { deliveryId: string; text: string; rawText: string; error?: string }) {
  const slug = useContext(ThreadSlugContext)
  const { retry, edit, dismiss, pending } = useFailedDeliveryActions(slug)
  const button = "rounded-md border border-border-strong bg-panel-2/60 px-2.5 py-1 text-[12px] font-medium text-fg/80 outline-none transition-colors hover:bg-panel-2 hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60 disabled:opacity-45 disabled:hover:bg-panel-2/60 disabled:hover:text-fg/80"
  return (
    <div data-failed-send={deliveryId} className="mt-1 flex flex-col items-end gap-1.5">
      {/* LEFT-aligned inside a right-justified column: a short error hugs the bubble's right edge like
          any one-liner here, and a long one fills the bubble's width as an ordinary paragraph instead of
          a ragged-left block. */}
      <div role="alert" className="text-left text-[12px] leading-snug text-danger-soft [overflow-wrap:anywhere]">
        {/* The first line only: the server already trims, and this keeps an older row's stack trace off
            the screen too. */}
        Not delivered{error ? ` — ${error.split("\n", 1)[0]}` : ""}
      </div>
      {slug && (
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className={button}
            disabled={pending}
            title="Send this message again"
            onClick={() => retry({ deliveryId, text: rawText })}
          >
            Retry
          </button>
          <button
            type="button"
            className={button}
            disabled={pending}
            title="Put this message back in the prompt box"
            onClick={(e) => edit({ deliveryId, text, from: e.currentTarget })}
          >
            Edit
          </button>
          <button
            type="button"
            className={button}
            disabled={pending}
            title="Discard this message"
            onClick={() => dismiss({ deliveryId })}
          >
            Dismiss
          </button>
        </div>
      )}
    </div>
  )
}

// SEND THE QUEUE NOW — one control under the queued messages, always visible, for all of them at once
// (maintainer 2026-10-15). It replaced two things: a ↑ that grew beside whichever queued bubble was
// under the pointer, though it always sent the whole queue, and the "Queued until the agent rests ·
// Send now · Take back" line under a message sent to the queue. The maintainer picked it from six drawn
// candidates (queued-send-now-mockup-fixture, B) and dropped the line's status words with it. A message
// still takes itself back on a click, which its hover lift offers.
//
// It means STOP WAITING, one step at a time. The next message Frizz is holding for the rest goes to the
// agent's next step without interrupting it (deliverQueuedNow `releaseOnly`) — ONE per press, as the
// queue goes out one message per turn (2026-10-20); once nothing is held, a press pushes the queue
// through now, and the runtime moves a running command to the background or cuts the turn (router
// deliverQueuedNow). So a held run takes a press per held message, and one more to interrupt.
//
// ⌘⏎ PRESSES IT whenever nothing is typed (lib/sendNowKey), and it wears that chord on a flat keycap to
// the left of its words, where an arrow stood until 2026-10-19. The maintainer chose the cap from
// fourteen drawn candidates over three rounds (send-now-shortcut-mockup-fixture, O): an outline cap,
// left of the words, whose glyphs turn white and hairline grey with the words on hover, on a 50ms fade
// ("the transition time needs to be much faster" than the 150ms default). The cap is `.send-now-key`
// (styles.css).
//
// A TOUCH SCREEN HAS NO ⌘⏎ AND NO CURSOR (2026-12-01). There the cap gives way to the ↑ the line wore
// before it, and the line becomes a 36px outline pill whose hit halo reaches 44px, under `pointer-coarse`,
// the query every touch size in the app is under (lib/touch.ts). The words and the place are the same.
//
// It carries its own leading spacer and draws nothing when there is nothing it can do, so a surface
// mounts it under its queued tail unconditionally.
export function QueuedSendNow() {
  const slug = useContext(ThreadSlugContext)
  const run = useContext(QueuedRunContext)
  const interruptible = useDeliverQueuedNowSupported(slug)
  const steerable = useThreadCanSteer(slug)
  const pending = useSendNowPending(slug)
  const touch = useTouchPrimary()
  if (!slug || !run) return null
  const step = sendNowStep(run, interruptible, steerable)
  if (!step) {
    // No Send now to offer, because this agent has no way to read a message early. Its place says what
    // the gray bubble is waiting for, which on every other backend the control's own tooltip covers.
    if (steerable || run.held + run.steered === 0) return null
    return (
      <>
        <VSpace h={HUMAN_RUN_STEP} />
        <div data-queued-waits-for-turn className="flex items-baseline justify-end text-[11.5px] leading-[16px] text-muted">Waits for this turn to end</div>
      </>
    )
  }
  // A release hands over one held message, the next; with more held behind it the words say which.
  const releaseTitle = run.held > 1 ? "Send the next one now — the agent reads it at its next step" : "Send it now — the agent reads it at its next step"
  return (
    <>
      <VSpace h={HUMAN_RUN_STEP} />
      <div data-queued-send-now={step} className="flex items-baseline justify-end text-[11.5px] leading-[16px] text-muted">
        <button
          type="button"
          data-send-now
          // Same as every submit affordance beside a live input: never blur on the click path.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => pressSendNow(slug, run)}
          disabled={pending}
          aria-keyshortcuts={touch ? undefined : "Meta+Enter Control+Enter"}
          title={`${step === "release"
            ? releaseTitle
            : "Send now — the worker reads the queue immediately, and a command it is running carries on in the background"}${touch ? "" : " (⌘⏎)"}`}
          // THE HAND REACHES PAST THE INK. The button's box is its ink edge to edge — the keycap's left
          // border to the end of "now", on a 16px line of 11.5px words — so a pointer a hair off either
          // end read as the plain arrow (maintainer 2026-10-20). The
          // `before:` box is an invisible hit halo, 8px either side and 4px above and below (the run's
          // 6px pitch still separates it from the last bubble), and as a positioned pseudo-element it
          // moves nothing. The pointer is declared here as well as by the global button rule.
          className="relative flex cursor-pointer items-baseline outline-none transition-colors duration-50 before:absolute before:-inset-x-2 before:-inset-y-1 before:content-[''] hover:text-fg focus-visible:text-fg disabled:cursor-default disabled:opacity-50 pointer-coarse:h-9 pointer-coarse:items-center pointer-coarse:rounded-full pointer-coarse:border pointer-coarse:border-border-strong pointer-coarse:bg-panel pointer-coarse:px-3.5 pointer-coarse:text-[14px] pointer-coarse:font-medium pointer-coarse:leading-none pointer-coarse:text-fg pointer-coarse:before:-inset-x-0.5 pointer-coarse:active:bg-panel-2"
        >
          {pending ? (
            // The spinner takes the cap's place while the press is in flight, at the arrow's old 1em size
            // and cap-band lift, and the words keep their place.
            <Loader2 aria-hidden className="mr-1 size-[1em] shrink-0 self-baseline translate-y-[calc(0.5em_-_0.5cap)] animate-spin pointer-coarse:-ml-0.5 pointer-coarse:mr-1 pointer-coarse:translate-y-0 pointer-coarse:self-center" strokeWidth={2.4} />
          ) : touch ? (
            // Inside the pill's own 14px padding the arrow's ink stood 17.3px from the left border and the
            // words' 14.4px from the right, 9.2px apart (ink-gaps --touch, dsf 4): 2px in, 2px closer. Its
            // ink sat 0.44px below the words' cap band (ink-align, sans, dark and light, 2026-12-01).
            <ArrowUp aria-hidden className="-ml-0.5 mr-1 size-[1.07em] shrink-0 -translate-y-[0.5px]" strokeWidth={2.2} />
          ) : (
            // An INLINE <kbd> in a plain wrapper: a flex item is blockified, and a block ignores the
            // vertical-align that sets the cap on the words' cap band.
            <span aria-hidden className="mr-[0.44em] shrink-0">
              <kbd className="send-now-key">⌘⏎</kbd>
            </span>
          )}
          <span className="underline decoration-border underline-offset-2 pointer-coarse:no-underline">Send now</span>
        </button>
      </div>
    </>
  )
}

// ANSWERS SENT WITH A NOTE — the prompt box's one Send (2026-10-11) carries the staged answers and the
// typed message as one turn, and it reads as one: the Answers card, and the human's words in their own
// bubble under it. The note of a message that answered both registered and fenced questions is itself
// an answers message (the fenced ones, composed in the browser), so it draws the same way, recursively.
function AnswersWithNote({ m, answers, note }: { m: ChatMessage; answers: PairedAnswer[]; note: string }) {
  const body = (noteText: string, depth: number): ReactNode => {
    if (!noteText) return null
    const inner = depth < 2 ? parseAnswersCard(noteText) : null
    if (inner) return <>{<AnswersCard answers={inner} queued={m.queued} />}{body(answersNote(noteText), depth + 1)}</>
    const report = sentStepsReport(noteText)
    if (report) return <>{<StepsReportCard rows={report.rows} queued={m.queued} />}{report.note && <UserBubble text={report.note} rawText={m.text} queued={m.queued} />}</>
    // No deliveryId: the bubble is half of a send, and taking back half of it is not a thing.
    return <UserBubble text={noteText} rawText={m.text} queued={m.queued} />
  }
  return (
    // Full width and a column, so each child's own `self-end` + 85% cap lands exactly where it would
    // as a direct child of the transcript column.
    <div data-frizz-msg={m.sourceId} data-answers-with-note className="flex w-full flex-col gap-2 self-end">
      <AnswersCard answers={answers} queued={m.queued} />
      {body(note, 0)}
    </div>
  )
}

// A STEPS REPORT draws as the to-do list's reply card, every box it sent ticked as it said, with the words
// typed under it in their own bubble (AwaitingSteps StepsReportCard). A `Done` with no checklist is the
// human typing the word, or a send from before 2026-11-23 that composed it, and stays a bubble.
function sentStepsReport(text: string): { rows: { text: string; done: boolean }[]; note: string } | null {
  const report = stepsReportOf(text)
  return report && report.rows.length > 0 ? report : null
}

function UserBubble({ text, rawText, queued, held, deliveryUnconfirmed, deliveryFailed, deliveryError, deliveryId, sourceId }: { text: string; rawText?: string; queued?: boolean; held?: boolean; deliveryUnconfirmed?: boolean; deliveryFailed?: boolean; deliveryError?: string; deliveryId?: string; sourceId?: string }) {
  // TAKE IT BACK. A still-queued send is the one bubble in the transcript that isn't history yet, so
  // it alone is clickable: the click unqueues it at the provider and hands the words back to the
  // prompt box (see lib/unqueueFollowUp.ts). Three gates, all of them load-bearing:
  //  · ThreadSlugContext — the same authorization boundary the fence-card buttons use. A queued bubble
  //    rendered inside a SUB-AGENT's transcript is not this surface's to retract.
  //  · deliveryId — the provider queued the message under that uuid; without it there is nothing to
  //    address, which is exactly the case for a bubble frizz did not send (one typed in the terminal).
  //  · the backend — a codex steer has no queue to take anything out of.
  const unqueueSlug = useContext(ThreadSlugContext)
  const unqueueSupported = useUnqueueSupported(unqueueSlug)
  const { unqueue, pending: unqueuePending } = useUnqueueFollowUp(unqueueSlug)
  // A HELD message (sent to the queue) is Frizz's alone to hand back, on every backend: no provider
  // has it.
  const unqueueable = Boolean(queued && deliveryId && unqueueSlug && (unqueueSupported || held))
  // On a touch screen the tap asks first (QueuedMessageSheet): a finger has no hover lift to warn that it
  // takes the message back.
  const [actionsOpen, setActionsOpen] = useState(false)
  const bubbleRef = useRef<HTMLDivElement>(null)
  const takeBack = (from: HTMLElement | null) => unqueue({ deliveryId: deliveryId!, text, rawText: rawText ?? text, from })
  // The other half of what can be done to a message that hasn't been read yet — stop waiting for it —
  // is the queue's, not this bubble's: one Send now under the whole run (QueuedSendNow).
  // The composer parks attached files in the draft as TRAILING standalone absolute-path lines
  // (joinComposerValue) and presents them as chips — so a sent message carries those paths as text, and
  // this bubble reprinted the screenshot the human had just attached as a wall of mono path. Peel them
  // back off and render the picture. splitComposerValue is that append's exact inverse: it takes only
  // the trailing run, so a path typed mid-sentence stays the human's own words, and (unlike
  // splitProseAttachments, the agent-prose splitter) it never swallows a ::directive or mermaid line.
  // `text` itself stays whole for the unqueue payload below — restoreDraft must hand the paths back.
  const { prose, attachments } = useMemo(() => splitComposerValue(text), [text])
  const pictures = useMemo(() => attachments.filter((a) => a.kind === "image"), [attachments])
  const pictureEntries = useMemo(() => pictures.map((a) => lightboxEntryForPath(a.path)), [pictures])
  // ⌘I selected context, recovered from the serialization the composer sent. Null for everything
  // else — including pre-footnote-era sends, which keep their plain-text rendering.
  const sentContext = useMemo(() => parseSentContext(prose), [prose])
  // Inline comments the send carried (lib/transcriptComments): the words above them are the note, drawn
  // as the bubble always draws words, and each comment goes under the passage it quotes.
  const sentComments = useMemo(() => parseSentComments(sentContext ? sentContext.body : prose), [sentContext, prose])
  const note = sentComments ? sentComments.note : sentContext ? sentContext.body : prose
  return (
    // `self-end` must stay on THIS node: the parent scroll container is a flex column and the bubble's
    // right-justification depends on being its direct child (see the group-container note above the
    // queued-message stack).
    // A gallery sizes itself from the room it is given, and a column that shrinks to fit its contents
    // gives it none, so a message with one takes the whole 85% (its words still hug the right edge).
    <div data-frizz-msg={sourceId} className={`self-end flex flex-col items-end gap-0.5 max-w-[85%] ${pictures.length > 1 ? "w-[85%]" : ""}`}>
      {/* A RAISED fill a step off the page, in the page's own appearance: it was off-white in dark until
          2026-12-22, and a long first prompt filled a dark window with a white block. whitespace-pre-wrap
          is load-bearing: user text is verbatim, so its line breaks must survive. Skipped entirely for an
          attachment-only send, so the picture stands on its own instead of hanging under an empty pill. */}
      {prose.trim() !== "" && (
        <div
          {...(unqueueable ? {
            role: "button",
            tabIndex: 0,
            "data-unqueue": deliveryId,
            "aria-label": "Unqueue this message and put it back in the prompt box",
            title: unqueuePending ? "Taking it back…" : undefined,
            onClick: (e: ReactMouseEvent<HTMLDivElement>) => {
              if (isTouchPrimary()) setActionsOpen(true)
              else takeBack(e.currentTarget)
            },
            onKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>) => {
              if (e.key !== "Enter" && e.key !== " ") return
              e.preventDefault()
              takeBack(e.currentTarget)
            },
          } : {})}
          ref={bubbleRef}
          // A retractable bubble LIFTS to FULL opacity under the pointer — so the one message in the
          // transcript that is still yours to change says so on hover instead of needing a permanent
          // control that would clutter every send. Opacity alone carries it, because opacity is already
          // the channel encoding "queued" and coming back to solid is exactly the state being offered.
          // NO hover ring: it is a shape nothing else in the app uses. A KEYBOARD focus ring still has to
          // exist, so it keeps the accent — but OFFSET onto the page, which is how every other focus ring
          // in the app is drawn.
          className={`relative ${BLOCK_RADIUS} rounded-br-sm bg-user-bubble px-3.5 py-3 text-[14px] whitespace-pre-wrap [overflow-wrap:anywhere] text-user-bubble-fg ${queued || deliveryFailed ? "opacity-50" : ""} ${unqueueable ? "cursor-pointer transition-opacity hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg" : ""} ${unqueuePending ? "!opacity-30" : ""}`}
        >
          {/* Verbatim bytes, but link-shaped runs (a pasted URL, `#123`, a commit hash) render as the
              anchors they would be in agent prose — see LinkifiedText. The anchors stop their own
              click/keydown propagation, so a link inside a QUEUED bubble opens instead of unqueueing.
              A message carrying ⌘I context renders its references as chips instead (SentContextBody);
              the unqueue payload above stays the whole serialized text either way. */}
          {note.trim() !== "" && (sentContext ? <SentContextBody body={note} items={sentContext.items} /> : <LinkifiedText text={note} />)}
          {sentComments && <SentCommentsList items={sentComments.items} divided={note.trim() !== ""} />}
        </div>
      )}
      {/* Below the words, mirroring the composer (prose in the textarea, chips along its bottom edge) —
          and OUTSIDE the bubble, on the page, so BlockImage/BlockFile carry their normal styling
          instead of a bubble fork, and so the delegated open-local-file click can't collide with a
          queued bubble's click-to-unqueue. No basename caption under a picture: it is the name of the
          file the human just dropped, which they already know, and a failed load falls back to the path
          text anyway. */}
      {attachments.length > 0 && (
        <div className="mt-1 flex w-full flex-col items-end gap-1.5">
          {/* Two pictures or more are ONE gallery, as a ```lightbox fence draws an agent's: justified
              rows side by side, or a sideways strip on a phone, and a viewer that pages through all of
              them. A column of whole screenshots ran eight phone captures 3,600px down the thread
              (2026-12-14). One picture alone stays a BlockImage. */}
          {pictures.length > 1 ? (
            <LightboxGallery entries={pictureEntries} fit />
          ) : (
            pictures.map((a, i) => <BlockImage key={`i${i}-${a.path}`} path={a.path} hideCaption />)
          )}
          {/* Docs share one WRAPPING row (mirroring SentFilesCard) — a column would spend a whole line
              on each pill. `justify-end` keeps the run flush with the bubble's right edge. */}
          {attachments.some((a) => a.kind === "file") && (
            <div className="flex flex-wrap justify-end gap-1.5">
              {attachments.filter((a) => a.kind === "file").map((a, i) => <BlockFile key={`f${i}-${a.path}`} path={a.path} />)}
            </div>
          )}
        </div>
      )}
      {/* Delivery-ledger verdict: no JSONL evidence within the confirmation window — the send likely
          mutated or never reached the agent. Quiet one-liner (not a modal): re-sending is the recovery,
          and the bubble stays gray so the send is still legible above it. This used to read "check the
          terminal", from when a worker sat in a pane an operator could open; there is no such surface
          now, so it states the fact and leaves the next move to them. */}
      {deliveryUnconfirmed && (
        <div className="text-[11px] text-attention-80">Delivery unconfirmed — no receipt from the worker</div>
      )}
      {deliveryFailed && deliveryId && (
        <FailedSendRow deliveryId={deliveryId} text={text} rawText={rawText ?? text} error={deliveryError} />
      )}
      {/* No "click to unqueue" hint: the hover lift above already says the bubble is live, and a
          label spelling that out is noise on every queued send. Only the IN-FLIGHT retraction gets a
          line, because "did my click land?" isn't something the hover state can answer. It reserves no
          layout of its own (`h-0` + overflow) — a line that appeared under the bubble would nudge every
          row below it, the same layout shift that got the old permanent "queued" tag deleted. */}
      {unqueueable && unqueuePending && (
        <div aria-hidden className="h-0 overflow-visible text-[11px] text-muted">Taking it back…</div>
      )}
      {/* Gated on `unqueueable` too: a message that stops being take-back-able while its sheet is up takes the
          sheet with it, rather than leaving an action that can only fail. (Delivery itself remounts the
          bubble out of the queued group, which closes the sheet anyway.) */}
      <SheetPresence>
        {actionsOpen && unqueueable && unqueueSlug && (
          <QueuedMessageSheet text={note.trim() || prose} onTakeBack={() => takeBack(bubbleRef.current)} onClose={() => setActionsOpen(false)} />
        )}
      </SheetPresence>
    </div>
  )
}

// A TRANSCRIPT MESSAGE ON A THREAD SURFACE — `Message`, handed everything its thread says about it.
// The thread view draws a message through this, and it takes only the message's meaning, which the shell
// alone makes (ThreadSurface.tsx MessageMeaning: `transcript.meaningOf(m, index)`), plus what a LAYOUT
// decides (`showSendButton`). Which fence is settled, which registered question the message carries or
// restates, which answers it pairs with and whether its fenced questions are answerable all come from the
// surface (ThreadSurface.tsx ThreadTranscript). Each of those was a prop every call site had to remember —
// four sites in two files, kept alike by tests that grepped each one for the same line — and a prop one
// site forgot was a behaviour one surface silently lacked.
//
// MEMOIZED, and it reads no context (2026-12-18): it read the transcript model until then, and that model
// is new on every change to a running thread's transcript, so every message on screen re-rendered for
// each one. The meaning keeps its identity while its parts do, so only the message a change touched
// renders; threadTranscriptRenders.e2e.test.ts counts it.
//
// `Message` itself stays the component for a message that is NOT a thread's own transcript row: the
// sub-agent sheet's, and a queued bubble, which is the human's unsent words and carries none of this.
export const ThreadMessage = memo(function ThreadMessage({ meaning, showSendButton }: { meaning: MessageMeaning; showSendButton?: boolean }) {
  return (
    <Message
      m={meaning.m}
      showSendButton={showSendButton}
      answering={meaning.answering}
      paired={meaning.paired}
      staleAwaiting={meaning.staleAwaiting}
      doneLive={meaning.doneLive}
      restingCardShown={meaning.restingCardShown}
      stepsDone={meaning.stepsDone}
      shadowedBy={meaning.shadowedBy}
      placed={meaning.placed}
      settledPlaced={meaning.settledPlaced}
      suppressedQuestionIds={meaning.suppressedQuestionIds}
      fenceQuestions={meaning.fenceQuestions}
    />
  )
})

// Exported for the transcripts that are not a thread's own (the sub-agent sheet) and for the fixtures; a
// thread surface draws through ThreadMessage above. `answering` (the live message only) makes each
// ```question block answerable in place; without it the blocks render read-only.
//
// MEMOIZED (the render-perf thread's chip-click fix): a surface re-renders on EVERY chip click /
// composer keystroke (answer + draft state live at surface level) and on every board delta, and each
// such render used to re-run every visible Message's whole subtree —
// markdown/diff/tool cards included. Props are memo-friendly by construction: `m` keeps identity for
// unchanged messages (TanStack Query's structural sharing on both the poll and socket write paths),
// `answering` is undefined for all but the live message (and identity-stable via useLiveAnswering's
// useMemo unless answers/blocks actually changed). So only the message whose inputs really changed
// re-renders; everything else bails out at the memo boundary.
// `paired` is the precomputed question↔answer pairing for a composed-answer user message (see
// pairAllAnswers — computed at the LIST level because the lookback needs the whole message list, which
// a per-message component deliberately doesn't get). Memo-friendly by construction: it's null (a stable
// primitive) for every ordinary message, so only actual answers-messages ever see a prop change.
// undefined (a consumer that doesn't precompute, e.g. the sub-agent sheet) → internal unpaired fallback.
// Lifecycle controls never belong to a transcript message: every Done card stays presentation-only,
// while the owning thread surface renders one stable footer.
// `shadowedBy` is the registered questions standing at this message's REST (lib/questionShadow), so a
// ```question fence that merely restates one of them never draws its own card — the REGISTERED card is
// the one the human answers, because answering it settles the row. Undefined for every message at a rest
// with no registration, which keeps the memo boundary intact.
// `restingCardShown` — the resting card at the transcript's tail is stating THIS message's ```awaiting
// fence (restingCardWins on the owning thread: the card takes the slot), so the fence block is skipped here exactly as a settled
// one is. It has to be a skip at this level and not a null from FenceCard: the block list is interleaved
// with explicit spacers, and a card that renders null still spent one — a 14px gap dangling under the
// prose, above the resting card (maintainer 2026-08-28, with a screenshot of the gap). Only the last
// agent message ever carries it, so the memo boundary holds for every other row.
// `fenceQuestions` — EVERY registered row the thread knows, open and answered — present exactly when the
// thread speaks THE QUESTION FENCE (dispatched after QUESTION_FENCE_RETIRED_AT; useFenceQuestions). Its
// presence switches the splitter to that grammar, and a fence's `id:` resolves against it: an open row
// draws its live card in the fence's slot, an answered or closed one its greyed card, and an ask that
// names no row yet draws read-only from its own bytes. One array per surface, memoized, so the memo
// boundary holds.
// `stepsDone` — what the human's reply to this message's rest on steps said was done (lib/stepsAnswer
// stepsDoneReplies), which its settled steps card draws ticked. Absent on every other row.
// `doneLive` — the thread rests on THIS message's ```done card, so it draws Mark as done (ThreadTranscript
// doneIdx). A thread surface passes it on every row; absent, the card keeps the verb exactly while its
// awaiting fence would be live (`staleAwaiting`), which is the rule for every other transcript.
/** The sign-off file's prose with its `- [ ]` items lifted out: the steps standing together are one card. */
function signOffProseParts(text: string): (ReturnType<typeof splitProseAttachments>[number] | { kind: "steps"; steps: SignOffStep[] })[] {
  const parts: ReturnType<typeof signOffProseParts> = []
  for (const part of readSignOffSteps(text)) {
    const last = parts.at(-1)
    if (part.kind === "prose") parts.push(...splitProseAttachments(part.md))
    else if (last?.kind === "steps") last.steps.push(part)
    else parts.push({ kind: "steps", steps: [part] })
  }
  return parts
}
type MessageProps = { m: ChatMessage; answering?: MessageAnswering; paired?: PairedAnswer[] | null; showSendButton?: boolean; staleAwaiting?: boolean; doneLive?: boolean; shadowedBy?: readonly RegisteredQuestionView[]; placed?: readonly RegisteredQuestionView[]; settledPlaced?: readonly SettledQuestion[]; suppressedQuestionIds?: ReadonlySet<string>; fenceQuestions?: readonly FenceQuestionRow[]; restingCardShown?: boolean; stepsDone?: StepsReply }
// EVERY MESSAGE SAYS WHEN IT WAS SAID ON HOVER — `Today at 8:33 AM` as the browser's own tooltip
// (lib/messageTime). Here, around every branch of the body, so a bubble, a prose turn, a tool run and a
// hairline all carry it on every surface, the sub-agent sheet's included. `contents` keeps the wrapper
// out of layout: the body's root is still the flex item its row lays out. A `title` on anything inside
// (a divider's quoted title, a link) is nearer the pointer and wins there. A queued bubble has not been
// said yet and carries none.
export const Message = memo(function Message(props: MessageProps) {
  const stamp = props.m.queued ? null : messageStamp(props.m.at)
  return (
    <div title={stamp ?? undefined} className="contents">
      <MessageBody {...props} />
    </div>
  )
})
// The error card under its thread's own provider, from whichever surface draws it. A scalar over the
// store, as useDeliverQueuedNowSupported does: a board push must not re-render the transcript's cards.
function ThreadProviderErrorCard({ error }: { error: ProviderError }) {
  const slug = useContext(ThreadSlugContext)
  const provider = useSyncExternalStore(
    (onChange) => subscribe(store, onChange),
    () => {
      const thread = slug ? threadBySlug(store.board, slug) : undefined
      return providerNameFor(thread?.backend, thread?.model)
    },
    () => "Agent",
  )
  return <ProviderErrorCard error={error} provider={provider} />
}

function MessageBody({ m, answering, paired, showSendButton, staleAwaiting, doneLive, shadowedBy, placed, settledPlaced, suppressedQuestionIds, fenceQuestions, restingCardShown, stepsDone }: MessageProps) {
  // ANSWERING ON A PHONE happens in a sheet, one question at a time (MobileAnswerSheet) — the cards in
  // the transcript stay READ-ONLY there, so the questions are still visible in the context that
  // produced them but a 44pt-thumb answer never has to land on a 24pt chip inside a scrolling message.
  const isMobile = useIsMobile()
  const [answerSheetOpen, setAnswerSheetOpen] = useState(false)
  // The surface's prompt box sends the staged answers (lib/sendScope), so this message draws no Send
  // of its own. False wherever no prompt box is mounted — a sub-agent's sheet, a phone thread page.
  const promptBoxSends = usePromptBoxSends()
  // An event line (a sub-agent completion) is transcript PUNCTUATION — a quiet full-width line, not a
  // bubble or a tool band. Rendered before the role branches (its role field is nominal).
  if (m.providerError) return <ThreadProviderErrorCard error={m.providerError} />
  const fork = forkDividerOf(m)
  if (fork) return <ForkDivider target={fork} sourceId={m.sourceId} />
  // A takeover's link to the other thread (`frizzctl takeover`): a divider whose title opens that thread.
  if (m.kind === "event" && m.continuation) return <ContinuationLine continuation={m.continuation} sourceId={m.sourceId} at={m.at} />
  if (m.signOffSave !== undefined) return <SignOffSaveLine rev={m.signOffSave} note={m.text} sourceId={m.sourceId} at={m.at} />
  if (m.kind === "event") return <EventLine text={m.text} boundary={m.boundary} humanInteraction={m.humanInteraction} sourceId={m.sourceId} at={m.at} />
  // A model-reasoning summary (Codex, and every ACP agent's coalesced turn block) — quiet punctuation
  // like an event line, but CLICKABLE to expand the full reasoning. Rendered before the role branches
  // (its role field is nominal, like an event).
  if (m.kind === "reasoning") return <ReasoningBlock text={m.text} sourceId={m.sourceId} />
  // A SUB-AGENT COMPLETION — the same class of event as the background-shell wake above, so it takes
  // the same divider (see AgentCompletionLine). Routed here, before the tool-band walk, so the marker
  // copy never renders as a second AgentBlock card.
  const completion = agentCompletionCall(m)
  if (completion) return <AgentCompletionLine call={completion} sourceId={m.sourceId} at={m.at} />
  // User messages: right-justified chat bubble; agent output stays left-aligned prose. A follow-up
  // that's been sent but not yet echoed by the transcript shows as a grayed-out bubble — the dimming
  // alone signals queued (a "queued" tag under the bubble caused layout shift when it cleared).
  if (m.role === "user") {
    // CR/CRLF → LF: a terminal-injected follow-up round-trips carriage-return-separated, and the pre-wrap
    // bubble honors \n but not a lone \r → the breaks collapse into a run-on. Normalize for BOTH render
    // paths (the server does this too, but this is the definitive per-surface guarantee for user text).
    let text = messagePresentationText(m).replace(/\r\n?/g, "\n")
    // OUR OWN composed multi-block answer — either wire form ("Answers:\n1. …\n2. …" for the live ask,
    // "Answers to earlier questions:\n1. “Q” → A" for a buried one, both from useLiveAnswering.sendAnswers)
    // renders as a structured answers card echoing the question component — not a flat run-on bubble.
    // Non-matching text (and a parse hiccup → null) falls back to the plain bubble; text is never lost.
    let answers = paired !== undefined ? paired : parseAnswersCard(text)
    // A send whose only rows are dismissals draws as the words the human typed (userSendShown). A failed
    // send keeps its whole wire, which is what a retry sends again.
    if (m.deliveryState !== "failed") ({ text, answers } = userSendShown(text, answers))
    // …unless it FAILED: the answers card has no failure row, and a failed send must always show its
    // Retry / Edit / Dismiss (lib/failedDelivery.ts). The plain bubble carries the same words.
    if (answers && m.deliveryState !== "failed") {
      const note = answersNote(text)
      if (!note && m.deliveryState !== "held") return <AnswersCard answers={answers} queued={m.queued} sourceId={m.sourceId} />
      return <AnswersWithNote m={m} answers={answers} note={note} />
    }
    // The to-do list's report, as the answers above: a failed send keeps the plain bubble and its Retry.
    const report = m.deliveryState !== "failed" ? sentStepsReport(text) : null
    if (report && !report.note) return <StepsReportCard rows={report.rows} queued={m.queued} sourceId={m.sourceId} />
    if (report) {
      return (
        <div data-frizz-msg={m.sourceId} className="flex w-full flex-col gap-2 self-end">
          <StepsReportCard rows={report.rows} queued={m.queued} />
          <UserBubble text={report.note} rawText={m.text} queued={m.queued} />
        </div>
      )
    }
    // A scheduler wake is recorded as a user turn because it is pasted into the worker's composer —
    // but FRIZZ wrote it, not the human, so it must not wear the human's right-justified
    // bubble. `m.wake` is the server's own tell (the delivery token it stripped), never a text guess.
    // FrizzWake routes every one of them, the Goal's repeating prompt included: that used to be picked
    // off here, ahead of it, and a delivery carrying SEVERAL wakes has to be cut apart before any single
    // wake's parser is allowed to read it.
    if (m.wake) return <FrizzWake steer={m.wakeSteer} text={text} sourceId={m.sourceId} at={m.at} />
    // A SIDEWAYS writer of a user turn the human didn't type: another top-level thread messaging this
    // one. An expandable hairline naming and linking the sender — see SessionMessageLine.
    if (m.sessionPeer) return <SessionMessageLine peer={m.sessionPeer} text={text} queued={m.queued} sourceId={m.sourceId} at={m.at} />
    // …and the same correction for the OTHER writer of a user turn the human didn't type: a background
    // sub-agent pushing a report up to its parent through `SendMessage({to:"main"})`. `m.peerFrom` is the
    // server's own tell (it parsed the <agent-message> wrapper and put the body in displayText, which
    // `text` above already carries), never a text guess made here. It renders as a wake divider rather
    // than any kind of bubble — see SubAgentReportLine.
    if (m.peerFrom) return <SubAgentReportLine from={m.peerFrom} unnamed={m.peerUnnamed} dispatchId={m.peerDispatchId} sourceId={m.sourceId} at={m.at} />
    // `rawText` rides alongside the presentation text because the two differ: the bubble shows the
    // stripped/normalized copy, while the optimistic cache entry an unqueue has to evict is keyed on
    // the message's own raw text.
    return <UserBubble text={text} rawText={m.text} queued={m.queued} held={m.deliveryState === "held"} deliveryUnconfirmed={m.deliveryState === "unconfirmed"} deliveryFailed={m.deliveryState === "failed"} deliveryError={m.deliveryError} deliveryId={m.deliveryId} sourceId={m.sourceId} />
  }

  // Build ONE ordered list of block-level children, then interleave with explicit spacers. The
  // FIDELITY invariant: visual order == turn order. We render `m.parts` in block order — a "Let me
  // draft the notes:" text lead-in sits directly above the tool band it introduces, never hoisted
  // above earlier prose. A question-block index (`qi`) threads across all text parts so the answering
  // controller (which numbers ```question blocks over the flat text, same order) lines up.
  const blocks: ReactNode[] = []
  // Runs PARALLEL to `blocks`: which of each block's own edges is a rendered PICTURE, so a tool band
  // that BEGINS or ENDS on one takes PICTURE_STEP against the block beside it rather than the STEP.
  //
  // Only a tool CARD counts. A picture a worker writes into its own prose — as a bare absolute path
  // (BlockImage, below) or as Markdown `![](…)` (inside ProseHtml, where the prose body's own
  // paragraph margin spaces it) — is part of the sentence that introduces it, and keeps the prose
  // rhythm. Those two spellings must render as ONE object (see ImageFrame), so neither may move alone:
  // the Markdown one lives in CSS and the bare path in this list, and giving the bare path the picture
  // step put 22px under one frame and 14px under the identical frame two paragraphs down.
  const pictureEdges: PictureEdges[] = []
  const push = (node: ReactNode, edges: PictureEdges = NO_PICTURE) => {
    blocks.push(node)
    pictureEdges.push(edges)
  }
  const qi = { n: -1 }
  // THIS message's open question blocks, in the order the answering controller numbers them. Only
  // populated when the message actually has a controller (i.e. its ask is still open).
  const askBlocks: { raw: string; kind: QuestionKind; danger: boolean; bi: number }[] = []
  // The placed registered cards this message has already drawn (one per id, see the marker branch).
  const placedDrawn = new Set<string>()
  // The parents this message's `when:` follow-ups claim from an earlier message — read over the WHOLE
  // message, as the placement is (lib/questionShadow placeQuestions), and only once a follow-up asks.
  let claimedParents: Set<string> | undefined
  const followUpParents = () => (claimedParents ??= new Set(followUpParentsIn(m.text, m.refusedFences)))
  // How many diagrams each source has drawn so far: two drawn from the same one take their own changes.
  const diagramCopies = new Map<string, number>()
  const nextCopy = (source: string) => {
    const copy = diagramCopies.get(source) ?? 0
    diagramCopies.set(source, copy + 1)
    return copy
  }
  const renderText = (text: string, keyBase: string) => {
    // Split SIGNAL fences (```done / ```awaiting) out first — each renders as a card in place of the
    // raw block — then run the remaining prose runs through the question/image pipeline. Fences never
    // contain a ```question block, so the question-block index (qi) still lines up with the answering
    // controller (which numbers ```question blocks over the flat text in the same order).
    for (const [fi, fseg] of splitFenceBlocks(text).entries()) {
      if (fseg.kind === "fence") {
        // The same rule that joins tool batches through an invisible wait must skip its slot here,
        // even when the part also has prose. A kept checklist or sign-off gets no live thread: its
        // card is a record, not a second place to act on a wait.
        if (fseg.fenceKind === "awaiting") {
          const display = awaitingDisplay(m, fseg, [!!staleAwaiting, !!restingCardShown])
          if (display === "hidden") continue
          if (display === "prose") {
            push(<ProseHtml key={`${keyBase}-f${fi}`} md={awaitingProseBlock(fseg.body)!} />)
            continue
          }
          if (display === "steps" || display === "signOff") {
            push(<AwaitingBackgroundCard key={`${keyBase}-f${fi}`} fence={{ body: fseg.body, hints: fseg.hints }} stepsDone={display === "steps" ? stepsDone : undefined} />)
            continue
          }
        }
        push(
          <FenceCard
            key={`${keyBase}-f${fi}`}
            fenceKind={fseg.fenceKind}
            body={fseg.body}
            hints={fseg.hints}
            pastRest={doneLive === undefined ? staleAwaiting : !doneLive}
          />,
        )
        continue
      }
      // A fence the server REFUSED comes back as what it is (`m.refusedFences`, lib/questionFaults): never a
      // live card and never a claim on the card of the row its id happens to name.
      for (const [si, seg] of splitMessageQuestions(fseg.text, fenceQuestions !== undefined, m.refusedFences).entries()) {
        if (seg.kind === "prose") {
          for (const [j, p] of (m.signOffFile === undefined ? splitProseAttachments(seg.text) : signOffProseParts(seg.text)).entries()) {
            const partKey = `${keyBase}-${fi}-p${si}-${j}`
            push(
              p.kind === "steps" ? <SignOffSteps key={partKey} steps={p.steps} /> :
              p.kind === "image" ? <BlockImage key={partKey} path={p.path} />
              : p.kind === "file" ? <BlockFile key={partKey} path={p.path} />
              : p.kind === "visualization" ? <InlineVisualization key={partKey} file={p.file} />
              : p.kind === "directive" ? <CodexDirectiveCard key={partKey} directive={p.directive} />
              : p.kind === "mermaid" ? <TranscriptDiagram key={partKey} source={p.source} copy={nextCopy(p.source)} />
              : p.kind === "lightbox" ? <LightboxGallery key={partKey} entries={p.entries} />
              : <ProseHtml key={partKey} md={p.text} />,
            )
          }
          continue
        }
        // …except a refused `id:`-only REFERENCE, which says what it pointed at instead.
        if (seg.kind === "refusedRef") {
          const closed = resolveQuestionName(seg.id, fenceQuestions ?? [], m.questionOwners)?.closed
          push(<RefusedQuestionReference key={`${keyBase}-${fi}-r${si}`} id={seg.id} closed={closed} />)
          continue
        }
        // …and a refused ASK, which draws its question greyed over the server's reason…
        if (seg.kind === "refusedAsk") {
          push(<RefusedQuestionCard key={`${keyBase}-${fi}-x${si}`} spec={seg.spec} reasons={m.refusedReasons?.get(seg.id.toLowerCase())} />)
          continue
        }
        // …and a fence that did not read: its question as far as it reads, greyed under the reader's
        // reason — or, with no `question:` line to draw, its bytes folded away under that reason.
        if (seg.kind === "invalidFence") {
          push(seg.draft ? (
            <RefusedQuestionCard key={`${keyBase}-${fi}-i${si}`} spec={seg.draft} reasons={seg.faults} unread />
          ) : (
            <InvalidQuestionFence key={`${keyBase}-${fi}-i${si}`} faults={seg.faults}>
              <ProseHtml md={`<details>\n<summary>What the worker wrote</summary>\n\n${seg.text}\n\n</details>`} />
            </InvalidQuestionFence>
          ))
          continue
        }
        qi.n += 1
        const bi = qi.n
        // A QUESTION FENCE (lib/questionBlocks splitMessageQuestions) — its `id:` names a row, so it is a
        // placement exactly like the legacy marker below, resolved by the worker's id instead of a minted one.
        if (seg.fence) {
          // A FOLLOW-UP lives inside its parent's card, which opens it when its option is picked; its own
          // fence has nothing to draw — unless its parent was asked in an EARLIER message. Then this fence
          // is what names the parent here (lib/questionBlocks followUpParentsIn), so it is the slot the
          // parent's card moves to, exactly like an `id:`-only reference. Never a card of its own: until
          // the row carries the new branch, the parent's card simply draws here without it.
          const followsUp = seg.fence.form === "ask" ? seg.fence.when : undefined
          if (followsUp && !followUpParents().has(followsUp.parent.toLowerCase())) continue
          // By the row the name meant IN THIS MESSAGE: an id asked again once its question settled names a
          // newer row, and this message's fence still draws the one it asked (lib/questionOwners).
          const row = resolveQuestionName(followsUp ? followsUp.parent : seg.fence.id, fenceQuestions ?? [], m.questionOwners)
          // ONCE PER MESSAGE AND ONCE PER STRETCH: `placedDrawn` prevents duplicates within one message,
          // and `suppressedQuestionIds` skips same-stretch repeats after automation wakes as well as
          // post-answer `id:` references (lib/questionShadow suppressedQuestionIdsByMessage).
          if (row && (placedDrawn.has(row.id) || suppressedQuestionIds?.has(row.id))) continue
          if (row?.closed) {
            // CLOSED WITHOUT AN ANSWER — dismissed or withdrawn. The fence that asked it draws the question
            // closed, saying which (ClosedQuestionCard), from its own spec; a reference or a follow-up that
            // named it while it was open draws the same card from what the row asked, once the thread's
            // read of it has landed (useClosedQuestionSpecs), and nothing before then.
            const asking = seg.fence.form === "ask" && !followsUp ? seg.fence.spec : undefined
            const spec = asking ?? row.asked
            if (spec) {
              placedDrawn.add(row.id)
              push(<ClosedQuestionCard key={`${keyBase}-${fi}-q${si}`} spec={spec} state={row.closed} copyOf={asking ? undefined : row.id} movedTo={row.movedTo} />)
            }
            continue
          }
          if (row) {
            placedDrawn.add(row.id)
            // Keyed by its question, so the card a human is answering stays the same one, with its focus and its
            // caret, when the text around it is written again (a thread's one sign-off, lib/signOffFile).
            // Placed in THIS message (its home, the newest sign-off naming it): the live card. Answered
            // here: its settled card.
            const placedHere = placed?.find((q) => q.id === row.id)
            if (placedHere) {
              push(<RegisteredQuestionCard key={`q:${row.id}`} q={placedHere} />)
              continue
            }
            const settledHere = settledPlaced?.find((q) => q.id === row.id)
            if (settledHere) {
              push(<SettledQuestionCard key={`${keyBase}-${fi}-q${si}`} s={settledHere} />)
              continue
            }
            // Anywhere else: answered, the settled card's read-only copy. OPEN, the live card again, sharing
            // the one answer (RegisteredQuestionCards' answering state is keyed by the row): a later sign-off
            // naming the question again says it is still open, which is no reason to grey it where it was
            // asked (maintainer 2026-11-14). From 2026-11-06 an open question drew a greyed copy here saying
            // "answer it below"; its home (lib/questionShadow placeQuestions) is now only the message the
            // fold never hides and the rest whose stack carries the Send.
            const answered = answeredRow(row)
            push(answered
              ? <SettledQuestionCard key={`${keyBase}-${fi}-q${si}`} s={answered} copy />
              : <RegisteredQuestionCard key={`q:${row.id}`} q={row} />)
            continue
          }
          // AN ASK WITH NO ROW YET — the server registers a second or two behind the transcript, and never
          // registers a fence it refused. The human sees the question now, drawn READ-ONLY from the fence's
          // own spec; the board's row replaces it with the answerable card the moment it lands. A reference
          // to nothing has nothing to draw.
          if (seg.fence.form === "ask" && !followsUp && !placedDrawn.has(`fence:${seg.fence.id}`)) {
            placedDrawn.add(`fence:${seg.fence.id}`)
            push(<UnregisteredQuestionCard key={`${keyBase}-${fi}-q${si}`} spec={seg.fence.spec} />)
          }
          continue
        }
        // AN EMPTY MARKER NAMING A QUESTION PLACED HERE DRAWS ITS CARD IN THIS SLOT (lib/questionShadow
        // placeQuestions) — once: a second marker for the same id in one message is inert. The card reads
        // the surface's shared answering state, so its picks send with the rest's one "Send answers".
        const placedHere = placed && seg.registeredId ? placed.find((q) => q.id.toLowerCase() === seg.registeredId) : undefined
        if (placedHere && !placedDrawn.has(placedHere.id)) {
          placedDrawn.add(placedHere.id)
          push(<RegisteredQuestionCard key={`${keyBase}-${fi}-q${si}`} q={placedHere} />)
          continue
        }
        // A fence STANDING FOR a registered question still open at this message — asked at this rest or
        // an earlier one — but not PLACED here draws NOTHING: the registered card at the rest (or in the
        // slot of the marker that did place it) is the one the human answers. The index still advances —
        // the controller numbers every fence in the flat text — so the blocks that do render keep their
        // answer state.
        if (shadowedBy && fenceStandsFor(seg, shadowedBy) !== undefined) continue
        // A marker whose question has been ANSWERED draws that question's settled card, greyed, in the
        // slot the open card filled (lib/settledQuestions) — once, like the open card.
        const settledHere = settledPlaced && seg.registeredId ? settledPlaced.find((q) => q.id.toLowerCase() === seg.registeredId) : undefined
        if (settledHere && !placedDrawn.has(settledHere.id)) {
          placedDrawn.add(settledHere.id)
          push(<SettledQuestionCard key={`${keyBase}-${fi}-q${si}`} s={settledHere} />)
          continue
        }
        // A LEGACY placement marker whose row is not standing here — withdrawn, dismissed, answered at a
        // later rest's marker, or a mistyped id — has nothing to draw either: its body is empty by
        // construction.
        if (seg.registeredId && seg.text.trim() === "") continue
        if (answering) askBlocks.push({ raw: seg.text, kind: seg.questionKind, danger: seg.danger, bi })
        // On a phone the card is a READING surface and the sheet is the answering one, so it renders
        // without an interactive controller even though this message has one.
        const interactive = answering && !isMobile
          ? {
              answer: answering.answerFor(bi),
              onChip: (optIdx: number, optText: string) => answering.onChip(bi, optIdx, optText),
              onText: (text: string) => answering.onText(bi, text),
              onSubmit: answering.onSubmit,
            }
          : undefined
        push(<QuestionBlockCard key={`${keyBase}-${fi}-q${si}`} raw={seg.text} questionKind={seg.questionKind} danger={seg.danger} interactive={interactive} />)
      }
    }
  }

  if (m.parts && m.parts.length > 0) {
    // Tool runs are already contiguous: the live tail and history read the same visible parts.
    m.parts.forEach((part, pi) => {
      if (part.kind === "tools") {
        const collapsed = collapseTools(part.tools)
        if (collapsed.length) push(<ToolCalls key={`t${pi}`} tools={collapsed} at={m.at} />, toolBandEdges(collapsed))
      } else {
        renderText(part.text, `x${pi}`)
      }
    })
  } else {
    // LEGACY fallback (a pre-restart server ships no `parts`): the old flat layout — tool band first,
    // then all prose. Degrades to today's (order-lossy) rendering until the server bounce.
    const collapsed = collapseTools(m.tools)
    if (collapsed.length > 0) push(<ToolCalls key="tools" tools={collapsed} at={m.at} />, toolBandEdges(collapsed))
    renderText(m.text, "leg")
  }

  // An assistant turn that produced no renderable block (empty/whitespace-only) contributes NOTHING —
  // a bare <div> would still take a slot in the parent's gap stack and double the surrounding gap.
  if (blocks.length === 0) return null
  // The per-message Send button sits at the bottom of THIS message, scoped to just its own question
  // block(s) (answering.onSubmit → sendAnswers(thisMessageIdentity)). `answering` is present only for a
  // message that still carries an open ask, so the button only appears where there's something to send.
  if (showSendButton && answering && isMobile && askBlocks.length > 0) {
    // One verb, and it OPENS the sheet rather than sending: nothing on a phone is answered from the
    // transcript, so a "Send answers" here would be enabled by state the reader cannot see.
    push(
      <div key="answer-open" className="flex justify-start">
        <button
          type="button"
          data-mobile-answer-open
          onClick={() => setAnswerSheetOpen(true)}
          className="button-outline flex h-[40px] items-center justify-center rounded-[12px] bg-accent-fill px-4 text-[15px] font-semibold text-on-accent active:brightness-90"
        >
          {askBlocks.length > 1 ? `Answer ${askBlocks.length} questions` : "Answer"}
        </button>
      </div>,
    )
  } else if (showSendButton && answering && askBlocks.length > 0 && !promptBoxSends) {
    // `askBlocks` can be empty with a controller present: every fence of this message was folded into
    // a registered card, and that card carries its own Send answers.
    push(
      <div key="send-answers" className="flex justify-start">
        <button
          type="button"
          data-send-answers
          disabled={!answering.anyAnswered || answering.sending}
          onClick={answering.onSubmit}
          onMouseDown={(e) => e.preventDefault()}
          className="button-outline rounded-md bg-fg px-3 py-1.5 text-[12px] font-medium text-bg outline-none transition-all hover:opacity-90 active:scale-95 disabled:opacity-30 disabled:hover:opacity-30"
        >
          Send answers
        </button>
      </div>,
    )
  }
  // No gap on the container — between-block spacing is entirely the explicit VSpace elements.
  // `data-frizz-msg` stamps this root with the message's own `sourceId`: a stable per-message handle for
  // an inspector or an e2e selector, distinct from the pagination-anchor attribute (see the anchor test).
  // `data-commentable` says its prose takes inline comments (TranscriptComments), which anchor on that id,
  // and DiffCommentScope keys its edits so the lines of its Edit cards take them too.
  return (
    <div data-frizz-msg={m.sourceId} data-commentable="" className="flex flex-col text-[13px] min-w-0">
      <DiffCommentScope sourceId={m.sourceId} tools={m.tools} parts={m.parts}>
        {withSpacers(blocks, pictureAwareGap(pictureEdges, STEP))}
        <SheetPresence>
          {answerSheetOpen && answering && askBlocks.length > 0 ? (
            <MobileAnswerSheet blocks={askBlocks} answering={answering} onClose={() => setAnswerSheetOpen(false)} />
          ) : null}
        </SheetPresence>
      </DiffCommentScope>
    </div>
  )
}

// A user's composed multi-block answer, rendered as a structured card that MIRRORS the question
// component's answered state — so it wears the SAME anatomy as every other transcript card
// (TranscriptCard's CardHead + CardContent): "Answers" as a real sentence-case title flush with the
// card's left padding beside its top-left glyph, and the rows starting on that same left edge.
//
// It composes those pieces instead of using TranscriptCard because it is the HUMAN's artifact and must
// keep the user bubble's identity: right-aligned, capped at 85%, the elevated fill and the
// rounded-br-sm corner. Only the shell differs; the anatomy inside is identical, which is the point.
// The header used to be a right-justified lowercase eyebrow, chasing that bubble alignment — but the
// card's own rows read left-to-right, so it was the one thing in the card fighting its own content.
// Each chosen answer sits in the same accent chip the option chips use when selected (border-accent
// bg-accent/10).
// Each row leads with ITS QUESTION (compact, muted, clamped to two lines — the full text rides the
// title tooltip) so the answers read in context, not as bare numbered rows; a row whose pairing failed
// (count mismatch / no question message found — `question` undefined) degrades to the numbered layout,
// where the number still points a scrolled-up reader at the right block. Answers keep
// whitespace-pre-wrap so a multi-line answer's breaks survive.
// The row number shows ONLY in that fallback. With the question ON the row the question IS the label,
// and a second number can only COMPETE with whatever numbering the worker used inside the question text:
// a batch answering a BURIED ask renumbers its rows from 1 (they may span several messages), so
// answering questions 9–11 of an earlier ask rendered "1" against a question that reads "9. …".
function ProseHtml({ md, wrap }: { md: string; wrap?: boolean }) {
  const html = useMarkdownHtml(md)
  if (!html) return null
  // Through LinkedHtml, as a card's prose is: inline-code file references become clickable once the
  // server confirms each resolves to a real file, and a ```lightbox or ```mermaid fence still IN the
  // prose is drawn where it stands. The splitter lifts those fences out when they are blocks of their
  // own (lib/imagePaths.ts splitProseAttachments); the ones it leaves are inside something — a
  // `<details>` section, a list item, a quote — where lifting would break the thing they are inside.
  return <LinkedHtml className={`md-body${wrap ? ` ${WRAP_ANYWHERE}` : ""}`} html={html} />
}

// A local absolute image path rendered inline via the gated /local-image route, inside the shared
// ImageFrame. A load failure (route 4xx, missing file) falls back to showing the plain path text so
// nothing is silently swallowed. `hideCaption` drops the basename line (an attachment's bubble names
// the file already); `altText` overrides the a11y alt (else the basename).
export function BlockImage({ path, hideCaption, altText }: { path: string; hideCaption?: boolean; altText?: string }) {
  const [broken, setBroken] = useState(false)
  const wait = usePictureWait(path)
  const project = useProjectScope()
  const [frameRef, width] = useFramedPictureWidth()
  const pictureRef = useCallback((img: HTMLImageElement | null) => {
    frameRef(img)
    wait.ref(img)
  }, [frameRef, wait.ref])
  const onLoad = useLoadedImageSize(path)
  if (broken) return <div className="font-mono-keep text-[12px] text-muted-70 break-all">{path}</div>
  const base = basename(path)
  return (
    <ImageFrame
      caption={hideCaption ? undefined : <figcaption className="bg-panel-2 px-2 pb-1.5 font-mono-keep text-[11px] text-muted-60 break-all">{base}</figcaption>}
    >
      <img
        ref={pictureRef}
        // At the frame's width (lib/pictureWidth.ts), and not before it is known. Its box, and whether it
        // waits until it is scrolled to, come from lib/imageSizes framedImageProps.
        src={width === undefined ? undefined : localImageUrl(path, { project, width })}
        decoding="async"
        alt={altText ?? base}
        data-local-path={path}
        data-local-project={project}
        data-local-image="true"
        {...framedImageProps(path)}
        onLoad={(e) => {
          wait.loaded()
          onLoad(e)
        }}
        onError={() => setBroken(true)}
        className={`cursor-zoom-in ${FRAMED_IMAGE} ${wait.pending ? PICTURE_PENDING : ""}`}
      />
    </ImageFrame>
  )
}

// A framed picture's box is set from the size the server read (lib/imageSizes framedImageBox), before it
// loads. Once it has, the decoded size is the authority: when it disagrees, a re-render sets the box from
// it, so a size the server got wrong costs one late correction instead of a letterboxed picture. A shrunken
// copy corrects only the shape (lib/imageSizes learnLoadedImageSize).
function useLoadedImageSize(path: string): (e: SyntheticEvent<HTMLImageElement>) => void {
  const [, settle] = useState(0)
  return useCallback((e: SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth, naturalHeight, currentSrc } = e.currentTarget
    const known = knownImageSize(path)
    if (learnLoadedImageSize(path, naturalWidth, naturalHeight, currentSrc || e.currentTarget.src) && known) settle((n) => n + 1)
  }, [path])
}

// A standalone local NON-image attachment path (pdf/text/code/…): an openable file chip showing the
// basename, wired to the app-wide local-file click handler via `data-local-path` + the `local-file-
// action` class (the server realpath-gates the open against the attachments/project roots, same as a
// markdown file link). A bordered pill rather than the underlined inline treatment because it stands
// alone on its own line, mirroring BlockImage's block presentation.
export function BlockFile({ path }: { path: string }) {
  const base = basename(path)
  return (
    <button
      type="button"
      className={`local-file-action inline-flex max-w-full items-center gap-1.5 ${BLOCK_RADIUS} border border-border bg-panel-2 px-3 py-1.5 text-left align-top no-underline hover:border-accent`}
      data-local-path={path}
      // Drags out as its file; the delegated listener writes it (lib/localFileDrag.ts).
      draggable
      title={path}
    >
      <FileText size={14} strokeWidth={2} className="shrink-0 text-muted" />
      <span className="font-mono-keep truncate text-[12px] text-fg">{base}</span>
    </button>
  )
}

const VIS_THEME_VARIABLES: Record<string, string> = {
  "--background": "--color-bg",
  "--foreground": "--color-fg",
  "--card": "--color-panel-2",
  "--card-foreground": "--color-fg",
  "--popover": "--color-elevated",
  "--popover-foreground": "--color-fg",
  "--primary": "--color-fg",
  "--primary-foreground": "--color-bg",
  "--secondary": "--color-panel-2",
  "--secondary-foreground": "--color-fg",
  "--muted": "--color-panel-2",
  "--muted-foreground": "--color-muted",
  "--accent": "--color-border-strong",
  "--accent-foreground": "--color-fg",
  "--border": "--color-border-strong",
  "--input": "--color-control-strong",
  "--ring": "--color-accent",
  "--destructive": "--viz-destructive",
  "--viz-series-1": "--viz-series-1",
  "--viz-series-2": "--viz-series-2",
  "--viz-series-3": "--viz-series-3",
  "--viz-series-4": "--viz-series-4",
  "--viz-series-5": "--viz-series-5",
  "--viz-series-6": "--viz-series-6",
}

function visualizationTheme(requestId: number) {
  const root = getComputedStyle(document.documentElement)
  const vars = Object.fromEntries(Object.entries(VIS_THEME_VARIABLES).map(([target, source]) => [target, root.getPropertyValue(source).trim()]))
  vars["--font-size-base"] = getComputedStyle(document.body).fontSize
  return visualizationThemeMessage(requestId, root.colorScheme === "light" ? "light" : "dark", vars)
}

// Codex Visualize emits a thread-local HTML fragment plus this directive. The server resolves the
// basename against the owning Frizz session and wraps it in a CSP; this iframe deliberately omits
// allow-same-origin, forms, popups, downloads, and navigation so fragment scripts never inherit the
// control plane's authority. A tiny postMessage bridge supplies theme tokens and natural height.
export function InlineVisualization({ file }: { file: string }) {
  const slug = useContext(ThreadSlugContext)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(360)
  const [available, setAvailable] = useState<boolean | null>(null)
  const [appliedSrc, setAppliedSrc] = useState<string | null>(null)
  // A number: it is `window.setTimeout`'s handle. `ReturnType<typeof setTimeout>` is Node's Timeout where
  // the test files are typechecked (tsconfig.test.json), and the two do not assign.
  const paletteTimeout = useRef<number | undefined>(undefined)
  const requestId = useRef(0)
  const loadedSrc = useRef<string | null>(null)
  const { resolved } = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getThemeSnapshot)
  // A palette preset changes the variables visualizationTheme() reads: resend them when one is applied.
  const { applied: palette } = useSyncExternalStore(subscribeThemePreset, getThemePresetSnapshot, getThemePresetSnapshot)
  // A Console key names its project; the route is that project's, with the real slug.
  const keyed = slug ? splitThreadKey(slug) : null
  const src = slug ? `${keyed ? projectApiBase(keyed.project) : apiBase()}/local-visualization?slug=${encodeURIComponent(keyed?.slug ?? slug)}&file=${encodeURIComponent(file)}` : null

  useEffect(() => {
    if (!src) { setAvailable(false); return }
    const controller = new AbortController()
    setAvailable(null)
    setAppliedSrc(null)
    loadedSrc.current = null
    window.clearTimeout(paletteTimeout.current)
    // Probe before mounting so a missing fragment gets a useful fallback instead of a tiny iframe
    // containing a bare HTTP status. HEAD avoids downloading a potentially 2 MB fragment twice.
    void fetch(src, { method: "HEAD", signal: controller.signal }).then((response) => {
      if (!controller.signal.aborted) setAvailable(response.ok)
    }).catch(() => {
      if (!controller.signal.aborted) setAvailable(false)
    })
    return () => controller.abort()
  }, [src])

  const sendTheme = useCallback(() => {
    if (!src || loadedSrc.current !== src) return
    const nextRequest = ++requestId.current
    iframeRef.current?.contentWindow?.postMessage(visualizationTheme(nextRequest), "*")
  }, [src])

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return
      if (event.data?.type === "frizz-inline-vis-ready") {
        sendTheme()
        return
      }
      if (isVisualizationThemeAck(event.data, requestId.current) && src && loadedSrc.current === src) {
        window.clearTimeout(paletteTimeout.current)
        setAppliedSrc(src)
        return
      }
      if (event.data?.type !== "frizz-inline-vis-height") return
      const next = Number(event.data.height)
      if (Number.isFinite(next)) setHeight(Math.max(80, Math.min(2400, Math.ceil(next))))
    }
    window.addEventListener("message", receive)
    return () => window.removeEventListener("message", receive)
  }, [sendTheme, src])

  useEffect(() => {
    sendTheme()
  }, [resolved, palette, sendTheme])

  useEffect(() => () => window.clearTimeout(paletteTimeout.current), [])

  if (available === false || !src) {
    return <div role="status" className={`${BLOCK_RADIUS} border border-border bg-panel-2 px-4 py-2.5 text-[12px] text-muted`}>Visualization unavailable: <span className="font-mono-keep break-all">{file}</span></div>
  }
  if (available === null) return <div role="status" className={`h-20 animate-pulse ${BLOCK_RADIUS} bg-panel-2`} aria-label={`Loading ${file}`} />
  return (
    <iframe
      ref={iframeRef}
      src={src}
      title={file.replace(/\.html$/, "").replaceAll("-", " ")}
      sandbox="allow-scripts"
      onLoad={() => {
        if (!src) return
        setAppliedSrc(null)
        loadedSrc.current = src
        sendTheme()
        window.clearTimeout(paletteTimeout.current)
        paletteTimeout.current = window.setTimeout(() => setAvailable(false), 5000)
      }}
      className="block w-full border-0 bg-transparent"
      style={{ height, visibility: appliedSrc === src ? "visible" : "hidden" }}
    />
  )
}




// A SIGNAL fence rendered as a card in place of the raw ```done / ```awaiting block (the fence
// language IS the state; the body is the message). `done` → a compact presentation-only success card;
// its thread's Archive is the header's check (ThreadLifecycleActions). `awaiting` → THE RESTING CARD ITSELF
// (AwaitingBackgroundCard), which is the whole point: one component draws that card on every surface and
// at every runtime, so steering a worker cannot re-shape it. See the branch below.
// Whether the thread's own last fence is this one, by content: a fence passed down from the transcript is
// a fresh object, never the board's.
function statesFence(fence: ThreadViewData["lastFence"], body: string, hints: readonly AwaitingHint[]): boolean {
  return fence?.kind === "awaiting" && fence.body === body && JSON.stringify(fence.hints) === JSON.stringify(hints)
}

export function FenceCard({ fenceKind, body, hints, pastRest }: { fenceKind: FenceKind; body: string; hints: AwaitingHint[]; pastRest?: boolean }) {
  // BLOCK markdown, not inline. A fence's prose is arbitrary Markdown since frontmatter landed
  // (2026-08-17), and inline rendering flattened a worker's paragraphs and lists into one run — the shape
  // a handoff most often takes.
  //
  // AND THE CLASS HAS TO FOLLOW THE RENDERER. That change swapped the markdown call and left these
  // bodies on `md-inline`, which styles only code/strong/em/links — so a `<ul>` arrived with
  // Tailwind's preflight reset still on it and a handoff's bullet list came out as flat unmarked lines
  // that read as a run of labels (maintainer 2026-08-19). `md-body` is
  // the block sheet; inside a card `.card-md` pulls it to the card's own 13px and lets the colour inherit,
  // which is why no CARD_BODY rides alongside it.
  const html = useMarkdownHtml(body)
  // The owning thread's slug — set by every thread surface — so the confirm button resolves its thread
  // (null in a sub-agent's own transcript → no button).
  const slug = useContext(ThreadSlugContext)
  // In the pane this moves on to the next thread through the surface's exit; null in a drawer. Wired into
  // both fence actions so Mark-as-done / park move on exactly like the header's Mark-as-done and Snooze
  // do (maintainer 2026-07-21: every dismissing control must).
  const queueDismiss = useContext(QueueDismissContext)
  // Resolve the owning thread + whether whole-thread lifecycle actions are applicable (session, not
  // foreign). Shared by both branches: the done card's Mark-as-done button renders only for a real,
  // actionable session thread, and the awaiting card needs the thread for its rows (null in a sub-agent
  // transcript, where there's no ThreadSlugContext → the fence renders card-only).
  const fenceThread = useThreadSnapshot(slug)
  const surfaceRunning = useSurfaceRunning()
  const lifecycle = fenceThread ? threadLifecycleAvailability(fenceThread) : undefined
  // Deliberately NOT `lifecycle`: that stays true on a done thread — whose header cluster renders as a
  // "Done" readout — and keying on it here would grow a live Mark-as-done button on the done fence of a
  // thread that is already archived.
  const canAct = !!(fenceThread && lifecycle?.archive)
  // Once the Mark-as-done button has appeared, KEEP it mounted through completion. Clicking it flips
  // the thread to archived (canAct → false); unmounting the button there shrank the card — a layout
  // shift, and in the queue that resize also fed the passive scroll-anchor churn. StateButton latches
  // disabled on click and never resets on success, so holding the last actionable thread keeps the
  // button in place (disabled) instead of vanishing mid-dissolve.
  const doneThreadRef = useRef<ThreadViewData | null>(null)
  if (canAct && fenceThread) doneThreadRef.current = fenceThread
  const doneThread = canAct && fenceThread ? fenceThread : doneThreadRef.current
  // ON A PHONE THE CARD CARRIES NO VERB. The button below exists to be redundant with the header's
  // check; the phone's header has none, and its bottom bar's Mark done (PhoneRestBar) is that stable control —
  // so the card's copy would only draw the same verb twice, one above the other (the 2026-09-30 capture of
  // the phone thread flagged exactly that, and the approved design draws the card without it).
  const isMobile = useIsMobile()
  if (fenceKind === "done") {
    const doneTitle = awaitingFenceTitle(hints)
    // A white "Mark as done" button, deliberately redundant with the header's check — the same completion
    // mutation, styled as the primary (light-on-dark) verb. Only shown when the thread can actually take
    // the action, and never on a phone (see `isMobile` above).
    //
    // AND ONLY WHILE THE THREAD RESTS ON THIS CARD. `pastRest` is Message's `staleAwaiting`: the thread
    // is running, or the worker has spoken since. The verb belongs to the rest, as an awaiting card's
    // Snooze does ("the interactive elements obviously are no longer interactive", below), and it used to
    // outlive it: every earlier done card in a thread kept a live white button, and a reply to an ARCHIVED
    // thread grew one on the card being replied to. The thread un-archives a beat after the reply's bubble
    // is drawn, so that card gained 35px in a frame of its own — 3 geometry states for one send, measured
    // 2026-10-13 with scripts/layout-timeline.mjs; 2 now. A card the thread moves past under a live button
    // gives it up in the frame that draws the bubble, which is the frame a steps card folds in. The CARD
    // is untouched: it is the same record, without its button.
    const markDone = doneThread && !isMobile && !pastRest ? (
      <CardActions>
        <StateButton
          thread={doneThread}
          className={`${CARD_ACTION_RADIUS} text-[11px] ${CARD_PRIMARY_BUTTON}`}
          iconClassName={ICON_LABEL_NUDGE}
          onArchived={queueDismiss?.dismiss}
          onDismissCancel={queueDismiss?.cancel}
          onSnoozed={queueDismiss?.dismiss}
          recommended
        />
      </CardActions>
    ) : null
    return (
      // NEUTRAL tone — the green splash stood out as the only saturated color in the UI (maintainer
      // 2026-07-10). The Check + "Done" carries the meaning; no color needed.
      //
      // HEADED BY ITS KIND OVER ITS TITLE, then a rule, as every block type is (2026-10-13, TranscriptCard's
      // KindLabel). The title is the worker's own `title:` — on the fence, or on
      // `frizzctl done --title` — and with none the "Done" line alone heads the card: never the body's
      // first sentence (maintainer, same day). An empty body draws no rule — the band's own border is the
      // only seam left to draw — and nothing at all draws no body.
      <TranscriptCard icon={Check} kind="Done" label={doneTitle ? <span className="[overflow-wrap:anywhere]">{doneTitle}</span> : null} ruled={!!html}>
        {html || markDone ? (
          <>
            {html && <LinkedHtml className="md-body" html={html} />}
            {markDone}
          </>
        ) : null}
      </TranscriptCard>
    )
  }
  // AND THE ```awaiting FENCE IS THE RESTING CARD — one component, not a second card that agrees with it
  // by hand (AwaitingBackgroundCard). It rendered as its own card until 2026-09-04, with its own heading
  // rule, its own glyph rule, its own prose fallback, its own wrap rule and its own PR chips, so the SAME
  // fence drew one shape while the thread rested on it and a visibly different one the moment the human
  // steered the worker. The only thing that may differ
  // is the SNOOZE, which the card drops itself once there is no rest to park.
  //
  // The fence is passed in rather than read off the thread: the board holds `lastFence` only while the
  // fence is the worker's last word, and the two surfaces that reach here are exactly the ones where it
  // is not — a thread running past the rest, and one the human bg-snoozed.
  //
  // `fenceThread` is undefined in a sub-agent's own transcript, where the card has no rows and no verb.
  //
  // A FALLBACK GUARD, not the mechanism: when the thread IS at rest on this fence the transcript skips
  // the fence BLOCK before it reaches here (Message's `restingCardShown`), because a null returned from
  // this component still spends the block spacer above it. This only catches a caller that did not pass
  // the flag — and it must stay a null rather than a second card, or the tail's card and this one draw
  // the same wait twice. Only the fence the resting card STATES is that wait: a held handoff
  // (ThreadView.heldHandoff) is an earlier fence, drawn above the resting card of the quiet park that
  // could not take it back, so it gets its own card. And only while the resting card TAKES THE SLOT
  // (runtimeStatusRung restingCardWins, 2026-12-02): under a snooze, a fault or a frozen ask nothing at the
  // tail states this fence, so it draws here. `running` is false because the answer cannot depend on it: the
  // resting card needs a thread at `turn-idle`, which is never running. Except that the board's snapshot reads
  // the rest for a moment after a send the surface already draws as running (`surfaceRunning`): the card is
  // the last rest's then (ThreadSurface liveRestIndex), and no resting card stands at the tail to state it.
  if (fenceThread && !surfaceRunning && restingCardWins(fenceThread, false) && statesFence(fenceThread.lastFence, body, hints)) return null
  return <AwaitingBackgroundCard thread={fenceThread} fence={{ body, hints }} />
}

// Trusted provider-auth recovery card (claude-auth plan). Rendered ONLY from the server's TYPED
// providerFault field — never parsed from assistant-authored content — so a model cannot manufacture
// a sign-in affordance in Chat. The provider's own line sits directly above it and says why the
// credential failed (transcript.ts keeps it, since a session Frizz did not start gets no card).
// "Sign in" opens the same modal as the dispatch gate (copyable
// `claude auth login` + re-check). "Continue" sends the same follow-up as the limit and network cards
// (useContinue) once the credential works again, whether the human signed in here or something else
// renewed it. It used to re-send the human's last message, which on a thread that failed mid-work is an
// instruction from hours earlier, sent again. It is only ever the human's click: nothing is sent
// automatically after a sign-in.
export function ProviderFaultCard({
  slug,
  sessionId,
  fault,
  account,
}: {
  slug: string
  sessionId: string | undefined
  fault: NonNullable<ThreadViewData["providerFault"]>
  /** The account the thread was started on, whose sign-in the operator's account helper holds and Frizz does not. */
  account?: string
}) {
  const [signIn, setSignIn] = useState(false)
  const { continuing, continueNow } = useContinue(slug)
  const label = PROVIDER_LABEL[fault.backend]
  return (
    <TranscriptCard data-provider-fault tone="danger" icon={KeyRound} label={`${label} sign-in required`}>
      <span className={CARD_BODY}>
        {account
          ? `The provider rejected ${account}'s credential. Sign that account in again with the account helper, then continue.`
          : "The provider rejected this session's credential. Sign in, then continue."}
      </span>
      <CardActions>
        <button
          onClick={continueNow}
          disabled={continuing}
          onMouseDown={(e) => e.preventDefault()}
          // The secondary sibling departs from the primary on FILL only — it stays outlined so the
          // pair keeps a hierarchy — never on the corner, which is a property of sitting in a card's
          // action row rather than of being the card's verb.
          className={`shrink-0 ${CARD_ACTION_RADIUS} border border-border px-2 py-1 text-[11px] text-fg/90 transition-colors hover:bg-panel disabled:opacity-60`}
        >
          Continue
        </button>
        {/* The card's verb, so it wears the same white fill as every other card action. The accent
            fill it used to have made it the one saturated button in the transcript — and the red kind
            header + red border already carry the alarm, so the button did not need to repeat it.
            Not for a thread on an account of its own: this signs the CLI in, which that thread does not use. */}
        {!account && (
          <button
            onClick={() => setSignIn(true)}
            onMouseDown={(e) => e.preventDefault()}
            className={CARD_PRIMARY_ACTION}
          >
            Sign in
          </button>
        )}
      </CardActions>
      <SheetPresence>
        {signIn && (
          <SignInModal
            backend={fault.backend}
            onClose={() => setSignIn(false)}
            onAuthed={() => setSignIn(false)}
          />
        )}
      </SheetPresence>
    </TranscriptCard>
  )
}

// ANTHROPIC REFUSED THE NETWORK, OR THERE WAS NONE (`cause: "offline"`). Rendered ONLY from the server's TYPED networkBlock, the limit card's trust
// rule. The provider's own line sits directly above it and already says what happened, why, and to check
// the VPN or network, so this says only what that line cannot: that Frizz takes it from there (its probe
// continues every blocked thread once the API answers). It never suggests turning a VPN ON, which would
// be advice to get around Anthropic's supported regions. "Continue now" is for a route the probe cannot
// see (a proxy only `claude` uses).
export function NetworkBlockCard({ slug, block }: { slug: string; block: NonNullable<ThreadViewData["networkBlock"]> }) {
  const when = networkResumeWhen(block)
  return (
    <TranscriptCard data-network-block tone="caution" icon={block.cause === "offline" ? WifiOff : Globe} label={networkBlockLabel(block)}>
      <span className={CARD_BODY}>
        {when ? "Continuing automatically once Anthropic's API is reachable." : "Continue once Anthropic's API is reachable again."}
      </span>
      <ContinueNowButton slug={slug} />
    </TranscriptCard>
  )
}

// The usage-limit pause card. Rendered ONLY from the server's TYPED limitPause — the same trust rule
// as ProviderFaultCard, so an agent quoting a limit message into its own transcript can never
// fabricate a "paused, resuming later" affordance.
//
// Deliberately NOT the sign-in card's shape, even though both are provider faults: here the
// credential is fine and the recovery is TIME, not an action. So the card leads with information —
// when the window comes back, and that frizz will pick the thread up itself — and keeps a manual
// continue as the secondary, for the operator who has capacity elsewhere and doesn't want to wait.
export function LimitPauseCard({ slug, sessionId, pause, account }: { slug: string; sessionId: string | undefined; pause: NonNullable<ThreadViewData["limitPause"]>; account?: string }) {
  // The label and the resume clock are lib/stopReason's, shared with the rail's tooltip and the phone row.
  const when = limitResumeWhen(pause, account)
  return (
    <TranscriptCard data-limit-pause tone="caution" icon={Hourglass} label={limitPauseLabel(pause)}>
      {/* The provider's own "You've hit your 5-hour limit · resets …" line sits directly above this
          card (transcript.ts keeps every API error's bubble). So this
          card says only what THAT line cannot: what frizz is going to do about it. */}
      <span className={CARD_BODY}>
        {when ? `Continuing automatically ${when}.` : pause.window === "plan" ? `Continue it once the plan is renewed${account ? "" : " or another account is in use"}.` : "Continue it whenever you have capacity again."}
      </span>
      <ContinueNowButton slug={slug} />
    </TranscriptCard>
  )
}

// CONTINUE A THREAD A PROVIDER FAULT STOPPED: the one follow-up every fault card sends (LimitPauseCard,
// NetworkBlockCard, ProviderFaultCard), so the cards cannot drift in what it says. A turn-starting action
// exactly like a steer, so it takes the same eager path: the row leaves the queue for the Active band and
// its bubble appears the instant it's clicked, rather than after the injection round-trip. A continue sent
// while the fault still stands fails the send, whose rollback clears the optimistic state at once.
// `continuing` disables only the button that sent it.
function useContinue(slug: string): { continuing: boolean; continueNow: () => void } {
  const [continuing, setContinuing] = useState(false)
  const queryClient = useQueryClient()
  const continueNow = () => {
    setContinuing(true)
    // The message is a non-empty constant, so `started` is always true here; the reset-on-false is a
    // belt-and-suspenders that keeps the button from sticking disabled if that ever changes.
    const started = sendEagerFollowUp(queryClient, slug, RETRY_FOLLOW_UP, {
      onSuccess: () => { setContinuing(false); showToast("Continuing…") },
      onRollback: () => setContinuing(false),
      failureToast: (m) => `Continue failed: ${m.slice(0, 80)}`,
    })
    if (!started) setContinuing(false)
  }
  return { continuing, continueNow }
}

// "Continue now" on a fault Frizz would otherwise resume by itself (LimitPauseCard, NetworkBlockCard): a
// manual override of the auto-resume, and the card's only verb.
function ContinueNowButton({ slug }: { slug: string }) {
  const { continuing, continueNow } = useContinue(slug)
  return (
    <CardActions>
      <button
        onClick={continueNow}
        disabled={continuing}
        onMouseDown={(e) => e.preventDefault()}
        className={`disabled:opacity-45 ${CARD_PRIMARY_ACTION}`}
      >
        Continue now
      </button>
    </CardActions>
  )
}

// What frizz's permission policy REFUSED on the worker's behalf (cc-worker/hooks/perm-policy.mjs).
//
// Denials only. A refusal is rare, changes what the worker can do, and is worth a card that stays put.
// Approvals used to render here too, as one quiet line — and that was a mistake: the state behind it
// never clears, so a single routine `git status` approval pinned itself to the bottom of the thread
// permanently, reading as a live condition of the thread rather than a thing that happened once.
// Nothing was blocked, nobody was waiting, and the line outlived every reason to look at it. The
// server no longer retains an approval at all.
export function PermPolicyDenialCard({ policy, denies }: { policy: NonNullable<ThreadViewData["permPolicy"]>; denies?: number }) {
  const what = [policy.tool, policy.command].filter(Boolean).join(": ")
  return (
    <TranscriptCard tone="caution" icon={AlertTriangle} label="Blocked by frizz's permission policy">
      {/* The refused command leads on its own line — it is the thing you actually need to see — and
          the reason follows as prose. The reason is the same text the WORKER was given, so it
          already opens with "Refused:"; prefixing it here too read as a stutter. */}
      {what ? <code className="mb-1.5 block min-w-0 break-all rounded bg-panel px-1.5 py-1 text-[11px] text-fg/85">{what}</code> : null}
      <span className={CARD_BODY}>{policy.reason}</span>
      <span className="mt-1.5 block text-[11px] text-muted">
        Rule <code className="rounded bg-panel px-1 py-0.5">{policy.rule}</code>
        {denies && denies > 1 ? ` · ${denies} denials this session` : ""}
      </span>
    </TranscriptCard>
  )
}

// The BACKGROUND-OPS strip: one quiet row per LIVE op the worker is running across rests — sub-agents
// (drill-in) and background shells (display-only) — so a worker that "launched a CI watcher then came
// to rest" never reads as idle, and a final message like "waiting for the watcher to complete" has a
// visible home. Visible whenever ops are live, INCLUDING mid-turn (it folds in the old at-rest
// SubAgentBanner — one surface beats two, and ambient status beside the composer reads as status
// rather than transcript content). A 30s tick keeps
// elapsed fresh even when no board push arrives (a steadily-running op changes nothing to re-push).
// Saved links/files follow their own divider; they keep the strip visible without starting that tick.
// Since 2026-10-09 the thread's own rows live in the hover panels of the op counts over its prompt box
// (QueueOpsSummary), one panel per kind of row (`only`), on every thread surface; only
// the sub-agent drawer still hangs a scoped strip under its box. The /full page draws none of it while
// its rail is on screen.
export function BackgroundOpsStrip({
  slug,
  className = "px-4 pb-2 pt-1",
  includeAgents = true,
  only,
  transcriptShells = [],
  parentAgentId,
  density = "sheet",
}: {
  slug: string
  className?: string
  // "panel" in a panel over the prompt box (QueueOpsSummary), where each row is a menu's (ChildOpRow).
  density?: "sheet" | "panel"
  // The ops panels over the prompt box draw sub-agents in their own panel, and use this strip for the
  // shells and monitors, so they suppress agent duplication.
  includeAgents?: boolean
  // ONE KIND OF ROW, and nothing else: the counts over a prompt box open a panel each (QueueOpsSummary),
  // so the shells' panel must not list the watched PRs and the files' must not list the links. The
  // kinds are the counts' own (lib/queueOpsCounts.ts), split by the same tests, so a count and the
  // panel it opens cannot disagree. Absent ⇒ every row, the reading the sub-agent drawer's strip wants.
  // The command watches' and timers' panels draw their rows themselves (QueueOpsSummary WaitPanelRows).
  only?: Exclude<QueueOpsKind, "agent" | "command" | "timer">
  // Codex deliberate background execs are transcript-native; its board telemetry is still empty. A
  // CLAUDE shell shows up here AND in the board's telemetry — `launchId` is what lets the two rows
  // reconcile into one (see mergeBackgroundShells).
  transcriptShells?: readonly (BgShellView & TranscriptShellRecord)[]
  // SCOPE the strip to one sub-agent's own subtree — the SubAgentSheet's prompt box, where "the ops
  // running underneath this" means the children THIS child dispatched, not the thread's whole forest.
  // Absent ⇒ the thread-wide reading every other surface wants.
  //
  // It also switches the SHELL source off the board. `bgShells` is derived from the SESSION's JSONL, so
  // every row in it belongs to the thread's own worker; a sub-agent's background shells live only in
  // that child's own transcript, which is what `transcriptShells` carries here. Merging the board list
  // in would credit this child with its parent's watchers.
  parentAgentId?: string
}) {
  const thread = useThreadSnapshot(slug)
  const childOpDismisser = useChildOpDismisser()
  const allAgents = thread?.subAgents ?? []
  // `displayDepth` rides only the scoped rows (see childOpSubtree); the thread-wide reading indents off
  // `depth` as it always has, so the field is optional here rather than back-filled onto every row.
  const agents: readonly (SubAgentView & { displayDepth?: number })[] =
    !includeAgents ? [] : parentAgentId ? childOpSubtree(allAgents, parentAgentId) : allAgents
  // THE THREAD-WIDE ROWS are lib/threadOps' — the ones the counts over a prompt box and the full-screen
  // rail list, picked by the same rules. A single shell arrives through BOTH provider board telemetry and
  // transcript projection, and is reconciled there on the launch tool_use id (mergeBackgroundShells).
  const ops = thread && !parentAgentId ? threadOps(thread, transcriptShells) : undefined
  const shells = only && only !== "shell" ? [] : parentAgentId ? [...transcriptShells] : (ops?.shells ?? [])
  // PR WATCHERS the thread has parked on. Thread-wide only: a sub-agent cannot park on a fence, so the
  // drawer's scoped reading ("the ops running underneath THIS child") has none by construction, and
  // listing the parent's here would credit the child with its parent's wait.
  const watchers = !ops || (only && only !== "pr" && only !== "issue") ? [] : only === "pr" ? ops.prs : only === "issue" ? ops.issues : [...ops.prs, ...ops.issues]
  // WORKFLOW RUNS (`frizzctl watch-run`), after the PRs and issues: the PR row, with a run's reading in it
  // (lib/runWatch).
  const runs = !ops || (only && only !== "run") ? [] : ops.runs
  const links = !ops ? [] : only === "file" ? ops.files : only === "link" ? ops.links : only ? [] : (thread?.links ?? [])
  const total = agents.length + shells.length + watchers.length + runs.length
  // IS A WATCHER ARMED ON THIS SHELL? A `shell` watch gets NO row of its own — it is not a second thing
  // running, it is a property of the row already here, and drawing both listed one object twice
  // (maintainer 2026-08-14). So the fact rides the shell's own row, in its tooltip.
  //
  // It is worth saying at all because the runtime's own completion notification does NOT survive the
  // worker coming to rest: measured over ~/.claude/projects, 1601 background shells whose worker rested
  // before the shell finished, and 1191 of them never received a notification even though the session
  // provably kept working for minutes-to-days afterwards. An armed watcher is what closes that, so
  // "will this thread actually hear about this" is a real question about a shell row, with two answers.
  // The full-screen rail's shell rows say the same, off the same predicate (lib/threadOps shellWatched).
  const isWatched = shellWatched(thread)
  // This is intentionally independent of transcript cards: it sits immediately below the affected
  // prompt box so a resting worker that owns a live shell still reads as active at a glance. Do not
  // add a thread-wide “Running” marker here: a foreground turn and several independent children are
  // different operations, and only the row that owns a running state may advertise live work.
  const [, force] = useState(0)
  useEffect(() => {
    if (total === 0) return
    const id = setInterval(() => force((n) => n + 1), 30_000)
    return () => clearInterval(id)
  }, [total])
  // THE LIVE COUNTER on each shell row. Polled here rather than pushed on the board: output growth is a
  // file fact the board's derived signature does not read, and the reading is wanted at seconds
  // granularity — pushing that for every thread on the machine is churn nobody asked for (the same
  // reason raw token counts are kept out of that signature). Scoped to the rows this strip is actually
  // rendering, so it costs nothing when the view is closed. Hooks run before the early return below.
  const shellLines = useBackgroundShellLines(slug, shells.flatMap((s) => (s.id && !s.outputUnavailable ? [s.id] : [])))
  if (total === 0 && links.length === 0) return null
  return (
    <div className={`flex flex-col ${density === "panel" ? "" : "gap-0.5"} ${className}`} data-background-ops>
      {visibleChildOps(agents, "sheet").map((s, i) => (
        <ChildOpRow
          key={`a${i}`}
          kind="AGENT"
          label={s.label}
          state={s.state}
          density={density}
          // The INDENT reading (see childOpSubtree): inside a sub-agent drawer a row's distance is
          // measured from that sub-agent, while `s.depth` — the distance from the thread, which decides
          // whether the × is honest — stays untouched on the record childOpDismisser reads.
          depth={s.displayDepth ?? s.depth}
          startedAt={s.startedAt}
          // The ops strip is where the full live reading belongs: the child's current step plus how far
          // it has got. All three are absent for a codex child, which just reads as it did before.
          onOpen={s.id ? heldCallback(heldKey("open-agent", slug, s.id), () => pushSubAgentDrawer(slug, s.id!, { label: s.label, subagentType: s.subagentType, startedAt: s.startedAt })) : undefined}
          onDismiss={childOpDismisser(slug, s)}
        />
      ))}
      {visibleChildOps(shells, "sheet").map((s, i) => (
        <ChildOpRow
          key={`s${i}`}
          kind="SHELL"
          label={s.label}
          state={s.state}
          density={density}
          startedAt={s.startedAt}
          // Absent until the first poll answers, and permanently absent for a shell whose output frizz
          // cannot read — never a fabricated 0 for a number we do not have.
          counter={s.id ? (s.monitor ? monitorEventsLabel : shellLinesLabel)(shellLines.get(s.id)) : undefined}
          counterTitle={s.monitor ? "Events delivered so far — open the row to read them" : "Lines of output so far — open the row to read them"}
          // A codex shell has an id (its `processId`, which is what its × addresses) but no readable
          // output — codex keeps that inside its own session. So the two affordances part company
          // here: the row still stops, and it renders non-interactive rather than opening a drawer
          // that could only report "unavailable".
          // A Claude Code Monitor (`s.monitor`) opens the same drawer onto the events it delivered.
          onOpen={s.id && !s.outputUnavailable ? heldCallback(heldKey("open-shell", slug, s.id), () => pushBackgroundShellDrawer(slug, s.id!, { label: s.label, startedAt: s.startedAt, monitor: s.monitor })) : undefined}
          onDismiss={childOpDismisser(slug, s, "SHELL")}
          // Overriding the row's default open-tooltip only when there IS a watcher: an unwatched shell
          // keeps exactly the row it has always had, so the marker is the exception rather than a new
          // reading every row has to carry.
          title={isWatched(s) ? `${s.label}\n${SHELL_WATCHED_NOTE}` : undefined}
        />
      ))}
      {/* THE PR WATCHERS, last, because they are the least likely to change while you are looking: a
          sub-agent and a shell are running RIGHT NOW, and a watcher is waiting on somebody else.
          They are always `running` — a parked watcher IS live, and the row vanishes the moment the
          fence stops standing (see board.githubWatchViews), so there is no settled state to draw.
          NO DISMISS ×: there is no registration to drop. The worker owns the fence, and the operator's
          control for "stop showing me this" is the snooze on the resting card. */}
      {watchers.map((w) => (
        <ChildOpRow
          key={w.id}
          kind="GITHUB"
          label={w.target}
          state="running"
          density={density}
          startedAt={w.createdAt}
          // WHAT ITS CI SAYS, in the same column a shell's line count takes — because this strip is on
          // screen while the thread WORKS, and the card that rendered the full reading is only drawn at
          // rest. A watcher row used to say a ref and an age, which is the one pair that cannot answer
          // "is anything wrong with it". Absent until the first poll answers, never a fabricated 0.
          // An ISSUE has no checks to count, so its counter is its conversation size — the one number
          // that says whether anybody has answered — and "closed" once it is.
          counter={w.subject === "issue" ? issueCounterLabel(w.issue) : checksCounterLabel(w.github)}
          // A stale reading's age is not a failure, whatever the reading was (githubReadingStale).
          counterTone={w.github?.checks === "failing" && !githubReadingStale(w.github, Date.now()) ? "danger" : undefined}
          counterTitle={w.subject === "issue"
            ? (w.issue ? `${w.target} — ${issueStatusLine(w.issue)}` : undefined)
            : (w.github ? `${w.target} — ${watchStatusLine(w.github)}` : undefined)}
          onOpen={heldCallback(heldKey("open-watch", w.target, w.subject), () => window.open(githubRefUrl(w.target, w.subject === "issue" ? "issue" : "pull") ?? `https://github.com/${w.target.replace("#", w.subject === "issue" ? "/issues/" : "/pull/")}`, "_blank", "noreferrer,noopener"))}
          // The issue's or PR's own card on hover, as a `#123` in the transcript opens it. Only for a ref
          // that IS `owner/repo#N`: a worker writes the target by hand, and the card has nothing to show
          // for anything else. QueueOpsSummary asks for the cards before a panel opens.
          ghRef={githubRefUrl(w.target, "issue") ? w.target : undefined}
        />
      ))}
      {runs.map((w) => (
        <ChildOpRow
          key={w.id}
          kind="GITHUB"
          label={runWatchName(w)}
          state="running"
          density={density}
          startedAt={w.createdAt}
          counter={runCounterLabel(w)}
          counterTone={runCounterDanger(w.run) ? "danger" : undefined}
          counterTitle={runStatusLine(w)}
          onOpen={heldCallback(heldKey("open-run", w.target), () => {
            const url = w.run?.url ?? runRefUrl(w.target)
            if (url) window.open(url, "_blank", "noreferrer,noopener")
          })}
        />
      ))}
      <ThreadLinks links={links} panel={density === "panel"} />
    </div>
  )
}

// The read-only render of a PENDING native AskUserQuestion (the safety net for a session that bypassed
// the thread-file ask channel). Shows the REAL question(s) + options as NON-interactive rows —
// deliberately NOT answer-chips: answering a native TUI dialog by keystroke injection is too fragile.
// It carries NO action at all. It draws for a foreign session only (lib/operatorBlock.ts
// `frozenPendingAsk`), which the operator is already running in their own terminal: the label says
// where the answer goes, and Frizz has no session of its own there to hand them a command for.
export function PendingAskCard({ ask }: { ask: PendingAsk }) {
  return (
    <TranscriptCard tone="attention" icon={HelpCircle} label="Waiting on your answer — in your external terminal">
      <div className="flex flex-col gap-3">
        {ask.questions.map((q, i) => (
          <div key={i} className="flex flex-col gap-1.5">
            {q.header && <div className="text-[10px] uppercase tracking-wide text-muted-55">{q.header}</div>}
            <div className="min-w-0 text-[12px] font-medium leading-5 text-fg">{q.question}</div>
            {q.options.length > 0 && (
              <div className="flex flex-col gap-1">
                {q.options.map((o, j) => (
                  // A non-interactive OPTION ROW (clearly display-only — no hover, no cursor-pointer).
                  // `bg-elevated`, one step above the card's own panel-2 fill — the same relationship the
                  // question card's chips have to their card, so a row reads as a row on every surface.
                  <div key={j} className="rounded-md border border-border bg-elevated px-3 py-1.5 text-[12px] text-fg/80">
                    <span className="font-medium text-fg/90">{o.label}</span>
                    {o.description && <span className="text-muted-70"> — {o.description}</span>}
                  </div>
                ))}
                {q.multiSelect && <div className="text-[10px] text-muted-50">select one or more</div>}
              </div>
            )}
          </div>
        ))}
      </div>
    </TranscriptCard>
  )
}

// A SUB-AGENT COMPLETION — emitted by the server as a standalone `agentCompletion` copy of the dispatch
// call at the position the completion notification landed. It renders in the SAME wake-divider idiom a
// background shell's completion uses, because that is the convergence the maintainer asked for: the two
// events mean the same thing to a reader, and the divider is the form that survives a long run of tool
// cards. It deliberately does NOT reuse the launch card's chrome — a second identical AgentBlock at the
// completion point was pure duplication, and it disappeared into the band around it.
//
// The TITLE is a drill-in link into the child's run log wherever a slug resolves — the launch card up
// thread is often hundreds of lines away, so this is usually the closest handle on the finished child.
// With no resolvable slug it degrades to plain text rather than a dead button.
function AgentCompletionLine({ call, sourceId, at }: { call: TranscriptToolCall; sourceId?: string; at?: string }) {
  const slug = useChildDrillSlug()
  const title = call.detail ?? "sub-agent"
  const { outcome, tail } = subAgentCompletionOutcome(call)
  // The run's own duration, as `tail` writes it after the outcome word (`· 35m`), or nothing.
  const ran = tail.slice(outcome.length).trim()
  const canDrill = !!(slug && call.agentId)
  // `at` is the instant the completion LANDED, and it sits after the run's own duration in `tail`
  // ("finished · 35 min · 2h ago"): how long it ran, then how long ago it came back.
  return (
    <WakeDivider icon={Bot} sourceId={sourceId} marker="agent" ariaLabel={canDrill ? undefined : `Sub-agent ${title} ${tail}`} at={at}>
      {/* WIDE ONLY, with the run's duration below (see WAKE_DIVIDER_WIDE_ONLY): on a narrow row the bot
          glyph says "sub-agent" and the room goes to the title, which is the only thing here that says
          WHICH one. The outcome word is the news and stays at every width. */}
      <span className={`shrink-0 ${WAKE_DIVIDER_WIDE_ONLY}`}>Sub-agent</span>
      {/* The guillemets sit OUTSIDE the truncating element (and inside a gap-less nested flex) so a
          title clipped at a narrow width still closes its quote — `«a long title…` reads as broken
          punctuation, not as a truncation. It also scopes the link underline to the title itself. */}
      <span className="flex min-w-0 items-center">
        <span className="shrink-0">«</span>
        {canDrill ? (
          <button
            type="button"
            data-subagent-completion-open
            title={CHILD_OPEN_TITLE.AGENT}
            aria-label={`${CHILD_OPEN_TITLE.AGENT}: ${title}`}
            onClick={() => pushSubAgentDrawer(slug!, call.agentId!, { label: title, subagentType: call.subagentType })}
            onMouseDown={(e) => e.preventDefault()}
            className="min-w-0 truncate rounded-sm underline decoration-muted/30 underline-offset-2 outline-none transition-colors hover:text-fg hover:decoration-fg/60 focus-visible:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60"
          >
            {title}
          </button>
        ) : (
          <span className="min-w-0 truncate">{title}</span>
        )}
        <span className="shrink-0">»</span>
      </span>
      <span className="shrink-0">{outcome}</span>
      {ran && <span className={`shrink-0 ${WAKE_DIVIDER_WIDE_ONLY}`}>{ran}</span>}
    </WakeDivider>
  )
}

// A SUB-AGENT'S UPWARD REPORT — a background child calling `SendMessage({to:"main"})` mid-flight to tell
// its dispatcher something before it finishes. It rides the SAME wake-divider idiom as the completion
// above, and for the same reason: this is a child the worker launched reaching a notable state and
// re-invoking the agent, which is exactly the class the divider was converged on to carry.
//
// It is deliberately NOT a message and NOT a card (2026-07-29). The earlier
// TranscriptCard version rendered the child's whole markdown body inline, which read as a full peer turn
// and competed with the parent's own prose for the eye.
//
// It carries NO EXCERPT of the message either (maintainer, same day). A 30-character window onto a report is too little to act on and too much to ignore, so
// the line states only THAT a child reported, and the TITLE is the affordance: it opens the child's own
// drawer, where the message is rendered in full alongside the work it came out of.
function SubAgentReportLine({ from, unnamed, dispatchId, sourceId, at }: { from: string; unnamed?: boolean; dispatchId?: string; sourceId?: string; at?: string }) {
  const slug = useChildDrillSlug()
  // `dispatchId` is the child's Agent DISPATCH tool_use id, NOT its agentId — that is the only key
  // pushSubAgentDrawer/tailer.subAgent resolve against, and handing over the agentId (which is what the
  // report's delivery record actually names) opens an "unavailable" drawer. The server does the
  // translation; see peerDispatchId. No id ⇒ plain text, never a dead link.
  const canDrill = !!(slug && dispatchId)
  // A PROFILE IS NOT A NAME. When the parser could not resolve the sender's dispatch description, `from`
  // is only the subagent_type — identical across every child dispatched at that model+effort cell — and
  // the divider used to promote it to a title, so two siblings reporting read as the same agent and the
  // line named the MODEL where the reader expected the work (maintainer 2026-08-06). It resolves later because the description lives on the DISPATCH record, which the
  // window may not have reached yet — so the honest reading in the meantime is no name at all, not a
  // borrowed one. The cell stays in the tooltip, where it is a fact about the child rather than its
  // identity, and the drill-in survives: the word "Sub-agent" carries the link.
  const label = unnamed ? undefined : from
  const openTitle = unnamed && from ? `${CHILD_OPEN_TITLE.AGENT} — ${from}` : CHILD_OPEN_TITLE.AGENT
  // ONE element for the whole unnamed reading, never a "Sub-agent" span plus the shared trailing verb.
  // The divider's flex `gap` is 12px — a full em at its 12px petite-caps — because it was tuned to stand
  // either side of a QUOTED TITLE. With the title gone it would land between two words of one phrase, and
  // measured on the real page that is the difference between a word space and an em of air.
  if (label === undefined) {
    return (
      <WakeDivider icon={Bot} sourceId={sourceId} marker="agent-report" ariaLabel={canDrill ? undefined : "Sub-agent reported"} at={at}>
        {canDrill ? (
          <button
            type="button"
            data-subagent-report-open
            title={openTitle}
            aria-label={`${CHILD_OPEN_TITLE.AGENT}${from ? `: ${from}` : ""}`}
            onClick={() => pushSubAgentDrawer(slug!, dispatchId!, { label: "Sub-agent", subagentType: from })}
            onMouseDown={(e) => e.preventDefault()}
            className="shrink-0 rounded-sm underline decoration-muted/30 underline-offset-2 outline-none transition-colors hover:text-fg hover:decoration-fg/60 focus-visible:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60"
          >
            Sub-agent reported
          </button>
        ) : (
          <span className="shrink-0" title={from || undefined}>Sub-agent reported</span>
        )}
      </WakeDivider>
    )
  }
  return (
    <WakeDivider icon={Bot} sourceId={sourceId} marker="agent-report" ariaLabel={canDrill ? undefined : `Sub-agent ${label} reported`} at={at}>
      <span className={`shrink-0 ${WAKE_DIVIDER_WIDE_ONLY}`}>Sub-agent</span>
      {/* Guillemets OUTSIDE the truncating element, per the completion line: a title clipped at a narrow
          width still closes its quote. The TITLE is the only part allowed to shrink (`min-w-0 truncate`
          on it and on its flex host) — a `shrink-0` wrapper here let a long name push the whole divider
          past the pane at 420px, losing its left hairline, while the completion line beside it clipped
          cleanly. Codex task names are long snake_case identifiers, so that is the common case, not the
          edge. `label` is the child's real title: its codex task name, or on Claude the dispatch
          description the parser resolved — the unnamed case returned above and never reaches here, so
          the quoted slot is either a real title or absent entirely, never the profile. */}
      <span className="flex min-w-0 items-center">
        <span className="shrink-0">«</span>
        {canDrill ? (
          <button
            type="button"
            data-subagent-report-open
            title={CHILD_OPEN_TITLE.AGENT}
            aria-label={`${CHILD_OPEN_TITLE.AGENT}: ${label}`}
            onClick={() => pushSubAgentDrawer(slug!, dispatchId!, { label, subagentType: from })}
            onMouseDown={(e) => e.preventDefault()}
            className="min-w-0 truncate rounded-sm underline decoration-muted/30 underline-offset-2 outline-none transition-colors hover:text-fg hover:decoration-fg/60 focus-visible:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60"
          >
            {label}
          </button>
        ) : (
          <span className="min-w-0 truncate">{label}</span>
        )}
        <span className="shrink-0">»</span>
      </span>
      <span className="shrink-0">reported</span>
    </WakeDivider>
  )
}

// THE OUTGOING HALF of the pair above — this turn calling `SendMessage` to steer a child it dispatched
// (or `shutdown_request`/codex `followup_task`, which address the same class of recipient). Maintainer
// 2026-07-31
//
// So it drops the bordered SendMessageCard for the SAME divider the completion and report lines draw.
// The three now read as one family, which is the point: they are the three things that happen between a
// worker and its children, and a bordered card for one of them sat in the tool band the divider exists
// to stand out from.
//
// It carries NO summary and NO body — the same ruling the report line took ("Do not include any piece
// of the message in that component… I should just have to click on the title, then I can see the whole
// message if I want to"). The steer's text is not lost: it lands in the child's transcript as an
// incoming message, which is precisely what the title opens.
//
// The TITLE is the child's dispatch DESCRIPTION and the link target its DISPATCH tool_use id — both
// resolved server-side (sendTargetLabel/sendDispatchId), because the raw `to` is an agentId that reads
// as a hash and resolves to nothing. Codex peer calls name a target that was never dispatch-acked here,
// so they keep that target as plain text rather than becoming a dead link.
function SendMessageLine({ to, type, dispatchId, targetLabel, sourceId, at }: { to?: string; type?: string; dispatchId?: string; targetLabel?: string; sourceId?: string; at?: string }) {
  const slug = useChildDrillSlug()
  const verb = sendMessageVerb(to, type)
  // `to === "main"` is an upward report, whose recipient is the conversation itself — there is no title
  // worth showing and nothing to drill into, so the divider states the verb alone.
  const title = to === "main" ? undefined : (targetLabel ?? to)
  const canDrill = !!(slug && dispatchId)
  return (
    <WakeDivider icon={Bot} sourceId={sourceId} marker="agent-steer" ariaLabel={canDrill ? undefined : `${verb}${title ? ` ${title}` : ""}`} at={at}>
      <span className="shrink-0">{verb}</span>
      {/* Guillemets OUTSIDE the truncating title, and the title the only shrinkable part — the same
          construction the completion and report lines use, so a long child description clips cleanly at
          a narrow width instead of pushing the divider's hairline off the pane. */}
      {title && (
        <span className="flex min-w-0 items-center">
          <span className="shrink-0">«</span>
          {canDrill ? (
            <button
              type="button"
              data-subagent-steer-open
              title={CHILD_OPEN_TITLE.AGENT}
              aria-label={`${CHILD_OPEN_TITLE.AGENT}: ${title}`}
              onClick={() => pushSubAgentDrawer(slug!, dispatchId!, { label: title })}
              onMouseDown={(e) => e.preventDefault()}
              className="min-w-0 truncate rounded-sm underline decoration-muted/30 underline-offset-2 outline-none transition-colors hover:text-fg hover:decoration-fg/60 focus-visible:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60"
            >
              {title}
            </button>
          ) : (
            <span className="min-w-0 truncate">{title}</span>
          )}
          <span className="shrink-0">»</span>
        </span>
      )}
    </WakeDivider>
  )
}

// A quiet transcript annotation (a context-compaction note, an "Agent … finished" line), or — with
// `boundary` — the wake divider a background task/shell completion emits. Muted, no bubble, no icon
// chrome, sitting at the same message rhythm as everything around it.
function EventLine({ text, boundary, humanInteraction, sourceId, at }: { text: string; boundary?: TranscriptMessage["boundary"]; humanInteraction?: TranscriptMessage["humanInteraction"]; sourceId?: string; at?: string }) {
  // A turn BOUNDARY: a centered divider rule carrying the cause label ON it, so two consecutive
  // assistant turns don't read as one bubble. This IS the section break the plain event line
  // deliberately avoids.
  //
  // The glyph is why the server names the KIND rather than sending a bare flag. A `wake` is a
  // background shell/task coming back, and it takes the terminal glyph the rest of the app already uses
  // for a background shell (BackgroundShellSheet, AwaitingBackgroundCard). A `compaction` is not a
  // child returning at all — nothing ran, the provider just dropped the conversation above this line —
  // so it takes NO glyph rather than borrowing one that would misname it. Nor does a `rest`: it was the
  // most FREQUENT divider by far — one per turn — and a mark on every one of them is noise the quieter
  // bare rule does not make (maintainer 2026-08-02, on the ellipsis this shipped with). It is far rarer
  // now that lib/restDividers.ts drops the ones that only restate their neighbours, and the bare rule is
  // still right: what survives sits directly above the human's own next message, where a glyph would
  // compete with the bubble rather than quietly close the turn under it. A `human` lifecycle divider
  // takes the same glyph as its header button (`AlarmClock` for Snooze, `Check` for Mark as done).
  if (boundary) {
    // `Lead «title» outcome (note)`, the shape `backgroundWakeLabel` writes. Greedy on the title, so a
    // description that itself contains a guillemet still ends at the LAST one.
    const quoted = boundary === "wake" ? /^([^«]+?) «(.+)» ([^»(]+?)(?: (\([^»]*\)))?$/.exec(text) : null
    const icon = boundary === "wake"
      ? TerminalSquare
      : boundary === "human"
      ? (humanInteraction === "snooze" ? AlarmClock : humanInteraction === "done" ? Check : undefined)
      : undefined
    return (
      <WakeDivider
        icon={icon}
        sourceId={sourceId}
        marker={boundary === "rest" ? "rest" : boundary === "human" ? "human" : "event"}
        ariaLabel={text}
        // The rest divider takes the age too, glyph-less as it is: the rests that survive
        // lib/restDividers.ts sit above a human reply, and "how long did it sit there before they
        // answered" is the one thing the bare rule could not say.
        at={at}
      >
        {/* TRUNCATES, like every sibling: as a bare text node the label was a wrapping flex item, and
            once the age joined it the runtime-reported shell line broke onto two lines at 420px while
            the frizz-reported twin beside it (ShellDoneDivider) clipped to one — the pair that must be
            pixel-identical. The age stays outside this span so it survives the clip.
            A line that QUOTES a title — `Background task «…» finished`, which is every shell and
            monitor the server labels — gives up the title and keeps its outcome, cut exactly as that
            twin cuts its own. */}
        {quoted
          ? <DividerQuotedTitle lead={quoted[1]} title={quoted[2]} tail={quoted[3]} note={quoted[4]} />
          : <span className="min-w-0 truncate">{text}</span>}
      </WakeDivider>
    )
  }
  // Transcript PUNCTUATION (a context-compaction note) — a quiet, left-justified regular light-grey
  // line. No flanking dividers: it reads as a subtle annotation, not a section break, and uses the same
  // type scale as the adjacent activity gerund/digest.
  return (
    <div data-frizz-msg={sourceId} className={TRANSCRIPT_META_LABEL_CLASS}>{text}</div>
  )
}

// A Codex model-reasoning SUMMARY — the coalesced `summary[]` steps of a turn's reasoning records
// (Claude's thinking is redacted at every seam, so this is Codex-only). Same regular light-grey line as
// the tool digest beside it (TRANSCRIPT_META_LABEL_CLASS), content-width, chevron flush-right of the
// label — so the quiet progress rows read as one family. Collapsed shows just the "Reasoning" label; the
// whole row toggles to reveal the train of thought as muted markdown in a ruled block. The `.frizz-reasoning`
// rule below quiets that body (12px/muted, and de-bolds codex's `**step header**` fragments) so an
// expanded turn reads as a soft aside, never a wall of bold headers competing with the real answer.
//
// The label names the CONTENT, not a duration. It used to read "Thought for N seconds", which made every
// codex turn leave behind a permanent row whose only payload was how long the model paused — the live
// shimmer already says `Thinking…` while that is happening, and afterwards it is not a fact worth a row
// (maintainer 2026-08-01). The server still measures
// `durationMs`; nothing renders it.
function ReasoningBlock({ text, sourceId }: { text: string; sourceId?: string }) {
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  return (
    <div data-frizz-msg={sourceId} className="flex flex-col">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onMouseDown={(e) => e.preventDefault()}
        aria-controls={bodyId}
        aria-expanded={open}
        aria-label={`${open ? "Collapse" : "Expand"} model reasoning`}
        className={`${TRANSCRIPT_META_LABEL_CLASS} flex items-baseline gap-1.5 self-start rounded outline-none transition-colors hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60`}
      >
        <span>Reasoning</span>
        {/* One column, one chevron treatment — vertical correction, ink trim and tone all live in
            transcriptMetaChevronClass with the measurements that set them. */}
        <ChevronRight aria-hidden="true" size={13} className={transcriptMetaChevronClass(open)} />
      </button>
      <Fold open={open} id={bodyId}>
        <div className="pt-1.5">
          <div className="frizz-reasoning ml-[5px] border-l border-border/70 pl-3">
            <ProseHtml md={text} wrap />
          </div>
        </div>
      </Fold>
    </div>
  )
}

function Dots() {
  return <span className="inline-block w-2.5 h-2.5 rounded-full border border-muted/70 border-t-transparent animate-spin" />
}

// The turn-in-flight banner: the latest tool's gerund replaces "Thinking…" in THIS same bottom slot
// and THIS same shimmer span. The baseline is `startedAt` — the start of the STRETCH this row is
// reporting (lib/toolActivity.liveRuntimeStartedAt), server-derived so it survives reloads — with
// `since` (the last real user interaction) as the fallback and mount time behind that. Ticks once a
// second — cheap, and unmounts with the banner.
//
// The generic reading is "Thinking…", not "Working…". It shows exactly when the turn is running and
// liveToolActivityTail names nothing — the model is generating and no tool is executing: the opening of
// a turn, the pause after it wrote prose, the step after a dispatch or background op (those keep their
// own card and are excluded from the run — see isToolActivityException), and the INTER-CALL GAP, where
// the last result has landed and the model is reasoning over it. That last one is the long one, and it
// used to keep showing the finished call's gerund, so a 20-second think read as a 20-second tool call
// (maintainer 2026-08-04). "Working" described
// the SESSION, which is the one thing the reader can already see from the thread being active; the
// model composing its next move is what the slot is actually reporting, and it is what every gerund
// beside it reports too (maintainer 2026-08-01).
//
// In that gap the generic reading also STATES THE RUN — `Ran 23 tool calls. Thinking…` — because a bare
// `Thinking…` under a clock counting the whole turn reads as a thread that has been thinking for ten
// minutes rather than one that has just done twenty-three things (maintainer 2026-08-08). So the slot
// alternates `Ran 23 tool calls. Thinking…` → the next call's gerund → `Ran 24 tool calls. Thinking…`,
// and the count ticking up is the progress signal. See lib/toolActivity.thinkingToolActivityLabel; the
// number is `total`, the same run this row expands onto and the same one its digest will state — and,
// since the clock moved off the turn, the same run the clock beside it is timing.
export function WorkingIndicator({ since, startedAt, activityLabel, run }: { since?: string; startedAt?: string; activityLabel?: string; run?: { tools: readonly TranscriptToolCall[]; at?: string } }) {
  // The clock counts the STRETCH this row is reporting (lib/toolActivity.liveRuntimeStartedAt), not the
  // turn — so it re-baselines every time the run it stands for changes, and `since` is only the fallback
  // for a transcript that carries no usable instant at all. It used to latch the turn's start at mount,
  // which is how `Ran 3 tool calls` came to sit beside a two-hour reading.
  const [mountedAt] = useState(() => Date.now())
  const baseline = useMemo(() => {
    for (const at of [startedAt, since]) {
      const t = Date.parse(at ?? "")
      if (Number.isFinite(t) && t <= Date.now()) return t
    }
    return mountedAt
  }, [startedAt, since, mountedAt])
  const [now, setNow] = useState(() => Date.now())
  const [expanded, setExpanded] = useState(false)
  const cardsId = useId()
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  const durationLabel = formatRuntimeElapsed(Math.max(0, now - baseline))
  // The run the shimmer is standing in for (lib/toolActivity.liveToolActivityRun) — the calls history is
  // withholding until the run settles into its `Ran N tool calls` digest. Same collapse and same cards as
  // that digest, so drilling into a run mid-flight shows exactly what it will show afterwards.
  const collapsed = useMemo(() => collapseTools([...(run?.tools ?? [])]), [run])
  const total = collapsed.reduce((n, t) => n + t.count, 0)
  const expandable = total > 0
  // `leading-5` is the meta label's line box (TRANSCRIPT_META_LABEL_CLASS), not decoration: this row
  // is the LIVE member of that column, and a shorter line box put its ink 1px nearer the card above
  // than a settled "Thought for Ns" in the same slot. Sharing the box is what makes the alternation
  // between them read as one rhythm — the tone stays the shimmer's own.
  // The clock is RIGHT-JUSTIFIED against the column edge (maintainer 2026-08-09), so it holds one
  // position instead of sliding with the label. The label alternates between a call's gerund and
  // `Ran N tool calls. Thinking…` every step or two, and a readout hung off its right edge moved a
  // dozen characters on each swap — the one thing on the row whose whole job is to be read at a glance
  // was the one thing that never sat still. `justify-between` also makes `gap-3` a floor rather than
  // the distance, which it only ever was when the label happened to be short.
  //
  // `gap-1.5` INSIDE the label group stays what it was: the chevron is the label's handle, travels with
  // it, and reads as one cluster at ~6.4px of ink. See transcriptMetaChevronClass for why that number
  // is an ink distance and not the CSS one.
  //
  // ONE 20px LINE, the same box as the `Ran N tool calls` digest this row settles into (see
  // MinimalToolActivity). `leading-none` on the clock is what holds it there: at the inherited 20px
  // line height the 12px clock's baseline hung 1px below the label's line box, so this row was 21px,
  // and every settle shifted the tail — and everything above a reader pinned to the bottom — by the
  // difference (measured on real workers, 2026-10-13).
  // Under a finger the row answers from 32px, in the same place: the margin gives back what the padding takes.
  const rowClass = `group flex min-w-0 items-baseline justify-between gap-3 rounded text-left outline-none focus-visible:ring-1 focus-visible:ring-focus-ink-60 pointer-coarse:-my-1.5 pointer-coarse:py-1.5 ${TRANSCRIPT_META_LABEL_CLASS}`
  // ONE LINE, always — the row is a live status reading, and a status reading that changes height
  // as a path gets longer makes the whole tail jump. The label TRUNCATES (maintainer 2026-07-31); it used to wrap instead, on the argument that breaking a path mid-segment beat
  // clipping it. That trade no longer has to be made: the label is a project-relative path
  // now (see relativeToolPaths), so at any realistic width there is nothing left to clip.
  // The duration keeps `shrink-0 whitespace-nowrap` — it is one value and must never break at its
  // own space, which is exactly how the old `828m 49s` spelling used to put the minutes outside the
  // panel. Two units is now the ceiling (`13h 48m` for that same span; see formatRuntimeElapsed), so
  // the reading is short as well as unbreakable.
  const row = (
    <>
      {/* The chevron is the LABEL's control, so it rides in the label's own group and travels with it to
          the left edge, rather than being stranded beside the right-justified clock. `min-w-0` on both
          this group and the text inside it is what lets the label truncate instead of shoving the clock
          off the row. */}
      <span className="flex min-w-0 items-baseline gap-1.5">
        <ShimmerText className="min-w-0 truncate" text={activityLabel ?? thinkingToolActivityLabel(total)} />
        {/* Only when there is a run to open. The glyph places ITSELF off the text baseline — see
            transcriptMetaChevronClass — so this row needs no alignment of its own. */}
        {expandable && (
          <ChevronRight
            data-working-chevron
            aria-hidden="true"
            size={13}
            className={transcriptMetaChevronClass(expanded)}
          />
        )}
      </span>
      <span className="shrink-0 whitespace-nowrap tabular-nums text-[12px] leading-none text-muted-60">{durationLabel}</span>
    </>
  )
  return (
    <div
      data-working-indicator
      data-working-activity={activityLabel ? "tool" : "generic"}
      className="flex min-w-0 flex-col"
    >
      {expandable
        ? (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              onMouseDown={(e) => e.preventDefault()}
              aria-controls={cardsId}
              aria-expanded={expanded}
              aria-label={`${expanded ? "Collapse" : "Expand"} ${total} tool ${total === 1 ? "call" : "calls"}${activityLabel ? `: ${activityLabel}` : ""}`}
              className={`${rowClass} w-full`}
            >
              {row}
            </button>
          )
        : <div className={rowClass}>{row}</div>}
      {expandable && (
        <Fold open={expanded} id={cardsId}>
          <div className="flex flex-col pt-1.5">
            {/* `at` is the emitting batch's timestamp — the clock a pending card times itself against, and
                every card in a LIVE run is pending, so it matters more here than in the settled digest. */}
            <ToolRailRows tools={collapsed} at={run?.at} />
          </div>
        </Fold>
      )}
    </div>
  )
}
