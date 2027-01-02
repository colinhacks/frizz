import { readFileSync, realpathSync, statSync, type Stats } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import { doneAfter, doneMatching, restingChildrenNamed, restingChildrenOf, threadsBySlug, threadsNamed, windowBoard } from "./board-window.ts"
import { newestFirst, offBoardSessions, searchHistory, sessionHistoryOf, type HistorySession, type SessionHistory } from "./session-history.ts"
import type { MessageHit } from "./transcript-search-index.ts"
import { query, mutation, RpcRefusal } from "@frizz/rpc/server"
import {
  BoardSnapshot,
  BoardState,
  BoardDeltasInput,
  BoardDoneInput,
  BoardDonePage,
  SessionSearchInput,
  SessionSearchResult,
  ThreadSearchInput,
  ThreadSearchResult,
  MessageSearchInput,
  MessageSearchResult,
  SearchTranscriptsInput,
  SearchTranscriptsResult,
  OpenSessionInput,
  OpenSessionResult,
  BoardChildrenInput,
  BoardChildrenPage,
  BoardThreadsInput,
  BoardThreadsResult,
  BoardDeltasResult,
  AdoptThreadInput,
  AdoptThreadResult,
  DispatchInput,
  FollowUpInput,
  ThreadTypingInput,
  humanAnswersMessage,
  type QuestionDismissal,
  nameQuestionAnswer,
  type NamedQuestionAnswer,
  withAnswersNote,
  type QuestionAnswer,
  SteerThreadInput,
  AskThreadInput,
  AskThreadResult,
  ReplyThreadAskInput,
  ReplyThreadAskResult,
  isThreadAskId,
  SteerThreadResult,
  TakeoverThreadInput,
  TakeoverThreadResult,
  SpawnThreadInput,
  SpawnThreadResult,
  SpawnChildInput,
  SpawnChildResult,
  ReparentThreadInput,
  AdoptChildThreadResult,
  PromoteChildThreadResult,
  type RoleNoticeDelivery,
  ForkThreadInput,
  AskAsideInput,
  AskAsideResult,
  AsideRunInput,
  AsideRunView,
  ThreadAsidesInput,
  ThreadAsidesResult,
  ForkThreadResult,
  childThreadFooter,
  adoptedThreadMessage,
  childPromotedMessage,
  promotedThreadMessage,
  type ThreadMessageSender,
  PermissionMode,
  formatThreadMessage,
  spawnedThreadFooter,
  parseThreadMessage,
  UnqueueFollowUpInput,
  DismissFailedFollowUpInput,
  DismissFailedFollowUpResult,
  SetHumanTodoInput,
  AddOwnHumanTodoInput,
  RemoveOwnHumanTodosInput,
  ListOwnHumanTodosInput,
  OwnHumanTodosResult,
  type HumanTodo,
  UnqueueFollowUpResult,
  DeliverQueuedNowInput,
  CompactThreadInput,
  DeliverQueuedNowResult,
  SetThreadRecurringPromptInput,
  SetOwnThreadRecurringPromptInput,
  SetOwnThreadRecurringPromptResult,
  GetOwnThreadRecurringPromptInput,
  OwnThreadRecurringPromptResult,
  SetOwnThreadStopHookInput,
  SetOwnThreadHeartbeatInput,
  SetOwnThreadTimerInput,
  SetOwnThreadTimerResult,
  CancelOwnThreadTimerInput,
  CancelOwnThreadTimerResult,
  ListOwnThreadTimersInput,
  ListOwnThreadActivityInput,
  OwnInboxInput,
  OwnInboxResult,
  ListThreadsInput,
  ListThreadsResult,
  ReadThreadInput,
  ThreadReading,
  ControlThreadInput,
  ControlThreadResult,
  type ControlQuestionAnswer,
  type ControlThreadAction,
  AddOwnBoardWatchInput,
  AddOwnBoardWatchResult,
  DropOwnBoardWatchInput,
  DropOwnBoardWatchResult,
  ListOwnBoardWatchesInput,
  OwnBoardWatchesResult,
  BOARD_WATCH_MAX_ARMED,
  BOARD_WATCH_FOR_MAX_MS,
  BOARD_WATCH_SETTLE_DEFAULT_MS,
  BOARD_WATCH_SETTLE_MAX_MS,
  BOARD_WATCH_URGENT_SETTLE_DEFAULT_MS,
  BOARD_WATCH_DEFAULT_EVENTS,
  type BoardWatchView,
  AddOwnThreadWatchInput,
  AddOwnThreadWatchResult,
  DropOwnThreadWatchInput,
  DropOwnThreadWatchResult,
  ListOwnThreadWatchesInput,
  OwnThreadWatchesResult,
  THREAD_WATCH_DEFAULT_EVENTS,
  THREAD_WATCH_FOR_MAX_MS,
  THREAD_WATCH_MAX_ARMED,
  THREAD_WATCH_SETTLE_MAX_MS,
  type ThreadStatusWatchView,
  parseWatchEvents,
  storedWatchEvents,
  type WatchEventClass,
  FindThreadsInput,
  FindThreadsResult,
  FindDecisionsInput,
  FindDecisionsResult,
  OwnThreadActivityResult,
  type OwedThreadAskView,
  UpsertOwnLinkInput,
  UpsertOwnLinkResult,
  DropOwnLinkInput,
  DropOwnLinkResult,
  ShareFileInput,
  ShareFileResult,
  ListSharesInput,
  ListSharesResult,
  RevokeShareInput,
  RevokeShareResult,
  AddOwnWorktreeInput,
  AddOwnWorktreeResult,
  DropOwnWorktreeInput,
  DropOwnWorktreeResult,
  ListOwnWorktreesInput,
  OwnWorktreesResult,
  OwnThreadTimersResult,
  TIMER_MAX_ARMED,
  TIMER_MAX_DELAY_SECONDS,
  type ThreadTimerView,
  SetThreadPinnedInput,
  EditThreadLabelsInput,
  EditThreadLabelsResult,
  THREAD_LABELS_PER_THREAD,
  normalizeThreadLabel,
  sortThreadLabels,
  threadLabelProblem,
  ReorderPinnedThreadsInput,
  PlacePinnedThreadsInput,
  SetThreadSnoozeInput,
  GithubStatus,
  GithubAccount,
  GithubListInput,
  GithubRefPreviewInput,
  GithubRefPreviewResult,
  GithubListResult,
  GithubBatchInput,
  GithubBatchResult,
  Settings,
  TranscriptMessage,
  TranscriptPage,
  ThreadFiles,
  TranscriptEarlierInput,
  TranscriptInput,
  ClaudeModel,
  ChangelogResult,
  CodexModel,
  ProviderQuota,
  OpencodeUsage,
  ThreadAccounts,
  QuotaSnapshot,
  UseAccountInput,
  UseAccountResult,
  MachineStatus,
  AuthSnapshot,
  AccountLogoutInput,
  AccountLogoutResult,
  AccountLoginStatus,
  AccountLoginStartInput,
  AccountLoginAttemptInput,
  AccountLoginSubmitInput,
  AccountLoginSubmitResult,
  RenameThreadInput,
  AiRenameThreadInput,
  AiRenameThreadResult,
  SetThreadPermissionInput,
  SetThreadPermissionResult,
  ThreadProfileOptionsInput,
  ThreadProfileOptionsResult,
  ThreadSkillsInput,
  ThreadSkillsResult,
  McpStatusInput,
  McpStatusResult,
  McpReloadInput,
  McpReloadResult,
  McpSignInInput,
  McpSignInResult,
  McpSignInAttemptInput,
  McpSignInPollResult,
  McpSignInFinishInput,
  type ThreadSkill,
  SetThreadProfileInput,
  SetThreadProfileResult,
  UpgradeThreadModelInput,
  UpgradeThreadModelResult,
  DispatchPreferences,
  SetDispatchPreferenceInput,
  ListInteractionsInput,
  ListInteractionsResult,
  GetInteractionInput,
  GetInteractionResult,
  ResolveInteractionInput,
  ResolveInteractionResult,
  CancelInteractionInput,
  CancelInteractionResult,
  CompletionHold,
  type InteractionRecord,
  type ThreadView,
  displayTitle,
  ThreadSlug,
  isDirectSubAgent,
  DirectoryPickResult,
  type FolderInside,
  FolderListing,
  FolderRow,
  ProjectAddResult,
  ProjectPickResult,
  ThreadLocation,
  parseAwaitingDurationRaw,
  AWAITING_FOR_MAX_MS,
  AddOwnPrWatchInput,
  AddOwnCommandWatchInput,
  AddOwnCommandWatchResult,
  DropOwnCommandWatchInput,
  DropOwnCommandWatchResult,
  ListOwnCommandWatchesInput,
  OwnCommandWatchesResult,
  AddOwnMonitorInput,
  AddOwnMonitorResult,
  MONITOR_SERVER_MAX_RUNNING,
  type CommandWatchView,
  type CommandWatchRun,
  COMMAND_WATCH_EVERY_MIN_MS,
  COMMAND_WATCH_EVERY_MAX_MS,
  COMMAND_WATCH_FOR_MAX_MS,
  COMMAND_WATCH_MAX_ARMED,
  formatElapsed as formatCommandWatchDuration,
  AddOwnPrWatchResult,
  DropOwnPrWatchInput,
  DropOwnPrWatchResult,
  ListOwnPrWatchesInput,
  MarkOwnDoneInput,
  MarkOwnDoneResult,
  SaveSignOffInput,
  SaveSignOffResult,
  SignOffVersionInput,
  SignOffVersionResult,
  OwnPrWatchesResult,
  PR_WATCH_MAX_ARMED,
  PR_WATCH_DEFAULT_FOR_MS,
  PR_WATCH_FOR_MAX_MS,
  RUN_WATCH_FOR_MAX_MS,
  type GithubRunStatus,
  type PrWatchView,
  AddOwnWatchInput,
  AddOwnWatchResult,
  AskInput,
  AskResult,
  UnaskInput,
  UnaskResult,
  AnswerQuestionsInput,
  AnswerQuestionsResult,
  DismissQuestionsInput,
  DismissQuestionsResult,
  ThreadSettledQuestionsResult,
  ThreadRegisteredDoneResult,
  QuestionAnswerSchema,
  type SettledQuestionView,
  type ClosedQuestionSpecView,
  AskedQuestionSchema,
  askedQuestionFaults,
  secretAnswerText,
  type AskedQuestion,
  questionFenceBlocks,
  questionHandles,
  type RegisteredQuestionView,
  DropOwnWatchInput,
  DropOwnWatchResult,
  OWN_WATCH_MAX_ARMED,
  type OwnWatchView,
  humanGapNote,
  SetOwnThreadTitleInput,
  SetOwnThreadTitleResult,
  AcpAgent,
  ACP_MODEL_PREFIX,
  acpAgentIdFromModel,
  acpModelIdFromModel,
  OpencodeModels,
  OPENCODE_MODEL_PREFIX,
  isOpencodeModel,
  opencodeModelRef,
  backendUsesAcpTransport,
  AntigravityModels,
  AntigravityModelsInput,
  AntigravityQuotaInput,
  ANTIGRAVITY_MODEL_PREFIX,
  antigravityModelId,
  antigravityModelSlug,
  isAntigravityModel,
  type Backend,
  backendFollowUps,
  AcpAgentModels,
  AcpAgentModelsInput,
} from "@frizz/shared"
import { type AppContext, type ThreadController, type ThreadInbox, type ThreadPermission, type ThreadSpawner } from "./context.ts"
import { rearmSecretsIn, secretFilePath, serveSecret } from "./secret-files.ts"
import { monitorEndedLabel, monitorOutputPath, monitorStatusOf } from "./command-watch.ts"
import { listAcpAgents, resolveAcpAgent } from "./backend/acp-agents.ts"
import { hasLaunchPrefix, launchPrefixArgv } from "./backend/launch-prefix.ts"
import { withDefaultAgentProfile } from "./dispatch-preferences.ts"
import { isRuntimeDeferred, runtimeDownloads, runtimeDownloadStates } from "./runtime-deferral.ts"
import { runtimeDownloadChips } from "./boot-view.ts"
import { sessionTitleLocked } from "./storage.ts"
import { mayHaveLiveBackgroundWork, needsFreshProcessForLimit } from "./backend/usage-limit.ts"
import { compactBeforeWake } from "./cold-wake-compaction.ts"
import { appServerTurnStalled, codexEffectiveTelemetry, deriveChildStopState, doneEndsAt, parseLabels, questionSettledByHumanAt, registeredDoneFence, resolveLiveWatchTarget, resolveRecurringPrompt, resolveSessionTitle, wakeQuestionName } from "./board.ts"
import { runThreadUpdate } from "./frizz.ts"
import { repairThreadFile } from "./repair.ts"
import { reopenArchivedThreadForFollowUp, resumeThread, RetryableDeliveryError, wakeParkedThreadForFollowUp } from "./resume.ts"
import { opencodeModeOf } from "./backend/opencode-types.ts"
import { antigravityProfileOf } from "./backend/antigravity-types.ts"
import { opencodeCommandHint, opencodeNativeAvailable } from "./backend/opencode-service.ts"
import { sharedOpencodeUsageReader } from "./backend/opencode-usage.ts"
import { readMachineStatus } from "./machine-status.ts"
import { appendDelivery, beginDelivery, cancelDelivery, deliverOutstandingDeliveries, deliveryItem, dismissFailedDelivery, dropHeldDelivery, failHeldDeliveries, forgetDelivery, holdStrandedDeliveries, heldDeliveries, heldSendMustWait, holdDelivery, nextHeldRelease, noteHeldRelease, parseDeliveryLedger, recordDeliveryFailure, retireOutstandingDeliveries } from "./delivery-ledger.ts"
import { noteSubAgentsEndedByInterrupt, runningSubAgentsOf } from "./interrupt-ended.ts"
import {
  readEarlierThreadTranscriptPage,
  readLatestThreadTranscriptPageWithFiles,
  readLatestThreadTranscriptPage,
  readLatestThreadFiles,
  readClaudeTranscriptOpening,
  readWholeThreadTranscript,
  transcriptFoldCaughtUp,
  readTranscriptFile,
  readCodexTranscriptFile,
  readOpencodeChildTranscript,
  readAntigravityChildTranscript,
  projectTranscriptPageAgentLifecycles,
} from "./transcript.ts"
import { readSubAgentContextUsage, readSubAgentLastActivityAt } from "./subagent-facts.ts"
import { openExternalUrl } from "./open-external.ts"
import { localFileApps, openLocalFile, readLocalMarkdown, resolveOpenableFile, readLocalTextFile } from "./local-file.ts"
import { openableFileRoots } from "./project.ts"
import { registeredCheckoutRoot, registeredWorktreeRoots, resolvesToCommit } from "./worktree-changes.ts"
import { resolveThreadLink, threadLinkView } from "./thread-links.ts"
import { findBoardThreads, listBoardThreads } from "./thread-listing.ts"
import { findDecisions, type DecisionSource } from "./decisions.ts"
import { stretchStart, threadReading } from "./thread-reading.ts"
import { boardWatchedViews, watchBaseline } from "./board-watch.ts"
import { buildHandoffDigest, readClaudeCompactionSummary } from "./handoff-digest.ts"
import { limitStopLine, takeoverOrientation } from "./takeover.ts"
import { ghInstalled, ghAuthed, ghRepo, gitGithubRemote, gitRemoteConfig, isSearchRefusal, listItems, hydrateIssue, hydratePr, renderGithubPrompt, effectiveTemplate, DEFAULT_GITHUB_PROMPT } from "./github.ts"
import { githubAppInstallGapFor } from "./github-app-install.ts"
import { createGithubHovercardService } from "./github-hovercard.ts"
import { cancelGithubSignIn, clearGithubCredential, githubAppClientId, githubCredentialStatus, githubSignInState, startGithubSignIn } from "./github-credential.ts"
import { resolveLegacyThreadFile, openScratchFile, type ScratchFileHandle, scratchDirRelPath, claudeResumeOptions, type DispatchOptions, forkOrientation, forkTitle, permissionIsTighter, spawnedThreadPermission } from "./dispatch.ts"
import { readCodexModels } from "./backend/codex-models.ts"
import { refreshCodexModels } from "./backend/codex-models-refresh.ts"
import { sharedChangelogReader } from "./changelog.ts"
import { confirmedClaudeModels, readClaudeModels } from "./backend/claude-models.ts"
import { deliverableInputText } from "./backend/claude-agent-sdk-protocol.ts"
import { claudeModelStanding, claudeModelUpgradeBlock, claudeModelUpgradeDue, claudeModelUpgradeRefusal, claudeUpgradeCandidate, SERVER_STARTED_AT_MS } from "./backend/claude-model-upgrade.ts"
import { log as frizzLog } from "./logging.ts"
import { accessOf, audited, currentRequestOrigin, recordAudit, settingsChange, textDigest, type AuditAction, type AuditFields } from "./audit.ts"
import { remoteProjectDirs, remoteReadablePath } from "./remote-reads.ts"
import { fileShareDirectory, launcherForwardsShares, shareablePath, sharesPathForStateDir } from "./share-links.ts"
import { launcherPublicOrigin } from "./share-origin.ts"
import { codexSandbox } from "./backend/codex.ts"
import { liveBrokerRecords } from "./backend/claude-broker-host.ts"
import { claudeLiveWorkHold, hibernationVerdict } from "./thread-hibernation.ts"
import type { CodexSandboxMode } from "./backend/codex-app-server.ts"
import { readQuota, withHelperAccounts } from "./quota.ts"
import { spawnQuotaRefusal } from "./spawn-quota.ts"
import { threadAccountOf, type ThreadAccount } from "./account-helper.ts"
import { readAuthSnapshot } from "./backend/auth-status.ts"
import { liveThreadsForBackend, runProviderLogout } from "./backend/account-actions.ts"
import { accountLogins } from "./backend/account-login.ts"
import { threadProfileOptions, validateThreadProfile } from "./backend/thread-profiles.ts"
import { adoptionRuntimeBinding, type AdoptionPaneLookup, type ExpectedAdoptionPane } from "./adoption-recovery.ts"
import { parseIssueRef, parsePrRef, publishGithubRunStatus, readGithubIssueStatusBook, readGithubRunStatusBook, readGithubStatusBook, runBookKey, threadFenceKey, GITHUB_ISSUE_STATUS_SETTING, GITHUB_RUN_STATUS_SETTING, GITHUB_STATUS_SETTING } from "./awaiting.ts"
import { isRunIdRef, parseRunRef, runCommitTarget, runTarget, workflowFileName, type RunProbeRun } from "./github-run.ts"
import { isBrokerClaudeRow, type CommandWatchRow, type SessionRow, type Storage, type SubAgentSteerRow, type TakeoverMoves, type ThreadAskRow, type ThreadAsideRow, type ThreadQuestionRow, type ThreadWorktreeRow } from "./storage.ts"
import { autonomousAskRefusal, childOfRow, parentTimeline, syncQuestionFences } from "./question-fences.ts"
import { carrySignOff, renameSignOffQuestions, signOffHumanSteps, wordsAnswered } from "./sign-off-files.ts"
import { keepsSignOffFile } from "./sign-off-mode.ts"
import { saveSignOff, type SaveSignOffDeps } from "./sign-off-save.ts"
import { answersNoteFor, childAwaitsAnswer, handUpQuestions, liveChildThreads, movedQuestionViews, steerAnswerable, steerAwaitingReply } from "./child-threads.ts"
import { claimThreadAsk, neverDelivered, newThreadAskId, threadAskerOf, type ThreadAskProject } from "./thread-asks.ts"
import { finishInboxDelivery, ownInbox, recordInboxMessage } from "./thread-inbox.ts"
import type { SessionTelemetry } from "./tailer.ts"
import { backgroundShellLineCount, readableTaskOutput, readBackgroundShellOutput } from "./background-shell-output.ts"
import { claudeLastTurnEnd, projectRetiredBackgroundOps, retiredOpsFor } from "./transcript.ts"
import { asides, type AsideProgress } from "./aside.ts"
import { resolveClaudeExecutableAbsolute } from "./backend/claude-broker-host.ts"
import { projectTranscriptImageSizes } from "./image-size.ts"
import { clearProjectIcon, customIconPath, findById, findProjectBySegment, forgetProject, listProjects, moveProjectDirectory, projectIconStatus, registryDisplayName, renameProject, reorderProjects, resolveProjectIcon, setProjectIcon, type RegistryEntry } from "./project-registry.ts"
import { basename, dirname, relative } from "node:path"
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { SetSharedDraftInput, SharedDraft, signOffProse, signOffSteps } from "@frizz/shared"
import { addHumanStep, humanStepId, humanStepsNow, humanTodoView, removeHumanSteps, HUMAN_STEPS_MAX, type HumanStep } from "./human-todos.ts"
import { sharedDrafts } from "./shared-drafts.ts"
import { activeBandThread, boardAskThread, COMMAND_WATCH_FALLBACK, defaultAgentProfile, MONITOR_FALLBACK, ProjectCard, ProjectRailCounts, PROJECT_ICON_EXTENSIONS, PROJECT_ICON_MAX_BASE64_CHARS, ProjectIconChoices, boardQueuedThread } from "@frizz/shared"
import { imageDimensions } from "./image-header.ts"
import { homedir } from "node:os"
import { containingProject, ensureProjectIdFile, isHomeDirectory, ownProjectId, projectFrizzDir, writeProjectIdFile } from "./project-root.ts"
import { resolveProjectLabel } from "./project-identity.ts"
import { registerProject, seedProjectId } from "./project-registry.ts"
import { detectProjectIcon, projectIconChoices } from "./project-icon.ts"
import { pickDirectory, pickImageFile, warmDirectoryPicker, warmImagePicker } from "./directory-picker.ts"
import { listFolder, readablePath, suggestFolders } from "./folder-browse.ts"
import Database from "./sqlite.ts"
import { projectStateDir } from "./frizz-paths.ts"
import { leaveRelocationLink, stampRelocation } from "./project-relocation.ts"

const SlugInput = z.object({ slug: ThreadSlug }).strict()

/** How many asides a thread keeps (storage.ts thread_aside); the oldest go as new ones come. */
const ASIDE_KEEP = 50
/** An aside the table says is unfinished that this process is not answering: a restart lost it. */
function unfinishedLost(id: string, status: string): boolean {
  return (status === "waiting" || status === "running") && !asides.isLive(id)
}
/** How many of a thread's asides its rail lists (threadAsides). */
const ASIDE_LIST = 10
/** An aside as the page reads it: one being answered, or one its thread keeps. */
function asideView(row: ThreadAsideRow): AsideRunView {
  const lost = unfinishedLost(row.id, row.status)
  const steps = (() => {
    try {
      const list: unknown = JSON.parse(row.steps)
      return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : []
    } catch {
      return []
    }
  })()
  const ahead = row.status === "waiting" ? asides.ahead(row.id) : undefined
  return {
    id: row.id,
    question: row.question,
    at: new Date(row.asked_at).toISOString(),
    status: lost ? "failed" : row.status,
    answer: row.answer,
    steps,
    ...(lost ? { error: "Lost when Frizz restarted. Ask again." } : row.error ? { error: row.error } : {}),
    ...(ahead !== undefined ? { ahead } : {}),
  }
}

/** A watch on something Frizz's own GitHub sign-in cannot read. When a missing GitHub App install explains
 *  it, the refusal hands the worker that step for the human instead of the generic checklist, which left
 *  a worker on 2026-12-03 polling a private repo's checks from a shell. */
function unreadableWatchRefusal(target: string, noun: string, probe: { reason: string; appInstall?: string }): RpcRefusal {
  const head = `\`${target}\` cannot be watched as ${noun} — Frizz could not read it: ${probe.reason}. `
  if (probe.appInstall) return new RpcRefusal(head + probe.appInstall)
  return new RpcRefusal(
    head +
    "Frizz polls with its OWN read-only GitHub sign-in (Settings → GitHub), not yours or the `gh` CLI's, so a private " +
    "repo is readable only where that sign-in can see it. Check that, and that it exists, then register again. " +
    "If GitHub itself was briefly down, registering again in a minute is enough.",
  )
}

// GitHub is a delayed confirmation flow, so validate its captured tuple again at the final server
// boundary. This intentionally rejects stale model/effort pairs; neither is normalized, clamped, or
// replaced with Settings defaults. Permission is NOT part of the tuple: dispatch stamps it server-side
// (workerDispatchPermission — the non-interactive floor, raised to bypass only when Settings asks).
/** Settings → GitHub: the stored credential's status plus any sign-in in progress. */
function githubAccountView(): GithubAccount {
  const status = githubCredentialStatus()
  const state = githubSignInState()
  return {
    signedIn: status.signedIn,
    ...(status.source ? { source: status.source } : {}),
    login: status.login,
    ...(status.problem ? { problem: status.problem } : {}),
    appRegistered: githubAppClientId() !== null,
    signIn: state.phase === "pending"
      ? { phase: "pending", userCode: state.prompt.userCode, verificationUri: state.prompt.verificationUri, expiresAt: state.prompt.expiresAt }
      : state,
  }
}

export function validateGithubDispatchProfile(
  input: z.infer<typeof GithubBatchInput>,
  codexModels?: readonly z.infer<typeof CodexModel>[],
): void {
  // An ACP profile carries no effort, and its "model" is an `acp:<agent>` slug the dispatcher resolves
  // itself (refusing an agent that is not on PATH) — there is no model/effort catalogue to check.
  // An Antigravity profile's effort is optional and each model's own (the agent refuses one it does not
  // take, and the thread says so), so there is nothing here to check it against either.
  if (input.backend === "acp" || input.backend === "opencode" || input.backend === "antigravity") return
  if (input.effort === undefined) throw new Error(`Unsupported ${input.backend} model/effort pair: ${input.model} / (no effort)`)
  validateThreadProfile(input.backend, input.model, input.effort, codexModels)
}

export function githubDispatcherRequest(
  input: z.infer<typeof GithubBatchInput>,
  item: { prompt: string; title: string; sessionId: string },
): {
  payload: z.infer<typeof DispatchInput>
  options: { backend: z.infer<typeof GithubBatchInput>["backend"]; sessionId: string }
} {
  return {
    payload: {
      prompt: item.prompt,
      title: item.title,
      backend: input.backend,
      model: input.model,
      effort: input.effort,
      ...(input.account ? { account: input.account } : {}),
    },
    options: { backend: input.backend, sessionId: item.sessionId },
  }
}

export function hasUnresolvedBackgroundOps(thread: {
  subAgents: readonly { state: string; depth?: number }[]
  bgShells: readonly { state: string }[]
}): boolean {
  // Direct children only — a descendant row is surfaced for rendering and never moves thread state
  // (see isDirectSubAgent). Its ancestor's row already represents the same unresolved work.
  return thread.subAgents.some((op) => isDirectSubAgent(op) && (op.state === "running" || op.state === "stale")) ||
    thread.bgShells.some((op) => op.state === "running" || op.state === "stale")
}

export function hasPendingPermissionChange(row: { permission_pending?: unknown } | undefined): boolean {
  return row?.permission_pending !== null && row?.permission_pending !== undefined
}

interface RegisteredRuntimeTerminator {
  findExpectedAdoptionPane(expected: ExpectedAdoptionPane): AdoptionPaneLookup
  killExpectedAdoptionPane(expected: ExpectedAdoptionPane): boolean
  killSession(slug: string): void
  isLive(slug: string): boolean
}

// The terminator completeThread runs on, and today it answers nothing. Every live row is headless and
// is handled by the codex/claude branches in stopThreadRuntime; a pre-cutover row's worker is long gone,
// so there is nothing left here to probe or to stop, and every lookup is simply absent.
//
// It stays a seam rather than an inlined `false` because of what it used to carry and because the
// invariant that shape defended still binds. Liveness was once a per-request probe of an external
// process table, and the naive form — one uncached exec before AND after the kill — is exactly what
// starved the event loop and pushed Mark-as-done latency to seconds while an agent streamed (see the
// liveness cache in `tmux.ts`, deleted 2026-08-02 in 05996657). The fix was to trust a BATCHED cache
// (one query answered every session) for a "live" verdict — the common resting-shell path — and to
// CONFIRM a "dead" one with a single fresh uncached check, because that cache latched an all-dead map
// for its 900ms TTL after a transient throw and archiving a still-live worker without stopping it would
// orphan it. So live→fast, dead→verified; killSession invalidated the cache so the post-kill re-check
// read fresh too. What survives all of it is the rule the branches below still keep: prove the runtime
// stopped before recording Done.
const cachedLivenessTerminator: RegisteredRuntimeTerminator = {
  findExpectedAdoptionPane: () => ({ kind: "absent" }),
  killExpectedAdoptionPane: () => true,
  killSession: () => {},
  isLive: () => false,
}

// The other terminator. An app-server Codex thread has NO runtime of its own to kill: its worker is a
// TURN running inside the shared codex app-server, which now lives in a DETACHED daemon that
// deliberately outlives the frizz runtime. Routed through the registered-runtime terminator it takes
// stopRegisteredRuntime's `unbound` branch, kills a session that never existed, and reports "stopped" —
// while the turn keeps running, burning tokens and touching the repo with no frizz-side owner and no UI
// trace. Before the daemon worked this was masked, because the app-server died with the runtime.
// `turn/interrupt` over the bridge is the only thing that actually stops it. (Subset of
// CodexAppServerBridge so the router does not depend on the whole bridge and a test can substitute a
// stub.)
export interface CodexTurnTerminator {
  turnLiveness(threadSlug: string, sessionId: string): { bridgeTurn: boolean } | undefined
  interruptTurn(threadSlug: string, sessionId: string): Promise<{ interrupted: boolean }>
}

// The ACP bridge's slice of the same contract: a turn is live only while its `session/prompt` is in
// flight, and interruptTurn resolves once that prompt has returned (or the child was killed).
export interface OpencodeTurnTerminator {
  isAgentAlive(threadSlug: string, sessionId: string): boolean
  turnLiveness(threadSlug: string, sessionId: string): { turnActive: boolean } | undefined
  interruptTurn(threadSlug: string, sessionId: string): Promise<{ interrupted: boolean }>
  releaseSession(threadSlug: string, sessionId: string, reason: "session-replaced" | "session-deleted"): void
}

export interface AcpTurnTerminator {
  turnLiveness(threadSlug: string, sessionId: string): { turnActive: boolean } | undefined
  /** Take the queue off, cancel the turn and end the agent itself — its daemon outlives frizz
   *  (acp-host.ts), so a stop that only cancelled the turn would leave the agent running for nobody. */
  endSession(threadSlug: string, sessionId: string): Promise<void>
  /** Whether an agent process exists for this session at all — attached or not, mid-turn or idle. The
   *  Claude broker's `isDaemonAlive` twin: an idle daemon is still a live worker to end. */
  isAgentAlive(threadSlug: string, sessionId: string): boolean
}

// Which rows the bridge owns. A LEGACY Codex row — dispatched pre-cutover, `codex_runtime` NULL,
// migrated only when a follow-up first touches it (see followUp) — was never an app-server thread, so it
// keeps the registered-runtime terminator, which finds nothing to stop because that row's pre-cutover
// worker is long gone. This is deliberately the OPPOSITE test from setThreadPermission /
// setThreadProfile: those branch on the BACKEND alone because the controller they avoided was Claude-only
// and would have parsed a legacy Codex TUI as a Claude composer, so a legacy row must not reach it. Here
// the legacy path is CORRECT for a legacy row and wrong only for a migrated app-server one, so the
// runtime column — the thing that actually says where the worker lives — is the right discriminator.
export function isAppServerCodexRow(row: Pick<SessionRow, "backend" | "codex_runtime">): boolean {
  return row.backend === "codex" && row.codex_runtime === "app-server"
}

// The Claude twin of the codex turn terminator. A broker-backed Claude row also has NO runtime of its
// own to kill: its worker is a Claude session owned by a DETACHED daemon that outlives frizz. Routed
// through the registered-runtime terminator it would take stopRegisteredRuntime's `unbound` branch, kill
// a session that never existed, and report "stopped" while the ownerless daemon keeps running — the same
// phantom-stop the codex terminator exists to prevent. releaseSession SIGTERMs the daemon by record
// (even when this frizz process holds no live socket, e.g. after a restart); isDaemonAlive reports
// whether one was there to stop. (Subset of ClaudeAgentBrokerBridge so the router needn't depend on the
// whole bridge.)
export interface ClaudeBrokerTerminator {
  isDaemonAlive(sessionId: string): boolean
  releaseSession(threadSlug: string, sessionId: string, reason: "session-replaced" | "session-deleted"): boolean
}


// The bridge is already the board's authority on whether a codex turn is live (context.ts wires
// turnLiveness into createBoard for exactly that reason); make it the termination authority too, so the
// two can never disagree. `bridgeTurn` false means there is nothing to interrupt — a resting codex thread
// then costs no bridge round-trip and never spawns an app-server just to be told "nothing to stop".
export function appServerCodexTurnLive(
  codex: CodexTurnTerminator | undefined,
  row: Pick<SessionRow, "slug" | "session_id">,
): boolean {
  return codex?.turnLiveness(row.slug, row.session_id)?.bridgeTurn === true
}

// THE seam every "stop this thread's worker" verb goes through, so a new verb cannot silently
// reacquire the hole this closed: a stop that only knew how to kill a REGISTERED runtime, and so
// reported success for a headless row whose daemon it never touched. Returns "stopped" only for a
// termination that actually landed; an interrupt that could not be delivered THROWS rather than
// degrading to "stopped", because the caller's next act is to record the worker as exited/done and that
// record must not outrun the truth.
/**
 * The terminator for a row on ACP's transport, whichever backend it is. An ACP agent and an Antigravity
 * agent live in the same kind of daemon under the same directory, keyed by session id, so each bridge can
 * see (and would stop) the other's: the row's backend says whose it is.
 */
export function acpTransportTerminator(ctx: { storage: Pick<Storage, "getSession">; acpBridge?: AcpTurnTerminator; antigravityBridge?: AcpTurnTerminator }): AcpTurnTerminator | undefined {
  if (!ctx.acpBridge && !ctx.antigravityBridge) return undefined
  const of = (slug: string): AcpTurnTerminator | undefined => (ctx.storage.getSession(slug)?.backend === "antigravity" ? ctx.antigravityBridge : ctx.acpBridge)
  return {
    turnLiveness: (slug, sessionId) => of(slug)?.turnLiveness(slug, sessionId),
    endSession: (slug, sessionId) => of(slug)?.endSession(slug, sessionId) ?? Promise.resolve(),
    isAgentAlive: (slug, sessionId) => of(slug)?.isAgentAlive(slug, sessionId) ?? false,
  }
}

export async function stopThreadRuntime(
  storage: Pick<Storage, "getAdoptionClaim"> & Partial<Pick<Storage, "getSession" | "getAdoptionRuntimeSnapshot">>,
  row: SessionRow,
  runtime: RegisteredRuntimeTerminator = cachedLivenessTerminator,
  codex?: CodexTurnTerminator,
  claudeBroker?: ClaudeBrokerTerminator,
  acp?: AcpTurnTerminator,
  opencode?: OpencodeTurnTerminator,
): Promise<"absent" | "stopped"> {
  if (row.backend === "opencode") {
    // A session in the person's service, not a process of ours: stop its turn and stop tracking it, and
    // leave the session where their other OpenCode clients can open it.
    if (!opencode) return "absent"
    const alive = opencode.isAgentAlive(row.slug, row.session_id)
    if (opencode.turnLiveness(row.slug, row.session_id)?.turnActive === true) await opencode.interruptTurn(row.slug, row.session_id)
    opencode.releaseSession(row.slug, row.session_id, "session-deleted")
    return alive ? "stopped" : "absent"
  }
  if (backendUsesAcpTransport(row.backend)) {
    // The bridge stops the turn (session/cancel, then wait for the prompt to return) and then ENDS the
    // agent: it lives in a detached daemon that would otherwise sit idle for hours after the thread is
    // put away. A resting thread with no daemon costs nothing here. `acp` answers for an Antigravity row
    // too (acpTransportTerminator, below): the same daemon, held by that backend's own bridge.
    if (!acp) return "absent"
    const alive = acp.isAgentAlive(row.slug, row.session_id)
    await acp.endSession(row.slug, row.session_id)
    return alive ? "stopped" : "absent"
  }
  if (isAppServerCodexRow(row)) {
    if (!appServerCodexTurnLive(codex, row)) return "absent"
    if (!codex) throw new Error("The Codex app-server is unavailable; nothing was stopped")
    // interruptTurn resolves only once the turn is proved retired (see its contract), so by the time
    // this returns the caller may record the stop without racing the turn's own ending.
    return (await codex.interruptTurn(row.slug, row.session_id)).interrupted ? "stopped" : "absent"
  }
  if (isBrokerClaudeRow(row)) {
    if (!claudeBroker) throw new Error("The Claude session broker is unavailable; nothing was stopped")
    // Kill the ownerless daemon. Unlike a codex turn-interrupt (session survives), a broker daemon owns
    // exactly ONE session, so this terminates the worker outright — the same all-or-nothing stop a Claude
    // worker has always had, where ending the process ends the session with it. isDaemonAlive is read
    // FIRST so we report "absent" for an already-dead one.
    const wasAlive = claudeBroker.isDaemonAlive(row.session_id)
    claudeBroker.releaseSession(row.slug, row.session_id, "session-deleted")
    return wasAlive ? "stopped" : "absent"
  }
  return stopRegisteredRuntime(storage, row, runtime)
}

// A finalized cold adoption is permanently bound to one exact runtime generation. Destructive UI
// actions must never fall back to the reusable session name: another process may already occupy it
// after the owner exited. Verify token + full tuple, kill that tuple only, then prove it disappeared
// before deleting registry ownership or reporting the worker stopped. Adoption spawns through the broker
// now, so a live claim carries no runtime tuple and every lookup answers "absent" (see
// adoption-recovery.ts); the protocol is kept because a claim written by a PRE-cutover frizz still has
// to be refused safely rather than resolved to a name someone else may hold.
export function stopRegisteredRuntime(
  storage: Pick<Storage, "getAdoptionClaim"> & Partial<Pick<Storage, "getSession" | "getAdoptionRuntimeSnapshot">>,
  row: Pick<SessionRow, "slug" | "session_id" | "runtime_generation">,
  runtime: RegisteredRuntimeTerminator = cachedLivenessTerminator,
): "absent" | "stopped" {
  const binding = adoptionRuntimeBinding(storage, row)
  if (binding.kind === "conflict") {
    throw new Error("This thread has a competing adoption attempt; nothing was stopped")
  }
  if (binding.kind === "unbound") {
    runtime.killSession(row.slug)
    return "stopped"
  }

  const claim = binding.claim
  const current = runtime.findExpectedAdoptionPane(claim)
  if (current.kind === "absent") return "absent"
  if (current.kind !== "found") {
    throw new Error("The adopted worker's exact runtime identity is unavailable; nothing was stopped")
  }
  if (!runtime.killExpectedAdoptionPane(claim)) {
    const afterMiss = runtime.findExpectedAdoptionPane(claim)
    if (afterMiss.kind !== "absent") {
      throw new Error("The adopted worker changed before it could be stopped; nothing was stopped")
    }
    return "absent"
  }
  if (runtime.findExpectedAdoptionPane(claim).kind !== "absent") {
    throw new Error("The adopted worker could not be confirmed stopped")
  }
  return "stopped"
}

export async function stopRuntimeBySlug(
  storage: Pick<Storage, "getAdoptionClaim" | "getSession">,
  slug: string,
  runtime: RegisteredRuntimeTerminator = cachedLivenessTerminator,
  codex?: CodexTurnTerminator,
  claudeBroker?: ClaudeBrokerTerminator,
  acp?: AcpTurnTerminator,
  opencode?: OpencodeTurnTerminator,
): Promise<{ outcome: "absent" | "stopped"; row?: SessionRow }> {
  const row = storage.getSession(slug)
  if (row) return { outcome: await stopThreadRuntime(storage, row, runtime, codex, claudeBroker, acp, opencode), row }
  if (storage.getAdoptionClaim(slug)) throw new Error("An adoption attempt is in progress; nothing was stopped")
  // A rowless thread name has no durable owner identity. Even a DB lock cannot make a detached worker
  // crash-safe after this process dies, so never issue a reusable-name kill without a row.
  throw new Error("No registered runtime identity is available; nothing was stopped")
}

// A live provider shell is deliberately not synonymous with a live *turn*. Providers keep their
// session resident at an idle prompt so a later steer can reuse it. Marking that resting shell
// done is safe to perform immediately (and must still terminate it so it is not orphaned). We ask
// only when the server can see work still being executed. Missing telemetry is intentionally
// conservative: a live, unobservable runtime may still be in the middle of a turn.
// The evidence itself, not just the verdict: the dialog has to be able to say WHICH work it refused
// to kill silently. Returns undefined when the completion may proceed immediately.
export function completionConfirmationHold(telemetry: SessionTelemetry | undefined): CompletionHold | undefined {
  const empty = { turnInFlight: false, subAgents: [], subAgentCount: 0, bgShells: [], bgShellCount: 0 }
  if (!telemetry) return { ...empty, unobservable: true }

  // These are paused waiting for a person, not churning. They are safe to stop as part of an
  // immediate Done transition; neither is evidence of an executing model/tool turn.
  if (telemetry.permPrompt || telemetry.pendingAsk) return undefined

  // Only ACTIVELY-running work holds Done back. A `stale` sub-agent — its completion signal lost AND its
  // transcript silent 15 min past its last write, or past the deadline of a Bash wait it declared
  // (tailer `quietPastWindow`) — is far closer to finished/dead than to working, and counting it here
  // contradicted the queue:
  // hasLiveBackgroundWork (board.ts) holds a thread out of the queue on `running` ONLY, so a stale-only
  // parent read as at-rest in the rail yet Mark-as-done warned it was busy. The two must agree, so match
  // it — running only. (The parenthetical here read "bgShells have no stale state; this narrows
  // sub-agents, leaves shells unchanged" until 2026-08-27, and both halves have been false since
  // `shellIsGone` landed: BgShellView.state is `running | stale`, so this filter drops a stale SHELL
  // too — which is the behaviour that agrees with the queue, and the reason to say so accurately.
  // `isDirectSubAgent` reads `depth ?? 1`, and a shell carries no depth, so it passes that half
  // untouched — the narrowing a shell actually gets is the state check alone.)
  // The real orphan case that used to strand stale rows here now retires at its `stopped` recovery
  // notification (see trackCompletions), so those never reach this filter at all.
  // DIRECT children only, for the same reason hasLiveBackgroundWork reads only those: the two must
  // agree, and a descendant (a sub-agent's own sub-agent) is surfaced for RENDERING. A running
  // descendant always sits under a running-or-rested direct child, so the work it represents is
  // already held by that child's row.
  // A type guard, so the filtered lists carry "running" into holdOps below rather than the wider view
  // union (a sub-agent can also read `rested` — its run over, its own fan-out still going — which is not
  // work this hold may claim is running).
  const busy = <T extends { state: string; depth?: number }>(op: T): op is T & { state: "running" } =>
    op.state === "running" && isDirectSubAgent(op)
  const subAgents = telemetry.subAgents.filter(busy)
  const bgShells = telemetry.bgShells.filter(busy)
  const turnInFlight = telemetry.turn === "in-flight"
  if (!turnInFlight && subAgents.length === 0 && bgShells.length === 0) return undefined
  return {
    turnInFlight,
    unobservable: false,
    subAgents: holdOps(subAgents),
    subAgentCount: subAgents.length,
    bgShells: holdOps(bgShells),
    bgShellCount: bgShells.length,
  }
}

// How long an input the broker bridge took may stand in for a turn the tailer has not folded yet (see
// `inputAhead` in the Claude follow-up). An input's record reaches the JSONL in tens of ms on a live
// daemon and in a few seconds through a cold resume; past this the transcript is the better witness.
const INPUT_AHEAD_MAX_MS = 30_000

// Worker-authored labels, so cap both the list and each string before they cross the wire — the same
// defensive discipline every other foreign-payload surface here follows. The untruncated counts ride
// alongside (see CompletionHold), so a capped list is reported as "+N more", never silently shortened.
const HOLD_OPS_MAX = 8
const HOLD_LABEL_MAX = 100
function holdOps(ops: readonly { label: string; state: "running" | "stale"; startedAt?: string }[]): CompletionHold["subAgents"] {
  return ops.slice(0, HOLD_OPS_MAX).map((op) => ({
    label: op.label.trim().slice(0, HOLD_LABEL_MAX) || "(unnamed)",
    state: op.state,
    ...(op.startedAt ? { startedAt: op.startedAt } : {}),
  }))
}

export function completionNeedsConfirmation(telemetry: SessionTelemetry | undefined): boolean {
  return !!completionConfirmationHold(telemetry)
}

// The other half of the live guard above. A worker that is DEAD but whose recorded turn never ended was
// CUT OFF — a reboot, a SIGTERM, a crash mid-tool-call — and its thread reads exactly like the executing
// one: the same half-finished transcript, the same trailing tool call. `live` is false there, so the
// live hold was never consulted and Mark-as-done archived it in ONE click with no dialog: the queue's
// Stalled card, whose verb is Retry, became a ✓ Done row. Observed 2026-09-03: a reboot cut eight nub
// workers off mid-turn and one was filed under Done with its last Bash call still open (maintainer).
//
// The hold says only that the turn never finished. It names no ops, because a dead daemon's children
// cannot be running and listing them as such would be a lie; and nothing is terminated on this path,
// because there is nothing left to terminate — `terminateLive` is simply the human's confirmation, the
// same word it is for the live case. `turn` is the transcript's own reading (computeTurn): a tool call
// with no result, or a user record nothing answered, stays in-flight indefinitely — which is exactly the
// evidence that the worker did not finish. A dead worker at REST (end_turn) holds nothing and archives
// as before.
export function cutOffHold(telemetry: SessionTelemetry | undefined): CompletionHold | undefined {
  if (telemetry?.turn !== "in-flight") return undefined
  return { turnInFlight: true, cutOff: true, unobservable: false, subAgents: [], subAgentCount: 0, bgShells: [], bgShellCount: 0 }
}

// A completion is intentionally stronger than an archive toggle. It first establishes whether the
// *registered* runtime is still executing, and it only records Done after any necessary termination
// has been proved. A live resting shell is stopped and archived in one click; an executing or
// unobservable runtime requires explicit confirmation. Adopted workers stay bound to their exact
// runtime tuple; a same-name replacement is never killed or mistaken for the original worker.
export async function completeRegisteredThread(
  storage: Pick<Storage,
    "getAdoptionClaim" | "getAdoptionRuntimeSnapshot" | "getSession" | "completeIfCurrent"
  >,
  row: SessionRow,
  terminateLive: boolean,
  runtime: RegisteredRuntimeTerminator = cachedLivenessTerminator,
  telemetry?: SessionTelemetry,
  codex?: CodexTurnTerminator,
  claudeBroker?: ClaudeBrokerTerminator,
  acp?: AcpTurnTerminator,
  opencode?: OpencodeTurnTerminator,
): Promise<{ needsConfirmation: boolean; hold?: CompletionHold }> {
  const binding = adoptionRuntimeBinding(storage, row)
  if (binding.kind === "conflict") {
    throw new Error("This thread has a competing adoption attempt; nothing was changed")
  }
  // An app-server Codex row is never "live" to the registered-runtime probe — it has no runtime of its
  // own — so asking that probe made Mark-as-done on a RUNNING codex thread archive it silently: no
  // confirmation dialog (live was false, so the hold was never computed) and no termination. The bridge
  // answers for it instead, which restores BOTH halves: an executing turn now earns the same "End this
  // session?" confirmation a Claude shell does, and confirming it actually interrupts the turn.
  const appServerCodex = isAppServerCodexRow(row)
  const brokerClaude = isBrokerClaudeRow(row)
  // A broker Claude row is "live" iff its ownerless daemon is running — never a registered runtime.
  // Without this, Mark-as-done on a running broker thread would archive it silently (live=false → no
  // confirmation, no termination) and orphan the daemon, the exact codex bug this branch mirrors.
  // A pre-cutover row has no transport left, so it can never be live; every current row is one of the
  // two headless kinds above.
  // An ACP row is live while its prompt is in flight — the bridge's own reading, same as codex.
  const live = brokerClaude
    ? (claudeBroker?.isDaemonAlive(row.session_id) ?? false)
    : appServerCodex
    ? appServerCodexTurnLive(codex, row)
    // An ACP row is live while its agent's daemon exists — idle or mid-turn — exactly as a broker Claude
    // row is. Reading only the TURN here left Mark as done on an idle ACP thread skipping the stop, so
    // the daemon and its agent outlived the archived thread (found on the promoted-artifact run,
    // 2026-09-24: two `opencode acp` processes still up after both threads were marked done).
    : backendUsesAcpTransport(row.backend)
    ? (acp?.isAgentAlive(row.slug, row.session_id) ?? false)
    : row.backend === "opencode"
    ? (opencode?.isAgentAlive(row.slug, row.session_id) ?? false)
    : false

  // A live runtime is asked about when it is still working; a dead one when it never finished. The
  // human's confirmation (`terminateLive`) clears both.
  const hold = terminateLive ? undefined : live ? completionConfirmationHold(telemetry) : cutOffHold(telemetry)
  if (hold) return { needsConfirmation: true, hold }
  if (live) {
    // Ordering, both paths: TERMINATE FIRST, record Done only after. A stop that throws must leave the
    // row exactly as it was — an archived row whose worker is still running is the failure this whole
    // change exists to remove, and for codex it is unrecoverable from the UI (the daemon outlives us
    // and an archived thread has no card left to act on).
    await stopThreadRuntime(storage, row, runtime, codex, claudeBroker, acp, opencode)
    // For a standalone registered session this is the postcondition that turns an idempotent kill into
    // a safe completion operation. An adopted binding is already verified by stopRegisteredRuntime, an
    // app-server codex turn by interruptTurn's own proof that the turn retired, and a broker Claude
    // session by releaseSession's SIGTERM-by-record (there is no separate runtime left to re-probe).
    if (!appServerCodex && !brokerClaude && binding.kind === "unbound" && runtime.isLive(row.slug)) {
      throw new Error("The session could not be confirmed stopped; it was not marked done")
    }
  }

  const generation = row.runtime_generation ?? 0
  if (!storage.completeIfCurrent(row.slug, row.session_id, generation)) {
    throw new Error("This thread resumed or was replaced while it was being completed; the new worker was preserved")
  }
  return { needsConfirmation: false }
}

export async function stopAndForgetRegisteredRuntime(
  storage: Pick<Storage,
    "getAdoptionClaim" | "getAdoptionRuntimeSnapshot" | "getSession" | "forgetSessionIfCurrent"
  >,
  row: SessionRow,
  runtime: RegisteredRuntimeTerminator = cachedLivenessTerminator,
  codex?: CodexTurnTerminator,
  claudeBroker?: ClaudeBrokerTerminator,
  acp?: AcpTurnTerminator,
  opencode?: OpencodeTurnTerminator,
): Promise<SessionRow> {
  const binding = adoptionRuntimeBinding(storage, row)
  if (binding.kind === "conflict") {
    throw new Error("This thread changed while it was being dismissed; nothing was removed")
  }
  const expected = {
    sessionId: row.session_id,
    runtimeGeneration: row.runtime_generation ?? 0,
    adoptionAttemptToken: binding.kind === "bound" ? binding.claim.attempt_token : null,
  }
  await stopThreadRuntime(storage, row, runtime, codex, claudeBroker, acp, opencode)
  const forgotten = storage.forgetSessionIfCurrent(row.slug, expected)
  if (!forgotten) {
    throw new Error("This thread resumed or was replaced while it was being dismissed; the new worker was preserved")
  }
  return forgotten
}

// The typed RPC surface. Every handler is thin: state mutations go through frizz scripts
// (thread files) or a worker daemon's bridge (agents), then rebuild the board so a fresh snapshot fans
// out on SSE.
/**
 * A registry entry as the grid and the rail see it.
 *
 * One mapper for all four routes that return a card (`projectsList`, `projectAdd`, `projectPick`, and
 * both icon mutations): they went out of sync the moment the icon fields arrived, and a card whose
 * `iconVersion` is missing is a square that silently keeps showing the icon it just replaced.
 */
function projectCard(entry: RegistryEntry, stale: boolean, home = homedir(), githubRepo?: string): ProjectCard {
  const builtin = isHomeDirectory(entry.path, home) ? ("home" as const) : undefined
  return {
    id: entry.id,
    slug: entry.slug,
    name: registryDisplayName(entry),
    path: entry.path,
    lastOpenedAt: entry.lastOpenedAt,
    stale,
    // The picture's own hash where it is known, so the URL changes when the picture does and never
    // otherwise. A miss has no hash, and takes the scan time: an old miss must be a NEW url, because
    // the request for it is what runs the rescan (see iconStatus below).
    iconVersion: entry.iconHash ?? entry.iconScannedAt,
    // `iconScannedAt` alone cannot answer this: it is stamped whenever a scan RAN, found or not. See
    // ProjectCard.iconStatus for why the never-scanned case has to stay distinguishable.
    //
    // AND a miss is only `none` while the server would itself still trust it — from the CURRENT
    // scanner, and recent. The client suppresses the icon request for a `none`, and the server can only
    // rescan when a request arrives, so a `none` the server no longer trusts is a miss that is never
    // re-asked. Twice measured on the real registry: nub's `site/public/icon.svg` behind a
    // pre-versioning miss (2026-08-08), and three projects' new `logo.svg` behind a miss from that
    // morning (2026-10-11). `projectIconStatus` shares its predicate with the route's for that reason.
    iconStatus: projectIconStatus(entry, undefined, home),
    iconIsCustom: entry.iconSource === "custom" ? true : undefined,
    ...(builtin ? { builtin } : {}),
    ...(githubRepo ? { githubRepo } : {}),
  }
}

/** The folder an add names, absolute, or a sentence saying why it names none. */
function folderToAdd(input: string, home: string): string {
  const typed = input.trim()
  if (!typed) throw new Error("Enter a folder path.")
  // `~` is what a person types; it is not a path any filesystem call understands.
  const expanded = typed === "~" || typed.startsWith("~/") ? join(home, typed.slice(1)) : typed
  const absolute = resolve(expanded)
  let stats: Stats
  try {
    stats = statSync(absolute)
  } catch {
    throw new Error(`No folder at ${absolute}`)
  }
  if (!stats.isDirectory()) throw new Error(`That is a file, not a folder: ${absolute}`)
  return absolute
}

/**
 * Register EXACTLY the folder given as a project: the one implementation behind the picker, the folder
 * browser and a typed path, once the ask about a containing project (folderInside) has been answered.
 *
 * Almost everything it does is what the CLI already does on every launch — mint or adopt
 * `.frizz/.id`, write the index — and it dispatches nothing, which is what makes it a strictly
 * smaller authority than running `frizz` in that directory. The one deliberate divergence is the
 * root: the folder chosen is the project, never the launcher's cwd walk-up to an ancestor.
 */
export function addProjectAtPath(input: string, home = homedir()): ProjectCard {
  const root = folderToAdd(input, home)
  // The home directory is a project only through here, chosen by name, and keeps its Frizz folder out of
  // `~/.frizz` (project-root.ts projectFrizzDir). A launch never adopts it (launch-routing.ts).
  // SEEDED, exactly as the launcher seeds it: an established repository whose id lives only in
  // `git config frizz.id` keeps that id, and a folder whose `.frizz/` was deleted keeps the id the
  // registry has for it (seedProjectId), so adding it from the grid finds its existing board instead
  // of minting a fresh one and orphaning every thread on it. Only the checkout's top level reads the
  // Git id (ownProjectId): a folder inside it registered before the add asked would otherwise take it.
  const id = ensureProjectIdFile(root, home, seedProjectId(root, home, ownProjectId(root, home)))
  const remoteOwner = resolveProjectLabel(root)?.split("/")[0]
  let registered = registerProject({ dir: root, id, remoteOwner }, home)
  if (registered.action === "duplicate") {
    // A copied checkout brought another project's `.frizz/.id` with it; give it one of its own
    // rather than letting it adopt the original's threads.
    registered = registerProject({ dir: root, id: writeProjectIdFile(root, randomUUID(), home), remoteOwner }, home)
  }
  if (!registered.entry) throw new Error("Could not register that folder.")
  return projectCard(registered.entry, false, home)
}

/**
 * The ask an add answers with instead of registering anything, when the folder named sits inside another
 * project (project-root.ts containingProject): which project, and what makes it one. Undefined when it
 * does not, and for a path that names no folder, which the add itself refuses, on the record.
 */
function folderInside(input: string, home = homedir()): FolderInside | undefined {
  let folder: string
  try {
    folder = folderToAdd(input, home)
  } catch {
    return undefined
  }
  // Compared as the disk spells them, so `/tmp/x` finds the project registered as `/private/tmp/x`, and a
  // project registered at a symlink finds its folder, as the folder browser's listing matches them.
  const real = (path: string) => {
    try {
      return (realpathSync.native ?? realpathSync)(path)
    } catch {
      return path
    }
  }
  const projects = listProjects(home)
  // A folder that is a project already opens as itself, as the browser's "Open" says it will, even inside a
  // checkout: it was registered before the add asked about one.
  const chosen = real(folder)
  if (projects.some((entry) => real(entry.path) === chosen)) return undefined
  const inside = containingProject(folder, home)
  if (!inside) return undefined
  const root = real(inside.root)
  const project = projects.find((entry) => real(entry.path) === root)
  return {
    kind: "inside",
    folder: { path: folder, name: basename(folder), addable: !inside.whole },
    container: { path: root, display: readablePath(root, real(home)), name: basename(root), marker: inside.marker, project: project?.slug ?? null },
  }
}

/** The audit fields for a project the add or the pick registered: the card names the real root. */
function addedProject(card: ProjectCard): AuditFields {
  return { project: { id: card.id, dir: card.path } }
}

/**
 * Store an icon's BYTES for a project, whatever chose them.
 *
 * Shared by the browser file input (projectIconSet) and the native picker (projectIconPick) so the
 * validation cannot drift between the two ways in — the magic-byte check especially, which is what
 * keeps a file the browser will not render from becoming a permanently broken square.
 */
function storeProjectIcon(id: string, name: string, bytes: Buffer): ProjectCard {
  const extension = name.toLowerCase().match(/\.([a-z0-9]+)$/u)?.[1]
  if (!extension || !(PROJECT_ICON_EXTENSIONS as readonly string[]).includes(extension)) {
    throw new Error(`Choose a ${PROJECT_ICON_EXTENSIONS.join(", ")} image.`)
  }
  const entry = listProjects().find((project) => project.id === id)
  if (!entry) throw new Error("No such project.")
  if (bytes.length === 0) throw new Error("That file is empty.")
  const path = customIconPath(id, `.${extension}`)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, bytes)
  if (!imageDimensions(path)) {
    rmSync(path, { force: true })
    throw new Error("That file does not look like an image Frizz can draw.")
  }
  // A previous upload in a DIFFERENT format would otherwise sit beside this one and win nothing, but
  // it would linger forever; the registry only ever points at the newest.
  for (const stale of PROJECT_ICON_EXTENSIONS) {
    const other = customIconPath(id, `.${stale}`)
    if (other !== path) rmSync(other, { force: true })
  }
  const updated = setProjectIcon(id, path)
  if (!updated) throw new Error("No such project.")
  return projectCard(updated, entry.stale)
}

/**
 * A NATIVE PICKER OPENS ON THE SERVER'S DESKTOP, which is in front of the operator only when the request
 * came from this machine. Asked from another one (a relay session, or an exposed bind), "Add a project"
 * drew its panel on a screen nobody was watching while the page showed "Choosing a folder…" until the
 * five-minute timeout reaped it, and only then offered the typed path. So such a caller is told at once
 * that there is no picker for it, and no panel is built ahead of its click either. Every page that asks
 * already has the fallback: the folder browser for a folder, the browser's file input for an icon.
 *
 * An SSH port-forward is loopback at both ends and cannot be told from a tab on this machine, so it
 * keeps the panel. Exported for its test.
 */
export function pickerOnAnotherScreen(
  what: "folder" | "image",
  origin: { via: string } = currentRequestOrigin(),
): { kind: "unavailable"; reason: string } | undefined {
  if (origin.via !== "public" && origin.via !== "network") return undefined
  return { kind: "unavailable", reason: `The ${what} picker opens on the computer running Frizz` }
}

/**
 * Where a project's icon picker opens, and what it asks. Shared by the pick and the build ahead of it,
 * because a panel built in any other directory is not the one the pick shows.
 */
function iconPicker(id: string): { startIn: string | undefined; prompt: string } {
  const entry = listProjects().find((project) => project.id === id)
  if (!entry) throw new Error("No such project.")
  // A directory that has since been moved or deleted is not a reason to refuse the dialog — it just
  // opens wherever the OS would have opened it anyway.
  return { startIn: entry.stale ? undefined : entry.path, prompt: `Choose an icon for ${entry.name ?? entry.slug}` }
}

/** The picked FILE's bytes, read from disk — the native picker hands back a path, not an upload. */
function setProjectIconFromFile(id: string, file: string): ProjectCard {
  let bytes: Buffer
  try {
    bytes = readFileSync(file)
  } catch {
    throw new Error("That file could not be read.")
  }
  // The upload path's cap is in base64 CHARS; 4 of those encode 3 bytes, so the same ceiling in
  // raw bytes keeps the two entry points on one limit rather than two that drift.
  if (bytes.length > (PROJECT_ICON_MAX_BASE64_CHARS / 4) * 3) throw new Error("That image is too large.")
  return storeProjectIcon(id, file, bytes)
}

// MODULE level, not per-router: one Frizz serves N projects, each with its own router instance, and
// every cache key here is a fully-qualified `owner/repo#N` — so sharing the cache across tenants is
// both safe and the point (a monorepo's threads and a sibling project's threads referencing the same
// upstream issue pay for it once).
const githubHovercards = createGithubHovercardService()

function mergeSubAgentSteers(messages: TranscriptMessage[], steers: SubAgentSteerRow[]): TranscriptMessage[] {
  if (!steers.length) return messages
  const merged = [...messages]
  for (const steer of steers) {
    const at = new Date(steer.sent_at).toISOString()
    // Future broker versions may start persisting addressed input. Prefer the provider's native record
    // when the same text appears at the same instant rather than rendering Frizz's journal copy too.
    const duplicate = messages.some((message) => {
      if (message.role !== "user" || message.text.trim() !== steer.message.trim() || !message.at) return false
      return Math.abs(Date.parse(message.at) - steer.sent_at) <= 5_000
    })
    if (duplicate) continue
    const message: TranscriptMessage = {
      sourceId: `subagent-steer:${steer.delivery_id}`,
      role: "user",
      text: steer.message,
      agentInstruction: true,
      tools: [],
      parts: [{ kind: "text", text: steer.message }],
      at,
    }
    const next = merged.findIndex((candidate) => candidate.at !== undefined && Date.parse(candidate.at) > steer.sent_at)
    if (next === -1) merged.push(message)
    else merged.splice(next, 0, message)
  }
  return merged
}

/** How long `openSession` waits for the tailer to read a session it kept before calling the open failed. */
const OPEN_SESSION_WAIT_MS = 10_000
// How long after the human last typed to a thread, or answered it, another thread may not adopt it unasked.
const HUMAN_USING_THREAD_MS = 24 * 60 * 60_000

/**
 * A transcript search's hits with the title each is drawn under on its board: a thread's own, an outside
 * session's as the history names it (session-history.ts). A hit the board no longer has (a thread since
 * deleted) is dropped, and so is an outside session the history no longer lists. Without a history, an
 * outside session the board does not show is named by its id.
 */
async function transcriptHitTitles(board: Pick<AppContext["board"], "snapshot">, hits: readonly MessageHit[], history?: SessionHistory): Promise<Array<{ hit: MessageHit; title: string; older?: HistorySession; archived?: boolean }>> {
  if (!hits.length) return []
  const threads = new Map(threadsBySlug(await board.snapshot(), hits.map((hit) => hit.slug)).map((t) => [t.id, t]))
  const unseen = hits.some((hit) => hit.kind === "outside" && !threads.has(hit.slug))
  const sessions = unseen && history ? new Map((await history.list()).map((s) => [s.id, s])) : undefined
  const out: Array<{ hit: MessageHit; title: string; older?: HistorySession; archived?: boolean }> = []
  for (const hit of hits) {
    const thread = threads.get(hit.slug)
    if (thread) out.push({ hit, title: displayTitle(thread), ...(thread.state === "archived" ? { archived: true } : {}) })
    else if (hit.kind === "outside") {
      const older = sessions?.get(hit.slug)
      if (older) out.push({ hit, title: older.title, older })
      else if (!history) out.push({ hit, title: `Session ${hit.slug.slice(0, 8)}` })
    }
  }
  return out
}

/** An outside session as the palette is sent it. */
const olderSessionView = (s: HistorySession) => ({ id: s.id, backend: s.backend, title: s.title, titleAuto: s.titleAuto, modifiedAt: new Date(s.modifiedMs).toISOString() })

// What a Codex model menu lists, for the prompt box and for a running thread alike. The refresh has the
// pinned runtime write the file again when it is old or another Codex wrote it, and holds the answer up only
// while there is nothing but the fallback to give (codex-models-refresh.ts).
async function currentCodexModels(ctx: AppContext) {
  await refreshCodexModels({ codexBin: ctx.codexBin, codexVersion: ctx.codexVersion })
  return readCodexModels(undefined, ctx.codexVersion)
}

export function createRouter(ctx: AppContext) {
  const frizzDir = projectFrizzDir(ctx.project.dir)
  // Roots for the file-OPEN action + the inline-code path classifier (see openableFileRoots): shared so
  // a path the resolver blesses is exactly a path the open action will accept.
  // Read per call: a checkout a thread registers is a root from that moment (worktree-changes.ts).
  const openRoots = () => openableFileRoots(ctx.project, registeredWorktreeRoots(ctx.storage))
  const worktreeView = (row: ThreadWorktreeRow) => ({ id: row.id, path: row.path, ...(row.base ? { base: row.base } : {}) })
  const ownWorktrees = (slug: string) => ctx.storage.listThreadWorktrees(slug).map(worktreeView)

  // THE AUDIT TRAIL (audit.ts): every procedure that adds or removes a project, starts a worker, or
  // puts words in front of one records who asked — through this, so each records the same way. This
  // project is the one whose board answered; an add or a remove names the project it acted on instead.
  const thisProject = { id: ctx.project.id, dir: ctx.project.dir }
  // Fork names chosen but not yet on a row (forkThread).
  const forkTitlesInFlight = new Set<string>()

  // Whether a session just kept from history reaches the board: polled, since the tailer reads it on its
  // own next tick. A transcript of many MB takes a few ticks to read.
  async function settlesAtRest(id: string, timeoutMs = OPEN_SESSION_WAIT_MS): Promise<boolean> {
    const until = Date.now() + timeoutMs
    for (;;) {
      if (ctx.tailer.foreignIds().includes(id) && ctx.tailer.get(id)) {
        return ctx.tailer.foreignReadable ? ctx.tailer.foreignReadable(id) : ctx.tailer.get(id)?.turn === "idle"
      }
      if (Date.now() >= until) return false
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }

  // EVERY OUTSIDE SESSION OF THIS PROJECT, WHATEVER ITS AGE (session-history.ts): what the palette's
  // `searchSessions` searches and `openSession` opens. The tailer says where they live and which ids a row
  // owns, so the listing applies the scans' own exclusions; one without those hooks has no history.
  // Made on first use and shared with transcript search (sessionHistoryOf), which keeps its file readings
  // for the tailer's life.
  const sessionHistory = (): SessionHistory | undefined => (ctx.tailer ? sessionHistoryOf(ctx.tailer) : undefined)
  // Every registered project, with each OPEN one's github.com repo (ProjectCard.githubRepo): taken from the
  // project its board was opened with, so the list runs no `git` per project.
  const projectCards = (): ProjectCard[] => {
    const open = ctx.activeTenants?.() ?? [{ project: ctx.project }]
    const repos = new Map(open.flatMap(({ project }) => (project.githubRepo ? [[project.id, project.githubRepo] as const] : [])))
    return listProjects().map((entry) => projectCard(entry, entry.stale, undefined, repos.get(entry.id)))
  }
  const audit = <T>(
    action: AuditAction,
    base: AuditFields | (() => AuditFields),
    run: () => T | Promise<T>,
    onResult?: (result: T) => AuditFields,
  ): Promise<T> => audited(ctx.audit, action, base, run, { onResult, servedBy: ctx.project.id })

  // An auto-titled registry row is session-first authority. A same-slug `.frizz/<slug>.md` may have
  // been planted independently and is never a readable or writable extension of that session.
  function isAutoTitledSession(slug: string): boolean {
    return ctx.storage.getSession(slug)?.title_auto === 1
  }

  function assertLegacyMutationAllowed(slug: string): void {
    if (isAutoTitledSession(slug)) {
      throw new Error("session-first auto-titled threads do not own a legacy thread file")
    }
  }

  // Bind a mutation to the session the CALLER was looking at. A stale tab holding a replaced session
  // id fails closed rather than acting on whatever now owns the slug (merged from origin/main).
  /** Register an EXTERNAL session on its first steer, so the follow-up that triggered it lands on a
   *  real thread. A no-op for every ordinary send.
   *
   *  The three conditions are all necessary. There must be NO ROW (else this is an ordinary thread, or
   *  a stale tab, and the ownership guard below owns that case). The slug must EQUAL the session id,
   *  because that is the only shape an external row ever has — a promoted thread keeps the id it was
   *  discovered under, so a request naming two different values did not come from this band. And the
   *  tailer must still be listing it as external RIGHT NOW, which is what makes this un-forgeable:
   *  the caller cannot talk frizz into adopting an arbitrary uuid, only a transcript the server can
   *  see for itself in this project's own log directory. */
  async function promoteExternalSession(slug: string, sessionId: string): Promise<boolean> {
    if (slug !== sessionId) return false
    if (ctx.storage.getSession(slug)) return false
    if (!ctx.tailer.foreignIds().includes(slug)) return false
    // …and free to take over: its turn is finished, or nothing holds it any more (tailer.ts
    // foreignAdoptable). Being on the board is not enough, because an old session the board lists can be
    // a terminal waiting on a question it asked an hour ago. The refusal THROWS, before anything is written
    // or sent, so the sender reads why instead of the ownership guard's "This thread was replaced", and the
    // composer gets the words back.
    const adoptable = ctx.tailer.foreignAdoptable
      ? ctx.tailer.foreignAdoptable(slug)
      : ctx.tailer.foreignReadable
        ? ctx.tailer.foreignReadable(slug)
        : ctx.tailer.get(slug)?.turn === "idle"
    if (!adoptable) throw new Error("That session is still running in its terminal")
    const tele = ctx.tailer.get(slug)
    await ctx.dispatcher.adoptSession({
      sessionId: slug,
      backend: ctx.tailer.foreignBackend?.(slug) ?? "claude",
      // The session's own name (Claude's ai-title) when it has one. Codex writes no title record, so
      // that row keeps the short-id name the band showed — the same string, not a second guess.
      ...(tele?.aiTitle ? { title: tele.aiTitle.slice(0, 200) } : {}),
    })
    return true
  }

  function currentOwnedSession(slug: string, sessionId: string) {
    const row = ctx.storage.getSession(slug)
    if (!row || row.session_id !== sessionId) {
      throw new Error("This thread was replaced; refresh before acting on its current session")
    }
    return row
  }

  // The title a thread is known by on its board — what a `<thread-message>` names its sender with, and
  // what a steer's receipt names its target with.
  function threadTitleOf(row: SessionRow): string {
    const shown = resolveSessionTitle(row, ctx.tailer.get(row.slug))
    return shown.aiTitle || shown.title || row.slug
  }

  // CHILD THREADS: a permission change on a parent reaches the children on its own harness (a mode does
  // not map across harnesses — see spawnChild). Each child's intent is persisted, which every later start
  // of its worker reads. Applying it to a LIVE worker follows the parent's own two paths: a Codex child is
  // retuned in place (the running turn keeps its policy; the next one takes the new one), and a Claude
  // child's daemon is retired so its next turn starts under the new flag — but only while it is idle with
  // nothing in flight, by the same verdict hibernation uses, because retiring a working child would kill
  // its turn, its sub-agents and its shells. A Claude child that is mid-work keeps its old mode until its
  // worker next starts (a restart, or hibernation once it rests).
  function cascadePermissionToChildren(parentSlug: string, kind: "claude" | "codex", mode: PermissionMode): void {
    const nowMs = Date.now()
    const daemons = new Map(liveBrokerRecords(ctx.project.stateDir).map((r) => [r.sessionId, r.createdAt]))
    for (const child of ctx.storage.allSessions()) {
      if (child.parent_slug !== parentSlug || child.state === "archived" || child.archived === 1) continue
      if ((child.backend ?? "claude") !== kind) continue
      ctx.storage.setPermissionMode(child.slug, mode)
      if (kind === "codex") {
        const bridge = ctx.codexAppServer
        if (bridge && bridge.binding(child.slug, child.session_id)) {
          void bridge.setSandbox({ threadSlug: child.slug, sessionId: child.session_id, sandbox: codexSandbox(mode) as CodexSandboxMode }).catch(() => {})
        }
        continue
      }
      const startedAt = daemons.get(child.session_id)
      if (startedAt === undefined) continue
      const verdict = hibernationVerdict({
        slug: child.slug,
        sessionId: child.session_id,
        row: child,
        telemetry: ctx.tailer.get(child.slug),
        pendingInteractions: ctx.storage.interactions.listPending({ projectId: ctx.project.id, threadSlug: child.slug, sessionId: child.session_id }).length,
        daemonStartedAtMs: Date.parse(String(startedAt)),
        runtimeHold: () => claudeLiveWorkHold(ctx.claudeBroker?.liveWork(child.slug, child.session_id)),
      }, { nowMs, idleMs: 0, minDaemonAgeMs: 0 })
      if (verdict.hibernate) ctx.claudeBroker?.retireDaemon({ threadSlug: child.slug, sessionId: child.session_id })
    }
    ctx.board.refresh()
  }

  /** The thread carrying `row`'s work now. A thread another one TOOK OVER (`frizzctl takeover`) is Done,
   *  and a message to it (from a thread it spawned, or one it was waiting on) would reopen it and run its
   *  stuck harness beside the thread doing its work, so the message goes to the thread that took it over,
   *  along a chain of takeovers while each link is still Done. The reply names that thread, so the sender
   *  learns where the work went. The human reopening it from the board is a different act. */
  function continuationOf(row: SessionRow, storage: Pick<Storage, "threadContinuations" | "getSession"> = ctx.storage): SessionRow {
    const seen = new Set([row.slug])
    let current = row
    while (current.state === "archived" || current.archived === 1) {
      const into = storage.threadContinuations(current.slug).into[0]
      const next = into && !seen.has(into.slug) ? storage.getSession(into.slug) : undefined
      if (!next) break
      seen.add(next.slug)
      current = next
    }
    return current
  }

  // THE RECEIVING HALF OF `frizzctl steer`: one `<thread-message>` into a thread of THIS project. The
  // sender is the caller's to have verified — this project's own `steerThread` for a sender here, the
  // sending project's for one elsewhere, which reaches this through `ctx.threadInbox` below.
  // The Done threads such a message reopened, until their next rest (refileDoneAfterPeerReply).
  const reopenedByPeer = new Set<string>()
  async function receiveThreadMessage(sent: Parameters<ThreadInbox>[0]): Promise<SteerThreadResult> {
    const named = threadNamed(ctx.storage, sent.to)
    if (!named) throw new RpcRefusal(`no thread \`${sent.to}\` in this project`)
    const target = continuationOf(named)
    // WHAT A CHILD HAS JUST FINISHED GOES TO ITS PARENT FIRST: this message moves it on, and its answer to a
    // sibling is not a handoff (scheduler.ts SOURCE 17). Not for a role change, which asks for the sign-off again.
    if (target.parent_slug && !sent.roleChange && ctx.scheduler?.handOffChildRest) {
      try {
        ctx.tailer.tick()
      } catch {
        // the tailer reports its own tick failures; what it already folded is still handed over
      }
      ctx.board.refresh()
      await ctx.scheduler.handOffChildRest(target.slug)
    }
    const delivery: SteerThreadResult["delivery"] =
      target.state === "archived" || target.archived === 1 ? "reopened"
      : ctx.tailer.get(target.slug)?.turn === "in-flight" ? "running"
      : "resting"
    // A MESSAGE FROM A TIGHTER THREAD SAYS SO. `frizzctl steer` runs unasked in every mode, so a thread
    // the human narrowed can put its words into one that asks nobody, and the receiver cannot tell: the
    // envelope names a colleague. Same harness only, because the modes do not compare across harnesses
    // (dispatch.ts PERMISSION_LATITUDE), so a Claude thread instructing a Codex one is not marked.
    const receiver = threadPermissionOf(target)
    const tighter = sent.sender?.permissionMode && receiver.permissionMode && sent.sender.backend === receiver.backend
      && permissionIsTighter(sent.sender.permissionMode, receiver.permissionMode)
      ? { sender: sent.sender.permissionMode, receiver: receiver.permissionMode }
      : undefined
    const id = randomUUID()
    const fromParent = !sent.from.project && target.parent_slug === sent.from.slug
    const parentWork = fromParent && !sent.roleChange
    const message = formatThreadMessage(sent.from, sent.message, { tighter, ask: sent.ask, inboxId: id, roleChange: sent.roleChange, fromParent })
    const label = sent.ask ? `${sent.ask.kind} ${sent.ask.id}: ` : ""
    const preview = tighter ? "Sender has tighter permissions; open for details" : deliverableInputText(sent.message).trim().replace(/\s+/g, " ").slice(0, 120)
    const peer = { id, sender: [sent.from.project, sent.from.slug].filter(Boolean).join("/"), preview: label + preview }
    // BEHIND A USAGE LIMIT (scheduler.ts THE WALL HOLD): queued to ride the thread's recovery instead of
    // restarting it into another refusal. Its inbox keeps it now, accepted, as a delivery would: the server
    // holds it durably and sends it, under this inbox id.
    const deliverable = deliverableInputText(message)
    const held = delivery === "resting"
      ? ctx.scheduler?.holdThreadMessage?.({ slug: target.slug, sessionId: target.session_id, id, message: deliverable, sender: peer.sender, ...(parentWork ? { fromParent: true } : {}) })
      : undefined
    if (held) {
      recordInboxMessage(ctx.storage, target, { ...peer, message: deliverable, receivedAt: Date.now() })
      finishInboxDelivery(ctx.storage, target, id, true)
      ctx.storage.recordThreadSteerReply({ slug: target.slug, fromProject: sent.from.project ?? projectSlugOf(ctx.project.id), fromSlug: sent.from.slug, atMs: Date.now() })
      return { slug: target.slug, title: threadTitleOf(target), delivery: "held" }
    }
    // Marked before the send, whose reply can rest before the send returns (refileDoneAfterPeerReply).
    if (delivery === "reopened") reopenedByPeer.add(target.slug)
    try {
      await deliverFollowUp({ slug: target.slug, sessionId: target.session_id, message }, { peer, ...(parentWork ? { fromParent: true } : {}) })
    } catch (err) {
      reopenedByPeer.delete(target.slug)
      finishInboxDelivery(ctx.storage, target, id, false)
      throw err
    }
    finishInboxDelivery(ctx.storage, target, id, true)
    // A REPLY ENDS THE WAIT ON IT: if the receiver steered the sender earlier, a `threads:` park naming the
    // sender is over (child-threads.ts awaitedThreads), and this message is the wake. Recorded after the
    // delivery, so a message that never reached the receiver ends nothing.
    ctx.storage.recordThreadSteerReply({ slug: target.slug, fromProject: sent.from.project ?? projectSlugOf(ctx.project.id), fromSlug: sent.from.slug, atMs: Date.now() })
    return { slug: target.slug, title: threadTitleOf(target), delivery }
  }
  ctx.threadInbox = receiveThreadMessage

  /** What a thread runs as: its harness, and the mode it is in or about to be in (a change the operator
   *  made mid-turn is `permission_pending` until the worker takes it). */
  function threadPermissionOf(row: { backend?: string | null; permission_mode?: string | null; permission_pending?: string | null }): ThreadPermission {
    const mode = PermissionMode.safeParse(row.permission_pending ?? row.permission_mode)
    return { backend: (row.backend ?? "claude") as ThreadPermission["backend"], ...(mode.success ? { permissionMode: mode.data } : {}) }
  }

  /** Which backend a prefixed model slug names (`antigravity:`, `opencode:`, `acp:`), if any. */
  function prefixedBackendOf(model: string | null | undefined): Backend | undefined {
    if (isAntigravityModel(model)) return "antigravity"
    if (isOpencodeModel(model)) return "opencode"
    if (typeof model === "string" && model.startsWith(ACP_MODEL_PREFIX)) return "acp"
    return undefined
  }

  /** Normalize backend + model for a worker-initiated spawn (`spawnThread` / `spawnChild`). Infers
   *  `antigravity`, `opencode`, or `acp` from a prefixed model slug when `backend` is omitted, refuses
   *  contradictory backend/model pairings, and normalizes bare model ids to their canonical slug. */
  function resolveSpawnTarget(input: { backend?: Backend; model?: string; effort?: string }): { backend: Backend; dispatchBackend?: Backend; model?: string } {
    const prefixed = prefixedBackendOf(input.model)
    if (input.backend && prefixed && input.backend !== prefixed) {
      throw new RpcRefusal(`model \`${input.model}\` is a \`${prefixed}\` model slug and cannot be used with backend \`${input.backend}\`. Pass \`--backend ${prefixed}\` (or omit \`--backend\`)`)
    }
    const inferred = !input.backend ? prefixed : undefined
    const backend: Backend = input.backend ?? inferred ?? "claude"
    const dispatchBackend = input.backend ?? inferred
    if (backend === "antigravity") {
      const raw = input.model?.trim()
      const model = raw ? (isAntigravityModel(raw) ? raw : antigravityModelSlug(raw)) : ANTIGRAVITY_MODEL_PREFIX
      return { backend, dispatchBackend: "antigravity", model }
    }
    if (backend === "opencode") {
      const raw = input.model?.trim()
      let model = raw ? (isOpencodeModel(raw) ? raw : `${OPENCODE_MODEL_PREFIX}${raw}`) : OPENCODE_MODEL_PREFIX
      if (model !== OPENCODE_MODEL_PREFIX) {
        const ref = opencodeModelRef(model)
        if (!ref) {
          throw new RpcRefusal(`OpenCode model \`${raw}\` must be \`<provider>/<id>\` (or \`opencode:\` for the default). Run \`frizzctl models opencode\` to list available models`)
        }
        if (input.effort) {
          if (ref.variant && ref.variant !== input.effort) {
            throw new RpcRefusal(`OpenCode model \`${model}\` already specifies variant \`${ref.variant}\`, which disagrees with \`--effort ${input.effort}\`. Give one`)
          }
          if (!ref.variant) model = `${model}#${input.effort}`
        }
      }
      return { backend, dispatchBackend: "opencode", model }
    }
    if (backend === "acp") {
      const raw = input.model?.trim()
      const model = raw ? (raw.startsWith(ACP_MODEL_PREFIX) ? raw : `${ACP_MODEL_PREFIX}${raw}`) : ""
      if (!acpAgentIdFromModel(model)) {
        const installed = listAcpAgents(ctx.getSettings().acpAgents).filter((a) => a.bin).map((a) => `\`${a.id}\``)
        const hint = installed.length ? ` Installed agents: ${installed.join(", ")}.` : ""
        throw new RpcRefusal(`an ACP spawn needs an agent id (\`acp:<agent>\` or \`acp:<agent>@<model>\`).${hint} Run \`frizzctl models acp\` to list agents`)
      }
      return { backend, dispatchBackend: "acp", model }
    }
    return { backend, dispatchBackend, model: input.model }
  }

  /** Validate a spawned model/effort against the live backend catalogue before starting a thread, so a
   *  mistyped model id, uninstalled ACP agent, or unsupported effort fails with exit 2 and names what
   *  this machine actually offers. */
  async function validateSpawnTarget(backend: Backend, model: string | undefined, effort: string | undefined): Promise<void> {
    if (backend === "antigravity") {
      if (!ctx.antigravityBridge) return
      const catalogue = await ctx.antigravityBridge.models(ctx.project.dir)
      if (!catalogue.available) {
        throw new RpcRefusal(catalogue.error ?? "Antigravity is not installed on this machine (`agy` is not on PATH)")
      }
      if (catalogue.error && catalogue.models.length === 0) {
        throw new RpcRefusal(catalogue.error)
      }
      const modelId = antigravityModelId(model)
      if (!modelId || catalogue.models.length === 0) return
      const entry = catalogue.models.find((m) => m.id === modelId)
      if (!entry) {
        const available = catalogue.models.map((m) => (m.efforts.length ? `\`${m.id}\` (${m.efforts.join("/")})` : `\`${m.id}\``)).join(", ")
        throw new RpcRefusal(`Antigravity does not offer model \`${modelId}\` on this account. Available models: ${available}. Run \`frizzctl models antigravity\` for details`)
      }
      if (effort && entry.efforts.length > 0 && !entry.efforts.includes(effort)) {
        const def = entry.defaultEffort ? ` (default: ${entry.defaultEffort})` : ""
        throw new RpcRefusal(`Antigravity model \`${modelId}\` does not accept effort \`${effort}\`. Supported efforts: ${entry.efforts.join(", ")}${def}`)
      }
      return
    }
    if (backend === "acp") {
      const agentId = acpAgentIdFromModel(model)
      if (!agentId) return
      const custom = ctx.getSettings().acpAgents
      const spec = resolveAcpAgent(agentId, custom)
      if (!spec) {
        const known = listAcpAgents(custom).map((a) => `\`${a.id}\`${a.bin ? " (installed)" : ""}`).join(", ")
        throw new RpcRefusal(`unknown ACP agent \`${agentId}\`. Known agents: ${known}. Run \`frizzctl models acp\` to see what is installed`)
      }
      if (!spec.bin) {
        const installed = listAcpAgents(custom).filter((a) => a.bin).map((a) => `\`${a.id}\``)
        const others = installed.length ? ` Installed ACP agents: ${installed.join(", ")}.` : ""
        throw new RpcRefusal(`ACP agent "${spec.label}" is not installed (\`${spec.command}\` is not on PATH).${others} Run \`frizzctl models acp\` to see what is installed`)
      }
      const modelId = acpModelIdFromModel(model)
      if (modelId && ctx.acpBridge) {
        const catalogue = await ctx.acpBridge.agentModels(agentId, ctx.project.dir)
        if (catalogue.models.length > 0 && !catalogue.models.some((m) => m.id === modelId)) {
          const available = catalogue.models.slice(0, 12).map((m) => `\`${m.id}\``).join(", ")
          const more = catalogue.models.length > 12 ? ` (+${catalogue.models.length - 12} more)` : ""
          throw new RpcRefusal(`ACP agent \`${agentId}\` does not advertise model \`${modelId}\`. Available models: ${available}${more}. Run \`frizzctl models acp:${agentId}\` for the full list`)
        }
      }
      return
    }
    if (backend === "opencode") {
      if (!ctx.opencodeBridge) return
      const catalogue = await ctx.opencodeBridge.models(ctx.project.dir)
      if (!catalogue.available) {
        throw new RpcRefusal(catalogue.error ?? "OpenCode is not installed on this machine (or is below the native minimum version)")
      }
      if (catalogue.error && catalogue.models.length === 0) {
        throw new RpcRefusal(catalogue.error)
      }
      const ref = opencodeModelRef(model)
      if (!ref || catalogue.models.length === 0) return
      const entry = catalogue.models.find((m) => m.providerID === ref.providerID && m.id === ref.id)
      if (!entry) {
        const sample = catalogue.models.slice(0, 10).map((m) => `\`${m.providerID}/${m.id}\``).join(", ")
        const more = catalogue.models.length > 10 ? ` (+${catalogue.models.length - 10} more)` : ""
        throw new RpcRefusal(`OpenCode does not offer model \`${ref.providerID}/${ref.id}\`. Available: ${sample}${more}. Run \`frizzctl models opencode\` for the full list`)
      }
      if (ref.variant && entry.variants.length > 0 && !entry.variants.includes(ref.variant)) {
        throw new RpcRefusal(`OpenCode model \`${ref.providerID}/${ref.id}\` does not accept variant \`${ref.variant}\`. Supported variants: ${entry.variants.join(", ")}`)
      }
    }
  }

  // A project launch prefix may supply a different account. As with the sign-in
  // preflight, the local account says nothing about that worker.
  function quotaRefusal(backend: Backend, model?: string, account?: ThreadAccount) {
    if (hasLaunchPrefix(ctx.getSettings(), backend)) return
    return spawnQuotaRefusal(ctx.spawnQuota, backend, model, undefined, account)
  }

  /** The account `--account` names, or a refusal a worker can act on. dispatch.ts startingAccount has the rule
   *  for a thread nobody named one for; this is only the lookup, made early enough to read its quota. */
  async function spawnAccount(backend: Backend, named: string | undefined): Promise<ThreadAccount | undefined> {
    if (!named) return undefined
    if (backend !== "claude") throw new RpcRefusal("only a Claude thread can be started on a named account")
    if (!ctx.accountHelper?.threadAccount) throw new RpcRefusal("no account helper is configured on this machine")
    try {
      return await ctx.accountHelper.threadAccount(named)
    } catch (error) {
      throw new RpcRefusal(error instanceof Error ? error.message : String(error))
    }
  }

  /** Who wrote the prompt a new thread opens on: the human, or a thread that asked for it. */
  type PromptAuthor = "human" | { thread: ThreadMessageSender; child?: true }

  // THE ONE DOOR TO THE DISPATCHER, so no thread starts without saying who wrote its prompt. Another
  // thread's prompt carries the footer that names it: how the new thread steers back, and how every
  // reader of the transcript knows a person did not write it (shared promptSpawner). A fork asked for with
  // `frizzctl manage fork` went through the human's own route until 2026-12-22 and named nobody.
  function startThread(author: PromptAuthor, input: DispatchInput, opts?: DispatchOptions): Promise<{ slug: string; sessionId: string }> {
    const footer = author === "human" ? "" : author.child ? childThreadFooter(author.thread) : spawnedThreadFooter(author.thread)
    return ctx.dispatcher.dispatch(footer ? { ...input, prompt: input.prompt + footer } : input, opts)
  }

  // THE RECEIVING HALF OF `frizzctl spawn-thread`: this project's own dispatch, for a worker in this
  // project or another one. Audited HERE as a `dispatch` naming the spawner, because this is the board
  // the thread lands on, and so the log a reader of this project checks first. The new thread starts no
  // looser than the thread that asked for it (dispatch.ts spawnedThreadPermission).
  function spawnForThread({ from, input, spawner, pin }: Parameters<ThreadSpawner>[0]): Promise<{ slug: string; sessionId: string }> {
    const inferred = prefixedBackendOf(input.model)
    const resolvedBackend = input.backend ?? inferred ?? "claude"
    const permissionMode = spawnedThreadPermission(resolvedBackend, spawner, ctx.getSettings())
    return audit(
      "dispatch",
      {
        project: thisProject,
        detail: {
          prompt: textDigest(input.prompt), backend: resolvedBackend, model: input.model ?? null, effort: input.effort ?? null,
          spawnedBy: { thread: from.slug, ...(from.project ? { project: from.project } : {}) },
          permissionMode,
          ...(pin ? { pin: true } : {}),
        },
      },
      async () => {
        const account = await spawnAccount(resolvedBackend, input.account)
        const refusal = await quotaRefusal(resolvedBackend, input.model ?? ctx.getSettings().model, account)
        if (refusal) throw new RpcRefusal(refusal)
        const made = await startThread({ thread: from }, input, { backend: input.backend ?? inferred, permissionMode })
        if (pin) {
          ctx.storage.setPinnedAt(made.slug, new Date().toISOString())
          ctx.board.refresh()
        }
        return made
      },
      (result) => ({ thread: result.slug, detail: { sessionId: result.sessionId } }),
    )
  }
  ctx.threadSpawner = spawnForThread

  // FORK A THREAD (2026-12-04): a new thread whose Claude session starts as a copy of this one's
  // conversation, cut after its latest finished turn — a turn still running is not copied, as an aside
  // does not read one. The original is not touched: not its session, its transcript or its registrations.
  // The fork runs on the same harness in the same checkout, in the mode the original is in now (as a child
  // on the same harness does), on the model and effort picked for it or else the original's.
  // `author` is who wrote the fork's first message: the human's Send menu, or a thread's `frizzctl manage fork`.
  function forkThreadFrom(author: PromptAuthor, input: ForkThreadInput): Promise<ForkThreadResult> {
    return audit("forkThread", {
      project: thisProject,
      thread: input.slug,
      detail: { prompt: textDigest(input.prompt), model: input.model ?? null, effort: input.effort ?? null },
    }, async (): Promise<ForkThreadResult> => {
      const source = ctx.storage.getSession(input.slug)
      if (!source) throw new RpcRefusal(`no thread ${input.slug} in this project`)
      if ((source.backend ?? "claude") !== "claude") throw new RpcRefusal("only a Claude thread can be forked for now")
      const transcriptId = source.transcript_id ?? source.session_id
      const end = claudeLastTurnEnd(ctx.project, transcriptId)
      if (!end) throw new RpcRefusal("there's nothing to fork until the thread's first turn finishes")
      const mode = PermissionMode.safeParse(source.permission_pending ?? source.permission_mode)
      const { slug: _slug, ...rest } = input
      // ITS OWN NAME FROM THE START: the copied session keeps writing the ORIGINAL's ai-title records
      // (measured 2026-12-04), and an unlocked dispatch title yields to the ai-title (resolveSessionTitle),
      // so the fork read exactly like its original for good. Recorded as the thread's agent title, it
      // outranks that inherited ai-title, while the worker's `frizzctl title` and a human rename still
      // replace it.
      // A name two forks started at once could both pick is held until the first one's row has it.
      const title = input.title ?? forkTitle(threadTitleOf(source), [...ctx.storage.allSessions().map(threadTitleOf), ...forkTitlesInFlight])
      forkTitlesInFlight.add(title)
      try {
        const made = await startThread(
          author,
          {
            ...rest,
            title,
            ...(input.model ?? source.model ? { model: input.model ?? source.model ?? undefined } : {}),
            ...(input.effort ?? source.effort ? { effort: (input.effort ?? source.effort ?? undefined) as ForkThreadInput["effort"] } : {}),
          },
          {
            backend: "claude",
            ...(mode.success ? { permissionMode: mode.data } : {}),
            fork: { fromSlug: source.slug, fromSessionId: transcriptId, at: end.uuid, atRest: end.rest, cutAt: end.at, orientation: forkOrientation({ slug: source.slug, title: threadTitleOf(source) }) },
          },
        )
        if (keepsSignOffFile(source)) {
          carrySignOff(ctx.storage, ctx.project.dir, { from: source.slug, to: made, untilMs: Date.parse(end.at), words: signOffProse })
        }
        if (ctx.storage.setAgentTitle(made.slug, title)) ctx.board.refresh()
        return { slug: made.slug, sessionId: made.sessionId }
      } finally {
        forkTitlesInFlight.delete(title)
      }
    }, (result: ForkThreadResult) => ({ detail: { forked: result.slug } }))
  }

  type OpenProject = ReturnType<NonNullable<AppContext["activeTenants"]>>[number]
  const projectSlugOf = (id: string) => findById(id)?.slug ?? id
  /** `frizzctl threads` names a project as the board does: from the registry, which a rename in place changes. */
  const projectRef = (project: { id: string; name: string }) => {
    const entry = findById(project.id)
    return { slug: entry?.slug ?? project.id, id: project.id, name: entry ? registryDisplayName(entry) : project.name }
  }
  const otherOpenProjects = (): OpenProject[] => (ctx.activeTenants?.() ?? []).filter((open) => open.project.id !== ctx.project.id)

  /**
   * The project a worker's `--project` names, for a steer or a spawn: `undefined` for THIS project, else
   * that project's entry among the open ones. By URL slug or registry id. Throws, with the fix in the
   * message, when no project has that name or when it is registered but not open; `unreachable` says
   * what that costs the caller.
   *
   * Only projects this process has OPEN can be reached, because delivery needs that project's live
   * board and runtimes. Every registered project is opened shortly after boot (tenant-prime.ts), so a
   * closed one is a folder that is gone, a project another Frizz serves, or one that would not open.
   */
  function openProjectNamed(project: string, unreachable: string): OpenProject | undefined {
    const entry = findProjectBySegment(project)
    const id = entry?.id ?? project
    if (id === ctx.project.id) return undefined
    const open = otherOpenProjects().find((candidate) => candidate.project.id === id)
    if (open) return open
    if (!entry) {
      const known = listProjects().filter((p) => !p.archived).map((p) => `\`${p.slug}\``)
      throw new RpcRefusal(
        `no project \`${project}\` on this machine. Name it by the slug its board URL shows (\`/project/<slug>/…\`)` +
        (known.length ? `; the projects are ${known.join(", ")}` : ""),
      )
    }
    throw new RpcRefusal(
      `project \`${entry.slug}\` is registered but not open in this Frizz — its folder may be gone, another ` +
      `Frizz may be serving it, or it failed to open — so ${unreachable}`,
    )
  }

  /**
   * The thread `to` names in one project: by its slug, or by its session id. A worker knows a sibling by
   * the session id in its scratch path (`.frizz/threads/<session id>/`) as often as by the slug in its
   * link, and until 2026-11-10 a steer handed one was refused as "no thread" (most of the distinct
   * refusals measured the day before). The slug is tried first, so a thread whose slug happens to read
   * like an id still means itself.
   */
  function threadNamed(storage: Pick<Storage, "getSession" | "allSessions">, to: string): SessionRow | undefined {
    return storage.getSession(to) ?? storage.allSessions().find((row) => row.session_id === to)
  }

  // `frizzctl thread`: THIS project's half of reading one of its threads for a thread on any project
  // (AppContext.threadReader). The board's cached view says where the thread sits and what it holds; the
  // projected transcript, the same one every surface draws for every backend, says what the human last
  // typed and what the thread signed off since. A transcript that cannot be read leaves the board half
  // standing and says so.
  ctx.threadReader = async (wanted) => {
    const row = threadNamed(ctx.storage, wanted)
    const slug = row?.slug ?? wanted
    let { threads } = await ctx.board.snapshot()
    // A thread storage holds and the cached board does not yet show (one `spawn-child` started a moment
    // ago) is read off a board refreshed for it, not refused.
    if (row && !threads.some((t) => t.id === slug)) threads = ctx.board.refresh().threads
    const view = threads.find((t) => t.id === slug)
    if (!view) return undefined
    let messages: readonly TranscriptMessage[] | undefined
    let unavailable: string | undefined
    try {
      await transcriptFoldCaughtUp(ctx.project, ctx.storage, slug, ctx.backendFor)
      // The latest PAGE, projected as every surface draws it (sign-offs marked, rests divided). On a long
      // stretch of wakes it can start after the human's message, or the prompt another thread opened it
      // with: then the whole projection, which the takeover digest reads too, so the stretch has its start.
      const page = readLatestThreadTranscriptPage(ctx.project, ctx.storage, slug, ctx.backendFor)
      messages = page.messages
      if (page.hasEarlier && !stretchStart(messages)) messages = readWholeThreadTranscript(ctx.project, ctx.storage, slug, ctx.backendFor).messages
    } catch (err) {
      unavailable = err instanceof Error ? err.message : String(err)
    }
    const interactions = row && ctx.interactions
      ? ctx.interactions.listPending({ projectId: ctx.project.id, threadSlug: row.slug, sessionId: row.session_id })
      : undefined
    const reading = threadReading(view, projectRef(ctx.project), { nowMs: Date.now(), board: threads, messages, unavailable, interactions })
    if (reading && row?.backend === "antigravity") {
      const hold = ctx.antigravityBridge?.accountSwitchHold(row.slug, row.session_id)
      if (hold) reading.antigravitySwitchHold = hold
    }
    return reading
  }

  /** A duration as a watch's read-back spells it. */
  const watchDuration = (ms: number) => (ms === 0 ? "0s" : formatCommandWatchDuration(ms))

  /** A thread's armed board watches, as `frizzctl watch-board` reads them back. */
  function boardWatchViews(slug: string): BoardWatchView[] {
    return ctx.storage.listBoardWatches(slug, { armedOnly: true }).map((w) => {
      const id = w.board ?? ctx.project.id
      const entry = findById(id)
      const open = id === ctx.project.id ? ctx.project : otherOpenProjects().find((o) => o.project.id === id)?.project
      return {
        id: w.id,
        board: w.all_boards ? { slug: "*", name: "every board" } : { slug: entry?.slug ?? id, name: entry ? registryDisplayName(entry) : open?.name ?? id },
        ...(w.all_boards ? { all: true } : {}),
        settle: watchDuration(w.settle_ms),
        urgentSettle: watchDuration(Math.min(w.urgent_settle_ms ?? BOARD_WATCH_URGENT_SETTLE_DEFAULT_MS, w.settle_ms)),
        events: storedWatchEvents(w.events, BOARD_WATCH_DEFAULT_EVENTS),
        ...(w.label ? { label: w.label } : {}),
        createdAt: new Date(w.created_at).toISOString(),
        expiresAt: new Date(w.expires_at).toISOString(),
      }
    })
  }

  /** What a board watch reads at registration, for its first cursor: one board's threads keyed by bare slug,
   *  or (`"all"`) every open board's keyed `<project id>/<slug>`, exactly as the scheduler's pass keys them. */
  async function boardWatchEntries(board: string | null | "all", watcher: string, events: readonly WatchEventClass[], label: string | null) {
    const opts = { archived: events.includes("archived"), label }
    if (board !== "all") {
      const open = board === null ? undefined : otherOpenProjects().find((o) => o.project.id === board)
      const { threads } = await (open?.board ?? ctx.board).snapshot()
      return boardWatchedViews(threads, open ? undefined : watcher, opts).map((view) => ({ key: view.id, view }))
    }
    const entries: { key: string; view: ThreadView }[] = []
    for (const { project, board: b } of [{ project: ctx.project, board: ctx.board }, ...otherOpenProjects()]) {
      const threads = await b.snapshot().then((snap) => snap.threads, () => [] as ThreadView[])
      for (const view of boardWatchedViews(threads, project.id === ctx.project.id ? watcher : undefined, opts)) entries.push({ key: `${project.id}/${view.id}`, view })
    }
    return entries
  }

  /** A thread's armed thread watches, as `frizzctl watch-thread` reads them back. */
  async function threadWatchViews(slug: string): Promise<ThreadStatusWatchView[]> {
    const rows = ctx.storage.listThreadStatusWatches(slug, { armedOnly: true })
    const titles = new Map<string, string>()
    const boards = new Map<string, readonly ThreadView[] | undefined>()
    const out: ThreadStatusWatchView[] = []
    for (const w of rows) {
      const id = w.target_project ?? ctx.project.id
      const own = id === ctx.project.id
      const open = own ? undefined : otherOpenProjects().find((o) => o.project.id === id)
      if (!boards.has(id)) boards.set(id, await (own ? ctx.board : open?.board)?.snapshot().then((snap) => snap.threads, () => undefined))
      const view = boards.get(id)?.find((t) => t.id === w.target_slug)
      const titleKey = `${id}/${w.target_slug}`
      if (view && !titles.has(titleKey)) titles.set(titleKey, displayTitle(view))
      const entry = findById(id)
      out.push({
        id: w.id,
        target: {
          slug: w.target_slug,
          title: titles.get(titleKey) ?? w.target_slug,
          project: { slug: entry?.slug ?? id, name: entry ? registryDisplayName(entry) : (own ? ctx.project.name : open?.project.name ?? id) },
          own,
        },
        events: storedWatchEvents(w.events, THREAD_WATCH_DEFAULT_EVENTS),
        settle: watchDuration(w.settle_ms),
        once: w.once === 1,
        createdAt: new Date(w.created_at).toISOString(),
        expiresAt: new Date(w.expires_at).toISOString(),
      })
    }
    return out
  }

  /** A watch's `--on`, read and refused with the fix when it names something else. */
  function watchEventsAsked(raw: string | undefined, fallback: readonly WatchEventClass[]): WatchEventClass[] {
    if (raw === undefined) return [...fallback]
    const parsed = parseWatchEvents(raw)
    if ("error" in parsed) throw new RpcRefusal(`\`--on ${raw}\` ${parsed.error}`)
    return parsed.events
  }

  /** A `--settle`-like duration: undefined ⇒ `fallback`; `0` in any spelling ⇒ 0. Refused with the fix otherwise. */
  function watchSettleAsked(raw: string | undefined, fallback: number, flag: string): number {
    const value = raw?.trim()
    if (value === undefined) return fallback
    if (/^0+[a-z]*$/i.test(value)) return 0
    const ms = parseAwaitingDurationRaw(value)
    if (ms === null) throw new RpcRefusal(`\`${flag} ${raw}\` is not a duration — give one like \`30s\` or \`10m\`, or \`0\` to report at once`)
    return ms
  }

  /** Every board a name search reads: this project's first, then each other one this process has open. */
  const searchableBoards = () => readBoards([{ project: ctx.project, board: ctx.board }, ...otherOpenProjects()])

  /** The threads of each of `sources`, from the boards' cached snapshots. A board that has stopped (its
   *  project closing) is skipped. */
  async function readBoards(sources: Pick<OpenProject, "project" | "board">[]): Promise<{ project: { slug: string; id: string; name: string }; threads: ThreadView[] }[]> {
    const read = await Promise.all(sources.map(async ({ project, board }) => {
      const threads = await board.snapshot().then((snap) => snap.threads, () => undefined)
      return threads ? { project: projectRef(project), threads } : undefined
    }))
    return read.filter((b) => b !== undefined)
  }

  /** The projects a palette search reads: this one, or with `elsewhere` every other one open here. */
  const searchedProjects = (elsewhere: boolean | undefined): Pick<OpenProject, "project" | "board" | "tailer">[] =>
    elsewhere ? otherOpenProjects() : [{ project: ctx.project, board: ctx.board, tailer: ctx.tailer }]

  /** A transcript search's hits across `open`, best first, each with its project and the title its board shows
   *  it under. A hit is dropped when its board has stopped or no longer has the thread (transcriptHitTitles). */
  async function titledHits(open: readonly Pick<OpenProject, "project" | "board" | "tailer">[], hits: readonly MessageHit[]) {
    const groups = await Promise.all(open.map(async ({ project, board, tailer }) => {
      const own = hits.filter((hit) => hit.projectId === project.id)
      const titled = await transcriptHitTitles(board, own, tailer && sessionHistoryOf(tailer)).catch(() => [])
      return titled.map((found) => ({ ...found, project }))
    }))
    const rank = new Map(hits.map((hit, index) => [hit, index]))
    return groups.flat().sort((a, b) => rank.get(a.hit)! - rank.get(b.hit)!)
  }

  /** Where locateThread found a thread: the open project holding it (undefined for THIS one), that
   *  project's storage and URL slug, and the thread's row. */
  interface FoundThread { open: OpenProject | undefined; storage: Storage; project: string; row: SessionRow }

  /**
   * THE THREAD A `frizzctl` COMMAND NAMES. ONE resolution for every command that takes another thread:
   * `thread`, `steer`, `ask-thread`, `watch-thread`, `takeover`, `label --thread`, and every action of
   * `controlThread` (archive, pin, rename, snooze, goal --thread, answer, manage). `to` is a slug or a
   * session id (threadNamed); the command line has already taken it out of whatever link it was handed
   * (frizz-tools.mjs threadRef). `project` is a `--project`, or the `/project/<slug>/` of that link.
   *
   *   · `project` named: that project and only that one (openProjectNamed).
   *   · none: this project first — so a slug that is ALSO taken elsewhere still means the thread beside
   *     the caller — then every other open project. A slug only one of them has is that thread; one
   *     several have is refused rather than guessed.
   *
   * Refused, with the fix in the message, when nothing holds it; `outcome` says what the refusal left
   * undone ("nothing was sent").
   *
   * Until 2026-12-17 the commands found their thread four ways. Three of them read storage and agreed,
   * but `frizzctl thread` and `threads --find` read the board through its sidebar's band predicate, which
   * draws no row for a child thread, so a child was "no thread" to them by the very slug `spawn-child` had
   * printed, while `manage stop` reached it. thread-resolution.test.ts drives every command that takes a
   * thread through this, by every spelling a worker holds.
   */
  async function locateThread(to: string, project: string | undefined, outcome?: string): Promise<FoundThread> {
    const so = outcome ? `, so ${outcome}` : ""
    const answering = (open: OpenProject): Storage => {
      if (!open.storage) throw new RpcRefusal(`project \`${projectSlugOf(open.project.id)}\` is open in Frizz but not answering yet; retry in a moment`)
      return open.storage
    }
    const here = (row: SessionRow): FoundThread => ({ open: undefined, storage: ctx.storage, project: projectSlugOf(ctx.project.id), row })
    const there = (open: OpenProject, row: SessionRow): FoundThread => ({ open, storage: answering(open), project: projectSlugOf(open.project.id), row })
    if (project) {
      const open = openProjectNamed(project, `none of its threads can be reached from here${so}`)
      const row = threadNamed(open ? answering(open) : ctx.storage, to)
      if (row) return open ? there(open, row) : here(row)
      await refuseName(to, so)
      throw new RpcRefusal(open
        ? `no thread \`${to}\` in project \`${projectSlugOf(open.project.id)}\`${so}. Pass the slug exactly as a thread link names it (\`/thread/<slug>\`)`
        : `no thread \`${to}\` in this project (\`${project}\`)${so}`)
    }
    const own = threadNamed(ctx.storage, to)
    if (own) return here(own)
    const holders = otherOpenProjects().flatMap((open) => {
      const row = open.storage ? threadNamed(open.storage, to) : undefined
      return row ? [there(open, row)] : []
    })
    if (holders.length === 1) return holders[0]!
    if (holders.length > 1) {
      throw new RpcRefusal(
        `no thread \`${to}\` in this project, and ${holders.length} other projects have one ` +
        `(${holders.map((h) => `\`${h.project}\``).join(", ")})${so}. Pass \`--project <slug>\` to say which`,
      )
    }
    await refuseName(to, so)
    throw new RpcRefusal(
      `no thread \`${to}\` in this project or any other open one${so}. Pass the slug or session id exactly as a ` +
      "thread link names it (`/thread/<slug>`), or the thread's full link, which names its project too",
    )
  }

  /** locateThread, for an act that stays on this board (`takeover`, `adopt`, `promote`). A link naming a
   *  project names THAT project's thread: another project's, under a slug this one also has, must not be
   *  mistaken for this one's namesake. `because` ends the refusal. */
  async function ownProjectThread(to: string, project: string | undefined, outcome: string, because: string): Promise<SessionRow> {
    if (project && (findProjectBySegment(project)?.id ?? project) !== ctx.project.id) {
      throw new RpcRefusal(`that link names a thread of project \`${project}\`, ${because}`)
    }
    const at = await locateThread(to, project, outcome)
    if (at.open) throw new RpcRefusal(`«${threadTitleOf(at.row)}» (\`${at.row.slug}\`) is a thread of project \`${at.project}\`, ${because}`)
    return at.row
  }

  // ---- WHOSE CHILD A THREAD IS (`frizzctl adopt`, `frizzctl promote`) ---------------------------------
  // Only the parent link moves (storage.changeParent). The board, the queue, the handoffs and the question
  // rules all read it, so the thread's place and its reader change with it; everything it registered is on
  // its own row and stays.

  /** Why the human should have a say before another thread takes this one: it is one THEY are working with.
   *  Their pin, a word or an answer of theirs in the last day, or a handoff of its waiting for them on a
   *  thread they have typed to. Undefined for a thread only other threads have ever spoken to. */
  function humanIsUsing(row: SessionRow): string | undefined {
    if (row.pinned_at) return "the human pinned it"
    const tele = ctx.tailer.get(row.slug)
    const typedAt = tele?.restFromAt && !tele.restFromSpawner ? Date.parse(tele.restFromAt) : Number.NaN
    const lastAt = Math.max(Number.isFinite(typedAt) ? typedAt : 0, questionSettledByHumanAt(ctx.storage.listThreadQuestions(row.slug)) ?? 0)
    const agoMs = Date.now() - lastAt
    if (lastAt > 0 && agoMs < HUMAN_USING_THREAD_MS) return `the human last wrote to it ${formatCommandWatchDuration(agoMs)} ago`
    const queued = ctx.board.refresh().threads.some((t) => t.id === row.slug && t.needsYou === true && !t.queuedByChild)
    return queued && Number.isFinite(typedAt) ? "it is in the human's queue with its reply to them" : undefined
  }

  /** Tell a thread that its role changed. The change is already made, so a message that cannot be delivered
   *  is reported to the caller (`untold`) and undoes nothing: a refused fence still names the parent.
   *  `roleChange` is false for the parent of a promoted child, whose own role is what it was. */
  async function tellRole(from: SessionRow, to: string, message: string, roleChange = true): Promise<{ delivery: RoleNoticeDelivery; why?: string }> {
    try {
      const { delivery } = await receiveThreadMessage({ from: { slug: from.slug, title: threadTitleOf(from) }, to, message, sender: threadPermissionOf(from), roleChange })
      return { delivery }
    } catch (err) {
      return { delivery: "untold", why: err instanceof Error ? err.message : String(err) }
    }
  }

  /** A NAME WHERE A SLUG GOES. Workers are told about threads by name ("tell the releaser"), and every
   *  command takes a slug. Handed a name no open project holds as a slug or session id, this says which
   *  threads that name matches and acts on none: a thread picked by its title is a guess at who is meant.
   *  Returns when the name matches nothing, for the caller to refuse in its own words. */
  async function refuseName(to: string, so: string): Promise<void> {
    if (threadNamed(ctx.storage, to) || otherOpenProjects().some((open) => open.storage && threadNamed(open.storage, to))) return
    const { matches } = findBoardThreads(to, await searchableBoards(), { limit: 5 })
    if (!matches.length) return
    const named = matches.map((m) => {
      const where = [m.project.slug === projectSlugOf(ctx.project.id) ? "this project" : `project \`${m.project.slug}\``, m.band, m.parent ? `under «${m.parent.title}»` : ""]
      return `\`${m.slug}\` «${m.title}» (${where.filter(Boolean).join(", ")})`
    })
    throw new RpcRefusal(
      `no thread has the slug \`${to}\`${so}. Threads whose name matches it: ${named.join("; ")}. ` +
      "Pass the slug of the one you mean, with `--project <slug>` for a thread on another project",
    )
  }

  /**
   * Both ends of a message one worker sends another (`steerThread`, `askThread`): the sender, verified here
   * because the call always lands on the sender's own project, and the thread that will RECEIVE it. That is
   * the named thread, or the one that took it over (continuationOf), since the wait is on whoever answers.
   */
  async function addressThread(input: { from: string; to: string; project?: string }, command: "steer" | "ask-thread") {
    const sender = ctx.storage.getSession(input.from)
    if (!sender) throw new RpcRefusal(`the calling thread ${input.from} is not registered in this project`)
    const here = projectSlugOf(ctx.project.id)
    const at = await locateThread(input.to, input.project, "nothing was sent")
    const row = continuationOf(at.row, at.storage)
    if (!at.open) {
      if (input.from === row.slug) {
        throw new RpcRefusal(at.row.slug !== row.slug
          ? `«${threadTitleOf(at.row)}» was taken over by this thread, so its work is already yours and nothing was sent`
          : `That is your own thread. \`frizzctl ${command}\` messages ANOTHER thread; to keep a note for yourself, write it to your scratch directory`)
      }
      return { sender, row, slug: row.slug, own: true, project: { id: ctx.project.id, slug: here }, storage: ctx.storage, inbox: receiveThreadMessage, from: { slug: sender.slug, title: threadTitleOf(sender) } }
    }
    const inbox = at.open.threadInbox
    if (!inbox) throw new RpcRefusal(`project \`${at.project}\` is open in Frizz but not taking messages yet; retry in a moment`)
    return {
      sender, row, slug: row.slug, own: false,
      project: { id: at.open.project.id, slug: at.project }, storage: at.storage, inbox,
      from: { slug: sender.slug, title: threadTitleOf(sender), project: here },
    }
  }

  /** One open project as a question between threads reaches it (thread-asks.ts), or undefined when this
   *  Frizz does not have it open, or it is not taking messages yet. */
  function threadAskProject(id: string): ThreadAskProject | undefined {
    if (id === ctx.project.id) return { id, slug: projectSlugOf(id), storage: ctx.storage, inbox: receiveThreadMessage }
    const open = otherOpenProjects().find((candidate) => candidate.project.id === id)
    return open?.storage && open.threadInbox ? { id, slug: projectSlugOf(id), storage: open.storage, inbox: open.threadInbox } : undefined
  }

  /** The questions a thread owes an answer to, as it reads them back: only those somebody is still waiting
   *  on (thread-asks.ts ThreadAsker). */
  function owedAskViews(slug: string): OwedThreadAskView[] {
    const nowMs = Date.now()
    return ctx.storage.listOwedAsks(slug).flatMap((ask) => {
      const asker = threadAskerOf(threadAskProject(ask.from_project), ask, nowMs)
      if (asker.state !== "live") return []
      return [{
        id: ask.id,
        from: { slug: ask.from_slug, title: threadTitleOf(asker.row), ...(ask.from_project === ctx.project.id ? {} : { project: asker.project.slug }) },
        question: ask.question,
        askedAt: new Date(ask.asked_at).toISOString(),
        ...(ask.deferred_at !== null ? { deferred: true } : {}),
      }]
    })
  }

  /** A thread this one asked something, named for its own lists: the title, and the project when it is another. */
  function askedThreadName(ask: ThreadAskRow): string {
    const project = threadAskProject(ask.project_id)
    const row = project?.storage.getSession(ask.thread_slug)
    const title = row ? threadTitleOf(row) : ask.to_title
    return ask.project_id === ctx.project.id ? `«${title}»` : `«${title}» on ${project?.slug ?? projectSlugOf(ask.project_id)}`
  }

  function buildControlledQuestionAnswer(
    input: ControlQuestionAnswer,
    spec: AskedQuestion,
    resolvedId: string,
    opts: { allowDanger: boolean; callerIsBypass: boolean; callerMode: string },
  ): QuestionAnswer {
    const label = spec.handle ?? resolvedId
    if (spec.secret) {
      throw new RpcRefusal(`question \`${label}\` is a secret request (credentials only the human holds) and cannot be answered by another thread`)
    }
    if (spec.danger) {
      if (!opts.callerIsBypass) {
        throw new RpcRefusal(`question \`${label}\` is marked danger (irreversible) and cannot be answered from \`${opts.callerMode}\` mode; requires \`bypassPermissions\` and \`--danger\``)
      }
      if (!opts.allowDanger) {
        throw new RpcRefusal(`question \`${label}\` is marked danger (irreversible). Re-run with \`--danger\` to confirm answering it`)
      }
    }
    const rawChosen = (input.chosen ?? []).map((c) => c.trim()).filter(Boolean)
    const chosen: string[] = []
    if (rawChosen.length > 0) {
      const options = spec.options ?? []
      if (options.length === 0) {
        throw new RpcRefusal(`question \`${label}\` is free text with no options; pass \`--text\` instead`)
      }
      if (spec.kind !== "multi" && rawChosen.length > 1) {
        throw new RpcRefusal(`question \`${label}\` is single-choice; pick one option, not ${rawChosen.length}`)
      }
      for (const want of rawChosen) {
        const hit = options.find((o) => o.label === want) ?? options.find((o) => o.label.toLowerCase() === want.toLowerCase())
        if (!hit) {
          throw new RpcRefusal(`question \`${label}\` has no option ${JSON.stringify(want)}. Valid options: ${options.map((o) => JSON.stringify(o.label)).join(", ")}`)
        }
        if (!chosen.includes(hit.label)) chosen.push(hit.label)
      }
    }
    const text = input.text?.trim() ? input.text.trim() : undefined
    if (chosen.length === 0 && !text) {
      throw new RpcRefusal(`provide \`--option\` / \`--options\` or \`--text\` to answer question \`${label}\``)
    }
    let followUps: QuestionAnswer[] | undefined
    if (input.followUps && input.followUps.length > 0) {
      const availableFollowUps = (spec.options ?? [])
        .filter((o) => chosen.includes(o.label))
        .flatMap((o) => o.followUps ?? [])
      followUps = input.followUps.map((f) => {
        const want = f.questionId.trim().toLowerCase()
        const match = availableFollowUps.find((cand) => cand.handle?.toLowerCase() === want || cand.question.trim().toLowerCase() === want)
        if (!match) {
          const names = availableFollowUps.map((cand) => `\`${cand.handle ?? cand.question}\``).join(", ")
          throw new RpcRefusal(
            availableFollowUps.length
              ? `no follow-up \`${f.questionId}\` under the chosen option(s) of \`${label}\`. Available follow-ups: ${names}`
              : `the chosen option(s) of \`${label}\` have no follow-up questions`,
          )
        }
        return buildControlledQuestionAnswer(f, match, match.handle ?? match.question, opts)
      })
    }
    return {
      questionId: resolvedId,
      question: spec.question,
      chosen,
      ...(text ? { text } : {}),
      ...(followUps && followUps.length > 0 ? { followUps } : {}),
    }
  }

  // THE FOLLOW-UP DELIVERY, shared by the operator's `followUp` and a worker's `steerThread` (one thread
  // messaging another): both are a message into a thread's next turn, and a second copy of this path
  // would be a second set of runtime branches to keep in step.
  function deliverFollowUp(sent: z.infer<typeof FollowUpInput>, opts: {
    peer?: { id: string; sender: string; preview: string }
    /** Verified by receiveThreadMessage: this child's parent sending it work (not a role change). */
    fromParent?: boolean
    release?: boolean
    questions?: readonly string[]
    todos?: readonly { id: string; done: boolean }[]
  } = {}): Promise<void> {
    // A secret answer's 15 minutes run from here, when the worker is handed its path (rearmSecretsIn).
    rearmSecretsIn(sent.message)
    // A character no provider can be handed (a control code, half of a surrogate pair) is taken out
    // HERE, before the ledger entry opens, and for every runtime. The Claude bridge removes it from the
    // worker's copy regardless; the ledger then has to hold the same words, because a delivery is
    // matched to its transcript record by text wherever no id survives, and a ledger entry that kept
    // the character would draw a second bubble beside the delivered one.
    //
    // EVERY SEND GETS A LEDGER ENTRY, opened before the un-park below. A caller that brought no
    // delivery id (a peer thread's `steerThread`; any follow-up that did not mint one) gets one minted
    // here and marked `silent` (delivery-ledger.ts): it draws no bubble, and a failure keeps nothing,
    // which is how such a send has always rendered. What it does buy is the board's reading of the
    // thread as a message on its way. Without it, a snoozed thread a peer messaged was un-parked as a
    // rest waiting on the human: the un-park's delta read needsYou=true for the ~40ms until the turn was
    // observed, which fired a "needs you" notification and dropped the snooze card before the message
    // landed (scripted broker stack, 2026-10-14). The id is a UUID because the broker hands it to the
    // SDK as the input's uuid, which is what retires the entry when the record lands.
    const silent = !sent.deliveryId
    const input = { ...sent, message: deliverableInputText(sent.message), deliveryId: sent.deliveryId ?? opts.peer?.id ?? randomUUID() }
    return keepFailedFollowUp(input, { ...opts, silent }, async (openWriteAhead) => {
      // Every follow-up crosses a TYPED CONTROL CHANNEL now, never a terminal: a codex row goes to the
      // app-server bridge and a claude row to the session broker, each of which owns its own
      // steer-vs-start decision and reconnects or cold-resumes a dead session itself. Nothing types
      // into a provider TUI any more, so the capture-gated atomic paste-and-key this used to open with
      // — which existed only because Codex's TUI dropped Enter when it followed literal text in the
      // same instant — went with the transport that needed it.
      //
      // A follow-up DISABLES any snooze on this row — see wakeParkedThreadForFollowUp, which owns the
      // rule and the reasoning. Short version: re-parking after the turn you just asked for would hide
      // its own answer from the queue, so the later instruction ("now") wins over the earlier park.
      //
      // The row is bound to the CALLER's session id (origin/main's staleness guard): a stale tab must
      // not deliver a follow-up into a thread that has since been re-dispatched.
      // PROMOTION. Steering an EXTERNAL session — one of the human's own terminals, listed in the
      // rail's External band — is what turns it into a frizz thread (maintainer 2026-08-24). It runs
      // here, inside the follow-up, rather than behind a button of its own: one round trip, so the
      // message and the row it belongs to can never end up on opposite sides of a failure.
      //
      // Below `currentOwnedSession` because that guard is what an ORDINARY follow-up needs and this
      // is the case where it cannot yet pass — there is no row. `promoteExternalSession` returns
      // false for every ordinary send, so the guard still runs first for everything else.
      await promoteExternalSession(input.slug, input.sessionId)
      const row = currentOwnedSession(input.slug, input.sessionId)
      if (hasPendingPermissionChange(row)) {
        throw new Error("Wait for the current permission change to finish before sending a follow-up")
      }
      // The operator's "Restart worker" verb, enforced HERE and not only in the UI that offers it: a
      // stale tab holds a button whose preconditions may have expired since it rendered.
      //
      // Both refusals THROW rather than degrading to an ordinary follow-up, because a restart that
      // quietly becomes a plain message is the worst outcome — the operator believes their worker came
      // back on the new build when it is still the old process.
      if (input.freshProcess) {
        if (!(row?.backend === "claude" && row.claude_runtime === "broker")) {
          throw new Error("Only a broker-backed Claude worker can be restarted in place")
        }
        // Running sub-agents do NOT refuse this. They used to: the completion invariant says an agent
        // runs to its terminal return, and a restart kills the parent's in-memory children. But that
        // invariant binds frizz's OWN initiative — needsFreshProcessForLimit below still declines to
        // kill a live child when FRIZZ is the one deciding to restart — and `freshProcess` is not frizz
        // deciding, it is the operator instructing. Refusing it made the recovery verb unavailable in
        // precisely the state that motivates it: a worker wedged behind background work that will not
        // finish (maintainer 2026-08-01). The children die; that is what the operator asked for and already knows.
      }
      // Every refusal above is a send that never started. From here on the server holds the text —
      // the write-ahead entry opens BEFORE the reopen and un-park below (the reopen's CAS can throw a
      // RetryableDeliveryError) and before any transport. A deliveryId already accounted for is a
      // replay: answer success and deliver nothing (see beginDelivery for which states count).
      if (!openWriteAhead()) return
      // Reopen an archived thread HERE, above the runtime branches, because only the LEGACY
      // fall-through reaches resumeThread (where this used to live alone). A broker-backed Claude row
      // and an app-server Codex row both return from their own branch below, so sending them a
      // follow-up used to resume the WORKER while leaving the ROW archived: the thread executed away
      // while the board read Done, and — an archived thread having no lifecycle verbs — offered no
      // Mark-as-done button to stop it. That is the state the "send a message to reopen it" readout
      // promises against, so it has to hold for every runtime. Raised 2026-07-31 against a live broker
      // thread ("showing up as done… but it is actually running actively").
      // THE GAP THE HUMAN LEFT, appended to what the worker receives — and to that ONLY. A worker has no
      // clock of its own, so an answer arriving after four hours is indistinguishable from one arriving
      // after four seconds; it will resume on a stale premise and re-run work whose result went cold.
      //
      // The BUBBLE and the delivery LEDGER keep the human's text untouched (see the `input.message`
      // uses below): what the human typed is what the board shows. Only the copy handed to the worker
      // carries the note, and the note names frizz as its author because the message it rides on is
      // not frizz's.
      // A message from another THREAD (`steerThread`) carries no such note: the gap it would measure is
      // the human's, and the receiver's next turn opens on the peer's words, not on a human returning.
      const fromThread = parseThreadMessage(input.message) !== undefined
      const gapNote = fromThread ? undefined : humanGapNote(Date.now(), ctx.tailer.get(input.slug)?.lastAssistantAt)
      // …and WHOSE QUESTIONS IT ANSWERS, for one a child had open before it was this thread's to ask. Read off
      // the ledger entry, so a held send says it when it is released.
      const answersNote = answersNoteFor(ctx.storage, deliveryItem(ctx.storage, input.slug, input.deliveryId)?.questions ?? [])
      const messageForWorker = [input.message, answersNote, gapNote].filter(Boolean).join("\n\n")
      if (row) reopenArchivedThreadForFollowUp(ctx, row)
      // Un-park HERE, above the runtime branches, for the same reason the reopen is here: a broker
      // Claude row and an app-server Codex row both return from their own branch below, so anything
      // that must hold for every runtime has to run before the split.
      //
      // NOT FOR A COLLEAGUE'S MESSAGE (2026-12-17). The un-park is the operator's "now" outranking
      // "not now": the human's for an ordinary thread, and the parent's for its child (`opts.fromParent`,
      // 2026-12-29), whose sign-off goes straight back to that parent and would otherwise be held behind
      // a stale snooze (such as `frizzctl snooze self --for 30d`). A colleague's note is neither, and
      // clearing the snooze on it brought a standing thread the human had parked back into their queue
      // on every note it took. Its reply stays out of the queue anyway (board peerReplyRest), and the
      // snooze still ends at its own deadline.
      if (row && (!fromThread || opts.fromParent)) wakeParkedThreadForFollowUp(ctx, row)
      // Authored by receiveThreadMessage, never inferred from a pasted envelope.
      if (row && opts.peer) recordInboxMessage(ctx.storage, row, { ...opts.peer, message: input.message, receivedAt: Date.now() })
      // Every Codex follow-up flows through the app-server bridge — no terminal composer, no queue, no
      // stale-draft class. The bridge owns the steer-vs-start decision atomically and dedups on
      // deliveryId. A LEGACY Codex row (dispatched before the cutover) is migrated on its first
      // follow-up by adopting its rollout; from then on it is an ordinary app-server thread.
      // An ACP follow-up goes to the bridge, which delivers it now, queues it behind a running turn
      // (ACP has no steer), or re-opens the session first when the child is gone (a restart). The
      // ledger entry is `delivered` or `enqueued` accordingly; a fresh ACP session id is re-pinned.
      if (row?.backend === "acp") {
        const bridge = ctx.acpBridge
        if (!bridge) throw new Error("The ACP bridge is unavailable; cannot deliver this follow-up")
        const result = await bridge.followUp({
          threadSlug: input.slug, sessionId: row.session_id, cwd: ctx.project.dir,
          agentId: row.acp_agent ?? "", modelId: acpModelIdFromModel(row.model), acpSessionId: row.agent_session_id,
          text: messageForWorker, ...(input.deliveryId ? { deliveryId: input.deliveryId } : {}),
        })
        if (result.acpSessionId !== row.agent_session_id) ctx.storage.setAgentSession(input.slug, result.acpSessionId)
        if (row.exited === 1) ctx.storage.setExitedIfCurrent(input.slug, row.session_id, row.runtime_generation ?? 0, false)
        if (input.deliveryId) {
          appendDelivery(ctx.storage, input.slug, { id: input.deliveryId, text: input.message, state: result.state === "queued" ? "enqueued" : "delivered" })
          ctx.transcriptChange.emit([input.slug])
        }
        ctx.board.refresh()
        return
      }
      // An Antigravity follow-up is a prompt: it starts a turn, or joins the one running (a steer), and the
      // bridge re-opens the session first when its agent is gone. It is written to the transcript as it is
      // sent, so the ledger entry is `delivered` either way; a fresh session id is re-pinned.
      if (row?.backend === "antigravity") {
        const bridge = ctx.antigravityBridge
        if (!bridge) throw new Error("The Antigravity bridge is unavailable; cannot deliver this follow-up")
        const result = await bridge.followUp({
          threadSlug: input.slug, sessionId: row.session_id, cwd: ctx.project.dir, agySessionId: row.agent_session_id ?? null,
          ...antigravityProfileOf(row), text: messageForWorker, human: !fromThread, ...(input.deliveryId ? { deliveryId: input.deliveryId } : {}),
        })
        if (result.agySessionId !== row.agent_session_id) ctx.storage.setAgentSession(input.slug, result.agySessionId)
        if (row.exited === 1) ctx.storage.setExitedIfCurrent(input.slug, row.session_id, row.runtime_generation ?? 0, false)
        if (input.deliveryId) {
          appendDelivery(ctx.storage, input.slug, { id: input.deliveryId, text: input.message, state: "delivered" })
          ctx.transcriptChange.emit([input.slug])
        }
        ctx.board.refresh()
        return
      }
      // An OpenCode follow-up goes into the session's own inbox: a steer is read at the next step, a queued
      // message at the next idle boundary. It is `enqueued` until the stream says `session.inbox.delivered`,
      // when the bridge writes it to the transcript and takes it off the ledger (onDelivered, context.ts).
      if (row?.backend === "opencode") {
        const bridge = ctx.opencodeBridge
        if (!bridge) throw new Error("The OpenCode bridge is unavailable; cannot deliver this follow-up")
        // OpenCode has no `/compact` in a prompt: compaction is its own route.
        if (input.message.trim() === "/compact") {
          await bridge.compact(opencodeRefOf(row))
          ctx.board.refresh()
          return
        }
        if (input.deliveryId) appendDelivery(ctx.storage, input.slug, { id: input.deliveryId, text: input.message, state: "enqueued" })
        let result
        try {
          result = await bridge.followUp({
            threadSlug: input.slug, sessionId: row.session_id, cwd: ctx.project.dir, opencodeSessionId: row.agent_session_id,
            ...(opencodeModelRef(row.model) ? { model: opencodeModelRef(row.model)! } : {}), mode: opencodeModeOf(row.permission_mode),
            text: messageForWorker, ...(input.deliveryId ? { deliveryId: input.deliveryId } : {}),
            // A message sent to the queue is Frizz's to hold until the rest (releaseHeldFollowUps), as on
            // every backend, so what reaches OpenCode is always a steer: read at its next step boundary.
            delivery: "steer", ...(input.interrupt ? { interrupt: true } : {}),
          })
        } catch (err) {
          if (input.deliveryId) forgetDelivery(ctx.storage, input.slug, input.deliveryId)
          throw err
        }
        if (result.opencodeSessionId !== row.agent_session_id) ctx.storage.setAgentSession(input.slug, result.opencodeSessionId)
        if (row.exited === 1) ctx.storage.setExitedIfCurrent(input.slug, row.session_id, row.runtime_generation ?? 0, false)
        if (input.deliveryId) ctx.transcriptChange.emit([input.slug])
        ctx.board.refresh()
        return
      }
      if (row?.backend === "codex") {
        const bridge = ctx.codexAppServer
        if (!bridge) throw new Error("Codex app-server is unavailable; cannot deliver this follow-up")
        if (row.codex_runtime !== "app-server") {
          if (!row.agent_session_id) throw new Error("This legacy Codex thread has no resumable rollout id yet")
          await bridge.adoptExternalRollout({ threadSlug: input.slug, sessionId: row.session_id, codexThreadId: row.agent_session_id, cwd: ctx.project.dir })
          ctx.storage.setCodexRuntime(input.slug, "app-server")
        }
        const binding = bridge.binding(input.slug, row.session_id)
        // Writer-yield: if the rollout shows an in-flight turn the bridge does NOT hold (it has no
        // current turn of its own), someone is driving this thread in their own terminal via
        // `codex resume`. Frizz keeps MIRRORING that turn (the tailer follows the same rollout), but it
        // must not start/steer a second turn and race two writers. Yield until the external turn rests.
        // A turn the app-server opens on its own — a codex thread goal's continuation — is NOT this
        // case: the bridge adopts it from `turn/started` (codex-app-server.ts), so it holds a current
        // turn and the follow-up steers it like any other.
        //
        // "In flight" must mean the rollout is ACTUALLY ADVANCING, not merely that it stopped
        // mid-turn: a rollout frozen by a dead app-server looks identical to an external writer from
        // here, and yielding to it left the operator unable to answer their own stalled thread at all.
        // appServerTurnStalled tells the two apart — see board.ts.
        const stalled = appServerTurnStalled(
          bridge.turnLiveness(input.slug, row.session_id),
          ctx.tailer.get(input.slug)?.lastActivityAt,
          Date.now(),
        )
        const turnLive = ctx.tailer.get(input.slug)?.turn === "in-flight" && !stalled
        if (turnLive && (!binding || binding.currentTurnId === null)) {
          // turn/completed can beat the rollout's closing record. Nothing was sent: let the
          // composer's same-id retry wait out that gap, still yielding to a real external writer.
          ctx.tailer.nudge?.(input.slug)
          throw new RetryableDeliveryError("This thread is being driven outside Frizz. Wait for that turn to end, then resend.")
        }
        if (!binding || binding.state !== "active") {
          await bridge.resumeOwnedSession(input.slug, row.session_id)
        }
        await bridge.followUp({
          threadSlug: input.slug,
          sessionId: row.session_id,
          text: messageForWorker,
          deliveryId: input.deliveryId,
          model: row.model ?? undefined,
          effort: row.effort ?? undefined,
        })
        // Codex gets a ledger entry too — as SERVER TRUTH for the just-sent bubble, not as a delivery
        // guess: the bridge already dedups on deliveryId and its return IS the receipt. Without it the
        // ONLY thing rendering a just-sent codex steer is the client's optimistic bubble, and
        // mergeOptimistic's ghost floor retires that once the transcript advances 60s past it —
        // measured against frizz's own delivery records, 8 of 75 codex sends took longer than that to
        // appear in the rollout (steers at 71s, 212s and 4.6h), so the message could vanish from the
        // drawer entirely. The tailer drops the item the moment the rollout materialises the message.
        //
        // `delivered`, not `enqueued`: the receipt names the turn this message steered or STARTED, so
        // by the time followUp returns the model is already working on it — codex has no queue for it
        // to sit in. Rendering it gray for the rollout's whole materialization window (p50 3.3s,
        // tails past an hour) is exactly the "still looks enqueued while the agent is answering it"
        // report. `delivered` also never ages into the amber "no receipt" warning, which would be
        // meaningless on a thread whose transport acknowledges every send.
        if (input.deliveryId) {
          appendDelivery(ctx.storage, input.slug, { id: input.deliveryId, text: input.message, state: "delivered" })
          // The ledger is not JSONL bytes, so nothing else pushes a transcript frame for it — emit one
          // now so the bubble (and its un-grayed state) reaches subscribed tabs immediately instead of
          // riding the next byte-driven refresh.
          ctx.transcriptChange.emit([input.slug])
        }
        ctx.board.refresh()
        return
      }
      // Claude session-broker follow-up: a broker-backed claude row owns a DETACHED daemon, so its
      // follow-up is a message on that daemon's own control channel and nothing else can reach it.
      // Route through the bridge — it reconnects the live daemon's socket (context intact) or
      // cold-resumes a dead one. Branch on the ROW's runtime (not the flag): a row dispatched via the
      // broker must always be served via the broker. The worker system prompt is rebuilt so a cold
      // resume re-applies it (ignored when the daemon is still alive).
      if (row?.backend === "claude" && row.claude_runtime === "broker") {
        const bridge = ctx.claudeBroker
        if (!bridge) throw new Error("Claude session broker is unavailable; cannot deliver this follow-up")
        // Replay guard: `openWriteAhead` above already answered success for a deliveryId the ledger
        // accounts for. This branch once had no guard at all — a replayed deliveryId sent the message
        // a SECOND time — and it matters more now that the deliveryId IS the SDK input uuid: the SDK
        // rejects an id that is still outstanding, so a replay would surface as an error on the
        // operator's send instead of the no-op it should be.
        // Is this thread MID-TURN right now? Sampled BEFORE the bridge call on purpose: a cold resume
        // takes seconds, and by the time it returns the turn this very message started reads as
        // in-flight — which would gray the one send that is provably being read. The tailer's `turn`
        // already folds in the runtime's own liveness. Unknown telemetry (a row not yet primed after a
        // server boot) defaults to mid-turn — the conservative direction, since the gray bubble is
        // honest for a queued send and merely late for a delivered one.
        //
        // …OR SOMETHING ELSE JUST OPENED THE TURN AND THE TRANSCRIPT HAS NOT SAID SO YET. The tailer reads
        // the turn off the JSONL, and for the tens of ms between an input being handed to the broker and
        // its record landing it still reads `idle`. A send that arrives in that gap — the human pressing
        // Send on a rested thread as a wake fires, or as another tab's send goes out — is queued by the
        // worker behind the turn the first input opened, yet it opened `delivered` here, and
        // projectDeliveryLedger un-grays a `delivered` send's bubble: for the whole of that turn the chat
        // drew a message the worker had not read as read, and placed it above the Working row, then moved
        // it under the reply at the handover (measured 2026-10-13, 11 of 12 scripted-broker recordings of
        // a send 10ms behind another). The bridge knows when it last took an input for this session, so
        // an input newer than anything the tailer has folded means this message has one ahead of it.
        // Bounded, so an input whose record never lands cannot gray every later send.
        const telemetry = ctx.tailer.get(input.slug)
        const inputAheadAt = bridge.lastInputAt?.(row.session_id)
        const foldedThroughMs = Date.parse(telemetry?.lastActivityAt ?? "")
        const inputAhead = inputAheadAt !== undefined
          && Date.now() - inputAheadAt < INPUT_AHEAD_MAX_MS
          && !(Number.isFinite(foldedThroughMs) && foldedThroughMs >= inputAheadAt)
        const midTurn = (telemetry?.turn ?? "in-flight") === "in-flight" || inputAhead
        // THE UPGRADE AT COMPACTION (claude-model-upgrade.ts): a thread that compacted on an edition its
        // family has since moved past takes this message in a fresh process, forked from the current pin.
        // Only at rest — the gate refuses a turn in flight, a sub-agent, a shell, an approval or an
        // undelivered send, so a steer never restarts anything.
        const upgradeCandidate = claudeUpgradeCandidate({ stateDir: ctx.project.stateDir, projectId: ctx.project.id, storage: ctx.storage, telemetry: ctx.tailer.get(input.slug), bridge: ctx.claudeBroker }, row)
        const upgrade = upgradeCandidate
          ? claudeModelUpgradeDue(upgradeCandidate, { catalogue: confirmedClaudeModels(), nowMs: Date.now(), serverStartedAtMs: SERVER_STARTED_AT_MS })
          : undefined
        if (upgrade?.due) frizzLog.info("server", `${input.slug}: compacted on ${upgrade.from}; this follow-up starts a fresh worker on ${upgrade.to}`)
        // Another thread's message wakes a sleeping one as a timer does, so it compacts first on the same
        // terms (cold-wake-compaction.ts). A person's never does.
        const fromThread = parseThreadMessage(input.message) !== undefined
        const compactFirst = fromThread && compactBeforeWake({
          telemetry, settings: ctx.getSettings(), lastInputAt: inputAheadAt, nowMs: Date.now(),
        })
        if (compactFirst) frizzLog.info("server", `${input.slug}: cache gone and ${Math.round((telemetry?.contextTokens ?? 0) / 1000)}K tokens of context; this message compacts first`)
        await bridge.followUp({
          ...claudeResumeOptions(row, ctx.project.dir, ctx.getSettings()),
          threadSlug: input.slug,
          sessionId: row.session_id,
          text: messageForWorker,
          // A PERSON'S message says so to the runtime, which is what lets "send now" move a running call
          // aside for it instead of aborting the turn (see the interrupt below). Everything this route
          // carries is the operator's own typing except a peer thread's message — the same line the gap
          // note above is drawn on.
          human: !fromThread,
          ...(compactFirst ? { compactFirst } : {}),
          // Rides through to the SDK as this input's uuid, which the SDK echoes back on the record
          // that delivers it — the ledger then correlates by identity rather than by text.
          deliveryId: input.deliveryId,
          // The pause card's "Continue now" is the same act as the scheduler's auto-resume, so it
          // needs the same treatment: while the process is still latched on its own 429, delivering
          // into it does nothing at all. Restart it instead — otherwise the button is a no-op and
          // reads as frizz having ignored the click.
          //
          // `input.freshProcess` is the operator asking for it OUTRIGHT (the "Restart worker" verb),
          // which the server cannot derive: only the human knows they want the worker back on a newer
          // build. It is OR'd in rather than replacing the derivation, so a restart clicked on a
          // limit-latched thread still behaves. The live-sub-agent refusal above applies to both.
          freshProcess: input.freshProcess === true || upgrade?.due === true || needsFreshProcessForLimit(
            ctx.tailer.get(input.slug)?.limitFault,
            Date.now(),
            mayHaveLiveBackgroundWork(ctx.tailer.get(input.slug)),
          ),
        })
        // `exited` records a deliberate stop (a dismiss, a retire, a hibernation). The bridge just
        // accepted this send — it reconnected the live daemon or cold-resumed a dead one — so the stop
        // is over, and the column has to say so. Nothing cleared it before: `beginRuntimeGeneration`
        // is the only other writer of `exited = 0` and no path calls it, so a thread resumed by a
        // follow-up kept `exited = 1` for as long as it then ran (four of them on 2026-09-03, each
        // hours into a resumed task). The board derives a broker row's liveness live and never
        // showed it, but every direct reader of the row — the CLI, a diagnostic, the next
        // engineer — believed the column. Same CAS as every other row write: a replaced owner
        // observes zero changes.
        if (row.exited === 1) ctx.storage.setExitedIfCurrent(input.slug, row.session_id, row.runtime_generation ?? 0, false)
        // The ledger's RELIABILITY half died with the terminal transport — the stuck-composer flush and
        // the screen-inspected receipt were the only things it bought, and both were skipped for a
        // headless row even then; no delivery marker is stamped either, because nothing rewrites bytes
        // on the way to the SDK. But its RENDERING half applies here exactly as it does to codex:
        // until the JSONL carries the message, the only thing showing the human their own just-sent
        // steer is the client's optimistic bubble, and mergeOptimistic's ghost floor retires that once
        // the transcript advances 60s past it. So the write-ahead entry settles here into a receipted
        // state; the SDK call returning IS the receipt, which also keeps it out of the amber "no receipt" state that would be meaningless
        // on a thread whose transport acknowledges every send. The tailer drops it as soon as the
        // record lands.
        //
        // WHICH state depends on whether anything was ahead of it. Mid-turn, the SDK genuinely queues
        // the message until the next sampling boundary — that is what the gray bubble is FOR, so it
        // opens `enqueued`. With no turn in flight (a rested thread, above all one whose hibernated
        // daemon this send just cold-resumed) the message is what STARTS the next turn, and graying
        // it renders the one send the agent is provably reading as "still enqueued" for the whole
        // resume-and-first-record window (~3s on a small session, longer on a big one). It opens
        // `delivered` and renders as an ordinary bubble — which also keeps the daemon-death retire
        // sweeps from dropping it mid-cold-resume, a race that made a just-sent message vanish from
        // the chat for the resume's whole duration (observed live: rendered at +0.2s, gone from
        // +0.3s to +2.3s, back at +2.3s). A `freshProcess` restart is delivered by the same logic:
        // the old process's turn died with it and this message opens the new one's first turn.
        // A restart RETIRED the process every earlier outstanding send was handed to, so those sends
        // are dead and their queued bubbles are now claims about a process that no longer exists.
        // Clear them here, BEFORE this restart's own entry is opened, so the continuation is the only
        // thing left queued. Without this they linger the rest of the hour and cannot be dismissed by
        // hand — the unqueue click asks the NEW daemon about a uuid it never heard of and answers
        // "Too late — that message has already left the queue", which is exactly backwards.
        if (input.freshProcess) retireOutstandingDeliveries(ctx.storage, input.slug)
        // "SEND NOW" (⌘⏎): the worker reads this NOW rather than when whatever it is doing ends.
        // Strictly AFTER the delivery above, and that order is the whole mechanism — the runtime is
        // asked to push a WAITING message through, and asked with nothing waiting it does nothing.
        //
        // What it does to the work in flight (bridge.interruptTurn has the detail): a running Bash or
        // Agent call is moved to the background and keeps going, and the turn takes the message in on
        // the spot. Only when nothing can be moved — the model is mid-answer, or a wake Frizz wrote is
        // waiting too — is the turn aborted, which is all this did until 2026-10-13: the queued message
        // then opens the next turn.
        //
        // Measured live against a real tool call in flight: 94.4s to be read without it and seconds
        // with it, either way (_live_broker_interrupt_send.mts for the abort; _live_broker_send_now.mts
        // for the move, where the 45s build the message arrived under also finished, once, on time).
        //
        // AN ABORT CAN END BACKGROUND SUB-AGENTS, and the runtime tells the worker nothing
        // (interrupt-ended.ts). Snapshot the running children BEFORE the frame goes out, so the note can
        // name exactly the ones the tailer then sees end — fire-and-forget, after the send succeeded. A
        // send-now that moved the call aside ends none, and the note then has nothing to say.
        const childrenBefore = input.interrupt === true ? runningSubAgentsOf(ctx.tailer.get(input.slug)) : []
        const preempted = input.interrupt === true && bridge.interruptTurn({ threadSlug: input.slug, sessionId: row.session_id, deliveryId: input.deliveryId })
        if (preempted) {
          void noteSubAgentsEndedByInterrupt(
            { tailer: ctx.tailer, storage: ctx.storage, log: (line) => frizzLog.info("interrupt", line) },
            { slug: input.slug, sessionId: row.session_id, before: childrenBefore, interruptedAtMs: Date.now() },
          )
        }
        if (input.deliveryId) {
          appendDelivery(ctx.storage, input.slug, {
            id: input.deliveryId,
            text: input.message,
            state: midTurn && input.freshProcess !== true ? "enqueued" : "delivered",
          })
        }
        // A landed send-now frees the WHOLE queue — the turn takes it in, or the next turn opens on it —
        // so nothing outstanding is still waiting to be read, this send included. Flipping it here
        // rather than in the `state` above is what covers the sends already queued AHEAD of this one,
        // which the same send-now also delivers.
        if (preempted) deliverOutstandingDeliveries(ctx.storage, input.slug)
        // The ledger is not JSONL bytes, so nothing else pushes a transcript frame for it — emit one
        // now so the bubble (gray or delivered) reaches subscribed tabs immediately instead of
        // riding the next byte-driven refresh.
        if (input.deliveryId || preempted) ctx.transcriptChange.emit([input.slug])
        ctx.board.refresh()
        return
      }
      // Idempotency for a REPLAYED deliveryId is `openWriteAhead` above: an accepted send answers
      // success and injects nothing.
      //
      // What actually guarantees the retry loop cannot double-send is the CLASSIFICATION, not that
      // check: the client only replays an error typed RetryableDeliveryError, and every such throw is
      // raised strictly upstream of the first write to the worker, so a replayed send never had a first
      // copy to duplicate — which is also the only reason beginDelivery lets a `retryable` entry be
      // re-opened under the same id. A throw misclassified as retryable AFTER an injection would
      // therefore double-send on the replay. Keeping every retryable throw pre-injection is
      // load-bearing, not optional.
      // The LEGACY fall-through: a claude row that is not broker-backed, i.e. one dispatched before the
      // cutover. The deliveryId rides along because the old terminal transport stamped each send with
      // an invisible marker (delivery-marker.ts) — that is what let the tailer confirm delivery by
      // IDENTITY instead of by comparing prose a paste channel was free to rewrite. Codex never takes
      // this path, and frizz has no transport left for the rows that do: resumeThread refuses every one
      // of them by design (see resume.ts), so this is a loud backstop, not a delivery.
      resumeThread({ project: ctx.project, storage: ctx.storage, board: ctx.board, getSettings: ctx.getSettings, backendFor: ctx.backendFor }, input.slug, messageForWorker,
        input.deliveryId && row?.backend !== "codex" ? input.deliveryId : undefined,
        // "Continue now" on a limit-paused legacy thread relaunches it, for the same reason the broker
        // branch above swaps its process: the running one is not listening.
        {
          freshProcess: needsFreshProcessForLimit(
            ctx.tailer.get(input.slug)?.limitFault,
            Date.now(),
            mayHaveLiveBackgroundWork(ctx.tailer.get(input.slug)),
          ),
        })
      // Injection accepted → open a delivery-ledger entry (Claude rows only; Codex has its own durable
      // queue above). From here the send is a tracked state machine: the tailer correlates the JSONL
      // evidence and the transcript projection renders the queued bubble as SERVER truth — reload-safe,
      // consumed by the client's optimistic copy via this deliveryId instead of by text match.
      if (input.deliveryId && row?.backend !== "codex") {
        appendDelivery(ctx.storage, input.slug, { id: input.deliveryId, text: input.message })
      }
      ctx.board.refresh()
    })
  }

  // THE SERVER OWNS A STEER'S TEXT FROM THE MOMENT IT ARRIVES (delivery-ledger.ts, "WRITE-AHEAD").
  //
  // `deliver` runs the whole follow-up. Once its guards have passed it calls `open()`, which writes the
  // `sending` entry BEFORE any transport is touched and answers false for a deliveryId that is already
  // accounted for (the replay no-op every branch used to spell as its own `hasDelivery` check). From
  // then on a throw can no longer take the words with it: the entry turns `failed` with the error, and
  // the error is tagged `deliveryKept` so the client knows the server has them and does not ALSO push
  // them back into the prompt box — whose draft, sessionStorage at the time, is exactly the copy a
  // browser restart destroyed (2026-09-30: a ~4,000-character dictated steer, lost when a cold resume
  // threw and Chrome then restarted). The draft is localStorage since 2026-10-11 and survives that
  // restart, but it is still one browser's copy; the server's is the one every device can reach.
  //
  // A throw BEFORE `open()` — a stale session, a pending permission change, a refused restart — leaves
  // nothing on the server. Those are clean refusals of a send that never started, and the client hands
  // the text back to the prompt box as it always has.
  async function keepFailedFollowUp(
    input: z.infer<typeof FollowUpInput>,
    opts: { release?: boolean; silent?: boolean; questions?: readonly string[]; todos?: readonly { id: string; done: boolean }[] },
    deliver: (open: () => boolean) => Promise<void>,
  ): Promise<void> {
    let opened = false
    const open = (): boolean => {
      if (!input.deliveryId) return true
      if (beginDelivery(ctx.storage, input.slug, { id: input.deliveryId, text: input.message, supersedes: input.supersedes, release: opts.release, silent: opts.silent, questions: opts.questions, todos: opts.todos }) === "duplicate") return false
      opened = true
      // The ledger is not JSONL bytes: push the frame now, so the server's own bubble (and the removal
      // of a superseded failed one) reaches every tab before the transport is even called.
      ctx.transcriptChange.emit([input.slug])
      return true
    }
    try {
      await deliver(open)
    } catch (error) {
      // A silent send keeps nothing here: its words stay with the caller, whose call this throw fails
      // (DeliveryLedgerItem.silent). Its entry only ever stood for "a message is on its way".
      if (opened && input.deliveryId && opts.silent) {
        forgetDelivery(ctx.storage, input.slug, input.deliveryId)
        ctx.board.refresh()
        throw error
      }
      if (opened && input.deliveryId) {
        const retryable = (error as { retryableDelivery?: unknown } | null)?.retryableDelivery === true
        const message = error instanceof Error ? error.message : String(error)
        if (recordDeliveryFailure(ctx.storage, input.slug, input.deliveryId, { error: message, retryable })) {
          frizzLog.warn("server", `${input.slug}: follow-up ${input.deliveryId} failed and is kept for the operator: ${message}`)
          ctx.transcriptChange.emit([input.slug])
          ctx.board.refresh()
          if (error && typeof error === "object") Object.defineProperty(error, "deliveryKept", { value: true, enumerable: false })
        }
      }
      throw error
    }
  }

  // SETTLE REGISTERED ANSWERS — the row write `answerQuestions` and the prompt box's Send share. Returns
  // what was stored for each question that was still open, in the order given; a question that was
  // already settled (a second tab, a replay) contributes nothing.
  //
  // A SECRET'S VALUE STOPS HERE. It is served once, from memory, through its pipe (secret-files.ts), and
  // the row — which the settled card, the in-flight card and the worker's message all read — keeps only
  // the path. Nothing below this ever holds the value. A blank one answers nothing: the request stays
  // open rather than handing the worker an empty read.
  //
  // `delivered` says the CALLER is delivering these itself, in the same call (the follow-up path), so
  // the scheduler's answer wake must not also carry them.
  //
  // WHAT COMES BACK IS NAMED; WHAT IS STORED IS NOT. Each returned answer carries the id its question
  // was asked under (shared nameQuestionAnswer), so the message the follow-up path composes from it
  // names the question exactly as the scheduler's wake would. The row keeps the answer as the browser
  // sent it: the id is read off the row whenever a message is composed, and never from the request.
  /** Open, or taken out of a sign-off file while the human was answering it: their card stood until they were
   *  done with it, and an answer they gave is never dropped (plans/sign-off-file.md). */
  const answerable = (q: ThreadQuestionRow): boolean =>
    q.state === "open" || (q.state === "withdrawn" && keepsSignOffFile(ctx.storage.getSession(q.thread_slug)))
  function settleQuestionAnswers(slug: string, answers: readonly QuestionAnswer[], now: number, opts: { delivered?: boolean } = {}): NamedQuestionAnswer[] {
    const settled: NamedQuestionAnswer[] = []
    for (const answer of answers) {
      // Scoped by reading the row first: an id belonging to another thread answers nothing here.
      const q = ctx.storage.getThreadQuestion(answer.questionId)
      if (!q || q.thread_slug !== slug || !answerable(q)) continue
      let stored = answer
      const reworded = keepsSignOffFile(ctx.storage.getSession(slug)) ? wordsAnswered(q, answer, (rev) => ctx.storage.signOffVersion(slug, rev)) : undefined
      const spec = reworded ?? parseQuestionSpec(q.spec)
      if (spec?.secret) {
        const value = answer.text?.trim() ?? ""
        if (!value) continue
        const path = serveSecret(ctx.project.stateDir, slug, q.id, value)
        stored = { questionId: answer.questionId, question: answer.question, chosen: [], text: secretAnswerText(path) }
      }
      if (!ctx.storage.answerThreadQuestion(answer.questionId, JSON.stringify(stored), now, { evenWithdrawn: q.state === "withdrawn", ...(reworded ? { spec: JSON.stringify(reworded) } : {}) })) continue
      if (opts.delivered) ctx.storage.markSettlementDelivered(answer.questionId)
      settled.push(nameQuestionAnswer(stored, spec, q.handle))
    }
    return settled
  }

  /** The questions the human dismissed on this thread that no message has told the worker about yet, and
   *  that no scheduler wake is already carrying. Named the way the wake names them: by the question's
   *  text, and the worker's own id when a fence asked it. */
  function pendingDismissals(slug: string): { id: string; dismissal: QuestionDismissal }[] {
    const out: { id: string; dismissal: QuestionDismissal }[] = []
    for (const q of ctx.storage.undeliveredSettlements()) {
      if (q.thread_slug !== slug || q.state !== "dismissed" || q.delivery_id) continue
      const spec = parseQuestionSpec(q.spec)
      const name = wakeQuestionName(q)
      if (spec) out.push({ id: q.id, dismissal: { question: spec.question, ...(name ? { handle: name } : {}) } })
    }
    return out
  }

  // THE PROMPT BOX'S ONE SEND (maintainer 2026-10-11). Three things the operator's follow-up can now be,
  // all of which end in the same deliverFollowUp:
  //
  //  • WITH ANSWERS — the staged answers to registered questions travel in this message. They are
  //    settled first and composed above the typed text, so the worker reads one turn: what was asked,
  //    what was answered, and the note that came with it.
  //  • TO THE QUEUE (`hold`) — mid-turn, the message is written to the ledger as `held` and nothing is
  //    handed to any transport; releaseHeldFollowUps delivers it when the thread rests. At rest there is
  //    nothing to wait for and it is an ordinary send.
  //  • neither — exactly the follow-up it always was.
  //
  // A REPLAY of the same deliveryId must deliver the SAME words, and by then the questions are settled
  // and would compose to nothing. The ledger entry the first attempt opened holds the composed text, so
  // a replay reads it from there instead of composing again.
  async function sendFollowUp(input: z.infer<typeof FollowUpInput>): Promise<void> {
    const answers = input.answers ?? []
    let message = input.message
    // The rows this send settles or tells, kept on its ledger entry (DeliveryLedgerItem.questions).
    let questions: string[] = []
    const replay = input.deliveryId ? deliveryItem(ctx.storage, input.slug, input.deliveryId) : null
    if (replay) {
      message = replay.text
      // A held entry is already where a replayed "Send to queue" wanted it.
      if (replay.state === "held") return
    } else {
      // THE HUMAN'S × RIDES THEIR NEXT SEND (2026-11-11). A dismissal wakes nobody by itself — the human
      // is usually clicking several in a row — and is promised to "ride the next answer or the next
      // steer". The scheduler's answer wake was the only thing that attached them, and the prompt box's
      // Send settles its answers here instead, so on desktop no dismissal ever reached a worker: all three
      // on this Mac sat undelivered while later answers on the same threads went through, and the workers
      // kept treating the questions as open. A row a scheduler wake already carries (`delivery_id`) is that
      // wake's to deliver.
      const dismissals = answers.length > 0 || input.message.trim() ? pendingDismissals(input.slug) : []
      if (answers.length > 0 || dismissals.length > 0) {
        // The refusals deliverFollowUp opens with, run BEFORE the rows are settled: a send it would refuse
        // must not leave the questions answered with nothing on its way to the worker.
        const row = currentOwnedSession(input.slug, input.sessionId)
        if (hasPendingPermissionChange(row)) {
          throw new Error("Wait for the current permission change to finish before sending a follow-up")
        }
      }
      const settled = answers.length > 0 ? settleQuestionAnswers(input.slug, answers, Date.now(), { delivered: true }) : []
      if (settled.length > 0 || dismissals.length > 0) {
        message = withAnswersNote(humanAnswersMessage(settled, dismissals.map((d) => d.dismissal)), input.message)
        for (const d of dismissals) ctx.storage.markSettlementDelivered(d.id)
        questions = [...settled.map((a) => a.questionId), ...dismissals.map((d) => d.id)]
        ctx.board.refresh()
      }
    }
    // Before the emptiness check and before the hold below, which writes its own ledger entry: see
    // deliverFollowUp for why the ledger holds the cleaned words.
    message = deliverableInputText(message)
    // Nothing typed and every question already settled elsewhere (a second tab beat this one): the
    // answers are with the worker, and there is nothing left to say.
    if (!message.trim()) {
      if (answers.length > 0) return
      throw new Error("There is nothing to send")
    }
    const send: z.infer<typeof FollowUpInput> = { ...input, message, answers: undefined, todos: undefined, hold: undefined }
    // THE RETRY OF A FAILED SEND REPORTS THE TICKS IT CARRIED. Its bubble's Retry re-sends the words alone,
    // "Done 1 of 2:" and all, so without this the worker read the report while the boxes stayed staged,
    // and the next send reported them again (2026-11-11). A re-send from the prompt box composes its own.
    const retried = !replay && input.supersedes ? deliveryItem(ctx.storage, input.slug, input.supersedes) : null
    const todos = input.todos?.length ? input.todos : retried?.todos
    // After the send is accepted, so a refused one leaves its ticks staged for the retry.
    const reportTodos = () => {
      if (!todos?.length) return
      ctx.storage.reportHumanTodos(input.slug, todos, Date.now())
      ctx.board.refresh()
    }
    const row = ctx.storage.getSession(input.slug)
    // A backend with no steer has nothing else to do with a message sent mid-turn, whoever is asking: a
    // tab from before the composer knew, or `frizzctl steer`.
    const hold = input.hold || !backendFollowUps(row?.backend).steer
    if (hold && !input.interrupt && !input.freshProcess && !replay) {
      // Only something the server can SEE is worth waiting behind: a turn the tailer reads as running,
      // messages already held (the queue is FIFO, so a send must not overtake them on a rest), or a send
      // whose turn has not ended (the queue goes out one turn at a time). Unknown telemetry sends now: a
      // message delivered early is a steer, a message held for a rest that never registers is lost time.
      const inFlight = ctx.tailer.get(input.slug)?.turn === "in-flight"
      const items = row ? parseDeliveryLedger(row.delivery_ledger) : []
      if (row && row.session_id === input.sessionId && (inFlight || heldSendMustWait(items))) {
        const id = input.deliveryId ?? randomUUID()
        // Its ticks ride the held entry and are reported when it is released (DeliveryLedgerItem.todos).
        if (holdDelivery(ctx.storage, input.slug, { id, text: message, todos, questions })) {
          watchHeld(input.slug)
          ctx.transcriptChange.emit([input.slug])
          ctx.board.refresh()
          // At rest, whatever it waits behind may already be clear: ask now rather than at the next sweep.
          if (!inFlight) setTimeout(() => void releaseHeldFollowUps(input.slug), 0).unref?.()
          return
        }
      }
    }
    await deliverFollowUp(send, { questions, todos })
    reportTodos()
  }

  // RELEASE WHAT FRIZZ IS HOLDING FOR THIS THREAD'S REST, oldest first, through the ordinary follow-up
  // path and under each message's own id — so the gray bubble the operator has been looking at is the
  // one that becomes the delivered message. ONE per rest: the oldest opens the next turn, and the one
  // after it waits until that turn has ended, so each message sent to the queue is a turn of its own
  // (nextHeldRelease, which also says how "ended" is read).
  //
  // `force` is the operator's "send now" on a held bubble: the turn is still running and they want it
  // read anyway, so it goes in as the steer it would have been. It too hands over the next message, not
  // the whole queue.
  //
  // A release that throws leaves that message `failed` with its words kept (keepFailedFollowUp), which
  // is the same Retry / Edit / Dismiss the operator gets for any send that did not land.
  const releasingHeld = new Set<string>()
  // Set when the context this router was built on stops (below, where the sweep is armed). Nothing is
  // released after that: the project is closing or already closed, and a release reads its storage.
  let contextEnded = false
  async function releaseHeldFollowUps(slug: string, opts: { force?: boolean } = {}): Promise<number> {
    if (contextEnded || releasingHeld.has(slug)) return 0
    const row = ctx.storage.getSession(slug)
    if (!row) { heldSlugs.delete(slug); return 0 }
    const items = parseDeliveryLedger(row.delivery_ledger)
    if (!items.some((item) => item.state === "held")) { heldSlugs.delete(slug); return 0 }
    if (row.backend === "acp" || row.backend === "opencode" || row.backend === "antigravity") {
      // The session is going down, so its stop decides what this message waits for. The sweep comes back.
      if (row.backend === "acp" && ctx.acpBridge?.isEnding?.(row.session_id)) return 0
      if (row.backend === "antigravity" && ctx.antigravityBridge?.isEnding?.(row.session_id)) return 0
      // Nobody is coming to read it: the operator ended this thread with the message still waiting.
      // Sending it would reopen what they just closed, so it stays on screen as a failed send instead.
      if (row.state === "archived" || row.archived === 1) {
        failHeldDeliveries(ctx.storage, slug, "The session ended before this message was sent.")
        heldSlugs.delete(slug)
        ctx.transcriptChange.emit([slug])
        ctx.board.refresh()
        return 0
      }
    }
    if (!opts.force && ctx.tailer.get(slug)?.turn === "in-flight") return 0
    if (hasPendingPermissionChange(row)) return 0 // the sweep comes back for it
    const item = nextHeldRelease(items, { force: opts.force })
    if (!item) return 0 // the turn ahead of it is not over yet
    releasingHeld.add(slug)
    try {
      // Written before the send, so the record it lands as is read at the instant the human sent it.
      noteHeldRelease(ctx.storage, slug, item.id, Date.parse(item.at))
      await deliverFollowUp({ slug, sessionId: row.session_id, message: item.text, deliveryId: item.id }, { release: true })
      if (item.todos?.length) {
        ctx.storage.reportHumanTodos(slug, item.todos, Date.now())
        ctx.board.refresh()
      }
      return 1
    } catch (error) {
      frizzLog.warn("server", `${slug}: releasing held follow-up ${item.id} failed: ${error instanceof Error ? error.message : String(error)}`)
      return 0
    } finally {
      releasingHeld.delete(slug)
    }
  }

  // WHEN a held message is released. The tailer's in-flight → idle edge is the moment the operator
  // asked for, and it is published on the bus as the turn-done notification — deferred one macrotask
  // here because the tailer publishes it BEFORE it writes the new turn state the release reads.
  //
  // The edge alone is not enough: a server restart during the hold comes back to a thread that may
  // already be at rest, with no edge left to fire. So every thread with something held is also swept
  // on a slow clock — seeded from the rows at boot, and running only while anything is held.
  const heldSlugs = new Set<string>()
  let heldSweep: ReturnType<typeof setInterval> | null = null
  const HELD_SWEEP_MS = 5_000
  function watchHeld(slug: string): void {
    if (contextEnded) return
    heldSlugs.add(slug)
    if (heldSweep) return
    heldSweep = setInterval(() => {
      for (const held of [...heldSlugs]) void releaseHeldFollowUps(held)
      if (heldSlugs.size === 0 && heldSweep) { clearInterval(heldSweep); heldSweep = null }
    }, HELD_SWEEP_MS)
    heldSweep.unref?.()
  }
  // createRouter reads its context lazily everywhere else, and a focused test harness builds a partial
  // one; this is its only eager read, so it tolerates these two pieces being absent or inert (app.test.ts
  // hands in a stub whose every method answers nothing).
  const bootRows: unknown = typeof ctx.storage?.allSessions === "function" ? ctx.storage.allSessions() : null
  for (const row of Array.isArray(bootRows) ? (bootRows as ReturnType<typeof ctx.storage.allSessions>) : []) {
    if (row.delivery_ledger?.includes('"held"') && heldDeliveries(ctx.storage, row.slug).length > 0) watchHeld(row.slug)
  }
  const stopWatchingRests = ctx.bus?.subscribe((event) => {
    if (event.type !== "notify" || event.kind !== "turn-done" || !heldSlugs.has(event.slug)) return
    setTimeout(() => void releaseHeldFollowUps(event.slug), 0).unref?.()
  })
  // AND THE SWEEP ENDS WITH ITS CONTEXT. Nothing stopped it before: a project deactivated with a message
  // still held kept this clock, and every five seconds it read a project that was no longer open, to
  // deliver a message into it. In the router's own tests it read a closed database and rejected with
  // nobody listening, four times per test once the file ran past twenty seconds, which failed the file
  // on a slow machine after every test in it had passed. What is held stays in the ledger: the boot
  // rows above arm the sweep again when the project is next opened.
  ctx.endWithContext?.(() => {
    contextEnded = true
    heldSlugs.clear()
    if (heldSweep) clearInterval(heldSweep)
    heldSweep = null
    stopWatchingRests?.()
  })
  // A message the ACP bridge was queueing on a session that stopped, or lost its agent, under it. The
  // ledger holds it from here, durably: the release opens the session again and delivers it once the
  // agent is back, or fails it visibly if the thread was put away.
  ctx.acpBridge?.onFollowUpsStranded?.(({ threadSlug, sessionId, followUps }) => {
    const row = ctx.storage.getSession(threadSlug)
    if (!row || row.session_id !== sessionId) return
    const sends = followUps.map((followUp) => ({ id: followUp.deliveryId ?? randomUUID(), text: followUp.text }))
    if (holdStrandedDeliveries(ctx.storage, threadSlug, sends) === 0) return
    watchHeld(threadSlug)
    ctx.transcriptChange.emit([threadSlug])
    ctx.board.refresh()
  })

  // SNOOZE UNTIL ACTIVITY, the one act behind every button that offers it and behind an agent's `frizzctl snooze
  // <thread> --until-activity`. What was already waiting stays parked, a crash included, and only something newer
  // brings the thread back (thread-snooze.ts), so a turn in flight is refused: its rest is news the human has not
  // seen. An agent's is refused as well where nothing of the thread's own could wake it (board wakesOnItsOwn).
  async function snoozeUntilActivity(slug: string, sessionId: string, byAgent: boolean): Promise<void> {
    const row = currentOwnedSession(slug, sessionId)
    const thread = (await ctx.board.snapshot()).threads.find((candidate) => candidate.id === slug)
    if (!thread || thread.kind !== "session" || thread.foreign) throw new Error(`thread ${slug} is not editable`)
    if (thread.state === "archived") throw new Error("Reopen this thread before snoozing it")
    if (thread.runtime === "running" || thread.runtime === "spawning") throw new Error("This thread is working; snooze it once it rests")
    if (byAgent && thread.wakesOnItsOwn !== true) throw new Error("Nothing can wake this thread on its own")
    const snooze = { kind: "activity" as const, since: new Date().toISOString(), crashed: thread.crashed === true, byAgent }
    if (!ctx.storage.setSnooze(slug, snooze, { sessionId: row.session_id, generation: row.runtime_generation ?? 0 })) {
      throw new Error("This thread changed before it could be snoozed")
    }
    ctx.storage.recordHumanInteraction(slug, "snooze")
    ctx.transcriptChange?.emit([slug])
    ctx.board.refresh()
  }

  // MARK AS DONE, the whole act after the runtime question is answered: stop the worker, archive the row,
  // draw the "Marked as done" line. The button (completeThread) and a thread marking itself done
  // (selfArchive, below) both run exactly this, so the two leave the same thread behind.
  async function completeThreadAsDone(row: SessionRow, terminateLive: boolean, leavePinned?: boolean): Promise<{ needsConfirmation: boolean; hold?: CompletionHold }> {
    const result = await completeRegisteredThread(
      ctx.storage, row, terminateLive, cachedLivenessTerminator, ctx.tailer.get(row.slug), ctx.codexAppServer, ctx.claudeBroker, acpTransportTerminator(ctx), ctx.opencodeBridge,
    )
    if (!result.needsConfirmation) {
      if (leavePinned && !row.leave_pinned_at) ctx.storage.setLeavePinnedAt(row.slug, new Date().toISOString())
      ctx.storage.recordHumanInteraction(row.slug, "done")
      ctx.transcriptChange?.emit([row.slug])
      ctx.board.refresh()
      // Whatever an ACP thread was still holding fails now, not at the next sweep.
      if (backendUsesAcpTransport(row.backend)) void releaseHeldFollowUps(row.slug)
    }
    return result
  }

  // ---- A THREAD MARKING ITSELF DONE: `frizzctl done --archive` (2026-12-02) ----------------------
  //
  // For the human who tells a thread "mark yourself done when you finish" (maintainer). The done row lands when the command runs, behind markOwnDone's gate; the ARCHIVE waits
  // for the turn that ran it to end. The worker is mid-turn when it calls, its sign-off still unwritten,
  // and Mark as done on a live turn either asks the human (nobody is there) or stops the worker that is
  // writing it. At the rest this runs completeThreadAsDone, as the button does.
  //
  // SPENT, and settled without archiving, when the human typed to the thread after the done or the
  // worker's newer rest parked on an ```awaiting fence — the board's own reading of a done row
  // (registeredDoneFence) — or when anything cleared the row (a question or a wait registering does).
  // It WAITS while a running sub-agent or an open question or armed wait still holds the thread: each
  // wakes the worker, which rests again. A background shell does not hold it, as it does not hold
  // `done`: the archive stops it with the worker, as confirming the button's dialog does.
  // The threads, source and caller, of every takeoverThread call still running (see there).
  const takeoversInFlight = new Set<string>()
  function handoffWriteFailed(source: SessionRow, err: unknown): string {
    return `You have taken over «${threadTitleOf(source)}»: its work is yours now. But Frizz could not write the handoff (${err instanceof Error ? err.message : String(err)}). Run the same \`frizzctl takeover ${source.slug}\` again: it moves nothing a second time, and writes the handoff and this reply again`
  }
  // The handoff's text and the reply, from the transfer as it committed. Shared by the takeover and by
  // the same caller asking again (takeoverThread), so the two read the same.
  function finishTakeover(
    source: SessionRow,
    caller: SessionRow,
    tele: SessionTelemetry | undefined,
    whole: ReturnType<typeof readWholeThreadTranscript>,
    handoff: ScratchFileHandle,
    moves: TakeoverMoves,
  ): TakeoverThreadResult {
    const stopped = limitStopLine(tele?.limitFault)
    const sourceView = { slug: source.slug, title: threadTitleOf(source), backend: source.backend ?? "claude", model: source.model ?? tele?.model ?? null }
    // Its sign-off goes on in the caller's own file when both keep one, and into the handoff otherwise.
    const signOff = keepsSignOffFile(source) ? ctx.storage.signOffVersion(source.slug)?.text ?? "" : ""
    const keeps = keepsSignOffFile(caller)
    try {
      const renames = new Map(moves.renamedQuestions.flatMap((r) => (r.state === "open" ? [[r.from.toLowerCase(), r.to] as const] : [])))
      if (keeps && signOff && carrySignOff(ctx.storage, ctx.project.dir, {
        from: source.slug, to: { slug: caller.slug, sessionId: caller.session_id }, words: (text) => renameSignOffQuestions(text, renames),
      })) {
        const now = Date.now()
        ctx.storage.putHumanSteps(caller.slug, now, signOffHumanSteps([], signOffSteps(ctx.storage.signOffVersion(caller.slug)!.text), now))
      }
      handoff.write(buildHandoffDigest({
        source: { ...sourceView, ...(whole.path ? { transcriptPath: whole.path } : {}), ...(stopped ? { stopped } : {}) },
        // Its own "Continued in" divider is the takeover itself, not history to hand over.
        messages: whole.messages.filter((m) => !m.continuation && !m.signOffFile),
        ...(signOff ? { signOff } : {}),
        ...(whole.backend === "claude" && whole.path ? { compactionSummary: readClaudeCompactionSummary(whole.path) } : {}),
        renamedQuestions: moves.renamedQuestions,
      }).text)
    } catch (err) {
      throw new RpcRefusal(handoffWriteFailed(source, err))
    }
    return {
      slug: source.slug,
      title: sourceView.title,
      handoffPath: handoff.path,
      orientation: takeoverOrientation({
        source: { ...sourceView, scratchDir: scratchDirRelPath(source.session_id, ctx.project.dir) },
        callerBackend: caller.backend ?? "claude",
        handoffPath: handoff.path,
        moves,
        keepsSignOff: keeps,
        // Read off the first version, so the same caller asking again is told the same.
        signOffCarried: Boolean(signOff) && keeps && ctx.storage.signOffVersion(caller.slug, 1)?.text === ctx.storage.signOffVersion(source.slug, 1)?.text,
        ...(stopped ? { stopped } : {}),
      }),
    }
  }
  const selfArchiveSlugs = new Set<string>()
  const selfArchiving = new Set<string>()
  let selfArchiveSweep: ReturnType<typeof setInterval> | null = null
  const SELF_ARCHIVE_SWEEP_MS = 5_000
  function watchSelfArchive(slug: string): void {
    if (contextEnded) return
    selfArchiveSlugs.add(slug)
    if (selfArchiveSweep) return
    selfArchiveSweep = setInterval(() => {
      for (const slug of [...selfArchiveSlugs]) void selfArchive(slug)
      if (selfArchiveSlugs.size === 0 && selfArchiveSweep) { clearInterval(selfArchiveSweep); selfArchiveSweep = null }
    }, SELF_ARCHIVE_SWEEP_MS)
    selfArchiveSweep.unref?.()
  }
  function settleSelfArchive(slug: string): void {
    ctx.storage.settleThreadDoneArchive(slug)
    selfArchiveSlugs.delete(slug)
  }
  async function selfArchive(slug: string): Promise<void> {
    if (contextEnded || selfArchiving.has(slug)) return
    const row = ctx.storage.getSession(slug)
    const done = ctx.storage.getThreadDone(slug)
    if (!row || !done?.archiveAtRest || row.state === "archived" || row.archived === 1) return settleSelfArchive(slug)
    const tele = ctx.tailer.get(slug)
    if (!tele) return
    const bareArchive = !done.body.trim()
    if (bareArchive) {
      const userAt = doneEndsAt(tele) ? Date.parse(doneEndsAt(tele)!) : Number.NaN
      const parkedAt = tele.lastFence?.kind === "awaiting" && tele.lastAssistantAt ? Date.parse(tele.lastAssistantAt) : Number.NaN
      if ((Number.isFinite(userAt) && userAt > done.doneAt) || (Number.isFinite(parkedAt) && parkedAt > done.doneAt)) {
        ctx.storage.clearThreadDone(slug)
        return settleSelfArchive(slug)
      }
    } else if (!registeredDoneFence(done, doneEndsAt(tele), tele.lastFence?.kind === "awaiting" ? tele.lastAssistantAt : undefined)) {
      return settleSelfArchive(slug)
    }
    // The rest must be one the worker reached AFTER the command: a tool result is always answered by
    // another assistant message, so the turn that ran it has not ended until one is newer than the row.
    // Without this a tail that had not yet folded the command's own turn still reads the rest BEFORE it
    // as idle (the fold runs seconds behind), and the archive would stop the worker mid-sign-off.
    if (tele.turn !== "idle" || !(Date.parse(tele.lastAssistantAt ?? "") > done.doneAt)) return
    if (tele.subAgents.some((op) => op.state === "running" && isDirectSubAgent(op))) return
    const blockers = doneBlockers(slug)
    if (blockers.blockingQuestions.length > 0 || blockers.blockingWatches.length > 0 || blockers.blockingAsks.length > 0) return
    selfArchiving.add(slug)
    try {
      await completeThreadAsDone(row, true)
      settleSelfArchive(slug)
      if (bareArchive) ctx.storage.clearThreadDone(slug)
    } catch (err) {
      // The done card stays for the human's own Mark as done; retrying a refusal every sweep would only
      // log it again.
      frizzLog.warn("server", `${slug}: frizzctl done --archive could not archive the thread: ${err instanceof Error ? err.message : String(err)}`)
      settleSelfArchive(slug)
      if (bareArchive) ctx.storage.clearThreadDone(slug)
      ctx.board.refresh()
    } finally {
      selfArchiving.delete(slug)
    }
  }
  const pendingSelfArchives: unknown = typeof ctx.storage?.threadDoneArchivesPending === "function" ? ctx.storage.threadDoneArchivesPending() : null
  for (const slug of Array.isArray(pendingSelfArchives) ? (pendingSelfArchives as string[]) : []) watchSelfArchive(slug)
  const stopWatchingSelfArchiveRests = ctx.bus?.subscribe((event) => {
    if (event.type !== "notify" || event.kind !== "turn-done" || !selfArchiveSlugs.has(event.slug)) return
    setTimeout(() => void selfArchive(event.slug), 0).unref?.()
  })
  ctx.endWithContext?.(() => {
    selfArchiveSlugs.clear()
    if (selfArchiveSweep) clearInterval(selfArchiveSweep)
    selfArchiveSweep = null
    stopWatchingSelfArchiveRests?.()
    stopRefilingDone?.()
  })

  // ---- A THREAD MARKED DONE STAYS DONE THROUGH A REPLY TO ANOTHER THREAD (2026-12-17) ---------------
  //
  // Another thread's message reopens a Done thread (receiveThreadMessage), because the worker has to run
  // to read it. When all it then does is answer that thread (board peerReplyRest), the human never sent it
  // back to work, so it goes back where they put it: Done. Asked once, at the first rest after the message
  // reopened it (`reopenedByPeer`), so a thread the human reopened themselves stays open. A rest the server
  // was down for publishes no turn-done, so that thread stays open too, out of the queue all the same.
  // Then the durable state has to agree: the newest lifecycle mark is Mark as done, the human has typed
  // nothing since, and the board reads the rest as a reply. Nothing is recorded, because the human did
  // nothing: no second "Marked as done" in the transcript. Anything the reply holds open (a question, a
  // registration, a sub-agent or a shell it left running) keeps the thread open, since filing it away
  // would stop them.
  async function refileDoneAfterPeerReply(slug: string): Promise<void> {
    if (!reopenedByPeer.delete(slug)) return
    if (contextEnded) return
    const row = ctx.storage.getSession(slug)
    if (!row || row.state === "archived" || row.archived === 1) return
    const tele = ctx.tailer.get(slug)
    if (!tele || tele.turn !== "idle" || tele.peerTurn !== true) return
    const mark = ctx.storage.listHumanInteractions(slug).at(-1)
    if (mark?.kind !== "done") return
    if (tele.restFromAt && Date.parse(tele.restFromAt) > Date.parse(mark.at)) return
    if (ctx.board.refresh().threads.find((t) => t.id === slug)?.peerReply !== true) return
    if ((tele.bgShells ?? []).some((s) => s.state === "running") || tele.subAgents.some((op) => op.state === "running")) return
    const blockers = doneBlockers(slug)
    if (blockers.blockingQuestions.length > 0 || blockers.blockingWatches.length > 0 || blockers.blockingAsks.length > 0) return
    try {
      const result = await completeRegisteredThread(
        ctx.storage, row, true, cachedLivenessTerminator, tele, ctx.codexAppServer, ctx.claudeBroker, acpTransportTerminator(ctx), ctx.opencodeBridge,
      )
      if (result.needsConfirmation) return
      ctx.transcriptChange?.emit([slug])
      ctx.board.refresh()
      if (backendUsesAcpTransport(row.backend)) void releaseHeldFollowUps(slug)
    } catch (err) {
      frizzLog.warn("server", `${slug}: could not file the thread back under Done after its reply to another thread: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const stopRefilingDone = ctx.bus?.subscribe((event) => {
    if (event.type !== "notify" || event.kind !== "turn-done") return
    setTimeout(() => void refileDoneAfterPeerReply(event.slug), 0).unref?.()
  })

  /** What still holds a thread open against `done`: its open questions, by the worker's own ids, and its
   *  armed registrations, and the questions other threads are waiting on it to answer. markOwnDone refuses on
   *  any of them, and a pending self-archive waits on them. */
  function doneBlockers(slug: string): { blockingQuestions: { id: string; question: string }[]; blockingWatches: { id: string; what: string }[]; blockingAsks: OwedThreadAskView[] } {
    // A fence written in the same message as the call must count — catch the registrar up first.
    catchUpQuestionFences(slug)
    const blockingQuestions = ctx.storage.listThreadQuestions(slug, { openOnly: true }).flatMap((q) => {
      const spec = parseQuestionSpec(q.spec)
      // Named the way the worker knows it, so `frizzctl unask <id>` takes the id the refusal printed.
      return spec ? [{ id: q.handle ?? q.id, question: spec.question }] : []
    })
    const blockingWatches = [
      ...armedOwnWatchViews(slug).map((w) => ({
        id: w.id,
        what: `${w.kind === "agent" ? "sub-agent" : "shell"}: ${w.label ? `${w.label} (${w.target})` : w.target}`,
      })),
      ...armedPrWatchViews(slug).map((w) => ({ id: w.id, what: `${w.kind === "issue" ? "issue" : w.kind === "run" ? "workflow run" : "pull request"}: ${w.target}` })),
      ...ctx.storage
        .listThreadTimers(slug, { armedOnly: true })
        .map((t) => ({ id: t.id, what: `timer, fires ${new Date(t.fire_at).toISOString()}` })),
      ...ctx.storage
        .listCommandWatches(slug, { armedOnly: true })
        .map((w) => ({ id: w.id, what: `monitor: ${w.command.trim().replace(/\s+/g, " ").slice(0, 120)}` })),
      // A question it asked another thread: its answer would wake a thread nobody is looking at any more.
      ...ctx.storage.listAsksOut(slug).map((ask) => ({ id: ask.id, what: `question to ${askedThreadName(ask)}, not answered yet: ${ask.question.trim().replace(/\s+/g, " ").slice(0, 120)}` })),
    ]
    // …and the other way round: a thread waiting on THIS one's answer would be left waiting by its done card.
    return { blockingQuestions, blockingWatches, blockingAsks: owedAskViews(slug) }
  }

  // The two checks both recurring-prompt writers owe, shared so the operator's path and the worker's
  // can never disagree about what a valid arming is.
  //
  // A cadence is required when — and only when — the HEARTBEAT is on: a schedule nobody chose is
  // exactly the ambiguity the minutes field exists to remove, while a prompt that only fires on rest has
  // no cadence to name. Arming an ARCHIVED thread is refused, but only when a mechanism is actually on;
  // clearing one, or parking the text with both mechanisms off, stays allowed on a shelved thread.
  interface RecurringPromptWrite {
    prompt: string | null
    stopHook: boolean
    heartbeat: boolean
    postCompaction: boolean
    intervalSeconds?: number
  }
  function assertRecurringPromptArmable(
    input: RecurringPromptWrite,
    row: Pick<SessionRow, "state" | "archived">,
  ): void {
    if (input.prompt === null) return
    if (input.heartbeat && input.intervalSeconds === undefined) {
      throw new RpcRefusal("`intervalSeconds` is required when the heartbeat is on")
    }
    if ((input.stopHook || input.heartbeat || input.postCompaction) && (row.state === "archived" || row.archived === 1)) {
      throw new RpcRefusal("Reopen this thread before arming a recurring prompt")
    }
  }
  // The stored cadence. Dropped when the prompt is cleared, and KEPT when only the heartbeat is off —
  // the panel has to read back the interval that switching it on again would use.
  function recurringIntervalMs(input: RecurringPromptWrite): number | null {
    if (input.prompt === null || input.intervalSeconds === undefined) return null
    return input.intervalSeconds * 1000
  }

  // A thread's ARMED one-off timers, in the shape the worker's tool reads back. Instants are epoch ms in
  // the table and ISO on the wire, converted here so the row, the delivered trailer and the tool's own
  // output all name the same string.
  // A thread's ARMED PR watchers, in the shape the worker's tool and the board both read. Each carries
  // the PR's last-polled checks/mergeability, so the tool's read-back and the resting card's row cannot
  // disagree about the same PR — they are one projection of one book.
  /** One command watch as the worker reads it back. Its last check rides along, because "armed, 14 checks,
   *  last one exited 127" is the difference between a wait that is healthy and one that never will pass. */
  function commandWatchView(w: CommandWatchRow): CommandWatchView {
    return {
      id: w.id,
      command: w.command,
      ...(w.description ? { description: w.description } : {}),
      every: formatCommandWatchDuration(w.every_ms),
      state: w.state,
      createdAt: new Date(w.created_at).toISOString(),
      expiresAt: new Date(w.expires_at).toISOString(),
      runs: w.runs,
      ...(w.last_run_at !== null && w.last_outcome
        ? { lastRun: { at: new Date(w.last_run_at).toISOString(), outcome: w.last_outcome, exitCode: w.last_exit, output: w.last_output ?? "" } }
        : {}),
      ...(w.kind === "monitor" ? { monitor: monitorStatusOf(w) } : {}),
    }
  }
  function armedCommandWatchViews(slug: string): CommandWatchView[] {
    return ctx.storage.listCommandWatches(slug, { armedOnly: true }).map(commandWatchView)
  }

  /** `frizzctl watch-run add` (2026-11-27): a workflow run by id or URL, or by commit and workflow. The
   *  rules are the PR watcher's — refuse what cannot be parsed or read, idempotent per run, a REQUIRED
   *  `for` clamped and the clamp reported, one shared cap — and three are its own: a run that already
   *  PASSED is refused (there is nothing left to wait for), one that already ended red is armed with its
   *  end recorded as told (a re-run may follow, and the answer says how it ended), and the ceiling is
   *  30 days, after which GitHub cancels a run still waiting on an environment. */
  async function addOwnRunWatch(input: { slug: string; target: string; for?: string; workflow?: string }) {
    const ref = parseRunRef(input.target)
    if (!ref) {
      throw new RpcRefusal(`\`${input.target}\` is not a workflow run I can watch — give owner/repo/actions/runs/123, a run URL, or owner/repo@<sha> with --workflow <file or name>`)
    }
    if (isRunIdRef(ref) && input.workflow) {
      throw new RpcRefusal(`\`--workflow\` goes with a commit target (owner/repo@<sha>); \`${input.target}\` already names its run, so drop \`--workflow\``)
    }
    if (!isRunIdRef(ref) && !input.workflow) {
      throw new RpcRefusal(`\`${input.target}\` names a commit, which several workflows run on — say which with \`--workflow <file or name>\` (e.g. \`--workflow test.yml\`)`)
    }
    if (input.for === undefined) throw new RpcRefusal("`--for` is required — a duration like `30m`, `6h` or `3d` (max 30d)")
    const asked = parseAwaitingDurationRaw(input.for)
    if (asked === null) throw new RpcRefusal(`\`for: ${input.for}\` is not a duration — give one like \`30m\`, \`6h\` or \`3d\` (max 30d)`)
    const forMs = Math.min(asked, RUN_WATCH_FOR_MAX_MS)
    const clampedFrom = asked > RUN_WATCH_FOR_MAX_MS ? { clampedFrom: input.for } : {}
    const armed = ctx.storage.listPrWatches(input.slug, { armedOnly: true })
    const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
    // IDEMPOTENT PER RUN, and per (commit, workflow) for the commit form — case-blind on owner and repo
    // as the PR watcher is. Asked before the probe, so a re-registration during a GitHub blip still
    // answers, and again after it with the commit and workflow resolved (a short sha, a workflow named
    // by its `name:`).
    const findExisting = (runId: number | undefined, sha: string | undefined, workflow: string | undefined) => armed.find((w) =>
      w.kind === "run" && sameName(w.owner, ref.owner) && sameName(w.repo, ref.repo) && (
        (runId !== undefined && w.number === runId) ||
        (sha !== undefined && workflow !== undefined && !!w.run_sha && w.run_sha.startsWith(sha.toLowerCase()) && sameName(w.run_workflow ?? "", workflowFileName(workflow)))
      ))
    const answer = (w: { id: string; owner: string; repo: string; number: number; run_sha?: string | null; expires_at: number | null }, alreadyArmed: boolean, extra: object = {}) => ({
      id: w.id,
      target: w.number > 0 ? runTarget(w.owner, w.repo, w.number) : runCommitTarget(w.owner, w.repo, w.run_sha ?? ""),
      alreadyArmed,
      expiresAt: new Date(w.expires_at ?? Date.now()).toISOString(),
      ...extra,
      watches: armedPrWatchViews(input.slug),
    })
    const early = isRunIdRef(ref) ? findExisting(ref.runId, undefined, undefined) : findExisting(undefined, ref.sha, input.workflow)
    if (early) return answer(early, true)
    if (armed.length >= PR_WATCH_MAX_ARMED) {
      throw new RpcRefusal(`this thread already watches ${armed.length} pull requests, issues and runs (the limit is ${PR_WATCH_MAX_ARMED}) — drop one first`)
    }
    const probe = await ctx.probeRun(ref, input.workflow)
    if (!probe.ok) throw unreadableWatchRefusal(input.target, "a workflow run", probe)
    const run = probe.run
    const late = run ? findExisting(run.id, probe.sha, probe.workflow) : probe.sha ? findExisting(undefined, probe.sha, probe.workflow) : undefined
    if (late) return answer(late, true)
    const conclusion = run?.status === "completed" ? run.conclusion?.toLowerCase() : undefined
    if (run && (conclusion === "success" || conclusion === "neutral" || conclusion === "skipped")) {
      throw new RpcRefusal(`${runTarget(ref.owner, ref.repo, run.id)}${run.name ? ` (${run.name}${run.runNumber ? ` #${run.runNumber}` : ""})` : ""} already passed — there is nothing left to wait for, so no watcher was armed`)
    }
    const now = Date.now()
    const id = `rnw_${randomUUID().replace(/-/g, "").slice(0, 12)}`
    ctx.storage.clearThreadDone(input.slug)
    ctx.storage.armPrWatch({
      id, slug: input.slug, kind: "run", owner: ref.owner, repo: ref.repo, number: run?.id ?? 0,
      createdAtMs: now, expiresAtMs: now + forMs,
      runSha: probe.sha ?? null, runWorkflow: probe.workflow ?? null, runNodeId: run?.nodeId ?? null,
      // A run that already ENDED RED was just told in this answer: its end is recorded as said, so the
      // first poll does not wake the worker to say it again. A re-run starts a new attempt and is followed.
      ...(run && conclusion ? { cursor: JSON.stringify({ report: 0, attempt: run.attempt ?? 1, red: [], holds: [], ended: `${run.attempt ?? 1}:${conclusion}` }) } : {}),
    })
    // The REST reading, so the read-back and the board say where the run stands before the first poll.
    if (run) publishGithubRunStatus(ctx.storage, runBookKey(ref.owner, ref.repo, run.id), restRunReading(run, now))
    ctx.board.refresh()
    const row = ctx.storage.getPrWatch(id)!
    return answer(row, false, clampedFrom)
  }

  /** A REST run (registration's probe) as a run book reading; the poll replaces it with the full one. */
  function restRunReading(run: RunProbeRun, nowMs: number): GithubRunStatus {
    const status = run.status === "completed" ? "completed" : run.status === "in_progress" ? "in_progress" : run.status === "waiting" ? "waiting" : "queued"
    return {
      status,
      ...(status === "completed" && run.conclusion ? { conclusion: run.conclusion.toLowerCase() } : {}),
      ...(run.name ? { workflow: run.name } : {}),
      ...(run.runNumber !== undefined ? { runNumber: run.runNumber } : {}),
      ...(run.attempt !== undefined ? { attempt: run.attempt } : {}),
      ...(run.url ? { url: run.url } : {}),
      ...(run.head ? { head: run.head } : {}),
      jobs: 0, done: 0, failing: [], held: [],
      polledAt: new Date(nowMs).toISOString(),
    }
  }

  function armedPrWatchViews(slug: string): PrWatchView[] {
    const github = readGithubStatusBook(ctx.storage.getSetting(GITHUB_STATUS_SETTING))
    const issues = readGithubIssueStatusBook(ctx.storage.getSetting(GITHUB_ISSUE_STATUS_SETTING))
    const runs = readGithubRunStatusBook(ctx.storage.getSetting(GITHUB_RUN_STATUS_SETTING))
    return ctx.storage.listPrWatches(slug, { armedOnly: true }).map((w) => {
      if (w.kind === "run") {
        const reading = w.number > 0 ? runs[runBookKey(w.owner, w.repo, w.number)] : undefined
        return {
          id: w.id,
          target: w.number > 0 ? runTarget(w.owner, w.repo, w.number) : runCommitTarget(w.owner, w.repo, w.run_sha ?? ""),
          kind: "run" as const,
          state: w.state,
          createdAt: new Date(w.created_at).toISOString(),
          ...(w.expires_at ? { expiresAt: new Date(w.expires_at).toISOString() } : {}),
          ...(reading ? { run: reading } : {}),
          ...(w.run_workflow ? { workflow: w.run_workflow } : {}),
        }
      }
      const target = `${w.owner}/${w.repo}#${w.number}`
      const kind = w.kind === "issue" ? "issue" as const : "pull" as const
      return {
        id: w.id,
        target,
        kind,
        state: w.state,
        createdAt: new Date(w.created_at).toISOString(),
        ...(w.expires_at ? { expiresAt: new Date(w.expires_at).toISOString() } : {}),
        ...(kind === "pull" && github[target] ? { github: github[target] } : {}),
        ...(kind === "issue" && issues[target] ? { issue: issues[target] } : {}),
      }
    })
  }

  // A thread's ARMED watches on its own running work, in the shape `watch`/`unwatch` read back.
  //
  // The LABEL is re-resolved from live telemetry on every read rather than stored beside the row. A
  // stored label would be a copy of a name the runtime owns, and it would go stale the moment the op
  // it names ends — leaving a read-back that confidently names work that is over. Re-resolving means
  // the label is either current or absent, and absent is the honest answer.
  // A stored question's spec, or undefined when the row predates a schema change or was written by
  // hand. Undefined is rendered as "unreadable" rather than thrown: one bad row must not blank a card
  // carrying three good ones.
  function parseQuestionSpec(spec: string): AskedQuestion | undefined {
    try {
      const parsed = AskedQuestionSchema.safeParse(JSON.parse(spec))
      return parsed.success ? parsed.data : undefined
    } catch {
      return undefined
    }
  }

  // One answer as the audit trail records it (audit.ts): what was chosen and typed, as digests. A
  // SECRET's value is not recorded at all, not even hashed — a short credential's SHA-256 would only
  // hand whoever reads the log something to brute-force.
  function answerDigest(slug: string, answer: AnswerQuestionsInput["answers"][number]): Record<string, unknown> {
    const q = ctx.storage.getThreadQuestion(answer.questionId)
    if (q?.thread_slug === slug && parseQuestionSpec(q.spec)?.secret) return { questionId: answer.questionId, secret: true }
    return {
      questionId: answer.questionId,
      ...(answer.chosen.length > 0 ? { chosen: textDigest(answer.chosen.join("\n")) } : {}),
      ...(answer.text ? { text: textDigest(answer.text) } : {}),
      ...(answer.followUps?.length ? { followUps: answer.followUps.length } : {}),
    }
  }

  function parseStoredAnswer(raw: string | null): SettledQuestionView["answer"] | undefined {
    if (!raw) return undefined
    try {
      const parsed = QuestionAnswerSchema.safeParse(JSON.parse(raw))
      return parsed.success ? parsed.data : undefined
    } catch {
      return undefined
    }
  }

  /** Bring this thread's ```question fences up to date BEFORE a call that reads its questions. The
   *  registrar normally runs on the tailer's next poll, which can be a second behind a worker that wrote a
   *  fence and then, in the same message, ran `frizzctl done` or `frizzctl unask` — the gate would judge a
   *  question set the worker has already changed. So read the transcript now and register what it holds. */
  function catchUpQuestionFences(slug: string): void {
    const row = ctx.storage.getSession(slug)
    if (!row) return
    try {
      ctx.tailer.tick()
    } catch {
      // the tailer reports its own tick failures; the registrar still reads whatever it already folded
    }
    syncQuestionFences(ctx.storage, {
      slug,
      spawnedAt: row.spawned_at,
      inheritedUntil: row.fork_cut_at ?? undefined,
      sightings: ctx.tailer.get(slug)?.questionSightings,
      autonomousGoal: autonomousGoal(row),
      childOf: parentTimeline(ctx.storage, row),
      signOffFile: keepsSignOffFile(row),
      faultBook: ctx.questionFaults,
    })
  }

  /** THE HUMAN'S TO-DO LIST AS ITS OWN WORKER EDITS IT (`frizzctl todo`, human-todos.ts). The list both
   *  writers made, merged as the board merges it, and the view the human sees. `catchUp` reads the
   *  transcript first, as catchUpQuestionFences does: a worker that rested on a `steps:` fence a second ago,
   *  or a sub-agent editing the list while its parent rests on one, must edit the list that fence made.
   *
   *  `steps` is what an edit starts from: the list as the human sees it, so a step a sign-off retired (a
   *  ```done or `frizzctl done`, which the view hides) is off it for good, as the board's own comment on
   *  retirement says, and an add that clears the done row cannot bring it back. */
  function ownHumanList(slug: string, catchUp: boolean): { steps: HumanStep[]; todos: HumanTodo[] } {
    if (catchUp) {
      try {
        ctx.tailer.tick()
      } catch {
        // the tailer reports its own tick failures; the list is then what it already folded
      }
    }
    const tele = ctx.tailer.get(slug)
    const merged = humanStepsNow(tele, ctx.storage.humanStepsBySlug().get(slug))
    const todos = humanTodoView(merged, ctx.storage.humanTodoTicksBySlug().get(slug), {
      finished: tele?.lastFence?.kind === "done",
      retiredAt: ctx.storage.getThreadDone(slug)?.doneAt,
    })
    const shown = new Set(todos.map((todo) => todo.id))
    const steps = (merged ?? []).map((step) => (step.listed && !shown.has(step.id) ? { ...step, listed: false } : step))
    return { steps, todos }
  }

  /** What `frizzctl signoff` reads of this project (sign-off-save.ts). */
  const signOffDeps: SaveSignOffDeps = {
    storage: ctx.storage,
    tailer: ctx.tailer,
    scheduler: ctx.scheduler,
    projectDir: ctx.project.dir,
    doneBlockers: (slug) => {
      const { blockingWatches, blockingAsks } = doneBlockers(slug)
      return [
        ...blockingWatches.map((w) => `- \`${w.id}\`, still running or armed: ${w.what}`),
        ...blockingAsks.map((ask) => `- \`${ask.id}\`, a question another thread is waiting on you to answer (\`frizzctl reply\`)`),
      ]
    },
    humanList: (slug) => {
      const { steps, todos } = ownHumanList(slug, false)
      return { steps, ticked: new Set(todos.filter((todo) => todo.done).map((todo) => todo.id)) }
    },
    askRefusal: (row) => {
      const parent = childOfRow(ctx.storage, row)
      if (parent) return `this is a child thread of «${parent.title}» (\`${parent.slug}\`), so a decision goes to that thread, not the human. Write it as prose in the sign-off: Frizz hands the sign-off to your parent.`
      const goal = autonomousGoal(row)
      return goal ? autonomousAskRefusal(goal) : undefined
    },
    archiving: (slug) => selfArchiveSlugs.has(slug),
  }
  /** On a thread that keeps its sign-off in a file, the older ways of saying one thing in it are refused, so the
   *  file stays the one place it is said. */
  function refuseOnSignOffFile(slug: string, instead: string): void {
    if (keepsSignOffFile(ctx.storage.getSession(slug))) throw new RpcRefusal(`this thread says it in its sign-off: ${instead}`)
  }

  const signOffAsks = (slug: string, q: ThreadQuestionRow): boolean =>
    questionFenceBlocks(ctx.storage.signOffVersion(slug)?.text ?? "").some(({ read }) => read.form === "ask" && read.id === q.handle?.toLowerCase())

  /** A question by the id the worker knows it by: its own fence id (a follow-up's resolves to the root it
   *  rides in), or the `qst_…` an `ask` minted. The NEWEST row carrying it: an id is free again once its
   *  question settles (question-fences.ts), so the older rows under it are settled history. */
  function findOwnQuestion(slug: string, id: string): ThreadQuestionRow | undefined {
    const want = id.trim().toLowerCase()
    return ctx.storage.listThreadQuestions(slug).findLast((q) => {
      if (q.id.toLowerCase() === want || q.handle?.toLowerCase() === want) return true
      const spec = parseQuestionSpec(q.spec)
      return spec ? questionHandles(spec).some((h) => h.toLowerCase() === want) : false
    })
  }

  // This thread's OPEN questions, in the shape the worker's read-back, the board and the card all use.
  function openQuestionViews(slug: string): RegisteredQuestionView[] {
    const out: RegisteredQuestionView[] = []
    for (const q of ctx.storage.listThreadQuestions(slug, { openOnly: true })) {
      const spec = parseQuestionSpec(q.spec)
      if (!spec) continue
      out.push(questionView(slug, q.id, spec, q.asked_at))
    }
    return out
  }

  function questionView(slug: string, id: string, spec: AskedQuestion, askedAtMs: number): RegisteredQuestionView {
    return {
      id,
      ...(spec.handle ? { handle: spec.handle } : {}),
      spec,
      askedAt: new Date(askedAtMs).toISOString(),
      ...(spec.secret ? { secretPath: secretFilePath(ctx.project.stateDir, slug, id) } : {}),
    }
  }

  /** Arming a Goal is the human (or the worker) saying "decide the rest yourself", so anything still
   *  waiting on an answer is now the worker's to settle. Dismissing them here rather than leaving them
   *  on the board is what stops a thread from being autonomous and blocked at the same time — a card
   *  nobody will answer, on a thread nobody is watching.
   *
   *  A DANGER-TAGGED QUESTION SURVIVES IT, exactly as it survives the human's x. Autonomy is consent to
   *  decide ordinary things; it is not consent to a force-push. `dismissThreadQuestion` is reached
   *  through the same path the x uses, so the rule lives in one place.
   *
   *  Returns how many were cancelled, so the caller can say so. */
  function cancelQuestionsForAutonomy(slug: string): number {
    const now = Date.now()
    let cancelled = 0
    for (const q of ctx.storage.listThreadQuestions(slug, { openOnly: true })) {
      const spec = parseQuestionSpec(q.spec)
      // A SECRET REQUEST SURVIVES IT TOO, for a plainer reason: there is nothing to decide. The worker
      // cannot invent a one-time code, so cancelling the request strands the work it was for.
      if (spec?.danger || spec?.secret) continue
      if (ctx.storage.dismissThreadQuestion(q.id, now)) cancelled++
    }
    return cancelled
  }

  /** Is this thread running AUTONOMOUSLY — told to keep going and decide for itself?
   *
   *  IT IS THE ARMED GOAL, and there is no separate switch. There WAS one: a `recurring_pause_on_questions`
   *  column shown in the footer as "Autonomous mode", deleted 2026-08-16 because arming a Goal already IS
   *  that consent (maintainer). Collecting it twice only bought a way to
   *  get it wrong, and plans/rest-by-registration.md keeps that shape — one control, the prompt as its
   *  payload — rather than restoring the switch.
   *
   *  THE REST TRIGGER SPECIFICALLY, not any armed prompt. Its whole semantic is "you stopped — is there
   *  more?", which is the sentence that makes a worker keep going on its own. A heartbeat says "it has
   *  been an hour" and a compaction prompt says "here is what you forgot"; neither tells anybody to
   *  decide anything, so neither should silence a question. */
  function autonomousGoal(row: SessionRow): string | undefined {
    if (row.recurring_on_rest !== 1) return undefined
    const prompt = row.recurring_prompt?.trim()
    return prompt ? prompt : undefined
  }

  function armedOwnWatchViews(slug: string): OwnWatchView[] {
    const tele = ctx.tailer.get(slug)
    return ctx.storage.listThreadWatches(slug, { armedOnly: true }).map((w) => {
      const live = resolveLiveWatchTarget(tele, w.target)
      return {
        id: w.id,
        kind: w.kind,
        target: w.target,
        ...(live?.label ? { label: live.label } : {}),
        createdAt: new Date(w.created_at).toISOString(),
        expiresAt: new Date(w.expires_at).toISOString(),
      }
    })
  }

  function armedTimerViews(slug: string): ThreadTimerView[] {
    return ctx.storage.listThreadTimers(slug, { armedOnly: true }).map((t) => ({
      id: t.id,
      prompt: t.prompt,
      ...(t.description ? { description: t.description } : {}),
      fireAt: new Date(t.fire_at).toISOString(),
      state: t.state,
      createdAt: new Date(t.created_at).toISOString(),
    }))
  }

  // Fold ONE superseded single-trigger worker write onto the merged recurring-prompt row, PRESERVING the
  // trigger it does not own. The old stop hook and heartbeat were independent features, so a worker still
  // driving the old tools has to be able to arm or stop either one without silently disarming the other —
  // and it cannot see the merged row to know it is doing so. The single shared TEXT is the one thing the
  // merge cannot preserve: whichever legacy call last supplied words wins. That is the documented cost of
  // collapsing two texts into one, not a defect of this alias.
  function applyLegacyWorkerTrigger(
    slug: string,
    trigger: "rest" | "schedule",
    write: { prompt: string | null; enabled: boolean; intervalSeconds?: number },
  ): void {
    const row = ctx.storage.getSession(slug)
    if (!row) throw new Error(`thread ${slug} is not registered`)

    const otherOn = trigger === "rest" ? row.recurring_on_schedule === 1 : row.recurring_on_rest === 1
    // The post-compaction trigger is preserved verbatim across a legacy write. These aliases exist for
    // workers running the PRE-MERGE two-feature tools, which predate SOURCE 7 entirely — such a call
    // cannot have an opinion about a trigger it has never heard of, so it must not switch one off.
    const compactOn = row.recurring_on_compact === 1
    // The cadence the row already carries, in the seconds the shared validator speaks. Read back even
    // while the HEARTBEAT is off, because arming the stop hook must not drop the interval the panel
    // needs to switch the heartbeat back on.
    const storedSeconds = row.recurring_interval_ms ? Math.round(row.recurring_interval_ms / 1000) : undefined
    const on = write.enabled && write.prompt !== null

    // Keep the parked text when this mechanism goes off but the other is still armed: clearing the row
    // there would disarm a mechanism this call never mentioned.
    const prompt = on ? write.prompt : otherOn || compactOn ? row.recurring_prompt ?? null : null
    const next: RecurringPromptWrite = prompt === null
      // No text, no mechanisms — one armed over an empty prompt is a row the scheduler cannot fire.
      ? { prompt: null, stopHook: false, heartbeat: false, postCompaction: false }
      : {
        prompt,
        stopHook: trigger === "rest" ? on : otherOn,
        heartbeat: trigger === "schedule" ? on : otherOn,
        postCompaction: compactOn,
        intervalSeconds: trigger === "schedule" && on ? write.intervalSeconds : storedSeconds,
      }

    assertRecurringPromptArmable(next, row)
    if (!ctx.storage.setRecurringPromptBySlug(slug, {
      prompt: next.prompt,
      stopHook: next.stopHook,
      heartbeat: next.heartbeat,
      postCompaction: next.postCompaction,
      intervalMs: recurringIntervalMs(next),
      armedAt: new Date().toISOString(),
    })) {
      throw new Error(`thread ${slug} could not be updated`)
    }
    ctx.board.refresh()
  }

  // Can this exact sub-agent be steered RIGHT NOW? Returns the session to address, or null. Every
  // condition below is load-bearing and each was measured rather than assumed:
  //
  //  - the row must be a BROKER-backed claude thread. Steering rides an addressed input message on
  //    the live SDK stream, which only the broker daemon has. A LEGACY (pre-cutover) claude row has no
  //    such channel; a codex row's children are spawned inside codex's own process and the app-server
  //    protocol exposes no per-child address at all (`turn/steer` addresses a THREAD, and a codex
  //    child's thread is not one this app-server connection started).
  //  - the child must be DIRECT (this session's own Agent-tool dispatch, not a grandchild resolved
  //    through the descendant sidecar and not a background shell) — the CLI only knows tool_use ids
  //    its own main thread issued. MEASURED, not assumed (`_live_broker_steer_depth.mts`, 2026-07-30):
  //    an input frame addressed to a GRANDCHILD's dispatch id is not routed to it and does not fail —
  //    the unknown `parent_tool_use_id` is silently ignored and the frame lands on the top-level
  //    session's MAIN thread as an ordinary `promptSource:"sdk"` user turn. Lifting this gate would
  //    therefore not steer the grandchild; it would HIJACK THE WORKER'S TURN with text meant for
  //    someone else. (In that run the token did reach the grandchild — because the root model read the
  //    misdelivered steer and chose to relay it down with SendMessage, root → child → grandchild. A
  //    model being helpful is not a transport, and nothing may be built on it.)
  //  - the child must be RUNNING. `stale` means frizz has seen no output for a long while and the
  //    completion record was probably missed; addressing a finished child MISDELIVERS to the parent's
  //    main thread rather than failing, so "probably finished" has to be treated as finished.
  //  - the PARENT's own main-thread turn must be IDLE. The CLI's addressed routing only exists at the
  //    input boundary: an input frame arriving while a main-thread turn is IN FLIGHT is enqueued on
  //    the main input queue — addressing and all — and then absorbed into the PARENT's running turn
  //    (`queue-operation` enqueue → remove `reason:"absorbed_mid_turn"` in the session JSONL), so the
  //    parent obeys text aimed at its child. Measured both ways on claude 2.1.251
  //    (_live_broker_steer.mts: parent idle → the child and only the child obeyed;
  //    _live_broker_steer_busy.mts: parent mid-turn → the parent absorbed it and the child never saw
  //    it — the exact misdelivery the operator hit 2026-09-02). The fold's `turn` reading is the same
  //    authority the board's working shimmer reads; "in-flight" here means a steer would be absorbed.
  //
  // A residual race remains and cannot be closed from outside the CLI: a child may settle between
  // this check and the daemon's read of the frame, and there is no receipt to tell us — and the same
  // race exists in miniature for the turn gate (the parent may START a turn between this check and
  // the daemon's read; the window is sub-second where the misdelivery it closes was open-ended). It is narrow
  // (a broker row retires a child on the SDK's own task_notification, not on a mtime timeout) and it
  // is the reason the drawer's composer disappears the instant the child stops running.
  // `note` is the sentence the drawer shows in place of the prompt box, and it is composed HERE —
  // next to the code that knows the actual reason — rather than re-derived from a boolean by a client
  // that would have to guess. Null note = nothing worth saying (a settled child's transcript already
  // reads as finished; a banner there would be noise).
  function subAgentSteerable(slug: string, id: string): { sessionId: string } | { sessionId: null; note: string | null } {
    const blocked = (note: string | null) => ({ sessionId: null, note })
    const info = ctx.tailer.subAgent(slug, id)
    if (!info) return blocked(null)
    if (info.state !== "running") return blocked(null)
    if (!info.direct) return blocked("Only sub-agents this thread dispatched itself can be steered — this one belongs to another agent.")
    const row = ctx.storage.getSession(slug)
    if (!row) return blocked(null)
    // A child is a session of its own, so a prompt reaches it directly, and its parent's turn has no say.
    if (row.backend === "opencode") return info.taskId && ctx.opencodeBridge ? { sessionId: row.session_id } : blocked(null)
    if (row.backend === "codex") return blocked("Codex runs its sub-agents inside its own process and exposes no way to address one, so this child can't be steered from here.")
    if (row.backend === "antigravity") return blocked("Antigravity runs its sub-agents inside its own process and exposes no way to address one, so this child can't be steered from here.")
    if (row.claude_runtime !== "broker" || !ctx.claudeBroker) {
      return blocked("Steering a sub-agent needs the Claude session broker; this thread predates it.")
    }
    // LAST, because it is the one transient refusal: the structural notes above are permanent facts
    // about the child, while this one clears on its own the moment the thread rests — and the drawer
    // re-reads steerability on every transcript push, so the prompt box comes back by itself.
    if (ctx.tailer.get(slug)?.turn === "in-flight") {
      return blocked("The thread is working on its own turn right now, and a steer sent mid-turn is delivered to the thread instead of this sub-agent. The box comes back when the thread rests.")
    }
    return { sessionId: row.session_id }
  }

  // Can frizz END this live op, and if not, why not — for a sub-agent AND for a background shell.
  //
  // A SHELL used to be refused here categorically: "frizz tracks a background shell by reading the
  // worker's transcript and holds no handle on its process". That was measured wrong. A background
  // `Bash` is a TASK in the very registry `Query.stopTask` addresses — the SDK's own
  // `backgroundTasks()` says as much ("Bash commands and subagents") — and frizz has been recording its
  // task id all along, off the launch ack ("Command running in background with ID: …") and off the
  // `task_started` stream. `backend/_live_shell_stop.mts` drove the production path end to end: the
  // shell's OS process was gone within a second of the stop and the row left the board on its own.
  // The maintainer's case for this is the 24-hour wedged watcher with no way to clear it.
  //
  // Only two things differ between the two kinds, and both are handled below rather than by forking
  // the function: the LIVENESS reading, and the noun in every refusal.
  // A CODEX background exec, resolved by the id its row carries — which for codex IS the `processId`
  // the kill needs (see tailer.ts codexBgShellViews: there is exactly one handle and no correlation
  // step). Undefined for every other kind of row, so the Claude path below is reached unchanged.
  //
  // It reads the BOARD's live shell list rather than the fold, because that list IS the app-server's
  // item stream — a codex exec's processId never reaches the rollout frizz folds (measured in
  // backend/_live_codex_bgterm_match.mts, where the rollout-projected row carried no handle at all).
  function codexShellTarget(slug: string, id: string): { sessionId: string; processId: string; label: string } | undefined {
    if (!ctx.codexAppServer) return undefined
    const row = ctx.storage.getSession(slug)
    if (!row || row.backend !== "codex" || row.codex_runtime !== "app-server") return undefined
    const shell = ctx.tailer.get(slug)?.bgShells?.find((entry) => entry.id === id && entry.state === "running")
    if (!shell) return undefined
    return { sessionId: row.session_id, processId: id, label: shell.label }
  }

  // What the codex worker is told when frizz kills one of its background commands. Same sentence as the
  // Claude one and for the same measured reason — neither provider tells its agent. Codex's silence is
  // structural: completion there is POLLED, never pushed, so a killed exec's next `wait` reads
  // "Script completed / output:''", which is indistinguishable from a clean finish (verified in
  // backend/_live_codex_bgterm.mts). Delivered through `thread/inject_items`, the one channel that
  // appends to the model's visible history without starting a turn.
  function shellStopNotice(label: string): string {
    return `[frizz] The operator stopped your background command ${JSON.stringify(label)} from the Frizz dashboard. It is no longer running and will never report a result — do not wait on it or poll it again.`
  }

  // Apply the operator's retirements to a transcript page. Two surfaces render a background op and BOTH
  // have to hear about the ×: the board row (the tailer drops it on the click and remembers it durably)
  // and the transcript, which is derived from a `tool_use` whose terminal partner never arrives. Miss
  // this one and the ops strip simply redraws the row from the transcript side — with no × on it,
  // because a transcript-only row has nothing to address a stop at.
  function retireOpsInPage(slug: string, page: TranscriptPage): TranscriptPage {
    const retired = retiredOpsFor(ctx.storage, slug)
    // A dead OWNER retires every still-pending background card on the thread, for the same reason and
    // more strongly than the × retires one: those ops are children of the process that is gone. Read
    // from the tailer, which already answers this once per tick for all three runtimes — a legacy row's
    // long-gone worker as well as a dead broker daemon. Asking the broker bridge directly, as this first
    // did, was both a second implementation of the same question and blind to every non-broker row.
    const gone = ctx.tailer.ownerGone?.(slug) ?? false
    // Every page leaves through here, so it is where each picture's size rides out (image-size.ts): to a
    // read-and-answer caller, only for the files it may open (remote-reads.ts), as /local-image serves them.
    const confined = accessOf(currentRequestOrigin()) === "read-and-answer"
    const dirs = confined ? remoteProjectDirs(ctx.project.dir) : []
    const mayRead = confined ? (path: string) => remoteReadablePath(path, dirs) : undefined
    const sized = { ...page, messages: projectTranscriptImageSizes(page.messages, { dir: ctx.project.dir, home: homedir() }, mayRead) }
    if (retired.size === 0 && !gone) return sized
    return { ...sized, messages: projectRetiredBackgroundOps(sized.messages, retired, gone) }
  }

  function subAgentStoppable(slug: string, id: string): { sessionId: string; taskId: string; shell: boolean } | { sessionId: null; note: string | null } {
    const blocked = (note: string | null) => ({ sessionId: null, note })
    const info = ctx.tailer.subAgent(slug, id)
    if (!info) return blocked(null)
    const shell = ctx.tailer.backgroundShell?.(slug, id)
    const noun = shell ? "background shell" : "sub-agent"
    // A shell has NO staleness ceiling — its entry clears on a terminal notification, so a watcher that
    // has printed nothing for a day is still `running`, not `stale`. Read the shell's own state, which
    // says exactly that; `info.state` runs it through the sub-agent staleness rule and would report
    // "stale" for precisely the wedged shell this control exists to kill.
    //
    // What a shell DOES have is the OS's verdict (tailer shellIsGone, since 2026-08-19): one nobody holds
    // open is gone, and the board's row for it reads `stale`. The lookup above does not carry that
    // verdict, so a dead shell passed as running and the × attempted a real stop — which threw when no
    // daemon held the session (leaving the row the × exists to clear), and otherwise told the worker a
    // kill that never happened. Nothing is running to stop, so the × CLEARS it, as the client promises
    // for a stale row (lib/dismissChildOp.ts).
    const shellGone = shell !== undefined && ctx.tailer.get(slug)?.bgShells?.find((s) => s.id === id)?.state === "stale"
    if (!(shell ? shell.state === "running" && !shellGone : info.state === "running")) return blocked(null)
    const row = ctx.storage.getSession(slug)
    if (!row) return blocked(null)
    if (row.backend === "opencode") {
      if (shell) return blocked("OpenCode ends a shell through the agent that started it, so this one can't be stopped from here.")
      if (!info.taskId || !ctx.opencodeBridge) return blocked(null)
      return { sessionId: row.session_id, taskId: info.taskId, shell: false }
    }
    if (row.backend === "codex") {
      return blocked(shell
        ? "Codex runs its background commands inside its own process and exposes no way to end one, so this shell can't be stopped from here."
        : "Codex does not expose per-sub-agent interruption to Frizz, so this child can't be stopped from here.")
    }
    if (row.backend === "antigravity") {
      return blocked(shell
        ? "Antigravity runs its background commands inside its own process and exposes no way to end one, so this shell can't be stopped from here."
        : "Antigravity does not expose per-sub-agent interruption to Frizz, so this child can't be stopped from here.")
    }
    if (row.claude_runtime !== "broker" || !ctx.claudeBroker) {
      return blocked(`Stopping a ${noun} needs the Claude session broker; this thread predates it.`)
    }
    if (!info.taskId) return blocked(`This ${noun} did not publish the task identifier needed to stop it.`)
    return { sessionId: row.session_id, taskId: info.taskId, shell: Boolean(shell) }
  }

  // TELL THE WORKER ITS SHELL WAS KILLED — the half the provider does not do for us.
  //
  // Measured (backend/_live_shell_stop_notice.mts, 2026-08-01) on a real session: stopping a SUB-AGENT
  // injects a `<task-notification>` user record the model reads and acts on ("the sub-agent was stopped
  // before it finished, so it never reported back"). Stopping a background SHELL injects NOTHING — the
  // transcript gains not one record — and asked afterwards the model still believed its shell was
  // "presumably still running … I have received no completion notification". A worker left waiting on a
  // watcher frizz already killed is the exact stall the × is meant to end, so frizz supplies the missing
  // notice itself. Shell-only, deliberately: adding one on the sub-agent path would say it twice.
  //
  // `[frizz]` is the established prefix for a machine notice to a worker — transcript.ts NOISE_PREFIXES
  // keeps it out of the human's chat, so this reaches the model without becoming a bubble the operator
  // never typed.
  //
  // NEVER cold-starts a process. `stopSubAgent` already requires a daemon this bridge holds live, but a
  // daemon can die in the gap, and `followUp` would then resume a whole `claude` from disk purely to
  // announce a kill. The liveness check keeps the worst case at "nobody was there to tell", which is
  // reported rather than hidden.
  //
  // `label` is read BEFORE the kill by the caller: the worker's own description of the shell ("Watching
  // CI") is what it will recognise, and the row it comes from is retired moments later.
  async function noticeShellStopped(slug: string, label: string): Promise<string | null> {
    const bridge = ctx.claudeBroker
    const row = ctx.storage.getSession(slug)
    if (!bridge || !row) return "The worker could not be told — the Claude session broker is unavailable."
    if (!bridge.isDaemonAlive(row.session_id)) return "The worker was not told — its session is no longer running."
    try {
      await bridge.followUp({
        // `isDaemonAlive` above is a check, not a hold: the daemon can exit before this frame lands,
        // and followUp then COLD-RESUMES rather than failing. It comes back as the worker it was, so a
        // notice that loses the race cannot be the thing that rebuilds it at Claude's `default`, or with
        // no worker contract, which the daemon it forks would then keep for every later message.
        ...claudeResumeOptions(row, ctx.project.dir, ctx.getSettings()),
        threadSlug: slug,
        sessionId: row.session_id,
        text: `${shellStopNotice(label)} Whatever it wrote before the kill is still readable in its output file.`,
        // Frizz's own notice, not the operator's reply to anything: an open card stays open.
        keepOpenCards: true,
      })
      return null
    } catch (error) {
      return `The worker could not be told: ${error instanceof Error ? error.message : String(error)}`
    }
  }

  // A native OpenCode row as the bridge names it.
  function opencodeRefOf(row: SessionRow) {
    const selected = opencodeModelRef(row.model)
    return {
      threadSlug: row.slug, sessionId: row.session_id, cwd: ctx.project.dir, opencodeSessionId: row.agent_session_id ?? "",
      mode: opencodeModeOf(row.permission_mode), ...(selected ? { model: selected } : {}),
    }
  }

  // A title set in Frizz is the session's title in the person's other OpenCode clients too. Only a failed
  // courtesy, so it never fails the rename.
  function syncOpencodeTitle(slug: string, title: string): void {
    const row = ctx.storage.getSession(slug)
    if (row?.backend !== "opencode" || !row.agent_session_id || !ctx.opencodeBridge) return
    void ctx.opencodeBridge.rename(opencodeRefOf(row), title).catch(() => {})
  }

  // STOP A SUBTREE, NOT A ROW — the shared body behind both stop paths (the drawer's button and the ×).
  //
  // `stopTask` ends exactly the task it names, and the registry behind it is flat and session-wide, so
  // a sub-agent's own fan-out is NOT covered by its parent's id. Stopping only the named agent leaves
  // its children running, and that same flatness delivers their completions to the SESSION's main loop
  // — so the orphans keep spending tokens and then report into the ROOT thread, attributed to an agent
  // the operator watched die (maintainer, 2026-07-31, on nub session a0c5fba3). The subtree walk is the fix; the ORDER is the
  // rest of it.
  //
  //  · DEEPEST FIRST, then the target last. A still-running agent can dispatch another child between
  //    two sequential stops, so bottom-up leaves no window in which a fresh grandchild outlives an
  //    already-stopped parent.
  //  · A DESCENDANT stop that throws is COUNTED, never swallowed and never fatal. The common cause is
  //    benign — it settled between the sidecar read and the stop — but a genuine failure means live
  //    work frizz failed to end, and the operator has to hear that rather than read "stopped" over it.
  //  · The TARGET's stop still throws through to the caller, which is what keeps `stopBackgroundOp`
  //    from retiring a row whose work is still going.
  //  · A SHELL has no subtree — its dispatch leaves no sidecar, so `subAgentDescendantTasks` answers
  //    empty and the loop is skipped. What it has instead is the NOTICE, fired here rather than at each
  //    call site so no stop path can ever kill a shell silently.
  async function stopSubAgentSubtree(
    slug: string,
    id: string,
    target: { sessionId: string; taskId: string; shell?: boolean },
  ): Promise<{ descendantsStopped: number; descendantsFailed: number; noticeFailed: string | null }> {
    // A child session takes an interrupt, and OpenCode's foreground sub-agents go one level deep by default.
    if (ctx.storage.getSession(slug)?.backend === "opencode") {
      const stopped = await ctx.opencodeBridge?.stopChild(slug, target.sessionId, target.taskId)
      if (!stopped) throw new Error("This sub-agent is no longer running, so it can't be stopped")
      return { descendantsStopped: 0, descendantsFailed: 0, noticeFailed: null }
    }
    const bridge = ctx.claudeBroker
    if (!bridge) throw new Error("Claude session broker is unavailable; cannot stop this sub-agent")
    // Read the shell's own name for itself while its row is still live — the notice below is delivered
    // after the kill, by which point the row it came from is on its way out of tracking.
    const shellLabel = target.shell
      ? ctx.tailer.get(slug)?.bgShells?.find((s) => s.id === id)?.label ?? ctx.tailer.backgroundShell?.(slug, id)?.command ?? "(unnamed)"
      : undefined
    let descendantsStopped = 0
    let descendantsFailed = 0
    for (const taskId of ctx.tailer.subAgentDescendantTasks?.(slug, id) ?? []) {
      try {
        await bridge.stopSubAgent({ threadSlug: slug, sessionId: target.sessionId, taskId })
        descendantsStopped++
      } catch {
        descendantsFailed++
      }
    }
    await bridge.stopSubAgent({ threadSlug: slug, sessionId: target.sessionId, taskId: target.taskId })
    // AFTER the kill, never before: the notice states the shell is already dead, and a stop that throws
    // must not leave a worker believing work ended that is still burning. A notice that fails to land
    // is reported, not thrown — the process IS dead by this line, and turning that into an error the
    // client reads as "the stop failed" would leave the row on the board over a delivery problem.
    const noticeFailed = shellLabel === undefined ? null : await noticeShellStopped(slug, shellLabel)
    return { descendantsStopped, descendantsFailed, noticeFailed }
  }

  // FAILURE ONLY. A successful fan-out is already fully described by `descendantsStopped`, and saying
  // it twice on the wire invites the two to drift; the note exists for the one thing a count cannot
  // express — a descendant frizz asked to stop and could not, which is live work the operator is about
  // to lose sight of when the row leaves the board. A shell notice that did not land joins it on the
  // same terms: the operator believes the worker was told, and only this says otherwise.
  function subtreeNote(result: { descendantsFailed: number; noticeFailed?: string | null }): string | null {
    const { descendantsFailed, noticeFailed } = result
    const parts: string[] = []
    if (descendantsFailed > 0) parts.push(`${descendantsFailed} descendant${descendantsFailed === 1 ? "" : "s"} could not be stopped and may still be running.`)
    if (noticeFailed) parts.push(noticeFailed)
    return parts.length > 0 ? parts.join(" ") : null
  }

  // Every interaction RPC re-derives the project from this server and binds the requested slug to the
  // CURRENT registered session id. Foreign transcripts have no registry row; a stale page holding a
  // replaced session id fails closed instead of reading or answering the replacement's requests.
  function interactionScope(slug: string, sessionId: string) {
    const row = ctx.storage.getSession(slug)
    if (!row || row.session_id !== sessionId) throw new Error("interaction is not available for this project session")
    return { projectId: ctx.project.id, threadSlug: slug, sessionId }
  }

  // Add only the provider-neutral action effect needed by a client. Adapter delivery rows contain
  // transport ids, durable provider responses, and context that must never cross the RPC boundary.
  // A terminal journal row wins and carries no delivery effect; pending/terminal disagreement fails
  // closed as reconnect-required rather than resurrecting buttons.
  function interactionForRead(
    scope: ReturnType<typeof interactionScope>,
    interaction: InteractionRecord,
  ): InteractionRecord {
    if (interaction.lifecycle !== "pending") return interaction
    const delivery = ctx.interactions.providerDelivery(scope, interaction.id)
    if (!delivery) return interaction
    const effect = delivery.state === "queued" || delivery.state === "sent"
      ? "sending" as const
      : delivery.state === "awaiting-user" &&
          ctx.codexAppServer?.ownsInteraction(scope, interaction.id) === true
        ? "awaiting-user" as const
        : "reconnect-required" as const
    return { ...interaction, delivery: { effect } }
  }

  // Resolve the repo owner/name for a GitHub call. A POSITIVE cache short-circuits while the remotes
  // it was resolved under are unchanged (no gh call — the common path; see cachedRepo). A null/absent
  // cache is NOT trusted: it can be the boot race (cache not resolved yet) OR an unauthed-at-boot
  // detection (`gh repo view` needs auth), so fall back to a live ghRepo and WARM the cache on success
  // — this makes a post-boot sign-in from Settings light up the feature without a server restart. Never throws (ghRepo swallows failures → null).
  // `installed` is boot-cached like the repo — and, like the repo, a cached NEGATIVE is not trusted.
  // A `gh --version` that timed out at boot (busy machine, cold keyring), or a gh installed after
  // frizz started, would otherwise hide the whole GitHub feature for the process lifetime with no way
  // back but a restart. A positive is stable, so this re-probes only while the answer is still no —
  // and a missing binary fails as an instant ENOENT spawn, not a network call.
  async function resolveInstalled(): Promise<boolean> {
    if (ctx.github?.installed) return true
    const live = await ghInstalled()
    if (live) ctx.github = { inRepo: false, nameWithOwner: null, ...ctx.github, installed: true }
    return live
  }

  // The cached repo name, while the checkout's remotes are still the ones it was resolved under. A
  // repo moved to another org gets a new remote URL, and until 2026-11-17 the cache went on naming the
  // old repo for the life of the process. GitHub's other APIs follow a moved repo, but search refuses
  // its old name, so Reylo's picker read "Couldn't load issues" after its move from colinhacks to
  // reylosql until a restart. One local `git config` read per call is the price; gh runs only when the
  // remotes changed. `fresh` asks gh whatever the remotes say: githubList's retry, for a repo moved
  // with its remote still naming the old place, which no local read can see.
  function cachedRepo(remotes: string | undefined): string | null {
    const cache = ctx.github
    if (!cache?.nameWithOwner) return null
    // git did not answer (a timeout on a loaded machine): keep the name rather than spend gh on it.
    return remotes === undefined || remotes === cache.remotes ? cache.nameWithOwner : null
  }

  async function resolveRepo(opts: { fresh?: boolean } = {}): Promise<string | null> {
    const remotes = await gitRemoteConfig(ctx.project.dir)
    const cached = opts.fresh ? null : cachedRepo(remotes)
    if (cached) return cached
    const live = await ghRepo(ctx.project.dir)
    if (live) {
      ctx.github = { installed: true, inRepo: true, nameWithOwner: live, ...(remotes !== undefined ? { remotes } : {}) }
      return live
    }
    // gh could not answer. That is USUALLY "not a GitHub repo", but it is also what a network blip
    // looks like — `gh repo view` is a GraphQL call — so fall back to the local git remote before
    // hiding the feature. Deliberately NOT cached: gh stays the authority, and the next query
    // re-probes it, so an outage never freezes a locally-derived name onto the process.
    return await gitGithubRemote(ctx.project.dir)
  }

  const procedures = {
    board: query({
      output: BoardSnapshot,
      handler: () => ctx.board.snapshot(),
    }),

    // The board AS OF a point in its delta stream — what a page reads before asking /ws for the deltas
    // after `seq` (app-socket.ts, the board topic). HTTP rather than the socket because the board is the
    // one big payload: gzipped here, and received by the browser off the main thread, where the same
    // 14MB as one socket message cost ~350ms of it (2026-10-14).
    boardState: query({
      output: BoardState,
      handler: async () => {
        const { board, seq } = await ctx.board.snapshotState()
        // Less its Done threads past the newest DONE_WINDOW (board-window.ts): the page reads the rest
        // with `boardDone` and `boardThreads` below.
        return { board: windowBoard(board), seq, bootId: ctx.bootId }
      },
    }),

    // The Done threads a page's board left out (BoardSnapshot.olderDone): the next page of them as the
    // Done list is scrolled, or the ones the command palette's search names. Read off the whole board,
    // so a thread archived since the page's read is simply in its place.
    boardDone: query({
      input: BoardDoneInput,
      output: BoardDonePage,
      handler: async ({ input }) => {
        const board = await ctx.board.snapshot()
        return input.query !== undefined ? doneMatching(board, input.query, input.limit, input.before) : doneAfter(board, input.before, input.limit)
      },
    }),

    // The threads of every OTHER open project whose name holds the query: what ⌘K on a project's page finds
    // past its own board, so its search is of all of Frizz and not of the project it was opened in
    // (maintainer 2026-12-23). One read for all of them, off the boards' cached snapshots, where All projects
    // holds every board on the page and asks each server for its older Done threads.
    searchThreads: query({
      input: ThreadSearchInput,
      output: ThreadSearchResult,
      handler: async ({ input }) => {
        const boards = await readBoards(otherOpenProjects())
        return threadsNamed(boards.map(({ project, threads }) => ({ project: project.slug, threads })), input.query, input.limit, input.offset)
      },
    }),

    // The OUTSIDE sessions the board does not show — older than its day, or past its cap — whose title
    // holds every word of the query: the command palette's "Older sessions". Newest first, paged.
    searchSessions: query({
      input: SessionSearchInput,
      output: SessionSearchResult,
      handler: async ({ input }) => {
        const lists = await Promise.all(searchedProjects(input.elsewhere).map(async ({ project, tailer }) => {
          const named = input.elsewhere ? { project: projectSlugOf(project.id) } : {}
          return (await offBoardSessions(tailer).catch(() => [])).map((s) => ({ ...s, ...named }))
        }))
        const page = searchHistory<HistorySession & { project?: string }>(lists.flat().sort(newestFirst), input.query, input.limit, input.before)
        return {
          sessions: page.sessions.map((s) => ({ ...olderSessionView(s), ...(s.project ? { project: s.project } : {}) })),
          ...(page.next ? { next: page.next } : {}),
        }
      },
    }),

    // Put one of those sessions on the board, whatever its age, as the read-only outside thread a fresh one
    // is; a message to it then adopts it exactly as it adopts a fresh one (promoteExternalSession). Only an
    // id the history ITSELF lists for this project is taken, for the same reason that adoption only takes
    // a session the tailer lists: a caller cannot name an arbitrary uuid onto the board.
    openSession: mutation({
      input: OpenSessionInput,
      output: OpenSessionResult,
      handler: async ({ input }) => {
        if (ctx.tailer.foreignIds().includes(input.id)) return { slug: input.id }
        const listing = sessionHistory()
        const found = listing && (await listing.list()).find((s) => s.id === input.id)
        if (!found || !ThreadSlug.safeParse(found.id).success) throw new Error("No outside session of this project has that id")
        const tailer = ctx.tailer
        if (!tailer.keepForeign) throw new Error("This server cannot open older sessions")
        // A session a live Claude Code process holds is still running, whatever its transcript's age says:
        // refused before it is kept, so the board's kept set is not touched at all.
        if (found.backend === "claude" && tailer.heldByLiveProcess?.(found.id)) throw new Error("That session is still running in its terminal")
        tailer.keepForeign({
          id: found.id,
          path: found.path,
          backend: found.backend,
          // Codex's own name lives in a sidecar the fold cannot see, so it rides with the entry, as the scan
          // hands it over. Claude names itself inside the transcript, which the fold reads.
          ...(found.backend === "codex" && !found.titleAuto ? { title: found.title } : {}),
        })
        // Answer once the tailer has read it and it is at rest, which is when the board lists it. One that is
        // still working in its terminal (it changed within the hour and its turn is open), or that the tailer
        // cannot read, is let go again, so the search offers it for another try, and the caller is told.
        if (await settlesAtRest(found.id)) {
          tailer.confirmKept?.(found.id)
          return { slug: found.id }
        }
        tailer.dropKept?.(found.id)
        throw new Error("That session is still running in its terminal")
      },
    }),

    // THREADS FOUND BY WHAT WAS SAID IN THEM, for the command palette (transcript-search.ts; opt-in,
    // Settings.transcriptSearch). This board's threads and outside sessions, or every other open project's,
    // best match first, a page at a time. A thread the index still holds but the board no longer does is left out.
    searchMessages: query({
      input: MessageSearchInput,
      output: MessageSearchResult,
      handler: async ({ input }) => {
        const search = ctx.transcriptSearch?.()
        if (!search?.enabled()) return { state: "off" as const, hits: [] }
        const offset = input.offset ?? 0
        const open = searchedProjects(input.elsewhere)
        const found = await search.search({ projects: open.map((o) => o.project.id), query: input.query, limit: input.limit, offset })
        const state = search.status().state
        if (!found) return { state, hits: [] }
        const hits = await titledHits(open, found.hits)
        const views = hits.map(({ hit, title, older, archived, project }) => ({
          slug: hit.slug,
          ...(input.elsewhere ? { project: projectSlugOf(project.id) } : {}),
          title,
          ...(archived ? { archived } : {}),
          ...(hit.sourceId ? { sourceId: hit.sourceId } : {}),
          ...(older ? { olderSession: olderSessionView(older) } : {}),
          role: hit.role,
          ...(hit.at ? { at: hit.at } : {}),
          snippet: { text: hit.snippet, marks: hit.marks },
          matches: hit.matches,
        }))
        const end = offset + found.hits.length
        return { state, hits: views, ...(end < found.total ? { next: end } : {}) }
      },
    }),

    // Threads by slug whatever the page's board holds: a route, a link or a lookup naming a Done thread
    // it was not sent. Each comes with the threads it is a child of.
    boardThreads: query({
      input: BoardThreadsInput,
      output: BoardThreadsResult,
      handler: async ({ input }) => ({ threads: threadsBySlug(await ctx.board.snapshot(), input.slugs) }),
    }),

    // The resting children a page's board left out (BoardSnapshot.restingChildren): a thread's as it is
    // shown, or the ones the command palette's search names.
    boardChildren: query({
      input: BoardChildrenInput,
      output: BoardChildrenPage,
      handler: async ({ input }) => {
        const board = await ctx.board.snapshot()
        return "query" in input ? restingChildrenNamed(board, input.query, 100, input.before) : { threads: restingChildrenOf(board, input.parents) }
      },
    }),

    // What changed after a board the client holds, as the catch-up a socket's resume sends — what the
    // Console polls for a project whose /ws never opened (@frizz/shared BoardDeltasResult has the why).
    boardDeltas: query({
      input: BoardDeltasInput,
      output: BoardDeltasResult,
      handler: async ({ input }): Promise<BoardDeltasResult> => {
        if (input.bootId !== ctx.bootId) return { bootId: ctx.bootId, resync: "boot" as const }
        const deltas = ctx.board.deltasSince(input.seq)
        if (!deltas) return { bootId: ctx.bootId, resync: input.seq > ctx.board.currentSeq() ? ("ahead" as const) : ("expired" as const) }
        return { bootId: ctx.bootId, deltas }
      },
    }),

    threadBody: query({
      input: SlugInput,
      output: z.object({ markdown: z.string() }),
      handler: async ({ input }) => {
        if (isAutoTitledSession(input.slug)) return { markdown: "" }
        const file = resolveLegacyThreadFile(ctx.project.dir, input.slug)
        if (!file) return { markdown: "" }
        // Use the bytes read under the resolver's before/after lstat checks. Reopening `file.path`
        // here would reintroduce a symlink-swap window after containment had already succeeded.
        return { markdown: file.contents.toString("utf8") }
      },
    }),

    // The full conversation, parsed mechanically from the session JSONL. Chat-first UI renders
    // this by default; the raw terminal is the power-user toggle.
    threadTranscript: query({
      input: TranscriptInput,
      output: TranscriptPage,
      handler: async ({ input }) => {
        // Registry row → its session's transcript; foreign slug (a session id) → resolved directly; else [].
        // backendFor routes a codex thread through the codex rollout reader (else it renders empty).
        await transcriptFoldCaughtUp(ctx.project, ctx.storage, input.slug, ctx.backendFor)
        const page = await readLatestThreadTranscriptPageWithFiles(ctx.project, ctx.storage, input.slug, ctx.backendFor, input.recent)
        return retireOpsInPage(input.slug, projectTranscriptPageAgentLifecycles(page, (id) => ctx.tailer.subAgent(input.slug, id), (taskId) => ctx.tailer.subAgentByTaskId?.(input.slug, taskId), ctx.sessionPeerThread))
      },
    }),

    // The latest page's file groups alone (@frizz/shared ThreadFiles): the Focus Rail's refresh on a return
    // to a thread the socket keeps current, a few KB where the page read is the whole window again.
    threadFiles: query({
      input: SlugInput,
      output: ThreadFiles,
      handler: async ({ input }) => {
        await transcriptFoldCaughtUp(ctx.project, ctx.storage, input.slug, ctx.backendFor)
        return readLatestThreadFiles(ctx.project, ctx.storage, input.slug, ctx.backendFor)
      },
    }),

    // One bounded backward step through the canonical projected transcript. The cursor excludes the
    // already-visible anchor and is rejected on session/runtime/transcript replacement.
    threadTranscriptEarlier: query({
      input: TranscriptEarlierInput,
      output: TranscriptPage,
      handler: async ({ input }) => {
        await transcriptFoldCaughtUp(ctx.project, ctx.storage, input.slug, ctx.backendFor)
        const page = readEarlierThreadTranscriptPage(ctx.project, ctx.storage, input.slug, input.cursor, ctx.backendFor, input.through)
        return retireOpsInPage(input.slug, projectTranscriptPageAgentLifecycles(page, (id) => ctx.tailer.subAgent(input.slug, id), (taskId) => ctx.tailer.subAgentByTaskId?.(input.slug, taskId), ctx.sessionPeerThread))
      },
    }),

    // The thread's ANSWERED registered questions, each with its answer, so the transcript can keep the
    // card in the slot it stood in — greyed, showing only what was picked — instead of the ask vanishing
    // the instant it is sent. Per thread, not on the board: see SettledQuestionView. A row whose spec or
    // answer no longer parses is dropped, the same drop-don't-throw rule as the open list.
    threadSettledQuestions: query({
      input: SlugInput,
      output: ThreadSettledQuestionsResult,
      handler: async ({ input }) => {
        const questions: SettledQuestionView[] = []
        // …and what each fence-asked question that closed unanswered asked, for the fences that named it
        // while it was open (ClosedQuestionSpecView). Only rows with a handle, as on the board.
        const closed: ClosedQuestionSpecView[] = []
        for (const q of ctx.storage.listThreadQuestions(input.slug)) {
          if ((q.state === "dismissed" || q.state === "withdrawn") && q.handle) {
            const spec = parseQuestionSpec(q.spec)
            if (spec) closed.push({ id: q.id, spec })
            continue
          }
          if (q.state !== "answered" || q.settled_at == null) continue
          const spec = parseQuestionSpec(q.spec)
          const answer = parseStoredAnswer(q.answer)
          if (!spec || !answer) continue
          questions.push({ id: q.id, spec, askedAt: new Date(q.asked_at).toISOString(), settledAt: new Date(q.settled_at).toISOString(), answer })
        }
        return { questions, closed }
      },
    }),

    // A thread's registered completion, whole. An ARCHIVED thread's board view carries only the head of its
    // done fence's body (shared fence-head.ts), and the one surface that draws the body — the done card at
    // the bottom of the thread (web lib/registeredDone.ts) — reads it here when the thread is opened. The
    // board decided the completion stands (registeredDoneFence against the last user turn); this is the
    // same stored row, split by the same splitter, so the card reads what it read off the board before.
    threadRegisteredDone: query({
      input: SlugInput,
      output: ThreadRegisteredDoneResult,
      handler: async ({ input }) => ({ body: registeredDoneFence(ctx.storage.getThreadDone(input.slug), undefined)?.body ?? null }),
    }),

    // Runtime adapters create interactions internally. React gets only scoped reads and terminal
    // transitions; there is deliberately no public/provider-spoofable create RPC.
    pendingInteractions: query({
      input: ListInteractionsInput,
      output: ListInteractionsResult,
      handler: async ({ input }) => {
        const scope = interactionScope(input.slug, input.sessionId)
        return { interactions: ctx.interactions.listPending(scope).map((interaction) => interactionForRead(scope, interaction)) }
      },
    }),

    interactionGet: query({
      input: GetInteractionInput,
      output: GetInteractionResult,
      handler: async ({ input }) => {
        const scope = interactionScope(input.slug, input.sessionId)
        const interaction = ctx.interactions.get(scope, input.interactionId)
        if (!interaction) throw new Error("interaction is not available for this project session")
        return { interaction: interactionForRead(scope, interaction) }
      },
    }),

    interactionResolve: mutation({
      input: ResolveInteractionInput,
      output: ResolveInteractionResult,
      handler: ({ input }) => audit(
        "interactionResolve",
        {
          project: thisProject,
          thread: input.slug,
          // The decision the operator picked and how many values rode with it — never the values, which
          // can be a secret the interaction asked for.
          detail: { interactionId: input.interactionId, decisionId: input.decisionId, values: Object.keys(input.values ?? {}).length },
        },
        async () => {
          const scope = interactionScope(input.slug, input.sessionId)
          const delivery = ctx.interactions.providerDelivery(scope, input.interactionId)
          let result
          if (delivery) {
            if (!ctx.codexAppServer || !ctx.codexAppServer.ownsInteraction(scope, input.interactionId)) {
              throw new Error("provider-backed interaction is unavailable until its provider bridge reconnects")
            }
            const providerResult = await ctx.codexAppServer.resolveInteraction(scope, input)
            if (!providerResult) throw new Error("provider-backed interaction lost its durable delivery owner")
            result = {
              effect: providerResult.effect === "already-sent" ? "already-queued" as const : providerResult.effect,
              interaction: providerResult.interaction,
            }
          } else {
            result = ctx.interactions.resolve(scope, input)
          }
          // The journal result contains only the persisted/redacted response. Secret input values are
          // never echoed by this RPC (and are absent from SQLite before this function returns). Re-read
          // after provider I/O: its acknowledgement may have won the race and terminalized the journal
          // while the bridge still holds the pending object returned by its earlier queue transaction.
          const latest = ctx.interactions.get(scope, result.interaction.id) ?? result.interaction
          return {
            effect: latest.lifecycle === "resolved" &&
                (result.effect === "queued" || result.effect === "already-queued")
              ? "resolved" as const
              : result.effect,
            interaction: interactionForRead(scope, latest),
          }
        },
        (result) => ({ detail: { effect: result.effect } }),
      ),
    }),

    interactionCancel: mutation({
      input: CancelInteractionInput,
      output: CancelInteractionResult,
      handler: async ({ input }) => {
        const scope = interactionScope(input.slug, input.sessionId)
        if (ctx.interactions.providerDelivery(scope, input.interactionId)) {
          // Provider cancellation is an advertised decision that must traverse the acknowledged
          // delivery path. A local-only terminal transition would strand the app-server request.
          throw new Error("provider-backed interaction must use its advertised cancel decision")
        }
        const result = ctx.interactions.cancel(scope, input)
        return { effect: result.effect, interaction: result.interaction }
      },
    }),

    // A live/stale background sub-agent's OWN transcript, for the drill-in drawer that overlays the
    // thread. Resolves the tracked child (thread slug + dispatch tool_use id) to its output JSONL, then
    // parses it with the same mechanical extractor. Never throws: an unknown/dropped id (completed
    // children leave tracking on their terminal notification) or an unreadable file → an empty
    // transcript with state "gone", which the drawer renders as its quiet "unavailable" state.
    subAgentTranscript: query({
      input: z.object({ slug: ThreadSlug, id: z.string() }).strict(),
      output: z.object({
        messages: z.array(TranscriptMessage),
        state: z.enum(["running", "stale", "done", "gone"]),
        // Whether THIS child can be steered right now. Computed server-side, never re-derived by the
        // client: the drawer renders a prompt box if and only if this is true, because the codebase
        // rule is "absent ⇒ no affordance, never a fabricated one" and an input that silently drops a
        // steer is worse than no input. See subAgentSteer for every condition folded in here.
        steerable: z.boolean(),
        // Why not, when the reason is worth stating (a RUNNING child that still can't be reached).
        steerNote: z.string().nullable(),
        stoppable: z.boolean(),
        stopNote: z.string().nullable(),
        // THE DRAWER HEADER'S FACTS, the child's own counterparts of a thread header's "Last active ·
        // ◔ 74% context" line (subagent-facts.ts). Each is absent when it is not known, and the header
        // then draws nothing for it — the same no-fabricated-reading rule as ThreadView.context.
        lastActivityAt: z.string().optional(),
        context: z.object({ tokens: z.number(), window: z.number() }).optional(),
        // How a SETTLED child ended, from the provider's terminal notification; the header states it
        // where a running child's stop control stands. Absent for a descendant, whose sidecar carries
        // no terminal row, so the header claims nothing it does not know.
        outcome: z.enum(["completed", "failed", "killed"]).optional(),
        startedAt: z.string().optional(),
        finishedAt: z.string().optional(),
        // The model id the child's latest request ran on, off its own transcript (Claude only) — the
        // drawer's readout names the edition from it, as the thread's composer names its worker's. The
        // dispatch cell cannot always: an alias of another family than the parent's resolves inside the
        // runtime, and a descendant's cell is its bare agent type (subagent-profile.ts).
        model: z.string().optional(),
      }),
      handler: async ({ input }) => {
        const info = ctx.tailer.subAgent(input.slug, input.id)
        if (!info) return { messages: [], state: "gone" as const, steerable: false, steerNote: null, stoppable: false, stopNote: null }
        const usage = info.outputFile ? readSubAgentContextUsage(info.outputFile, info.outputFormat) : undefined
        const window = usage?.window ?? (usage?.model ? ctx.tailer.subAgentContextWindow?.(input.slug, usage.model) : undefined)
        const lastActivityAt = info.outputFile ? readSubAgentLastActivityAt(info.outputFile) : undefined
        // A CODEX sub-agent is itself a codex thread, so its "output file" is a rollout in codex's own
        // schema — parse it with the codex reader or the drawer renders empty.
        const read = info.outputFormat === "codex"
          ? readCodexTranscriptFile
          : info.outputFormat === "opencode"
            ? readOpencodeChildTranscript
            : info.outputFormat === "antigravity"
              ? readAntigravityChildTranscript
              : readTranscriptFile
        const messages = mergeSubAgentSteers(
          info.outputFile ? read(info.outputFile) : [],
          ctx.storage.listSubAgentSteers(input.slug, input.id),
        )
        const steer = subAgentSteerable(input.slug, input.id)
        const stop = subAgentStoppable(input.slug, input.id)
        return {
          messages,
          state: info.state,
          steerable: steer.sessionId !== null,
          steerNote: steer.sessionId === null ? steer.note : null,
          stoppable: stop.sessionId !== null,
          stopNote: stop.sessionId === null ? stop.note : null,
          ...(lastActivityAt ? { lastActivityAt } : {}),
          ...(usage && window !== undefined && window > 0 ? { context: { tokens: usage.tokens, window } } : {}),
          ...(info.state === "done" && info.outcome ? { outcome: info.outcome } : {}),
          ...(info.startedAt ? { startedAt: info.startedAt } : {}),
          ...(info.state === "done" && info.finishedAt ? { finishedAt: info.finishedAt } : {}),
          ...(usage?.model ? { model: usage.model } : {}),
        }
      },
    }),

    // Steer ONE running sub-agent: deliver the operator's text into the CHILD's own conversation
    // rather than the thread's main turn. The investigation confirmed it, but only through one narrow channel: an input
    // message addressed with the child's dispatch tool_use id (`parent_tool_use_id`). There is no
    // control request for STEERING. Stopping is separate and does use the SDK's `stopTask` control.
    //
    // WHY THE GATE IS STRICT. Measured live: addressing a child that has ALREADY SETTLED does not
    // error and does not vanish — the CLI falls the message back onto the MAIN thread, where the
    // parent obeys it as if the operator had typed it into the thread composer — re-measured on
    // 2.1.295 by backend/_live_broker_steer_rested.mts, with both the dispatch tool_use id and the
    // runtime agent id as the address, and neither one resumes the child. A steer sent while
    // the parent's own turn is IN FLIGHT misdelivers the same way (absorbed into that turn — see the
    // predicate). So an ungated steer is not a no-op, it is a misdelivery. `subAgentSteerable` is the
    // single predicate that decides, and the drawer's prompt box is rendered off the same answer.
    subAgentSteer: mutation({
      input: z.object({ slug: ThreadSlug, id: z.string(), message: z.string().min(1), deliveryId: z.string().min(1).max(200).optional() }).strict(),
      output: z.object({ delivered: z.boolean() }),
      handler: ({ input }) => audit(
        "subAgentSteer",
        { project: thisProject, thread: input.slug, detail: { subAgent: input.id, message: textDigest(input.message) } },
        async () => {
          const target = subAgentSteerable(input.slug, input.id)
          if (target.sessionId === null) {
            throw new Error(target.note ?? "This sub-agent is no longer running, so it can't be steered")
          }
          // The words the child receives are the words journaled below — see deliverFollowUp.
          const message = deliverableInputText(input.message)
          if (!message.trim()) throw new Error("There is nothing to send")
          // An OpenCode child's own transcript records the message when it is delivered, so there is
          // nothing to journal.
          if (ctx.storage.getSession(input.slug)?.backend === "opencode") {
            const child = ctx.tailer.subAgent(input.slug, input.id)?.taskId
            const sent = child && ctx.opencodeBridge ? await ctx.opencodeBridge.steerChild(input.slug, target.sessionId, child, message) : false
            if (!sent) throw new Error("This sub-agent is no longer running, so it can't be steered")
            ctx.board.refresh()
            return { delivered: true }
          }
          const bridge = ctx.claudeBroker
          if (!bridge) throw new Error("Claude session broker is unavailable; cannot steer this sub-agent")
          const deliveryId = input.deliveryId ?? randomUUID()
          const sentAtMs = Date.now()
          await bridge.steerSubAgent({
            threadSlug: input.slug,
            sessionId: target.sessionId,
            subAgentId: input.id,
            text: message,
            deliveryId,
          })
          // The provider deliberately does not write addressed input into the child's transcript. Frizz
          // has the plaintext here, so journal it only after delivery succeeds and merge it into future
          // drawer reads. INSERT OR IGNORE makes a retried transport id one visible message.
          ctx.storage.recordSubAgentSteer({
            slug: input.slug,
            subAgentId: input.id,
            deliveryId,
            message,
            sentAtMs,
          })
          ctx.board.refresh()
          return { delivered: true }
        },
      ),
    }),

    subAgentStop: mutation({
      input: z.object({ slug: ThreadSlug, id: z.string() }).strict(),
      output: z.object({ stopped: z.boolean(), descendantsStopped: z.number(), note: z.string().nullable() }),
      handler: async ({ input }) => {
        const target = subAgentStoppable(input.slug, input.id)
        if (target.sessionId === null) {
          throw new Error(target.note ?? "This sub-agent is no longer running, so it can't be stopped")
        }
        const result = await stopSubAgentSubtree(input.slug, input.id, target)
        ctx.board.refresh()
        return { stopped: true, descendantsStopped: result.descendantsStopped, note: subtreeNote(result) }
      },
    }),

    // A live/recent background shell's command and combined process output. The tailer supplies the
    // scoped path; the reader caps the response so long-lived watchers/dev servers stay cheap.
    //
    // A Claude Code MONITOR answers here too, with no output file: `events` is what it delivered to the
    // worker, oldest first, each with the instant it arrived, and `eventsDropped` how many earlier ones
    // the tailer's caps let go (tailer.ts collectMonitorEvents). `events` is null for every other shell,
    // which is how the drawer tells the two apart.
    backgroundShellOutput: query({
      input: z.object({ slug: ThreadSlug, id: z.string() }).strict(),
      output: z.object({
        command: z.string().nullable(),
        output: z.string(),
        truncated: z.boolean(),
        events: z.array(z.object({ text: z.string(), at: z.string().nullable() })).nullable(),
        eventsDropped: z.number(),
        state: z.enum(["running", "done", "gone"]),
        // The same pair `subAgentTranscript` carries, for the same reason: the drawer renders a Stop
        // button if and only if this is true, and states `stopNote` in its place when a running shell
        // still cannot be reached. Never re-derived client-side — see subAgentStoppable.
        stoppable: z.boolean(),
        stopNote: z.string().nullable(),
      }),
      handler: async ({ input }) => {
        const info = ctx.tailer.backgroundShell?.(input.slug, input.id)
        if (!info) return { command: null, output: "", truncated: false, events: null, eventsDropped: 0, state: "gone" as const, stoppable: false, stopNote: null }
        // Only ever the task's own output file: the path began as text in a tool result (tailer.ts
        // launchOutputFile), and this answer goes to a read-and-answer session too.
        const outputFile = readableTaskOutput(info.outputFile)
        const content = outputFile ? readBackgroundShellOutput(outputFile) : { output: "", truncated: false }
        const stop = subAgentStoppable(input.slug, input.id)
        return {
          command: info.command ?? null,
          ...content,
          events: info.monitor ? info.monitor.events.map((e) => ({ text: e.text, at: e.at ?? null })) : null,
          eventsDropped: info.monitor?.dropped ?? 0,
          state: info.state,
          stoppable: stop.sessionId !== null,
          stopNote: stop.sessionId === null ? stop.note : null,
        }
      },
    }),

    // THE LIVE COUNTER on a background shell row: how many lines of output each named shell has
    // produced so far. Elapsed time already rides that row and it cannot answer the question the
    // operator actually has about a watcher.
    // A number that climbs answers it at a glance; one that has sat still for ten minutes answers it
    // the other way.
    //
    // A CLIENT POLL, deliberately NOT a board field. Output growth happens in a file the board's
    // derived signature does not read, and folding it in would push a board delta per append for every
    // thread on the machine whether or not a human is looking at one — the same churn the signature
    // already refuses raw token counts for (tailer.ts, derivedSignature). Polled here, the cost lands
    // only while a thread with live shells is actually on screen.
    //
    // BATCHED over ids because the ops strip renders them as a group: one request per poll for the
    // whole strip, not one per row.
    //
    // Every id the tailer still tracks comes back, and `lines: null` — NOT an omission — is how "there
    // is no readable output yet" is said. The distinction is what keeps the poll alive: a shell's row
    // appears at its `tool_use` and its output path only arrives seconds later with the launch ack, so
    // for that window the shell has no file at all. Omitting it read as "nothing here is running", the
    // client stopped polling, and the counter never appeared for the rest of the view's life.
    // An id the tailer no longer knows is genuinely gone and IS omitted.
    backgroundShellActivity: query({
      input: z.object({ slug: ThreadSlug, ids: z.array(z.string()).max(64) }).strict(),
      output: z.object({
        shells: z.array(z.object({
          id: z.string(),
          lines: z.number().nullable(),
          // Whether the count can still move. The client stops polling once every named shell has
          // settled, so a finished strip does not keep a timer alive for a number that cannot change.
          running: z.boolean(),
        })),
      }),
      handler: async ({ input }) => {
        const shells: { id: string; lines: number | null; running: boolean }[] = []
        for (const id of input.ids) {
          const info = ctx.tailer.backgroundShell?.(input.slug, id)
          if (!info) continue
          // A Monitor counts EVENTS here, every one it delivered including any the tailer no longer
          // keeps; its row knows it is a Monitor (BgShellView.monitor) and labels the number so.
          if (info.monitor) {
            shells.push({ id, lines: info.monitor.events.length + info.monitor.dropped, running: info.state === "running" })
            continue
          }
          const outputFile = readableTaskOutput(info.outputFile)
          const lines = outputFile ? backgroundShellLineCount(outputFile) : undefined
          shells.push({ id, lines: lines ?? null, running: info.state === "running" })
        }
        return { shells }
      },
    }),

    // THE × ON A LIVE CHILD ROW. It means STOP, and it now tries to actually stop.
    //
    // It used to mean only "retire this op from tracking", which is what the maintainer hit
    // (2026-07-30). A control that clears the row while the
    // work keeps burning tokens is worse than no control — it hides live work behind a gesture that
    // reads as a kill. So the order here is stop FIRST, retire second:
    //
    //  1. STOPPABLE (a broker-backed claude row's live child — sub-agent OR background shell — with a
    //     task id) → the real provider control, `Query.stopTask`, awaited to the daemon's answer. Then
    //     retire, so the row leaves every live surface on this click's own board frame instead of
    //     waiting for the fold. A SHELL additionally gets the notice the provider does not send (see
    //     noticeShellStopped), so the worker is not left waiting on a watcher frizz already killed.
    //  2. The stop THREW → do NOT retire. A failed stop means the child is still working, and hiding
    //     it is exactly the bug above; the row stays and the error reaches the operator.
    //  3. NOT stoppable (a legacy claude thread, a codex thread, a stale/finished op) → retire anyway,
    //     because clearing a phantom is the escape hatch the × was built for and is still the only way
    //     to unstick a finished op whose completion was never recorded. But return the REASON, so the
    //     client can say plainly that the work may still be running rather than letting the row vanish
    //     silently. `note` is null when there is nothing worth saying — a stale/gone op is already
    //     finished as far as anything can tell.
    //
    // `dismissed:false` when the id was not live to retire (already gone / unknown) — the UI refreshes.
    stopBackgroundOp: mutation({
      input: z.object({ slug: ThreadSlug, id: z.string() }).strict(),
      output: z.object({ stopped: z.boolean(), dismissed: z.boolean(), note: z.string().nullable(), descendantsStopped: z.number() }),
      handler: async ({ input }) => {
        // CODEX takes its own route, not a branch inside the Claude one: its shells never enter the
        // fold's op map, so neither `tailer.subAgent` nor `tailer.backgroundShell` can see them, and
        // its kill is a different protocol call against a different bridge. It shares the SHAPE — stop
        // first, then let the row go — and the row leaves without `dismissOp` because the bridge drops
        // it from the live level the board reads.
        const codex = codexShellTarget(input.slug, input.id)
        if (codex) {
          const result = await ctx.codexAppServer!.terminateBackgroundExec({
            threadSlug: input.slug,
            sessionId: codex.sessionId,
            processId: codex.processId,
            notice: shellStopNotice(codex.label),
          })
          ctx.board.refresh()
          // `terminated:false` is the app-server saying the PTY was already gone. Nothing was killed and
          // nothing may claim it was — but the phantom row does clear, which is the ×'s other honest job.
          return { stopped: result.terminated, dismissed: true, note: result.noticeFailed, descendantsStopped: 0 }
        }
        const target = subAgentStoppable(input.slug, input.id)
        let stopped = false
        let note: string | null = null
        let descendantsStopped = 0
        if (target.sessionId !== null) {
          // The × ends the whole subtree, not just this row — see stopSubAgentSubtree. A descendant
          // that could not be stopped rides back in `note`, because the row is about to leave every
          // live surface and that is the operator's only chance to hear that work is still running.
          const result = await stopSubAgentSubtree(input.slug, input.id, target)
          descendantsStopped = result.descendantsStopped
          note = subtreeNote(result)
          stopped = true
        } else {
          note = target.note
        }
        const dismissed = ctx.tailer.dismissOp?.(input.slug, input.id) ?? false
        ctx.board.refresh()
        return { stopped, dismissed, note, descendantsStopped }
      },
    }),

    dispatch: mutation({
      input: DispatchInput,
      output: z.object({ slug: ThreadSlug, sessionId: z.string() }),
      // Forward the picker-selected backend into the dispatch opts seam (Codex-support epic, Phase 3).
      // Omitted ⇒ the dispatcher defaults to "claude", so an old client (no backend field) is
      // byte-identical. The resume path needs NO analog — resume reads the backend from the row's
      // `backend` column (backendFor(row.backend)), which dispatch already stamped for a codex thread.
      handler: ({ input }) => {
        const { pin, ...dispatchInput } = input
        const inferred = prefixedBackendOf(dispatchInput.model)
        const backend = dispatchInput.backend ?? inferred ?? "claude"
        return audit(
          "dispatch",
          {
            project: thisProject,
            detail: { prompt: textDigest(dispatchInput.prompt), backend, model: dispatchInput.model ?? null, effort: dispatchInput.effort ?? null, ...(pin ? { pin: true } : {}) },
          },
          async () => {
            const made = await startThread("human", dispatchInput, { backend: dispatchInput.backend ?? inferred })
            if (pin) {
              ctx.storage.setPinnedAt(made.slug, new Date().toISOString())
              ctx.board.refresh()
            }
            return made
          },
          (result) => ({ thread: result.slug, detail: { sessionId: result.sessionId, permissionMode: ctx.storage.getSession(result.slug)?.permission_mode ?? null } }),
        )
      },
    }),

    // Cold-adopt a pre-existing thread (no session row): spawn a fresh worker on its file.
    adoptThread: mutation({
      input: AdoptThreadInput,
      output: AdoptThreadResult,
      handler: ({ input }) => audit(
        "adoptThread",
        { project: thisProject, thread: input.slug, detail: input.message ? { message: textDigest(input.message) } : undefined },
        () => ctx.dispatcher.adopt(input.slug, input.message),
        (result) => ({ detail: { sessionId: result.sessionId } }),
      ),
    }),

    followUp: mutation({
      input: FollowUpInput,
      // Wrapped so a delivery that throws keeps the operator's words — see keepFailedFollowUp.
      handler: ({ input }) => audit("followUp", {
        project: thisProject,
        thread: input.slug,
        detail: {
          sessionId: input.sessionId,
          message: textDigest(input.message),
          ...(input.freshProcess ? { freshProcess: true } : {}),
          ...(input.interrupt ? { interrupt: true } : {}),
          ...(input.hold ? { hold: true } : {}),
          ...(input.answers?.length ? { answers: input.answers.map((answer) => answerDigest(input.slug, answer)) } : {}),
        },
      }, () => sendFollowUp(input)),
    }),

    // ONE WORKER MESSAGING ANOTHER THREAD — `frizzctl steer`. Claude Code's own cross-session
    // `SendMessage` reaches only a session whose process is live, so before this a worker told to hand its
    // results to a resting thread went looking for the board's `followUp` route and curled it by hand.
    // This is that delivery, with the board's own bookkeeping: the target's CURRENT session is read where
    // it lives (the staleness guard a browser tab passes is the caller's to know, and a worker cannot), the
    // body is wrapped so the receiver and the chat both see whose it is, and the sender's identity comes
    // from the calling worker's env (the command reads it), never from the model.
    //
    // No deliveryId, so no ledger BUBBLE: that bubble exists to keep a HUMAN's words on screen through a
    // failure, and here the words stay with the sender, whose tool call fails loudly instead. The send
    // still gets a silent ledger entry, minted in deliverFollowUp, which is what lets it un-park a
    // snoozed thread as a message on its way rather than as a rest waiting on the human.
    //
    // ANY PROJECT THIS FRIZZ SERVES (maintainer 2026-10-26). The call always lands on the SENDER's project — the
    // command addresses its own — and that is where the sender is verified. The target is then found by
    // locateThread, and one in another project is delivered by THAT project's router
    // (AppContext.threadInbox): wake, queue, reopen and the ledger behave exactly as within one project,
    // and the wrapper names the sender's project so the reply finds its way back. Starting a thread on
    // another board is `spawnThread`, below.
    steerThread: mutation({
      input: SteerThreadInput,
      output: SteerThreadResult,
      handler: ({ input }) => audit("steerThread", {
        project: thisProject,
        thread: input.to,
        detail: { from: input.from, ...(input.project ? { toProject: input.project } : {}), message: textDigest(input.message) },
      }, async () => {
        const to = await addressThread(input, "steer")
        // THE SENDER NOW WAITS ON A REPLY (2026-12-01): its ```awaiting fence may name the target under
        // `threads:` until the target steers back (child-threads.ts awaitedThreads). Recorded BEFORE the
        // delivery, so a reply quick enough to land while this call is still returning finds the row to end.
        const sentAtMs = Date.now()
        ctx.storage.recordThreadSteer({ slug: to.sender.slug, toProject: to.project.slug, toSlug: to.slug, sentAtMs })
        const receipt = await to.inbox({ from: to.from, to: to.slug, message: input.message, sender: threadPermissionOf(to.sender) }).catch((err: unknown) => {
          // A message that never arrived is no wait: end it as answered, so a park naming it is refused.
          ctx.storage.recordThreadSteerReply({ slug: to.sender.slug, fromProject: to.project.slug, fromSlug: to.slug, atMs: Date.now() })
          throw err
        })
        // A STEER ANSWERS NO QUESTION, even one to the thread that asked it: the receipt says which are still
        // owed, so a worker that meant this message as the answer can send it with `frizzctl reply`.
        const owes = ctx.storage.listOwedAsks(to.sender.slug).filter((ask) => ask.from_project === to.project.id && ask.from_slug === receipt.slug).map((ask) => ask.id)
        return { ...receipt, ...(to.own ? {} : { project: to.project.slug }), ...(owes.length ? { owes } : {}) }
      }),
    }),

    // A QUESTION TO ANOTHER THREAD THAT IT HAS TO ANSWER — `frizzctl ask-thread` and `frizzctl reply`
    // (maintainer 2026-12-15, thread-asks.ts). It travels as a steer does, through the same two ends, with
    // the row beside it that makes it a debt: the thread asked is sent back when it rests without answering
    // (scheduler SOURCE 21) and cannot sign off done (doneBlockers).
    askThread: mutation({
      input: AskThreadInput,
      output: AskThreadResult,
      handler: ({ input }) => audit("askThread", {
        project: thisProject,
        thread: input.to,
        detail: { from: input.from, ...(input.project ? { toProject: input.project } : {}), question: textDigest(input.question) },
      }, async () => {
        const to = await addressThread(input, "ask-thread")
        const { storage, row } = to
        const where = to.own ? {} : { project: to.project.slug }
        // THE SAME QUESTION TWICE IS ONE QUESTION. A worker whose call timed out cannot know whether it
        // landed, and asks again; a second row would have the other thread answer it twice.
        const open = ctx.storage.listAsksOut(to.sender.slug).find((ask) => ask.project_id === to.project.id && ask.thread_slug === row.slug && ask.question === input.question)
        if (open && !neverDelivered(open)) return { id: open.id, slug: row.slug, title: threadTitleOf(row), ...where, alreadyOpen: true }
        if (open) ctx.storage.settleThreadAsk(open.id, "withdrawn", Date.now())
        // Recorded BEFORE the delivery, as a steer's wait is: a quick answer has to find the row.
        const id = newThreadAskId()
        const release = claimThreadAsk("asking", id)
        storage.openThreadAsk({
          id, slug: row.slug, fromProject: ctx.project.id, fromSlug: to.sender.slug,
          fromTitle: threadTitleOf(to.sender), toTitle: threadTitleOf(row), question: input.question, askedAtMs: Date.now(),
        })
        let receipt: SteerThreadResult
        try {
          receipt = await to.inbox({ from: to.from, to: row.slug, message: input.question, sender: threadPermissionOf(to.sender), ask: { kind: "question", id } })
          storage.deliverThreadAsk(id, Date.now())
        } catch (err) {
          // It never arrived, so nobody owes an answer to it.
          storage.settleThreadAsk(id, "withdrawn", Date.now())
          throw err
        } finally {
          release?.()
        }
        // A question trumps a done, as one for the human does (see `ask`).
        ctx.storage.clearThreadDone(to.sender.slug)
        ctx.board.refresh()
        return { id, slug: receipt.slug, title: receipt.title, ...where, delivery: receipt.delivery }
      }),
    }),

    replyThreadAsk: mutation({
      input: ReplyThreadAskInput,
      output: ReplyThreadAskResult,
      handler: ({ input }) => audit("replyThreadAsk", {
        project: thisProject,
        thread: input.from,
        detail: { ask: input.id, ...(input.later ? { later: true } : {}), answer: textDigest(input.answer) },
      }, async () => {
        const replier = ctx.storage.getSession(input.from)
        if (!replier) throw new RpcRefusal(`the calling thread ${input.from} is not registered in this project`)
        const ask = ctx.storage.getThreadAsk(input.id.trim())
        const owed = () => {
          const ids = ctx.storage.listOwedAsks(input.from).map((a) => `\`${a.id}\``)
          return ids.length ? ` You owe an answer to ${ids.join(", ")}.` : " You owe no thread an answer."
        }
        if (!ask || ask.project_id !== ctx.project.id || ask.thread_slug !== input.from) {
          throw new RpcRefusal(ask && ask.from_project === ctx.project.id && ask.from_slug === input.from
            ? `\`${input.id}\` is a question YOU asked ${askedThreadName(ask)}, so the answer is that thread's to send. \`frizzctl unask ${input.id}\` withdraws it`
            : `no thread asked you a question \`${input.id}\`.${owed()}`)
        }
        if (ask.state !== "open") {
          const how = ask.state === "answered" ? "you already answered it"
            : ask.state === "withdrawn" ? "the thread that asked it withdrew it"
            : ask.state === "lapsed" ? "the thread that asked it is done"
            : "Frizz already told the thread that asked it that no answer was coming"
          throw new RpcRefusal(`\`${ask.id}\` is closed: ${how}, so nothing was sent. To send that thread a message, use \`frizzctl steer ${ask.from_slug}\`.${owed()}`)
        }
        const nowMs = Date.now()
        const asker = threadAskerOf(threadAskProject(ask.from_project), ask, nowMs)
        if (asker.state === "closed") {
          throw new RpcRefusal(`«${ask.from_title}» is on a project this Frizz does not have open right now, so the answer cannot reach it. The question does not hold you while it is closed; reply once it is open again`)
        }
        const result = (outcome: ReplyThreadAskResult["outcome"], title: string): ReplyThreadAskResult => ({
          id: ask.id, outcome, slug: ask.from_slug, title,
          ...(ask.from_project === ctx.project.id ? {} : { project: asker.project.slug }),
          stillOwed: owedAskViews(input.from).filter((a) => a.id !== ask.id || outcome === "deferred").map((a) => a.id),
        })
        // NOBODY IS WAITING: the asker was marked done or deleted. An answer would reopen a thread the human
        // closed, so the question ends here and the caller is told its answer went nowhere. One marked done
        // only just now keeps its row: if a takeover is what closed it, the question moves to the new thread.
        if (asker.state !== "live") {
          if (asker.state !== "ending") ctx.storage.settleThreadAsk(ask.id, "lapsed", nowMs)
          return result("lapsed", asker.state === "gone" ? ask.from_title : threadTitleOf(asker.row))
        }
        const release = claimThreadAsk("ending", ask.id)
        if (!release) throw new RpcRefusal(`a message about \`${ask.id}\` is on its way to that thread already, so nothing was sent again. Run \`frizzctl activity\` in a moment: while it lists the question, you still owe the answer`)
        try {
          const receipt = await asker.project.inbox({
            from: { slug: replier.slug, title: threadTitleOf(replier), ...(ask.from_project === ctx.project.id ? {} : { project: projectSlugOf(ctx.project.id) }) },
            to: ask.from_slug, message: input.answer, sender: threadPermissionOf(replier),
            ask: { kind: input.later ? "later" : "answer", id: ask.id, question: ask.question },
          })
          // Settled only once the answer has been handed over: a send that failed leaves the debt standing.
          if (input.later) ctx.storage.deferThreadAsk(ask.id, Date.now())
          else ctx.storage.settleThreadAsk(ask.id, "answered", Date.now())
          ctx.board.refresh()
          return result(input.later ? "deferred" : "answered", receipt.title)
        } finally {
          release()
        }
      }),
    }),

    // ONE THREAD TAKING OVER ANOTHER — `frizzctl takeover` (plans: "Continue in another agent"). A thread
    // runs on one harness for life, so when that harness's account is out the work moves to a NEW thread
    // on another harness, which the human starts from the prompt box and tells to take the old one over.
    // That worker calls this, and Frizz moves the old thread's state to it:
    //
    //   1. the HANDOFF DIGEST (handoff-digest.ts), built from Frizz's own projection of the source's
    //      transcript with no model, written to the caller's scratch directory as handoff.md;
    //   2. the source goes to DONE through the same act as the Done button (completeThreadAsDone), which
    //      also ends its limit pause: an archived thread is never auto-resumed (scheduler, limit resume);
    //   3. its LIVE REGISTRATIONS move onto the caller in one transaction (storage takeOverThread): armed
    //      timers and PR/issue/run watches, monitors and checks, board and thread watches, open questions, registered worktrees,
    //      saved links, child threads, its goal and pin — everything that would otherwise wake a thread
    //      that can no longer run — and its title, unless the human named the caller or pinned it;
    //   4. a LINK both ways (`continued_from_slug`), drawn as a divider in each transcript.
    //
    // REFUSED while the source is mid-turn or may have background work alive (mayHaveLiveBackgroundWork,
    // the gate the model step-down uses): a shell or a sub-agent lives inside the source's own runtime and
    // cannot cross harnesses, and the archive would stop it. Refused too for a source another thread
    // already continued, for a caller that already continues one, and for the caller itself.
    // Within ONE project: the two threads share a checkout, which is what makes a text handoff enough.
    takeoverThread: mutation({
      input: TakeoverThreadInput,
      output: TakeoverThreadResult,
      handler: ({ input }) => audit("takeoverThread", {
        project: thisProject,
        thread: input.source,
        detail: { into: input.from },
      }, async (): Promise<TakeoverThreadResult> => {
        const caller = ctx.storage.getSession(input.from)
        if (!caller) throw new RpcRefusal(`the calling thread ${input.from} is not registered in this project`)
        const source = await ownProjectThread(input.source, input.project, "nothing was taken over",
          "and a takeover only moves a thread within its own project: the two share a checkout. Nothing was taken over. Start the new thread on that thread's project")
        if (source.slug === caller.slug) throw new RpcRefusal("That is your own thread. `frizzctl takeover` moves ANOTHER thread's work onto yours")
        // ONE TAKEOVER AT A TIME PER THREAD. Everything below awaits (the transcript fold, the stop), so two
        // calls naming one source would both pass the checks that follow and both commit. The reservation is
        // taken synchronously, before the first await, and held until this call ends either way; storage
        // takeOverThread asks again inside its transaction.
        const busy = [source.slug, caller.slug].find((slug) => takeoversInFlight.has(slug))
        if (busy) throw new RpcRefusal(`«${threadTitleOf(busy === source.slug ? source : caller)}» is already part of a takeover in progress, so nothing was moved. Run this again once it has finished`)
        const already = ctx.storage.threadContinuations(source.slug).into[0]
        // THE SAME CALLER ASKING AGAIN. The transfer committed but its handoff was not written (a full disk,
        // say): nothing moves a second time, and the handoff and reply are rebuilt from what the transfer
        // stored (continuedMoves), its rename map included, so they name everything as the first call did.
        // Only for the SAME source thread: a receipt names the session it took over, and a thread that
        // reused the slug after that one was forgotten is not it (the normal checks below answer for it).
        const receipt = already?.slug === caller.slug ? ctx.storage.continuedMoves(caller.slug) : undefined
        const committed = receipt?.source?.sessionId === source.session_id ? receipt : undefined
        if (already && committed) {
          takeoversInFlight.add(source.slug)
          takeoversInFlight.add(caller.slug)
          try {
            await transcriptFoldCaughtUp(ctx.project, ctx.storage, source.slug, ctx.backendFor)
            const whole = readWholeThreadTranscript(ctx.project, ctx.storage, source.slug, ctx.backendFor)
            if (!whole.found || !whole.messages.some((m) => m.kind !== "event")) {
              throw new RpcRefusal(`You already took over «${threadTitleOf(source)}», but Frizz cannot read its transcript${whole.path ? ` (\`${whole.path}\`)` : ""} to write the handoff again. Its work is already yours: \`frizzctl activity\` lists it`)
            }
            let handoff: ScratchFileHandle
            try {
              handoff = openScratchFile(ctx.project.dir, caller.session_id, "handoff.md")
            } catch (err) {
              throw new RpcRefusal(handoffWriteFailed(source, err))
            }
            return finishTakeover(source, caller, ctx.tailer.get(source.slug), whole, handoff, committed)
          } finally {
            takeoversInFlight.delete(source.slug)
            takeoversInFlight.delete(caller.slug)
          }
        }
        if (already) throw new RpcRefusal(`«${threadTitleOf(source)}» was already taken over by «${already.title}» (\`${already.slug}\`), so nothing was moved`)
        const continues = ctx.storage.threadContinuations(caller.slug).from
        if (continues) throw new RpcRefusal(`This thread already continues «${continues.title}» (\`${continues.slug}\`), and one thread takes over one other`)
        const archived = source.state === "archived" || source.archived === 1
        const tele = ctx.tailer.get(source.slug)
        // ASKED OF AN ARCHIVED SOURCE TOO. Mark as done stops the runtime, but the state-only archive
        // (setThreadState) does not, so an archived row can still have a worker mid-turn or a shell running.
        // Only an archived source whose state Frizz cannot read yet is let through: nothing says it runs.
        if (tele?.turn === "in-flight") {
          throw new RpcRefusal(`«${threadTitleOf(source)}» is mid-turn, so nothing was taken over. A thread is taken over only once it has stopped, so the two never do the same work at once`)
        }
        if ((tele || !archived) && mayHaveLiveBackgroundWork(tele)) {
          throw new RpcRefusal(tele
            ? `«${threadTitleOf(source)}» still has a background shell or sub-agent running, so nothing was taken over: those live inside its own runtime and cannot move to yours. Ask the human to let it finish or stop it, then run this again`
            : `Frizz cannot read «${threadTitleOf(source)}»'s state yet, so it cannot rule out background work still running in it, and nothing was taken over. Run this again in a moment`)
        }
        takeoversInFlight.add(source.slug)
        takeoversInFlight.add(caller.slug)
        try {
          await transcriptFoldCaughtUp(ctx.project, ctx.storage, source.slug, ctx.backendFor)
          const whole = readWholeThreadTranscript(ctx.project, ctx.storage, source.slug, ctx.backendFor)
          // NOTHING TO HAND OVER, NOTHING MOVED. A handoff with no transcript would leave the new worker
          // without the task it was told to continue, after the source was already archived and emptied.
          if (!whole.found || !whole.messages.some((m) => m.kind !== "event")) {
            throw new RpcRefusal(`Frizz cannot read «${threadTitleOf(source)}»'s transcript${whole.path ? ` (\`${whole.path}\`)` : ""}, so there is no history to hand over and nothing was taken over. Its thread is untouched`)
          }
          // THE HANDOFF'S NAME IS TAKEN NOW, its folder checked, before anything changes: a scratch directory
          // Frizz cannot write to refuses the takeover with both threads untouched. Its TEXT is written once
          // the transfer has committed, because part of it is the transfer's own answer: the ids it gave the
          // questions and answers it moved (storage takeOverThread), which an answer landing during the stop
          // below can change. One map, read from the committed transfer, for the handoff, the reply and the wakes.
          let handoff: ScratchFileHandle
          try {
            handoff = openScratchFile(ctx.project.dir, caller.session_id, "handoff.md")
          } catch (err) {
            throw new RpcRefusal(`Frizz could not write the handoff into this thread's scratch directory (${err instanceof Error ? err.message : String(err)}), so nothing was taken over`)
          }
          let moves: TakeoverMoves
          try {
            // Stop whatever runtime the source still has. Mark as done does it for an open source; an archived
            // one is only stopped, since it is already done and its transcript already says so.
            // NEVER CUT A TURN OFF. The checks above read the source before the transcript fold was awaited,
            // and a wake, an answer or a limit resume can start a turn in that window (a big transcript's
            // fold takes seconds). The stop asks the source's FRESH state instead of confirming a kill for
            // it, so a turn or a background op that started meanwhile refuses the takeover, nothing moved.
            const done = archived
              ? await completeRegisteredThread(ctx.storage, source, false, cachedLivenessTerminator, ctx.tailer.get(source.slug), ctx.codexAppServer, ctx.claudeBroker, acpTransportTerminator(ctx), ctx.opencodeBridge)
              : await completeThreadAsDone(source, false)
            if (done.needsConfirmation) {
              throw new RpcRefusal(`«${threadTitleOf(source)}» started working again while the takeover was being prepared, so nothing was taken over. A thread is taken over only once it has stopped, so the two never do the same work at once. Run this again once it has`)
            }
            moves = ctx.storage.takeOverThread({ from: source.slug, to: caller.slug, atMs: Date.now() })
          } catch (err) {
            handoff.discard()
            throw err
          }
          // A persistent monitor's process is this server's and keeps running; the scheduler reads its new
          // owner off the row on its next pass. Everything else is read off its row at the moment it fires.
          ctx.transcriptChange?.emit([source.slug, caller.slug])
          ctx.board.refresh()
          return finishTakeover(source, caller, ctx.tailer.get(source.slug) ?? tele, whole, handoff, moves)
        } finally {
          takeoversInFlight.delete(source.slug)
          takeoversInFlight.delete(caller.slug)
        }
      }),
    }),

    // ONE WORKER STARTING A THREAD — `frizzctl spawn-thread`, on its own board or, with `--project`,
    // another project's (maintainer 2026-10-28, after steer had crossed projects and spawn had not). Until
    // 2026-11-10 a spawn with no project went straight to this project's `dispatch`, which knows no
    // sender: the new thread took the Settings default whatever its spawner ran as, and the audit line
    // named nobody. Every spawn now lands on the SENDER's project, as a steer does, which verifies the
    // sender, reads what it runs as, and finds the named project if there is one (openProjectNamed); that
    // project's router then dispatches it (AppContext.threadSpawner), so the thread, its worker's cwd, its
    // board and its audit record are all that project's. The footer telling the new thread how to steer
    // back is written by the server (startThread), because only it knows the sender's project slug — the
    // worker holds its registry id.
    spawnThread: mutation({
      input: SpawnThreadInput,
      output: SpawnThreadResult,
      handler: ({ input }) => {
        const auditBackend = input.backend ?? prefixedBackendOf(input.model) ?? "claude"
        return audit("spawnThread", {
          project: thisProject,
          thread: input.from,
          detail: { ...(input.project ? { toProject: input.project } : {}), prompt: textDigest(input.prompt), backend: auditBackend, model: input.model ?? null, effort: input.effort ?? null },
        }, async () => {
          const sender = ctx.storage.getSession(input.from)
          if (!sender) throw new RpcRefusal(`the calling thread ${input.from} is not registered in this project`)
          const target = resolveSpawnTarget(input)
          await validateSpawnTarget(target.backend, target.model, input.effort)
          // A registered project nobody has opened yet is opened now, as a request addressed to it would
          // be: a steer needs a thread that already exists, but a spawn exists to start work there.
          const named = input.project ? findProjectBySegment(input.project) : undefined
          if (named && named.id !== ctx.project.id && !otherOpenProjects().some((open) => open.project.id === named.id)) {
            await ctx.openProject?.(named.id)
          }
          const open = input.project ? openProjectNamed(input.project, "no thread can be started there from here") : undefined
          if (open && !open.threadSpawner) {
            throw new RpcRefusal(`project \`${projectSlugOf(open.project.id)}\` is open in Frizz but not taking new threads yet; retry in a moment`)
          }
          const from: ThreadMessageSender = { slug: sender.slug, title: threadTitleOf(sender), ...(open ? { project: projectSlugOf(ctx.project.id) } : {}) }
          const { from: _from, project: _project, pin, ...rest } = input
          const dispatch = {
            ...rest,
            ...(target.dispatchBackend !== undefined ? { backend: target.dispatchBackend } : {}),
            ...(target.model !== undefined ? { model: target.model } : {}),
          }
          const spawner = threadPermissionOf(sender)
          if (!open) return spawnForThread({ from, input: dispatch, spawner, pin })
          const made = await open.threadSpawner!({ from, input: dispatch, spawner, pin })
          return { ...made, project: projectSlugOf(open.project.id) }
        }, (result: SpawnThreadResult) => ({ detail: { spawned: result.slug, ...(result.project ? { spawnedIn: result.project } : {}) } }))
      },
    }),

    // Native agents are launched by the harness, not the dispatcher. Their PreToolUse
    // hooks send just the target, never the delegated task.
    agentQuota: query({
      input: z.object({ from: z.string().min(1), backend: z.enum(["claude", "codex"]), model: z.string().optional() }).strict(),
      output: z.object({ refused: z.string().optional() }),
      handler: async ({ input }) => {
        const parent = ctx.storage.getSession(input.from)
        if (!parent || (parent.backend ?? "claude") !== input.backend) return {}
        const inherit = input.model === "inherit" || (!input.model && input.backend === "codex")
        const model = inherit ? parent.model ?? undefined : input.model
        return { refused: await quotaRefusal(input.backend, model, threadAccountOf(parent)) }
      },
    }),

    // CHILD THREADS — `frizzctl spawn-child` (Settings.childThreads, 2026-11-04). A new thread on THIS board,
    // dispatched exactly as any thread is (so it runs on its harness's own runtime, with the project's
    // skills and instructions), plus one link: the calling thread becomes its parent. The board keeps the
    // child out of the human's queue and hands its rests to the parent (board.ts deriveChildHandoff,
    // scheduler SOURCE 17). colinhacks/frizz#71 tried this with a runtime of its own and was closed for
    // giving up the harness's tooling; this one has no runtime of its own to give anything up.
    //
    // PERMISSIONS: a child on the parent's own harness starts in the parent's CURRENT mode — what the
    // operator chose for that thread, not the dispatch default — and setThreadPermission cascades later
    // changes. One on the other harness starts in that harness's dispatch default: the modes do not map
    // across (a Codex `auto` is a sandbox with no network, which would cut the child off from `frizzctl`).
    spawnChild: mutation({
      input: SpawnChildInput,
      output: SpawnChildResult,
      handler: ({ input }) => {
        const auditBackend = input.backend ?? prefixedBackendOf(input.model) ?? "claude"
        return audit("spawnChild", {
          project: thisProject,
          thread: input.from,
          detail: { prompt: textDigest(input.prompt), backend: auditBackend, model: input.model ?? null, effort: input.effort ?? null },
        }, async (): Promise<SpawnChildResult> => {
          if (!ctx.getSettings().childThreads) {
            return { refused: "child threads are an experiment that is switched off on this machine (Settings → Child threads). Use an in-session sub-agent, or `frizzctl spawn-thread` for separate work" }
          }
          const sender = ctx.storage.getSession(input.from)
          if (!sender) throw new RpcRefusal(`the calling thread ${input.from} is not registered in this project`)
          if (sender.parent_slug && ctx.storage.getSession(sender.parent_slug)) {
            return { refused: "this thread is itself a child thread, and children cannot start children of their own. Use an in-session sub-agent, or hand the work back to your parent in your handoff" }
          }
          const target = resolveSpawnTarget(input)
          await validateSpawnTarget(target.backend, target.model, input.effort)
          const kind = target.backend
          const account = await spawnAccount(kind, input.account) ?? (kind === "claude" ? threadAccountOf(sender) : undefined)
          const refused = await quotaRefusal(kind, target.model ?? ctx.getSettings().model, account)
          if (refused) return { refused }
          const inherited = kind === (sender.backend ?? "claude")
            ? PermissionMode.safeParse(sender.permission_pending ?? sender.permission_mode)
            : undefined
          const from: ThreadMessageSender = { slug: sender.slug, title: threadTitleOf(sender) }
          const { from: _from, ...rest } = input
          const made = await startThread(
            { thread: from, child: true },
            {
              ...rest,
              ...(target.dispatchBackend !== undefined ? { backend: target.dispatchBackend } : {}),
              ...(target.model !== undefined ? { model: target.model } : {}),
            },
            { backend: kind, parentSlug: sender.slug, ...(inherited?.success ? { permissionMode: inherited.data } : {}) },
          )
          return { slug: made.slug, sessionId: made.sessionId }
        }, (result: SpawnChildResult) => ({ detail: "refused" in result ? { refused: result.refused } : { spawned: result.slug } }))
      },
    }),

    // A THREAD THAT ALREADY EXISTS BECOMES THE CALLER'S CHILD — `frizzctl adopt` (maintainer 2026-12-22). An
    // orchestrator running its work through threads that were started as siblings had no way to have their
    // handoffs: starting over as children would have thrown their context away mid-task.
    //
    // Nothing is interrupted, and nothing moves but the parent link and the questions it has open with the human,
    // which are the caller's from here (child-threads.ts handUpQuestions). Steps it handed over stay between it and
    // the human (board.ts cardsWithHuman), since their report is for the thread that needs them done.
    //
    // WHO MAY: a thread takes one for itself, never for another. One the human is using is theirs to give
    // (humanIsUsing), so the caller has to say they asked, which the audit log and the thread's own transcript record.
    adoptChildThread: mutation({
      input: ReparentThreadInput,
      output: AdoptChildThreadResult,
      handler: ({ input }) => audit("adoptChildThread", {
        project: thisProject,
        thread: input.thread,
        detail: { into: input.from, ...(input.humanAsked ? { humanAsked: true } : {}) },
      }, async (): Promise<AdoptChildThreadResult> => {
        if (!ctx.getSettings().childThreads) {
          throw new RpcRefusal("child threads are an experiment that is switched off on this machine (Settings → Child threads), so nothing was changed")
        }
        const { slug } = await ownProjectThread(input.thread, input.project, "nothing was changed", "and a child is always on its parent's own board, so nothing was changed")
        catchUpQuestionFences(slug)
        // NOTHING BELOW AWAITS until the change is made, so what is checked is what is changed.
        const caller = ctx.storage.getSession(input.from)
        if (!caller) throw new RpcRefusal(`the calling thread ${input.from} is not registered in this project`)
        const row = ctx.storage.getSession(slug)
        if (!row) throw new RpcRefusal(`no thread \`${slug}\` in this project, so nothing was changed`)
        const name = `«${threadTitleOf(row)}» (\`${slug}\`)`
        const own = childOfRow(ctx.storage, caller)
        const parent = childOfRow(ctx.storage, row)
        if (slug === caller.slug) throw new RpcRefusal("That is your own thread, and a thread cannot be its own child. Nothing was changed")
        if (parent?.slug === caller.slug) throw new RpcRefusal(`${name} is already your child thread. Nothing was changed`)
        if (own) throw new RpcRefusal(`this thread is itself a child thread, of «${own.title}» (\`${own.slug}\`), and children cannot have children of their own. Nothing was changed`)
        if (parent) throw new RpcRefusal(`${name} is already a child thread, of «${parent.title}» (\`${parent.slug}\`), and only that thread can let it go (\`frizzctl promote ${slug}\`). Nothing was changed`)
        const kids = ctx.storage.allSessions().filter((r) => r.parent_slug === slug && r.state !== "archived" && r.archived !== 1)
        if (kids.length) {
          throw new RpcRefusal(`${name} has ${kids.length === 1 ? "a child thread" : `${kids.length} child threads`} of its own (${kids.map((k) => `\`${k.slug}\``).join(", ")}), and children cannot have children. Nothing was changed. It can promote them first, or finish with them`)
        }
        if (row.state === "archived" || row.archived === 1) throw new RpcRefusal(`${name} is marked done, so there is nothing for it to hand you. Nothing was changed. A \`frizzctl steer\` reopens it; adopt it after that`)
        if ([slug, caller.slug].some((s) => takeoversInFlight.has(s))) throw new RpcRefusal(`${name} or this thread is part of a takeover in progress, so nothing was changed. Run this again once it has finished`)
        if (!input.humanAsked && !ctx.tailer.get(slug)) throw new RpcRefusal(`Frizz has not read ${name}'s transcript yet, so it cannot tell whether the human is using it, and nothing was changed. Run this again in a moment`)
        const using = input.humanAsked ? undefined : humanIsUsing(row)
        if (using) {
          throw new RpcRefusal(`${name} is one the human is using (${using}), and its replies would come to you instead of to them, so nothing was changed. If they told you to adopt it, run this again with \`--human-asked\`. Otherwise ask them on a question card first`)
        }
        ctx.storage.changeParent(slug, caller.slug, new Date().toISOString())
        const questions = movedQuestionViews(handUpQuestions(ctx.storage, { slug, parent_slug: caller.slug }, Date.now())?.questions ?? [])
        const steps = ctx.board.refresh().threads.find((t) => t.id === slug)?.cardsWithHuman?.steps ?? 0
        const told = await tellRole(caller, slug, adoptedThreadMessage({
          parent: { slug: caller.slug, title: threadTitleOf(caller) }, slug, questions: questions.map((q) => q.was), steps,
          ...(input.humanAsked ? { humanAsked: true } : {}),
        }))
        return { slug, title: threadTitleOf(row), ...told, questions, steps }
      }, (result: AdoptChildThreadResult) => ({ detail: { adopted: result.slug, delivery: result.delivery } })),
    }),

    // …AND A CHILD BECOMES AN ORDINARY THREAD AGAIN — `frizzctl promote`: it gets its own row, its rests go to the
    // human's queue, and it may ask them questions. Its parent may do it freely, since it only gives something
    // up. Anyone else, the child included, needs the human to have asked: a child that could leave when it
    // liked would be one no parent could count on.
    //
    // Allowed with the experiment switched off, which stops new children and nothing else.
    promoteChildThread: mutation({
      input: ReparentThreadInput,
      output: PromoteChildThreadResult,
      handler: ({ input }) => audit("promoteChildThread", {
        project: thisProject,
        thread: input.thread,
        detail: { by: input.from, ...(input.humanAsked ? { humanAsked: true } : {}) },
      }, async (): Promise<PromoteChildThreadResult> => {
        const { slug } = await ownProjectThread(input.thread, input.project, "nothing was changed", "and this only changes a thread of the caller's own board, so nothing was changed")
        // Nothing below awaits until the change is made, as in adoptChildThread.
        const caller = ctx.storage.getSession(input.from)
        if (!caller) throw new RpcRefusal(`the calling thread ${input.from} is not registered in this project`)
        const row = ctx.storage.getSession(slug)
        const parent = row && childOfRow(ctx.storage, row)
        if (!row || !parent) throw new RpcRefusal(`${row ? `«${threadTitleOf(row)}» (\`${slug}\`)` : `\`${slug}\``} is not a child thread, so nothing was changed`)
        const parentRow = ctx.storage.getSession(parent.slug)!
        const from: ThreadMessageSender = { slug: parent.slug, title: threadTitleOf(parentRow) }
        const byParent = caller.slug === parent.slug
        if (!byParent && !input.humanAsked) {
          throw new RpcRefusal((slug === caller.slug
            ? `you are a child thread of «${from.title}» (\`${from.slug}\`), which decides that: ask it with \`frizzctl steer ${from.slug}\``
            : `«${threadTitleOf(row)}» (\`${slug}\`) is a child thread of «${from.title}» (\`${from.slug}\`), which decides that: ask it with \`frizzctl steer ${from.slug}\``) +
            ". If the human told you to, run this again with `--human-asked`. Nothing was changed")
        }
        // Nothing is woken only to hear that it moved: a finished child is reopened first, by whoever wants it.
        if (row.state === "archived" || row.archived === 1) throw new RpcRefusal(`«${threadTitleOf(row)}» (\`${slug}\`) is marked done, so nothing was changed. Reopen it with a \`frizzctl steer\` and promote it after that`)
        if (takeoversInFlight.has(slug)) throw new RpcRefusal(`«${threadTitleOf(row)}» (\`${slug}\`) is part of a takeover in progress, so nothing was changed. Run this again once it has finished`)
        ctx.storage.changeParent(slug, null, new Date().toISOString())
        ctx.board.refresh()
        const asked = input.humanAsked ? { humanAsked: true as const } : {}
        const told: { delivery: RoleNoticeDelivery; why?: string } = slug === caller.slug ? { delivery: "self" }
          : await tellRole(caller, slug, promotedThreadMessage({ parent: from, slug, byParent, ...asked }))
        const parentOpen = parentRow.state !== "archived" && parentRow.archived !== 1
        if (!byParent && parentOpen) await tellRole(caller, parent.slug, childPromotedMessage({ slug, title: threadTitleOf(row), ...asked }), false)
        return { slug, title: threadTitleOf(row), ...told, parent: from }
      }, (result: PromoteChildThreadResult) => ({ detail: { promoted: result.slug, was: result.parent.slug, delivery: result.delivery } })),
    }),

    // The human's fork, from the thread's Send menu (forkThreadFrom).
    forkThread: mutation({
      input: ForkThreadInput,
      output: ForkThreadResult,
      handler: ({ input }) => forkThreadFrom("human", input),
    }),

    // ASK ASIDE (aside.ts): a read-only, unsaved answer about this thread's conversation up to its last
    // finished turn. The mutation keeps the aside in the thread's aside table and hands it to the server's
    // one runner, which answers a few at a time and queues the rest; the page polls `asideRun`.
    askAside: mutation({
      input: AskAsideInput,
      output: AskAsideResult,
      handler: ({ input }) => audit("askAside", {
        project: thisProject,
        thread: input.slug,
        detail: { question: textDigest(input.question) },
      }, async (): Promise<AskAsideResult> => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new RpcRefusal(`no thread ${input.slug} in this project`)
        if ((row.backend ?? "claude") !== "claude") throw new RpcRefusal("Ask aside is only available on Claude threads")
        const transcriptId = row.transcript_id ?? row.session_id
        const end = claudeLastTurnEnd(ctx.project, transcriptId)
        if (!end) throw new RpcRefusal("there's nothing to ask about until the thread's first turn finishes")
        const refused = asides.refusal(ctx.project.id, input.slug)
        if (refused) throw new RpcRefusal(refused)
        // The project's Claude launch prefix, as a thread's worker gets it (claude-agent-broker-bridge.ts): an
        // aside a thread could run under its secret injector or sandbox must not run outside them.
        let launchPrefix: string[]
        try {
          launchPrefix = launchPrefixArgv(ctx.getSettings(), "claude", { cwd: ctx.project.dir })
        } catch (error) {
          throw new RpcRefusal(error instanceof Error ? error.message : String(error))
        }
        const account = threadAccountOf(row)
        let credentialDir: string | undefined
        if (account) {
          try {
            credentialDir = await ctx.accountHelper?.credentialDir?.(account)
          } catch (error) {
            throw new RpcRefusal(error instanceof Error ? error.message : String(error))
          }
          if (!credentialDir) throw new RpcRefusal(`no account helper can sign in as ${account.name}`)
        }
        const id = randomUUID()
        ctx.storage.addThreadAside({ id, slug: input.slug, question: input.question, askedAtMs: Date.now() }, ASIDE_KEEP)
        asides.start({
          id,
          slug: input.slug,
          projectId: ctx.project.id,
          transcriptId,
          at: end.uuid,
          cwd: ctx.project.dir,
          executable: resolveClaudeExecutableAbsolute(ctx.claudeBin ?? "claude"),
          ...(launchPrefix.length ? { launchPrefix } : {}),
          ...(credentialDir ? { credentialDir } : {}),
          question: input.question,
          ...(row.model ? { model: row.model } : {}),
          onChange: (p: AsideProgress) => void ctx.storage.updateThreadAside(id, { status: p.status, answer: p.answer, steps: JSON.stringify(p.steps), error: p.error ?? null }),
        })
        return { id, seenUntil: end.at }
      }),
    }),
    asideRun: query({
      input: AsideRunInput,
      output: AsideRunView,
      handler: async ({ input }) => {
        const row = ctx.storage.getThreadAside(input.id)
        if (!row || row.thread_slug !== input.slug) throw new RpcRefusal("This aside is no longer available. Ask again.")
        return asideView(row)
      },
    }),
    // A thread's asides, newest first, for the rail beside it (web FocusRail), which polls while one runs.
    threadAsides: query({
      input: ThreadAsidesInput,
      output: ThreadAsidesResult,
      handler: async ({ input }) => ({ asides: ctx.storage.listThreadAsides(input.slug, ASIDE_LIST).map(asideView) }),
    }),

    // The × on a FAILED send's bubble, and the second half of its Edit (the client has already put the
    // words back into the prompt box). The only way a failed entry leaves the ledger by hand — nothing
    // ages it, so without this a failure the operator has dealt with would sit at the tail for good.
    // No session guard: the entry is inert text on this slug's row, and dismissing it touches no worker.
    dismissFailedFollowUp: mutation({
      input: DismissFailedFollowUpInput,
      output: DismissFailedFollowUpResult,
      handler: async ({ input }) => {
        const questions = deliveryItem(ctx.storage, input.slug, input.deliveryId)?.questions ?? []
        const dismissed = dismissFailedDelivery(ctx.storage, input.slug, input.deliveryId)
        if (dismissed) ctx.transcriptChange.emit([input.slug])
        // THE ANSWERS IT CARRIED NEVER ARRIVED (DeliveryLedgerItem.questions): their cards come back to be
        // answered, and its dismissals ride the next send, rather than reading as told to a worker that
        // heard nothing.
        if (dismissed && questions.filter((id) => ctx.storage.unsettleUndelivered(input.slug, id)).length > 0) ctx.board.refresh()
        return { dismissed }
      },
    }),

    // Take a queued follow-up BACK — the operator clicked their own gray bubble to unqueue it and get
    // the words back in the prompt box. The whole value of this is that it is TRUTHFUL: it reports
    // whether the provider actually removed the message, and never claims a retraction it did not get.
    //
    // Only a broker-backed Claude row can do it, because only there does frizz hold a control channel
    // into a queue that still exists. A LEGACY row's text was typed into Claude Code's own TUI composer
    // back when frizz drove one, and a codex app-server steer goes straight into the running turn — in
    // both cases the message has left every surface frizz can address, and the honest answer is
    // "too late", not a silent no-op.
    unqueueFollowUp: mutation({
      input: UnqueueFollowUpInput,
      output: UnqueueFollowUpResult,
      handler: async ({ input }) => {
        const row = currentOwnedSession(input.slug, input.sessionId)
        if (!row) throw new Error("This thread is no longer the session this tab is looking at")
        // A message Frizz is HOLDING for the agent's rest was never handed to any runtime, so taking it
        // back is Frizz's alone to do, on every backend: drop the entry and the words go back to the
        // prompt box. A null here means it was released in the meantime, and the ordinary rules below
        // decide what can still be done about it.
        if (dropHeldDelivery(ctx.storage, input.slug, input.deliveryId) !== null) {
          ctx.transcriptChange.emit([input.slug])
          ctx.board.refresh()
          return { unqueued: true }
        }
        if (row.backend === "opencode") {
          const bridge = ctx.opencodeBridge
          if (!bridge || !row.agent_session_id) throw new Error("The OpenCode bridge is unavailable; cannot unqueue this follow-up")
          const cancelled = await bridge.cancelQueued(opencodeRefOf(row), input.deliveryId)
          if (!cancelled) return { unqueued: false, reason: "That message has already reached the agent" }
          cancelDelivery(ctx.storage, input.slug, input.deliveryId)
          ctx.transcriptChange.emit([input.slug])
          ctx.board.refresh()
          return { unqueued: true }
        }
        if (row.backend !== "claude" || row.claude_runtime !== "broker") {
          return { unqueued: false, reason: "This thread's runtime can't take a message back once it's been sent" }
        }
        const bridge = ctx.claudeBroker
        if (!bridge) throw new Error("Claude session broker is unavailable; cannot unqueue this follow-up")
        // ONE refusal sentence for every way this can be too late — and it deliberately does NOT claim
        // the message was DELIVERED, which is what it used to say.
        //
        // `cancelled: false` proves exactly one thing: the message is not in the queue any more. The
        // obvious reading is "the agent picked it up", and that is what happens in every state frizz has
        // been able to reach. But the SDK documents another: once a batch is dequeued and coalesced,
        // cancelling a member answers false whether its content still runs or the whole batch was
        // dropped. Probed hard for that (_live_sdk_cancel_coalesced.mts) and could not reach it — which
        // is not the same as proving it absent, so the wording must not depend on the answer. What frizz
        // knows is that the message left the queue and is beyond its reach; the bubbles it could not
        // retract stay gray rather than flipping to delivered, so an undelivered message keeps LOOKING
        // undelivered whichever reading is true.
        const tooLate = { unqueued: false, reason: "Too late — that message has already left the queue, so frizz can't take it back" }
        const item = deliveryItem(ctx.storage, input.slug, input.deliveryId)
        // Already retracted — a double click, or a second tab clicking the same bubble. Idempotent
        // rather than "too late": the message really is gone, and saying otherwise would be a lie in
        // the dangerous direction.
        if (item?.state === "cancelled") return { unqueued: true }
        // A write-ahead entry is not in any provider queue yet (or never reached one), so there is
        // nothing to cancel at the daemon, and asking it would answer "too late" — the wrong story.
        if (item?.state === "sending") return { unqueued: false, reason: "That message is still being sent — try again in a moment" }
        if (item?.state === "failed") return { unqueued: false, reason: "That message was never delivered — use Edit on it to get the text back" }
        // A retired ledger row means the tailer already correlated this send's delivery evidence — the
        // agent has it. It is also where a deliveryId frizz never sent lands, which the UI cannot
        // produce (every clickable bubble is one frizz itself projected from a ledger row).
        //
        // The row is also what makes a successful cancel SAFE to perform: without it there is nothing
        // to tombstone, and the orphaned JSONL enqueue bubble would stay on screen — which reads
        // exactly like the cancel failed.
        if (!item) return tooLate
        const cancelled = await bridge.cancelFollowUp({
          threadSlug: input.slug,
          sessionId: row.session_id,
          deliveryId: input.deliveryId,
        })
        // ORDER: tombstone only AFTER the provider confirms. Recording a cancellation frizz did not get
        // would hide a message the agent is about to read — the one failure this feature must not have.
        if (!cancelled) return tooLate
        cancelDelivery(ctx.storage, input.slug, input.deliveryId)
        ctx.board.refresh()
        return { unqueued: true }
      },
    }),

    // PUSH IT THROUGH NOW — the ↑ that appears left of a queued bubble on hover. The message is already
    // in the daemon's queue, so this sends nothing: it is the second half of `followUp`'s `interrupt`
    // flag with the delivery half already done. The runtime moves a running call to the background and
    // takes the queue in, or aborts the turn when it has nothing it can move, and the queue then opens
    // the next one (see the ORDER IS THE CONTRACT note on interruptTurn) — either way what is queued is
    // read now, which is exactly what the operator is asking for.
    //
    // Same gates as unqueueFollowUp, and for the same reason: only a broker-backed Claude row gives frizz
    // a control channel into a live turn. A legacy row and a codex steer have no interrupt frizz can
    // send, and the honest answer is to say so rather than no-op.
    deliverQueuedNow: mutation({
      input: DeliverQueuedNowInput,
      output: DeliverQueuedNowResult,
      handler: async ({ input }) => {
        const row = currentOwnedSession(input.slug, input.sessionId)
        if (!row) throw new Error("This thread is no longer the session this tab is looking at")
        // With no steer there is nothing "now" can mean: a released message would only wait in the
        // bridge instead of the ledger. A tab from before the composer knew can still ask.
        if (!backendFollowUps(row.backend).steer) return { interrupted: false, reason: "This agent reads a message when its turn ends, so it can't be sent sooner" }
        // The next message Frizz was HOLDING for the rest goes to the runtime first — the operator has just
        // said not to wait — and then the interrupt below pushes the runtime's queue through, it included.
        // One message, as a rest would hand over: the queue goes out one at a time (nextHeldRelease). On a
        // runtime with no interrupt the release is the entire act, and it is a steer there, read at the
        // agent's next step.
        const released = await releaseHeldFollowUps(input.slug, { force: true })
        if (input.releaseOnly) {
          return released > 0 ? { interrupted: false, released } : { interrupted: false, reason: "That message has already been sent" }
        }
        // OpenCode reads a steer at its next step boundary; send now interrupts the running step with
        // `resume`, so the execution starts again with the message in it rather than ending.
        if (row.backend === "opencode") {
          const bridge = ctx.opencodeBridge
          const pushed = bridge && row.agent_session_id ? await bridge.pushSteers(opencodeRefOf(row)) : "nothing"
          if (pushed === "pushed") return released > 0 ? { interrupted: true, released } : { interrupted: true }
          if (released > 0) return { interrupted: false, released }
          return {
            interrupted: false,
            reason: pushed === "subagent"
              ? "A sub-agent is running, and sending now would stop it. The message is read when it finishes"
              : "This thread has no turn running, so nothing is ahead of that message",
          }
        }
        if (row.backend !== "claude" || row.claude_runtime !== "broker") {
          return released > 0
            ? { interrupted: false, released }
            : { interrupted: false, reason: "Send now isn't available on this thread's runtime" }
        }
        const bridge = ctx.claudeBroker
        if (!bridge) throw new Error("Claude session broker is unavailable; cannot interrupt this turn")
        // false = no live daemon to interrupt. Not an error and not a lost message: the send is still
        // queued and gets read the ordinary way, so the refusal says "no faster", never "gone".
        // Same snapshot-then-note as followUp's interrupt: when this ends in an abort that kills
        // background children, the worker is told which (interrupt-ended.ts). A send-now that moved
        // the running call aside ends none.
        const childrenBefore = runningSubAgentsOf(ctx.tailer.get(input.slug))
        if (!bridge.interruptTurn({ threadSlug: input.slug, sessionId: row.session_id })) {
          return released > 0
            ? { interrupted: false, released }
            : { interrupted: false, reason: "This thread has no turn running, so nothing is ahead of that message" }
        }
        void noteSubAgentsEndedByInterrupt(
          { tailer: ctx.tailer, storage: ctx.storage, log: (line) => frizzLog.info("interrupt", line) },
          { slug: input.slug, sessionId: row.session_id, before: childrenBefore, interruptedAtMs: Date.now() },
        )
        // The next turn opens on the queue, so those messages are read rather than waiting — say so now
        // instead of leaving them gray until their delivery records reach disk, which is the entire wait
        // this button exists to end. The ledger is not JSONL bytes, so the frame has to be emitted here.
        if (deliverOutstandingDeliveries(ctx.storage, input.slug)) ctx.transcriptChange.emit([input.slug])
        return { interrupted: true, ...(released > 0 ? { released } : {}) }
      },
    }),

    // COMPACT NOW — the button in the context meter's hover panel (CompactThreadInput). Each harness
    // already has its own manual compaction, so this only reaches it: a broker Claude row is sent the
    // literal `/compact`, which the Agent SDK runs as a local slash command (probed against the pinned
    // SDK 2026-09-26: `system/compact_boundary` with trigger "manual", then a `Compacted` local-command
    // record — no model turn), and an app-server codex row gets `thread/compact/start`.
    //
    // NOT a follow-up, although the Claude half travels the same channel: no ledger entry (the
    // transcript's own compaction divider is the receipt), no gap note (Claude Code reads text after
    // `/compact` as summarization instructions, so the note would steer the summary), and no reopen or
    // un-park — tidying a thread's context says nothing about whether it should wake.
    //
    // Refused mid-turn. A queued `/compact` did wait for a plain turn to end in the probe, but a turn
    // with tool calls can splice queued input in between them, where the text is no longer a command;
    // the panel offers the button only at rest, and this is the same rule for a stale tab.
    compactThread: mutation({
      input: CompactThreadInput,
      handler: async ({ input }) => {
        const row = currentOwnedSession(input.slug, input.sessionId)
        if (!row) throw new Error("This thread is no longer the session this tab is looking at")
        if (hasPendingPermissionChange(row)) throw new Error("Wait for the current permission change to finish, then compact")
        const telemetry = ctx.tailer.get(input.slug)
        if (telemetry?.turn === "in-flight") throw new Error("Wait for the current turn to end, then compact")
        if (row.backend === "codex") {
          const bridge = ctx.codexAppServer
          if (!bridge) throw new Error("Codex app-server is unavailable; cannot compact this thread")
          if (row.codex_runtime !== "app-server") throw new Error("Send this thread a message first — it predates the Codex app-server")
          const binding = bridge.binding(input.slug, row.session_id)
          if (!binding || binding.state !== "active") await bridge.resumeOwnedSession(input.slug, row.session_id)
          await bridge.compactThread(input.slug, row.session_id)
          ctx.board.refresh()
          return
        }
        if (row.backend === "opencode") {
          const bridge = ctx.opencodeBridge
          if (!bridge || !row.agent_session_id) throw new Error("The OpenCode bridge is unavailable; cannot compact this thread")
          await bridge.compact(opencodeRefOf(row))
          if (row.exited === 1) ctx.storage.setExitedIfCurrent(input.slug, row.session_id, row.runtime_generation ?? 0, false)
          ctx.board.refresh()
          return
        }
        if (row.backend === "antigravity") {
          // `/compact` is one of Antigravity's own commands, taken as a prompt. The session keeps its
          // system prompt (the contract) through it.
          const bridge = ctx.antigravityBridge
          if (!bridge) throw new Error("The Antigravity bridge is unavailable; cannot compact this thread")
          const result = await bridge.followUp({ threadSlug: input.slug, sessionId: row.session_id, cwd: ctx.project.dir, agySessionId: row.agent_session_id ?? null, ...antigravityProfileOf(row), text: "/compact", human: true })
          if (result.agySessionId !== row.agent_session_id) ctx.storage.setAgentSession(input.slug, result.agySessionId)
          if (row.exited === 1) ctx.storage.setExitedIfCurrent(input.slug, row.session_id, row.runtime_generation ?? 0, false)
          ctx.board.refresh()
          return
        }
        if (row.backend !== "claude" || row.claude_runtime !== "broker") {
          throw new Error("This thread's runtime can't be compacted from Frizz")
        }
        const bridge = ctx.claudeBroker
        if (!bridge) throw new Error("Claude session broker is unavailable; cannot compact this thread")
        // The same cold-resume inputs a follow-up carries: a hibernated daemon is resumed to run the
        // command, and it must come back as the worker it was.
        await bridge.followUp({
          ...claudeResumeOptions(row, ctx.project.dir, ctx.getSettings()),
          threadSlug: input.slug,
          sessionId: row.session_id,
          text: "/compact",
          // A process latched on its own usage-limit 429 cannot summarize any more than it can answer.
          freshProcess: needsFreshProcessForLimit(telemetry?.limitFault, Date.now(), mayHaveLiveBackgroundWork(telemetry)),
        })
        // The bridge accepted the command, so a deliberate stop is over — see followUp's same write.
        if (row.exited === 1) ctx.storage.setExitedIfCurrent(input.slug, row.session_id, row.runtime_generation ?? 0, false)
        ctx.board.refresh()
      },
    }),

    // Per-thread permission/sandbox control. Idle conversations reattach with backend-native launch
    // flags; active work, pending approvals, and unsent native drafts fail closed with a precise error.
    setThreadPermission: mutation({
      input: SetThreadPermissionInput,
      output: SetThreadPermissionResult,
      // Audited: this is how a thread is moved to bypass, and a follow-up sent a second later records
      // only the follow-up (audit.ts `setThreadPermission`).
      handler: ({ input }) => audit("setThreadPermission", () => {
        const before = ctx.storage.getSession(input.slug)
        return { project: thisProject, thread: input.slug, detail: { from: before?.permission_pending ?? before?.permission_mode ?? null, to: input.permissionMode } }
      }, async () => {
        const thread = (await ctx.board.snapshot()).threads.find((t) => t.id === input.slug)
        if (!thread || thread.foreign || thread.kind !== "session") throw new Error(`thread ${input.slug} is not editable`)
        // EVERY codex thread persists its sandbox and applies it on the next turn: there is no separate
        // worker process to reattach. Keying this on `codex_runtime === "app-server"` instead of the
        // backend let a LEGACY codex row (dispatched pre-cutover, codex_runtime NULL, not yet migrated)
        // fall into the CLAUDE-only permission controller that used to follow, which would have read its
        // Codex TUI as a Claude composer. That controller is gone (see the Claude branch below), but the
        // BACKEND test stays: followUp branches the same way and migrates such a row on contact.
        const permRow = ctx.storage.getSession(input.slug)
        if (permRow?.backend === "acp") throw new Error("An ACP agent enforces its own permissions; Frizz has no mode to set on it")
        if (permRow?.backend === "opencode") {
          const bridge = ctx.opencodeBridge
          if (!bridge || !permRow.agent_session_id) throw new Error("The OpenCode bridge is unavailable; cannot change this thread's permissions")
          // Live on the session at once, which is why the row is written after, not before: a refusal
          // from the service must leave the control reading what is really in force.
          await bridge.setPermission(opencodeRefOf(permRow), opencodeModeOf(input.permissionMode))
          ctx.storage.setPermissionMode(input.slug, input.permissionMode)
          ctx.board.refresh()
          return { effect: "applied" as const }
        }
        if (permRow?.backend === "antigravity") {
          // Stored first: it is what the next open launches on, whatever becomes of the live agent. Four
          // of the modes are a session option the agent takes at once. Bypass is a launch flag, so a move
          // to or from it restarts the agent (now when it is idle, at the turn's end otherwise) and the
          // session resumes on the new one, which is the "next turn" answer.
          ctx.storage.setPermissionMode(input.slug, input.permissionMode)
          ctx.board.refresh()
          const live = ctx.antigravityBridge
            ? await ctx.antigravityBridge.setProfile(input.slug, permRow.session_id, { ...antigravityProfileOf(permRow), permissionMode: input.permissionMode })
            : { applied: false as const }
          return { effect: !live.applied ? "next-resume" as const : "restarting" in live && live.restarting ? "next-turn" as const : "applied" as const }
        }
        if (permRow?.backend === "codex") {
          // Persist FIRST and unconditionally: the registry is the operator's stated intent, it is what
          // every later cold resume now carries (resumeSandboxOverride), and it must survive even if the
          // eager apply below cannot reach the app-server.
          ctx.storage.setPermissionMode(input.slug, input.permissionMode)
          ctx.board.refresh()
          // Then apply it to the LIVE thread. Before this the handler stopped at the line above and told
          // the operator "saved for the next resume" — a promise nothing kept, because no resume path
          // sent a sandbox at all. `thread/settings/update` retunes a loaded thread in place, and the
          // bridge only reports `applied` once the app-server's own `thread/settings/updated`
          // notification confirms the new policy.
          const bridge = ctx.codexAppServer
          const sandbox = codexSandbox(input.permissionMode) as CodexSandboxMode
          if (bridge && bridge.binding(input.slug, permRow.session_id)) {
            try {
              const applied = await bridge.setSandbox({ threadSlug: input.slug, sessionId: permRow.session_id, sandbox })
              // A change made against a RUNNING turn is accepted and durable, but the running turn keeps
              // the policy it started under — so say "next turn", never "applied to the live session".
              if (applied.applied) {
                cascadePermissionToChildren(input.slug, "codex", input.permissionMode)
                return { effect: applied.turnInFlight ? "next-turn" as const : "applied" as const }
              }
            } catch {
              // A bridge that cannot reach the app-server (or a thread it no longer holds) is not an
              // error the operator needs to see: the intent is already persisted and the next resume
              // carries it. Fall through to the pre-existing "next-resume" answer.
            }
          }
          cascadePermissionToChildren(input.slug, "codex", input.permissionMode)
          return { effect: "next-resume" as const }
        }
        // Claude: persist the operator's intent, then RETIRE THE WORKER PROCESS so the next turn starts
        // under the new launch flag.
        //
        // Retiring it is not a heavy-handed reading of "change the mode" — it is the only reading real
        // `claude` allows. A live session cannot be moved to bypass at all: the SDK's `setPermissionMode`
        // is refused with "Cannot set permission mode to bypassPermissions because the session was not
        // launched with --dangerously-skip-permissions", measured against the real binary in
        // `_live_sdk_mode_switch.mts` (the session survives the refusal; it simply stays as it was). And
        // a daemon idles for six hours before it exits on its own, so a mode that waits for the process
        // to die naturally is a mode the operator does not get today.
        //
        // Nothing durable is lost. This is the Restart worker verb's mechanism — the transcript is on
        // disk and the next follow-up cold-resumes it (Claude Code keeps the system prompt the thread started
        // with, whatever the resume sends: see command watches in workerPrompt.ts) — and its cost is
        // the in-memory sub-agents. That cost is why the client fences this control on a thread that is
        // idle and has no unresolved background operation (threadPermissions.ts), and why the effect
        // reported below is `next-turn` rather than `applied`: no turn is running to apply it TO.
        //
        // This used to branch — a broker row persisted and reported next-resume, while a TERMINAL-backed
        // row went through the permission controller, which inspected the live TUI's composer to protect
        // an unsent draft and then relaunched the conversation with a different launch flag. No row runs
        // in a terminal any more, so that whole apparatus (permission-controller.ts, 421 lines of screen
        // scraping) went with the transport it served and this is the only path left.
        ctx.storage.setPermissionMode(input.slug, input.permissionMode)
        ctx.board.refresh()
        // `next-resume` is the honest answer when there was no process to retire: the intent is stored
        // and the next start — whenever that is — reads it.
        const retired = permRow?.session_id !== undefined && ctx.claudeBroker?.retireDaemon({
          threadSlug: input.slug,
          sessionId: permRow.session_id,
        }) === true
        cascadePermissionToChildren(input.slug, "claude", input.permissionMode)
        return { effect: retired ? "next-turn" as const : "next-resume" as const }
      }, (result) => ({ detail: { effect: result.effect } })),
    }),

    threadProfileOptions: query({
      input: ThreadProfileOptionsInput,
      output: ThreadProfileOptionsResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} is not editable`)
        const claudeModels = row.backend === "claude"
          ? await readClaudeModels({ claudeBin: ctx.claudeBin, cwd: ctx.project.dir })
          : undefined
        return threadProfileOptions(row.backend, claudeModels, row.backend === "codex" ? await currentCodexModels(ctx) : undefined)
      },
    }),

    // The composer's `/` typeahead asks the thread's HARNESS for its skills — the broker daemon's
    // `supportedCommands()` for Claude, the app-server's `skills/list` for Codex, `/api/skill` for
    // OpenCode. Frizz owns no skill discovery of its own, on purpose: the harness already resolves
    // plugins, project and global roots and enable state, and a frizz-side scan could only drift from
    // what the session actually loaded. Unavailability (no live daemon, a legacy row, an old broker)
    // THROWS with a reason; the web treats any failure as "no suggestions" rather than surfacing an error.
    //
    // The new-thread box names a BACKEND instead (colinhacks/frizz#79): there is no thread to ask, so it
    // asks what a new thread of that agent in this project would get. Claude's skills probe is a session
    // started the way a worker is, Codex's `skills/list` and OpenCode's `/api/skill` take the project's
    // directory. The other agents list commands only for a live session, so the box gets nothing rather
    // than another thread's list, which could name what this agent does not have.
    threadSkills: query({
      input: ThreadSkillsInput,
      output: ThreadSkillsResult,
      handler: async ({ input }) => {
        if ("backend" in input) {
          let skills: ThreadSkill[] = []
          if (input.backend === "claude") {
            // Nor is it a reason to fetch a runtime still waiting for its first thread (as Codex's).
            if (isRuntimeDeferred("claude")) return { skills: [] }
            if (!ctx.claudeSkillsProbe) throw new Error("This server has no Claude skills probe")
            skills = await ctx.claudeSkillsProbe().skills()
          } else if (input.backend === "codex") {
            if (!ctx.codexAppServer) throw new Error("This server has no Codex app-server to ask for skills")
            skills = await ctx.codexAppServer.listSkillsForCwd(ctx.project.dir)
          } else if (input.backend === "opencode") {
            if (!ctx.opencodeBridge) throw new Error("This server has no OpenCode bridge to ask for skills")
            skills = await ctx.opencodeBridge.listSkills(ctx.project.dir)
          }
          return { skills: skills.sort((a, b) => a.name.localeCompare(b.name)) }
        }
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} has no session to ask for skills`)
        let skills: ThreadSkill[]
        if (row.backend === "opencode") {
          if (!ctx.opencodeBridge) {
            throw new Error("This OpenCode thread has no bridge to ask for skills")
          }
          skills = await ctx.opencodeBridge.listSkills(ctx.project.dir, row.session_id)
        } else if (row.backend === "antigravity") {
          // Antigravity's slash commands (`/goal`, `/schedule`, `/plan`…), which it lists for a live session.
          skills = ctx.antigravityBridge?.commands(input.slug, row.session_id) ?? []
        } else if (row.backend === "acp") {
          skills = [] // an ACP agent's skills are its own; the protocol lists commands, not skills
        } else if (row.backend === "codex") {
          if (!isAppServerCodexRow(row) || !ctx.codexAppServer) {
            throw new Error("This Codex thread has no app-server session to ask for skills")
          }
          skills = await ctx.codexAppServer.listSkills(input.slug, row.session_id)
        } else {
          if (row.claude_runtime !== "broker" || !ctx.claudeBroker) {
            throw new Error("This Claude thread has no broker session to ask for skills")
          }
          skills = await ctx.claudeBroker.listSkills({ threadSlug: input.slug, sessionId: row.session_id })
        }
        return { skills: skills.sort((a, b) => a.name.localeCompare(b.name)) }
      },
    }),

    // The prompt box's MCP menu — the plug in its icon row. mcp-status.ts decides where a reading comes
    // from (a thread's live session, the project's Claude probe, the Codex app-server) and owns the
    // sign-in attempts. Unavailability THROWS with a reason, which the menu shows in place of the list.
    mcpStatus: query({
      input: McpStatusInput,
      output: McpStatusResult,
      handler: async ({ input }) => {
        if (!ctx.mcp) throw new Error("MCP status is not available on this server")
        return await ctx.mcp.status(input)
      },
    }),

    // Re-read the project's MCP configuration into its running threads: the plug menu's Reload, and
    // `frizzctl mcp reload` from an agent that just edited `.mcp.json` (it passes its own slug, as every
    // worker call does). mcp-status.ts `reload` has the rule; the result says what changed.
    mcpReload: mutation({
      input: McpReloadInput,
      output: McpReloadResult,
      handler: async ({ input }) => {
        if (!ctx.mcp) throw new Error("MCP reload is not available on this server")
        return await ctx.mcp.reload(input)
      },
    }),

    mcpSignIn: mutation({
      input: McpSignInInput,
      output: McpSignInResult,
      handler: async ({ input }) => {
        if (!ctx.mcp) throw new Error("MCP sign-in is not available on this server")
        return await ctx.mcp.signIn(input.target, input.server)
      },
    }),

    mcpSignInPoll: query({
      input: McpSignInAttemptInput,
      output: McpSignInPollResult,
      handler: async ({ input }) => {
        if (!ctx.mcp) throw new Error("MCP sign-in is not available on this server")
        return ctx.mcp.poll(input.attemptId)
      },
    }),

    // The paste box: the address a sign-in's last page landed on, from a browser that could not reach this
    // machine's `localhost`. Delivered only to the loopback port that attempt's own redirect named.
    mcpSignInFinish: mutation({
      input: McpSignInFinishInput,
      output: McpSignInPollResult,
      handler: async ({ input }) => {
        if (!ctx.mcp) throw new Error("MCP sign-in is not available on this server")
        return await ctx.mcp.finish(input.attemptId, input.callbackUrl)
      },
    }),

    mcpSignInCancel: mutation({
      input: McpSignInAttemptInput,
      output: McpSignInPollResult,
      handler: async ({ input }) => {
        if (!ctx.mcp) throw new Error("MCP sign-in is not available on this server")
        return ctx.mcp.cancel(input.attemptId)
      },
    }),

    setThreadProfile: mutation({
      input: SetThreadProfileInput,
      output: SetThreadProfileResult,
      handler: async ({ input }) => {
        const thread = (await ctx.board.snapshot()).threads.find((candidate) => candidate.id === input.slug)
        if (!thread || thread.foreign || thread.kind !== "session") throw new Error(`thread ${input.slug} is not editable`)
        // Codex takes model/effort per turn (turn/start) — no process handoff at all. Persist them; the
        // next follow-up turn picks them up. Branch on the BACKEND, not codex_runtime: the profile
        // controller that used to follow was Claude-only, so a legacy (unmigrated) codex row must not
        // reach its reattach.
        const profRow = ctx.storage.getSession(input.slug)
        if (profRow?.backend === "acp") {
          // The model rides the row's slug (`acp:<agent>@<model>`) and has no effort axis. The AGENT
          // cannot change under a session — the ACP session belongs to the process that opened it —
          // so a slug naming another agent is refused. A live session takes the model now through
          // session/set_config_option; otherwise the slug is applied when the session next opens.
          if (acpAgentIdFromModel(input.model) !== acpAgentIdFromModel(profRow.model ?? "")) {
            throw new Error("An ACP thread's agent cannot change; pick a model of the same agent")
          }
          ctx.storage.setProfile(input.slug, input.model, "")
          const live = ctx.acpBridge ? await ctx.acpBridge.setModel(input.slug, profRow.session_id, acpModelIdFromModel(input.model)) : { applied: false }
          ctx.board.refresh()
          return { effect: live.applied ? "applied" as const : "next-resume" as const }
        }
        if (profRow?.backend === "opencode") {
          // The slug carries the model and its variant. A session takes a new model at once, and it is the
          // next step that runs on it.
          const selected = opencodeModelRef(input.model)
          const bridge = ctx.opencodeBridge
          if (!selected) throw new Error("Pick a model OpenCode lists")
          if (!bridge || !profRow.agent_session_id) throw new Error("The OpenCode bridge is unavailable; cannot change this thread's model")
          await bridge.setModel(opencodeRefOf(profRow), selected)
          ctx.storage.setProfile(input.slug, input.model, "")
          ctx.board.refresh()
          return { effect: "applied" as const }
        }
        if (profRow?.backend === "antigravity") {
          // The slug names the model and the effort its thinking level, which only some models take. A
          // live session takes both now (session/set_config_option); otherwise the next open applies
          // them. The row records what the session runs at, so a level the model does not take is stored
          // as none rather than as a promise.
          if (!isAntigravityModel(input.model)) throw new Error("Pick a model Antigravity lists")
          const live = ctx.antigravityBridge
            ? await ctx.antigravityBridge.setProfile(input.slug, profRow.session_id, { ...antigravityProfileOf(profRow), modelId: antigravityModelId(input.model) ?? null, effort: input.effort || null })
            : { applied: false as const }
          ctx.storage.setProfile(input.slug, input.model, live.applied ? ("effort" in live && live.effort) || "" : input.effort ?? "")
          ctx.board.refresh()
          return { effect: live.applied ? "applied" as const : "next-resume" as const }
        }
        if (!input.effort) throw new Error(`effort is required for a ${profRow?.backend ?? "claude"} thread`)
        if (profRow?.backend === "codex") {
          ctx.storage.setProfile(input.slug, input.model, input.effort)
          ctx.board.refresh()
          return { effect: "next-resume" as const }
        }
        // Claude: model/effort are fixed at fork time (the SDK takes them at query start), so a live
        // daemon cannot retune mid-session. Persist the intent and let the next cold-resume fork carry
        // it. The terminal-backed branch that used to follow — profile-controller relaunching the
        // conversation under new flags after inspecting the composer for an unsent draft — went with the
        // transport it served.
        validateThreadProfile("claude", input.model, input.effort)
        ctx.storage.setProfile(input.slug, input.model, input.effort)
        ctx.board.refresh()
        return { effect: "next-resume" as const }
      },
    }),

    // The composer's one-click model upgrade: move a Claude thread whose worker runs an older edition of
    // its family ("Opus 5") onto the one the pinned runtime resolves the family to now ("Opus 5.5"). The
    // row keeps its alias — `opus` is already right — so there is nothing to persist; the act is retiring
    // the daemon, and the next turn cold-resumes the transcript in a process forked from the current pin.
    // See claude-model-upgrade.ts. Refused unless the thread is at rest with nothing in flight, the same
    // gate the upgrade at compaction uses, because a retire kills a running turn and its sub-agents.
    upgradeThreadModel: mutation({
      input: UpgradeThreadModelInput,
      output: UpgradeThreadModelResult,
      handler: async ({ input }) => {
        // The offer may be drawn from the list the last server kept; taking it asks this server's runtime.
        if (!confirmedClaudeModels()) await readClaudeModels({ claudeBin: ctx.claudeBin, cwd: ctx.project.dir })
        const row = currentOwnedSession(input.slug, input.sessionId)
        if (!row || !isBrokerClaudeRow(row)) throw new Error("Only a Claude thread Frizz runs can be upgraded")
        const telemetry = ctx.tailer.get(input.slug)
        const models = confirmedClaudeModels()
        if (!models) throw new Error("Claude Code did not say which models it runs. Try again in a moment")
        const newer = claudeModelStanding(telemetry?.model, models)?.newer
        if (!newer) throw new Error("This thread already runs the newest edition of its model")
        const candidate = claudeUpgradeCandidate({ stateDir: ctx.project.stateDir, projectId: ctx.project.id, storage: ctx.storage, telemetry, bridge: ctx.claudeBroker }, row)
        // No live worker: the next turn already forks from the current pin. Nothing to retire.
        if (!candidate) return { effect: "next-turn" as const, label: newer.label }
        const blockedBy = claudeModelUpgradeBlock(candidate, Date.now())
        if (blockedBy) throw new Error(claudeModelUpgradeRefusal(blockedBy))
        ctx.claudeBroker?.retireDaemon({ threadSlug: input.slug, sessionId: row.session_id })
        ctx.board.refresh()
        return { effect: "next-turn" as const, label: newer.label }
      },
    }),

    // Archive = hide the row (UI flag) AND settle the frizz doc: a non-terminal thread gets
    // status: done written to its frontmatter. Respawn/resume un-archives the row.
    archiveThread: mutation({
      input: SlugInput,
      handler: async ({ input }) => {
        // `setState`, NOT the legacy `setArchived`. The two are not synonyms: `setArchived` writes only
        // the historical `archived` column, and `effectiveSessionState` (board.ts) consults that column
        // ONLY when `state` is NULL — "an explicit state write wins". Every row the current dispatch
        // path creates has `state = "open"` written explicitly, so this RPC set a bit nothing reads and
        // answered success while the card stayed exactly where it was. Caught 2026-08-08 archiving a
        // thread over the RPC: `archived = 1` in SQLite, `archived: false` on the board, forever.
        ctx.storage.setState(input.slug, "archived")
        ctx.storage.recordHumanInteraction(input.slug, "done")
        ctx.transcriptChange?.emit([input.slug])
        const t = (await ctx.board.snapshot()).threads.find((x) => x.id === input.slug)
        if (!isAutoTitledSession(input.slug) && t && t.status !== "done" && t.status !== "dismissed") {
          await runThreadUpdate(ctx.project.dir, input.slug, ["--status", "done"]).catch(() => {})
        }
        void ctx.board.rebuild().catch(() => {}) // .frizz changed; respond now, snapshot lands via SSE (watcher also fires)
      },
    }),

    markRead: mutation({
      input: SlugInput,
      handler: async ({ input }) => {
        ctx.storage.markRead(input.slug)
        ctx.board.refresh() // storage-only change — overlay is enough
      },
    }),

    // Read/seen telemetry only: opening a thread records both seen_at and last_read_at. Queue
    // membership is lifecycle-driven, so viewing a resting handoff never acknowledges or removes it.
    // No-op for a foreign thread (no registry row — foreign threads never enter the queue).
    threadSeen: mutation({
      input: SlugInput,
      handler: async ({ input }) => {
        if (!ctx.storage.getSession(input.slug)) return
        const at = new Date().toISOString()
        ctx.storage.setSeenAt(input.slug, at)
        ctx.storage.markRead(input.slug, at)
        ctx.board.refresh() // storage-only change — overlay is enough
      },
    }),

    // Someone started writing to this thread, on any page (web lib/typing.ts): start its process if it is
    // asleep, so their message does not wait for that. Answers at once; nothing on the page waits on the wake.
    threadTyping: mutation({
      input: ThreadTypingInput,
      handler: async ({ input }) => {
        void ctx.typing?.note(input.slug, input.sessionId)
      },
    }),

    // Explicit lifecycle write for session threads: Archive (the done-card button / row action) and
    // Reopen. This is the ONLY writer of state='archived' — the done fence itself mutates nothing
    // (maintainer-settled). Touches only ui.db; never the .frizz legacy files.
    setThreadState: mutation({
      input: z.object({ slug: ThreadSlug, state: z.enum(["open", "archived"]) }).strict(),
      handler: async ({ input }) => {
        if (!ctx.storage.getSession(input.slug)) throw new Error(`no session registered for ${input.slug}`)
        ctx.storage.setState(input.slug, input.state)
        if (input.state === "archived") {
          ctx.storage.recordHumanInteraction(input.slug, "done")
          ctx.transcriptChange?.emit([input.slug])
        }
        ctx.board.refresh() // storage-only change — overlay is enough
      },
    }),

    // “Mark as done” stops a resting provider shell and archives in one action. The server—not the
    // client—asks for confirmation only when current telemetry shows an executing/ambiguous turn.
    completeThread: mutation({
      // `leavePinned`: the human answered "Leave pinned" to the pin question this Done asked, which the
      // thread remembers once the completion lands (SessionRow.leave_pinned_at), so its next Done asks
      // nothing.
      input: z.object({ slug: ThreadSlug, sessionId: z.string().min(1), terminateLive: z.boolean().default(false), leavePinned: z.boolean().optional() }).strict(),
      // `hold` rides along only with needsConfirmation:true — it is the evidence the dialog names.
      output: z.object({ needsConfirmation: z.boolean(), hold: CompletionHold.optional() }),
      handler: async ({ input }) => {
        const row = currentOwnedSession(input.slug, input.sessionId)
        return completeThreadAsDone(row, input.terminateLive, input.leavePinned)
      },
    }),

    // Durable manual snooze. The client sends one exact UTC instant derived from its local picker;
    // Archive clears it, Wake now (`until: null`) is the explicit un-park, and a follow-up clears it too
    // (see followUp) — Wake now is for un-parking WITHOUT sending a turn. The operator may deliberately
    // park any queue reason—including an unresolved ask, permission prompt, or crash—until this deadline.
    //
    // An optional `prompt` upgrades the park into a SCHEDULED BUMP: at the deadline the wake scheduler
    // resumes this thread with that text over the same durable outbox a worker's `awaiting timer:` uses
    // (scheduler.ts, SOURCE 3). Without one the snooze stays what it always was — the card re-surfaces
    // and the human acts. `until: null` (wake now) clears both halves.
    setThreadSnooze: mutation({
      input: SetThreadSnoozeInput,
      handler: async ({ input }) => {
        currentOwnedSession(input.slug, input.sessionId)
        const thread = (await ctx.board.snapshot()).threads.find((candidate) => candidate.id === input.slug)
        if (!thread || thread.kind !== "session" || thread.foreign) throw new Error(`thread ${input.slug} is not editable`)
        if (input.until !== null) {
          if (thread.state === "archived") throw new Error("Reopen this thread before snoozing it")
          if (Date.parse(input.until) <= Date.now()) throw new Error("Snooze time must be in the future")
        }
        // `until: null` is Wake now, from whichever snooze the thread is in. A clock replaces the one that stood.
        ctx.storage.setSnooze(input.slug, input.until === null ? null : { kind: "until", until: input.until, prompt: input.prompt ?? null })
        if (input.until !== null) {
          ctx.storage.recordHumanInteraction(input.slug, "snooze")
          ctx.transcriptChange?.emit([input.slug])
        }
        ctx.board.refresh()
      },
    }),

    // Pin/unpin: the human lifts a thread out of the rail's band system into the pinned band at the
    // very top (or drops it back in). Same editability gate as the snooze, but NO archived refusal —
    // the pin deliberately outranks Done, so a pinned thread that finishes stays pinned until unpinned.
    setThreadPinned: mutation({
      input: SetThreadPinnedInput,
      handler: async ({ input }) => {
        currentOwnedSession(input.slug, input.sessionId)
        const thread = (await ctx.board.snapshot()).threads.find((candidate) => candidate.id === input.slug)
        if (!thread || thread.kind !== "session" || thread.foreign) throw new Error(`thread ${input.slug} is not editable`)
        ctx.storage.setPinnedAt(input.slug, input.pinned ? new Date().toISOString() : null)
        ctx.board.refresh()
      },
    }),

    // THREAD LABELS (shared thread-labels.ts): add and remove names on one thread. The header's label picker
    // and `frizzctl label` both call this, so a worker labels its own thread or another one of this project
    // through the same gate as the human. Every name is folded to its one spelling first, and a name that
    // folds to nothing refuses the whole edit rather than dropping silently: the caller typed it on purpose.
    // No archived refusal and no session guard, like the pin: a label is about the WORK, so a Done thread
    // keeps and takes labels, and a re-dispatch keeps them.
    editThreadLabels: mutation({
      input: EditThreadLabelsInput,
      output: EditThreadLabelsResult,
      handler: async ({ input }) => {
        // An experiment (Settings.threadLabels): off, no surface draws a label, so none is set either.
        if (!ctx.getSettings().threadLabels) throw new RpcRefusal("labels are an experiment that is switched off on this machine (Settings → Experiments → Labels)")
        const { row, storage, open } = await locateThread(input.slug, input.project, "no label changed")
        const fold = (names: readonly string[] | undefined): string[] => (names ?? []).map((raw) => {
          const label = normalizeThreadLabel(raw)
          if (!label) throw new RpcRefusal(threadLabelProblem(raw))
          return label
        })
        const add = fold(input.add)
        const remove = new Set(fold(input.remove))
        const labels = sortThreadLabels([...(parseLabels(row.labels) ?? []), ...add].filter((label) => !remove.has(label)))
        if (labels.length > THREAD_LABELS_PER_THREAD) throw new RpcRefusal(`a thread can carry at most ${THREAD_LABELS_PER_THREAD} labels`)
        storage.setLabels(row.slug, labels)
        const board = open?.board ?? ctx.board
        board.refresh()
        return { slug: row.slug, title: row.title?.trim() || row.slug, labels }
      },
    }),

    // A drag in the pinned band: the band's new order, top first. Storage re-deals the pin instants the
    // band is sorted by (storage.ts reorderPinned), so the order survives a reload and reaches every tab
    // and the phone board through the same board refresh a pin does.
    reorderPinnedThreads: mutation({
      input: ReorderPinnedThreadsInput,
      handler: async ({ input }) => {
        ctx.storage.reorderPinned(input.slugs)
        ctx.board.refresh()
      },
    }),

    // A drag in All projects' pinned band, as THIS project's share of it: the new instants of its own
    // threads that moved. The browser deals them, because the band spans every project and no one
    // project's storage holds the whole shelf (shared PlacePinnedThreadsInput).
    placePinnedThreads: mutation({
      input: PlacePinnedThreadsInput,
      handler: async ({ input }) => {
        ctx.storage.placePins(input.pins)
        ctx.board.refresh()
      },
    }),

    // THE RECURRING PROMPT (scheduler.ts SOURCES 4 and 5), from the Goal panel. One mutation for the
    // text, both triggers and the cadence, because they are all views of one row: split apart, a tab
    // holding a stale copy of one field would clobber the rest on save.
    //
    // Storage decides whether this is a fresh arming or an edit (it keeps the generation when the text
    // and the interval are both unchanged), so flipping a trigger off and on cannot supersede a delivery
    // already in flight for those same words, while editing the words does exactly that.
    setThreadRecurringPrompt: mutation({
      input: SetThreadRecurringPromptInput,
      handler: async ({ input }) => {
        const row = currentOwnedSession(input.slug, input.sessionId)
        assertRecurringPromptArmable(input, row)
        if (!ctx.storage.setRecurringPromptIfCurrent(input.slug, row.session_id, row.runtime_generation ?? 0, {
          prompt: input.prompt,
          stopHook: input.stopHook,
          heartbeat: input.heartbeat,
          postCompaction: input.postCompaction,
          intervalMs: recurringIntervalMs(input),
          armedAt: new Date().toISOString(),
        })) {
          throw new Error("This thread moved on; reopen it and try again")
        }
        // TURNING IT ON CANCELS WHAT THE THREAD WAS WAITING TO BE TOLD. Checked as a TRANSITION, not as
        // a state: every edit in the Goal panel rewrites this whole row (the text, the three triggers
        // and the cadence are one save), so re-firing on an unrelated cadence edit would quietly bin a
        // question the worker registered a moment ago.
        //
        // AND THE CANCELLATION WAKE GOES NOW, for answerQuestions' reason exactly: the human is right
        // here, and up to a whole tick of the question card gone with nothing in its place read as a
        // thread that rested without saying anything (maintainer 2026-09-02). The durable path is
        // unchanged — the sweep just runs immediately.
        if (input.stopHook && input.prompt?.trim() && autonomousGoal(row) === undefined) {
          if (cancelQuestionsForAutonomy(input.slug) > 0) ctx.scheduler.kick()
        }
        ctx.board.refresh()
      },
    }),

    // The WORKER arming its own, from `frizzctl goal`. Same row the Goal panel writes;
    // different caller, and therefore a different guard.
    //
    // Unguarded on session/generation ON PURPOSE — see SetOwnThreadRecurringPromptInput. The MCP server
    // knows only its slug, which frizz stamped into its env at spawn and which survives every resume,
    // while the session id underneath it does not. It is not attacker-supplied: a model can choose the
    // TEXT but never the thread, so there is deliberately no slug parameter it could aim elsewhere. One
    // agent making a DIFFERENT thread loop forever is not a capability frizz hands out.
    setOwnThreadRecurringPrompt: mutation({
      input: SetOwnThreadRecurringPromptInput,
      output: SetOwnThreadRecurringPromptResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new RpcRefusal(`thread ${input.slug} is not registered`)
        assertRecurringPromptArmable(input, row)
        // Read off the row we already hold, BEFORE the write — so the tool can name what it superseded
        // without a second call and without a race against a footer edit landing in between.
        const replaced = resolveRecurringPrompt(row) ?? null
        if (!ctx.storage.setRecurringPromptBySlug(input.slug, {
          prompt: input.prompt,
          stopHook: input.stopHook,
          heartbeat: input.heartbeat,
          postCompaction: input.postCompaction,
          intervalMs: recurringIntervalMs(input),
          armedAt: new Date().toISOString(),
        })) {
          throw new Error(`thread ${input.slug} could not be updated`)
        }
        // Same transition, same consequence: a worker arming its own Goal has said it will decide the
        // rest, and leaving its own questions on the human's board would be asking for answers it just
        // announced it no longer needs. Same immediate sweep, too — the cancellation wake is what tells
        // the worker its questions are gone, and it should not sit a tick away.
        if (input.stopHook && input.prompt?.trim() && autonomousGoal(row) === undefined) {
          if (cancelQuestionsForAutonomy(input.slug) > 0) ctx.scheduler.kick()
        }
        ctx.board.refresh()
        return { replaced }
      },
    }),

    // The READ. A worker had no way to see the row it was writing: not after a compaction took the text
    // with it, and not after the human edited it in the Goal panel — so every arming was blind, and a
    // `start` meant to adjust one trigger silently rewrote the human's words. This answers with the same
    // projection the board shows, so the two readers can never disagree.
    //
    // A MUTATION despite reading nothing, for `listOwnThreadTimers`'s reason exactly: the worker's MCP
    // server POSTs every call through one `callRpc` helper, and a procedure declared as a query answers
    // only GET. That helper ships inside every dispatched session and cannot be updated under a live
    // worker, so the shape that ages best is the one it already speaks.
    getOwnThreadRecurringPrompt: mutation({
      input: GetOwnThreadRecurringPromptInput,
      output: OwnThreadRecurringPromptResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new RpcRefusal(`thread ${input.slug} is not registered`)
        return { recurringPrompt: resolveRecurringPrompt(row) ?? null }
      },
    }),

    // ---- THE WORKER'S ONE-OFF TIMERS (scheduler SOURCE 6) ----------------------------------------
    // Three mutations, from `frizzctl timer`. Same caller as the recurring prompt above and therefore
    // the same guard: keyed on the slug alone, because the MCP server keeps its slug across every resume
    // while the session id underneath it bumps.
    //
    // `listOwnThreadTimers` is a MUTATION despite reading nothing, and that is transport, not taxonomy:
    // the worker's MCP server POSTs every call through one `callRpc` helper, and a procedure declared as
    // a query answers only GET. It is also the shape that ages best — that helper ships inside every
    // dispatched session and cannot be updated under a live worker.
    //
    // All three answer with the thread's CURRENT armed set, so a worker never needs a second call to see
    // what it now holds.
    setOwnThreadTimer: mutation({
      input: SetOwnThreadTimerInput,
      output: SetOwnThreadTimerResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new RpcRefusal(`thread ${input.slug} is not registered`)
        if (row.state === "archived" || row.archived === 1) {
          throw new RpcRefusal("Reopen this thread before setting a timer on it")
        }
        // The tool checks the minimum at submission. Checking it again after transport would
        // refuse a valid 10s timer. The remaining delay can only shrink in transit.
        const createdAtMs = Date.now()
        const fireAtMs = Date.parse(input.fireAt)
        if (fireAtMs - createdAtMs > TIMER_MAX_DELAY_SECONDS * 1000) {
          throw new RpcRefusal(`A timer must be within ${TIMER_MAX_DELAY_SECONDS / 86_400} days`)
        }
        const armed = ctx.storage.listThreadTimers(input.slug, { armedOnly: true })
        // The cap is what makes "arbitrarily many" safe to offer: a tool call in a loop cannot fill the
        // table, and the refusal names the ceiling so the worker cancels rather than retrying.
        if (armed.length >= TIMER_MAX_ARMED) {
          throw new RpcRefusal(`this thread already has ${armed.length} armed timers (the limit is ${TIMER_MAX_ARMED}) — cancel one first`)
        }
        const id = `tmr_${randomUUID().replace(/-/g, "").slice(0, 12)}`
        // A REGISTRATION TRUMPS A DONE (maintainer 2026-08-27). `done` refuses while any of these is live, so the only way both can exist is a
        // worker that signed off and then armed something — and a thread with a wait ahead of it is not
        // finished. Clearing the row here, at the registering verb, is what keeps the board from ever
        // holding a done card and a live wait about the same rest.
        ctx.storage.clearThreadDone(input.slug)
        ctx.storage.armThreadTimer({
          id,
          slug: input.slug,
          prompt: input.prompt,
          // One line: it is a row's name and a drawer's title (addOwnMonitor squeezes its own the same way).
          description: input.description?.replace(/\s+/g, " ") || null,
          fireAtMs,
          createdAtMs,
        })
        // So the rail shows the new timer at once, as addOwnPrWatch does for a PR, rather than at the
        // next tailer change or the board's 15s reconcile.
        ctx.board.refresh()
        return { id, fireAt: input.fireAt, timers: armedTimerViews(input.slug) }
      },
    }),

    cancelOwnThreadTimer: mutation({
      input: CancelOwnThreadTimerInput,
      output: CancelOwnThreadTimerResult,
      handler: async ({ input }) => {
        // Scoped to the caller's own slug in storage, so an id belonging to another thread cannot be
        // cancelled even if a worker somehow learned it.
        const cancelled = ctx.storage.cancelThreadTimer(input.slug, input.id, Date.now())
        if (cancelled) ctx.board.refresh()
        return { cancelled, timers: armedTimerViews(input.slug) }
      },
    }),

    listOwnThreadTimers: mutation({
      input: ListOwnThreadTimersInput,
      output: OwnThreadTimersResult,
      handler: async ({ input }) => ({ timers: armedTimerViews(input.slug) }),
    }),

    // History is not activity. Looking up or archiving a peer message has no delivery,
    // answer, board or wake side effects. Only a disposition writes an audit entry.
    ownInbox: mutation({
      input: OwnInboxInput,
      output: OwnInboxResult,
      handler: async ({ input }) => input.mark
        ? audit("markInboxMessage", {
            project: thisProject, thread: input.slug, detail: { id: input.id, mark: input.mark },
          }, () => ownInbox(ctx.storage, input))
        : ownInbox(ctx.storage, input),
    }),

    // EVERY kind of background work this thread has out, with the id its awaiting fence names it by.
    //
    // The fence is structural — it references live things by id — so a worker that no longer has those
    // ids to hand cannot write a correct fence at all, and the failure is silent: it names something
    // wrong, frizz refuses the park, and the thread queues. That is the exact stall the grammar exists
    // to prevent, so the ids have to be RETRIEVABLE rather than remembered. Same list the sign-off nudge
    // prints, from the same source, so the two can never tell a worker different things.
    //
    // A shell is keyed by its RUNTIME task id ("Command running in background with ID: bzvtnt3ig"),
    // never its launch tool_use id: that is the string the worker was actually shown and the one it will
    // reach for. Falls back to the launch id only when the ack has not landed yet.
    listOwnThreadActivity: mutation({
      input: ListOwnThreadActivityInput,
      output: OwnThreadActivityResult,
      handler: async ({ input }) => {
        const tele = ctx.tailer.get(input.slug)
        const activity: OwnThreadActivityResult["activity"] = []
        // The armed watches, keyed by every handle they could have been registered against, so an item
        // below can name the `wch_…` id that holds it without a second lookup per row.
        const watchOf = new Map<string, string>()
        for (const w of ctx.storage.listThreadWatches(input.slug, { armedOnly: true })) watchOf.set(`${w.kind}:${w.target}`, w.id)
        const watchFor = (kind: "shell" | "agent", handles: readonly (string | undefined)[]) => {
          for (const h of handles) {
            const hit = h ? watchOf.get(`${kind}:${h}`) : undefined
            if (hit) return { watchId: hit }
          }
          return {}
        }
        for (const sh of tele?.bgShells ?? []) {
          if (sh.state !== "running") continue
          const id = sh.taskId ?? sh.id
          if (id) activity.push({ kind: "shell", id, label: sh.label, since: sh.startedAt, ...watchFor("shell", [sh.taskId, sh.id, sh.label]) })
        }
        for (const a of tele?.subAgents ?? []) {
          if (a.state !== "running") continue
          if (a.id) activity.push({ kind: "agent", id: a.taskId ?? a.id, label: a.label, since: a.startedAt, ...watchFor("agent", [a.taskId, a.id, a.label]) })
        }
        for (const t of ctx.storage.listThreadTimers(input.slug, { armedOnly: true })) {
          activity.push({
            kind: "timer", id: t.id, label: (t.description ?? t.prompt).trim().replace(/\s+/g, " ").slice(0, 120),
            since: new Date(t.created_at).toISOString(), until: new Date(t.fire_at).toISOString(),
          })
        }
        for (const w of ctx.storage.listPrWatches(input.slug, { armedOnly: true })) {
          if (w.kind === "run") {
            // By the string a `runs:` entry takes: the run, or the commit a commit-form watch follows.
            const id = w.number > 0 ? runTarget(w.owner, w.repo, w.number) : runCommitTarget(w.owner, w.repo, w.run_sha ?? "")
            activity.push({
              kind: "run", id, label: w.run_workflow ? `${w.run_workflow} on ${runCommitTarget(w.owner, w.repo, w.run_sha ?? "")} (${w.id})` : `${id} (${w.id})`,
              since: new Date(w.created_at).toISOString(),
              ...(w.expires_at ? { until: new Date(w.expires_at).toISOString() } : {}),
            })
            continue
          }
          activity.push({
            kind: w.kind === "issue" ? "issue" : "pr", id: `${w.owner}/${w.repo}#${w.number}`, label: `${w.owner}/${w.repo}#${w.number}`,
            since: new Date(w.created_at).toISOString(),
            ...(w.expires_at ? { until: new Date(w.expires_at).toISOString() } : {}),
          })
        }
        for (const w of ctx.storage.listCommandWatches(input.slug, { armedOnly: true })) {
          activity.push({
            kind: "command", id: w.id, label: (w.description ?? w.command).trim().replace(/\s+/g, " ").slice(0, 120),
            since: new Date(w.created_at).toISOString(), until: new Date(w.expires_at).toISOString(),
          })
        }
        // …its BOARD WATCHES (`frizzctl watch-board`), by the `bdw_…` id a `boards:` line names.
        for (const v of boardWatchViews(input.slug)) {
          const which = v.all ? "every board" : `the ${v.board.slug} board`
          activity.push({ kind: "board", id: v.id, label: `${which}${v.label ? ` (label ${v.label})` : ""}, on ${(v.events ?? []).join(",")}, armed until ${v.expiresAt}`, since: v.createdAt })
        }
        // …its THREAD WATCHES (`frizzctl watch-thread`), by the `thw_…` id, which a `threads:` line may name as
        // well as the watched thread's slug (child-threads.ts awaitedThreads).
        for (const v of await threadWatchViews(input.slug)) {
          const where = v.target.own ? "" : ` on ${v.target.project.slug}`
          activity.push({
            kind: "thread", id: v.id,
            label: `«${v.target.title}» (\`${v.target.slug}\`${where}), on ${v.events.join(",")}${v.once ? ", once" : ""}, armed until ${v.expiresAt}`,
            since: v.createdAt,
          })
        }
        // CHILD THREADS still working for this one, by the slug a `threads:` fence line names them with — the
        // same liveness the park check reads (child-threads.ts), so the list and the check cannot disagree.
        const nowMs = Date.now()
        const children = ctx.storage.allSessions().filter((row) => row.parent_slug === input.slug)
        const childBySlug = new Map(children.map((row) => [row.slug, row]))
        const boardViews = new Map((ctx.board?.refresh?.()?.threads ?? []).map((v) => [v.id, v]))
        const liveChildren = liveChildThreads(
          children,
          (slug) => {
            const child = childBySlug.get(slug)
            const raw = ctx.tailer.get(slug)
            if (child?.codex_runtime !== "app-server") return raw
            return codexEffectiveTelemetry(raw, ctx.codexAppServer?.turnLiveness(slug, child.session_id))
          },
          nowMs,
          (child) => {
            const view = boardViews.get(child.slug)
            if (view) return { crashed: view.crashed === true, exited: view.runtime === "exited" }
            return deriveChildStopState(child, ctx.tailer.get(child.slug), {
              codexLive: child.codex_runtime === "app-server" ? ctx.codexAppServer?.turnLiveness(child.slug, child.session_id) : undefined,
              brokerDaemonGone: child.claude_runtime === "broker" && ctx.claudeBroker ? !ctx.claudeBroker.isDaemonAlive(child.session_id) : false,
              nowMs,
            })
          },
          childAwaitsAnswer(ctx.storage),
        )
        for (const child of children) {
          if (!liveChildren.has(child.slug)) continue
          activity.push({ kind: "thread", id: child.slug, label: threadTitleOf(child), since: child.spawned_at })
        }
        // …and the threads it steered and has not heard back from, which a `threads:` line may name too
        // (child-threads.ts awaitedThreads).
        const answerable = steerAnswerable(ctx.storage.allSessions(), new Set([ctx.project.id, projectSlugOf(ctx.project.id)]))
        for (const steer of ctx.storage.listThreadSteers(input.slug)) {
          if (!steerAwaitingReply(steer, nowMs) || liveChildren.has(steer.to_slug) || !answerable(steer)) continue
          const here = steer.to_project === projectSlugOf(ctx.project.id) ? ctx.storage.getSession(steer.to_slug) : undefined
          const name = here ? threadTitleOf(here) : `${steer.to_project}/${steer.to_slug}`
          activity.push({ kind: "thread", id: steer.to_slug, label: `${name} (steered; waiting on its reply)`, since: new Date(steer.sent_at).toISOString() })
        }
        // …and the questions it asked other threads, by the `ask_…` id, until each is answered.
        for (const ask of ctx.storage.listAsksOut(input.slug)) {
          activity.push({
            kind: "thread", id: ask.id,
            label: `question to ${askedThreadName(ask)} (\`${ask.thread_slug}\`), not answered yet: ${ask.question.trim().replace(/\s+/g, " ").slice(0, 120)}`,
            since: new Date(ask.asked_at).toISOString(),
          })
        }
        const asks = owedAskViews(input.slug)
        // The WATCHES are already readable: each armed one rides its live item as `watchId`, and the
        // scheduler settles a watch the tick its target stops being live, so an armed row always has an
        // item to ride. The QUESTIONS had nowhere at all — hence their own list.
        return {
          activity,
          questions: openQuestionViews(input.slug),
          links: ctx.storage.listThreadLinks(input.slug).map(threadLinkView),
          worktrees: ownWorktrees(input.slug),
          ...(asks.length ? { asks } : {}),
          todos: ownHumanList(input.slug, false).todos,
        }
      },
    }),

    // `frizzctl threads`: every thread on a board — this project's, or another one this Frizz serves — by
    // slug, shown title and band (thread-listing.ts), so a worker can see who else is working where
    // without the multi-megabyte board snapshot. A READ, so it verifies no caller: anything that can reach
    // this surface can already read the whole board through `board`. A mutation only because a worker's
    // command line POSTs every call (frizz-tools.mjs callRpc), as listOwnThreadActivity is. A project
    // that is registered but not open here is refused with openProjectNamed's reason rather than opened:
    // a read has no business starting another project's tailer and scheduler.
    listThreads: mutation({
      input: ListThreadsInput,
      output: ListThreadsResult,
      handler: async ({ input }) => {
        const open = input.project ? openProjectNamed(input.project, "its threads cannot be listed from here") : undefined
        const project = open?.project ?? ctx.project
        const { threads } = await (open?.board ?? ctx.board).snapshot()
        return listBoardThreads(threads, projectRef(project), { all: input.all, label: input.label })
      },
    }),

    // `frizzctl thread`: one thread, on this board or another one this Frizz has open, read whole: its
    // open cards, its steps, the human's last message and the sign-offs since (thread-reading.ts). A READ
    // that verifies no caller, for listThreads' reason. Each project reads its own threads
    // (AppContext.threadReader), because the transcript is that project's.
    readThread: mutation({
      input: ReadThreadInput,
      output: ThreadReading,
      handler: async ({ input }) => {
        const at = await locateThread(input.slug, input.project)
        const reader = at.open ? at.open.threadReader : ctx.threadReader
        if (!reader) throw new RpcRefusal(`project \`${at.project}\` is open in Frizz but not answering reads yet; retry in a moment`)
        const reading = await reader(at.row.slug)
        // Storage holds it, so only a board that draws it as no thread at all (a foreign session) is left.
        if (!reading) throw new RpcRefusal(`«${threadTitleOf(at.row)}» (\`${at.row.slug}\`) is not a thread the \`${at.project}\` board shows, so it cannot be read`)
        return reading
      },
    }),

    // `frizzctl archive|pin|rename|snooze|goal --thread|answer|manage`: every UI thread-management action
    // exposed to threads (self or another thread, across any open project). Verified against the caller's
    // own permission mode so a narrowed thread cannot escalate permissions or mutate a looser thread.
    controlThread: mutation({
      input: ControlThreadInput,
      output: ControlThreadResult,
      handler: async ({ input }) => {
        const sender = ctx.storage.getSession(input.from)
        if (!sender) throw new RpcRefusal(`the calling thread ${input.from} is not registered in this project`)
        const senderPerm = threadPermissionOf(sender)
        const selfProject = projectSlugOf(ctx.project.id)
        const wantsSelf = (!input.target || input.target === "self") && !input.project
        if (wantsSelf) {
          return executeThreadControl({
            from: { slug: sender.slug, title: threadTitleOf(sender) },
            target: sender.slug,
            self: true,
            sender: senderPerm,
            command: input.command,
          })
        }
        const wanted = input.target && input.target !== "self" ? input.target : sender.slug
        const at = await locateThread(wanted, input.project, "nothing changed")
        if (!at.open) {
          return executeThreadControl({
            from: { slug: sender.slug, title: threadTitleOf(sender) },
            target: at.row.slug,
            self: at.row.slug === sender.slug,
            sender: senderPerm,
            command: input.command,
          })
        }
        const controller = at.open.threadController
        if (!controller) throw new RpcRefusal(`project \`${at.project}\` is open in Frizz but not accepting thread controls yet; retry in a moment`)
        const receipt = await controller({
          from: { slug: sender.slug, title: threadTitleOf(sender), project: selfProject },
          target: at.row.slug,
          self: false,
          sender: senderPerm,
          command: input.command,
        })
        return { ...receipt, project: at.project }
      },
    }),

    // `frizzctl threads --find`: a thread by the words a human uses for it, on every board this Frizz has
    // open and in every band, Done included (thread-listing.ts findBoardThreads). A read, like listThreads.
    findThreads: mutation({
      input: FindThreadsInput,
      output: FindThreadsResult,
      handler: async ({ input }) => findBoardThreads(input.query, await searchableBoards()),
    }),

    // `frizzctl decisions`: the question cards the human has answered, for an agent about to ask the same
    // thing (decisions.ts). The caller's board, another named one, or every open board, the caller's
    // first. A read, like findThreads.
    findDecisions: mutation({
      input: FindDecisionsInput,
      output: FindDecisionsResult,
      handler: async ({ input }) => {
        if (input.project && input.allProjects) throw new RpcRefusal("`--all-projects` already reads every project; drop `--project`")
        const own = { project: ctx.project, board: ctx.board, storage: ctx.storage }
        const named = input.project ? openProjectNamed(input.project, "its decisions cannot be read from here") : undefined
        const tenants = input.allProjects ? [own, ...otherOpenProjects()] : [named ?? own]
        const sources = await Promise.all(tenants.map(async ({ project, board, storage }): Promise<DecisionSource | undefined> => {
          if (!storage) return undefined
          const threads = await board.snapshot().then((snap) => snap.threads, () => [])
          return {
            project: projectRef(project),
            questions: storage.threadQuestionsBySlug(),
            titles: new Map(threads.map((t) => [t.id, displayTitle(t)])),
          }
        }))
        if (named && !sources[0]) throw new RpcRefusal(`project \`${projectSlugOf(named.project.id)}\` is open but its decisions cannot be read yet; retry in a moment`)
        return findDecisions(input.query, sources.filter((s) => s !== undefined), { limit: input.limit })
      },
    }),

    // `frizzctl search`: threads found by what was said in them, for an agent about to redo what an earlier
    // thread already found (transcript-search.ts; opt-in, Settings.transcriptSearch). The caller's board,
    // another named one, or every open board. A read, like findDecisions.
    searchTranscripts: mutation({
      input: SearchTranscriptsInput,
      output: SearchTranscriptsResult,
      handler: async ({ input }) => {
        if (input.project && input.allProjects) throw new RpcRefusal("`--all-projects` already reads every project; drop `--project`")
        const search = ctx.transcriptSearch?.()
        if (!search?.enabled()) {
          throw new RpcRefusal("transcript search is off on this machine; the human turns it on in Settings, under Experiments. Until then `frizzctl threads --find` matches thread titles and `frizzctl decisions` the answered question cards")
        }
        const [own] = searchedProjects(false)
        const named = input.project ? openProjectNamed(input.project, "its transcripts cannot be searched from here") : undefined
        const tenants = input.allProjects ? [own!, ...otherOpenProjects()] : [named ?? own!]
        const found = await search.search({ projects: tenants.map((t) => t.project.id), query: input.query, limit: input.limit ?? 20 })
        const state = search.status().state
        if (!found) return { state, hits: [], total: 0, projects: tenants.length }
        const hits = (await titledHits(tenants, found.hits)).map(({ hit, title, older, project }) => ({
          project: projectRef(project),
          thread: { slug: hit.slug, title },
          ...(older || hit.kind === "outside" ? { outside: true as const } : {}),
          role: hit.role,
          ...(hit.at ? { at: hit.at } : {}),
          snippet: { text: hit.snippet, marks: hit.marks },
          matches: hit.matches,
        }))
        return { state, hits, total: found.total, projects: tenants.length }
      },
    }),

    // THE WATCHER REGISTRY WAS DELETED ON 2026-08-14 AND CAME BACK ON 2026-08-26, under two narrow verbs
    // rather than the four it had. It was removed because a wait had become a `watch:` line in the
    // worker's own ```awaiting fence, which was BOTH the park and the wake — leaving nothing to register.
    // The fence turned out to be the wrong object for a wait: it has the lifetime of the message carrying
    // it, so the worker had to restate every wait at every rest, and it was wrong the moment anything
    // changed. See plans/rest-by-registration.md, and addOwnWatch/dropOwnWatch below.
    //
    // The OLD procedure names are not aliased. A session dispatched before 2026-08-14 still holds an MCP
    // binary naming them and gets a 404, which is the honest answer: its arguments do not fit this
    // registry (there is no `for:` in them at all), so an alias would have to invent the one field that
    // must not be guessed at.

    upsertOwnLink: mutation({
      input: UpsertOwnLinkInput,
      output: UpsertOwnLinkResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new RpcRefusal(`thread ${input.slug} is not registered`)
        if (row.state === "archived" || row.archived === 1) throw new RpcRefusal("Reopen this thread before registering a link")
        const destination = resolveThreadLink(input.target, ctx.project.dir, openRoots())
        const link = ctx.storage.upsertThreadLink({
          id: `lnk_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
          slug: input.slug, label: input.label, ...destination, createdAtMs: Date.now(),
        })
        // Unlike a watch or question, a saved destination does not revoke a completion.
        ctx.board.refresh()
        return { link: threadLinkView(link) }
      },
    }),
    dropOwnLink: mutation({
      input: DropOwnLinkInput,
      output: DropOwnLinkResult,
      handler: async ({ input }) => {
        const dropped = ctx.storage.dropThreadLink(input.slug, input.id)
        if (dropped) ctx.board.refresh()
        return { dropped }
      },
    }),

    // ---- THE HUMAN'S TO-DO LIST, ONE STEP AT A TIME: `frizzctl todo` (2026-12-19, human-todos.ts) ------
    // The worker's own thread only, by slug, like every `Own` procedure. Each edit reads the list both
    // writers made, makes its one change and stores the whole result as the command's half; the fence half
    // is the transcript's and is never written here. Every answer is the list as the human now sees it.
    addOwnHumanTodo: mutation({
      input: AddOwnHumanTodoInput,
      output: OwnHumanTodosResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new RpcRefusal(`thread ${input.slug} is not registered`)
        if (row.state === "archived" || row.archived === 1) throw new RpcRefusal("Reopen this thread before handing the human a step")
        refuseOnSignOffFile(input.slug, "write the step there as a `- [ ]` item, with `frizzctl signoff`")
        // A title is one paragraph, as a fence's is (shared readStep): its words are its identity.
        const text = input.text.replace(/\s+/g, " ").trim()
        const id = humanStepId(text)
        const own = ownHumanList(input.slug, true)
        const known = own.steps.find((step) => step.id === id)
        if (!known && own.steps.filter((step) => step.listed).length >= HUMAN_STEPS_MAX) {
          throw new RpcRefusal(`the list already holds ${HUMAN_STEPS_MAX} steps the human has not finished with: remove one first`)
        }
        const done = own.todos.find((todo) => todo.id === id)?.done === true
        const atMs = Date.now()
        const { steps, outcome } = addHumanStep(own.steps, { text, body: input.body }, atMs, { done, reopen: input.reopen })
        if (outcome !== "unchanged" && outcome !== "done") ctx.storage.putHumanSteps(input.slug, atMs, steps)
        // A REGISTRATION TRUMPS A DONE, as for a timer: a thread that has just handed the human something
        // to do is not finished, and a done standing over it would hide the step (humanTodoView `finished`).
        if (outcome === "added" || outcome === "reopened") ctx.storage.clearThreadDone(input.slug)
        ctx.board.refresh()
        return { todos: ownHumanList(input.slug, false).todos, added: { id, outcome } }
      },
    }),
    removeOwnHumanTodos: mutation({
      input: RemoveOwnHumanTodosInput,
      output: OwnHumanTodosResult,
      handler: async ({ input }) => {
        if (!input.all && !input.items?.length) throw new RpcRefusal("name the steps to remove (by id, number or title), or pass `all`")
        refuseOnSignOffFile(input.slug, "take the step out of it with `frizzctl signoff`")
        const own = ownHumanList(input.slug, true)
        // Numbers count down the list as the human sees it, which is the list `list` prints.
        const key = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase()
        const unknown: string[] = []
        const picked = new Map<string, HumanTodo>()
        const find = (item: string) => own.todos.find((todo) => todo.id === item)
          ?? (/^\d+$/.test(item) ? own.todos[Number(item) - 1] : undefined)
          ?? own.todos.find((todo) => key(todo.text) === key(item))
        for (const item of input.all ? [] : input.items ?? []) {
          // `todo remove 2 3` arrives comma-joined (frizzctl's `rest`), and a title may hold a comma: the
          // whole text first, and its comma-separated parts only when it names nothing.
          const whole = find(item)
          const parts = whole || !item.includes(",") ? [item] : item.split(",").map((part) => part.trim()).filter(Boolean)
          for (const part of parts) {
            const hit = part === item ? whole : find(part)
            if (hit) picked.set(hit.id, hit)
            else unknown.push(part)
          }
        }
        const removing = input.all ? own.todos : [...picked.values()]
        const listed = new Set(own.steps.filter((step) => step.listed).map((step) => step.id))
        const taken = removing.filter((todo) => listed.has(todo.id))
        if (taken.length > 0) ctx.storage.putHumanSteps(input.slug, Date.now(), removeHumanSteps(own.steps, taken.map((todo) => todo.id)))
        ctx.board.refresh()
        return {
          todos: ownHumanList(input.slug, false).todos,
          removed: taken.map((todo) => ({ id: todo.id, text: todo.text })),
          ...(unknown.length ? { unknown } : {}),
        }
      },
    }),
    listOwnHumanTodos: mutation({
      input: ListOwnHumanTodosInput,
      output: OwnHumanTodosResult,
      handler: async ({ input }) => ({ todos: ownHumanList(input.slug, true).todos }),
    }),

    // `frizzctl share`: one local file as a public link until it expires (share-links.ts). One list for the
    // whole machine, whichever project the call was routed to. Machine only (remote-gate.ts): a session
    // through the relay must not be able to publish files from this disk to people with no session at all.
    shareFile: mutation({
      input: ShareFileInput,
      output: ShareFileResult,
      handler: ({ input }) => audit(
        "shareMint",
        { project: thisProject, thread: input.slug, detail: { path: input.path, ttlMs: input.ttlMs } },
        () => {
          // The launcher is the `frizz` shell and updates apart from this server: one from before share
          // links holds `/s/` behind its sign-in, so a link minted here would open nothing for anyone.
          if (!launcherForwardsShares()) {
            throw new RpcRefusal(
              "this Frizz's launcher predates share links, so a link would open nothing: NOTHING WAS SHARED. They come with a newer `frizz`: " +
              "the human stops Frizz and runs `npx frizz` again (or `npm i -g frizz@latest` for a global install).",
            )
          }
          // The address the launcher is serving right now, never only the saved one: a name it could not
          // bring up is still in `cloud.json`.
          const origin = launcherPublicOrigin()
          if (origin === undefined) throw new RpcRefusal("Frizz's launcher has not said yet which public address it serves: try again in a moment")
          if (origin === null) throw new RpcRefusal("this board has no public address (turn on the Frizz relay or a tunnel), so a link would open nothing")
          const shareable = shareablePath(input.path, remoteProjectDirs(ctx.project.dir))
          if ("error" in shareable) throw new RpcRefusal(shareable.error)
          let minted
          try {
            minted = fileShareDirectory(sharesPathForStateDir(ctx.project.stateDir)).mint(shareable.path, input.ttlMs)
          } catch (error) {
            // A bad duration is the caller's; a link that could not be saved is this machine's.
            if (error instanceof RangeError) throw new RpcRefusal(error.message)
            throw new Error(`the link could not be saved, so nothing was shared: ${error instanceof Error ? error.message : String(error)}`)
          }
          const { token, ...share } = minted
          return { ...share, url: `${origin}/s/${token}` }
        },
        // The id and the file, never the url: it carries the token.
        (result) => ({ detail: { share: result.id, path: result.path, expiresAt: result.expiresAt } }),
      ),
    }),
    listShares: mutation({
      input: ListSharesInput,
      output: ListSharesResult,
      handler: async () => ({ shares: fileShareDirectory(sharesPathForStateDir(ctx.project.stateDir)).list() }),
    }),
    revokeShare: mutation({
      input: RevokeShareInput,
      output: RevokeShareResult,
      handler: ({ input }) => audit(
        "shareRevoke",
        { project: thisProject, thread: input.slug, detail: { share: input.id } },
        () => {
          try {
            return { revoked: fileShareDirectory(sharesPathForStateDir(ctx.project.stateDir)).revoke(input.id) }
          } catch (error) {
            throw new Error(`the revocation could not be saved, so the link still works: ${error instanceof Error ? error.message : String(error)}`)
          }
        },
      ),
    }),

    // `frizzctl worktree`: a checkout the worker names as its own, whose changes the rail reads off git
    // (worktree-changes.ts). It names a checkout that exists — Frizz creates none — and the path is checked
    // to be the top folder of a git checkout, so a worker cannot hand the file readers `/` or its home.
    addOwnWorktree: mutation({
      input: AddOwnWorktreeInput,
      output: AddOwnWorktreeResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new RpcRefusal(`thread ${input.slug} is not registered`)
        if (row.state === "archived" || row.archived === 1) throw new RpcRefusal("Reopen this thread before registering a checkout")
        let root: string
        try {
          root = registeredCheckoutRoot(input.path)
        } catch (error) {
          throw new RpcRefusal(error instanceof Error ? error.message : String(error))
        }
        if (input.base && !(await resolvesToCommit(root, input.base))) {
          throw new RpcRefusal(`\`${input.base}\` names no commit in \`${root}\`. Give a branch, tag or sha that checkout has.`)
        }
        const { row: saved, existed } = ctx.storage.upsertThreadWorktree({
          id: `wtr_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
          slug: input.slug, path: root, base: input.base ?? null, createdAtMs: Date.now(),
        })
        return { worktree: worktreeView(saved), alreadyRegistered: existed, worktrees: ownWorktrees(input.slug) }
      },
    }),
    dropOwnWorktree: mutation({
      input: DropOwnWorktreeInput,
      output: DropOwnWorktreeResult,
      handler: async ({ input }) => {
        // By id, by the path as registered, or by the path as given now — a checkout spelled through a
        // symlink (macOS `/tmp`) is the same checkout.
        let real: string | undefined
        try { real = realpathSync(input.target) } catch { real = undefined }
        const dropped = ctx.storage.dropThreadWorktree(input.slug, input.target) ||
          (real !== undefined && real !== input.target && ctx.storage.dropThreadWorktree(input.slug, real))
        return { dropped, worktrees: ownWorktrees(input.slug) }
      },
    }),
    listOwnWorktrees: mutation({
      input: ListOwnWorktreesInput,
      output: OwnWorktreesResult,
      handler: async ({ input }) => ({ worktrees: ownWorktrees(input.slug) }),
    }),

    // ---- REGISTERED PR WATCHERS (add / drop / list) ---------------------------------------------
    // The worker's own PR watchers, from `frizzctl watch-pr`. Same caller and therefore the same rules
    // as the timers above: slug-only (the MCP server outlives the session ids underneath it), and no
    // thread parameter a model could aim elsewhere.
    addOwnPrWatch: mutation({
      input: AddOwnPrWatchInput,
      output: AddOwnPrWatchResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new RpcRefusal(`thread ${input.slug} is not registered`)
        if (row.state === "archived" || row.archived === 1) {
          throw new RpcRefusal("Reopen this thread before registering a watcher on it")
        }
        // A WORKFLOW RUN (2026-11-27, `frizzctl watch-run`) has its own ref grammar, probe and ceiling,
        // so it registers through its own path into the same registry.
        if (input.kind === "run") return await addOwnRunWatch(input)
        // A PULL REQUEST unless the caller says `issue` (2026-09-14, `frizzctl watch-issue`). Same
        // registry and same rules below; the ref grammar, the probe and the refusal wording branch.
        const kind = input.kind ?? "pull"
        const noun = kind === "issue" ? "issue" : "pull request"
        // REFUSED, not stored. A watcher on a ref frizz cannot parse is one that can never fire, and a
        // worker that registers one comes to rest believing it is covered.
        const ref = kind === "issue" ? parseIssueRef(input.target) : parsePrRef(input.target)
        if (!ref) {
          throw new RpcRefusal(`\`${input.target}\` is not ${kind === "issue" ? "an issue" : "a pull request"} I can watch — give owner/repo#123 or ${kind === "issue" ? "an issue" : "a PR"} URL`)
        }
        const armed = ctx.storage.listPrWatches(input.slug, { armedOnly: true })
        // IDEMPOTENT ON THE PR. Re-registering after a compaction is the COMMON case — the worker has
        // forgotten what it holds and is being careful — and a duplicate would mean two wakes per event,
        // which reads to the operator as the watcher misfiring. Per KIND as well as ref: an issue and a
        // PR cannot share a number in one repo, so the same number registered both ways is a mistake
        // the probe catches on whichever one is wrong, never two watchers on one thing. CASE-BLIND on
        // owner and repo, as GitHub is: `acme/app#391` and `Acme/App#391` are one PR, and matching them
        // exactly put two rows on the rail and two wakes on every event.
        const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
        const existing = armed.find((w) => w.kind === kind && sameName(w.owner, ref.owner) && sameName(w.repo, ref.repo) && w.number === ref.number)
        const target = `${ref.owner}/${ref.repo}#${ref.number}`
        if (existing) {
          // The ORIGINAL expiry, which this call left alone — the re-registration is a no-op and must
          // read back as one, not as the duration it happened to pass.
          const expiresAt = new Date(existing.expires_at ?? Date.now()).toISOString()
          return { id: existing.id, target, alreadyArmed: true, expiresAt, watches: armedPrWatchViews(input.slug) }
        }
        if (armed.length >= PR_WATCH_MAX_ARMED) {
          throw new RpcRefusal(`this thread already watches ${armed.length} pull requests and issues (the limit is ${PR_WATCH_MAX_ARMED}) — drop one first`)
        }
        // A MISSING `for` IS AN OLD WORKER, not a bad one — its MCP binary predates the field and
        // cannot send it (see AddOwnPrWatchInput). It gets a bounded default rather than an error,
        // because refusing would break `watch_pr` for every session already running. A PRESENT-but-
        // unparseable one IS a bad one and is refused: the worker tried to choose and got it wrong,
        // and silently substituting a number would hide that.
        const asked = input.for === undefined ? PR_WATCH_DEFAULT_FOR_MS : parseAwaitingDurationRaw(input.for)
        if (asked === null) {
          throw new RpcRefusal(`\`for: ${input.for}\` is not a duration — give one like \`2h\`, \`3d\` or \`180d\` (max 365d)`)
        }
        // CLAMPED, NOT REFUSED — a fat-fingered `9999d` should still watch the PR. But the clamp is
        // REPORTED: a worker told nothing rests believing it holds a year of coverage it does not have.
        const forMs = Math.min(asked, PR_WATCH_FOR_MAX_MS)
        const clampedFrom = input.for !== undefined && asked > PR_WATCH_FOR_MAX_MS ? { clampedFrom: input.for } : {}
        // REFUSED IF THE SERVER CANNOT READ IT — the same rule as an unparseable ref, for the same
        // reason: the poll runs on Frizz's own GitHub credential, and a PR it cannot see (signed out, an SSO-gated
        // org, no such repo, no `gh` on its PATH) is a watcher that fails every minute in silence while
        // the worker rests believing it is covered (a user's board, 2026-08-25: 12h+). Checked after the
        // idempotent short-circuit above, so a re-registration during a GitHub blip still answers.
        const probe = kind === "issue" ? await ctx.probeIssue(ref) : await ctx.probePr(ref)
        if (!probe.ok) throw unreadableWatchRefusal(target, kind === "issue" ? "an issue" : "a pull request", probe)
        const now = Date.now()
        // The id prefix names the kind, so a `drop` id in a transcript reads as what it dropped.
        const id = `${kind === "issue" ? "isw" : "prw"}_${randomUUID().replace(/-/g, "").slice(0, 12)}`
        // A registration trumps a done — see setOwnThreadTimer.
        ctx.storage.clearThreadDone(input.slug)
        ctx.storage.armPrWatch({ id, slug: input.slug, kind, owner: ref.owner, repo: ref.repo, number: ref.number, createdAtMs: now, expiresAtMs: now + forMs })
        ctx.board.refresh()
        return { id, target, alreadyArmed: false, expiresAt: new Date(now + forMs).toISOString(), ...clampedFrom, watches: armedPrWatchViews(input.slug) }
      },
    }),

    dropOwnPrWatch: mutation({
      input: DropOwnPrWatchInput,
      output: DropOwnPrWatchResult,
      handler: async ({ input }) => {
        // Scoped to the caller's own slug in storage, so an id belonging to another thread cannot be
        // dropped even if a worker somehow learned it.
        const dropped = ctx.storage.dropPrWatch(input.slug, input.id, Date.now())
        if (dropped) ctx.board.refresh()
        return { dropped, watches: armedPrWatchViews(input.slug) }
      },
    }),

    // ---- REGISTERED COMMAND WATCHES (add / drop / list) -------------------------------------------
    // `frizzctl monitor`: a shell command the SERVER re-runs on a cadence until it exits 0 (scheduler
    // SOURCE 13, command-watch.ts). Slug-only like every worker registry. The GATE runs before anything
    // else, the idempotent short-circuit included: whether Frizz may run commands for this thread at all
    // is the first question, and a thread that has lost the right must not be told its old watch stands.
    addOwnCommandWatch: mutation({
      input: AddOwnCommandWatchInput,
      output: AddOwnCommandWatchResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new RpcRefusal(`thread ${input.slug} is not registered`)
        if (row.state === "archived" || row.archived === 1) {
          throw new RpcRefusal("Reopen this thread before registering a monitor on it")
        }
        const service = ctx.commandWatches
        const refusal = service ? service.refusal(row) : `this server cannot run monitors. ${COMMAND_WATCH_FALLBACK}`
        if (refusal) {
          return { refused: `Frizz will not run a monitor for this thread: ${refusal}`, alreadyArmed: false, passed: false, watches: armedCommandWatchViews(input.slug) }
        }
        const command = input.command.trim()
        const armed = ctx.storage.listCommandWatches(input.slug, { armedOnly: true })
        // IDEMPOTENT ON THE COMMAND TEXT, for the PR watcher's reason: re-registering after a compaction
        // is the careful case, and a second row would run the same check twice and wake twice. Among
        // checks only: the same text under `--persistent` is a different wait, and has no cadence to report.
        const existing = armed.find((w) => w.kind === "check" && w.command === command)
        if (existing) {
          return {
            id: existing.id, alreadyArmed: true, passed: false,
            expiresAt: new Date(existing.expires_at).toISOString(), every: formatCommandWatchDuration(existing.every_ms),
            watches: armedCommandWatchViews(input.slug),
          }
        }
        if (armed.length >= COMMAND_WATCH_MAX_ARMED) {
          throw new RpcRefusal(`this thread already has ${armed.length} monitors armed (the limit is ${COMMAND_WATCH_MAX_ARMED}) — drop one first`)
        }
        const everyAsked = parseAwaitingDurationRaw(input.every)
        if (everyAsked === null) throw new RpcRefusal(`\`--every ${input.every}\` is not a duration — give one like \`5m\` or \`1h\` (min 1m, max 24h)`)
        const forAsked = parseAwaitingDurationRaw(input.for)
        if (forAsked === null) throw new RpcRefusal(`\`--for ${input.for}\` is not a duration — give one like \`2h\` or \`3d\` (max 7d)`)
        // CLAMPED, NOT REFUSED, and REPORTED — every `for` in the product follows that rule.
        const everyMs = Math.min(COMMAND_WATCH_EVERY_MAX_MS, Math.max(COMMAND_WATCH_EVERY_MIN_MS, everyAsked))
        const forMs = Math.min(forAsked, COMMAND_WATCH_FOR_MAX_MS)
        const clamped = {
          ...(everyMs !== everyAsked ? { every: input.every } : {}),
          ...(forMs !== forAsked ? { for: input.for } : {}),
        }
        // Written first, because the first check below IS this command running, whatever comes of it.
        recordAudit(ctx.audit, () => ({
          action: "commandWatchArm", outcome: "ok", project: thisProject, thread: input.slug, servedBy: ctx.project.id,
          detail: { command: textDigest(command), everyMs, forMs },
        }))
        // THE FIRST CHECK, before anything is stored. Exit 0 means the condition already holds: nothing
        // is armed, and the worker carries on now instead of resting a whole cadence to be told so.
        const first = await service!.probe(input.slug, command)
        const firstRun: CommandWatchRun | undefined = first
          ? { at: new Date(first.finishedAtMs).toISOString(), outcome: first.outcome, exitCode: first.exitCode, output: first.output }
          : undefined
        if (first?.outcome === "exit" && first.exitCode === 0) {
          return { alreadyArmed: false, passed: true, firstRun, watches: armedCommandWatchViews(input.slug) }
        }
        // A COMMAND THAT CANNOT RUN HERE is refused, not armed: it would fail every check for a week while
        // the worker rests believing it waits on the condition. 127 and 126 are the shell's own "not
        // found" and "not executable" — almost always a binary on the worker's PATH and not the
        // server's. An `error` is a shell that never started.
        if (first && (first.outcome === "error" || (first.outcome === "exit" && (first.exitCode === 126 || first.exitCode === 127)))) {
          return {
            refused:
              `Frizz ran your command once to check it, and it could not run here (${first.outcome === "error" ? "the shell did not start" : `\`/bin/sh\` exited ${first.exitCode}`}). ` +
              `The server runs it with \`/bin/sh -c\` in ${ctx.project.dir}, with the server's own PATH, not your shell's: ` +
              `use absolute paths, or ${COMMAND_WATCH_FALLBACK.charAt(0).toLowerCase()}${COMMAND_WATCH_FALLBACK.slice(1)}`,
            alreadyArmed: false, passed: false, firstRun, watches: armedCommandWatchViews(input.slug),
          }
        }
        const now = Date.now()
        const id = `cmw_${randomUUID().replace(/-/g, "").slice(0, 12)}`
        // A registration trumps a done — see setOwnThreadTimer.
        ctx.storage.clearThreadDone(input.slug)
        ctx.storage.armCommandWatch({
          id, slug: input.slug, command, everyMs, createdAtMs: now, expiresAtMs: now + forMs,
          description: input.description?.replace(/\s+/g, " ") || null,
          // A first check cut short by the registration's own short timeout is NOT recorded: the
          // scheduler runs it again at once with the full timeout, rather than a cadence from now.
          ...(first && first.outcome !== "timeout"
            ? { firstRun: { atMs: first.finishedAtMs, outcome: first.outcome, exitCode: first.exitCode, output: first.output } }
            : {}),
        })
        ctx.board.refresh()
        return {
          id, alreadyArmed: false, passed: false, ...(firstRun ? { firstRun } : {}),
          expiresAt: new Date(now + forMs).toISOString(), every: formatCommandWatchDuration(everyMs),
          ...(Object.keys(clamped).length ? { clamped } : {}),
          watches: armedCommandWatchViews(input.slug),
        }
      },
    }),

    dropOwnCommandWatch: mutation({
      input: DropOwnCommandWatchInput,
      output: DropOwnCommandWatchResult,
      handler: async ({ input }) => {
        // Scoped to the caller's own slug in storage, like every drop.
        const dropped = ctx.storage.dropCommandWatch(input.slug, input.id, Date.now())
        if (dropped) ctx.board.refresh()
        // A MONITOR's script is killed now, not at the next pass: "dropped" means nothing runs any more.
        if (dropped) await ctx.scheduler?.releaseMonitor?.(input.id)
        return { dropped, watches: armedCommandWatchViews(input.slug) }
      },
    }),

    // ---- THE WORKER'S MONITORS (`frizzctl monitor add --persistent`, 2026-11-02) --------------------------------
    // A script the server keeps RUNNING, each stdout line a wake (scheduler SOURCE 13, command-watch.ts).
    // A command watch row of kind `monitor`, so `drop` and `list` are the command watch's own RPCs above.
    // Same gate first, for the same reason; then the caps; then the row is armed and the script started,
    // and registration watches it for a moment so a script that cannot run is reported here.
    // A MONITOR'S DRAWER (2026-11-03): its script and everything it printed, the way a background shell's
    // drawer reads its output file. The log is written by the monitor's own process (command-watch.ts
    // monitorOutputSink); `ended` says how a monitor that is no longer running stopped.
    //
    // A CHECK opens the same drawer (2026-11-12; until then its row opened nothing): its command, and in
    // place of a log the output of its LAST check, which is all the server keeps of one — the tail each run
    // overwrites (COMMAND_WATCH_OUTPUT_MAX_BYTES). `check` carries what only a check has, and is null on a
    // persistent monitor. A check has no human stop: nothing tells its worker it was stopped.
    monitorOutput: query({
      input: z.object({ slug: ThreadSlug, id: z.string() }).strict(),
      output: z.object({
        command: z.string().nullable(),
        description: z.string().nullable(),
        output: z.string(),
        truncated: z.boolean(),
        state: z.enum(["running", "ended", "gone"]),
        ended: z.string().nullable(),
        events: z.number(),
        startedAt: z.string().nullable(),
        stoppable: z.boolean(),
        check: z.object({
          every: z.string(),
          runs: z.number(),
          expiresAt: z.string(),
          lastRun: z.object({ at: z.string(), outcome: z.enum(["exit", "timeout", "signal", "error"]), exitCode: z.number().nullable() }).nullable(),
        }).nullable().optional(),
      }),
      handler: async ({ input }) => {
        const w = ctx.storage.getCommandWatch(input.id)
        if (!w || w.thread_slug !== input.slug) {
          return { command: null, description: null, output: "", truncated: false, state: "gone" as const, ended: null, events: 0, startedAt: null, stoppable: false, check: null }
        }
        const running = w.state === "armed"
        if (w.kind === "check") {
          return {
            command: w.command,
            description: w.description,
            output: w.last_output ?? "",
            truncated: false,
            state: running ? "running" as const : "ended" as const,
            ended: running ? null : w.state === "passed" ? "passed" : w.state === "cancelled" ? "stopped" : w.state,
            events: 0,
            startedAt: new Date(w.created_at).toISOString(),
            stoppable: false,
            check: {
              every: formatCommandWatchDuration(w.every_ms),
              runs: w.runs,
              expiresAt: new Date(w.expires_at).toISOString(),
              lastRun: w.last_run_at !== null && w.last_outcome
                ? { at: new Date(w.last_run_at).toISOString(), outcome: w.last_outcome, exitCode: w.last_exit }
                : null,
            },
          }
        }
        const content = readBackgroundShellOutput(monitorOutputPath(join(ctx.project.stateDir, "monitors"), w.id))
        return {
          command: w.command,
          description: w.description,
          ...content,
          state: running ? "running" as const : "ended" as const,
          ended: running ? null : monitorEndedLabel(w),
          events: w.events,
          startedAt: new Date(w.created_at).toISOString(),
          stoppable: running,
          check: null,
        }
      },
    }),

    // A TIMER'S DRAWER (2026-11-12): what it is for, when it fires, and the prompt the worker will be sent.
    // Read from the row rather than the board, so the drawer still reads after the timer fires or is
    // cancelled — the board lists only armed ones.
    threadTimer: query({
      input: z.object({ slug: ThreadSlug, id: z.string() }).strict(),
      output: z.object({
        id: z.string(),
        description: z.string().nullable(),
        prompt: z.string(),
        fireAt: z.string(),
        createdAt: z.string(),
        settledAt: z.string().nullable(),
        state: z.enum(["armed", "fired", "cancelled"]),
      }).nullable(),
      handler: async ({ input }) => {
        const t = ctx.storage.getThreadTimer(input.id)
        if (!t || t.thread_slug !== input.slug) return null
        return {
          id: t.id,
          description: t.description,
          prompt: t.prompt,
          fireAt: new Date(t.fire_at).toISOString(),
          createdAt: new Date(t.created_at).toISOString(),
          settledAt: t.settled_at === null ? null : new Date(t.settled_at).toISOString(),
          state: t.state,
        }
      },
    }),

    // The HUMAN's stop, from the monitor's drawer. Unlike the worker's own drop, it wakes the worker: the
    // monitor ended under it, and its park names a monitor that is gone.
    stopMonitor: mutation({
      input: z.object({ slug: ThreadSlug, id: z.string() }).strict(),
      output: z.object({ stopped: z.boolean() }),
      handler: async ({ input }) => {
        const stopped = await ctx.scheduler?.stopMonitorByHuman?.(input.slug, input.id)
        if (stopped === undefined) {
          // No scheduler (wakers off): settle the row, so its script is not started again; nobody is woken.
          const w = ctx.storage.getCommandWatch(input.id)
          if (!w || w.kind !== "monitor" || w.state !== "armed" || w.thread_slug !== input.slug) return { stopped: false }
          ctx.storage.settleCommandWatch(input.id, "cancelled", Date.now())
          return { stopped: true }
        }
        return { stopped }
      },
    }),

    addOwnMonitor: mutation({
      input: AddOwnMonitorInput,
      output: AddOwnMonitorResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new RpcRefusal(`thread ${input.slug} is not registered`)
        if (row.state === "archived" || row.archived === 1) {
          throw new RpcRefusal("Reopen this thread before registering a monitor on it")
        }
        const refuse = (refused: string) => ({ refused, alreadyArmed: false, running: false, events: [], watches: armedCommandWatchViews(input.slug) })
        const service = ctx.commandWatches
        const gate = service ? service.refusal(row) : `this server cannot run persistent monitors. ${MONITOR_FALLBACK}`
        if (gate) return refuse(`Frizz will not run a persistent monitor for this thread: ${gate.replace(COMMAND_WATCH_FALLBACK, MONITOR_FALLBACK)}`)
        if (!service?.startMonitor || !ctx.scheduler?.startMonitor) return refuse(`Frizz will not run a persistent monitor for this thread: this server cannot run persistent monitors. ${MONITOR_FALLBACK}`)
        const command = input.command.trim()
        const description = input.description?.trim().replace(/\s+/g, " ") || undefined
        const armed = ctx.storage.listCommandWatches(input.slug, { armedOnly: true })
        // IDEMPOTENT ON THE SCRIPT TEXT, the command watch's rule: a second copy would wake twice per line.
        const existing = armed.find((w) => w.kind === "monitor" && w.command === command)
        if (existing) {
          return {
            id: existing.id, alreadyArmed: true, running: true, events: [],
            expiresAt: new Date(existing.expires_at).toISOString(), watches: armedCommandWatchViews(input.slug),
          }
        }
        if (armed.length >= COMMAND_WATCH_MAX_ARMED) {
          throw new RpcRefusal(`this thread already has ${armed.length} monitors armed (the limit is ${COMMAND_WATCH_MAX_ARMED}) — drop one first`)
        }
        if ((service.monitorsRunning?.() ?? 0) >= MONITOR_SERVER_MAX_RUNNING) {
          return refuse(`Frizz already runs ${MONITOR_SERVER_MAX_RUNNING} persistent monitors across every project, its limit. ${MONITOR_FALLBACK}`)
        }
        const forAsked = parseAwaitingDurationRaw(input.for)
        if (forAsked === null) throw new RpcRefusal(`\`--for ${input.for}\` is not a duration — give one like \`2h\` or \`3d\` (max 7d)`)
        // CLAMPED, NOT REFUSED, and REPORTED — every `for` in the product follows that rule.
        const forMs = Math.min(forAsked, COMMAND_WATCH_FOR_MAX_MS)
        const now = Date.now()
        const id = `cmw_${randomUUID().replace(/-/g, "").slice(0, 12)}`
        // A registration trumps a done — see setOwnThreadTimer.
        ctx.storage.clearThreadDone(input.slug)
        recordAudit(ctx.audit, () => ({
          action: "monitorArm", outcome: "ok", project: thisProject, thread: input.slug, servedBy: ctx.project.id,
          detail: { id, command: textDigest(command), forMs },
        }))
        ctx.storage.armMonitor({ id, slug: input.slug, command, description, createdAtMs: now, expiresAtMs: now + forMs })
        const started = await ctx.scheduler.startMonitor(id)
        ctx.board.refresh()
        const clamped = forMs !== forAsked ? { clamped: { for: input.for } } : {}
        if (started.refused) {
          ctx.storage.settleCommandWatch(id, "cancelled", Date.now())
          ctx.board.refresh()
          return refuse(`Frizz could not start your script: ${started.refused}. ${MONITOR_FALLBACK}`)
        }
        if (started.exited) {
          // ENDED INSIDE THE WINDOW. 127 and 126 are the shell's "not found" / "not executable", almost
          // always a binary on the worker's PATH and not the server's, so they are named as such.
          const notHere = started.exited.outcome === "error" || (started.exited.outcome === "exit" && (started.exited.exitCode === 126 || started.exited.exitCode === 127))
          return {
            id, alreadyArmed: false, running: false, events: started.events, exited: started.exited,
            ...(notHere
              ? {
                refused:
                  `Your script could not run here (${started.exited.outcome === "error" ? "the shell did not start" : `\`/bin/sh\` exited ${started.exited.exitCode}`}). ` +
                  `The server runs it with \`/bin/sh -c\` in ${ctx.project.dir}, with the server's own PATH, not your shell's: ` +
                  `use absolute paths, or ${MONITOR_FALLBACK.charAt(0).toLowerCase()}${MONITOR_FALLBACK.slice(1)}`,
              }
              : {}),
            ...clamped, watches: armedCommandWatchViews(input.slug),
          }
        }
        return {
          id, alreadyArmed: false, running: true, events: started.events,
          expiresAt: new Date(now + forMs).toISOString(), ...clamped, watches: armedCommandWatchViews(input.slug),
        }
      },
    }),

    // ---- THE WORKER'S BOARD WATCHES (`frizzctl watch-board`, 2026-12-07) -------------------------------
    // A wait on a board, this project's or another open one's: the scheduler (SOURCE 19, board-watch.ts)
    // wakes the thread when a thread there comes to rest in the human's queue or hands them a new question
    // or step. It runs nothing, so unlike a monitor it needs no permission gate: what it reports is what
    // `frizzctl threads` already lets any worker read. The first cursor is the board as it stands, so only
    // what changes after registration is reported.
    addOwnBoardWatch: mutation({
      input: AddOwnBoardWatchInput,
      output: AddOwnBoardWatchResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new RpcRefusal(`thread ${input.slug} is not registered`)
        if (row.state === "archived" || row.archived === 1) throw new RpcRefusal("Reopen this thread before registering a board watch on it")
        if (input.all && input.project) throw new RpcRefusal("`--all` watches every board, so it takes no `--project`; pass one or the other")
        const open = !input.all && input.project ? openProjectNamed(input.project, "its board cannot be watched from here") : undefined
        const boardId = open ? open.project.id : null
        const events = watchEventsAsked(input.on, BOARD_WATCH_DEFAULT_EVENTS)
        let label: string | null = null
        if (input.label !== undefined) {
          label = normalizeThreadLabel(input.label)
          if (!label) throw new RpcRefusal(`\`--label\`: ${threadLabelProblem(input.label)}`)
        }
        const forAsked = parseAwaitingDurationRaw(input.for)
        if (forAsked === null) throw new RpcRefusal(`\`--for ${input.for}\` is not a duration — give one like \`1d\` or \`7d\` (max 30d)`)
        const settleAsked = watchSettleAsked(input.settle, BOARD_WATCH_SETTLE_DEFAULT_MS, "--settle")
        const urgentAsked = input.urgentSettle === undefined ? null : watchSettleAsked(input.urgentSettle, BOARD_WATCH_URGENT_SETTLE_DEFAULT_MS, "--urgent-settle")
        // CLAMPED, NOT REFUSED, and REPORTED — every `for` in the product follows that rule.
        const forMs = Math.min(forAsked, BOARD_WATCH_FOR_MAX_MS)
        const settleMs = Math.min(settleAsked, BOARD_WATCH_SETTLE_MAX_MS)
        const urgentMs = urgentAsked === null ? null : Math.min(urgentAsked, BOARD_WATCH_SETTLE_MAX_MS)
        const clamped = {
          ...(forMs !== forAsked ? { for: input.for } : {}),
          ...(settleMs !== settleAsked ? { settle: input.settle } : {}),
          ...(urgentAsked !== null && urgentMs !== urgentAsked ? { urgentSettle: input.urgentSettle } : {}),
        }
        const eventsStored = events.join(",") === BOARD_WATCH_DEFAULT_EVENTS.join(",") ? null : events.join(",")
        const armed = ctx.storage.listBoardWatches(input.slug, { armedOnly: true })
        const nowMs = Date.now()
        const cursor = JSON.stringify(watchBaseline(await boardWatchEntries(input.all ? "all" : boardId, input.slug, events, label), new Set(events)))
        // IDEMPOTENT PER BOARD: re-registering after a compaction is the careful case, and a second row on
        // the same board would wake twice for every rest. The same options again change nothing; other
        // options update the one row in place (2026-12-10), and it reports what changes from then on.
        const existing = armed.find((w) => (input.all ? w.all_boards === 1 : w.all_boards !== 1 && (w.board ?? ctx.project.id) === (boardId ?? ctx.project.id)))
        if (existing) {
          const same = existing.settle_ms === settleMs && (existing.urgent_settle_ms ?? null) === urgentMs &&
            (existing.events ?? null) === eventsStored && (existing.label ?? null) === label
          if (same) return { id: existing.id, alreadyArmed: true, watches: boardWatchViews(input.slug) }
          ctx.storage.updateBoardWatch(existing.id, { settleMs, expiresAtMs: nowMs + forMs, cursor, events: eventsStored, urgentSettleMs: urgentMs, label })
          ctx.board.refresh()
          return { id: existing.id, alreadyArmed: false, updated: true, ...(Object.keys(clamped).length ? { clamped } : {}), watches: boardWatchViews(input.slug) }
        }
        if (armed.length >= BOARD_WATCH_MAX_ARMED) {
          throw new RpcRefusal(`this thread already has ${armed.length} board watches armed (the limit is ${BOARD_WATCH_MAX_ARMED}) — drop one first`)
        }
        const w = ctx.storage.armBoardWatch({
          id: `bdw_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
          slug: input.slug, board: boardId, settleMs, createdAtMs: nowMs, expiresAtMs: nowMs + forMs, cursor,
          events: eventsStored, allBoards: input.all === true, urgentSettleMs: urgentMs, label,
        })
        ctx.board.refresh()
        return { id: w.id, alreadyArmed: false, ...(Object.keys(clamped).length ? { clamped } : {}), watches: boardWatchViews(input.slug) }
      },
    }),
    dropOwnBoardWatch: mutation({
      input: DropOwnBoardWatchInput,
      output: DropOwnBoardWatchResult,
      handler: async ({ input }) => {
        const dropped = ctx.storage.dropBoardWatch(input.slug, input.id, Date.now())
        if (dropped) ctx.board.refresh()
        return { dropped, watches: boardWatchViews(input.slug) }
      },
    }),
    listOwnBoardWatches: mutation({
      input: ListOwnBoardWatchesInput,
      output: OwnBoardWatchesResult,
      handler: async ({ input }) => ({ watches: boardWatchViews(input.slug) }),
    }),

    // ---- THE WORKER'S THREAD WATCHES (`frizzctl watch-thread`, 2026-12-10) -----------------------------
    // A wait on ONE other thread, this project's or another open one's: the scheduler (SOURCE 20,
    // board-watch.ts diffThreads) wakes the watcher when that thread changes in a way its events ask for.
    // Like a board watch it runs nothing and reports only what `frizzctl thread` already lets any worker
    // read, so it needs no permission gate. The first cursor is the thread as it stands.
    addOwnThreadWatch: mutation({
      input: AddOwnThreadWatchInput,
      output: AddOwnThreadWatchResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new RpcRefusal(`thread ${input.slug} is not registered`)
        if (row.state === "archived" || row.archived === 1) throw new RpcRefusal("Reopen this thread before registering a thread watch on it")
        const at = await locateThread(input.target, input.project, "nothing is watched")
        const { open, row: target } = at
        if (!open && target.slug === input.slug) throw new RpcRefusal("a thread cannot watch itself — your own rests already come back to you")
        const events = watchEventsAsked(input.on, THREAD_WATCH_DEFAULT_EVENTS)
        const forAsked = parseAwaitingDurationRaw(input.for)
        if (forAsked === null) throw new RpcRefusal(`\`--for ${input.for}\` is not a duration — give one like \`2h\` or \`7d\` (max 30d)`)
        const settleAsked = watchSettleAsked(input.settle, 0, "--settle")
        const forMs = Math.min(forAsked, THREAD_WATCH_FOR_MAX_MS)
        const settleMs = Math.min(settleAsked, THREAD_WATCH_SETTLE_MAX_MS)
        const clamped = { ...(forMs !== forAsked ? { for: input.for } : {}), ...(settleMs !== settleAsked ? { settle: input.settle } : {}) }
        const targetProject = open ? open.project.id : null
        const view = (await (open?.board ?? ctx.board).snapshot()).threads.find((t) => t.id === target.slug)
        const cursor = JSON.stringify(watchBaseline(view ? [{ key: target.slug, view }] : [], new Set(events)))
        const nowMs = Date.now()
        const once = input.once === true
        const armed = ctx.storage.listThreadStatusWatches(input.slug, { armedOnly: true })
        // IDEMPOTENT PER WATCHED THREAD, like a board watch per board: the same options again change
        // nothing, other options update the one row in place and report what changes from then on.
        const existing = armed.find((w) => (w.target_project ?? ctx.project.id) === (targetProject ?? ctx.project.id) && w.target_slug === target.slug)
        if (existing) {
          const same = existing.events === events.join(",") && existing.settle_ms === settleMs && (existing.once === 1) === once
          if (same) return { id: existing.id, alreadyArmed: true, watches: await threadWatchViews(input.slug) }
          ctx.storage.updateThreadStatusWatch(existing.id, { events: events.join(","), settleMs, once, expiresAtMs: nowMs + forMs, cursor })
          ctx.board.refresh()
          return { id: existing.id, alreadyArmed: false, updated: true, ...(Object.keys(clamped).length ? { clamped } : {}), watches: await threadWatchViews(input.slug) }
        }
        if (armed.length >= THREAD_WATCH_MAX_ARMED) {
          throw new RpcRefusal(`this thread already has ${armed.length} thread watches armed (the limit is ${THREAD_WATCH_MAX_ARMED}) — drop one first`)
        }
        const w = ctx.storage.armThreadStatusWatch({
          id: `thw_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
          slug: input.slug, targetProject, targetSlug: target.slug, events: events.join(","), settleMs, once,
          createdAtMs: nowMs, expiresAtMs: nowMs + forMs, cursor,
        })
        ctx.board.refresh()
        return { id: w.id, alreadyArmed: false, ...(Object.keys(clamped).length ? { clamped } : {}), watches: await threadWatchViews(input.slug) }
      },
    }),
    // `drop` takes the `thw_…` id, or the watched thread's slug or link: a worker knows the thread it
    // watches better than the id it was handed.
    dropOwnThreadWatch: mutation({
      input: DropOwnThreadWatchInput,
      output: DropOwnThreadWatchResult,
      handler: async ({ input }) => {
        const armed = ctx.storage.listThreadStatusWatches(input.slug, { armedOnly: true })
        const key = threadFenceKey(input.id)
        const matches = input.id.startsWith("thw_") ? armed.filter((w) => w.id === input.id) : armed.filter((w) => w.target_slug === key)
        let dropped = false
        for (const w of matches) dropped = ctx.storage.dropThreadStatusWatch(input.slug, w.id, Date.now()) || dropped
        if (dropped) ctx.board.refresh()
        return { dropped, watches: await threadWatchViews(input.slug) }
      },
    }),
    listOwnThreadWatches: mutation({
      input: ListOwnThreadWatchesInput,
      output: OwnThreadWatchesResult,
      handler: async ({ input }) => ({ watches: await threadWatchViews(input.slug) }),
    }),

    listOwnCommandWatches: mutation({
      input: ListOwnCommandWatchesInput,
      output: OwnCommandWatchesResult,
      handler: async ({ input }) => ({ watches: armedCommandWatchViews(input.slug) }),
    }),

    // ---- THE WORKER'S OWN WATCHES on its own running work (add / drop) --------------------------
    // `frizzctl watch` and `frizzctl unwatch`. A wait stops being a line the worker restates in a
    // fence at every rest and becomes a row it creates once — see plans/rest-by-registration.md. Same
    // caller and therefore the same rules as the PR watchers above: slug-only, no thread parameter.
    addOwnWatch: mutation({
      input: AddOwnWatchInput,
      output: AddOwnWatchResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new RpcRefusal(`thread ${input.slug} is not registered`)
        if (row.state === "archived" || row.archived === 1) {
          throw new RpcRefusal("Reopen this thread before registering a watch on it")
        }
        const target = input.target.trim()
        // IDEMPOTENT ON (kind, target), and checked BEFORE liveness — the same order the PR watcher
        // uses, for the same reason. Re-registering after a compaction is the common, careful case, and
        // a re-arm must never be able to move an expiry the human is already reading.
        const already = ctx.storage.listThreadWatches(input.slug, { armedOnly: true })
          .find((w) => w.kind === input.kind && w.target === target)
        if (already) {
          return { id: already.id, kind: already.kind, target, alreadyArmed: true, watches: armedOwnWatchViews(input.slug) }
        }
        // REFUSED, not stored, on both counts below. A watch that can never fire is worse than no watch,
        // because the worker rests believing it is covered.
        const live = resolveLiveWatchTarget(ctx.tailer.get(input.slug), target)
        if (!live) {
          throw new RpcRefusal(
            `nothing running on this thread answers to \`${target}\` — a watch only ever names work that is ` +
            "already live, and work that has already finished needs no watch at all. Run `frizzctl activity` for the " +
            "exact ids of everything you have running.",
          )
        }
        // THE KIND IS RESOLVED FROM TELEMETRY, so a mismatch is NAMED rather than guessed at: the handles
        // are opaque on both sides and shape could never have told them apart. This is the miss that filed
        // two sub-agents under a "Background shells" heading on 2026-08-26.
        if (live.kind !== input.kind) {
          const said = input.kind === "agent" ? "sub-agent" : "background shell"
          const is = live.kind === "agent" ? "sub-agent" : "background shell"
          throw new RpcRefusal(`\`${target}\` is a ${is}, not a ${said} — register it with \`frizzctl watch ${live.kind}\`.`)
        }
        const armed = ctx.storage.listThreadWatches(input.slug, { armedOnly: true })
        if (armed.length >= OWN_WATCH_MAX_ARMED) {
          throw new RpcRefusal(`this thread already holds ${armed.length} watches (the limit is ${OWN_WATCH_MAX_ARMED}) — drop one first`)
        }
        // REQUIRED, and unparseable is an ERROR — unlike the PR watcher's optional `for`, which is optional
        // only for sessions whose MCP binary predates the field. This RPC has no such sessions.
        const asked = parseAwaitingDurationRaw(input.for)
        if (asked === null) {
          throw new RpcRefusal(`\`for: ${input.for}\` is not a duration — give one like \`30m\`, \`2h\` or \`3d\` (max 24h)`)
        }
        // Clamped, not refused, and REPORTED — the same rule as the PR watcher above. The ceiling stays a
        // day here because this names a shell or a sub-agent, which does not outlive its session.
        const forMs = Math.min(asked, AWAITING_FOR_MAX_MS)
        const clampedFrom = asked > AWAITING_FOR_MAX_MS ? { clampedFrom: input.for } : {}
        const now = Date.now()
        const id = `wch_${randomUUID().replace(/-/g, "").slice(0, 12)}`
        // A registration trumps a done — see setOwnThreadTimer.
        ctx.storage.clearThreadDone(input.slug)
        ctx.storage.armThreadWatch({ id, slug: input.slug, kind: input.kind, target, createdAtMs: now, expiresAtMs: now + forMs })
        ctx.board.refresh()
        return { id, kind: input.kind, target, alreadyArmed: false, ...clampedFrom, watches: armedOwnWatchViews(input.slug) }
      },
    }),

    dropOwnWatch: mutation({
      input: DropOwnWatchInput,
      output: DropOwnWatchResult,
      handler: async ({ input }) => {
        // Scoped to the caller's own slug in storage, so an id belonging to another thread cannot be
        // dropped even if a worker somehow learned it.
        const dropped = ctx.storage.dropThreadWatch(input.slug, input.id, Date.now())
        if (dropped) ctx.board.refresh()
        return { dropped, watches: armedOwnWatchViews(input.slug) }
      },
    }),

    // ---- THE WORKER'S REGISTERED QUESTIONS (ask / unask) + the human's answer -------------------
    // `frizzctl ask` and `frizzctl unask`, plus the two the CARD calls. See
    // plans/rest-by-registration.md: a question stops being a fenced block with the lifetime of the
    // message carrying it and becomes a row that survives the worker saying anything else.
    //
    // NOT AN INTERACTION, deliberately. The typed `agent-question` interaction beside this one has the
    // durability and the server-minted id — but it is created by a RUNTIME ADAPTER and never by an RPC,
    // precisely so a model cannot mint one ("there is deliberately no public/provider-spoofable create
    // RPC", above). `ask` IS a model-callable RPC, so it gets its own registry rather than a hole in
    // that rule. The two converge again at the CARD, which reads both through one adapter.
    ask: mutation({
      input: AskInput,
      output: AskResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} is not registered`)
        if (row.state === "archived" || row.archived === 1) {
          throw new Error("Reopen this thread before asking a question on it")
        }
        refuseOnSignOffFile(input.slug, "write the question there, in a ```question block, with `frizzctl signoff`")
        // AUTONOMOUS MODE REFUSES THE ASK, and the refusal lands at the exact moment of temptation —
        // which no amount of contract text read hours earlier can do. The tool stays PRESENT rather than
        // being hidden: a worker that wants to ask and finds nowhere to put it fakes a question in prose
        // that nothing parses, and the human never sees it at all.
        // CHILD THREADS: a child's decisions are its parent's (question-fences.ts childOf). Secrets aside.
        const parent = childOfRow(ctx.storage, row)
        if (parent && !input.questions.every((q) => q.secret)) {
          throw new Error(
            `This is a child thread of «${parent.title}» (\`${parent.slug}\`): a decision goes to that thread, not the ` +
            "human. Write it in your handoff and rest with `status: needs_input`; Frizz hands the handoff to your parent.",
          )
        }
        const goal = autonomousGoal(row)
        // A batch of SECRET requests is exempt: a credential is not a call the worker can decide, it is
        // a value only the human holds — the same footing as `steps:`, which autonomous mode allows.
        if (goal && !input.questions.every((q) => q.secret)) {
          throw new Error(
            `${autonomousAskRefusal(goal)} An ACT only the human can perform (a sign-in, an approval, ` +
            "a button you may not press) is not a call: list it under `steps:` in an ```awaiting fence, " +
            "which autonomous mode allows.",
          )
        }
        // REFUSED, not stored, and named one fault at a time in the worker's own vocabulary — a shape
        // zod accepts can still be a question nobody can answer (a `multi` with no options renders as a
        // free-text box, silently).
        const faults = input.questions.flatMap((q) => askedQuestionFaults(q))
        if (faults.length > 0) throw new Error(faults.join("\n"))
        // NO CAP ON THE OPEN SET. Twelve was refused here until 2026-09-03 ("a worker holding more than
        // this is refusing to decide"); the maintainer had it removed with the tool's other count caps.
        const now = Date.now()
        const registered = input.questions.map((spec) => {
          const id = `qst_${randomUUID().replace(/-/g, "").slice(0, 12)}`
          // A question trumps a done — see setOwnThreadTimer.
          ctx.storage.clearThreadDone(input.slug)
          ctx.storage.askThreadQuestion({ id, slug: input.slug, spec: JSON.stringify(spec), askedAtMs: now })
          return questionView(input.slug, id, spec, now)
        })
        ctx.board.refresh()
        return { registered, open: openQuestionViews(input.slug) }
      },
    }),

    unask: mutation({
      input: UnaskInput,
      output: UnaskResult,
      handler: async ({ input }) => {
        catchUpQuestionFences(input.slug)
        // A QUESTION IT ASKED ANOTHER THREAD (`frizzctl ask-thread`) is withdrawn by the same command. The other
        // thread is not told: one mid-answer finds out from `reply`, and one at rest has nothing left to do.
        if (isThreadAskId(input.id)) {
          const ask = ctx.storage.getThreadAsk(input.id.trim())
          if (!ask || ask.from_project !== ctx.project.id || ask.from_slug !== input.slug) {
            if (ask && ask.project_id === ctx.project.id && ask.thread_slug === input.slug) {
              throw new RpcRefusal(`\`${ask.id}\` is a question «${ask.from_title}» asked YOU, so only that thread can withdraw it. Answer it with \`frizzctl reply ${ask.id}\``)
            }
            return { withdrawn: false, open: openQuestionViews(input.slug) }
          }
          const withdrawn = ctx.storage.settleThreadAsk(ask.id, "withdrawn", Date.now())
          if (withdrawn) ctx.board.refresh()
          const asked = threadAskProject(ask.project_id)?.storage.getSession(ask.thread_slug)
          return {
            withdrawn, id: ask.id, state: ask.state, open: openQuestionViews(input.slug),
            thread: { slug: ask.thread_slug, title: asked ? threadTitleOf(asked) : ask.to_title },
          }
        }
        // Slug-scoped in storage, so one thread can never withdraw another's question. Named by the
        // worker's own fence id since 2026-10-13, or by a legacy `qst_…`.
        const target = findOwnQuestion(input.slug, input.id)
        // One that came from a child it adopted, or a thread it took over, is open on it and in no file of its yet.
        if (!target || signOffAsks(input.slug, target)) refuseOnSignOffFile(input.slug, "take the question out of it with `frizzctl signoff`")
        // A FOLLOW-UP'S ID WITHDRAWS NOTHING. It rides inside its parent's row, so the only thing this
        // call could take back is the whole parent — a question the worker did not name and may still
        // want answered. It did exactly that until 2026-10-13, and the first fix only said so afterwards;
        // refusing costs the worker one more command and loses nobody's question.
        const want = input.id.trim().toLowerCase()
        const named = target !== undefined && (target.id.toLowerCase() === want || target.handle?.toLowerCase() === want)
        const withdrawn = target && named ? ctx.storage.withdrawThreadQuestion(input.slug, target.id, Date.now()) : false
        if (withdrawn) ctx.board.refresh()
        // NAMED BACK, by the worker's own id for the row: `sqlite-path` resolves to the `settings-store`
        // it is a follow-up of, which is the id the worker has to pass to withdraw the pair. The state is
        // the row's as the call found it — why nothing was withdrawn, when nothing was.
        return {
          withdrawn,
          ...(target ? { id: target.handle ?? target.id, state: target.state } : {}),
          open: openQuestionViews(input.slug),
        }
      },
    }),

    // ---- and the two the CARD calls -------------------------------------------------------------
    answerQuestions: mutation({
      input: AnswerQuestionsInput,
      output: AnswerQuestionsResult,
      handler: ({ input }) => audit(
        "answerQuestions",
        () => ({ project: thisProject, thread: input.slug, detail: { answers: input.answers.map((answer) => answerDigest(input.slug, answer)) } }),
        async () => {
          // AN ANSWER ON AN ARCHIVED THREAD REOPENS IT, as a send from the prompt box does. The scheduler
          // delivers nothing to an archived thread, so the answer used to be stored and sit there: the card
          // greyed as sent and nothing told the human it would reach nobody until someone reopened the thread
          // (2026-11-11; 54 open questions on archived threads on this Mac). Before the rows settle, so a
          // thread that moved on under the call settles nothing.
          const row = ctx.storage.getSession(input.slug)
          const answersOpenRow = input.answers.some((answer) => {
            const q = ctx.storage.getThreadQuestion(answer.questionId)
            return q?.thread_slug === input.slug && answerable(q)
          })
          if (row && answersOpenRow) reopenArchivedThreadForFollowUp(ctx, row)
          // …and an answer ends "UNTIL ACTIVITY", as a message does: the human has come back to the thread. A
          // snooze with a date keeps it.
          if (row?.indefinite_snooze_at && answersOpenRow) ctx.storage.endActivitySnooze(row.slug, row.indefinite_snooze_at)
          const answered = settleQuestionAnswers(input.slug, input.answers, Date.now()).map((answer) => answer.questionId)
          // ANSWERING IS NOT DELIVERING. The row is stored answered-but-undelivered and the scheduler
          // hands it over (evalQuestionAnswers), so an answer given while the worker's process is down
          // survives the gap instead of being lost in the same silence the fence lost the question in.
          //
          // BUT THE HUMAN IS RIGHT HERE, so the sweep runs NOW rather than up to a whole tick from now.
          // Waiting for it cost a mean five seconds in which the question card was already gone and the
          // answer had not arrived, and the thread — at rest, with nothing registered any more — drew the
          // residual "Rested without a sign-off" card in the hole (maintainer 2026-08-27). The durable path is unchanged: this only skips the wait.
          if (answered.length > 0) {
            ctx.board.refresh()
            ctx.scheduler.kick()
          }
          return { answered, open: openQuestionViews(input.slug) }
        },
        (result) => ({ detail: { answered: result.answered } }),
      ),
    }),

    dismissQuestions: mutation({
      input: DismissQuestionsInput,
      output: DismissQuestionsResult,
      handler: async ({ input }) => {
        const now = Date.now()
        const dismissed: string[] = []
        for (const id of input.ids) {
          const q = ctx.storage.getThreadQuestion(id)
          if (!q || q.thread_slug !== input.slug || q.state !== "open") continue
          // A DANGER-TAGGED QUESTION CANNOT BE DISMISSED, and the refusal lives here rather than only in
          // the card: a generic close icon is not consent for something irreversible, and declining is a
          // real option INSIDE the question. Skipped rather than thrown — the card does not offer the x
          // on one of these, so reaching this line at all means something other than the card called.
          if (parseQuestionSpec(q.spec)?.danger) continue
          if (ctx.storage.dismissThreadQuestion(id, now)) dismissed.push(id)
        }
        // NO WAKE. The human dismissing questions is almost always dismissing several in a row and is
        // sitting right there, so a wake per x would be a turn per click. The worker is told in the next
        // message that reaches it: the scheduler's answer wake (questionAnswerMessage), or the human's own
        // next send from the prompt box (pendingDismissals in followUp).
        if (dismissed.length > 0) ctx.board.refresh()
        return { dismissed, open: openQuestionViews(input.slug) }
      },
    }),

    // ---- `signoff`: the sign-off file, and the end of the turn (sign-off-save.ts) ---------------
    saveSignOff: mutation({
      input: SaveSignOffInput,
      output: SaveSignOffResult,
      handler: async ({ input }) => {
        const result = saveSignOff(signOffDeps, input)
        ctx.board.refresh()
        ctx.transcriptChange.emit([input.slug])
        return result
      },
    }),
    // What one saved version changed, for its row in the opened chat.
    signOffVersion: query({
      input: SignOffVersionInput,
      output: SignOffVersionResult,
      handler: async ({ input }) => {
        const after = ctx.storage.signOffVersion(input.slug, input.rev)
        if (!after) throw new Error("This version of the sign-off is no longer stored")
        return { before: ctx.storage.signOffVersion(input.slug, input.rev - 1)?.text ?? "", after: after.text }
      },
    }),

    // ---- `done`: the completion verb, and the one call frizz can REFUSE --------------------------
    markOwnDone: mutation({
      input: MarkOwnDoneInput,
      output: MarkOwnDoneResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new RpcRefusal(`thread ${input.slug} is not registered`)
        refuseOnSignOffFile(input.slug, "send `\"done\": true` with `frizzctl signoff`")
        // THE GATE. A worker must resolve or drop what it REGISTERED before it can claim to be
        // finished: an unanswered question dies with the done card, and a live wait means the thing it
        // was waiting for has not happened yet. Both are refusals a fence could never make — a fence is
        // a sentence in a message, so by the time anything could object the card has already rendered.
        //
        // REGISTRATIONS ONLY, deliberately. A background shell or a sub-agent the worker never
        // registered does not block this: frizz cannot tell a build from a dev server, only the worker
        // can, and the registration IS that judgement. Gating on raw liveness would make `done`
        // unreachable for any thread that left a log tail running.
        // A fence written in the same message as this call must count — catch the registrar up first.
        const { blockingQuestions, blockingWatches, blockingAsks } = doneBlockers(input.slug)
        if (blockingQuestions.length > 0 || blockingWatches.length > 0 || blockingAsks.length > 0) {
          return { done: false, blockingQuestions, blockingWatches, ...(blockingAsks.length ? { blockingAsks } : {}) }
        }
        // `archive` leaves the archive itself to the turn's end (selfArchive). A done without it settles
        // any archive an earlier `done --archive` left pending: the newest call says what was meant.
        ctx.storage.markThreadDone(input.slug, input.body, Date.now(), input.archive === true)
        if (input.archive) watchSelfArchive(input.slug)
        else selfArchiveSlugs.delete(input.slug)
        ctx.board.refresh()
        return { done: true, blockingQuestions: [], blockingWatches: [] }
      },
    }),

    listOwnPrWatches: mutation({
      input: ListOwnPrWatchesInput,
      output: OwnPrWatchesResult,
      handler: async ({ input }) => ({ watches: armedPrWatchViews(input.slug) }),
    }),

    // The SUPERSEDED worker procedures, aliased onto the row above — see SetOwnThreadStopHookInput for
    // why they cannot simply be deleted. A worker's MCP server outlives every server restart, so these
    // three names are still arriving from sessions dispatched before the merge; without them those
    // workers get a bare 404 from the one tool that keeps a long effort moving.
    //
    // `setOwnThreadStopHook` owned the ON-REST trigger.
    setOwnThreadStopHook: mutation({
      input: SetOwnThreadStopHookInput,
      handler: async ({ input }) => {
        applyLegacyWorkerTrigger(input.slug, "rest", { prompt: input.prompt, enabled: input.enabled })
      },
    }),

    // `setOwnThreadHeartbeat` owned the ON-SCHEDULE trigger, and `setThreadHeartbeat` is the older build's
    // name for the same call — it omitted `enabled` entirely, so a non-null prompt IS the arming.
    setOwnThreadHeartbeat: mutation({
      input: SetOwnThreadHeartbeatInput,
      handler: async ({ input }) => {
        applyLegacyWorkerTrigger(input.slug, "schedule", {
          prompt: input.prompt,
          enabled: input.enabled ?? input.prompt !== null,
          intervalSeconds: input.intervalSeconds,
        })
      },
    }),
    setThreadHeartbeat: mutation({
      input: SetOwnThreadHeartbeatInput,
      handler: async ({ input }) => {
        applyLegacyWorkerTrigger(input.slug, "schedule", {
          prompt: input.prompt,
          enabled: input.enabled ?? input.prompt !== null,
          intervalSeconds: input.intervalSeconds,
        })
      },
    }),

    // One box on the human's to-do list. It sends nothing: the worker hears about it with the next send.
    setHumanTodo: mutation({
      input: SetHumanTodoInput,
      handler: async ({ input }) => {
        if (!ctx.storage.getSession(input.slug)) throw new Error("This thread no longer exists")
        ctx.storage.setHumanTodo(input.slug, input.id, input.done, Date.now())
        ctx.board.refresh()
      },
    }),

    // "UNTIL ACTIVITY", the snooze with no date, from every place that offers it: the snooze menus, the resting
    // card's Snooze, the phone's bar and the Mark as done dialog. The thread goes to the top of Snoozed, the
    // human's to-do list, and stays until they come back to it or something new needs them (thread-snooze.ts).
    // Offered on any rested thread, a crashed or stopped one included, whether or not anything could wake it.
    // THE HUMAN'S ALONE: the pages call this, and an agent's `--until-activity` takes snoozeUntilActivity with
    // `byAgent` instead (controlThread).
    //
    // The name is from 2026-08, when only the resting card offered it. It stays, because an open tab keeps the
    // bundle it loaded across a server update and calls the procedure by it.
    snoozeAwaitingBackground: mutation({
      input: z.object({ slug: ThreadSlug, sessionId: z.string().min(1) }).strict(),
      handler: async ({ input }) => snoozeUntilActivity(input.slug, input.sessionId, false),
    }),

    // Dismiss/forget: the HARD-DELETE verb for a stalled/exited phantom the user wants GONE, not merely
    // shelved (Archive = state='archived', still listed in Inactive). Removes the registry row AND
    // tombstones its transcript id so a log-dir rescan / foreign-discovery can never resurrect it, then
    // drops the tailer's in-memory state. GATED on a NOT-live row: only a thread whose derived runtime is
    // "exited" (a dead worker, or a boot-failure "Stalled" session degradeIfNoTranscript flags) can be
    // forgotten — a genuinely-live session (running / turn-idle / perm-prompt) is refused so it can't be
    // yanked out from under itself. Idempotent: an already-forgotten slug no-ops.
    forgetThread: mutation({
      input: SlugInput,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) {
          if (ctx.storage.getAdoptionClaim(input.slug)) {
            throw new Error("An adoption attempt is in progress; nothing was dismissed")
          }
          return // already gone — idempotent
        }
        const t = (await ctx.board.snapshot()).threads.find((x) => x.id === input.slug)
        if (t && t.runtime !== "exited") {
          throw new Error("only a stalled or exited session can be dismissed — archive a live one instead")
        }
        await stopAndForgetRegisteredRuntime(ctx.storage, row, cachedLivenessTerminator, ctx.codexAppServer, ctx.claudeBroker, acpTransportTerminator(ctx), ctx.opencodeBridge)
        ctx.tailer.forget(input.slug)
        ctx.board.refresh() // storage-only change — the removed row fans out as a delete delta on SSE
      },
    }),

    // Route a link clicked inside the chromeless Chrome --app window to the OS default browser.
    // Without this, http(s) links open within our dedicated user-data-dir profile — the
    // "anonymous Chrome window" the user reported. Validation lives in open-external.ts, which
    // rejects any non-http(s) scheme and spawns `open`/`xdg-open` with an args array (no shell).
    openExternal: mutation({
      input: z.object({ url: z.string() }),
      handler: async ({ input }) => {
        // Awaited so a dead opener (no `xdg-open` on Windows, an editor that is not installed) is
        // the caller's error instead of a swallowed log line (Windows audit 2026-09-11).
        const result = await openExternalUrl(input.url)
        if (!result.opened) throw new Error(result.error)
      },
    }),

    // A local file can be opened only after its canonical real path is contained by the openable roots
    // (home-and-below + temp + project). The HTTP layer already rejects non-local/mismatched origins;
    // this gate means the endpoint never becomes arbitrary remote-origin or whole-filesystem access.
    // `with` and `app` are the reader's Open menu: the OS default, the file manager, or one of the apps
    // `localFileApps` offers. Each overrides the `localFileOpener` preference for that one open.
    openLocalFile: mutation({
      input: z.object({
        path: z.string(),
        image: z.boolean().optional(),
        with: z.enum(["system", "reveal"]).optional(),
        app: z.string().max(4096).optional(),
      }).strict(),
      output: z.object({ action: z.enum(["opened", "copy"]), path: z.string(), revealed: z.boolean().optional() }),
      handler: async ({ input }) => {
        const origin = currentRequestOrigin()
        if (origin.via === "public" || origin.via === "network") {
          throw new RpcRefusal("Opening local files runs only on the computer running Frizz.")
        }
        return openLocalFile(
          input.path,
          ctx.getSettings().localFileOpener ?? "system",
          openRoots(),
          { forceSystem: input.image === true || input.with === "system", reveal: input.with === "reveal", app: input.app },
        )
      },
    }),

    // The apps the OS says can open a file, for the reader's Open menu, under the same gate as opening
    // it. It runs osascript on macOS, so it is a computer-side call like the open itself.
    localFileApps: query({
      input: z.object({ path: z.string().max(4096) }).strict(),
      output: z.object({
        apps: z.array(z.object({ path: z.string(), name: z.string(), icon: z.string().optional() })),
        defaultApp: z.string().nullable(),
        reveal: z.object({ label: z.string(), icon: z.string().optional() }),
      }),
      handler: async ({ input }) => {
        const origin = currentRequestOrigin()
        if (origin.via === "public" || origin.via === "network") {
          throw new RpcRefusal("Listing local opener apps runs only on the computer running Frizz.")
        }
        return localFileApps(input.path, openRoots())
      },
    }),

    // A local Markdown file's source, for the built-in reader. Same openable-root gate as openLocalFile
    // — the click that reaches here already had to pass it — plus an extension check on BOTH the
    // requested and the canonical path, so this route reads Markdown or nothing. It is the only local
    // gate whose bytes enter the page, which is exactly what a reader is: a link the user clicked,
    // rendered here instead of thrown at the desktop opener.
    localMarkdown: query({
      input: z.object({ path: z.string().max(4096) }).strict(),
      output: z.object({ path: z.string(), markdown: z.string(), truncated: z.boolean() }),
      handler: async ({ input }) => readLocalMarkdown(input.path, openRoots()),
    }),

    // A file's SOURCE, for the fullscreen page's file viewer. The SAME openable roots as the Markdown
    // reader — see readLocalTextFile for why the project-directory-only gate this replaced refused 41%
    // of the rail's own rows (a worker's checkout is very often a worktree outside the project dir).
    localFile: query({
      input: z.object({ path: z.string().max(4096) }).strict(),
      output: z.object({ path: z.string(), text: z.string(), truncated: z.boolean(), binary: z.boolean(), modifiedAt: z.number() }),
      handler: async ({ input }) => readLocalTextFile(input.path, openRoots()),
    }),

    // Batch-classify path REFERENCES (as they appear in inline code) → their canonical openable path, or
    // null when a candidate doesn't resolve to a real file under the openable roots. The client renders
    // resolved ones as clickable inline code (opened via openLocalFile). Pure read: it only realpath-
    // resolves + stats within the gate, never opening a file nor revealing existence outside it.
    resolveLocalPaths: query({
      input: z.object({ paths: z.array(z.string().max(1024)).max(128) }).strict(),
      output: z.object({ resolved: z.array(z.object({ input: z.string(), path: z.string().nullable() })) }),
      handler: async ({ input }) => {
        const memo = new Map<string, string | null>()
        // A confined reader learns about the files it could open, and no others (remote-reads.ts).
        const confined = accessOf(currentRequestOrigin()) === "read-and-answer"
        const dirs = confined ? remoteProjectDirs(ctx.project.dir) : []
        const roots = openRoots()
        const resolved = input.paths.map((raw) => {
          if (!memo.has(raw)) {
            const path = resolveOpenableFile(raw, ctx.project.dir, roots)
            if (!path) {
              memo.set(raw, null)
            } else if (!confined) {
              memo.set(raw, path)
            } else {
              // Check BOTH the pre-realpath expanded path (so symlinks named `.env` are refused) and the canonical target.
              const trimmed = raw.trim().replace(/:\d+(?::\d+)?$/, "")
              const expanded = trimmed === "~" ? homedir()
                : /^~[\/\\]/.test(trimmed) ? join(homedir(), trimmed.slice(2))
                  : isAbsolute(trimmed) ? trimmed
                    : resolve(ctx.project.dir, trimmed)
              memo.set(raw, remoteReadablePath(expanded, dirs) && remoteReadablePath(path, dirs) ? path : null)
            }
          }
          return { input: raw, path: memo.get(raw) ?? null }
        })
        return { resolved }
      },
    }),

    markComplete: mutation({
      input: SlugInput,
      handler: async ({ input }) => {
        assertLegacyMutationAllowed(input.slug)
        await runThreadUpdate(ctx.project.dir, input.slug, ["--status", "done"])
        ctx.storage.markRead(input.slug)
        void ctx.board.rebuild().catch(() => {}) // .frizz changed; respond now, snapshot lands via SSE (watcher also fires)
      },
    }),

    // Assign ANY status (the "Mark as <status>" split button): the exact frizz status the human picks.
    // Dismissing also ends the live agent session (same side-effect the Dismiss verb carries).
    setThreadStatus: mutation({
      input: z.object({ slug: ThreadSlug, status: z.enum(["active", "planning", "planned", "needs-human", "blocked", "done", "dismissed"]) }).strict(),
      handler: async ({ input }) => {
        assertLegacyMutationAllowed(input.slug)
        if (input.status === "dismissed") {
          const stopped = await stopRuntimeBySlug(ctx.storage, input.slug, cachedLivenessTerminator, ctx.codexAppServer, ctx.claudeBroker, acpTransportTerminator(ctx), ctx.opencodeBridge)
          if (stopped.row && !ctx.storage.setExitedIfCurrent(
            stopped.row.slug,
            stopped.row.session_id,
            stopped.row.runtime_generation ?? 0,
            true,
          )) {
            throw new Error("This thread resumed or was replaced while it was being stopped; the new worker was preserved")
          }
        }
        await runThreadUpdate(ctx.project.dir, input.slug, ["--status", input.status])
        if (input.status === "done" || input.status === "dismissed") ctx.storage.markRead(input.slug)
        void ctx.board.rebuild().catch(() => {}) // .frizz changed; respond now, snapshot lands via SSE (watcher also fires)
      },
    }),

    // One-click recovery for a malformed thread file: PREPEND minimal frontmatter to a thread .md that
    // has none (see repair.ts for the guards + why it's deliberately conservative), then rebuild the
    // board so the healed thread appears in the queue/status system. Repairs the missing-frontmatter
    // case ONLY — the write hook already blocks compliant workers; this catches the stragglers.
    repairThread: mutation({
      input: z.object({ file: z.string() }),
      output: z.object({ slug: ThreadSlug }),
      handler: async ({ input }) => {
        const candidate = input.file.match(/^([a-z0-9][a-z0-9-]*)\.md$/)?.[1]
        if (candidate) assertLegacyMutationAllowed(candidate)
        const { slug } = repairThreadFile(frizzDir, input.file)
        void ctx.board.rebuild().catch(() => {}) // .frizz changed; respond now, fresh snapshot fans out on SSE (watcher also fires)
        return { slug }
      },
    }),

    dismissThread: mutation({
      input: SlugInput,
      handler: async ({ input }) => {
        assertLegacyMutationAllowed(input.slug)
        await runThreadUpdate(ctx.project.dir, input.slug, ["--status", "dismissed"])
        void ctx.board.rebuild().catch(() => {}) // .frizz changed; respond now, snapshot lands via SSE (watcher also fires)
      },
    }),

    // Persist a HUMAN display title in Frizz's session registry. This deliberately does not inject a
    // backend slash command: Codex and Claude expose different rename behavior, the process need not
    // be idle/live, and transcript ai-title records must never be allowed to replace explicit intent.
    renameThread: mutation({
      input: RenameThreadInput,
      handler: async ({ input }) => {
        if (!ctx.storage.getSession(input.slug)) throw new Error(`thread ${input.slug} is not editable`)
        ctx.storage.setTitle(input.slug, input.title)
        syncOpencodeTitle(input.slug, input.title)
        ctx.board.refresh() // storage-only overlay; publishes an immediate board delta to every client
      },
    }),

    // The WORKER naming its own thread, from `frizzctl title`. Same row `renameThread` writes;
    // different caller, and therefore a weaker claim: this name is machine-authored, so it does NOT
    // lock, and a human rename outranks it both before and after.
    //
    // Unguarded on session/generation ON PURPOSE, exactly as `setOwnThreadRecurringPrompt` is: the MCP
    // server knows only the slug frizz stamped into its env, and a model may choose the TEXT but never
    // the thread — there is deliberately no slug parameter it could aim at someone else's row.
    setOwnThreadTitle: mutation({
      input: SetOwnThreadTitleInput,
      output: SetOwnThreadTitleResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new RpcRefusal(`thread ${input.slug} is not registered`)
        // A human who has renamed the thread owns its name. Report that as a REFUSAL rather than a
        // throw: the worker did nothing wrong, and an error is the one answer it would retry.
        const lockedByHuman = sessionTitleLocked(row)
        const accepted = lockedByHuman ? false : ctx.storage.setAgentTitle(input.slug, input.title)
        if (accepted) ctx.board.refresh()
        return {
          accepted,
          title: accepted ? input.title : (ctx.storage.getSession(input.slug)?.title?.trim() || input.slug),
          lockedByHuman,
        }
      },
    }),

    // Ask the provider to name this thread — the "Rename with Claude" verb in the drawer header.
    //
    // This used to type `/rename` into the session's terminal and scrape the result back out. It now
    // goes through the broker's typed control channel to the SDK's own `generateSessionTitle`, which is
    // the same call the daemon already makes to seed a title on the first message. The scraping path was
    // not merely legacy: it threw on every broker-backed thread, i.e. on every thread dispatched since
    // the broker cutover, so this verb was dead in the UI until now.
    aiRenameThread: mutation({
      input: AiRenameThreadInput,
      output: AiRenameThreadResult,
      handler: async ({ input }) => {
        const row = ctx.storage.getSession(input.slug)
        if (!row) throw new Error(`thread ${input.slug} is not editable`)
        const bridge = ctx.claudeBroker
        if (!bridge || row.claude_runtime !== "broker") {
          throw new Error("Only a running broker-backed Claude thread can be renamed by the provider")
        }
        // What to name it FROM: the thread's own opening request, which is what the daemon seeds from.
        // The live tail would name the session after whatever was said most recently, which for a long
        // thread is a side conversation rather than the work — until 2026-08-24 this read the tail's
        // `lastAssistant` (a ~200-char preview of the NEWEST reply), which is how issue #22's titles
        // came out naming "the very last agent action". `displayText` is the opening prompt with
        // frizz's dispatch envelope peeled off, so the titler summarizes the operator's task rather
        // than boilerplate shared by every dispatched thread.
        //
        // Read off the HEAD of the transcript (readClaudeTranscriptOpening). Until 2026-11-10 this took
        // the first `user` message of `readTranscript`, which is the latest WINDOW: on a thread longer
        // than its window that is a message from the middle of the conversation, often a Frizz wake, so
        // a long thread was still named after a side conversation. It also folded the whole file inline
        // to find it, and read the pinned session id where every other reader follows `transcript_id`.
        const opening = readClaudeTranscriptOpening(ctx.project, row.transcript_id ?? row.session_id)
        const description =
          opening?.displayText?.trim() || opening?.text?.trim() || row.title?.trim() || input.slug
        const title = await bridge.renameSession({ threadSlug: input.slug, sessionId: row.session_id, description })
        if (!title?.trim()) throw new Error("Claude did not return a title for this thread")
        ctx.storage.setTitle(input.slug, title.trim())
        syncOpencodeTitle(input.slug, title.trim())
        ctx.board.refresh()
        return { title: title.trim() }
      },
    }),

    killAgent: mutation({
      input: SlugInput,
      handler: async ({ input }) => {
        // Termination goes through stopRuntimeBySlug's seam, so an app-server Codex thread is stopped
        // with turn/interrupt rather than a kill aimed at a registered runtime it never had. A stop that
        // could not be delivered throws out of here BEFORE setExitedIfCurrent, so the row is never
        // marked exited on the strength of a termination that did not happen.
        const stopped = await stopRuntimeBySlug(ctx.storage, input.slug, cachedLivenessTerminator, ctx.codexAppServer, ctx.claudeBroker, acpTransportTerminator(ctx), ctx.opencodeBridge)
        if (stopped.row && !ctx.storage.setExitedIfCurrent(
          stopped.row.slug,
          stopped.row.session_id,
          stopped.row.runtime_generation ?? 0,
          true,
        )) {
          throw new Error("This thread resumed or was replaced while it was being stopped; the new worker was preserved")
        }
        ctx.board.refresh() // storage-only change — overlay is enough
        // An ACP turn stopped here may have had messages waiting behind it: they go out on a new agent.
        if (backendUsesAcpTransport(stopped.row?.backend)) void releaseHeldFollowUps(input.slug)
      },
    }),

    // The selectable Codex models + PER-MODEL effort options, read fresh (short TTL) from the
    // authoritative ~/.codex/models_cache.json so the picker tracks codex's own catalog instead of a
    // hand-maintained list. Degrades to a minimal fallback (never throws) when the cache is absent.
    codexModels: query({
      output: z.array(CodexModel),
      handler: () => currentCodexModels(ctx),
    }),

    // Frizz's release notes, from its GitHub releases (changelog.ts). Machine-wide: every project's router
    // answers from the one cache. `want` is a server version the caller needs (the update on offer, the
    // release the update toast opens), so its notes do not wait out the hour the cache is fresh for; the
    // reader throttles it, and nothing here skips that. `bodies: false` leaves the notes out and keeps the
    // summaries: the update popover quotes two lines, and the full history is hundreds of KB.
    changelog: query({
      input: z.object({ want: z.string().max(64).optional(), bodies: z.boolean().optional() }).optional(),
      output: ChangelogResult,
      handler: async ({ input }) => {
        const result = await sharedChangelogReader().read({ want: input?.want })
        return input?.bodies === false ? { ...result, entries: result.entries.map((entry) => ({ ...entry, body: "" })) } : result
      },
    }),

    // The Claude aliases with the EDITION the pinned runtime resolves each to ("Opus 5.5"), asked of the
    // runtime itself once per server life; the bare family words while it answers (claude-models.ts).
    claudeModels: query({
      output: z.array(ClaudeModel),
      handler: async () => readClaudeModels({ claudeBin: ctx.claudeBin, cwd: ctx.project.dir, log: (message) => frizzLog.warn("server", message) }),
    }),

    // The ACP agents Frizz knows how to launch, with `available` for the ones on this machine's PATH.
    // The composer lists the available ones as `acp:<id>` models (plans/acp-backend.md, decision 9).
    // What each runtime that waited for its first thread is doing while it comes down (runtime-deferral.ts).
    // The composer polls this for as long as a dispatch call is out, and draws it in its toast.
    runtimeDownloads: query({
      output: z.object({ claude: z.string().optional(), codex: z.string().optional(), opencode: z.string().optional(), antigravity: z.string().optional() }),
      handler: async () => runtimeDownloads(),
    }),
    // The same downloads for the status row's chip, once the board opened without them ("Open Frizz
    // now" on the restart screen). The chip asks once as the board loads and then only while one is out.
    runtimeDownloadChips: query({
      output: z.array(z.object({
        backend: z.enum(["claude", "codex"]),
        name: z.string(),
        state: z.enum(["live", "stalled"]),
        fraction: z.number().optional(),
        reading: z.string(),
        detail: z.string(),
      })),
      handler: async () => runtimeDownloadChips(runtimeDownloadStates()),
    }),
    acpAgents: query({
      output: z.array(AcpAgent),
      handler: async () => {
        const native: Awaited<ReturnType<typeof opencodeNativeAvailable>> = await opencodeNativeAvailable().catch(() => ({ available: false }))
        return listAcpAgents(ctx.getSettings().acpAgents).map((a) => {
          // With no OpenCode of the person's own, the one Frizz fetches on the first thread makes it
          // available all the same (backend/opencode-service.ts), and a hint names that copy's path.
          const provisioned = a.id === "opencode" && a.bin === undefined && native.available && native.provisioned === true
          return {
            id: a.id, label: a.label, command: provisioned ? opencodeCommandHint() : a.command, available: a.bin !== undefined || provisioned,
            ...(provisioned ? { provisioned: true } : {}),
            ...(a.homepage ? { homepage: a.homepage } : {}),
            // OpenCode at or above the minimum runs natively, as does Frizz's own copy. Below it, with no
            // copy Frizz can fetch for this platform, it stays an ACP agent here.
            ...(a.id === "opencode" && native.available ? { native: true } : {}),
          }
        })
      },
    }),
    // OpenCode's model list, from its running service. A separate query for the same reason as the one
    // below, and more so: answering it starts the service, so only a picker showing OpenCode asks.
    opencodeModels: query({
      input: z.object({}).strict().optional(),
      output: OpencodeModels,
      handler: async () => ctx.opencodeBridge
        ? ctx.opencodeBridge.models(ctx.project.dir)
        : { available: false, models: [], error: "The OpenCode bridge is unavailable" },
    }),
    // Antigravity's models, each with the thinking levels it takes, read from a throwaway `agy acp`
    // session (cached in the bridge). A separate query for the same reason: answering it starts the CLI,
    // so only a picker showing Antigravity asks.
    antigravityModels: query({
      input: AntigravityModelsInput.optional(),
      output: AntigravityModels,
      handler: async ({ input }) => {
        if (!ctx.antigravityBridge) return { available: false, models: [], error: "The Antigravity bridge is unavailable" }
        if (input?.installedOnly) return { available: ctx.antigravityBridge.available(), command: ctx.antigravityBridge.command(), models: [] }
        return ctx.antigravityBridge.models(ctx.project.dir, { refresh: input?.refresh === true })
      },
    }),
    // The accounts a new Claude thread may be started on (account-helper.ts): none, and so no control for
    // them, unless the operator turned the choice on.
    threadAccounts: query({
      output: ThreadAccounts,
      handler: async () => {
        const list = await ctx.accountHelper?.threadAccounts?.()
        return list ? { list } : {}
      },
    }),
    // What the Antigravity account has left, from `agy`'s own `/usage` report (held in the bridge). Not in
    // `quota`, which every gauge polls: reading this starts the CLI, so only a gauge standing on an
    // Antigravity model asks.
    antigravityQuota: query({
      input: AntigravityQuotaInput.optional(),
      output: ProviderQuota,
      handler: async ({ input }) => {
        if (!ctx.antigravityBridge) return { status: "unavailable" as const, windows: [], detail: "The Antigravity bridge is unavailable" }
        const [quota, helperAccounts] = await Promise.all([
          ctx.antigravityBridge.quota(ctx.project.dir, { force: input?.force === true }),
          ctx.accountHelper?.accounts("antigravity"),
        ])
        // The usage report has model families, whereas the helper may report just one.
        return helperAccounts?.accounts.length ? { ...quota, helperAccounts } : quota
      },
    }),
    // What OpenCode spent today, from its own `opencode stats` ledger (held a minute in the reader). Asked
    // only by a usage card that shows OpenCode, because the user ran a thread on it or picked it.
    opencodeUsage: query({
      input: z.object({ force: z.boolean().optional() }).strict().optional(),
      output: OpencodeUsage,
      handler: async ({ input }) => sharedOpencodeUsageReader().usage({ force: input?.force === true }),
    }),
    // The models one ACP agent advertises — read by opening a throwaway session in the project dir
    // (cached in the bridge), so it is a separate query the composer asks only once a model picker
    // needs it, never on every board load.
    acpAgentModels: query({
      input: AcpAgentModelsInput,
      output: AcpAgentModels,
      handler: async ({ input }) => ctx.acpBridge
        ? ctx.acpBridge.agentModels(input.agentId, ctx.project.dir, { refresh: input.refresh === true })
        : { agentId: input.agentId, models: [], error: "The ACP bridge is unavailable", probedAt: new Date().toISOString() },
    }),

    // Provider subscription quota (5h + weekly rate-limit windows) for the sidebar status bar. Codex
    // reads live from the app-server's `account/rateLimits/read`, falling back to the rollout JSONL
    // frizz already tails; Claude reads the OAuth usage endpoint with the machine's own credential
    // (claude-quota.ts — which also says when, and how rarely, it may start Claude Code instead).
    // Never throws — degrades to per-provider "unavailable".
    quota: query({
      input: z.object({ force: z.union([z.boolean(), z.enum(["claude", "codex"])]).optional() }).strict().optional(),
      output: QuotaSnapshot,
      handler: async ({ input }) => withHelperAccounts(await readQuota({ claudeBin: ctx.claudeBin, codexBin: ctx.codexBin, force: input?.force }), ctx.accountHelper),
    }),

    // "Use this account" on the usage card: the account helper makes the account the human picked active, and
    // every thread the old one stopped continues on it. The one thing about an account the human cannot ask
    // an agent for: with the account in use refused, no agent runs.
    useAccount: mutation({
      input: UseAccountInput,
      output: UseAccountResult,
      handler: async ({ input }) => ctx.accountHelper
        ? ctx.accountHelper.use(input.provider, input.id)
        : { outcome: "none" as const, reason: "No account helper is set up" },
    }),

    // This machine's disk, uptime, processor, memory and battery, for Settings' readings of it on the phone and the
    // desktop. Asked only while Settings is open.
    machineStatus: query({
      input: z.object({}).strict().optional(),
      output: MachineStatus,
      handler: () => readMachineStatus(),
    }),

    // Per-provider LOCAL credential presence for the new-thread dispatch gate. Distinct from `quota`
    // (whose "unavailable" is overloaded with transient endpoint failures): this reports only whether a
    // credential exists, so a dispatch can be blocked on a genuine "signed-out" without false-blocking
    // on a network blip. Never throws — degrades to per-provider "unknown", on which the gate fails open.
    // `fresh` is a person saying "I've signed in, look again": it re-asks the Claude CLI at once
    // instead of serving the verdict readAuthSnapshot remembers between polls.
    authStatus: query({
      input: z.object({ fresh: z.boolean().optional() }).strict().optional(),
      output: AuthSnapshot,
      handler: async ({ input }) => readAuthSnapshot({ claudeBin: ctx.claudeBin, fresh: input?.fresh }),
    }),

    // Typed provider account action behind the `/logout` alias + confirm dialog (claude-auth plan).
    // Refuses to race a live turn for that provider (account state is process-global), then runs the
    // exact provider CLI argv without a shell and reports the post-attempt credential state.
    accountLogout: mutation({
      input: AccountLogoutInput,
      output: AccountLogoutResult,
      handler: async ({ input }) => {
        const snapshot = await ctx.board.snapshot()
        return runProviderLogout({
          backend: input.backend,
          claudeBin: ctx.claudeBin,
          codexBin: ctx.codexBin,
          liveThreads: liveThreadsForBackend(snapshot.threads, input.backend),
        })
      },
    }),

    // The sign-in card's own login (backend/account-login.ts): the provider's sign-in over pipes, one
    // per provider for the whole server, so every project's route reaches the same attempt. Start
    // returns the running attempt when there is one, so a second tab joins it.
    accountLoginStart: mutation({
      input: AccountLoginStartInput,
      output: AccountLoginStatus,
      handler: async ({ input }) => accountLogins.start(input.backend, { claudeBin: ctx.claudeBin, codexBin: ctx.codexBin }, { deviceCode: input.deviceCode === true }),
    }),

    accountLoginStatus: query({
      input: AccountLoginAttemptInput,
      output: AccountLoginStatus.nullable(),
      handler: async ({ input }) => accountLogins.status(input.attemptId),
    }),

    // What the person pasted: the code Claude's sign-in page shows.
    accountLoginSubmit: mutation({
      input: AccountLoginSubmitInput,
      output: AccountLoginSubmitResult,
      handler: async ({ input }) => accountLogins.submit(input.attemptId, input.value),
    }),

    accountLoginCancel: mutation({
      input: AccountLoginAttemptInput,
      output: z.object({}),
      handler: async ({ input }) => {
        accountLogins.cancel(input.attemptId)
        return {}
      },
    }),

    /**
     * Every project this machine knows about, most recently opened first.
     *
     * Machine-scoped, so which project's app answers it does not matter — the registry is one file
     * and the grid is the same grid from every board.
     */
    projectsList: query({
      output: z.array(ProjectCard),
      handler: async () => projectCards(),
    }),

    // The new-thread box's draft, held for every device (shared-drafts.ts). Machine-wide, so any project's
    // route answers for all of them.
    sharedDrafts: query({
      output: z.array(SharedDraft),
      handler: async () => sharedDrafts.list(),
    }),
    setSharedDraft: mutation({
      input: SetSharedDraftInput,
      output: SharedDraft,
      handler: async ({ input }) => sharedDrafts.set(input.key, input.value, input.origin, input.editedAt),
    }),

    /**
     * Each project's queue size and Active-band size, keyed by project id — the rail's counts — plus its
     * ask count (`boardAskThread`), the phone's projects list's badge and a part of the rail's tooltip.
     *
     * The rail draws one yellow badge per project whose number is `queued`, and names `running` beside
     * it in the square's tooltip (issue #41: which projects still have work in flight). `running` is
     * `activeBandThread` — the rows the sidebar draws below the rule — so the rail and the sidebar
     * beside it count with one rule.
     *
     * MACHINE-WIDE, answered from the boards this process has OPEN. A queue count is a board fact:
     * `needsYou` is derived from the tailer's live view of each session, so a project with no board
     * here has no honest count, and it is left out rather than guessed at. Absent ⇒ no badge; the
     * project the operator is looking at is always present, and the client draws THAT one from its own
     * live board anyway.
     *
     * Every registered project IS opened, so absent is the exception rather than the rule: the server
     * primes the ones the operator has not visited within about a second of boot (tenant-prime.ts), which is
     * what stopped the badges from appearing only after you clicked into each square. What stays absent
     * is a project another live Frizz is serving, one whose directory is gone, and one that would not
     * open — plus every project for the first seconds of a boot, before the pass reaches it.
     *
     * Kept OFF `projectsList` on purpose: that list is one registry-file read, cheap enough to be the
     * home page with forty projects, and this is a walk over live boards. The cached snapshot makes
     * it cheap too — but cheap-and-polled is a different budget from cheap-and-once.
     */
    projectsRailCounts: query({
      output: z.record(z.string(), ProjectRailCounts),
      handler: async () => {
        const counts: Record<string, ProjectRailCounts> = {}
        const open = ctx.activeTenants?.() ?? [{ project: ctx.project, board: ctx.board }]
        for (const { project, board } of open) {
          try {
            const { threads } = await board.snapshot()
            counts[project.id] = {
              queued: threads.filter(boardQueuedThread).length,
              running: threads.filter(activeBandThread).length,
              asks: threads.filter(boardAskThread).length,
            }
          } catch {
            // A board that is stopping mid-walk (its project is being deactivated) is a project with
            // no count this round, not a failed request for every other project.
          }
        }
        return counts
      },
    }),

    /**
     * Pin the rail's order.
     *
     * The whole list of ids, not a (from, to) pair: the client has just laid the squares out and knows
     * exactly what it means, whereas an index pair has to be replayed against whatever the server
     * believes the order is — and those disagree the moment a project is registered mid-drag.
     */
    projectsReorder: mutation({
      input: z.object({ ids: z.array(z.string().min(1)).max(500) }),
      output: z.array(ProjectCard),
      handler: async ({ input }) => {
        reorderProjects(input.ids)
        return projectCards()
      },
    }),

    /**
     * Delete a project — Frizz's record of it, never the folder it names.
     *
     * TWO LEVELS, and the difference is the whole design. The default forgets the registry entry and
     * closes the tenant: the project leaves the grid and the rail, and everything it ever held is
     * still sitting in `~/.frizz/projects/<id>/`, so adding the folder back restores the same board
     * under the same id. `deleteData` is the irreversible one — it stops that project's live workers
     * and removes that directory.
     *
     * WHAT IS NEVER TOUCHED is the project's own directory. Not its files, not its `.frizz/.id`.
     * Frizz is an index over folders somebody else owns, and a "delete" that reached into a working
     * tree would be a different product.
     *
     * THE LAUNCHING PROJECT CAN BE FORGOTTEN, BUT ITS DATA CANNOT BE DELETED. This process publishes
     * exactly one `server.lock` — that project's — and it is the address every worker daemon on the
     * machine resolves the port out of (see AppContext.launchProjectId); the launcher's own lease and
     * sign-in sessions sit beside it. Removing that directory is not one card disappearing; it is
     * every live worker losing the server, so `deleteData` is refused there.
     *
     * Forgetting it was refused too until 2026-10-10, and the operator could not act on the refusal:
     * a `frizz` run from `$HOME` or an unadopted folder was then hosted on the most recently opened
     * project (launcher.ts `resolveLaunchIntent`; Frizz's own folder since 2026-10-11), so "the
     * launching project" was routinely one nobody chose, and "restart from another folder" picked the
     * same one again. Forgetting needs none of what the
     * refusal protects — only the registry entry goes. The tenant itself stays open until the process
     * ends, because it is also the app every unprefixed request is answered by: its card and its URL
     * are gone at once, and its tailer and timers stop with the server rather than with the click.
     *
     * Idempotent: an id the registry has already forgotten reports `removed: false` rather than
     * failing, so a double-click and a stale tab both land softly.
     */
    projectRemove: mutation({
      input: z.object({ id: z.string().min(1), deleteData: z.boolean().optional() }).strict(),
      output: z.object({
        removed: z.boolean(),
        deletedData: z.boolean(),
        /** Live worker daemons this actually killed — 0 unless `deleteData`. Reported, not guessed at. */
        stoppedWorkers: z.number().int().nonnegative(),
      }),
      handler: async ({ input }) => audit(
        "projectRemove",
        // Read BEFORE the removal, which forgets the very entry that names the folder.
        () => ({ project: { id: input.id, dir: findById(input.id)?.path ?? null }, detail: { deleteData: input.deleteData === true } }),
        async () => {
          const entry = findById(input.id)
          if (!entry) return { removed: false, deletedData: false, stoppedWorkers: 0 }
          if (isHomeDirectory(entry.path)) {
            throw new Error("Home is a built-in project and cannot be removed.")
          }
          const deleteData = input.deleteData === true
          if (ctx.launchProjectId === entry.id) {
            // The message deliberately does NOT name the project: the confirmation's title already
            // does, and naming it here reads "Frizz is running from frizz" in this very repository.
            // It names another PROJECT's folder because any other folder is hosted on the most
            // recently opened project, which is this one.
            if (deleteData) {
              throw new Error("Frizz keeps its own running state with this project, so its threads cannot be deleted right now. Remove it and keep its threads, or quit Frizz and start it from inside another project's folder.")
            }
            // No teardown: the tenant is the server's own (see above), and the state dir is kept.
            return { removed: forgetProject(entry.id), deletedData: false, stoppedWorkers: 0 }
          }
          // The resources go FIRST and in one call, because their order matters and the server owns it:
          // a worker is stopped through its own tenant's broker, and `ui.db` is released before the
          // directory holding it is unlinked (see AppContext.teardownProject).
          const { stoppedWorkers } = (await ctx.teardownProject?.(entry.id, { stopWorkers: deleteData, deleteState: deleteData }))
            ?? { closed: false, stoppedWorkers: 0 }
          // The registry entry goes LAST, and deliberately: it is how anything finds this project again,
          // so dropping it first would strand whatever the teardown above missed.
          return { removed: forgetProject(entry.id), deletedData: deleteData, stoppedWorkers }
        },
        (result) => ({ detail: result }),
      ),
    }),

    /**
     * Give a project an icon of the operator's choosing.
     *
     * The bytes land in the project's STATE DIR, never in the repository: a picture chosen for a rail
     * square is Frizz's business, and writing one into someone's working tree would show up in their
     * `git status` for a UI preference they set in another app.
     *
     * Same trust gates as `/attach` — an extension allowlist and a size cap, and the on-disk name is
     * ours rather than the client's. `icon<ext>` is a fixed name, so re-uploading replaces rather than
     * accumulating; the registry's version stamp is what makes the new bytes visible past the cache.
     */
    /**
     * Choose this project's icon from a native dialog ALREADY STANDING IN THE PROJECT.
     *
     * A browser file input cannot be aimed anywhere — the OS picks, and it lands wherever you last
     * were. A project's icon is nearly always inside the project (a logo in the repo, a screenshot of
     * it), so the picker should open where Frizz already knows the project lives. The browser input
     * stays as the fallback for a platform with no native dialog.
     */
    projectIconPick: mutation({
      input: z.object({ id: z.string().min(1) }),
      output: DirectoryPickResult,
      handler: async ({ input }) => {
        const elsewhere = pickerOnAnotherScreen("image")
        if (elsewhere) return elsewhere
        const { startIn, prompt } = iconPicker(input.id)
        const picked = await pickImageFile(startIn, prompt)
        if (picked.kind !== "picked") return picked
        return { kind: "picked" as const, project: setProjectIconFromFile(input.id, picked.path) }
      },
    }),

    /**
     * Build that image picker now: the project's icon menu has opened, and "Choose an icon…" is one
     * move away. The same split as `projectPickWarm` — on macOS the click then only shows a panel that
     * is already built (see directory-picker.ts); everywhere else this answers `false`.
     */
    projectIconPickWarm: mutation({
      input: z.object({ id: z.string().min(1) }),
      output: z.object({ warming: z.boolean() }),
      handler: async ({ input }) => ({
        warming: pickerOnAnotherScreen("image") ? false : warmImagePicker(iconPicker(input.id).startIn),
      }),
    }),

    /**
     * The images the icon picker offers: every one the scan found, not only the one it picked, because
     * a pick that is wrong otherwise leaves only an upload from wherever the right file lives.
     * Built-in Home is never scanned (resolveProjectIcon), so it offers none.
     */
    projectIconChoices: query({
      input: z.object({ id: z.string().min(1) }),
      output: ProjectIconChoices,
      handler: async ({ input }) => {
        const entry = findById(input.id)
        if (!entry) throw new Error("No such project.")
        if (isHomeDirectory(entry.path) || !existsSync(entry.path)) return { choices: [], current: null }
        // Settled first, so `current` names what the square is drawing, not a pick from an older scan.
        const icon = resolveProjectIcon(entry.id, (root) => detectProjectIcon(root)?.path)
        const choices = projectIconChoices(entry.path).map((choice) => ({
          path: relative(entry.path, choice.path),
          reason: choice.reason,
          version: choice.hash,
          bytes: choice.bytes,
        }))
        const current = icon && choices.find((choice) => join(entry.path, choice.path) === icon)
        return { choices, current: current ? current.path : null }
      },
    }),

    /**
     * Wear one of the picker's choices. The first is the scan's own pick, so choosing it hands the icon
     * back to the scan, exactly as clearing does, and an icon added to the project later is still found.
     * Any other is kept by its path, as an upload is kept: no later scan overrides it, and an edit to
     * that file in the repo still shows.
     */
    projectIconUse: mutation({
      input: z.object({ id: z.string().min(1), path: z.string().min(1) }),
      output: ProjectCard,
      handler: async ({ input }) => {
        const entry = findById(input.id)
        if (!entry) throw new Error("No such project.")
        const choices = projectIconChoices(entry.path)
        const index = choices.findIndex((choice) => choice.path === join(entry.path, input.path))
        if (index < 0) throw new Error("That image is no longer in the project.")
        for (const extension of PROJECT_ICON_EXTENSIONS) {
          rmSync(customIconPath(input.id, `.${extension}`), { force: true })
        }
        if (index === 0) {
          clearProjectIcon(input.id)
          resolveProjectIcon(input.id, (root) => detectProjectIcon(root)?.path)
        } else {
          setProjectIcon(input.id, choices[index]!.path)
        }
        const updated = findById(input.id)
        if (!updated) throw new Error("No such project.")
        return projectCard(updated, !existsSync(updated.path))
      },
    }),

    projectIconSet: mutation({
      input: z.object({
        id: z.string().min(1),
        /** The file's name, for its extension only. */
        name: z.string().min(1),
        data: z.string().max(PROJECT_ICON_MAX_BASE64_CHARS),
      }),
      output: ProjectCard,
      handler: async ({ input }) =>
        storeProjectIcon(input.id, input.name, Buffer.from(input.data, "base64")),
    }),

    /**
     * Drop the operator's icon and let the scan decide again.
     *
     * One action, not two: "remove this picture" and "go and look for one" are the same wish, because
     * a project with no icon at all falls back to its monogram either way.
     *
     * The scan runs HERE, and the card carries its answer. Clearing alone left the looking to the
     * square's image request, and the square makes none once its last request failed — so "Look for an
     * icon again" did nothing at all after a miss earlier in the same page (2026-10-11). A fresh
     * `iconVersion` is also a fresh URL, which no earlier failure or browser cache entry answers for.
     */
    projectIconClear: mutation({
      input: z.object({ id: z.string().min(1) }),
      output: ProjectCard,
      handler: async ({ input }) => {
        for (const extension of PROJECT_ICON_EXTENSIONS) {
          rmSync(customIconPath(input.id, `.${extension}`), { force: true })
        }
        if (!clearProjectIcon(input.id)) throw new Error("No such project.")
        resolveProjectIcon(input.id, (root) => detectProjectIcon(root)?.path)
        const updated = findById(input.id)
        if (!updated) throw new Error("No such project.")
        return projectCard(updated, !existsSync(updated.path))
      },
    }),

    /**
     * Rename a project — the name Frizz shows and the URL it answers on, and, only when asked, the
     * folder itself.
     *
     * The name is the registry's display override, cleared again when it matches the folder so the
     * card keeps following a later `mv`. The slug follows the name on purpose: a rename is the one
     * time an operator has said what this project is called, and `deriveSlug`'s never-re-derive rule
     * exists to protect bookmarks from SILENT changes, not from this one. A taken or reserved slug is
     * refused with the registry's own message, and nothing is written.
     *
     * `renameDirectory` is opt-in and the dialog only offers it when the folder is already named after
     * the project (maintainer 2026-09-18).
     * It moves the folder to a sibling of the same name and re-registers the id there, then closes
     * the tenant and reopens it at the new path — a context built on the old one would spawn every
     * worker into a directory that no longer exists. The launching project is refused: this process
     * is standing in it, and its context is pinned to the old path.
     *
     * A worker already running does NOT follow the folder. Claude Code holds its working directory as
     * a path and refuses every Bash call once that path is gone, and `CLAUDE_PROJECT_DIR` stays the old
     * path for the life of the session. So the rename leaves a link at the old path and retires each
     * daemon that started there at its next rest, the worker that asked for the rename included; the
     * link comes down once none is left (project-relocation.ts).
     */
    projectRename: mutation({
      input: z.object({
        id: z.string().min(1),
        name: z.string().trim().min(1).max(120),
        renameDirectory: z.boolean().optional(),
      }).strict(),
      output: ProjectCard,
      handler: async ({ input }) => {
        const entry = findById(input.id)
        if (!entry) throw new Error("No such project.")
        const name = input.name.trim()
        let path = entry.path
        if (input.renameDirectory && name !== basename(entry.path)) {
          if (isHomeDirectory(entry.path)) {
            throw new Error("The home directory cannot be renamed.")
          }
          if (ctx.launchProjectId === entry.id) {
            throw new Error("Frizz is running from this project's folder, so the folder cannot be renamed right now. Quit Frizz and start it from inside another project's folder first.")
          }
          const from = entry.path
          path = moveProjectDirectory(entry.id, name).path
          // Live workers do not follow the inode: each one keeps the old path as its working directory
          // and its CLAUDE_PROJECT_DIR. The link keeps their shells running until each is retired at
          // rest and resumes here; the stamp, once the old tenant can start nothing more, marks which
          // daemons are the old folder's (project-relocation.ts).
          const stateDir = projectStateDir(entry.id)
          leaveRelocationLink({ stateDir, from, to: path })
          try {
            await ctx.teardownProject?.(entry.id, {})
          } finally {
            stampRelocation(stateDir)
          }
        }
        const updated = renameProject(entry.id, { name: name === basename(path) ? null : name, slug: name })
        if (!updated) throw new Error("No such project.")
        // Reopened at once rather than on the next request, so its timers, watches and the relocation
        // sweep keep running even when no tab is open on it — every project is open while Frizz runs.
        if (path !== entry.path) void ctx.openProject?.(entry.id).catch(() => {})
        else {
          // Left open, the project's board still names its OLD slug: it reads the slug only when it
          // rebuilds, and nothing on the board changed. A page at the new address then waits for a board
          // naming that address, forever (web routes.tsx useProjectBinding), even across a reload, until
          // the board happens to change. Rebuilding it now pushes the new slug to every page on it.
          const open = (ctx.activeTenants?.() ?? [{ project: ctx.project, board: ctx.board }]).find((t) => t.project.id === entry.id)
          try {
            open?.board.refresh()
          } catch {
            // A board that is stopping (its project is being closed) is rebuilt when it next opens.
          }
        }
        return projectCard(updated, !existsSync(updated.path))
      },
    }),

    /**
     * Open the machine's own folder picker, and add whatever comes back — unless it sits inside another
     * project, when nothing is added and the ask comes back instead (folderInside).
     *
     * The SERVER opens it. That is not a shortcut: the browser's File System Access API deliberately
     * withholds the absolute path, and a project IS a path (see directory-picker.ts). One round trip
     * rather than pick-then-add, because someone who has chosen a folder has already said yes.
     */
    projectPick: mutation({
      input: z.object({}),
      output: ProjectPickResult,
      handler: async () => {
        const elsewhere = pickerOnAnotherScreen("folder")
        if (elsewhere) return elsewhere
        const picked = await pickDirectory()
        // Folders tend to be added several at a time (2026-10-03: three dialogs inside 33 seconds), so
        // the next panel is built while this one's board loads. One that is never asked for dies idle.
        if (picked.kind !== "unavailable") warmDirectoryPicker()
        if (picked.kind !== "picked") return picked
        const inside = folderInside(picked.path)
        if (inside) return inside
        const project = await audit(
          "projectPick",
          { project: { id: null, dir: picked.path }, detail: { path: picked.path } },
          () => addProjectAtPath(picked.path),
          addedProject,
        )
        return { kind: "picked" as const, project }
      },
    }),

    /**
     * Build the folder picker now: the pointer or keyboard focus has reached "Add a project", and the
     * click is a moment away. On macOS a cold panel takes ~0.9s to draw and a built one ~0.09s (see
     * directory-picker.ts); everywhere else nothing is built ahead and this answers `false`.
     */
    projectPickWarm: mutation({
      input: z.object({}),
      output: z.object({ warming: z.boolean() }),
      handler: async () => ({ warming: pickerOnAnotherScreen("folder") ? false : warmDirectoryPicker() }),
    }),

    /**
     * One folder's subfolders, for the add dialog to browse down to a project where no folder picker opens
     * (a phone, a page on another computer). No path is the home folder; `match` narrows a folder too big
     * for one listing. Names only (folder-browse.ts).
     */
    projectFolders: query({
      input: z.object({ path: z.string().optional(), match: z.string().optional() }),
      output: FolderListing,
      handler: async ({ input }) => listFolder(input.path, listProjects(), undefined, input.match),
    }),

    /** The folders the add dialog offers first: where Claude Code and Codex recently ran, and repos beside the projects. */
    projectFolderSuggestions: query({
      output: z.array(FolderRow),
      handler: async () => suggestFolders(listProjects()),
    }),

    /**
     * Register a directory as a project: the add dialog's folder browser, a typed path, and either
     * choice of the ask below.
     *
     * The same authority as running `frizz` in that directory, and strictly less: this registers and
     * resolves an id, it dispatches nothing. A folder inside another project registers nothing and
     * answers with the ask (folderInside), which changed nothing and so is not audited; `exact` is the
     * answer "this folder, not that one", and registers it as it is.
     */
    projectAdd: mutation({
      input: z.object({ path: z.string().min(1), exact: z.boolean().optional() }),
      output: ProjectAddResult,
      handler: async ({ input }) => {
        // `exact` answers the ask with the folder itself, which a Git work tree's folder cannot be: it gets the ask again.
        const inside = folderInside(input.path)
        if (inside && !(input.exact && inside.folder.addable)) return inside
        const project = await audit("projectAdd", { project: { id: null, dir: input.path }, detail: { path: input.path } }, () => addProjectAtPath(input.path), addedProject)
        return { kind: "added" as const, project }
      },
    }),

    /**
     * Find which project owns a thread slug.
     *
     * EVERY URL FROM THE PER-PROJECT ERA IS UNPREFIXED. `localhost:4917/thread/fix-auth/full` used
     * to be unambiguous because the PORT named the project; one server for the machine makes that
     * same path resolve against whichever project happened to launch it, so a bookmark that worked
     * yesterday reports "not found" today. It is not lost — it is one directory over, and this is how
     * the page finds it instead of blaming the operator.
     *
     * Runs only on a miss: one indexed lookup in the unified database, then the registry names the
     * projects it found (2026-08-27 — until then this opened each project's own file read-only).
     */
    threadLocate: query({
      input: z.object({ slug: z.string().min(1) }),
      output: z.array(ThreadLocation),
      handler: async ({ input }) => {
        const owners = new Set(
          ctx.storage.db.prepare<[string], { project_id: string }>(
            "SELECT DISTINCT project_id FROM session WHERE slug = ?",
          ).all(input.slug).map((row) => row.project_id),
        )
        const found: ThreadLocation[] = []
        for (const entry of listProjects()) {
          if (entry.stale || !owners.has(entry.id)) continue
          found.push({ projectSlug: entry.slug, projectName: entry.name ?? entry.slug })
        }
        return found
      },
    }),

    settingsGet: query({
      output: Settings,
      handler: async () => ctx.getSettings(),
    }),

    // Audited, both of them: the settings hold the mode every new thread starts in and what a click on
    // a file link is handed to, for every project on the machine (audit.ts `settingsSet`).
    settingsSet: mutation({
      input: Settings,
      output: Settings,
      handler: ({ input }) => {
        const before = ctx.getSettings()
        return audit("settingsSet", {}, () => ctx.setSettings(input), (saved) => ({ detail: settingsChange(before, saved) }))
      },
    }),

    // Clear the stored settings blob so defaults (incl. the shipped default preamble) apply again.
    settingsReset: mutation({
      input: z.object({}),
      output: Settings,
      handler: () => {
        const before = ctx.getSettings()
        return audit("settingsSet", { detail: { reset: true } }, () => ctx.resetSettings(), (saved) => ({ detail: settingsChange(before, saved) }))
      },
    }),

    dispatchPreferencesGet: query({
      output: DispatchPreferences,
      handler: async () => {
        const prefs = ctx.getDispatchPreferences(readCodexModels(undefined, ctx.codexVersion))
        if (ctx.hasSavedDispatchPreferences()) return prefs
        const settings = ctx.getSettings()
        const auth = await readAuthSnapshot({ claudeBin: ctx.claudeBin })
        return withDefaultAgentProfile(prefs, defaultAgentProfile({
          // A launch prefix may be what supplies a provider's credentials, so its "signed-out" says nothing.
          claude: hasLaunchPrefix(settings, "claude") ? "unknown" : auth.claude,
          codex: hasLaunchPrefix(settings, "codex") ? "unknown" : auth.codex,
          opencodeInstalled: resolveAcpAgent("opencode", settings.acpAgents)?.bin !== undefined,
          opencodeNative: (await opencodeNativeAvailable().catch(() => ({ available: false }))).available,
        }))
      },
    }),

    dispatchPreferenceSet: mutation({
      input: SetDispatchPreferenceInput,
      output: DispatchPreferences,
      handler: async ({ input }) => ctx.setDispatchPreference(input, readCodexModels(undefined, ctx.codexVersion)),
    }),

    // The shipped GitHub batch-dispatch prompt template (single source of truth: server/github.ts).
    // The Settings UI reads it to prefill the editor and to power "reset to default"; an empty/unset
    // githubPrompt setting means the server uses exactly this. One template serves issues AND PRs.
    githubPromptDefaults: query({
      output: z.object({ prompt: z.string() }),
      handler: async () => ({ prompt: DEFAULT_GITHUB_PROMPT }),
    }),

    // ---- GitHub-first batch dispatch ----

    // gh availability: installed (cache-warmed resolveInstalled) + inRepo/nameWithOwner (cache-warmed
    // resolveRepo) + a LIVE authed re-check — whether FRIZZ holds its own GitHub credential (local, no
    // network), so a sign-in reflects on the next query. Signed in, the repo comes from `gh repo view`, so a
    // cached-negative inRepo from an unauthed/racy boot never sticks; neither does a cached-negative
    // installed. Signed out, it comes from the local git remote: the picker's button must still show in a
    // GitHub repo, because clicking it is how someone signs in. Never throws (all probes degrade to false/null).
    githubStatus: query({
      output: GithubStatus,
      handler: async () => {
        const installed = await resolveInstalled()
        if (!installed) return { installed: false, inRepo: false, nameWithOwner: null, authed: false }
        const authed = await ghAuthed()
        const nameWithOwner = authed ? await resolveRepo() : (cachedRepo(await gitRemoteConfig(ctx.project.dir)) ?? await gitGithubRemote(ctx.project.dir))
        return { installed: true, inRepo: nameWithOwner !== null, nameWithOwner, authed }
      },
    }),

    // Frizz's OWN GitHub sign-in (github-credential.ts) — what Settings → GitHub reads and drives.
    // Machine-wide, so not project-scoped: one credential serves every project's watchers and cards.
    githubAccount: query({
      output: GithubAccount,
      handler: async () => githubAccountView(),
    }),
    githubSignInStart: mutation({
      input: z.object({}),
      output: GithubAccount,
      handler: async () => {
        await startGithubSignIn()
        return githubAccountView()
      },
    }),
    githubSignInCancel: mutation({
      input: z.object({}),
      output: GithubAccount,
      handler: async () => {
        cancelGithubSignIn()
        return githubAccountView()
      },
    }),
    githubSignOut: mutation({
      input: z.object({}),
      output: GithubAccount,
      handler: async () => {
        cancelGithubSignIn()
        clearGithubCredential()
        return githubAccountView()
      },
    }),

    // ONE PAGE of the repo's issues or PRs, search-sorted (recency or reactions), plus the totals the
    // picker's pager renders. Empty when this isn't a GitHub repo. resolveRepo warms/uses the cache
    // with a live fallback (so a post-boot sign-in works). A gh error (rate limit / network)
    // propagates → surfaced to the client as a failed query (risk 7), rather than silently reading as
    // "no items".
    githubList: query({
      input: GithubListInput,
      output: GithubListResult,
      handler: async ({ input }) => {
        const repo = await resolveRepo()
        if (!repo) return { items: [], total: 0, page: 1, pageCount: 1 }
        try {
          return await listItems(repo, input.kind, input.sort, input.page, input.perPage)
        } catch (error) {
          // Search refuses a moved repo's old name. When the remote still names the old place, the
          // remote check in resolveRepo saw nothing, so ask gh again, which follows the move, and search
          // once more under the name it gives. The same name back means the refusal was something else:
          // most often a private repo Frizz's GitHub App is not installed on, which the picker names
          // with the page that fixes it rather than a `gh` command line.
          if (!isSearchRefusal(error)) throw error
          const moved = await resolveRepo({ fresh: true })
          if (moved && moved !== repo) return await listItems(moved, input.kind, input.sort, input.page, input.perPage)
          const appInstall = await githubAppInstallGapFor(repo.split("/")[0] ?? repo)
          if (!appInstall) throw error
          return { items: [], total: 0, page: 1, pageCount: 1, appInstall }
        }
      },
    }),

    // Hovercard data for every GitHub reference the client autolinked into the prose on screen —
    // ONE request for a whole page of refs, answered from a process-lifetime cache (see
    // github-hovercard.ts). The client asks as the prose renders, so the hover itself never waits on
    // the network; `refresh` is its revalidation of the handful it is actually pointing at.
    //
    // Never throws: a missing gh, an unauthenticated one, a rate limit and a network stall all come
    // back as `error` with whatever cards the cache already holds, and the anchor stays a plain link.
    githubRefPreview: query({
      input: GithubRefPreviewInput,
      output: GithubRefPreviewResult,
      handler: async ({ input }) => await githubHovercards.preview(input.refs, { refresh: input.refresh }),
    }),

    // Spin up one frizz thread per checked item: hydrate each fresh from gh, template a server-side
    // prompt (single source of truth, unit-tested), then REUSE ctx.dispatcher.dispatch (no new spawn
    // logic). SEQUENTIAL — a burst of 20 concurrent worker spawns would hammer the box (risk 5). A
    // per-item failure is captured in `failed[]` and never aborts the rest of the batch.
    githubDispatchBatch: mutation({
      input: GithubBatchInput,
      output: GithubBatchResult,
      handler: async ({ input }) => {
        validateGithubDispatchProfile(input, readCodexModels(undefined, ctx.codexVersion))
        const repo = await resolveRepo()
        if (!repo) throw new Error("not a GitHub repo")
        // Read the template ONCE per batch: the user's Settings override (githubPrompt) when non-blank,
        // else the exported default (effectiveTemplate decides). One template serves both kinds, so this
        // no longer varies per item — renderGithubPrompt still gets the kind for the lead and the body
        // truncation pointer.
        const template = effectiveTemplate(ctx.getSettings().githubPrompt)
        const dispatched: { number: number; kind: string; slug: string }[] = []
        const failed: { number: number; kind: string; error: string }[] = []
        for (const it of input.items) {
          try {
            // A new thread is named by its first session id (dispatch.ts). The prompt's THREAD tag is
            // written before the dispatch, so the id is minted HERE and handed to it, and the tag equals
            // the slug the thread gets.
            const title = `${it.kind === "issue" ? "Investigate" : "Review"} ${repo}#${it.number}`
            const sessionId = randomUUID()
            const hydrated = it.kind === "issue" ? await hydrateIssue(repo, it.number) : await hydratePr(repo, it.number)
            const prompt = renderGithubPrompt(template, repo, hydrated, sessionId, it.kind)
            const request = githubDispatcherRequest(input, { prompt, title, sessionId })
            // One record per thread the batch starts, so each reads like an ordinary dispatch.
            const res = await audit(
              "githubDispatch",
              { project: thisProject, detail: { repo, kind: it.kind, number: it.number, prompt: textDigest(prompt) } },
              () => startThread("human", request.payload, request.options),
              (result) => ({ thread: result.slug, detail: { sessionId: result.sessionId } }),
            )
            dispatched.push({ number: it.number, kind: it.kind, slug: res.slug })
          } catch (e) {
            failed.push({ number: it.number, kind: it.kind, error: (e as Error).message.slice(0, 120) })
          }
        }
        return { dispatched, failed }
      },
    }),
  }

  const executeThreadControl: ThreadController = async ({ from, target, self, sender, command }) => {
    const row = threadNamed(ctx.storage, target)
    if (!row) throw new RpcRefusal(`no thread \`${target}\` in this project`)
    const title = threadTitleOf(row)
    const isReadOnly = command.action === "goal" && command.subaction === "get"
    const targetPerm = threadPermissionOf(row)
    if (!self && !isReadOnly && sender?.permissionMode && targetPerm.permissionMode && sender.backend === targetPerm.backend && permissionIsTighter(sender.permissionMode, targetPerm.permissionMode)) {
      throw new RpcRefusal(
        `cannot ${command.action} «${title}» (\`${row.slug}\`): this thread runs in \`${sender.permissionMode}\` permission mode, tighter than the target's \`${targetPerm.permissionMode}\``,
      )
    }

    const wrapRefusal = async <T,>(fn: () => Promise<T>): Promise<T> => {
      try {
        return await fn()
      } catch (err) {
        if (err instanceof RpcRefusal) throw err
        throw new RpcRefusal(err instanceof Error ? err.message : String(err))
      }
    }

    return audit(
      "controlThread",
      {
        project: thisProject,
        thread: row.slug,
        detail: {
          action: command.action,
          self,
          by: { thread: from.slug, ...(from.project ? { project: from.project } : {}) },
          ...(command.action === "permission" ? { mode: command.mode } : {}),
          ...(command.action === "pin" ? { pinned: command.pinned } : {}),
          ...(command.action === "goal" ? { subaction: command.subaction } : {}),
        },
      },
      async (): Promise<ControlThreadResult> => {
        switch (command.action) {
          case "archive": {
            if (self) {
              const blockers = doneBlockers(row.slug)
              if (blockers.blockingQuestions.length > 0 || blockers.blockingWatches.length > 0 || blockers.blockingAsks.length > 0) {
                if (!command.force) {
                  return {
                    ok: false,
                    slug: row.slug,
                    title,
                    self: true,
                    summary: "This thread still holds open questions or armed watches.",
                    blockingQuestions: blockers.blockingQuestions,
                    blockingWatches: blockers.blockingWatches,
                    ...(blockers.blockingAsks.length ? { blockingAsks: blockers.blockingAsks } : {}),
                  }
                }
                const now = Date.now()
                for (const q of ctx.storage.listThreadQuestions(row.slug, { openOnly: true })) {
                  ctx.storage.withdrawThreadQuestion(row.slug, q.id, now)
                }
                for (const w of ctx.storage.listThreadWatches(row.slug, { armedOnly: true })) {
                  ctx.storage.dropThreadWatch(row.slug, w.id, now)
                }
                // Its own questions to other threads go; one another thread asked IT is the scheduler's to
                // end, which tells that thread no answer is coming (evalAskSettlements).
                for (const ask of ctx.storage.listAsksOut(row.slug)) ctx.storage.settleThreadAsk(ask.id, "withdrawn", now)
                for (const p of ctx.storage.listPrWatches(row.slug, { armedOnly: true })) {
                  ctx.storage.settlePrWatch(p.id, now)
                }
                for (const c of ctx.storage.listCommandWatches(row.slug, { armedOnly: true })) {
                  ctx.storage.settleCommandWatch(c.id, "cancelled", now)
                }
                for (const t of ctx.storage.listThreadTimers(row.slug, { armedOnly: true })) {
                  ctx.storage.cancelThreadTimer(row.slug, t.id, now)
                }
                for (const b of ctx.storage.listBoardWatches(row.slug, { armedOnly: true })) {
                  ctx.storage.dropBoardWatch(row.slug, b.id, now)
                }
                for (const w of ctx.storage.listThreadStatusWatches(row.slug, { armedOnly: true })) {
                  ctx.storage.dropThreadStatusWatch(row.slug, w.id, now)
                }
              }
              if (command.leavePinned && !row.leave_pinned_at) {
                ctx.storage.setLeavePinnedAt(row.slug, new Date().toISOString())
              }
              const existing = ctx.storage.getThreadDone(row.slug)
              ctx.storage.markThreadDone(row.slug, existing?.body ?? "", Date.now(), true)
              watchSelfArchive(row.slug)
              ctx.board.refresh()
              return {
                ok: true,
                slug: row.slug,
                title,
                self: true,
                scheduledAtRest: true,
                summary: `Scheduled «${title}» (\`${row.slug}\`) to be marked done when this turn ends.`,
              }
            }
            if (row.state === "archived" || row.archived === 1) {
              return { ok: true, slug: row.slug, title, summary: `«${title}» (\`${row.slug}\`) is already marked done.` }
            }
            const res = await wrapRefusal(() => completeThreadAsDone(row, command.force === true, command.leavePinned))
            if (res.needsConfirmation) {
              return {
                ok: false,
                slug: row.slug,
                title,
                needsConfirmation: true,
                ...(res.hold ? { hold: res.hold } : {}),
                summary: `«${title}» (\`${row.slug}\`) still has active work; pass \`--force\` to stop it and mark it done.`,
              }
            }
            return { ok: true, slug: row.slug, title, summary: `Marked «${title}» (\`${row.slug}\`) as done.` }
          }

          case "reopen": {
            if (row.state !== "archived" && row.archived !== 1) {
              return { ok: true, slug: row.slug, title, ...(self ? { self: true } : {}), summary: `«${title}» (\`${row.slug}\`) is already open.` }
            }
            await wrapRefusal(() => procedures.setThreadState.handler({ input: { slug: row.slug, state: "open" } }))
            return { ok: true, slug: row.slug, title, ...(self ? { self: true } : {}), summary: `Reopened «${title}» (\`${row.slug}\`).` }
          }

          case "pin": {
            await wrapRefusal(() => procedures.setThreadPinned.handler({ input: { slug: row.slug, sessionId: row.session_id, pinned: command.pinned } }))
            return {
              ok: true,
              slug: row.slug,
              title,
              ...(self ? { self: true } : {}),
              summary: command.pinned ? `Pinned «${title}» (\`${row.slug}\`).` : `Unpinned «${title}» (\`${row.slug}\`).`,
            }
          }

          case "rename": {
            await wrapRefusal(() => procedures.renameThread.handler({ input: { slug: row.slug, title: command.title } }))
            return {
              ok: true,
              slug: row.slug,
              title: command.title,
              ...(self ? { self: true } : {}),
              summary: `Renamed \`${row.slug}\` to «${command.title}».`,
            }
          }

          case "snooze": {
            // THE HUMAN'S "UNTIL ACTIVITY" OUTRANKS AN AGENT'S SNOOZE (2026-12-23). The two are one slot, so a
            // worker that snoozes itself with nothing left to do would swap "until I come back to it" for a
            // date, and the thread would drop off the human's list. It is already out of the queue, which is
            // all such a call is after. Waking it (`--off`) is how the human is obeyed, so that goes through.
            if (row.indefinite_snooze_at != null && row.undated_snooze_by_agent !== 1 && (command.untilActivity || command.until != null)) {
              return { ok: true, slug: row.slug, title, ...(self ? { self: true } : {}), summary: `Left «${title}» (\`${row.slug}\`) as it is: the human snoozed it until activity, so it is already out of their queue.` }
            }
            if (command.untilActivity) {
              if (self) throw new RpcRefusal("Cannot snooze your own thread until activity mid-turn — use an ```awaiting fence or a timed `--for` snooze instead")
              await wrapRefusal(() => snoozeUntilActivity(row.slug, row.session_id, true))
              return { ok: true, slug: row.slug, title, summary: `Snoozed «${title}» (\`${row.slug}\`) until something new on it needs the human.` }
            }
            const until = command.until ?? null
            const prompt = until ? (command.prompt ?? null) : null
            await wrapRefusal(() => procedures.setThreadSnooze.handler({ input: { slug: row.slug, sessionId: row.session_id, until, prompt } }))
            return {
              ok: true,
              slug: row.slug,
              title,
              ...(self ? { self: true } : {}),
              summary: until
                ? `Snoozed «${title}» (\`${row.slug}\`) until ${until}${prompt ? " (with a scheduled prompt)" : ""}.`
                : `Woke «${title}» (\`${row.slug}\`) from snooze.`,
            }
          }

          case "goal": {
            if (command.subaction === "get") {
              const rp = resolveRecurringPrompt(row) ?? null
              return {
                ok: true,
                slug: row.slug,
                title,
                ...(self ? { self: true } : {}),
                recurringPrompt: rp,
                summary: rp ? `Goal is armed on «${title}» (\`${row.slug}\`).` : `No goal is armed on «${title}» (\`${row.slug}\`).`,
              }
            }
            if (command.subaction === "stop") {
              await wrapRefusal(() => procedures.setOwnThreadRecurringPrompt.handler({
                input: { slug: row.slug, prompt: null, stopHook: false, heartbeat: false, postCompaction: false },
              }))
              return {
                ok: true,
                slug: row.slug,
                title,
                ...(self ? { self: true } : {}),
                recurringPrompt: null,
                summary: `Stopped the goal on «${title}» (\`${row.slug}\`).`,
              }
            }
            const stopHook = command.stopHook === true
            const heartbeat = command.heartbeat === true
            const postCompaction = command.postCompaction === true
            const res = await wrapRefusal(() => procedures.setOwnThreadRecurringPrompt.handler({
              input: {
                slug: row.slug,
                prompt: command.prompt ?? null,
                stopHook,
                heartbeat,
                postCompaction,
                ...(heartbeat && command.intervalSeconds !== undefined ? { intervalSeconds: command.intervalSeconds } : {}),
              },
            }))
            const updated = ctx.storage.getSession(row.slug)
            return {
              ok: true,
              slug: row.slug,
              title,
              ...(self ? { self: true } : {}),
              recurringPrompt: updated ? (resolveRecurringPrompt(updated) ?? null) : null,
              replaced: res.replaced,
              summary: `Armed the goal on «${title}» (\`${row.slug}\`).`,
            }
          }

          case "answer": {
            if (self) throw new RpcRefusal("Cannot answer your own open question — decide it yourself and run `frizzctl unask <id>`")
            catchUpQuestionFences(row.slug)
            const callerIsBypass = sender?.permissionMode === "bypassPermissions"
            const callerMode = sender?.permissionMode ?? "unknown"
            const resolved: QuestionAnswer[] = []
            for (const ans of command.answers) {
              const qRow = findOwnQuestion(row.slug, ans.questionId)
              if (!qRow) {
                const open = openQuestionViews(row.slug).map((q) => `\`${q.handle ?? q.id}\``)
                throw new RpcRefusal(
                  open.length
                    ? `no question \`${ans.questionId}\` on «${title}». Open questions: ${open.join(", ")}`
                    : `no open questions on «${title}» (\`${row.slug}\`)`,
                )
              }
              if (qRow.state !== "open") {
                throw new RpcRefusal(`question \`${qRow.handle ?? qRow.id}\` on «${title}» is already ${qRow.state}`)
              }
              const spec = parseQuestionSpec(qRow.spec)
              if (!spec) throw new RpcRefusal(`question \`${qRow.handle ?? qRow.id}\` could not be parsed`)
              resolved.push(buildControlledQuestionAnswer(ans, spec, qRow.id, {
                allowDanger: command.allowDanger === true,
                callerIsBypass,
                callerMode,
              }))
            }
            const res = await wrapRefusal(() => procedures.answerQuestions.handler({ input: { slug: row.slug, answers: resolved } }))
            const openQuestions = res.open.map((q) => ({ id: q.id, ...(q.handle ? { handle: q.handle } : {}), question: q.spec.question }))
            return {
              ok: true,
              slug: row.slug,
              title,
              answered: res.answered,
              openQuestions,
              summary: `Answered ${res.answered.length} question${res.answered.length === 1 ? "" : "s"} on «${title}» (\`${row.slug}\`).`,
            }
          }

          case "dismiss": {
            if (self) throw new RpcRefusal("Cannot dismiss your own question — withdraw it with `frizzctl unask <id>` instead")
            catchUpQuestionFences(row.slug)
            const ids: string[] = []
            for (const rawId of command.ids) {
              const qRow = findOwnQuestion(row.slug, rawId)
              if (!qRow) {
                const open = openQuestionViews(row.slug).map((q) => `\`${q.handle ?? q.id}\``)
                throw new RpcRefusal(
                  open.length
                    ? `no question \`${rawId}\` on «${title}». Open questions: ${open.join(", ")}`
                    : `no open questions on «${title}» (\`${row.slug}\`)`,
                )
              }
              if (qRow.state !== "open") {
                throw new RpcRefusal(`question \`${qRow.handle ?? qRow.id}\` on «${title}» is already ${qRow.state}`)
              }
              const spec = parseQuestionSpec(qRow.spec)
              if (spec?.danger) {
                throw new RpcRefusal(`question \`${qRow.handle ?? qRow.id}\` is marked danger and cannot be dismissed; answer it explicitly with one of its options`)
              }
              ids.push(qRow.id)
            }
            const res = await wrapRefusal(() => procedures.dismissQuestions.handler({ input: { slug: row.slug, ids } }))
            const openQuestions = res.open.map((q) => ({ id: q.id, ...(q.handle ? { handle: q.handle } : {}), question: q.spec.question }))
            return {
              ok: true,
              slug: row.slug,
              title,
              dismissed: res.dismissed,
              openQuestions,
              summary: `Dismissed ${res.dismissed.length} question${res.dismissed.length === 1 ? "" : "s"} on «${title}» (\`${row.slug}\`).`,
            }
          }

          case "step": {
            const view = (await ctx.board.snapshot()).threads.find((t) => t.id === row.slug)
            const todos = view?.humanTodos ?? []
            const byId = todos.find((s) => s.id === command.id)
            const byIndex = !byId && /^\d+$/.test(command.id) ? todos[Number(command.id) - 1] : undefined
            const byText = !byId && !byIndex
              ? (() => {
                  const hits = todos.filter((s) => s.text.trim().toLowerCase() === command.id.trim().toLowerCase())
                  return hits.length === 1 ? hits[0] : undefined
                })()
              : undefined
            const matched = byId ?? byIndex ?? byText
            if (!matched) {
              const list = todos.map((s, idx) => `${idx + 1}. \`${s.id}\` [${s.done ? "x" : " "}] ${s.text}`)
              throw new RpcRefusal(
                list.length
                  ? `no step \`${command.id}\` on «${title}». Current steps:\n${list.join("\n")}`
                  : `«${title}» (\`${row.slug}\`) has no human steps`,
              )
            }
            await wrapRefusal(() => procedures.setHumanTodo.handler({ input: { slug: row.slug, id: matched.id, done: command.done } }))
            return {
              ok: true,
              slug: row.slug,
              title,
              ...(self ? { self: true } : {}),
              summary: `${command.done ? "Checked" : "Unchecked"} step «${matched.text}» (\`${matched.id}\`) on «${title}» (\`${row.slug}\`).`,
            }
          }

          case "stop": {
            if (self) throw new RpcRefusal("Cannot stop your own running turn with `stop` — simply come to rest")
            await wrapRefusal(() => procedures.killAgent.handler({ input: { slug: row.slug } }))
            return { ok: true, slug: row.slug, title, summary: `Stopped the running worker on «${title}» (\`${row.slug}\`).` }
          }

          case "compact": {
            if (self) throw new RpcRefusal("Cannot compact your own thread mid-turn")
            await wrapRefusal(() => procedures.compactThread.handler({ input: { slug: row.slug, sessionId: row.session_id } }))
            return { ok: true, slug: row.slug, title, summary: `Started compaction on «${title}» (\`${row.slug}\`).` }
          }

          case "fork": {
            const forked = await wrapRefusal(() => forkThreadFrom({ thread: from }, {
              slug: row.slug,
              prompt: command.prompt,
              ...(command.title ? { title: command.title } : {}),
              ...(command.model ? { model: command.model } : {}),
              ...(command.effort ? { effort: command.effort as ForkThreadInput["effort"] } : {}),
            }))
            const forkedRow = ctx.storage.getSession(forked.slug)
            const forkedTitle = forkedRow ? threadTitleOf(forkedRow) : (command.title ?? forked.slug)
            return {
              ok: true,
              slug: row.slug,
              title: forkedTitle,
              forkedSlug: forked.slug,
              summary: `Forked «${title}» (\`${row.slug}\`) into new thread «${forkedTitle}» (\`${forked.slug}\`).`,
            }
          }

          case "profile": {
            const res = await wrapRefusal(() => procedures.setThreadProfile.handler({
              input: { slug: row.slug, model: command.model, ...(command.effort ? { effort: command.effort } : {}) },
            }))
            return {
              ok: true,
              slug: row.slug,
              title,
              ...(self ? { self: true } : {}),
              effect: res.effect,
              summary: `Updated profile on «${title}» (\`${row.slug}\`) to \`${command.model}\`${command.effort ? ` (${command.effort})` : ""} (${res.effect}).`,
            }
          }

          case "permission": {
            if (sender?.permissionMode) {
              const sameHarness = sender.backend === targetPerm.backend
              if (sameHarness && permissionIsTighter(sender.permissionMode, command.mode)) {
                throw new RpcRefusal(`cannot set permission mode to \`${command.mode}\`: this thread runs in tighter \`${sender.permissionMode}\` mode`)
              }
              if (!sameHarness && command.mode === "bypassPermissions" && sender.permissionMode !== "bypassPermissions") {
                throw new RpcRefusal(`cannot set permission mode to \`bypassPermissions\`: this thread runs in \`${sender.permissionMode}\` mode, not \`bypassPermissions\``)
              }
            }
            const res = await wrapRefusal(() => procedures.setThreadPermission.handler({
              input: { slug: row.slug, permissionMode: command.mode },
            }))
            return {
              ok: true,
              slug: row.slug,
              title,
              ...(self ? { self: true } : {}),
              effect: res.effect,
              summary: `Set permission mode on «${title}» (\`${row.slug}\`) to \`${command.mode}\` (${res.effect}).`,
            }
          }

          case "approve":
          case "deny": {
            if (self) throw new RpcRefusal(`Cannot ${command.action} a permission prompt on your own thread`)
            if (sender?.permissionMode !== "bypassPermissions") {
              throw new RpcRefusal(`cannot ${command.action} a permission prompt from \`${sender?.permissionMode ?? "unknown"}\` mode; requires \`bypassPermissions\``)
            }
            if (!ctx.interactions) throw new RpcRefusal("Interaction store is not available on this server")
            const scope = { projectId: ctx.project.id, threadSlug: row.slug, sessionId: row.session_id }
            const interaction = ctx.interactions.get(scope, command.interactionId)
            if (!interaction) {
              const pending = ctx.interactions.listPending(scope).map((i) => `\`${i.id}\` (${i.payload.title})`)
              throw new RpcRefusal(
                pending.length
                  ? `no interaction \`${command.interactionId}\` on «${title}». Pending: ${pending.join(", ")}`
                  : `no pending permission prompts on «${title}» (\`${row.slug}\`)`,
              )
            }
            if (interaction.lifecycle !== "pending") {
              throw new RpcRefusal(`interaction \`${interaction.id}\` on «${title}» is already ${interaction.lifecycle}`)
            }
            const wantApprove = command.action === "approve"
            const decision = command.decisionId
              ? interaction.allowedDecisions.find((d) => d.id === command.decisionId)
              : interaction.allowedDecisions.find((d) =>
                  wantApprove
                    ? d.semantic === "approve" || d.semantic === "accept"
                    : d.semantic === "deny" || d.semantic === "decline" || d.semantic === "cancel",
                )
            if (!decision) {
              if (!wantApprove && !command.decisionId && !ctx.interactions.providerDelivery(scope, interaction.id)) {
                await wrapRefusal(() => procedures.interactionCancel.handler({
                  input: {
                    slug: row.slug,
                    sessionId: row.session_id,
                    interactionId: interaction.id,
                    sessionEpoch: interaction.owner.sessionEpoch,
                    capabilityRevision: interaction.owner.capabilityRevision,
                    expectedRecordRevision: interaction.recordRevision,
                  },
                }))
                return { ok: true, slug: row.slug, title, summary: `Cancelled interaction \`${interaction.id}\` (${interaction.payload.title}) on «${title}».` }
              }
              const advertised = interaction.allowedDecisions.map((d) => `\`${d.id}\` (${d.semantic}: ${d.label})`).join(", ")
              throw new RpcRefusal(`no matching decision for \`${command.action}\` on interaction \`${interaction.id}\`. Available decisions: ${advertised}`)
            }
            const resolved = await wrapRefusal(() => procedures.interactionResolve.handler({
              input: {
                slug: row.slug,
                sessionId: row.session_id,
                interactionId: interaction.id,
                sessionEpoch: interaction.owner.sessionEpoch,
                capabilityRevision: interaction.owner.capabilityRevision,
                expectedRecordRevision: interaction.recordRevision,
                responseId: `ctl_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
                decisionId: decision.id,
                ...(command.action === "approve" && command.values ? { values: command.values } : {}),
              },
            }))
            return {
              ok: true,
              slug: row.slug,
              title,
              summary: `${wantApprove ? "Approved" : "Denied"} interaction \`${interaction.id}\` (${interaction.payload.title}) on «${title}» via \`${decision.id}\` (${resolved.effect}).`,
            }
          }

          case "forget": {
            if (self) throw new RpcRefusal("Cannot forget your own live thread — use `frizzctl archive` instead")
            await wrapRefusal(() => procedures.forgetThread.handler({ input: { slug: row.slug } }))
            return { ok: true, slug: row.slug, title, summary: `Forgot thread «${title}» (\`${row.slug}\`).` }
          }

          case "stop_op": {
            if (command.id.startsWith("cmw_")) {
              const res = await wrapRefusal(() => procedures.stopMonitor.handler({ input: { slug: row.slug, id: command.id } }))
              return {
                ok: res.stopped,
                slug: row.slug,
                title,
                stopped: res.stopped,
                summary: res.stopped
                  ? `Stopped monitor \`${command.id}\` on «${title}» (\`${row.slug}\`).`
                  : `No running monitor \`${command.id}\` on «${title}» (\`${row.slug}\`).`,
              }
            }
            const res = await wrapRefusal(() => procedures.stopBackgroundOp.handler({ input: { slug: row.slug, id: command.id } }))
            return {
              ok: res.stopped || res.dismissed,
              slug: row.slug,
              title,
              stopped: res.stopped,
              dismissedOp: res.dismissed,
              note: res.note,
              summary: res.stopped
                ? `Stopped background op \`${command.id}\` on «${title}» (\`${row.slug}\`)${res.descendantsStopped ? ` (+${res.descendantsStopped} descendant${res.descendantsStopped === 1 ? "" : "s"})` : ""}.`
                : res.dismissed
                  ? `Dismissed background op \`${command.id}\` on «${title}» (\`${row.slug}\`).`
                  : `No live background op \`${command.id}\` on «${title}» (\`${row.slug}\`).`,
            }
          }
        }
      },
    )
  }
  ctx.threadController = executeThreadControl

  return procedures
}

export type AppRouter = ReturnType<typeof createRouter>
