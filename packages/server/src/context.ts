import { join } from "node:path"
import { randomUUID } from "node:crypto"
import {
  PermissionMode,
  wakeDeliveryToken,
  type CodexModel,
  type ControlThreadAction,
  type ControlThreadResult,
  type DispatchInput,
  type DispatchPreferences,
  type SetDispatchPreferenceInput,
  type Settings,
  type SteerThreadResult,
  type ThreadMessageAsk,
  type ThreadMessageSender,
  type ThreadReading,
  type ThreadView,
  type TranscriptMessage,
  acpModelIdFromModel,
  opencodeModelRef,
} from "@frizz/shared"
import { Bus, Emitter } from "./bus.ts"
import { frizzRoots } from "./frizz-paths.ts"
import { findById as findProjectById } from "./project-registry.ts"
import { resolveProject, permRequestDir, type Project } from "./project.ts"
import { threadKeepsSignOffFile } from "./sign-off-mode.ts"
import { createStorage, isBrokerClaudeRow, isHeadlessRow, rowOwnedIds, workerTaughtMcp, type SessionRow, type Storage } from "./storage.ts"
import { clearSecrets, rearmSecretsIn } from "./secret-files.ts"
import type Database from "./sqlite.ts"
import { getSettings, onQueuePinnedThreads, resetSettings, retireStoredCompactionDefault, setSettings } from "./settings.ts"
import { getDispatchPreferences, hasSavedDispatchPreferences, setDispatchPreference } from "./dispatch-preferences.ts"
import { cachedSpawnQuota, readQuota } from "./quota.ts"
import type { SpawnQuota } from "./spawn-quota.ts"
import { sharedAnthropicProbe, workerRouteUnverifiable } from "./backend/network-block.ts"
import { accountHelper, onAccountSwitch, threadAccountOf, type AccountHelper, type ThreadAccount } from "./account-helper.ts"
import { namedClaudeQuota, refreshClaudeQuotaInBackground } from "./backend/claude-quota.ts"
import { createBoard, resolveSessionTitle, type BoardManager } from "./board.ts"
import { createSessionPeerResolver, type SessionPeerThread } from "./session-peer.ts"
import { auditLogPathForStateDir, fileAuditLog, type AuditLog } from "./audit.ts"
import { createTailer, defaultLogDir, hookFailureLine, type Tailer } from "./tailer.ts"
import { createDispatcher, acpWorkerContract, antigravityContractOptions, antigravityWorkerContract, opencodeWorkerContract, claudeResumeOptions, claudeCliConfig, codexWorkerThreadConfig, codexWorkerBaseInstructions, resolveFrizzCli, resolveFrizzMcp, workerPluginDir, settingsContract, type ContractSettings, type Dispatcher, type FrizzMcpTarget } from "./dispatch.ts"
import { createScheduler, sharedLimitWallBook, sharedRestartPacer, type Scheduler, probeIssueReadable, probePrReadable, type PrRef, type PrProbe } from "./scheduler.ts"
import { probeRunReadable, type RunProbe, type RunRef } from "./github-run.ts"
import {
resumeThread,
} from "./resume.ts"
import { createClaudeBackend } from "./backend/claude.ts"
import { createCodexBackend, codexSandbox } from "./backend/codex.ts"
import { readCodexModels } from "./backend/codex-models.ts"
import { refreshCodexModels } from "./backend/codex-models-refresh.ts"
import { createAcpBackend } from "./backend/acp-transcript.ts"
import { createOpencodeBackend } from "./backend/opencode-transcript.ts"
import { createAntigravityBackend } from "./backend/antigravity-transcript.ts"
import { createAntigravityBridge, type AntigravityBridge } from "./backend/antigravity-bridge.ts"
import { antigravityProfileOf } from "./backend/antigravity-types.ts"
import { createOpencodeBridge, type OpencodeBridge } from "./backend/opencode-bridge.ts"
import { opencodeModeOf } from "./backend/opencode-types.ts"
import { readLastAssistantText } from "./transcript.ts"
import { attachTranscriptSearch, projectTranscriptSources, transcriptSearchFor, type TranscriptSearch } from "./transcript-search.ts"
import { createAcpBridge, type AcpBridge } from "./backend/acp-bridge.ts"
import { readClaudeAuthState, readClaudePreflightAuth, readCodexAuthState, readCodexBinaryState } from "./backend/auth-status.ts"
import { launchPrefixArgv, launchPrefixAwareAuth } from "./backend/launch-prefix.ts"
import { frizzCliEnv, withFrizzCliOnPath, type AgentBackend, type BackendKind } from "./backend/types.ts"
import { sanitizeProviderChildEnvironment } from "./backend/claude-agent-sdk.ts"
import { commandWatchEnvironment, createCommandWatchService, type CommandWatchService } from "./command-watch.ts"
import { needsFreshProcessForLimit } from "./backend/usage-limit.ts"
import { compactBeforeWake } from "./cold-wake-compaction.ts"
import { confirmedClaudeModels, keepClaudeModels, onClaudeModelsResolved, peekClaudeModels, readClaudeModels } from "./backend/claude-models.ts"
import { claudeModelUpgradeDue, claudeUpgradeCandidate, SERVER_STARTED_AT_MS } from "./backend/claude-model-upgrade.ts"
import { detectGithub, type GithubDetection } from "./github.ts"
import { isRuntimeDeferred } from "./runtime-deferral.ts"
import { startGithubCredentialKeeper } from "./github-credential.ts"
import type { InteractionStore } from "./interaction-store.ts"
import {
  codexAppServerEnvironment,
  codexAppServerBridgeEnabled,
  createCodexAppServerBridge,
  type CodexAppServerBridge,
  type CodexSandboxMode,
} from "./backend/codex-app-server.ts"
import { createCodexDiagnosticSink } from "./backend/codex-app-server-diagnostics.ts"
import {
  claudeBrokerBridgeEnabled,
  createClaudeAgentBrokerBridge,
  type ClaudeAgentBrokerBridge,
} from "./backend/claude-agent-broker-bridge.ts"
import { createClaudeRuntimeIngest, type ClaudeRuntimeIngest } from "./backend/claude-runtime-ingest.ts"
import { describeClaudeBrokerDiagnostic, droppedDeliveryId, droppedDeliveryReason } from "./backend/claude-broker-diagnostics.ts"
import { forgetDelivery, recordDeliveryDropped } from "./delivery-ledger.ts"
import {
  ADOPTION_RECONCILE_INTERVAL_MS,
  adoptionRuntimeBinding,
  reconcileAdoptionClaims,
} from "./adoption-recovery.ts"
import { acquireSharedOrphanReaper } from "./orphan-reaper.ts"
import { claudeLiveWorkHold, claudeSettled, hibernationEnabled, startCodexAppServerRetirement, startThreadHibernator, type HibernationBackendDeps, type HibernationBlock, type HibernationDeps } from "./thread-hibernation.ts"
import { createThreadTyping, type ThreadTyping } from "./thread-typing.ts"
import { startRelocationSweeper } from "./project-relocation.ts"
import { liveBrokerRecords, resolveClaudeExecutableAbsolute } from "./backend/claude-broker-host.ts"
import { liveAcpDaemonRecord, liveAcpDaemonSessionIds } from "./backend/acp-host.ts"
import { createClaudeMcpProbe, type ClaudeMcpProbe } from "./backend/claude-mcp-probe.ts"
import { createClaudeSkillsProbe, type ClaudeSkillsProbe } from "./backend/claude-skills-probe.ts"
import { inheritWorkerEnvironment } from "./backend/worker-env.ts"
import { acpAgentSpecs } from "./backend/acp-agents.ts"
import { createMcpService, type McpService } from "./mcp-status.ts"
import {
  createRetryableCleanup,
  createShutdownBarrier,
  DEFAULT_SHUTDOWN_PHASE_TIMEOUT_MS,
  type ShutdownBarrier,
  type ShutdownBarrierOptions,
  type ShutdownDiagnostic,
} from "./shutdown.ts"
import { log as frizzLog } from "./logging.ts"
import type { KeepAwake } from "./keep-awake.ts"
import { createQuestionFaultBook, createQuestionRegistrar, type QuestionFaultBook } from "./question-fences.ts"
import { projectScopedEnvironment } from "./project-launch.ts"
import { homedir, uptime } from "node:os"

export const CONTEXT_STARTUP_CLEANUP_TIMEOUT_MS = 4_000

// How often the server's quota heartbeat TICKS (see the heartbeat wired below). A tick is not a request:
// it reads one small cache file and only calls the usage endpoint once the reading has outlived its
// 2-minute TTL AND any `retry-after` the endpoint last answered with has passed. Ticking faster than
// either bound is what lands the refresh within 30s of the moment the endpoint allows one.
const QUOTA_REFRESH_INTERVAL_MS = 30_000

export type ContextStartupPhase =
  | "storage"
  | "interaction expiry"
  | "adoption reconcile"
  | "orphan reaper"
  | "session reconcile"
  | "subscriptions"
  | "Codex app-server bridge"
  | "Claude broker bridge"
  | "tailer"
  | "board watcher"
  | "permission producer"
  | "profile producer"
  | "wake scheduler"
  | "thread hibernation"

export interface ContextStartupFence {
  whenSafe(): Promise<void>
  recover(): Promise<void>
}

export class ContextStartupError extends Error {
  readonly startupError: unknown
  readonly cleanupError: unknown
  readonly diagnostics: readonly ShutdownDiagnostic[]
  readonly fence: ContextStartupFence

  constructor(options: {
    startupError: unknown
    cleanupError: unknown
    diagnostics: readonly ShutdownDiagnostic[]
    fence: ContextStartupFence
  }) {
    const startupMessage = options.startupError instanceof Error ? options.startupError.message : String(options.startupError)
    const cleanupMessage = options.cleanupError instanceof Error ? options.cleanupError.message : String(options.cleanupError)
    super(`Frizz context initialization failed: ${startupMessage}; partial-context cleanup failed: ${cleanupMessage}`, {
      cause: options.startupError,
    })
    this.name = "ContextStartupError"
    this.startupError = options.startupError
    this.cleanupError = options.cleanupError
    this.diagnostics = [...options.diagnostics]
    this.fence = options.fence
  }
}

// The wired singletons every request handler shares. Built once at boot in createContext.
/** What a calling thread runs as, read off its row by its own project's router: the harness, and the
 *  permission mode when the row records one. A spawn starts no looser than it, and a message from a
 *  tighter thread says so (dispatch.ts spawnedThreadPermission, router.ts receiveThreadMessage). */
export type ThreadPermission = { backend: BackendKind; permissionMode?: PermissionMode }
/** Deliver one `<thread-message>` into a thread of THIS project: the sender is already verified by the
 *  sending project's router, and `from.project` is set because it is never this one. `sender` is what
 *  that thread runs as, and `ask` the question between the two threads this message asks, answers or
 *  ends (thread-asks.ts). */
export type ThreadInbox = (sent: { from: ThreadMessageSender; to: string; message: string; sender?: ThreadPermission; ask?: ThreadMessageAsk; roleChange?: boolean }) => Promise<SteerThreadResult>
/** Start one thread on THIS project's board for a worker in ANOTHER project (`frizzctl spawn-thread
 *  --project`). The spawner is already verified by its own project's router, which also wrote the
 *  footer naming it into `input.prompt`; `from` is recorded with the dispatch, and `spawner` is what
 *  binds the new thread's permission mode. */
/** One thread of this project, read for another thread (router `readThread`, `frizzctl thread`); undefined when
 *  the project has no thread by that slug or session id. */
export type ThreadReader = (slug: string) => Promise<ThreadReading | undefined>
/** Run a thread-control action on one of THIS project's threads for a caller in this or another project
 *  (`controlThread`, `frizzctl archive|pin|rename|snooze|goal --thread|answer|manage`). */
export type ThreadController = (req: {
  from: ThreadMessageSender
  target: string
  self: boolean
  sender?: ThreadPermission
  command: ControlThreadAction
}) => Promise<ControlThreadResult>
export type ThreadSpawner = (spawn: { from: ThreadMessageSender; input: DispatchInput; spawner?: ThreadPermission; pin?: boolean }) => Promise<{ slug: string; sessionId: string }>

export interface AppContext {
  // Random per-process id minted at boot. It rides every board/board-delta SSE frame and the
  // `x-frizz-boot` header on /rpc responses; a client that sees it CHANGE knows the server restarted
  // under a possibly-stale page and hard-reloads once. Closes the stale-bundle / zombie-reconnect class.
  bootId: string
  project: Project
  bus: Bus
  // Internal (non-wire) per-tick signal: the batch of thread slugs whose session JSONL advanced this
  // tailer tick. The /ws transcript producer subscribes to it to PUSH updated transcripts to subscribed
  // clients (replacing the client's 1.5s poll). Kept off the wire ServerEvent bus deliberately.
  transcriptChange: Emitter<string[]>
  storage: Storage
  // Durable runtime-neutral interaction journal. Default TUI backends do not publish into it; the
  // disabled-by-default app-server foundation below is the only current provider adapter.
  interactions: InteractionStore
  // Experimental foundation for NEW bridge-owned Codex sessions only. Undefined by default; it is
  // never selected by backendFor and therefore cannot migrate or control an existing TUI session.
  codexAppServer?: CodexAppServerBridge
  // The operator's account helper for this server's home (account-helper.ts). The quota RPC lists its
  // accounts beside each provider's reading; absent in hand-built test contexts.
  accountHelper?: AccountHelper
  spawnQuota?: SpawnQuota
  // The generic Agent Client Protocol bridge: any ACP agent the operator has installed, one stdio child
  // per thread (backend/acp-bridge.ts, plans/acp-backend.md). Always constructed; a dispatch fails with
  // an actionable message when the chosen agent is not installed.
  acpBridge?: AcpBridge
  opencodeBridge?: OpencodeBridge
  // Google Antigravity's `agy acp`, on ACP's transport with its own bridge (backend/antigravity-bridge.ts,
  // plans/antigravity-backend.md). Always constructed; a dispatch says so when `agy` is not installed.
  antigravityBridge?: AntigravityBridge
  // Session-broker bridge for Claude: the detached daemon that owns every claude thread's SDK session.
  // Undefined only under the FRIZZ_CLAUDE_BROKER_BRIDGE="0" kill switch, which leaves claude no transport.
  claudeBroker?: ClaudeAgentBrokerBridge
  /** The consumer of the broker's event stream, closed once the bridge has stopped reading (shutdownBridges). */
  claudeRuntimeIngest?: ClaudeRuntimeIngest
  /** The prompt box's MCP menu: readings and sign-ins (mcp-status.ts). Optional so a hand-built test
   *  context need not carry one. */
  mcp?: McpService
  /** The new-thread box's `/` menu for a Claude thread that does not exist yet (claude-skills-probe.ts),
   *  made on first use. Optional so a hand-built test context need not carry one. */
  claudeSkillsProbe?: () => ClaudeSkillsProbe
  board: BoardManager
  tailer: Tailer
  /** What each thread's latest question-fence sync refused — written by every sync (the registrar, the
   *  scheduler, the router's catch-up) and read by the board (question-fences.ts QuestionFaultBook).
   *  Optional so a hand-built test context need not carry one. */
  questionFaults?: QuestionFaultBook
  dispatcher: Dispatcher
  // Per-session agent-backend resolver behind the spawn/resume/transcript seam (Codex-support epic).
  // Maps a row's `backend` column (claude|codex) to its AgentBackend; DEFAULTS to claude for any unset/
  // unknown kind, so every existing session and all current behavior are unchanged until a dispatch
  // explicitly selects codex. Shared by the dispatcher, the tailer, and every resumeThread call.
  backendFor: (kind?: string) => AgentBackend
  /** This machine's transcript search (transcript-search.ts), off unless Settings.transcriptSearch is on.
   *  Optional so a hand-built test context need not carry one. */
  transcriptSearch?: () => TranscriptSearch
  /** Wakes a sleeping thread as its next message is written (thread-typing.ts). Optional so a hand-built test
   *  context need not carry one. */
  typing?: ThreadTyping
  // Durable timer scheduler (plus legacy pr/ci compatibility): resumes a rested `awaiting` session
  // on a witnessed transition. Human gates are descriptive. Started alongside the tailer; boot-safe.
  scheduler: Scheduler
  // Can Frizz's own GitHub credential read this PR? Asked by addOwnPrWatch before it arms a watcher, so a PR
  // the poll could never read is refused with the reason instead of armed in silence. Production wires
  // `probePrReadable` (one `gh pr view`); a test context injects its own answer.
  probePr: (ref: PrRef) => Promise<PrProbe>
  /** The issue twin, for `frizzctl watch-issue` — `probeIssueReadable` (one `gh issue view`). */
  probeIssue: (ref: PrRef) => Promise<PrProbe>
  /** The workflow-run twin, for `frizzctl watch-run` — `probeRunReadable` (REST, github-run.ts). */
  probeRun: (ref: RunRef, workflow?: string) => Promise<RunProbe>
  /** `frizzctl monitor`'s gate and runner, bound to this project (command-watch.ts). Shared with the
   *  scheduler, so registration and every later check ask the same gate. */
  commandWatches: CommandWatchService
  // Per-thread permission changes. Idle standalone TUIs are reopened on the same persisted
  // conversation with backend-native launch flags; busy/ambiguous states fail explicitly.
  // Proves an injected Claude follow-up was actually SUBMITTED, and re-presses Enter when the TUI
  // Detach storage-owned observers before board/storage teardown. Idempotent and synchronous so a
  // deferred interaction notification cannot enqueue fresh board work during the shutdown drain.
  stopSubscriptions(): void
  // For what is built ON a context after it exists and must end when it does: the router's sweep for
  // held messages. `stopSubscriptions` runs `end` with the context's own observers; registered after
  // the stop, it runs at once.
  endWithContext(end: () => void): void
  getSettings: () => Settings
  setSettings: (s: Settings) => Settings
  resetSettings: () => Settings
  // The prompt box's model + effort profile. Machine-level like `font` — one record for every project
  // this server serves (dispatch-preferences.ts) — which is why these close over `home` here rather
  // than the router reaching for it.
  getDispatchPreferences: (codexModels?: readonly CodexModel[]) => DispatchPreferences
  hasSavedDispatchPreferences: () => boolean
  setDispatchPreference: (update: SetDispatchPreferenceInput, codexModels?: readonly CodexModel[]) => DispatchPreferences
  /**
   * Every project this PROCESS has open, with its board — the launching project and each tenant
   * activated since. Machine-wide reads (the rail's per-project queue counts) go through this rather
   * than opening databases: a count is a board fact (`needsYou` needs the tailer's runtime view), so a
   * project nobody has opened has no honest count, and this deliberately does not activate one to get
   * it. Absent under a test context or a one-project server, which read as "only this project".
   */
  activeTenants?: () => ReadonlyArray<{ project: Project; board: BoardManager; tailer?: Tailer; storage?: Storage; threadInbox?: ThreadInbox; threadSpawner?: ThreadSpawner; threadReader?: ThreadReader; threadController?: ThreadController }>
  /**
   * The RECEIVING half of `frizzctl steer` for this project's threads — how a worker in ANOTHER project
   * delivers into one of them (router `steerThread`, which reaches it through activeTenants). Bound by
   * createRouter, because it rides the router's follow-up delivery and a second copy of that path would
   * be a second set of runtime branches to keep in step; absent until this project's router is built.
   */
  threadInbox?: ThreadInbox
  /**
   * The RECEIVING half of `frizzctl spawn-thread --project` for this project's board — how a worker in
   * ANOTHER project starts a thread here (router `spawnThread`, which reaches it through activeTenants).
   * Bound by createRouter beside threadInbox, for the same reason: it is this project's own `dispatch`,
   * audited here, and absent until this project's router is built.
   */
  threadSpawner?: ThreadSpawner
  /**
   * READING one of this project's threads for a thread on ANY project (router `readThread`, `frizzctl
   * thread`), which reaches it through activeTenants. Bound by createRouter beside threadInbox, because the
   * reading is this project's own board view and transcript; absent until this project's router is built.
   */
  threadReader?: ThreadReader
  /**
   * CONTROLLING one of this project's threads for a thread on ANY project (router `controlThread`,
   * `frizzctl archive|pin|rename|snooze|goal --thread|answer|manage`), reached through activeTenants.
   * Bound by createRouter beside threadInbox; absent until this project's router is built.
   */
  threadController?: ThreadController
  /**
   * Open a registered project this process has not opened yet, the way a request addressed to it would
   * (index.ts `routeToTenant`); resolves whether it is open now. For `frizzctl spawn-thread --project`,
   * whose whole point is to start work on that board: a project the post-boot prime (tenant-prime.ts)
   * has not reached yet is opened rather than refused. Supplied by the server, which owns the tenant map;
   * absent under a test context or a one-project server.
   */
  openProject?: (projectId: string) => Promise<boolean>
  /**
   * The Frizz thread that sent a cross-session message into one of THIS project's threads, for the
   * chat line that names the sender (see session-peer.ts). Absent under a test context, and then the
   * line names the sender's session without a link.
   */
  sessionPeerThread?: (peer: NonNullable<TranscriptMessage["sessionPeer"]>) => SessionPeerThread | undefined
  /**
   * Take ONE project apart while every other project keeps serving — the resource half of deleting a
   * project (router `projectRemove`). The registry half is a machine-level index file the router
   * writes itself, which is why the two are split here rather than done in one place.
   *
   * It closes that project's transports, tailer, scheduler, board and storage and drops it from the
   * tenant map. `stopWorkers` additionally kills its live worker daemons: they are DETACHED by design,
   * so closing a tenant does not touch one — right for a shutdown, wrong for a delete, where a daemon
   * left running against a state directory that is about to be unlinked writes into files nobody can
   * see and can no longer be stopped from a UI whose board is gone. `deleteState` then removes
   * `~/.frizz/projects/<id>/`, which is everything Frizz holds for it.
   *
   * `closed` is false when the project was not open here — which does not stop `deleteState`, since a
   * project that failed to open still has a state directory. Supplied by the server, which owns the
   * tenant map; absent under a test context or a one-project server.
   */
  teardownProject?: (
    projectId: string,
    options?: { stopWorkers?: boolean; deleteState?: boolean },
  ) => Promise<{ closed: boolean; stoppedWorkers: number }>
  /**
   * The project this server is HOSTED on — the one whose state dir and tenant it cannot let go of.
   * The project the command was typed in, or Frizz's own stand-in folder for a launch from `$HOME`
   * or an unadopted folder (it borrowed the most recently opened project until 2026-10-11).
   *
   * Its `<stateDir>/server.lock` is the only status file this process publishes, and every worker on
   * the machine resolves the port out of it (`serverLockPathFor`, index.ts) — so removing that state
   * dir is not one card disappearing, it is every live worker losing the server. Its registry entry
   * is not held the same way: `projectRemove` forgets it and leaves the rest standing. Undefined
   * under a test context, where there is no launcher to protect.
   */
  launchProjectId?: string
  /**
   * Where high-impact board actions are recorded (audit.ts): project add and remove, dispatch,
   * follow-ups and answers, each with the request origin and board session behind it. The real
   * context writes the machine's `audit.jsonl`; a test context leaves it out and records nothing.
   */
  audit?: AuditLog
  // GitHub detection (installed/inRepo/nameWithOwner) resolved at boot via initGithub(). The repo name
  // holds while the checkout's git remotes do, and is resolved again when they change (resolveRepo in
  // router.ts). `authed` is NOT cached here; the githubStatus query re-checks it live so a mid-session
  // sign-in from Settings reflects immediately. Undefined until initGithub() resolves (the
  // githubStatus handler falls back to a live detect during that ~30ms window). Kept OUT of the board
  // snapshot deliberately — no gh shell-out on every board delta.
  github?: GithubDetection
  // The dispatch Claude executable (tests use a stand-in). The account logout action runs the SAME
  // binary so sign-out targets the credential the workers actually use.
  claudeBin?: string
  // Same seam for Codex: the resolved app-server/backend executable, so codex logout targets
  // the binary frizz actually runs rather than whatever "codex" is first on PATH.
  codexBin?: string
  // Exact only for Frizz's provisioned runtime. An explicit/PATH override is unknown and leaves the
  // shared Codex cache ungated; see backend/codex-models.ts.
  codexVersion?: string
}

export interface ContextOptions {
  // Injectable dispatch executable (tests use a stand-in). The server passes it as a GETTER, because
  // the Claude Code it runs can move while it serves (claude-float.ts): every read below happens at
  // use, and an object handed on carries a getter rather than a copy.
  claudeBin?: string
  codexBin?: string // injectable app-server executable; unused unless the bridge flag is enabled
  codexVersion?: string // exact provisioned runtime version; undefined for an override/PATH fallback
  // startServer pins the owner-verified project before any SQLite/tailer/scheduler initialization.
  project?: Project
  /**
   * The home whose `~/.frizz` holds the machine-level settings. Injectable so a test can point at a
   * sandbox: these were pure storage reads before machine settings existed, and a defaulted home is
   * exactly how a test run silently rewrote the maintainer's own `notifications` flag.
   */
  home?: string
  /**
   * The `server.lock` THIS PROCESS publishes — the launching project's, since that is the only one
   * written. Threaded to every tenant so a worker in a project the server did not launch from can
   * still find the port; omitted ⇒ the frizz MCP server falls back to this project's own state dir,
   * which is right for a one-project server and is all a pre-singleton build ever passed.
   */
  serverLockPath?: string
  /**
   * The unified database every project shares (frizz-db.ts), opened once by the server and closed by
   * it after the last tenant. Omitted ⇒ this context opens a PRIVATE file at `<stateDir>/ui.db` and
   * owns it — the shape a test wants, and one the next real boot folds in through the legacy import.
   */
  database?: Database
  /** See AppContext.activeTenants — supplied by the server, which owns the tenant map. */
  activeTenants?: AppContext["activeTenants"]
  /** See AppContext.teardownProject — supplied by the server, which owns the tenant map. */
  teardownProject?: AppContext["teardownProject"]
  /** See AppContext.openProject — supplied by the server, which owns the tenant map. */
  openProject?: AppContext["openProject"]
  /** See AppContext.launchProjectId — supplied by the server, which knows which project launched it. */
  launchProjectId?: string
  /** The server's one idle-sleep assertion (keep-awake.ts), which this project's board reports its running
   *  turns to. Omitted ⇒ nothing is held, which is what a test's context wants. */
  keepAwake?: Pick<KeepAwake, "report">
  /** Internal deterministic construction/rollback seam. */
  startup?: {
    afterPhase?: (phase: ContextStartupPhase) => void
    cleanupTimeoutMs?: number
    cleanupDiagnostic?: (event: ShutdownDiagnostic) => void
    cleanupDeadline?: ShutdownBarrierOptions["deadline"]
  }
}

// Boot reconcile: a session row whose worker is no longer live was orphaned by a prior server exit
// (or the agent finished/was killed) — stamp exited so the registry doesn't show a forever-running
// ghost. Runtime is also derived live on each board build; this keeps the stored column honest too.
//
// It spawns nothing and asks the OS nothing, because both answers below are decidable from the row
// itself. It used to probe a live inventory of the machine's worker terminals — one subprocess per
// row, run synchronously, before the server could listen: 165 rows measured 5.2-6.3s of pure
// process-spawn on the maintainer's board and grew linearly with thread count, the larger half of the
// "context" boot phase. Batching that inventory into one ≤900ms-old snapshot removed the cost; the
// transport cutover removed the question.
/** When this machine last booted (epoch ms). `uptime` counts from boot through sleep, so a laptop that only
 *  slept never reads as restarted. */
export function machineBootedAtMs(): number {
  return Date.now() - uptime() * 1000
}

export function reconcileSessions(storage: Storage) {
  for (const row of storage.allSessions()) {
    // A headless thread (codex app-server OR broker Claude) has NO process of frizz's own to look at by
    // construction — it lives in a detached daemon that OUTLIVES frizz. Reading its absence from this
    // process as death would stamp `exited` on every healthy headless thread at every boot — the exact
    // trap deriveRuntime() in board.ts refuses to fall into, and for the broker it would destroy the
    // whole ownerless-reconnect premise. Its liveness is resolved live on each board build (the bridge's
    // turn state / the daemon record); leave the stored column alone.
    if (isHeadlessRow(row)) continue
    // A non-headless row is PRE-CUTOVER: its transport was an interactive terminal session, and frizz
    // has not launched one since, so it cannot be alive. Mark it exited once at boot rather than
    // probing for a runtime that cannot exist.
    if (row.exited !== 1) {
      storage.setExitedIfCurrent(row.slug, row.session_id, row.runtime_generation ?? 0, true)
    }
  }
}

// Resolve the stable GitHub detection triple once and cache it on ctx.github. Never throws
// (detectGithub swallows every gh failure), so it is safe to fire-and-forget at boot: a broken or
// absent gh just leaves the feature off. Called from startServer without blocking the listen — the
// githubStatus handler live-detects during the brief pre-cache window.
export async function initGithub(ctx: AppContext): Promise<void> {
  // Here rather than in startServer because a test's runtime injects its own initGithub, so no suite
  // run ever starts this against a real credential. Once per process, however many tenants boot.
  startGithubCredentialKeeper()
  ctx.github = await detectGithub(ctx.project.dir)
}

interface PartialContextResources {
  storage?: Storage
  stopSubscriptions?: () => void
  codexAppServer?: CodexAppServerBridge
  acpBridge?: AcpBridge
  opencodeBridge?: OpencodeBridge
  antigravityBridge?: AntigravityBridge
  claudeBroker?: ClaudeAgentBrokerBridge
  claudeRuntimeIngest?: ClaudeRuntimeIngest
  board?: BoardManager
  tailer?: Tailer
  scheduler?: Scheduler
}

interface PartialContextCleanup {
  tailer(): Promise<void>
  subscriptions(): Promise<void>
  scheduler(): Promise<void>
  board(): Promise<void>
  bridges(): Promise<void>
  storage(): Promise<void>
}

type ProjectBridges = Pick<PartialContextResources,
  "codexAppServer" | "acpBridge" | "opencodeBridge" | "antigravityBridge" | "claudeBroker" | "claudeRuntimeIngest">

/**
 * Let go of every runtime a project holds, all at once, the way a restart needs: each bridge detaches,
 * its agents and their turns carry on, and what was already on its way to this process is read first,
 * for up to a second. Every teardown runs this one list: a stop, a project's deactivation and a failed
 * startup. Until 2026-12-01 a stop and a deactivation shut down the Codex bridge alone, so the ACP,
 * OpenCode, Antigravity and Claude bridges never ran the shutdown their restart handling was written
 * and tested against.
 */
async function shutdownBridges(bridges: ProjectBridges): Promise<void> {
  const results = await Promise.allSettled([
    bridges.codexAppServer?.shutdown(),
    bridges.acpBridge?.shutdown(),
    bridges.opencodeBridge?.shutdown(),
    bridges.antigravityBridge?.shutdown(),
    (async () => {
      await bridges.claudeBroker?.shutdown()
      bridges.claudeRuntimeIngest?.close()
    })(),
  ])
  const failed = results.find((result) => result.status === "rejected")
  if (failed) throw failed.reason
}

function partialContextCleanup(resources: PartialContextResources): PartialContextCleanup {
  return {
    tailer: createRetryableCleanup(() => resources.tailer?.stop()),
    subscriptions: createRetryableCleanup(() => resources.stopSubscriptions?.()),
    scheduler: createRetryableCleanup(async () => { await resources.scheduler?.stop() }),
    board: createRetryableCleanup(async () => { await resources.board?.stop() }),
    bridges: createRetryableCleanup(() => shutdownBridges(resources)),
    storage: createRetryableCleanup(() => resources.storage?.close()),
  }
}

function contextCleanupBarrier(
  cleanup: PartialContextCleanup,
  opts: ContextOptions,
  diagnostic: (event: ShutdownDiagnostic) => void,
): ShutdownBarrier {
  return createShutdownBarrier({
    timeoutMs: opts.startup?.cleanupTimeoutMs ?? CONTEXT_STARTUP_CLEANUP_TIMEOUT_MS,
    // Bound + name each producer so a wedged one cannot stall startup-rollback cleanup indefinitely.
    phaseTimeoutMs: DEFAULT_SHUTDOWN_PHASE_TIMEOUT_MS,
    diagnostic,
    deadline: opts.startup?.cleanupDeadline,
    phases: [
      { name: "context tailer", run: cleanup.tailer },
      { name: "context subscriptions", run: cleanup.subscriptions },
      { name: "context wake scheduler", run: cleanup.scheduler },
      { name: "context board watcher", run: cleanup.board },
      { name: "context runtime bridges", run: cleanup.bridges },
    ],
    closeStorage: cleanup.storage,
  })
}

/**
 * Deliver a scheduler wake to a CODEX thread over the app-server bridge — adopting a legacy TUI-era
 * rollout first, then reactivating the persisted thread — exactly like the followUp RPC.
 *
 * Extracted from the scheduler `resume` closure so the promise contract below is directly testable.
 * It MUST return the promise rather than detaching it: the scheduler AWAITS `resume` and owns the
 * retry/supersede policy on rejection (scheduler.ts `deliverDue`). It previously ran this work in a
 * `void (async () => …)().catch(() => {})` IIFE and returned `undefined` synchronously, so the
 * scheduler saw an instant success and ACKED the delivery, while the real bridge failure landed
 * seconds later into a bare catch and vanished — no log, no retry, the wake lost permanently.
 * Claude's synchronous `resumeThread` throws straight into that same catch and retries correctly, so
 * the defect was CODEX-ONLY and silent: an `awaiting timer:` or limit-auto-resume codex thread could
 * simply never wake. See context.codex-wake.test.ts.
 */
export function deliverCodexWake(deps: {
  bridge: Pick<CodexAppServerBridge, "adoptExternalRollout" | "binding" | "resumeOwnedSession" | "followUp">
  storage: Pick<Storage, "setCodexRuntime">
  cwd: string
  row: { session_id: string; agent_session_id?: string | null; codex_runtime?: string | null }
  slug: string
  deliveryMessage: string
  deliveryId: string
}): Promise<void> {
  const { bridge, storage, cwd, row, slug, deliveryMessage, deliveryId } = deps
  return (async () => {
    if (row.codex_runtime !== "app-server" && row.agent_session_id) {
      await bridge.adoptExternalRollout({ threadSlug: slug, sessionId: row.session_id, codexThreadId: row.agent_session_id, cwd })
      storage.setCodexRuntime(slug, "app-server")
    }
    const binding = bridge.binding(slug, row.session_id)
    if (!binding || binding.state !== "active") await bridge.resumeOwnedSession(slug, row.session_id)
    await bridge.followUp({ threadSlug: slug, sessionId: row.session_id, text: deliveryMessage, deliveryId })
  })()
}

/**
 * A scheduled wake for an Antigravity thread: a prompt, which joins a running turn or starts one, and
 * reopens a hibernated thread's agent (`session/resume` of the pinned session). A fresh session id (the
 * agent could not resume the old one) is re-pinned so the next resume asks for the right one. Returns the
 * promise so the scheduler owns the retry policy (see deliverCodexWake).
 */
export function deliverAntigravityWake(deps: {
  bridge: Pick<AntigravityBridge, "followUp">
  storage: Pick<Storage, "setAgentSession" | "setExitedIfCurrent">
  cwd: string
  row: Pick<SessionRow, "session_id" | "agent_session_id" | "model" | "effort" | "permission_mode" | "exited" | "runtime_generation">
  slug: string
  deliveryMessage: string
  deliveryId: string
  human?: boolean
}): Promise<void> {
  const { bridge, storage, cwd, row, slug, deliveryMessage, deliveryId, human } = deps
  return bridge.followUp({
    threadSlug: slug, sessionId: row.session_id, cwd, agySessionId: row.agent_session_id ?? null,
    ...antigravityProfileOf(row), text: deliveryMessage, deliveryId, ...(human ? { human: true } : {}),
  }).then((r) => {
    if (r.agySessionId !== row.agent_session_id) storage.setAgentSession(slug, r.agySessionId)
    if (row.exited === 1) storage.setExitedIfCurrent(slug, row.session_id, row.runtime_generation ?? 0, false)
  })
}

/** How long an Antigravity hold is taken as read. The hold reads the thread's whole transcript, 1.5s for
 *  the largest on the maintainer's machine (38 MB), and an idle thread beside a dev server is asked on
 *  every sweep for as long as the server runs. */
const ANTIGRAVITY_HOLD_RECHECK_MS = 5 * 60_000

/** The Antigravity part of the hibernation sweep: its daemons live in the ACP daemon directory. */
export function antigravityHibernationPort(deps: {
  stateDir: string
  cwd: string
  bridge: Pick<AntigravityBridge, "hibernate" | "hibernationHold" | "holdsNoProcess" | "isAsleep" | "wake">
  storage: Pick<Storage, "setAgentSession">
  now?: () => number
}): HibernationBackendDeps {
  const { stateDir, cwd, bridge, storage, now = Date.now } = deps
  const holds = new Map<string, { blockedBy: HibernationBlock; until: number }>()
  return {
    liveDaemons: () => liveAcpDaemonSessionIds(stateDir)
      .map((sessionId) => liveAcpDaemonRecord(stateDir, sessionId))
      .filter((r): r is NonNullable<typeof r> => r !== null)
      .map((r) => ({ sessionId: r.sessionId, createdAt: r.createdAt })),
    retire: ({ threadSlug, sessionId }) => bridge.hibernate(threadSlug, sessionId),
    runtimeHold: (row) => {
      const known = holds.get(row.session_id)
      if (known && now() < known.until) return known.blockedBy
      const blockedBy = bridge.hibernationHold(row.slug, row.session_id, row.agent_session_id)
      if (blockedBy) holds.set(row.session_id, { blockedBy, until: now() + ANTIGRAVITY_HOLD_RECHECK_MS })
      else holds.delete(row.session_id)
      return blockedBy
    },
    settled: (row) => bridge.holdsNoProcess(row.slug, row.session_id),
    asleep: (row) => bridge.isAsleep(row.slug, row.session_id, row.agent_session_id),
    wake: async (row) => {
      const { agySessionId } = await bridge.wake({ threadSlug: row.slug, sessionId: row.session_id, cwd, agySessionId: row.agent_session_id ?? null, ...antigravityProfileOf(row) })
      if (agySessionId !== row.agent_session_id) storage.setAgentSession(row.slug, agySessionId)
    },
  }
}

/**
 * A scheduled wake (awaiting-timer, limit-auto-resume) for a broker-backed Claude thread. The broker
 * has no local process to inject into, so the legacy `resumeThread` path would misfire (it throws
 * outright now); route through the bridge, which reconnects the live daemon's socket or cold-resumes a
 * dead one. Returns the promise so the scheduler owns the retry/supersede policy (see
 * deliverCodexWake for why detaching it loses the wake silently).
 * The worker system prompt is rebuilt for a cold resume, though Claude Code 2.1.318 keeps sending the one
 * the thread started with (workerPrompt.ts), and a live daemon ignores it.
 */
export function deliverClaudeBrokerWake(deps: {
  bridge: Pick<ClaudeAgentBrokerBridge, "followUp">
  slug: string
  cwd: string
  row: { session_id: string; model?: string | null; effort?: string | null; permission_mode?: string | null; sign_off_file?: number | null }
  /** The operator's Settings, for the floor a row with NO persisted mode cold-resumes at (dispatch.ts coldResumePermission). */
  settings: Pick<Settings, "permissionMode"> & ContractSettings
  deliveryMessage: string
  /** Retire the live daemon first — see the bridge's followUp contract and needsFreshProcessForLimit. */
  freshProcess?: boolean
  /** Summarize the conversation first (cold-wake-compaction.ts). */
  compactFirst?: boolean
}): Promise<void> {
  const { bridge, slug, cwd, row, settings, deliveryMessage, freshProcess, compactFirst } = deps
  return bridge.followUp({
    ...claudeResumeOptions(row, cwd, settings),
    threadSlug: slug,
    sessionId: row.session_id,
    text: deliveryMessage,
    freshProcess,
    ...(compactFirst ? { compactFirst } : {}),
    // A wake is not the operator answering: an approval or question card open on this thread stays open,
    // and the wake is read once they have answered it. Without this a timer coming due, a schedule beat
    // or a report held past the mid-turn ceiling DENIED the open approval on the operator's behalf.
    keepOpenCards: true,
  })
}

/**
 * Context construction is atomic to startServer: if any constructor/reconciliation step throws,
 * every already-created timer, observer, bridge, watcher and storage handle drains behind the same
 * bounded lifecycle barrier before the error crosses the ownership boundary.
 */
/**
 * The per-PROJECT half of a shutdown, named so a caller can order it against its own phases.
 *
 * Process-level transports — the HTTP server, the app socket, Vite — belong to
 * the server, not to any one project, and stay with startServer. Everything here belongs to a single
 * AppContext, which is what makes it reusable: today startServer runs these once at exit, and a
 * tenant lifecycle runs the same set when one project is deactivated while others keep serving.
 *
 * Every entry tolerates a MISSING context on purpose. Each shutdown phase is requiredForStorage by
 * default, so a TypeError here would not merely log — it would fail the whole barrier with "could not
 * safely close storage", turning a recoverable startup failure into a wedged one.
 */
export function projectContextCleanups(get: () => AppContext | undefined): {
  tailer: () => void
  subscriptions: () => void
  scheduler: () => Promise<void>
  board: () => Promise<void>
  bridges: () => Promise<void>
  storage: () => void
} {
  return {
    tailer: () => get()?.tailer.stop(),
    subscriptions: () => get()?.stopSubscriptions(),
    scheduler: async () => { await get()?.scheduler.stop() },
    board: async () => { await get()?.board.stop() },
    bridges: async () => { const ctx = get(); if (ctx) await shutdownBridges(ctx) },
    storage: () => get()?.storage.close(),
  }
}

export async function createContext(opts: ContextOptions = {}): Promise<AppContext> {
  const resources: PartialContextResources = {}
  const cleanup = partialContextCleanup(resources)
  try {
    return createContextUnchecked(opts, resources)
  } catch (startupError) {
    const diagnostics: ShutdownDiagnostic[] = []
    const diagnostic = (event: ShutdownDiagnostic) => {
      diagnostics.push(event)
      opts.startup?.cleanupDiagnostic?.(event)
    }
    let barrier = contextCleanupBarrier(cleanup, opts, diagnostic)
    let activeSafety = barrier.whenDrained()
    void activeSafety.catch(() => undefined)
    let cleanupError: unknown
    try {
      await barrier.close()
      await activeSafety
    } catch (error) {
      cleanupError = error
    }
    if (!cleanupError) throw startupError

    let recovery: Promise<void> | null = null
    const fence: ContextStartupFence = {
      whenSafe: () => activeSafety,
      recover: () => {
        if (recovery) return recovery
        barrier = contextCleanupBarrier(cleanup, opts, diagnostic)
        activeSafety = barrier.whenDrained()
        void activeSafety.catch(() => undefined)
        const attempt = barrier.close().then(() => activeSafety)
        recovery = attempt
        void attempt.catch(() => {
          if (recovery === attempt) recovery = null
        })
        return attempt
      },
    }
    throw new ContextStartupError({ startupError, cleanupError, diagnostics, fence })
  }
}

function createContextUnchecked(opts: ContextOptions, resources: PartialContextResources): AppContext {
  const home = opts.home ?? homedir()
  const project = opts.project ?? resolveProject()
  // Per-PROJECT isolation (C3): two frizz instances must never see each other's workers. Everything
  // that could collide now keys on the resolved project's own state dir — this registry DB, the broker
  // daemon's record under `<stateDir>/claude-broker/` and the socket path hashed from it, the
  // app-server record — so isolation follows from resolving the project and there is no separate
  // per-instance runtime identity to derive. (There was one: workers ran under a shared multiplexer
  // server keyed by socket name, whose sessions were all called `frizz-<slug>`, so the socket had to be
  // derived from the stable project id before anything touched it, and a disposable child that re-read
  // it from the environment could move live workers onto another server mid-run.) The launcher/project
  // resolver still performs the crash-safe legacy migration exactly once and pins the result through
  // supervisor/child/reexec ownership.
  const storage = createStorage(opts.database ?? join(project.stateDir, "ui.db"), project.id)
  resources.storage = storage
  retireStoredCompactionDefault(storage)
  // A secret is served from memory through a named pipe (secret-files.ts), so any pipe a previous
  // process left has no writer behind it and would hang its reader: clear them before anything can ask.
  clearSecrets(project.stateDir)
  const bus = new Bus()
  const transcriptChange = new Emitter<string[]>()
  const bootId = randomUUID()
  // Late-bound for the journal observer and tailer callbacks; boot expiry runs before assignment and
  // needs no board edge because the first build reads authoritative pending state directly.
  let board!: BoardManager
  // The same late binding for the tailer's half of that observer: boot expiry answers nothing a tailer
  // that has not primed yet could be holding a permission block for.
  let permissionAnswered: ((slug: string) => void) | undefined
  const contextUnsubscribers: (() => void)[] = []
  let subscriptionsStopped = false
  const stopSubscriptions = () => {
    if (subscriptionsStopped) return
    const failures: { unsubscribe: () => void; error: unknown }[] = []
    for (const unsubscribe of contextUnsubscribers.splice(0).reverse()) {
      try {
        unsubscribe()
      } catch (error) {
        failures.push({ unsubscribe, error })
      }
    }
    if (failures.length > 0) {
      // Preserve failed observers for an explicit recover() attempt while still trying every sibling.
      contextUnsubscribers.push(...failures.map(({ unsubscribe }) => unsubscribe).reverse())
      throw new AggregateError(
        failures.map(({ error }) => error),
        `could not detach ${failures.length} context subscription${failures.length === 1 ? "" : "s"}`,
      )
    }
    subscriptionsStopped = true
  }
  resources.stopSubscriptions = stopSubscriptions
  opts.startup?.afterPhase?.("storage")

  contextUnsubscribers.push(storage.interactions.subscribe((change) => {
    // The DB is project-local, but still verify the explicit protocol owner before publishing. A
    // malformed/future adapter can never leak another project's invalidation onto this server.
    if (change.projectId !== project.id) return
    bus.publish({
      type: "interactions-invalidated",
      slug: change.threadSlug,
      sessionId: change.sessionId,
      interactionId: change.interactionId,
      lifecycle: change.lifecycle,
      recordRevision: change.recordRevision,
    })
    // BEFORE the board hears it: the refresh below must not pair "nothing pending" with a permission
    // block the tailer has not re-read yet (see Tailer.permissionAnswered).
    if (change.lifecycle !== "pending") permissionAnswered?.(change.threadSlug)
    board?.interactionChanged?.(change)
  }))
  storage.interactions.expireDue()
  opts.startup?.afterPhase?.("interaction expiry")

  reconcileAdoptionClaims({ storage, projectDir: project.dir })
  opts.startup?.afterPhase?.("adoption reconcile")
  // Permanent retired tokens are an active fence for pre-upgrade actors only if enforcement is
  // level-triggered. Sweep the durable claim/token ledger periodically so a stale claim is retired
  // within a bounded window even when no restart or new adoption occurs. (The sweep also asks the
  // recovery runtime whether a late token ever materialized as a worker to kill; the production
  // runtime answers "absent" to every such lookup since the cutover, so the ledger is the whole fence.)
  const adoptionReconcileTimer = setInterval(() => {
    try {
      reconcileAdoptionClaims({ storage, projectDir: project.dir, includeFinalized: false })
    } catch {
      // Retain every claim/tombstone and retry next tick; recovery is deliberately fail-closed.
    }
  }, ADOPTION_RECONCILE_INTERVAL_MS)
  adoptionReconcileTimer.unref?.()
  contextUnsubscribers.push(() => clearInterval(adoptionReconcileTimer))

  // Keep the shared Claude quota cache warm (as often as the endpoint allows), independent of any browser
  // poll, so the sidebar chip (and the scheduler's weekly-reset check) always reads a recent value
  // rather than the multi-minute-stale reading a purely read-driven cache served during a fast
  // fleet burn. One cheap endpoint GET, on the same non-blocking background path a stale read kicks;
  // the cross-process lock and the persisted `retryAt` keep N Frizz processes to one request per window. Gated on the
  // same FRIZZ_WAKERS_OFF flag as the scheduler so a disposable adhoc/test stack never touches the real
  // account with the real credential.
  if (process.env.FRIZZ_WAKERS_OFF !== "1") {
    void refreshClaudeQuotaInBackground(opts.claudeBin) // warm immediately so the first read is fresh
    const quotaRefreshTimer = setInterval(() => {
      void refreshClaudeQuotaInBackground(opts.claudeBin)
    }, QUOTA_REFRESH_INTERVAL_MS)
    quotaRefreshTimer.unref?.()
    contextUnsubscribers.push(() => clearInterval(quotaRefreshTimer))
  }

  // Reap this machine's leaked worker aux — verification browsers (agent-browser/chrome-devtools/
  // puppeteer) and MCP/dev servers that daemonized out of a stopped worker's process tree, so nothing
  // else ever collects them. A sweep on startup clears accumulated leaks; the interval catches new
  // orphans (a stopped/crashed thread's browsers) within a bounded window. Reaps ONLY processes whose
  // FRIZZ_THREAD slug has no live claude/codex root; never a session root, never frizz itself, and
  // never a leftover multiplexer server from a pre-cutover frizz (orphan-reaper.ts keeps that one
  // guard deliberately — an operator may still be reading those panes).
  // FRIZZ_ORPHAN_REAPER_OFF disables it for disposable adhoc/test stacks (mirrors FRIZZ_WAKERS_OFF) so a
  // throwaway instance never reaps the real machine's processes. The sweep is machine-wide, so every
  // project's context shares the server's ONE reaper rather than starting its own.
  if (!process.env.FRIZZ_ORPHAN_REAPER_OFF) {
    contextUnsubscribers.push(acquireSharedOrphanReaper({ log: (m) => frizzLog.info("reaper", m) }))
  }
  opts.startup?.afterPhase?.("orphan reaper")
  reconcileSessions(storage)
  opts.startup?.afterPhase?.("session reconcile")
  opts.startup?.afterPhase?.("subscriptions")

  // The agent backends behind the spawn/resume/transcript seam (Codex-support epic). The ClaudeBackend's
  // transcript dir matches the tailer's (defaultLogDir) so foreign-scan + per-session path stay
  // consistent; the CodexBackend uses $CODEX_HOME (default ~/.codex). `backendFor` maps a row's `backend`
  // column to the right one, DEFAULTING to claude for any unset/unknown kind — so a session is codex ONLY
  // when it was dispatched codex, and every claude path is byte-identical to before.
  // Where a worker of THIS project reaches the server, and whose board its frizz tools act on. One
  // process serves N projects but publishes ONE `server.lock` (the launcher's), and an unprefixed
  // `/_frizz/rpc/…` is the launching project by definition — so a tenant's workers need both halves
  // spelled out or their tools either cannot find the port at all or act on the wrong board.
  const frizzMcpTarget: FrizzMcpTarget = {
    stateDir: project.stateDir,
    ...(opts.serverLockPath ? { serverLock: opts.serverLockPath } : {}),
    projectId: project.id,
  }
  const claudeBackend = createClaudeBackend({ logDir: defaultLogDir(project), get claudeBin() { return opts.claudeBin } })
  const codexBackend = createCodexBackend({})
  const acpBackend = createAcpBackend({ stateDir: project.stateDir })
  const opencodeBackend = createOpencodeBackend({ stateDir: project.stateDir })
  const antigravityBackend = createAntigravityBackend({ stateDir: project.stateDir })
  const backendFor = (kind?: string): AgentBackend => (kind === "codex" ? codexBackend : kind === "acp" ? acpBackend : kind === "opencode" ? opencodeBackend : kind === "antigravity" ? antigravityBackend : claudeBackend)
  const codexAppServer = codexAppServerBridgeEnabled()
    ? createCodexAppServerBridge({
        projectId: project.id,
        projectDir: project.dir,
        // The detached app-server daemon's socket + record live under the project state dir, so a
        // later frizz generation can find the app-server this one left running.
        stateDir: project.stateDir,
        // Codex's MCP servers mount PROCESS-wide on the app-server, not per thread, so the descriptor
        // is resolved once here — the codex twin of the per-dispatch resolveFrizzMcp on the claude side.
        frizzMcp: resolveFrizzMcp(frizzMcpTarget),
        // …and only for a thread whose contract taught it the MCP tools. One that predates `frizzctl`
        // keeps its mount even though its next resume hands it the current contract: its history still
        // calls the tools, and a thread only rejoined (mid-turn, or holding a background command) runs
        // on the contract it was loaded with until it is rebuilt.
        mountsMcp: (slug) => workerTaughtMcp(storage.getSession(slug)),
        frizzCli: resolveFrizzCli(frizzMcpTarget),
        // The rest of a worker thread's config — hooks and reasoning summaries — sent with the start
        // and every resume, so a thread that comes back under this server runs on this server's.
        workerConfig: (slug, sessionId) => codexWorkerThreadConfig(sessionId, { ...frizzMcpTarget, slug }, threadKeepsSignOffFile(storage, slug, sessionId)),
        // The worker contract, rebuilt for every resume exactly as dispatch builds it for the start —
        // see codexWorkerBaseInstructions for why a resume that sends none can lose it.
        workerBaseInstructions: (slug, sessionId) => codexWorkerBaseInstructions(sessionId, project.dir, settingsContract(getSettings(storage, home), threadKeepsSignOffFile(storage, slug, sessionId))),
        db: storage.db,
        interactions: storage.interactions,
        codexBin: opts.codexBin,
        // Persist the bridge's lifecycle events so a mid-turn daemon death is diagnosable after the
        // fact. Before this the diagnostic sink was unset and every death — the six-sub-agent loss
        // included — was an unattributable "the thread went quiet." See codex-app-server-diagnostics.ts.
        diagnostic: createCodexDiagnosticSink(project.stateDir, project.id),
        onStatusChange: () => board?.refresh(),
        // Never wake a thread the human has already put away: a restart-recovery nudge is only for a
        // thread that is still open and still theirs to come back to.
        shouldAutoResume: (slug) => {
          const row = storage.getSession(slug)
          return Boolean(row) && row?.state !== "archived" && row?.archived !== 1
        },
        // The operator's sandbox intent, so a COLD `thread/resume` carries it. frizz's registry is the
        // single authority here — `setThreadPermission` persists `permission_mode` on every change,
        // including the ones the eager apply could not deliver — which is what finally makes the
        // "saved for the next resume" copy true. Scoped by session id so a stale binding for a
        // replaced session can never pull a newer row's permission.
        sandboxFor: (slug, sessionId) => {
          const row = storage.getSession(slug)
          if (!row || row.backend !== "codex" || row.session_id !== sessionId) return undefined
          const mode = PermissionMode.safeParse(row.permission_mode)
          // No recorded intent (a row from before permission_mode was stamped) ⇒ send no override at
          // all, so the resume behaves exactly as it did before this existed.
          if (!mode.success) return undefined
          return codexSandbox(mode.data) as CodexSandboxMode
        },
        // Read at every thread/start and cold resume, so the Codex context window the operator picks in
        // Settings reaches the next thread without an app-server restart.
        getSettings: () => getSettings(storage, home),
        // The operator's Codex launch prefix. Unlike the context window it is a property of the PROCESS,
        // so a change reaches the shared app-server by replacing it at the next idle boundary.
        launchPrefix: () => launchPrefixArgv(getSettings(storage, home), "codex", { home, cwd: project.dir, env: codexAppServerEnvironment() }),
      })
    : undefined
  resources.codexAppServer = codexAppServer
  if (codexAppServer) {
    contextUnsubscribers.push(storage.subscribeSessionLifecycle((event) => {
      codexAppServer.releaseSession(
        event.previous.slug,
        event.previous.session_id,
        event.type === "replaced" ? "session-replaced" : "session-deleted",
      )
    }))
  }
  // Rejoin the detached app-server daemon now rather than on first use. A turn that outlived our
  // restart is still running in there, and until we attach its `turn/completed` sits queued and the
  // board's stall grace would card the thread as crashed. Fire-and-forget: codex being unavailable
  // must never hold up (or fail) a boot.
  // A runtime still waiting for its first thread is not brought down by a boot; that first use connects.
  if (!isRuntimeDeferred("codex")) void codexAppServer?.warmUp()
  opts.startup?.afterPhase?.("Codex app-server bridge")

  // The generic ACP bridge. Its agents live in detached daemons (acp-host.ts), so like codex and the
  // Claude broker it warms up: every open thread whose daemon survived the restart is reattached now,
  // in-flight turn adopted, rather than on its next input.
  const acpBridge = createAcpBridge({
    projectId: project.id,
    stateDir: project.stateDir,
    frizzMcp: resolveFrizzMcp(frizzMcpTarget),
    mountsMcp: (slug) => workerTaughtMcp(storage.getSession(slug)),
    frizzCli: resolveFrizzCli(frizzMcpTarget),
    interactions: storage.interactions,
    env: process.env,
    customAgents: () => getSettings(storage, home).acpAgents,
    // Re-sent after the agent compacts and into a fresh session that replaced a lost one (acp-bridge.ts).
    // Today's contract, not the one the thread was born with: that one is gone from the session. A thread
    // born under the MCP contract keeps its mount (mountsMcp above), and its agent is forked with
    // `frizzctl` on PATH like any other (frizzCli above), so the `frizzctl` contract still holds for it.
    contractFor: (slug, sessionId) => acpWorkerContract(sessionId, project.dir, settingsContract(getSettings(storage, home), threadKeepsSignOffFile(storage, slug, sessionId))),
    onStatusChange: () => board?.refresh(),
  })
  resources.acpBridge = acpBridge
  contextUnsubscribers.push(storage.subscribeSessionLifecycle((event) => {
    acpBridge.releaseSession(event.previous.slug, event.previous.session_id, event.type === "replaced" ? "session-replaced" : "session-deleted")
  }))
  // Same predicate as the Claude broker's boot reattach: open, unarchived ACP rows only. Fire-and-forget:
  // one agent that cannot be reached must never hold up (or fail) a boot.
  void acpBridge.warmUp(
    storage.allSessions()
      .filter((row) => row.backend === "acp" && row.state !== "archived" && row.archived !== 1)
      .map((row) => ({ threadSlug: row.slug, sessionId: row.session_id, cwd: project.dir, agentId: row.acp_agent ?? "", modelId: acpModelIdFromModel(row.model), acpSessionId: row.agent_session_id })),
  )

  // The native OpenCode bridge (ARCHITECTURE.md § OpenCode backend). Every project's bridge shares one
  // service and one event stream. It warms up only the threads whose transcript says work is open, so a
  // boot starts no OpenCode service for someone who is not using it.
  const opencodeBridge = createOpencodeBridge({
    projectId: project.id,
    stateDir: project.stateDir,
    frizzCli: resolveFrizzCli(frizzMcpTarget),
    interactions: storage.interactions,
    env: process.env,
    contractFor: (slug, sessionId) => opencodeWorkerContract(sessionId, project.dir, settingsContract(getSettings(storage, home), threadKeepsSignOffFile(storage, slug, sessionId))),
    onDelivered: (slug, deliveryId) => {
      forgetDelivery(storage, slug, deliveryId)
      transcriptChange.emit([slug])
    },
    onStatusChange: () => board?.refresh(),
  })
  resources.opencodeBridge = opencodeBridge
  contextUnsubscribers.push(storage.subscribeSessionLifecycle((event) => {
    opencodeBridge.releaseSession(event.previous.slug, event.previous.session_id, event.type === "replaced" ? "session-replaced" : "session-deleted")
  }))
  opencodeBridge.warmUp(
    storage.allSessions()
      .filter((row) => row.backend === "opencode" && row.state !== "archived" && row.archived !== 1 && row.agent_session_id)
      .map((row) => ({ threadSlug: row.slug, sessionId: row.session_id, cwd: project.dir, opencodeSessionId: row.agent_session_id as string, mode: opencodeModeOf(row.permission_mode), ...(opencodeModelRef(row.model) ? { model: opencodeModelRef(row.model)! } : {}) })),
  )

  // The Antigravity bridge (ARCHITECTURE.md § Antigravity backend). Its agents live in the same detached
  // daemons an ACP agent's do, so it warms up the same way: every open thread whose daemon survived the
  // restart is reattached now. The contract is the session's system prompt, read when one is created.
  const antigravityBridge = createAntigravityBridge({
    projectId: project.id,
    stateDir: project.stateDir,
    accountDir: accountHelper(home).antigravityProfile,
    frizzCli: resolveFrizzCli(frizzMcpTarget),
    interactions: storage.interactions,
    env: process.env,
    contractFor: (slug, sessionId, profile) => antigravityWorkerContract(sessionId, project.dir, antigravityContractOptions(profile.permissionMode, getSettings(storage, home), threadKeepsSignOffFile(storage, slug, sessionId))),
    onStatusChange: () => board?.refresh(),
    liveSubAgents: (slug, sessionId) => {
      if (storage.getSession(slug)?.session_id !== sessionId) return undefined
      const tele = resources.tailer?.get(slug)
      if (!tele || tele.noTranscript) return undefined
      return tele.subAgents.some((agent) => agent.state === "running")
    },
    onSessionPinned: ({ threadSlug, sessionId, agySessionId }) => {
      if (storage.getSession(threadSlug)?.session_id === sessionId) storage.setAgentSession(threadSlug, agySessionId)
    },
  })
  resources.antigravityBridge = antigravityBridge
  contextUnsubscribers.push(storage.subscribeSessionLifecycle((event) => {
    antigravityBridge.releaseSession(event.previous.slug, event.previous.session_id)
  }))
  void antigravityBridge.warmUp(
    storage.allSessions()
      .filter((row) => row.backend === "antigravity" && row.state !== "archived" && row.archived !== 1)
      .map((row) => ({ threadSlug: row.slug, sessionId: row.session_id, cwd: project.dir, agySessionId: row.agent_session_id ?? null, ...antigravityProfileOf(row) })),
  )

  // The consumer for the broker's structured event stream. Until this existed the bridge forwarded
  // every SDK event to a `deps.onEvent` nobody supplied, so the whole stream was dropped and the
  // tailer re-derived the same state by polling the SDK's JSONL off disk on a 1–10s tick. The ingest
  // does not replace that fold — it nudges it (re-read NOW, not on the next tick) and supplies the
  // provider's own turn reading, which the fold may consult but never be overridden by. See
  // backend/claude-runtime-ingest.ts. Created BEFORE the bridge because the bridge takes its handler;
  // its nudge target is the tailer, created below, so `tailer` is late-bound the same way `board` is.
  const claudeRuntimeIngest = claudeBrokerBridgeEnabled() ? createClaudeRuntimeIngest({ nudge: (slug) => tailer.nudge?.(slug) }) : undefined
  resources.claudeRuntimeIngest = claudeRuntimeIngest

  // Claude session-broker bridge — the detached daemon that owns every claude thread's SDK session,
  // and the only claude transport. FRIZZ_CLAUDE_BROKER_BRIDGE="0" turns it off, which leaves a claude
  // dispatch with nothing to run on rather than a second path. Permissions auto-allow for
  // now (matching today's `--permission-mode auto`); dashboard approval routing is the next slice.
  const namedAccountQuota = async (account: ThreadAccount) => namedClaudeQuota(account.name, await accountHelper(home).accountQuota?.(account))
  const claudeBroker = claudeBrokerBridgeEnabled()
    ? createClaudeAgentBrokerBridge({
        onEvent: (slug, sessionId, event) => claudeRuntimeIngest?.onEvent(slug, sessionId, event),
        // The ceiling this thread's daemon was forked with, which stands in for the window Claude Code
        // reports itself (the `context-window` event) on a daemon too old to send one.
        onCompactionWindow: (sessionId, window) => claudeRuntimeIngest?.noteCompactionWindow(sessionId, window),
        requestedPermissionMode: (slug) => storage.getSession(slug)?.permission_mode,
        keepsSignOffFile: (slug, sessionId) => threadKeepsSignOffFile(storage, slug, sessionId),
        // The account a thread was started on, and that account's sign-in, for the threads that have one.
        threadAccount: (slug, sessionId) => {
          const row = storage.getSession(slug)
          return row?.session_id === sessionId ? threadAccountOf(row) : undefined
        },
        credentialDir: accountHelper(home).credentialDir,
        stateDir: project.stateDir,
        // Read at each fork, not now: a server that moves to a newer Claude Code (claude-float.ts) starts
        // new daemons on it, and opts.claudeBin is a live getter for that reason (index.ts).
        executablePath: () => opts.claudeBin ?? "claude",
        // Scoped to THIS project, not to whichever one launched the server — see
        // projectScopedEnvironment. A raw process.env spread is how project A identity would reach
        // project B agent once one process holds both.
        env: projectScopedEnvironment(process.env, {
          projectId: project.id,
          projectDir: project.dir,
          stateDir: project.stateDir,
          ...(project.identityScope ? { identityScope: project.identityScope } : {}),
        }),
        // Route Claude tool-permission escalations to the dashboard approval UI (provider-neutral
        // InteractionStore; the same store + web cards codex approvals use).
        interactions: storage.interactions,
        projectId: project.id,
        // The frizz worker environment — the SDK equivalent of the CLI argv's --plugin-dir / --mcp-config.
        // Computed ONCE here (constant per project) and applied on every broker fork so a broker worker
        // gets the frizz sub-agent profiles, the frizz MCP server (the only one frizz mounts), and the
        // cc-worker hooks. The project's own `.mcp.json` servers are merged in by the broker daemon at each
        // fork (project-mcp-servers.ts): under `--strict-mcp-config` nothing mounts that frizz did not hand over.
        workerEnv: {
          pluginDir: workerPluginDir(),
          ...claudeCliConfig(resolveFrizzCli(frizzMcpTarget)),
          permDir: permRequestDir(project),
          cli: resolveFrizzCli(frizzMcpTarget),
        },
        // Read at every fork, not captured once: the compaction window is a Settings value the drawer
        // can change while the server runs, and the next dispatch or cold resume should carry it.
        getSettings: () => getSettings(storage, home),
        // Which broker threads warmUp() may reattach at boot. Same predicate codex's shouldAutoResume
        // applies: never wake a thread the human has already put away — a boot reattach is only for a
        // thread that is still open and still theirs to come back to. Broker-backed rows only; a
        // pre-cutover claude row has no daemon and a codex row is the other bridge's business.
        ownedSessions: () =>
          storage.allSessions()
            .filter((row) => isBrokerClaudeRow(row) && row.state !== "archived" && row.archived !== 1)
            .map((row) => ({ threadSlug: row.slug, sessionId: row.session_id, cwd: project.dir })),
        // The server log is the right surface for the two diagnostics worth a line — a daemon that died
        // (invisible to the live relay, so the bridge synthesizes it from the dead daemon's own exit
        // record) and an input the daemon threw away. It is what an operator, and the next agent
        // debugging a lost thread, already greps when a thread goes quiet. Which diagnostics qualify and
        // how they read is describeClaudeBrokerDiagnostic's business, so it stays testable on its own.
        onDiagnostic: (slug, _sessionId, diagnostic) => {
          const line = describeClaudeBrokerDiagnostic(diagnostic)
          if (line) frizzLog.warn("broker", `claude broker ${slug}: ${line}`)
          // A LOG LINE IS NOT ENOUGH, and this is where that was learned twice. The line above turned a
          // silent afternoon into one grep; it still left the operator staring at eight gray bubbles with
          // no way to move them. `ageDeliveries` holds an `enqueued` row for a full hour on the premise
          // that "an enqueue record is positive evidence Claude Code holds the message in its own queue"
          // — true of every other enqueue, and precisely false of a REFUSED one, which no one holds.
          //
          // So retire the row the instant the daemon says it threw the message away. Clicking the bubble
          // could not do it: unqueue asks the CURRENT daemon to cancel the id, and the daemon that
          // refused it is by then dead, so the answer is `false` and the operator gets "Too late — that
          // message has already left the queue", which is exactly backwards.
          //
          // …and retiring it must not make the message VANISH, which is what this did until 2026-10-01: it
          // tombstoned the row (`cancelled`), the state for an operator's deliberate unqueue, which keeps the
          // text in the row and renders nothing. The operator's words simply disappeared from the thread.
          // A drop is a send the operator still wants and the agent never got — `failed`, with the text on
          // screen and Retry / Edit / Dismiss under it, exactly like a send whose transport threw. The
          // `dropped` mark keeps a later JSONL record with the same words from re-queueing it (see
          // recordDeliveryDropped). Push the transcript frame too: the ledger is not JSONL bytes, so no
          // tailer tick would carry this change to an open tab.
          const dropped = droppedDeliveryId(diagnostic)
          if (dropped && recordDeliveryDropped(storage, slug, dropped, droppedDeliveryReason(diagnostic))) {
            frizzLog.warn("broker", `claude broker ${slug}: follow-up ${dropped} was dropped by the daemon and is kept for the operator`)
            transcriptChange.emit([slug])
            resources.board?.refresh()
          }
        },
      })
    : undefined
  resources.claudeBroker = claudeBroker

  // The prompt box's MCP menu (mcp-status.ts). Its Claude probe is a real Claude Code process, so it is
  // made on the first read that needs one and closed with the project.
  let claudeMcpProbe: ClaudeMcpProbe | undefined
  const mcp = createMcpService({
    getSession: (slug) => storage.getSession(slug),
    claudeBroker,
    codexAppServer,
    claudeProbe: () => claudeMcpProbe ??= createClaudeMcpProbe({
      projectDir: project.dir,
      executablePath: resolveClaudeExecutableAbsolute(opts.claudeBin ?? "claude"),
      // The environment a worker of THIS project runs with, so `${VAR}` in `.mcp.json` resolves the same.
      env: inheritWorkerEnvironment(projectScopedEnvironment(process.env, {
        projectId: project.id,
        projectDir: project.dir,
        stateDir: project.stateDir,
        ...(project.identityScope ? { identityScope: project.identityScope } : {}),
      })),
      lazyCacheDir: join(frizzRoots().data, "mcp-cache"),
    }),
    claudeSignedIn: async () => (await readClaudeAuthState()) === "authed",
    acpAgentLabel: (id) => acpAgentSpecs(getSettings(storage, home).acpAgents).find((agent) => agent.id === id)?.label,
  })
  contextUnsubscribers.push(() => { void mcp.close(); void claudeMcpProbe?.close() })

  // The new-thread box's `/` menu (router `threadSkills` with a backend). A real Claude Code process too,
  // started the way this project's workers are, so made on the first `/` and closed with the project.
  let claudeSkillsProbeInstance: ClaudeSkillsProbe | undefined
  const claudeSkillsProbe = (): ClaudeSkillsProbe => claudeSkillsProbeInstance ??= createClaudeSkillsProbe({
    projectDir: project.dir,
    executablePath: resolveClaudeExecutableAbsolute(opts.claudeBin ?? "claude"),
    env: inheritWorkerEnvironment(projectScopedEnvironment(process.env, {
      projectId: project.id,
      projectDir: project.dir,
      stateDir: project.stateDir,
      ...(project.identityScope ? { identityScope: project.identityScope } : {}),
    })),
    pluginDir: workerPluginDir(),
  })
  contextUnsubscribers.push(() => { void claudeSkillsProbeInstance?.close() })
  if (claudeBroker) {
    contextUnsubscribers.push(storage.subscribeSessionLifecycle((event) => {
      claudeBroker.releaseSession(
        event.previous.slug,
        event.previous.session_id,
        event.type === "replaced" ? "session-replaced" : "session-deleted",
      )
      // Drop the runtime turn reading with the session it described. A replaced session reuses the
      // slug, so a stale "running" left behind here would be consulted for the NEW session's row.
      claudeRuntimeIngest?.release(event.previous.session_id)
    }))
  }
  // Rejoin every broker daemon this project left running, now rather than on the next dispatch or
  // follow-up. The broker adopted purely lazily, so after a restart a turn still running inside a
  // detached daemon had nobody observing it: its queued events went unread (no ingest reading, no
  // tailer nudge), and — the real bug — a tool-permission escalation raised while frizz was down stayed
  // held in the daemon, so no approval card appeared and the thread read as hung until a human poked
  // it. The daemon re-delivers those pending requests on reconnect; this is what reconnects.
  // Fire-and-forget, exactly like codex's above: a broker being unavailable must never fail or delay a
  // boot.
  void claudeBroker?.warmUp()
  opts.startup?.afterPhase?.("Claude broker bridge")

  // The tailer derives turn/liveness telemetry and, on a state change, asks the board for an
  // OVERLAY-ONLY refresh (tailer changes never alter .frizz content — the full shell-out rebuild
  // here was the source of multi-second RPC stalls). Late-bound `board` breaks the cycle.
  // It ALSO reports, per tick, which sessions' JSONL advanced → fanned out on transcriptChange so the
  // /ws transcript producer can push (no board dependency; the two signals are independent).
  // The thread behind a cross-session message's sender socket (session-peer.ts), searched across every
  // project this process has open — a coordinator in one repo can steer a thread in another.
  const sessionPeerResolver = createSessionPeerResolver({
    findThread: (sessionId) => {
      // This project first and always: the launching project's context is built before the tenant map
      // holds anything, so the map alone would not list it.
      const open = [{ project, storage }, ...(opts.activeTenants?.() ?? []).filter((t) => t.project.id !== project.id)]
      for (const tenant of open) {
        const rows = tenant.storage?.allSessions() ?? []
        const row = rows.find((r) => rowOwnedIds(r).includes(sessionId))
        if (!row) continue
        const shown = resolveSessionTitle(row, undefined)
        return {
          projectId: tenant.project.id,
          project: findProjectById(tenant.project.id, home)?.slug,
          slug: row.slug,
          title: shown.aiTitle || shown.title || row.slug,
        }
      }
      return undefined
    },
    memoryFile: join(frizzRoots().state, "session-peers.json"),
  })
  // Registers the ```question fences the tailer just folded, before the board rebuild it triggers —
  // see createQuestionRegistrar for why this rides the tailer's clock and not the scheduler's.
  let questionRegistrar: ReturnType<typeof createQuestionRegistrar> | undefined
  // One book for all three syncs and the board: see QuestionFaultBook.
  const questionFaults = createQuestionFaultBook()
  const tailer = createTailer({
    project,
    storage,
    bus,
    onCrossSessionMessage: (peer) => void sessionPeerResolver(peer, project.id),
    // A guard that crashed is a guard that was off, and the transcript was the only place it showed.
    onHookFailure: (failure) => frizzLog.warn("hooks", hookFailureLine(failure)),
    backendFor,
    codexModels: () => readCodexModels(undefined, opts.codexVersion),
    // Through refreshSoon, not refresh: a busy worker's events change the board many times a second, and
    // each refresh builds every thread's view (see BOARD_REFRESH_MIN_MS). The sweep rides with the
    // refresh that reads what it registers.
    onChange: () => {
      const sweep = () => {
        try {
          questionRegistrar?.sweep()
        } catch (err) {
          // A registrar failure must never cost the board its refresh.
          frizzLog.warn("server", `question registrar sweep failed: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      if (board.refreshSoon) return board.refreshSoon(sweep)
      sweep()
      board.refresh()
    },
    onTranscriptChange: (slugs) => transcriptChange.emit(slugs),
    // The journal's word on whether a deferred permission request has been answered — the transcript
    // only says so once the approved tool call returns.
    permissionSettled: (slug, sessionId, markerAt) =>
      storage.interactions.settledSince({ projectId: project.id, threadSlug: slug, sessionId }, markerAt),
    // The SDK's own reading of a headless broker session: its turn (so the fold's 5s unknown-stop_reason
    // guess need not run out before a finished turn reaches the queue) and its event count (so a tick
    // can tell the provider has reported activity its own disk write has not caught up with yet).
    runtimeLiveness: claudeRuntimeIngest ? (sessionId) => claudeRuntimeIngest.liveness(sessionId) : undefined,
    // The provider's own report of what each sub-agent/background op is doing, and which ones it says
    // are finished — the payload the protocol used to discard, which is why the tailer had to
    // reconstruct child lifecycle from English prose. See applyRuntimeTasks for the authority split.
    runtimeTasks: claudeRuntimeIngest ? (sessionId) => claudeRuntimeIngest.tasks(sessionId) : undefined,
    // The model's context SIZE for a broker Claude session. Claude names it nowhere on disk, so this
    // is the only path to the context reading's denominator for a Claude row (codex names its own on
    // every token_count and needs nothing here).
    runtimeContextWindow: claudeRuntimeIngest ? (sessionId) => claudeRuntimeIngest.contextWindow(sessionId) : undefined,
    runtimeModelContextWindow: claudeRuntimeIngest ? (sessionId, model) => claudeRuntimeIngest.modelContextWindow(sessionId, model) : undefined,
    // Codex's live background execs, off the app-server item stream. The counterpart of runtimeTasks
    // for the other provider — and the only source there is, since a codex exec's `processId` (the id
    // its × addresses) never reaches the rollout the tailer folds.
    codexBackgroundExecs: codexAppServer ? (slug, sessionId) => codexAppServer.backgroundExecs(slug, sessionId) : undefined,
  })
  resources.tailer = tailer
  questionRegistrar = createQuestionRegistrar({ storage, tailer, log: (message) => frizzLog.info("server", message), faultBook: questionFaults })
  opts.startup?.afterPhase?.("tailer")
  permissionAnswered = (slug) => tailer.permissionAnswered?.(slug)
  // The bridge is the authority on whether a codex app-server TURN is actually running — a rollout
  // frozen by a dead app-server reads "in-flight" forever on its own. Without this the board spins
  // such a thread on `running` and never queues it (live stall 2026-07-22).
  let queuePinnedThreads = getSettings(storage, home).queuePinnedThreads === true
  // Before the first build, under the gate of the probe that writes it (below).
  if (process.env.FRIZZ_WAKERS_OFF !== "1") keepClaudeModels(join(frizzRoots().cache, "claude-models.json"))
  board = createBoard(project, storage, bus, tailer, bootId, {
    queuePinnedThreads: () => queuePinnedThreads,
    questionFaults: (slug) => questionFaults.of(slug),
    codexTurnLiveness: (slug, sessionId) => codexAppServer?.turnLiveness(slug, sessionId),
    // Headless-stall signal for a broker row: the ownerless daemon's record. Absent bridge ⇒ default
    // "alive" so a bridge-less server never falsely crash-cards a broker row (there are none anyway).
    claudeBrokerDaemonAlive: claudeBroker ? (sessionId) => claudeBroker.isDaemonAlive(sessionId) : undefined,
    claudeBrokerLiveness: claudeBroker?.daemonLiveness ? () => claudeBroker.daemonLiveness!() : undefined,
    claudeModels: peekClaudeModels,
    threadsWorking: opts.keepAwake ? (count) => opts.keepAwake!.report(project.id, count) : undefined,
  })
  resources.board = board
  // The pinned runtime's catalogue, resolved once so the board can say which threads run an older edition
  // than their family now resolves to, and so the upgrade at compaction does not wait for a browser to
  // ask for it first. The board re-derives the moment it lands. Same gate as the quota warm-up: a
  // disposable test stack never spawns the runtime on its own.
  contextUnsubscribers.push(onClaudeModelsResolved(() => board.refresh()))
  contextUnsubscribers.push(onQueuePinnedThreads(home, (enabled) => {
    if (queuePinnedThreads === enabled) return
    queuePinnedThreads = enabled
    board.refresh()
  }))
  // TRANSCRIPT SEARCH (transcript-search.ts): while the operator has it on, this project's threads and
  // outside sessions are indexed for the palette and `frizzctl search`, until the project closes.
  contextUnsubscribers.push(attachTranscriptSearch(home, projectTranscriptSources({ project, storage, backendFor, tailer })))
  if (process.env.FRIZZ_WAKERS_OFF !== "1") {
    void readClaudeModels({ claudeBin: opts.claudeBin, cwd: project.dir, log: (message) => frizzLog.warn("server", message) })
    // The same for Codex, so the first picker opened finds a list its pinned runtime wrote.
    void refreshCodexModels({ codexBin: opts.codexBin, codexVersion: opts.codexVersion })
  }
  opts.startup?.afterPhase?.("board watcher")
  const dispatcher = createDispatcher({
    project,
    storage,
    board,
    getSettings: () => getSettings(storage, home),
    get claudeBin() { return opts.claudeBin },
    backendFor,
    codexAppServer,
    acpBridge,
    opencodeBridge,
    antigravityBridge,
    claudeBroker,
    // Auth preflight (claude-auth plan, Slice A): Claude reads its local credential and confirms only
    // a positive signed-out against its CLI (readClaudePreflightAuth — the comment there records why
    // the CLI must not sit on the signed-in path); Codex reads the local auth.json/env. Both block
    // only on a positive "signed-out" — everything else fails open.
    // A runtime with a LAUNCH PREFIX is not gated at all (launchPrefixAwareAuth says why).
    preflightAuth: (kind) =>
      launchPrefixAwareAuth(getSettings(storage, home), kind, () =>
        kind === "codex"
          ? Promise.resolve(readCodexAuthState())
          : readClaudePreflightAuth({ claudeBin: opts.claudeBin, cwd: project.dir })),
    threadAccount: accountHelper(home).threadAccount,
    preflightCodexBinary: () => readCodexBinaryState(opts.codexBin ?? "codex"),
  })

  // COMMAND WATCHES (`frizzctl monitor`): checks run in the project root with the server's own
  // environment — scrubbed of the toolchain injection a provider child is scrubbed of — plus the thread's
  // Frizz identity and `frizzctl` on PATH, so a check may itself call `frizzctl`. Everything about the
  // process and the gate is in command-watch.ts.
  const commandWatches = createCommandWatchService({
    cwd: project.dir,
    monitorOutputDir: join(project.stateDir, "monitors"),
    env: (slug) => {
      const base = sanitizeProviderChildEnvironment(process.env)
      const cli = resolveFrizzCli(frizzMcpTarget)
      if (!cli) {
        return commandWatchEnvironment(base, {
          FRIZZ_STATE_DIR: frizzMcpTarget.stateDir,
          ...(frizzMcpTarget.serverLock ? { FRIZZ_SERVER_LOCK: frizzMcpTarget.serverLock } : {}),
          ...(frizzMcpTarget.projectId ? { FRIZZ_PROJECT_ID: frizzMcpTarget.projectId } : {}),
          FRIZZ_THREAD_SLUG: slug,
        })
      }
      const env = commandWatchEnvironment(base, frizzCliEnv(cli, slug))
      const defined = Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => typeof e[1] === "string"))
      return withFrizzCliOnPath(defined, cli)
    },
  })

  // Durable timer waker + legacy pr/ci compatibility. Reuses the SAME resume path as followUp;
  // boot-safe because it only fires on a condition it witnesses cross.
  // The context this function returns, once it exists: the router binds `threadInbox` onto it after this
  // function has returned, and the scheduler's child-handoff pass delivers through that (below).
  const builtContext: { current?: AppContext } = {}
  const scheduler = createScheduler({
    storage,
    tailer,
    stampSignoffNudgeFrom: true,
    questionFaults,
    commandWatches,
    // CHILD THREADS (scheduler SOURCE 17): the board's verdict on each child's rest, the child's own words,
    // and the steer path that carries them to its parent.
    boardThreads: async () => (await board.snapshot()).threads,
    lastAssistantText: (slug) => readLastAssistantText(project, storage, slug, backendFor),
    // BOARD WATCHES (scheduler SOURCE 19): this board, or another open project's, as its cached snapshot.
    boardOf: async (projectId) => {
      const own = projectId === null || projectId === project.id
      const open = own ? { project, board } : opts.activeTenants?.().find((t) => t.project.id === projectId)
      if (!open) return undefined
      const threads = await open.board.snapshot().then((snap) => snap.threads, () => undefined)
      if (!threads) return undefined
      const entry = findProjectById(open.project.id)
      return { slug: entry?.slug ?? open.project.id, name: open.project.name, own, threads }
    },
    // …and every open board at once, this one first, for a board watch over every board (`--all`).
    allBoards: async () => {
      const opened = [{ project, board }, ...(opts.activeTenants?.() ?? []).filter((t) => t.project.id !== project.id)]
      const out: { id: string; slug: string; name: string; own: boolean; threads: readonly ThreadView[] }[] = []
      for (const open of opened) {
        const threads = await open.board.snapshot().then((snap) => snap.threads, () => undefined)
        if (!threads) continue
        const entry = findProjectById(open.project.id)
        out.push({ id: open.project.id, slug: entry?.slug ?? open.project.id, name: open.project.name, own: open.project.id === project.id, threads })
      }
      return out
    },
    // QUESTIONS BETWEEN THREADS (scheduler SOURCE 21): a thread here owes its answer to one on any open
    // project, this one included, and it is that project's inbox that tells it when none is coming.
    threadAskProject: (projectId) => {
      const own = projectId === project.id
      const open = own ? undefined : opts.activeTenants?.().find((t) => t.project.id === projectId)
      const rows = own ? storage : open?.storage
      const inbox = own ? builtContext.current?.threadInbox : open?.threadInbox
      return rows && inbox ? { id: projectId, slug: findProjectById(projectId)?.slug ?? projectId, storage: rows, inbox } : undefined
    },
    deliverToThread: async (sent) => {
      const inbox = builtContext.current?.threadInbox
      if (!inbox) throw new Error("the router has not bound this project's thread inbox yet")
      return inbox(sent)
    },
    // Second wake source: every thread a subscription window cut off mid-turn gets its own "continue"
    // once that window rolls, over this same delivery path. The quota reader supplies the fallback
    // instant for a weekly limit, whose message text carries a clock but no date; readQuota memoizes,
    // so consulting it per tick costs a live request only every few minutes. Read through the resolved
    // runtimes, as the quota RPC does: a bare call would start whatever `codex` is first on PATH.
    readQuota: () => readQuota({ claudeBin: opts.claudeBin, codexBin: opts.codexBin }),
    // The network-block resume (scheduler): one cached probe shared by every project, so a fleet blocked
    // across projects sends one request per interval, not one per project.
    // A project whose Claude takes a route the probe cannot follow (a proxy, a gateway) sends nothing on its
    // word, so its blocks wait for Continue (workerRouteUnverifiable).
    probeNetwork: async (freshAfterMs) => {
      const observed = await sharedAnthropicProbe.observe(freshAfterMs)
      return { reachable: observed.value, atMs: observed.startedAt }
    },
    latestNetworkProbe: () => {
      const observed = sharedAnthropicProbe.latest()
      return observed && { reachable: observed.value, atMs: observed.startedAt }
    },
    networkRouteUnverifiable: (fresh) => workerRouteUnverifiable(project.dir, Date.now(), fresh === true),
    // The operator's account helper, shared by every project so one wall asks for one handover. With
    // none configured it answers nothing and asks nothing, and limits wait out their windows as before.
    accountHandover: accountHelper(home),
    readAccountQuota: namedAccountQuota,
    codexTurnLiveness: (slug, sessionId) => codexAppServer?.turnLiveness(slug, sessionId),
    // The restart resume (scheduler evalCutOffs): a turn whose newest record predates this boot was cut
    // off by the machine going down.
    machineBootedAtMs,
    restartPacer: sharedRestartPacer,
    // Every project's live limit faults, so a Claude wall one project's thread hit holds the wakes of
    // another project's resting threads on the same account (scheduler.ts THE WALL HOLD).
    limitWalls: sharedLimitWallBook,
    // The only runtime that can answer is the broker: its daemon record is on disk while the daemon
    // lives and is unlinked when it dies (liveBrokerRecords checks the pid), so "did the process that
    // took this wake survive" is one directory read. Codex and any row whose session moved on answer
    // "unknown", which keeps their wakes on the delivered-on-return path they always had.
    wakeRuntimeState: (slug, sessionId) => {
      const row = storage.getSession(slug)
      if (!row || row.session_id !== sessionId || row.backend !== "claude" || row.claude_runtime !== "broker" || !claudeBroker) return "unknown"
      // A record written before this machine booted cannot name a live daemon, however its pid answers:
      // after a power loss the pid can belong to any process now (daemon-identity.ts). Read as dead, so a
      // turn the shutdown cut off is resumed rather than skipped as alive.
      const bootedAtMs = machineBootedAtMs()
      return liveBrokerRecords(project.stateDir).some((r) => r.sessionId === sessionId && !(Date.parse(r.createdAt ?? "") < bootedAtMs)) ? "alive" : "dead"
    },
    resume: (slug, message, deliveryId, wake) => {
      // An answer wake carrying a secret's path: its 15 minutes run from here (rearmSecretsIn).
      rearmSecretsIn(message)
      const deliveryMessage = `${message}\n\n${wakeDeliveryToken(deliveryId)}`
      const row = storage.getSession(slug)
      // Codex wake: deliver over the app-server bridge (adopting a legacy TUI-era rollout first, then
      // reactivating the persisted thread), exactly like the followUp RPC. Codex never used the legacy
      // `resumeThread` path — it is CLAUDE-only, so a codex row must never reach it even when the
      // bridge is absent (only possible in a test context): drop the wake loudly instead of degrading.
      if (row?.backend === "codex") {
        const bridge = codexAppServer
        if (!bridge) {
          process.stderr.write(`[frizz] codex wake for ${slug} dropped: the app-server bridge is unavailable\n`)
          return
        }
        return deliverCodexWake({ bridge, storage, cwd: project.dir, row, slug, deliveryMessage, deliveryId })
      }
      // ACP wake: the same call the followUp RPC makes — the bridge re-opens the session if the child
      // is gone and queues behind a running turn. A fresh session id (the agent could not load the old
      // one) is re-pinned so the next resume asks for the right one.
      if (row?.backend === "acp") {
        return acpBridge.followUp({
          threadSlug: slug, sessionId: row.session_id, cwd: project.dir,
          agentId: row.acp_agent ?? "", modelId: acpModelIdFromModel(row.model), acpSessionId: row.agent_session_id, text: deliveryMessage, deliveryId,
        }).then((r) => {
          if (r.acpSessionId !== row.agent_session_id) storage.setAgentSession(slug, r.acpSessionId)
          if (row.exited === 1) storage.setExitedIfCurrent(slug, row.session_id, row.runtime_generation ?? 0, false)
        })
      }
      if (row?.backend === "opencode") {
        return opencodeBridge.followUp({
          threadSlug: slug, sessionId: row.session_id, cwd: project.dir, opencodeSessionId: row.agent_session_id,
          ...(opencodeModelRef(row.model) ? { model: opencodeModelRef(row.model)! } : {}), mode: opencodeModeOf(row.permission_mode), text: deliveryMessage, deliveryId, delivery: "steer",
        }).then(() => {
          if (row.exited === 1) storage.setExitedIfCurrent(slug, row.session_id, row.runtime_generation ?? 0, false)
        })
      }
      // Antigravity wake: a prompt, which joins a running turn or starts one. A fresh session id (the
      // agent could not resume the old one) is re-pinned so the next resume asks for the right one.
      if (row?.backend === "antigravity") {
        return deliverAntigravityWake({
          bridge: antigravityBridge, storage, cwd: project.dir, row, slug, deliveryMessage, deliveryId,
          ...(wake.answers ? { human: true } : {}),
        })
      }
      // Broker Claude wake: no local process to inject into — deliver over the bridge (reconnect the
      // live daemon or cold-resume a dead one), exactly like the followUp RPC. Never reaches the legacy
      // `resumeThread` path.
      if (row?.backend === "claude" && row.claude_runtime === "broker") {
        if (!claudeBroker) {
          process.stderr.write(`[frizz] claude-broker wake for ${slug} dropped: the session broker is unavailable\n`)
          return
        }
        // The upgrade at compaction, exactly as the followUp RPC takes it (claude-model-upgrade.ts): a
        // wake is the first input after a compaction as often as an operator's message is.
        const upgradeCandidate = claudeUpgradeCandidate({ stateDir: project.stateDir, projectId: project.id, storage, telemetry: tailer.get(slug), bridge: claudeBroker }, row)
        const upgrade = upgradeCandidate
          ? claudeModelUpgradeDue(upgradeCandidate, { catalogue: confirmedClaudeModels(), nowMs: Date.now(), serverStartedAtMs: SERVER_STARTED_AT_MS })
          : undefined
        if (upgrade?.due) frizzLog.info("server", `${slug}: compacted on ${upgrade.from}; this wake starts a fresh worker on ${upgrade.to}`)
        const settings = getSettings(storage, home)
        const compactFirst = !wake.answers && compactBeforeWake({
          telemetry: tailer.get(slug), settings, lastInputAt: claudeBroker.lastInputAt(row.session_id), cacheLeftBehind: wake.cacheLeftBehind, nowMs: Date.now(),
        })
        if (compactFirst) frizzLog.info("server", `${slug}: cache gone and ${Math.round((tailer.get(slug)?.contextTokens ?? 0) / 1000)}K tokens of context; this wake compacts first`)
        return deliverClaudeBrokerWake({
          bridge: claudeBroker,
          slug,
          cwd: project.dir,
          row,
          settings,
          deliveryMessage,
          compactFirst,
          // Recomputed here rather than carried on the delivery: the outbox stores a message, not a
          // runtime decision, and the tail is the live answer to "is this thread still behind a wall
          // its own process is enforcing".
          freshProcess: upgrade?.due === true || needsFreshProcessForLimit(
            tailer.get(slug)?.limitFault,
            Date.now(),
            (tailer.get(slug)?.subAgents ?? []).some((agent) => agent.state === "running"),
          ),
        }).then(() => {
          // A delivered wake resumed the worker (warm or cold), so a deliberate stop the row still
          // records is over — the same correction the followUp RPC makes, for the same reason: no
          // other path ever wrote `exited = 0` back, and a woken thread ran for hours under a column
          // that called it exited (2026-09-03).
          if (row.exited === 1) storage.setExitedIfCurrent(slug, row.session_id, row.runtime_generation ?? 0, false)
        })
      }
      resumeThread(
        { project, storage, board, getSettings: () => getSettings(storage, home), backendFor },
        slug,
        deliveryMessage,
        undefined,
        // Same latch, other transport: a pre-cutover worker that hit the wall needed a relaunch, not a
        // message injected into a process that was refusing input. Nothing reaches this arm with a live
        // transport any more — `resumeThread` throws for every row that can get here — so the flag is
        // carried for the shape of the call, not for a path that runs.
        {
          freshProcess: needsFreshProcessForLimit(
            tailer.get(slug)?.limitFault,
            Date.now(),
            (tailer.get(slug)?.subAgents ?? []).some((agent) => agent.state === "running"),
          ),
        },
      )
    },
  })
  resources.scheduler = scheduler
  // A switch the helper made for ANY project frees this project's limited threads too, so look now.
  contextUnsubscribers.push(onAccountSwitch(home, () => scheduler.kick()))
  opts.startup?.afterPhase?.("wake scheduler")

  // Give back the memory a RESTING thread holds — the `claude` CLI, its broker daemon and whatever MCP
  // servers it started — by retiring its daemon: after five minutes when the daemon says it holds nothing
  // but the conversation, after an hour otherwise (thread-hibernation.ts has the measurements). It is not
  // an end: the transcript is on disk and the next input (an operator message, a fired timer, a recurring
  // prompt, a PR event — all of which route through the bridge's followUp) cold-resumes it with
  // `resume: true`, reading the same prompt cache.
  //
  // An Antigravity thread hibernates the same way (BACKEND_HIBERNATION in thread-hibernation.ts gives
  // every backend's answer): its `agy acp` and daemon stop, and the next input `session/resume`s the
  // session, which brings back the conversation and the contract.
  //
  // Wired here, after the tailer, because the sweep's whole safety predicate is read off it. A backend
  // whose bridge is absent has no daemon to retire, so its port is null.
  // FRIZZ_HIBERNATE_OFF=1 disables it (mirrors FRIZZ_ORPHAN_REAPER_OFF); FRIZZ_HIBERNATE_IDLE_MINUTES
  // moves both thresholds.
  const hibernating: HibernationDeps["backends"] = {
    claude: claudeBroker
      ? {
          liveDaemons: () => liveBrokerRecords(project.stateDir).map((r) => ({ sessionId: r.sessionId, createdAt: r.createdAt })),
          retire: (input) => claudeBroker.retireDaemon(input),
          lastInputAt: (row) => claudeBroker.lastInputAt(row.session_id),
          runtimeHold: (row) => claudeLiveWorkHold(claudeBroker.liveWork(row.slug, row.session_id)),
          settled: (row) => claudeSettled(claudeBroker.liveWork(row.slug, row.session_id)),
          asleep: (row) => claudeBroker.isRetired(row.session_id),
          wake: (row) => claudeBroker.wake({ ...claudeResumeOptions(row, project.dir, getSettings(storage, home)), threadSlug: row.slug, sessionId: row.session_id }),
        }
      : null,
    antigravity: antigravityHibernationPort({ stateDir: project.stateDir, cwd: project.dir, bridge: antigravityBridge, storage }),
  }
  // Not behind the switch below: a thread put to sleep before it was turned off still wakes to a keystroke.
  const typing = createThreadTyping({
    backends: hibernating,
    row: (slug) => storage.getSession(slug),
    telemetry: (slug) => tailer.get(slug),
    log: (m) => frizzLog.info("wake", m),
  })
  if (hibernationEnabled()) {
    contextUnsubscribers.push(startThreadHibernator({
      backends: hibernating,
      typedAt: typing.typedAt,
      rows: () => storage.allSessions(),
      telemetry: (slug) => tailer.get(slug),
      pendingInteractions: (threadSlug, sessionId) =>
        storage.interactions.listPending({ projectId: project.id, threadSlug, sessionId }).length,
      log: (m) => frizzLog.info("hibernate", m),
    }))
    // The project's one Codex app-server, stopped once nothing has run in it for the hour (see the
    // note at the bottom of thread-hibernation.ts).
    if (codexAppServer) {
      contextUnsubscribers.push(startCodexAppServerRetirement({ bridge: codexAppServer, log: (m) => frizzLog.info("hibernate", m) }))
    }
  }
  opts.startup?.afterPhase?.("thread hibernation")

  // Finish a folder rename (project-relocation.ts): retire each daemon still running from the old
  // folder as it comes to rest, and take down the link left there once none is. Not behind the
  // hibernation switch — turning reclamation off must not leave a worker on a folder that has gone.
  contextUnsubscribers.push(startRelocationSweeper({
    stateDir: project.stateDir,
    projectDir: project.dir,
    liveDaemons: () => liveBrokerRecords(project.stateDir).map((r) => ({ sessionId: r.sessionId, createdAt: r.createdAt })),
    otherLiveDaemons: () => liveAcpDaemonSessionIds(project.stateDir)
      .map((sessionId) => liveAcpDaemonRecord(project.stateDir, sessionId))
      .filter((r): r is NonNullable<typeof r> => r !== null)
      .map((r) => ({ sessionId: r.sessionId, createdAt: r.createdAt })),
    rows: () => storage.allSessions(),
    telemetry: (slug) => tailer.get(slug),
    pendingInteractions: (threadSlug, sessionId) =>
      storage.interactions.listPending({ projectId: project.id, threadSlug, sessionId }).length,
    runtimeHold: (row) => claudeLiveWorkHold(claudeBroker?.liveWork(row.slug, row.session_id)),
    ...(claudeBroker ? { retire: (input: { threadSlug: string; sessionId: string; reason: "relocate" }) => claudeBroker.retireDaemon(input) } : {}),
    log: (m) => frizzLog.info("relocate", m),
  }))

  const appContext: AppContext = {
    bootId,
    project,
    bus,
    transcriptChange,
    storage,
    interactions: storage.interactions,
    codexAppServer,
    accountHelper: accountHelper(home),
    spawnQuota: {
      walls: sharedLimitWallBook,
      helper: accountHelper(home),
      read: async (backend, account) => account ? namedAccountQuota(account) : backend === "antigravity" ? antigravityBridge.cachedQuota() : cachedSpawnQuota(backend),
    },
    acpBridge,
    opencodeBridge,
    antigravityBridge,
    claudeBroker,
    claudeRuntimeIngest,
    mcp,
    claudeSkillsProbe,
    board,
    tailer,
    questionFaults,
    dispatcher,
    scheduler,
    probePr: probePrReadable,
    probeIssue: probeIssueReadable,
    probeRun: probeRunReadable,
    commandWatches,
    typing,
    stopSubscriptions,
    endWithContext: (end) => {
      if (subscriptionsStopped) end()
      else contextUnsubscribers.push(end)
    },
    backendFor,
    transcriptSearch: () => transcriptSearchFor(home),
    getSettings: () => getSettings(storage, home),
    setSettings: (s) => setSettings(storage, s, home),
    resetSettings: () => resetSettings(storage, home),
    getDispatchPreferences: (codexModels) => getDispatchPreferences(storage, getSettings(storage, home), home, codexModels),
    hasSavedDispatchPreferences: () => hasSavedDispatchPreferences(storage, getSettings(storage, home), home),
    setDispatchPreference: (update, codexModels) =>
      setDispatchPreference(storage, getSettings(storage, home), home, update, codexModels),
    activeTenants: opts.activeTenants,
    sessionPeerThread: (peer) => sessionPeerResolver(peer, project.id),
    teardownProject: opts.teardownProject,
    openProject: opts.openProject,
    launchProjectId: opts.launchProjectId,
    // Derived from the state dir, never from `homedir()`, so a sandboxed server audits into its own
    // sandbox (the reason serverAddressPathForStateDir exists).
    audit: fileAuditLog(auditLogPathForStateDir(project.stateDir)),
    get claudeBin() { return opts.claudeBin },
    codexBin: opts.codexBin,
    codexVersion: opts.codexVersion,
  }
  builtContext.current = appContext
  return appContext
}
