// The client's view of the server's RPC surface — the ONE declaration every browser call site is
// checked against.
//
// WHY THIS FILE IS SEPARATE FROM rpc.ts (and why it may only contain types + plain data):
// it is compiled a SECOND time, by the server package's typecheck, where `packages/server/src/
// rpc-contract.ts` proves — procedure by procedure — that every declaration below is EXACTLY the
// zod `input`/`output` of the real router. That is the structural gate that replaced the old
// hand-mirroring hazard: a server schema change the client does not satisfy now fails
// `npm run typecheck` instead of surfacing as a runtime toast in the operator's face.
//
// The gate only works while this module stays importable from a NODE program with no DOM lib and no
// browser globals. So: `import type` only, no runtime imports, no `location`/`fetch`/`window`, and
// nothing but the `PROCEDURES` data table as a value. Transport concerns (fetch, RpcCallOpts, the
// Proxy) live in rpc.ts, which is browser-only and never enters the server program.
import type { SetSharedDraftInput, SharedDraft } from "@frizz/shared"
import type {
  UseAccountInput,
  UseAccountResult,
  UpsertOwnLinkInput,
  UpsertOwnLinkResult,
  DropOwnLinkInput,
  DropOwnLinkResult,
  AddOwnHumanTodoInput,
  RemoveOwnHumanTodosInput,
  ListOwnHumanTodosInput,
  OwnHumanTodosResult,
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
  BoardSnapshot,
  BoardState,
  BoardDeltasInput,
  BoardDoneInput,
  SessionSearchInput,
  ThreadSearchInput,
  ThreadSearchResult,
  SessionSearchResult,
  MessageSearchInput,
  MessageSearchResult,
  OpenSessionInput,
  OpenSessionResult,
  BoardDonePage,
  BoardChildrenInput,
  BoardChildrenPage,
  BoardThreadsInput,
  BoardThreadsResult,
  BoardDeltasResult,
  Settings,
  DispatchInput,
  AdoptThreadInput,
  AdoptThreadResult,
  FollowUpInput,
  UnqueueFollowUpInput,
  UnqueueFollowUpResult,
  DismissFailedFollowUpInput,
  DismissFailedFollowUpResult,
  SetHumanTodoInput,
  DeliverQueuedNowInput,
  DeliverQueuedNowResult,
  CompactThreadInput,
  RenameThreadInput,
  AiRenameThreadResult,
  SetThreadPermissionInput,
  SetThreadPermissionResult,
  ThreadProfileOptionsInput,
  ThreadSkillsInput,
  ThreadSkillsResult,
  McpStatusInput,
  McpReloadInput,
  McpReloadResult,
  McpStatusResult,
  McpSignInInput,
  McpSignInResult,
  McpSignInAttemptInput,
  McpSignInPollResult,
  McpSignInFinishInput,
  ThreadProfileOptionsResult,
  SetThreadProfileInput,
  SetThreadProfileResult,
  UpgradeThreadModelInput,
  UpgradeThreadModelResult,
  SetThreadRecurringPromptInput,
  SetOwnThreadRecurringPromptInput,
  SetOwnThreadRecurringPromptResult,
  SetOwnThreadTitleInput,
  AskThreadInput,
  AskThreadResult,
  ReplyThreadAskInput,
  ReplyThreadAskResult,
  SteerThreadInput,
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
  ForkThreadInput,
  ForkThreadResult,
  AskAsideInput,
  AskAsideResult,
  AsideRunInput,
  AsideRunView,
  ThreadAsidesInput,
  ThreadAsidesResult,
  SetOwnThreadTitleResult,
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
  OwnThreadActivityResult,
  ListThreadsInput,
  ListThreadsResult,
  FindThreadsInput,
  FindThreadsResult,
  FindDecisionsInput,
  FindDecisionsResult,
  SearchTranscriptsInput,
  SearchTranscriptsResult,
  ReadThreadInput,
  ThreadReading,
  ControlThreadInput,
  ControlThreadResult,
  AddOwnBoardWatchInput,
  AddOwnBoardWatchResult,
  DropOwnBoardWatchInput,
  DropOwnBoardWatchResult,
  ListOwnBoardWatchesInput,
  OwnBoardWatchesResult,
  AddOwnThreadWatchInput,
  AddOwnThreadWatchResult,
  DropOwnThreadWatchInput,
  DropOwnThreadWatchResult,
  ListOwnThreadWatchesInput,
  OwnThreadWatchesResult,
  OwnThreadTimersResult,
  SetThreadPinnedInput,
  EditThreadLabelsInput,
  EditThreadLabelsResult,
  ReorderPinnedThreadsInput,
  PlacePinnedThreadsInput,
  SetThreadSnoozeInput,
  TranscriptMessage,
  TranscriptPage,
  ThreadFiles,
  TranscriptEarlierInput,
  TranscriptInput,
  GithubStatus,
  GithubAccount,
  GithubListResult,
  GithubBatchInput,
  GithubBatchResult,
  GithubRefPreviewResult,
  ClaudeModel,
  ChangelogResult,
  CodexModel,
  AcpAgent,
  OpencodeModels,
  AntigravityModels,
  ThreadAccounts,
  AntigravityModelsInput,
  AntigravityQuotaInput,
  AcpAgentModels,
  AcpAgentModelsInput,
  ProviderQuota,
  OpencodeUsage,
  QuotaSnapshot,
  MachineStatus,
  AuthSnapshot,
  AccountLogoutInput,
  AccountLogoutResult,
  AccountLoginStatus,
  AccountLoginStartInput,
  AccountLoginAttemptInput,
  AccountLoginSubmitInput,
  AccountLoginSubmitResult,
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
  ProjectCard,
  ProjectIconChoices,
  ProjectRailCounts,
  ThreadLocation,
  DirectoryPickResult,
  FolderListing,
  ProjectAddResult,
  ProjectPickResult,
  FolderRow,
  AddOwnPrWatchInput,
  AddOwnCommandWatchInput,
  AddOwnCommandWatchResult,
  DropOwnCommandWatchInput,
  DropOwnCommandWatchResult,
  ListOwnCommandWatchesInput,
  OwnCommandWatchesResult,
  AddOwnMonitorInput,
  AddOwnMonitorResult,
  AddOwnWatchInput,
  AddOwnWatchResult,
  DropOwnWatchInput,
  DropOwnWatchResult,
  AskInput,
  AskResult,
  MarkOwnDoneInput,
  MarkOwnDoneResult,
  SaveSignOffInput,
  SaveSignOffResult,
  SignOffVersionInput,
  SignOffVersionResult,
  UnaskInput,
  UnaskResult,
  AnswerQuestionsInput,
  AnswerQuestionsResult,
  DismissQuestionsInput,
  DismissQuestionsResult,
  ThreadSettledQuestionsResult,
  ThreadRegisteredDoneResult,
  AddOwnPrWatchResult,
  DropOwnPrWatchInput,
  DropOwnPrWatchResult,
  ListOwnPrWatchesInput,
  OwnPrWatchesResult,
  RuntimeDownloadChip,
} from "@frizz/shared"

// Per-call transport options — declared here (not in rpc.ts) only because two procedures name it in
// their signature. It is a CLIENT-side extension: the drift gate compares `Parameters<…>[0]`, so an
// extra trailing optional argument is deliberately invisible to it.
/** A monitor's drawer (`monitorOutput`): its script, everything it printed, and how it ended. */
/** The apps the OS offers for a local file (server/local-file-apps.ts). `icon` is a PNG data URI. */
export interface LocalFileApps {
  apps: { path: string; name: string; icon?: string }[]
  defaultApp: string | null
  reveal: { label: string; icon?: string }
}

export interface MonitorOutput {
  command: string | null
  description: string | null
  output: string
  truncated: boolean
  state: "running" | "ended" | "gone"
  ended: string | null
  events: number
  startedAt: string | null
  stoppable: boolean
  /** A CHECK's own readings (`frizzctl monitor add --every`); null on a persistent monitor. The output above
   *  is then what its last check printed. Absent from a server that predates checks opening a drawer. */
  check?: {
    every: string
    runs: number
    expiresAt: string
    lastRun: { at: string; outcome: "exit" | "timeout" | "signal" | "error"; exitCode: number | null } | null
  } | null
}

/** A timer's drawer (`threadTimer`): what it is for, when it fires, and the prompt it will deliver. */
export interface ThreadTimerDetail {
  id: string
  description: string | null
  prompt: string
  fireAt: string
  createdAt: string
  settledAt: string | null
  state: "armed" | "fired" | "cancelled"
}

export interface RpcCallOpts {
  signal?: AbortSignal
  /** A write sent as the page goes away: the browser finishes it after the page is gone. */
  keepalive?: boolean
}

export interface Api {
  board(): Promise<BoardSnapshot>
  // The board and the (seq, boot) it reflects: what a page reads before resuming /ws from that seq.
  boardState(): Promise<BoardState>
  // The deltas after (bootId, seq), or `resync`: the Console's poll for a project whose /ws never opened.
  boardDeltas(input: BoardDeltasInput): Promise<BoardDeltasResult>
  // The Done threads the board read left out (BoardSnapshot.olderDone): a page after a cursor, or a search.
  boardDone(input: BoardDoneInput): Promise<BoardDonePage>
  // Threads by slug, whatever the board read held: a route or a link to a Done thread it left out.
  boardThreads(input: BoardThreadsInput): Promise<BoardThreadsResult>
  // The resting children of Done threads the board read left out: a thread's as it is shown, or a search.
  boardChildren(input: BoardChildrenInput): Promise<BoardChildrenPage>
  // The threads of every OTHER open project, by name: what the palette finds past a project page's board.
  searchThreads(input: ThreadSearchInput): Promise<ThreadSearchResult>
  // The outside sessions the board does not show, by title: the palette's older sessions.
  searchSessions(input: SessionSearchInput): Promise<SessionSearchResult>
  searchMessages(input: MessageSearchInput): Promise<MessageSearchResult>
  // Put one of them on the board; `slug` is the thread it is drawn as.
  openSession(input: OpenSessionInput): Promise<OpenSessionResult>
  threadBody(input: { slug: string }): Promise<{ markdown: string }>
  threadTranscript(input: TranscriptInput): Promise<TranscriptPage>
  // The latest page's file groups alone: the Focus Rail's refresh when the socket keeps the messages current.
  threadFiles(input: { slug: string }): Promise<ThreadFiles>
  threadTranscriptEarlier(input: TranscriptEarlierInput): Promise<TranscriptPage>
  // The thread's answered registered questions, which the transcript keeps drawing where they stood.
  threadSettledQuestions(input: { slug: string }): Promise<ThreadSettledQuestionsResult>
  // The thread's registered completion whole, for an archived thread whose board view carries its head.
  threadRegisteredDone(input: { slug: string }): Promise<ThreadRegisteredDoneResult>
  // `steerable` is the server's answer to "can this child be prompted right now" — a broker-backed
  // claude thread's own live Agent-tool child, and nothing else. The drawer renders its prompt box
  // if and only if this is true; the client never re-derives the policy.
  subAgentTranscript(input: { slug: string; id: string }): Promise<{ messages: TranscriptMessage[]; state: "running" | "stale" | "done" | "gone"; steerable: boolean; steerNote: string | null; stoppable: boolean; stopNote: string | null; lastActivityAt?: string; context?: { tokens: number; window: number }; outcome?: "completed" | "failed" | "killed"; startedAt?: string; finishedAt?: string; model?: string }>
  // Deliver a steer INTO one running sub-agent's own conversation (not the thread's main turn).
  // Throws when the child settled first — see the router's subAgentSteer for why that must fail loudly.
  subAgentSteer(input: { slug: string; id: string; message: string; deliveryId?: string }): Promise<{ delivered: boolean }>
  // Ends the child AND its whole live subtree — a stop names one task, and the provider's registry is
  // flat, so anything less orphans the grandchildren. `descendantsStopped` counts the extra tasks
  // ended; `note` narrates the fan-out, including any descendant that could NOT be stopped.
  subAgentStop(input: { slug: string; id: string }): Promise<{ stopped: boolean; descendantsStopped: number; note: string | null }>
  backgroundShellOutput(input: { slug: string; id: string }): Promise<{ command: string | null; output: string; truncated: boolean; events: { text: string; at: string | null }[] | null; eventsDropped: number; state: "running" | "done" | "gone"; stoppable: boolean; stopNote: string | null }>
  monitorOutput(input: { slug: string; id: string }): Promise<MonitorOutput>
  stopMonitor(input: { slug: string; id: string }): Promise<{ stopped: boolean }>
  threadTimer(input: { slug: string; id: string }): Promise<ThreadTimerDetail | null>
  // The ops strip's live output counter, batched over every shell row it is showing. `lines: null` is
  // "no readable output yet" (a shell still between its tool_use and its launch ack) — never zero, and
  // never an omission, which would stop the poll before the path ever arrived.
  backgroundShellActivity(input: { slug: string; ids: string[] }): Promise<{ shells: { id: string; lines: number | null; running: boolean }[] }>
  // The × on a live sub-agent / background-shell row. It MEANS stop: the server tries the real
  // provider control first and only then retires the row. `stopped` says whether work was actually
  // terminated; `note` is why it could not be, when there is a reason worth telling the operator —
  // without it the row would vanish while the child kept running, which is the whole bug this
  // endpoint replaced. `dismissed:false` when the id was no longer live to retire. The stop covers the
  // child's whole live SUBTREE (`descendantsStopped` counts the rest), because stopping only the named
  // row left its grandchildren running and still reporting into this thread.
  stopBackgroundOp(input: { slug: string; id: string }): Promise<{ stopped: boolean; dismissed: boolean; note: string | null; descendantsStopped: number }>
  // Scoped typed requests are read/answered only for the current registered session. There is
  // deliberately no browser create method: provider adapters alone can journal a request.
  pendingInteractions(input: ListInteractionsInput): Promise<ListInteractionsResult>
  interactionGet(input: GetInteractionInput): Promise<GetInteractionResult>
  interactionResolve(input: ResolveInteractionInput): Promise<ResolveInteractionResult>
  interactionCancel(input: CancelInteractionInput): Promise<CancelInteractionResult>
  dispatch(input: DispatchInput): Promise<{ slug: string; sessionId: string }>
  adoptThread(input: AdoptThreadInput): Promise<AdoptThreadResult>
  // `opts` carries the send deadline. A follow-up is the one mutation that can be held open
  // indefinitely by a server-side wait, and it runs inside a per-slug FIFO — see
  // lib/eagerComposerSubmission.ts DELIVERY_SEND_TIMEOUT_MS for what that costs without one.
  followUp(input: FollowUpInput, opts?: RpcCallOpts): Promise<void>
  unqueueFollowUp(input: UnqueueFollowUpInput): Promise<UnqueueFollowUpResult>
  // The × (and Edit) on a FAILED send's bubble — see DismissFailedFollowUpInput.
  dismissFailedFollowUp(input: DismissFailedFollowUpInput): Promise<DismissFailedFollowUpResult>
  // The ↑ on a queued bubble: stop waiting and make the worker read what is already queued. No message
  // payload — see DeliverQueuedNowInput.
  deliverQueuedNow(input: DeliverQueuedNowInput): Promise<DeliverQueuedNowResult>
  // "Compact now" in the context meter's hover panel — see CompactThreadInput.
  compactThread(input: CompactThreadInput): Promise<void>
  setThreadPermission(input: SetThreadPermissionInput): Promise<SetThreadPermissionResult>
  threadProfileOptions(input: ThreadProfileOptionsInput): Promise<ThreadProfileOptionsResult>
  // The composer's `/` typeahead: the thread's invocable skills, as its own harness reports them.
  // Any failure (no live session, a legacy row) means "no suggestions", never a surfaced error.
  threadSkills(input: ThreadSkillsInput): Promise<ThreadSkillsResult>
  mcpStatus(input: McpStatusInput): Promise<McpStatusResult>
  mcpReload(input: McpReloadInput): Promise<McpReloadResult>
  mcpSignIn(input: McpSignInInput): Promise<McpSignInResult>
  mcpSignInPoll(input: McpSignInAttemptInput): Promise<McpSignInPollResult>
  mcpSignInFinish(input: McpSignInFinishInput): Promise<McpSignInPollResult>
  mcpSignInCancel(input: McpSignInAttemptInput): Promise<McpSignInPollResult>
  setThreadProfile(input: SetThreadProfileInput): Promise<SetThreadProfileResult>
  upgradeThreadModel(input: UpgradeThreadModelInput): Promise<UpgradeThreadModelResult>
  markRead(input: { slug: string }): Promise<void>
  // Opening a thread records read/seen telemetry only. Queue membership is lifecycle-driven and is
  // never cleared by viewing a resting thread. No-op for a foreign thread (no registry row).
  threadSeen(input: { slug: string }): Promise<void>
  threadTyping(input: { slug: string; sessionId: string }): Promise<void>
  // The ONLY writer of a session thread's open|archived lifecycle (the done fence mutates nothing).
  setThreadState(input: { slug: string; state: "open" | "archived" }): Promise<void>
  // Completes an inactive session immediately. A live provider shell reports that confirmation is
  // required; the caller must opt into its termination before the row can move to Done. `hold` carries
  // WHY it declined — the executing turn and/or the named live sub-agents/shells — for the dialog to name.
  // `sessionId` binds the click to the session the tab was looking at: a stale tab fails closed rather
  // than completing whatever now owns the slug.
  completeThread(input: { slug: string; sessionId: string; terminateLive?: boolean }): Promise<{ needsConfirmation: boolean; hold?: CompletionHold }>
  setThreadSnooze(input: SetThreadSnoozeInput): Promise<void>
  // Pin/unpin the thread out of the rail's band system (the pinned band at the top of the rail).
  setThreadPinned(input: SetThreadPinnedInput): Promise<void>
  editThreadLabels(input: EditThreadLabelsInput): Promise<EditThreadLabelsResult>
  // The pinned band's new order after a drag, top first.
  reorderPinnedThreads(input: ReorderPinnedThreadsInput): Promise<void>
  // One project's share of a drag in All projects' pinned band: its moved threads' new instants.
  placePinnedThreads(input: PlacePinnedThreadsInput): Promise<void>
  // THE RECURRING PROMPT, armed entirely from the Goal panel: one text, and up to two triggers
  // (every rest, and/or every N minutes). Text, triggers and cadence travel together — they are one row.
  setThreadRecurringPrompt(input: SetThreadRecurringPromptInput): Promise<void>
  // The WORKER-facing counterpart, called by `frizzctl goal` rather than by this client.
  // Declared here because rpc-contract.ts proves the two procedure NAME SETS are equal — an RPC the
  // client cannot name is one nothing checks the shape of. No browser call site uses it.
  setOwnThreadRecurringPrompt(input: SetOwnThreadRecurringPromptInput): Promise<SetOwnThreadRecurringPromptResult>
  // The READ half of the same tool (`action: "get"`), so a worker can see the row before it overwrites
  // it — after a compaction, or after the human edited the text in the Goal panel.
  getOwnThreadRecurringPrompt(input: GetOwnThreadRecurringPromptInput): Promise<OwnThreadRecurringPromptResult>
  // THE WORKER NAMING ITS OWN THREAD, called by `frizzctl title`. Declared here for the drift gate
  // alone — the browser's rename verbs are `renameThread` / `aiRenameThread`, which lock the name.
  setOwnThreadTitle(input: SetOwnThreadTitleInput): Promise<SetOwnThreadTitleResult>
  // ONE WORKER MESSAGING ANOTHER THREAD, called by `frizzctl steer`. Declared here for the drift gate
  // alone — the browser's own message into a thread is `followUp`.
  steerThread(input: SteerThreadInput): Promise<SteerThreadResult>
  askThread(input: AskThreadInput): Promise<AskThreadResult>
  replyThreadAsk(input: ReplyThreadAskInput): Promise<ReplyThreadAskResult>
  takeoverThread(input: TakeoverThreadInput): Promise<TakeoverThreadResult>
  // ONE WORKER STARTING A THREAD ON ANOTHER PROJECT'S BOARD, called by `frizzctl spawn-thread --project`.
  // Declared here for the drift gate alone — the browser starts a thread with `dispatch`.
  spawnThread(input: SpawnThreadInput): Promise<SpawnThreadResult>
  agentQuota(input: { from: string; backend: "claude" | "codex"; model?: string }): Promise<{ refused?: string }>
  spawnChild(input: SpawnChildInput): Promise<SpawnChildResult>
  adoptChildThread(input: ReparentThreadInput): Promise<AdoptChildThreadResult>
  promoteChildThread(input: ReparentThreadInput): Promise<PromoteChildThreadResult>
  forkThread(input: ForkThreadInput): Promise<ForkThreadResult>
  askAside(input: AskAsideInput): Promise<AskAsideResult>
  asideRun(input: AsideRunInput): Promise<AsideRunView>
  threadAsides(input: ThreadAsidesInput): Promise<ThreadAsidesResult>
  // THE PR WATCHER REGISTRY, called by `frizzctl watch-pr` rather than by this client. Declared here
  // for the same reason as its neighbours: rpc-contract.ts proves the two procedure NAME SETS are equal,
  // so an RPC the client cannot name is one nothing checks the shape of. No browser call site uses these.
  addOwnPrWatch(input: AddOwnPrWatchInput): Promise<AddOwnPrWatchResult>
  dropOwnPrWatch(input: DropOwnPrWatchInput): Promise<DropOwnPrWatchResult>
  listOwnPrWatches(input: ListOwnPrWatchesInput): Promise<OwnPrWatchesResult>
  // THE COMMAND WATCHES, called by `frizzctl monitor`. Declared for the drift gate, like the PR
  // watchers above; no browser call site uses them.
  addOwnCommandWatch(input: AddOwnCommandWatchInput): Promise<AddOwnCommandWatchResult>
  dropOwnCommandWatch(input: DropOwnCommandWatchInput): Promise<DropOwnCommandWatchResult>
  listOwnCommandWatches(input: ListOwnCommandWatchesInput): Promise<OwnCommandWatchesResult>
  // THE MONITORS, called by `frizzctl monitor add --persistent` (its drop and list are the command watch's own).
  addOwnMonitor(input: AddOwnMonitorInput): Promise<AddOwnMonitorResult>
  // THE WORKER'S OWN WATCHES on its own running work, called by `frizzctl watch` / `unwatch`. Same
  // story as the PR watchers above: declared for the drift gate, never called from the browser.
  addOwnWatch(input: AddOwnWatchInput): Promise<AddOwnWatchResult>
  upsertOwnLink(input: UpsertOwnLinkInput): Promise<UpsertOwnLinkResult>
  dropOwnLink(input: DropOwnLinkInput): Promise<DropOwnLinkResult>
  // THE HUMAN'S TO-DO LIST, ONE STEP AT A TIME, called by `frizzctl todo`. Declared for the drift gate;
  // the browser ticks boxes with setHumanTodo and never calls these.
  addOwnHumanTodo(input: AddOwnHumanTodoInput): Promise<OwnHumanTodosResult>
  removeOwnHumanTodos(input: RemoveOwnHumanTodosInput): Promise<OwnHumanTodosResult>
  listOwnHumanTodos(input: ListOwnHumanTodosInput): Promise<OwnHumanTodosResult>
  shareFile(input: ShareFileInput): Promise<ShareFileResult>
  listShares(input: ListSharesInput): Promise<ListSharesResult>
  revokeShare(input: RevokeShareInput): Promise<RevokeShareResult>
  addOwnWorktree(input: AddOwnWorktreeInput): Promise<AddOwnWorktreeResult>
  dropOwnWorktree(input: DropOwnWorktreeInput): Promise<DropOwnWorktreeResult>
  listOwnWorktrees(input: ListOwnWorktreesInput): Promise<OwnWorktreesResult>
  dropOwnWatch(input: DropOwnWatchInput): Promise<DropOwnWatchResult>
  // THE WORKER'S REGISTERED QUESTIONS. `ask`/`unask` are the worker's and are declared here for the
  // drift gate alone; the two below ARE called from the browser — they are what the question card does.
  ask(input: AskInput): Promise<AskResult>
  unask(input: UnaskInput): Promise<UnaskResult>
  // The worker's gated completion verb. Declared here for the drift gate's sake — the browser never
  // calls it, exactly as it never calls `ask`.
  markOwnDone(input: MarkOwnDoneInput): Promise<MarkOwnDoneResult>
  // `frizzctl signoff` (shared sign-off-file.ts); the browser only reads what a saved version changed.
  saveSignOff(input: SaveSignOffInput): Promise<SaveSignOffResult>
  signOffVersion(input: SignOffVersionInput): Promise<SignOffVersionResult>
  // The card's Send: every question it holds an answer for, in ONE call, because a per-question send
  // would half-wake a turn.
  answerQuestions(input: AnswerQuestionsInput): Promise<AnswerQuestionsResult>
  // The card's ×. It never wakes the worker — the human dismissing questions is almost always
  // dismissing several in a row, so a wake per click would be a turn per click; the worker is told at
  // its next wake instead. Refused server-side for a danger-tagged question, which the card also does
  // not offer it on.
  dismissQuestions(input: DismissQuestionsInput): Promise<DismissQuestionsResult>
  // THE SUPERSEDED WORKER PROCEDURES, declared here only so the drift gate can see them. A worker's MCP
  // server outlives every frizz restart, so a session dispatched before the stop hook and the heartbeat
  // merged is still POSTing these names; the router aliases them onto the one recurring-prompt row
  // (`applyLegacyWorkerTrigger`). No browser call site uses them, and none should — the gate proves the
  // two procedure NAME SETS are equal, so an alias the client cannot name is an alias nothing checks.
  setOwnThreadStopHook(input: SetOwnThreadStopHookInput): Promise<void>
  setOwnThreadHeartbeat(input: SetOwnThreadHeartbeatInput): Promise<void>
  setThreadHeartbeat(input: SetOwnThreadHeartbeatInput): Promise<void>
  // THE ONE-OFF TIMERS, called by `frizzctl timer` rather than by this client. Declared here for the
  // same reason as the worker procedures above — the drift gate proves the two procedure NAME SETS are
  // equal, so an RPC the client cannot name is one nothing checks the shape of. All three are mutations
  // because the worker's MCP server POSTs every call; `listOwnThreadTimers` reads nothing and is one
  // anyway. No browser call site uses them.
  setOwnThreadTimer(input: SetOwnThreadTimerInput): Promise<SetOwnThreadTimerResult>
  cancelOwnThreadTimer(input: CancelOwnThreadTimerInput): Promise<CancelOwnThreadTimerResult>
  listOwnThreadTimers(input: ListOwnThreadTimersInput): Promise<OwnThreadTimersResult>
  listOwnThreadActivity(input: ListOwnThreadActivityInput): Promise<OwnThreadActivityResult>
  ownInbox(input: OwnInboxInput): Promise<OwnInboxResult>
  // `frizzctl threads` — a worker's read of a board; the browser has the board itself.
  listThreads(input: ListThreadsInput): Promise<ListThreadsResult>
  // `frizzctl threads --find` — a worker's search of every board by a thread's name.
  findThreads(input: FindThreadsInput): Promise<FindThreadsResult>
  findDecisions(input: FindDecisionsInput): Promise<FindDecisionsResult>
  searchTranscripts(input: SearchTranscriptsInput): Promise<SearchTranscriptsResult>
  // `frizzctl thread`: one thread read whole, for an orchestrator thread (server thread-reading.ts).
  readThread(input: ReadThreadInput): Promise<ThreadReading>
  // `frizzctl archive|pin|rename|snooze|goal --thread|answer|manage`: thread-management controls across projects.
  controlThread(input: ControlThreadInput): Promise<ControlThreadResult>
  // `frizzctl watch-board`: a worker's wait on a board (server board-watch.ts).
  addOwnBoardWatch(input: AddOwnBoardWatchInput): Promise<AddOwnBoardWatchResult>
  dropOwnBoardWatch(input: DropOwnBoardWatchInput): Promise<DropOwnBoardWatchResult>
  listOwnBoardWatches(input: ListOwnBoardWatchesInput): Promise<OwnBoardWatchesResult>
  addOwnThreadWatch(input: AddOwnThreadWatchInput): Promise<AddOwnThreadWatchResult>
  dropOwnThreadWatch(input: DropOwnThreadWatchInput): Promise<DropOwnThreadWatchResult>
  listOwnThreadWatches(input: ListOwnThreadWatchesInput): Promise<OwnThreadWatchesResult>
  // Snooze until activity: out of the queue until something new on the thread needs its human, or they come
  // back to it. `sessionId` binds the click to the session the tab was looking at.
  snoozeAwaitingBackground(input: { slug: string; sessionId: string }): Promise<void>
  // One box on the human's to-do list. Sends nothing to the worker.
  setHumanTodo(input: SetHumanTodoInput): Promise<void>
  // Hard-delete: drop a stalled/exited phantom's registry row and tombstone its transcript id.
  // Refused for a genuinely live session — archive that one instead.
  forgetThread(input: { slug: string }): Promise<void>
  openExternal(input: { url: string }): Promise<void>
  // `with` and `app`: the reader's Open menu, overriding the opener preference for this one open. `app` must
  // be one `localFileApps` offers for the file.
  openLocalFile(input: { path: string; image?: boolean; with?: "system" | "reveal"; app?: string }): Promise<{ action: "opened" | "copy"; path: string; revealed?: boolean }>
  // The apps the OS says can open a file (macOS only; elsewhere `apps` is empty), the default first.
  localFileApps(input: { path: string }): Promise<LocalFileApps>
  // A disk-local Markdown file's source, for the built-in reader drawer. Openable-root gated and
  // extension-locked server-side; `truncated` marks a file cut at the read ceiling.
  localMarkdown(input: { path: string }): Promise<{ path: string; markdown: string; truncated: boolean }>
  // Any file's source, for the /full viewer and a phone's reader. `binary` (no text) says Frizz cannot show
  // it as text, which a click routes on; `modifiedAt` is its mtime in ms.
  localFile(input: { path: string }): Promise<{ path: string; text: string; truncated: boolean; binary: boolean; modifiedAt: number }>
  // Classify path references (as they appear in inline code) → canonical openable path, or null when the
  // candidate doesn't resolve to a real file under the server's openable roots. Drives clickable inline code.
  resolveLocalPaths(input: { paths: string[] }): Promise<{ resolved: { input: string; path: string | null }[] }>
  markComplete(input: { slug: string }): Promise<void>
  setThreadStatus(input: { slug: string; status: "active" | "planning" | "planned" | "needs-human" | "blocked" | "done" | "dismissed" }): Promise<void>
  dismissThread(input: { slug: string }): Promise<void>
  repairThread(input: { file: string }): Promise<{ slug: string }>
  archiveThread(input: { slug: string }): Promise<void>
  killAgent(input: { slug: string }): Promise<void>
  renameThread(input: RenameThreadInput): Promise<void>
  aiRenameThread(input: { slug: string }): Promise<AiRenameThreadResult>
  // The selectable Codex models + per-model effort options, read server-side from the authoritative
  // ~/.codex/models_cache.json (never a hand-maintained list). The model picker's Codex section and its
  // effort dropdown are driven by this; a tiny client fallback covers the loading/no-cache state.
  codexModels(): Promise<CodexModel[]>
  changelog(input?: { want?: string; bodies?: boolean }): Promise<ChangelogResult>
  // The Claude aliases with the edition the pinned runtime resolves each to ("Opus 5.5"). The picker's
  // Claude rows take their labels from this; the bare family words cover loading and an older server.
  claudeModels(): Promise<ClaudeModel[]>
  // The ACP agents Frizz can launch, with `available` for the ones on the server's PATH. The composer
  // lists the available ones as `acp:<id>` models (plans/acp-backend.md).
  acpAgents(): Promise<AcpAgent[]>
  // The models one ACP agent advertises (a throwaway session, cached server-side). Asked only when a
  // model picker for that agent is open.
  acpAgentModels(input: AcpAgentModelsInput): Promise<AcpAgentModels>
  // OpenCode's own model list. Answering it starts the person's OpenCode service, so only a picker
  // showing OpenCode asks.
  opencodeModels(input?: Record<string, never>): Promise<OpencodeModels>
  // Antigravity's models and each one's thinking levels. Answering it starts `agy`, so only a picker
  // showing Antigravity asks; `installedOnly` asks just whether `agy` is on the server's PATH.
  antigravityModels(input?: AntigravityModelsInput): Promise<AntigravityModels>
  threadAccounts(): Promise<ThreadAccounts>
  antigravityQuota(input?: AntigravityQuotaInput, opts?: RpcCallOpts): Promise<ProviderQuota>
  opencodeUsage(input?: { force?: boolean }, opts?: RpcCallOpts): Promise<OpencodeUsage>
  // Provider subscription quota (5h + weekly windows) for the sidebar status bar. `force` names the
  // provider whose freshness window an explicit user recheck bypasses (a bare `true` is Claude's).
  quota(input?: { force?: boolean | "claude" | "codex" }, opts?: RpcCallOpts): Promise<QuotaSnapshot>
  // Makes one of the account helper's accounts the active one (docs/account-helper.md, `use`).
  useAccount(input: UseAccountInput): Promise<UseAccountResult>
  // The Frizz machine's disk, uptime and load: asked only while Settings is open.
  machineStatus(input?: Record<string, never>, opts?: RpcCallOpts): Promise<MachineStatus>
  // Per-provider LOCAL credential presence for the new-thread dispatch gate. Distinct from quota's
  // overloaded "unavailable" — reports only whether a credential exists. Never rejects.
  authStatus(input?: { fresh?: boolean }, opts?: RpcCallOpts): Promise<AuthSnapshot>
  accountLogout(input: AccountLogoutInput): Promise<AccountLogoutResult>
  // The sign-in card's own login: start (or join) one, read it, hand it what was pasted, end it.
  accountLoginStart(input: AccountLoginStartInput): Promise<AccountLoginStatus>
  accountLoginStatus(input: AccountLoginAttemptInput, opts?: RpcCallOpts): Promise<AccountLoginStatus | null>
  accountLoginSubmit(input: AccountLoginSubmitInput): Promise<AccountLoginSubmitResult>
  accountLoginCancel(input: AccountLoginAttemptInput, opts?: RpcCallOpts): Promise<Record<never, never>>
  // Machine-scoped: the registry is one file, so the grid reads the same from every project.
  // Which project owns a thread slug. Every URL from the per-project era is unprefixed, so a
  // bookmark that named its project by PORT now resolves against whichever project launched the
  // server — this is how the page finds the thread instead of reporting it missing.
  threadLocate(input: { slug: string }): Promise<ThreadLocation[]>
  projectsList(): Promise<ProjectCard[]>
  // The new-thread box's draft, held by the server for every device (lib/sharedDrafts.ts).
  sharedDrafts(): Promise<SharedDraft[]>
  setSharedDraft(input: SetSharedDraftInput): Promise<SharedDraft>
  // Registering a folder as a project — the grid phantom card. Same authority as running `frizz`
  // there and strictly less: it resolves an id and writes the index, and dispatches nothing.
  // Opens the machine NATIVE folder picker, server-side, and adds what comes back. The browser API
  // withholds absolute paths on purpose, and a project is a path — so the picker cannot live here.
  // A folder inside another project adds nothing and comes back as the ask (`inside`).
  projectPick(input: Record<never, never>): Promise<ProjectPickResult>
  // Builds that picker ahead of the click, so the click only has to show it (macOS; `false` elsewhere).
  projectPickWarm(input: Record<never, never>): Promise<{ warming: boolean }>
  // `exact` adds the folder as it is, the ask's answer; without it a folder inside another project is asked about.
  projectAdd(input: { path: string; exact?: boolean }): Promise<ProjectAddResult>
  // Where no picker opens, the add dialog browses instead: a folder's subfolders (home when no path),
  // and the repositories worth offering first. Names only; full control, as the add is.
  projectFolders(input: { path?: string; match?: string }): Promise<FolderListing>
  projectFolderSuggestions(): Promise<FolderRow[]>
  // The rail's squares. `projectIconSet` takes base64 from a browser file input (the bytes land in the
  // project's state dir, never in its working tree); clearing hands the square back to the automatic
  // scan, which is also what draws it in the first place — see server/project-icon.ts.
  // The rail's manual order: the whole list of ids, because the client has just laid the squares out
  // and an index pair would have to be replayed against a server order that may already differ.
  projectsReorder(input: { ids: string[] }): Promise<ProjectCard[]>
  // Delete a project: Frizz's record of it, never the folder it names. Without `deleteData` this only
  // forgets the registry entry and closes the project, so adding the folder back restores the same
  // board; with it, the project's live workers are stopped and everything Frizz holds for it is
  // removed. The project Frizz is RUNNING from is refused — see the router.
  projectRemove(input: { id: string; deleteData?: boolean }): Promise<{ removed: boolean; deletedData: boolean; stoppedWorkers: number }>
  // Queue size per OPEN project, keyed by project id — the rail's badges. A project with no board on
  // this server is absent (no honest count without one), which the rail draws as no badge rather than
  // as zero. The server opens every registered project within about a second of boot, so that is a transient
  // state and not the "you have not clicked into it yet" it used to be — see server/tenant-prime.ts.
  projectsRailCounts(): Promise<Record<string, ProjectRailCounts>>
  // Opens the machine's native image picker ALREADY IN the project's directory, then stores what
  // comes back. The browser input cannot be aimed anywhere, which is the whole reason this exists.
  projectIconPick(input: { id: string }): Promise<DirectoryPickResult>
  // Builds that picker when the icon menu opens, so the click only has to show it (macOS; `false` elsewhere).
  projectIconPickWarm(input: { id: string }): Promise<{ warming: boolean }>
  projectIconSet(input: { id: string; name: string; data: string }): Promise<ProjectCard>
  projectIconClear(input: { id: string }): Promise<ProjectCard>
  // The images the icon picker offers, best first, and which one the project wears; then wearing one.
  // The first is the scan's own pick, so using it hands the icon back to the scan.
  projectIconChoices(input: { id: string }): Promise<ProjectIconChoices>
  projectIconUse(input: { id: string; path: string }): Promise<ProjectCard>
  // Rename a project: the name on its card and the slug in its URL, and — only with
  // `renameDirectory` — the folder itself, to a sibling of the same name. The dialog offers that
  // checkbox only when the folder is already named after the project, and leaves it off.
  projectRename(input: { id: string; name: string; renameDirectory?: boolean }): Promise<ProjectCard>
  settingsGet(): Promise<Settings>
  settingsSet(input: Settings): Promise<Settings>
  // Takes an empty object, not nothing: the router declares `input: z.object({})` (a mutation always
  // has an input schema), and the transport posts `{}` for it.
  settingsReset(input: Record<never, never>): Promise<Settings>
  dispatchPreferencesGet(): Promise<DispatchPreferences>
  runtimeDownloads(): Promise<{ claude?: string; codex?: string; opencode?: string; antigravity?: string }>
  runtimeDownloadChips(): Promise<RuntimeDownloadChip[]>
  dispatchPreferenceSet(input: SetDispatchPreferenceInput): Promise<DispatchPreferences>
  // The shipped GitHub batch-dispatch prompt template — the Settings UI prefills its editor from this
  // and resets to it (an empty githubPrompt setting = the server default). One template, issues and PRs.
  githubPromptDefaults(): Promise<{ prompt: string }>
  // GitHub-first batch dispatch. Detection (installed/inRepo/nameWithOwner) is cached server-side;
  // `authed` is re-checked live per call. githubList reads the repo's issues/PRs; githubDispatchBatch
  // hydrates each selected item fresh + spins up one thread per item (sequential, reuses dispatch).
  githubStatus(): Promise<GithubStatus>
  // Frizz's OWN GitHub sign-in (Settings → GitHub): read-only, machine-wide, never the operator's `gh`.
  githubAccount(): Promise<GithubAccount>
  githubSignInStart(input: Record<never, never>): Promise<GithubAccount>
  githubSignInCancel(input: Record<never, never>): Promise<GithubAccount>
  githubSignOut(input: Record<never, never>): Promise<GithubAccount>
  githubList(input: { kind: "issues" | "prs"; sort: "recent" | "reactions"; page?: number; perPage?: number }): Promise<GithubListResult>
  githubDispatchBatch(input: GithubBatchInput): Promise<GithubBatchResult>
  // Hovercards for the `#123` / commit-hash anchors the autolinker mints in prose. ONE call carries
  // every reference on the page so a hover reads out of the client's store instead of the network;
  // `refresh` revalidates the few the reader is actually pointing at. See lib/githubHovercards.ts.
  githubRefPreview(input: { refs: string[]; refresh?: boolean }): Promise<GithubRefPreviewResult>
}

export type ProcType = "query" | "mutation"

// The GET-vs-POST decision for every procedure. It drifts exactly as silently as the types do — a
// query flipped to a mutation server-side turns every client call into a 404/405 — so the same gate
// compares this table against each procedure's `_tag`. `as const` keeps the literal types the gate
// needs; the `satisfies` keeps it exhaustive over `Api`.
export const PROCEDURES = {
  board: "query",
  boardState: "query",
  boardDeltas: "query",
  boardDone: "query",
  boardThreads: "query",
  boardChildren: "query",
  searchThreads: "query",
  searchSessions: "query",
  searchMessages: "query",
  openSession: "mutation",
  threadBody: "query",
  threadTranscript: "query",
  threadFiles: "query",
  threadSettledQuestions: "query",
  threadRegisteredDone: "query",
  threadTranscriptEarlier: "query",
  subAgentTranscript: "query",
  subAgentSteer: "mutation",
  subAgentStop: "mutation",
  backgroundShellOutput: "query",
  monitorOutput: "query",
  stopMonitor: "mutation",
  threadTimer: "query",
  backgroundShellActivity: "query",
  stopBackgroundOp: "mutation",
  pendingInteractions: "query",
  interactionGet: "query",
  interactionResolve: "mutation",
  interactionCancel: "mutation",
  dispatch: "mutation",
  adoptThread: "mutation",
  followUp: "mutation",
  unqueueFollowUp: "mutation",
  dismissFailedFollowUp: "mutation",
  deliverQueuedNow: "mutation",
  compactThread: "mutation",
  setThreadPermission: "mutation",
  threadProfileOptions: "query",
  threadSkills: "query",
  mcpStatus: "query",
  mcpReload: "mutation",
  mcpSignIn: "mutation",
  mcpSignInPoll: "query",
  mcpSignInFinish: "mutation",
  mcpSignInCancel: "mutation",
  setThreadProfile: "mutation",
  upgradeThreadModel: "mutation",
  markRead: "mutation",
  threadSeen: "mutation",
  threadTyping: "mutation",
  setThreadState: "mutation",
  completeThread: "mutation",
  setThreadSnooze: "mutation",
  setThreadPinned: "mutation",
  editThreadLabels: "mutation",
  reorderPinnedThreads: "mutation",
  placePinnedThreads: "mutation",
  setThreadRecurringPrompt: "mutation",
  setOwnThreadRecurringPrompt: "mutation",
  setOwnThreadTitle: "mutation",
  steerThread: "mutation",
  askThread: "mutation",
  replyThreadAsk: "mutation",
  takeoverThread: "mutation",
  spawnThread: "mutation",
  agentQuota: "query",
  spawnChild: "mutation",
  adoptChildThread: "mutation",
  promoteChildThread: "mutation",
  forkThread: "mutation",
  askAside: "mutation",
  asideRun: "query",
  threadAsides: "query",
  addOwnPrWatch: "mutation",
  dropOwnPrWatch: "mutation",
  listOwnPrWatches: "mutation",
  addOwnCommandWatch: "mutation",
  dropOwnCommandWatch: "mutation",
  listOwnCommandWatches: "mutation",
  addOwnMonitor: "mutation",
  addOwnWatch: "mutation",
  upsertOwnLink: "mutation",
  dropOwnLink: "mutation",
  addOwnHumanTodo: "mutation",
  removeOwnHumanTodos: "mutation",
  listOwnHumanTodos: "mutation",
  shareFile: "mutation",
  listShares: "mutation",
  revokeShare: "mutation",
  addOwnWorktree: "mutation",
  dropOwnWorktree: "mutation",
  listOwnWorktrees: "mutation",
  dropOwnWatch: "mutation",
  ask: "mutation",
  unask: "mutation",
  markOwnDone: "mutation",
  saveSignOff: "mutation",
  signOffVersion: "query",
  answerQuestions: "mutation",
  dismissQuestions: "mutation",
  getOwnThreadRecurringPrompt: "mutation",
  setOwnThreadStopHook: "mutation",
  setOwnThreadHeartbeat: "mutation",
  setThreadHeartbeat: "mutation",
  setOwnThreadTimer: "mutation",
  cancelOwnThreadTimer: "mutation",
  listOwnThreadTimers: "mutation",
  listOwnThreadActivity: "mutation",
  ownInbox: "mutation",
  listThreads: "mutation",
  findThreads: "mutation",
  findDecisions: "mutation",
  searchTranscripts: "mutation",
  readThread: "mutation",
  controlThread: "mutation",
  addOwnBoardWatch: "mutation",
  dropOwnBoardWatch: "mutation",
  listOwnBoardWatches: "mutation",
  addOwnThreadWatch: "mutation",
  dropOwnThreadWatch: "mutation",
  listOwnThreadWatches: "mutation",
  snoozeAwaitingBackground: "mutation",
  setHumanTodo: "mutation",
  forgetThread: "mutation",
  openExternal: "mutation",
  openLocalFile: "mutation",
  localFileApps: "query",
  localMarkdown: "query",
  localFile: "query",
  resolveLocalPaths: "query",
  markComplete: "mutation",
  setThreadStatus: "mutation",
  dismissThread: "mutation",
  repairThread: "mutation",
  archiveThread: "mutation",
  killAgent: "mutation",
  renameThread: "mutation",
  aiRenameThread: "mutation",
  codexModels: "query",
  changelog: "query",
  claudeModels: "query",
  acpAgents: "query",
  acpAgentModels: "query",
  opencodeModels: "query",
  antigravityModels: "query",
  threadAccounts: "query",
  antigravityQuota: "query",
  opencodeUsage: "query",
  quota: "query",
  useAccount: "mutation",
  machineStatus: "query",
  authStatus: "query",
  accountLogout: "mutation",
  accountLoginStart: "mutation",
  accountLoginStatus: "query",
  accountLoginSubmit: "mutation",
  accountLoginCancel: "mutation",
  threadLocate: "query",
  projectsList: "query",
  sharedDrafts: "query",
  setSharedDraft: "mutation",
  projectPick: "mutation",
  projectPickWarm: "mutation",
  projectAdd: "mutation",
  projectFolders: "query",
  projectFolderSuggestions: "query",
  projectsReorder: "mutation",
  projectRemove: "mutation",
  projectsRailCounts: "query",
  projectIconPick: "mutation",
  projectIconPickWarm: "mutation",
  projectIconSet: "mutation",
  projectIconClear: "mutation",
  projectIconChoices: "query",
  projectIconUse: "mutation",
  projectRename: "mutation",
  settingsGet: "query",
  settingsSet: "mutation",
  settingsReset: "mutation",
  dispatchPreferencesGet: "query",
  runtimeDownloads: "query",
  runtimeDownloadChips: "query",
  dispatchPreferenceSet: "mutation",
  githubPromptDefaults: "query",
  githubStatus: "query",
  githubAccount: "query",
  githubSignInStart: "mutation",
  githubSignInCancel: "mutation",
  githubSignOut: "mutation",
  githubList: "query",
  githubDispatchBatch: "mutation",
  githubRefPreview: "query",
} as const satisfies Record<keyof Api, ProcType>
