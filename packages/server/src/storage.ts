import { randomUUID } from "node:crypto"
import Database from "./sqlite.ts"
import { ThreadSlug, slugify, threadIdentityName } from "@frizz/shared"
import { createInteractionStore, type InteractionStore } from "./interaction-store.ts"
import { scopeDatabase, type ProjectScope } from "./project-scope.ts"
import { ensureChangeTracking, pruneSessionChanges, registryRevision, sessionChangesSince, sessionLogHead, trackingIntact, type TrackedRegistryTable } from "./change-tracking.ts"
import { log } from "./logging.ts"
import { ensureWakeDeliverySchema } from "./wake-store.ts"
import { parseHumanSteps, type HumanStep, type RegisteredHumanSteps } from "./human-todos.ts"
import type { SnoozeWrite } from "./thread-snooze.ts"

// The UI-state store (never .frizz/): session registry + settings. ONE SQLite file for the whole
// machine, `<data>/ui.db` (frizz-db.ts), every row tagged with its project and every statement here
// scoped to one (project-scope.ts) — it was one file per project until 2026-08-27. WAL for concurrent
// read while the watcher writes. Frizz thread files stay the source of truth for STATUS; this DB
// holds only runtime overlay (which worker session backs a thread, unread, last-read) and settings.

export interface SessionRow {
  slug: string
  session_id: string
  /**
   * The thread's IDENTITY STRING, `frizz-<slug>`, re-derived and checked on every write by
   * validateSessionIdentity (see threadIdentityName). The column was called `tmux_name` and is
   * renamed in place on first boot — see THE COLUMN THAT OUTLIVED THE MULTIPLEXER below. The VALUE
   * never named a multiplexer pane, only a name that happened to be given to one, and no worker has
   * run in one since the broker landed; see the "there is no tmux" invariant in ARCHITECTURE.md.
   */
  thread_name: string
  spawned_at: string // ISO8601
  last_read_at: string | null // ISO8601
  unread: number // 0 | 1
  exited: number // 0 | 1
  archived: number // 0 | 1 — user hid the row from the nav; any respawn/resume un-archives
  // ISO8601 — when the agent last came to REST. Written on the live in-flight→idle edge and, for a
  // turn that ended while frizz was not watching, off the prime that folds it (tailer.onPrimedAtRest).
  // It does NOT drive nav order (this line said so until 2026-09-05): the board sorts on telemetry
  // (`lastAssistantAt`) and this column is not even on ThreadView.
  rested_at: string | null
  // 0 | 1 — the stored `title` is a machine GUESS (the prompt chop), not a real name. Display-only:
  // it is what makes the UI show "Spinning up…"/"Untitled thread" instead of an internal-looking slug.
  // It does NOT decide whether a later machine title may land — that is `title_locked` below.
  title_auto: number
  // 0 | 1 — a HUMAN named this thread (explicit rename, native /rename, or an adopted `.frizz/<slug>.md`
  // heading), so no backend auto-title may ever replace it. A title HARD-CODED by a dispatch CALLER is
  // NOT this: `Investigate acme/app#391` from the GitHub batch, or a parent agent's guess through
  // `frizzctl spawn-thread`, is shown as a real name (title_auto = 0) yet stays replaceable, because
  // the worker's own title for the task is nearly always the more informative one. The human-facing
  // new-thread composer has no title field at all, so a dispatch title never means "a human typed this".
  // INVARIANT, relied on by the idempotent boot repair: title_locked = 1 ⇒ title_auto = 0.
  // Optional in the TS shape so the many pre-existing row literals keep their old semantics — absent
  // reads as "locked unless the title was a machine guess" (see sessionTitleLocked).
  title_locked?: number
  // 0 | 1 — the text currently in `title` is the WORKER's own name for its task (persisted from its
  // title signal by the auto-title CAS), not the dispatch chop the row was seeded with. `title_auto`
  // cannot answer this: it records how the row was SEEDED and is deliberately left alone when a
  // machine title lands, so a codex row reads `title_auto = 1` whether its title is still the prompt
  // chop or the worker's real name. The display side needs exactly that distinction — without it the
  // codex fallback had to assume the worst and showed "Untitled thread" for every rested codex thread,
  // discarding a perfectly good persisted title (maintainer 2026-08-07). Cleared by every other title
  // writer (human rename, re-dispatch) so it always describes the CURRENT text.
  // Optional in the TS shape for the same reason as `title_locked`: pre-existing row literals.
  title_agent?: number
  // ---- session-first columns (2026-07-09; all nullable — additive migration under a live server) ----
  title: string | null // dispatch title (new dispatches have no thread FILE to hold it); display prefers aiTitle
  // The filename stem of the DISCOVERED transcript when it drifted off the pinned `<session_id>.jsonl`
  // (a worker whose real transcript lives at a different id). NULL in the normal case — the read side
  // then binds `<session_id>.jsonl` directly. Cached by the tailer's discovery fallback so the drifted
  // path survives restarts AND so foreign-discovery doesn't surface the re-linked transcript as a
  // duplicate thread. See tailer.ts / discover.ts. session_id stays the pinned resume/scratchpad key.
  transcript_id: string | null
  // Lifecycle: 'open' | 'archived'. NULL = never explicitly set (pre-migration row) — the board derives
  // an effective state (archived flag ⇒ archived; paired legacy .frizz file with terminal status ⇒
  // archived; else open) so historical sessions don't flood the working rail. Written ONLY by explicit
  // Archive/Reopen (the done FENCE mutates nothing — maintainer-settled).
  state: string | null
  // Exact UTC instant chosen by the human. This is lifecycle metadata (like Archive), never inferred
  // from an agent fence. Optional keeps old fixtures/source-compatible; SQLite always returns null or
  // a concrete value after the additive migration.
  snoozed_until?: string | null
  // The follow-up this snooze owes at its deadline. NULL = a plain reminder snooze (the card just
  // re-surfaces, which is all a snooze ever did before). Non-NULL = the scheduler owns the expiry: it
  // bumps the thread with exactly this text, so the board must NOT clear such a row on elapse.
  snooze_prompt?: string | null
  // The instant the thread was last snoozed "until activity". It OUTLIVES that snooze on purpose: the human
  // has reached every handoff up to it (board.ts reachedSince), so a quiet park after the snooze ends never
  // puts an old card back in the queue. A snooze with a date and Wake now both clear it, because each is a
  // way to have the card back. Named for the mechanism it was until 2026-12-23, when it held the row's
  // `rested_at` and the snooze lasted while the two were equal.
  bg_snooze_rested_at?: string | null
  // "UNTIL ACTIVITY", the snooze with no date: the instant it was taken, null for none standing. Its list
  // order in Snoozed, and the line between what was already waiting for the human and what is new since, which
  // ends it (thread-snooze.ts). It shipped as a second button called "Indefinitely" for a few hours on
  // 2026-12-23, and the two columns keep the names they shipped under.
  indefinite_snooze_at?: string | null
  // 0 | 1 — the thread was ALREADY crashed when it was snoozed, so that crash is not news. A crash carries no
  // instant of its own to compare with the snooze's.
  indefinite_snooze_crashed?: number
  // 0 | 1 — the standing "until activity" is not the human's own act (shared ThreadSnooze.byAgent).
  undated_snooze_by_agent?: number
  // The instant the human PINNED this thread out of the rail's band system (null/absent = not pinned).
  // Like Archive and the snooze it is lifecycle metadata the human owns — never inferred from a fence —
  // and the instant doubles as the pinned band's order. It survives every state change (a pinned thread
  // that finishes stays pinned); only the unpin verb clears it.
  pinned_at?: string | null
  // Retired Console-only pin column (2026-10-19 → 2026-12-01): folded into `pinned_at` on open by
  // ensureStorageSchema and kept in the table DDL for schema compatibility.
  console_pinned_at?: string | null
  // When the human answered "Leave pinned" to Mark as done's pin question (null/absent = never). Once
  // set, Done on this thread keeps its pin without asking, for good (maintainer 2026-11-24).
  // Written by completeThread alone, and nothing clears it: an unpin and a later re-pin keep it too.
  leave_pinned_at?: string | null
  // The thread's LABELS (shared thread-labels.ts), a JSON array of folded names, alphabetical (null/absent =
  // none). The human's and the workers' to write (the header's picker, `frizzctl label`), never inferred.
  labels?: string | null
  // When the thread was marked done: stamped by every write that archives it (setState, setStateIfCurrent,
  // completeIfCurrent), kept if it was already archived, and cleared on reopen. The Done band's order
  // (ThreadView.archivedAt). NULL on a row archived before the column existed (2026-10-23).
  archived_at?: string | null
  // When the board first found this thread in the Running band, cleared once it finds it outside
  // (board.ts stampRunningSince). The Running band's order (ThreadView.runningSince). Kept in the row
  // rather than in memory so a server restart does not reshuffle the band.
  running_since?: string | null
  // The thread's RECURRING PROMPT — one piece of text with up to three independent triggers
  // (scheduler.ts SOURCES 4, 5 and 7). `recurring_armed_at` is the GENERATION: editing the text or the
  // cadence mints a new one, so a delivery already queued under the old settings reads as superseded.
  recurring_prompt?: string | null
  // The three mechanisms. ALL 0 is the off state — the text and the cadence are kept so re-arming costs
  // no retyping, and there is deliberately no fourth `enabled` column that could disagree with these.
  //
  // NAME MAPPING, stated once: `recurring_on_rest` is the STOP HOOK, `recurring_on_schedule` is the
  // HEARTBEAT and `recurring_on_compact` is POST-COMPACTION — the names the panel, the API and the MCP
  // tool all use. The columns keep their trigger-shaped names because renaming them would mean
  // migrating rows that are armed right now, for no user-visible gain; everything above the storage
  // boundary speaks stopHook/heartbeat/postCompaction.
  recurring_on_rest?: number
  recurring_on_schedule?: number
  // POST-COMPACTION (scheduler SOURCE 7, added 2026-08-06). The trigger that exists because a worker's
  // context is emptiest exactly when nobody is there to re-orient it: the operator (or the worker)
  // links whatever doc it wrote in its scratch directory, and this hands that link back the moment the
  // window is summarized away. It replaced a hook that spliced a canonical scratchpad's head into the
  // context — the durable row is visible and editable in the thread's Goal panel, where a hook was neither.
  recurring_on_compact?: number
  // The built-in sign-off nudge's consecutive counter, and the last delivery id it counted (diagnosis
  // only). See the ALTER list for what clears the count.
  signoff_nudges?: number
  signoff_nudge_anchor?: string | null
  // SOURCE 12's CORRECTIVE bumps (a fence naming nothing, a retired kind, a dead id), capped the same
  // way and for the same reason: a correction a worker cannot act on repeats forever. Measured
  // 2026-08-17 on the live board — one thread had taken 617 of them in 4h45m, one every ~28s, because
  // its contract was frozen before this grammar existed and no fence it could write would satisfy the
  // check. The `expired` cause is NOT counted here; re-parking on still-running work is unlimited by
  // explicit decision (maintainer 2026-08-15).
  park_bumps?: number
  park_bump_anchor?: string | null
  // The ON SCHEDULE trigger's cadence. Kept even while that trigger is off, so switching it back on
  // does not lose the interval the operator chose.
  recurring_interval_ms?: number | null
  recurring_armed_at?: string | null
  // Terminal-delivery stamps, ONE PER TRIGGER. They are separate because they answer different
  // questions: the schedule's is load-bearing (the next delivery is due an interval after THIS, so a
  // thread cannot accumulate a backlog), while the rest and post-compaction triggers' are only the
  // panel's "last sent" readout — they have no floor and fire on every rest / every compaction.
  recurring_rest_fired_at?: string | null
  recurring_schedule_fired_at?: string | null
  recurring_compact_fired_at?: string | null
  meta: string | null // JSON blob for future annotations (unparsed here)
  seen_at: string | null // ISO8601 — interaction clearance: recorded when the human opens the thread
  // Which agent backend serves this session (Codex-support epic). Optional in the TS shape (older rows
  // + the many test-fixture literals predate it); the SQLite column carries a "claude" DEFAULT so every
  // existing row and all current behavior are unchanged. Phase 1 only ever writes "claude".
  backend?: string
  // The backend's OWN native session id when it differs from the frizz-minted session_id (Codex-support
  // epic, Phase 2). Claude pins session_id via --session-id, so its native id IS session_id and this
  // stays NULL. Codex mints its OWN rollout id (discovered post-spawn), so session_id remains the frizz
  // UUID (the sentinel + scratchpad key) and the discovered codex id is pinned HERE — the id the tailer
  // locates the rollout with and resume re-attaches. Readers use `agent_session_id ?? session_id`, so a
  // claude row (NULL) is byte-identical to before.
  agent_session_id?: string | null
  // The resolved model + reasoning-effort values this session was STARTED with. These are deliberately
  // session metadata, not a live read of Settings: changing the global dispatch defaults later must not
  // relabel an existing thread. Nullable/optional keeps migrated, adopted-old, and foreign sessions honest
  // when frizz never observed a concrete CLI value.
  model?: string | null
  effort?: string | null
  // A live profile request is armed as one complete pair. The committed model/effort stay visible
  // and rollback-safe until the replacement generation reaches a proven idle composer.
  profile_pending_model?: string | null
  profile_pending_effort?: string | null
  // When the OPERATOR last set model/effort (ISO). Sibling of permission_set_at: only setProfile stamps
  // it — never the tailer's observed write-back. Its PRESENCE is what separates a chosen pair from an
  // observed one, and both readers turn on that: the board keeps the composer selector on the pick
  // (resolveSessionProfile) and the write-back stays off the row entirely (observedProfileIfCurrentStmt).
  // Both backends' setThreadProfile paths stamp it — the "codex-only" this used to claim was never true
  // of the shipped router, and reading it that way is what let a claude pick be silently overwritten.
  // Null on pre-migration rows and on any row whose profile nobody has set by hand.
  profile_set_at?: string | null
  profile_revision?: number
  // Versioned crash journal for an in-flight model/effort reattach. This remains populated while
  // runtime_control='profile'; restart recovery must prove one exact runtime before clearing either.
  profile_handoff?: string | null
  // The concrete permission mode / codex-sandbox mapping selected for THIS session. NULL means a
  // migrated row whose launch argv predates persistence; once explicitly set it always wins over
  // mutable global Settings on every later resume.
  permission_mode?: string | null
  // A requested live permission change that has not yet been observed in backend telemetry. Kept
  // separately from permission_mode so the board never presents an optimistic selection as actual.
  permission_pending?: string | null
  // When the OPERATOR last set permission_mode (ISO). Only setPermissionMode stamps it — never the
  // tailer's observed write-back. The board prefers the saved value over an older observed telemetry
  // reading when this is newer, so a codex sandbox change shows in the pill immediately instead of
  // lagging until the next turn emits a fresh turn_context. Null on pre-migration and never-set rows.
  permission_set_at?: string | null
  // An actionable reason a runtime control failed closed and cannot safely advance right now.
  control_error?: string | null
  // Durable Claude follow-up delivery ledger (delivery-ledger.ts): small JSON array of not-yet-
  // delivered sends, correlated by the tailer and projected into the rendered transcript.
  delivery_ledger?: string | null
  // Monotonic process incarnation for this Frizz session. Incremented atomically before every
  // respawn/reattach so output or async completion from an older process cannot mutate the new one.
  runtime_generation?: number
  // Durable, mutually-exclusive native runtime control. The revision prevents ABA when one control
  // finishes and another starts with the same kind while an async runtime operation is still returning.
  runtime_control?: string | null
  runtime_control_revision?: number
  // Codex transport: 'app-server' = a bridge-owned JSON-RPC session, and the only value frizz writes.
  // NULL/'tmux' is the PRE-APP-SERVER legacy value, left on rows that have not been dispatched since
  // the cutover; no code path can create one now. Only meaningful for backend='codex' rows.
  codex_runtime?: string | null
  // Claude transport: 'broker' = a session-broker-owned Agent SDK session, and the only value frizz
  // writes. NULL/'tmux' is the PRE-BROKER legacy value, readable on an old database and never written
  // again. Only meaningful for backend='claude' rows.
  claude_runtime?: string | null
  // Which ACP agent (backend/acp-agents.ts catalogue id — "opencode", "gemini" …) an `acp` row runs on.
  // The ACP session id lives in `agent_session_id` like codex's. NULL on every other backend.
  acp_agent?: string | null
  // Which worker surface this thread's CONTRACT taught it: 'cli' = the `frizzctl` command line, written
  // by every dispatch since 2026-10-11. NULL = a thread started before that, whose contract tells it
  // to call `mcp__frizz__*` tools. It matters on the two backends that do not rebuild a thread's
  // contract on every load: ACP (the first prompt, fixed for the thread's life) and codex — which is
  // handed the current contract at each resume that rebuilds it (codexWorkerBaseInstructions), but
  // whose history still calls the tools and which runs on its old contract while it is only rejoined.
  // Either way it must go on being given them (workerTaughtMcp). A Claude thread is handed the current
  // contract at every fork and never reads this.
  worker_surface?: string | null
  // The account this Claude thread runs on (2027-01-01, account-helper.ts): the account helper's id for it,
  // and the name people know it by. Set as the thread starts and never changed after. NULL on every thread
  // that runs on whichever account is signed in, which is all of them unless somebody named one.
  account_id?: string | null
  account_name?: string | null
  // CHILD THREADS (2026-11-04, behind Settings.childThreads). The thread this one is a child of, in the same
  // project: the one that spawned it with `frizzctl spawn-child`, or took it with `frizzctl adopt`
  // (2026-12-22). A child's rests that would have queued for the human go to that thread instead (board.ts
  // deriveChildHandoff, scheduler evalChildHandoffs). NULL on every thread that reports to the human.
  parent_slug?: string | null
  // Every change of `parent_slug` after the thread started, oldest first: a small JSON array of
  // `{ at, from }`, the instant and the parent it had until then (null for none). A message is judged by
  // the role its thread had when it was written (child-threads.ts parentSlugAt): a question a child wrote
  // was refused, and must not come alive the tick after the thread is promoted. NULL when it never changed.
  parent_changes?: string | null
  // The child's rest (`lastAssistantAt`, ISO) whose handoff was last handed to its parent, so each rest is
  // reported exactly once however many ticks see it, across restarts and outbox pruning alike.
  child_reported_at?: string | null
  // The newest rest whose handoff, in the child's own words, reached its parent: `child_reported_at` without the
  // stops and crashes reported since. A rest that only points back at one the parent has read is not sent again.
  child_handoff_at?: string | null
  // The messages "Send to queue" held and Frizz released at a rest: each one's delivery id and the instant
  // the human sent it, newest last, a small JSON array (delivery-ledger.ts noteHeldRelease). The record a
  // release lands as is stamped at the rest, after any steps or question that rest handed over; this is
  // what lets the fold's reader put the human's words back at the instant they were written.
  held_releases?: string | null
  // FORKS (2026-12-04). The thread this one was forked from, and the rest it was forked at: that thread's
  // rest-divider sourceId (`claude:<id>:<offset>#rest`), which names one turn's end in a transcript that
  // only ever grows. Its session starts as a copy of that conversation up to there; nothing else carries
  // over. A fork is not a child: it reports to the human. NULL on every other thread.
  forked_from_slug?: string | null
  forked_at?: string | null
  // The instant that turn ended (its record's timestamp). The copied history keeps its own timestamps, so
  // everything at or before this is the original's, not the fork's: questions, sub-agents, shells.
  fork_cut_at?: string | null
  // A TAKEOVER (`frizzctl takeover`, router takeoverThread): the thread this one continued, on another
  // harness, and the instant it did. Both NULL on every thread that took nothing over. Read the other way
  // round too — the rows naming a slug here are the threads that continued it (threadContinuations). A
  // column of its own rather than anything fork-shaped: nothing about it changes how the transcript folds.
  continued_from_slug?: string | null
  continued_at?: string | null
  // What that takeover moved (TakeoverMoves, as JSON), the rename map among it, so the same caller asking
  // again (a handoff the server could not finish writing) gets the same handoff and reply without moving
  // anything twice (continuedMoves).
  continued_moves?: string | null
  // ONE LIVING SIGN-OFF (Settings.signOffFile, plans/sign-off-file.md). 1 = this thread keeps one `SIGNOFF.md`
  // true and was taught `frizzctl signoff` in place of the closing fences. Written at dispatch from the setting
  // and never after: a thread keeps the way it started (sign-off-files.ts keepsSignOffFile).
  sign_off_file?: number | null
  // Where that thread last said it rests, as JSON (sign-off-files.ts SignOffRest): a wake that finds nothing new
  // keeps it without the worker writing it again.
  sign_off_rest?: string | null
}

/** One saved version of a thread's `SIGNOFF.md` (thread_sign_off). `rev` counts from 1 in each thread. */
export interface SignOffVersionRow {
  thread_slug: string
  rev: number
  at: number
  /** The worker's one line for what this version changed. */
  note: string
  text: string
}

/** Whether `row`'s worker was taught the MCP tools rather than the command line, and so still needs
 *  the `frizz` MCP server mounted. No row at all is a thread being started right now, or a session
 *  that is not a worker: neither was taught anything, so neither is given the mount. */
export function workerTaughtMcp(row: Pick<SessionRow, "worker_surface"> | undefined | null): boolean {
  return row != null && row.worker_surface !== "cli"
}

/**
 * A HEADLESS thread has no terminal of its own: input goes through a bridge, liveness comes from the
 * bridge / the on-disk transcript, and there is no interactive UI for anything to read back. Every
 * bridge-owned transport is headless — codex over its app-server, claude over its session broker, an
 * ACP agent over its stdio bridge — which between them is every row frizz creates. Use this wherever
 * the intent is "is this row bridge-owned?" rather than a backend-specific branch; the false side is
 * only ever a legacy row left by the pre-cutover interactive path.
 */
export function isHeadlessRow(row: Pick<SessionRow, "backend" | "codex_runtime" | "claude_runtime">): boolean {
  return (row.backend === "codex" && row.codex_runtime === "app-server") ||
    (row.backend === "claude" && row.claude_runtime === "broker") ||
    row.backend === "acp" ||
    row.backend === "opencode" ||
    row.backend === "antigravity"
}

/** A Claude row whose session lives in the detached broker daemon, not in any terminal. Stamped
 *  claude_runtime="broker" at dispatch and never migrated, so — unlike legacy codex rows — the runtime
 *  column is authoritative from birth. The Claude twin of isAppServerCodexRow. */
export function isBrokerClaudeRow(row: Pick<SessionRow, "backend" | "claude_runtime">): boolean {
  return row.backend === "claude" && row.claude_runtime === "broker"
}

// Is this row's title off-limits to the backend's own auto-title? The column is authoritative once
// written; an ABSENT value (a pre-migration row read through a partial Pick, or one of the many test
// row literals) falls back to the pre-`title_locked` rule — every non-guessed title was locked — so
// nothing that predates the split silently loosens. The registry, the board's aiTitle overlay, and the
// auto-title CAS all decide through this one predicate.
// EVERY ID A THREAD'S ROW OWNS: the frizz-minted session, the backend's own id (codex pins its rollout
// id here), the transcript it resumed into, and the slug, which is the thread's FIRST session id for one
// dispatched since 2026-12-02 and the external id for an adopted one. Foreign discovery, adopting an
// external session and naming a message's sender each ask "does a thread own this id?", and each kept
// its own list until the slug became an id: one list, so a new id column cannot be missed in one of them.
export function rowOwnedIds(row: Pick<SessionRow, "slug" | "session_id" | "transcript_id" | "agent_session_id">): string[] {
  const ids = [row.slug, row.session_id]
  if (row.transcript_id) ids.push(row.transcript_id)
  if (row.agent_session_id) ids.push(row.agent_session_id)
  return ids
}

export function sessionTitleLocked(row: Pick<SessionRow, "title_auto" | "title_locked">): boolean {
  return (row.title_locked ?? (row.title_auto === 1 ? 0 : 1)) === 1
}

// Does this slug read as one DISPATCH minted from this exact title? Only dispatch derives the two
// from each other — `slugify(title)`, plus the `-2`/`-3` suffix resolveSlug appends on a collision —
// so an affirmative means the stored title is still the one the thread was spawned with. Every human
// title writer (rename, native /rename) rewrites the title and leaves the slug alone, so a renamed
// thread answers NO. That asymmetry is the whole basis of the boot repair that unlocks titles a
// dispatch-path bug froze; it is a heuristic, never an invariant, so nothing but that one-time repair
// may decide anything on it.
export function slugMintedFromTitle(slug: string, title: string): boolean {
  const derived = slugify(title)
  return derived === slug || derived === slug.replace(/-\d+$/, "")
}

export interface RuntimeExpectation {
  sessionId: string
  generation: number
  permissionPending: string | null
  runtimeControl?: string | null
}

// ONE recurring-prompt write, for both the operator's session-guarded path and the worker's by-slug one.
// An OBJECT rather than a positional list because the triggers are same-typed booleans: with two of them
// `("keep going", true, false, null, at)` was already unreadable at the call site, and a third made a
// silently transposed pair a question of when rather than whether. `prompt: null` clears the row, which
// forces every trigger off regardless of what is passed here (see recurringArgs).
export interface RecurringWrite {
  prompt: string | null
  stopHook: boolean // scheduler SOURCE 5 — on every rest
  heartbeat: boolean // scheduler SOURCE 4 — every intervalMs on a clock
  postCompaction: boolean // scheduler SOURCE 7 — on every context compaction
  intervalMs: number | null
  armedAt: string
}

export type RuntimeControlKind = "permission" | "profile" | "resume" | "follow-up" | "ai-rename"

export type ProfileHandoffPhase =
  | "armed"
  | "target-starting"
  | "target-spawned"
  | "target-ready"
  | "rollback-starting"
  | "rollback-spawned"
  | "rollback-ready"

export interface ProfileHandoffBinding {
  kind: "standalone" | "adopted"
  paneId: string
  panePid: number
  sessionCreated: number
  adoptionAttemptToken?: string
  handoffToken?: string
}

export interface ProfileHandoffLeg {
  generation: number
  handoffToken: string
  binding?: ProfileHandoffBinding
}

export interface ProfileHandoffJournal {
  version: 1
  phase: ProfileHandoffPhase
  nativeSessionId: string
  previous: { model: string; effort: string; binding: ProfileHandoffBinding }
  requested: { model: string; effort: string }
  target?: ProfileHandoffLeg
  rollback?: ProfileHandoffLeg
}

export interface ProfileChangeExpectation {
  sessionId: string
  nativeSessionId: string | null
  generation: number
  profileRevision: number
  controlRevision: number
  model: string
  effort: string
  profileHandoff: string
}

export interface AutoTitleExpectation {
  sessionId: string
  nativeSessionId: string | null
  runtimeGeneration: number
}

export type AdoptionClaimState = "reserved" | "spawned" | "recovering" | "finalized"

// A cold-adoption attempt owns its slug in SQLite before it is allowed to start a worker at all.
// The pane_* tuple below is LEGACY. When adoption spawned an interactive multiplexer session, that
// tuple was filled immediately after the session was created and the attempt token was embedded in
// the session's environment, which let restart recovery identify the otherwise tiny window between
// the spawn and this row update without guessing from a reusable slug or PID. Adoption spawns
// through the broker now, so those three columns stay NULL and the reservation itself is the claim
// (see finalizeAdoptionClaimTxn).
export interface AdoptionClaimRow {
  slug: string
  attempt_token: string
  session_id: string
  state: AdoptionClaimState
  reserved_at_ms: number
  lease_expires_at_ms: number
  recovery_token: string | null
  pane_id: string | null
  pane_pid: number | null
  session_created: number | null
  finalized_at_ms: number | null
}

export interface AdoptionPaneIdentity {
  paneId: string
  panePid: number
  sessionCreated: number
}

export interface AdoptionReservation {
  slug: string
  attemptToken: string
  sessionId: string
  reservedAtMs: number
  leaseExpiresAtMs: number
}

// Tokens are never reusable after an attempt gives up ownership. Keeping the retirement ledger
// durable lets boot recovery find a worker started by an old process that resumed after its lease
// was recovered. New processes are additionally fenced under SQLite's writer lock before spawning.
export interface RetiredAdoptionAttemptRow {
  attempt_token: string
  slug: string
  session_id: string
  retired_at_ms: number
}

export interface ForgetSessionExpectation {
  sessionId: string
  runtimeGeneration: number
  adoptionAttemptToken: string | null
}

export type AdoptionSpawnFenceResult<T> =
  | { acquired: false }
  | { acquired: true; value: T }

/** One row of `thread_timer` — a worker's one-off alarm. Instants are epoch ms in the table (they are
 *  only ever compared against `Date.now()`); the ISO string the worker and the delivered trailer see is
 *  derived at the boundary. */
export interface ThreadTimerRow {
  id: string
  thread_slug: string
  prompt: string
  /** What the timer is for, in a few words, for the human: the row's name and its drawer's title
   *  (2026-11-12). Null on a timer set before the column, or by a worker whose tool sent none. */
  description: string | null
  fire_at: number
  state: "armed" | "fired" | "cancelled"
  created_at: number
  settled_at: number | null
}

/** One row of `pr_watch` — a PR this thread asked to be told about, registered by tool call.
 *
 *  UNLIKE EVERY OTHER REGISTRY HERE IT DOES NOT FIRE ONCE. A timer rings and is spent; this one stays
 *  armed and reports repeatedly — CI turning green or red or being held for an approval, every later
 *  review or comment, and since 2026-09-04 the PR's own state moving (a label, a conflict, a review
 *  request) — until the worker drops it or the PR merges. The cursor below carries the baseline for all
 *  of them. That is the whole ask (maintainer 2026-08-14), and it is why the
 *  row carries a CURSOR rather than a settled flag: the question is never "has it happened" but "has
 *  anything happened since I last said so". */
export interface PrWatchRow {
  id: string
  thread_slug: string
  /** A pull request or an issue (2026-09-14). One table for both because they are one act — "wake me
   *  when this thing on GitHub moves" — with one ref grammar, one expiry rule and one drop verb; the
   *  poll branches on this to ask GitHub a different question and to say different things back. */
  kind: "pull" | "issue" | "run"
  owner: string
  repo: string
  /** The PR or issue number, or for a `run` row the workflow run's id (≤ 2^53, so an INTEGER holds it).
   *  0 on a commit-form run watch until its run is found (see `run_sha`). */
  number: number
  /** A `run` row registered by COMMIT (`owner/repo@<sha> --workflow test.yml`, 2026-11-27): the full sha
   *  and the workflow (file or name) whose run on it the watcher follows. The run may not exist yet at
   *  registration, a merge commit's CI starting seconds later, so the poll looks it up until it appears
   *  and then fills `number` and `run_node_id` in. Null on every other row. */
  run_sha?: string | null
  run_workflow?: string | null
  /** A `run` row's GraphQL node id (`WFR_…`), which is how the batched poll addresses a workflow run —
   *  it has no `repository { … }` path the way a PR or issue does. Null until the run is known. */
  run_node_id?: string | null
  /** Epoch ms after which this watcher settles itself. Null only on a row written before it was
   *  required — the registration path rejects a missing one. */
  expires_at: number | null
  state: "armed" | "dropped" | "settled"
  created_at: number
  settled_at: number | null
  /** JSON: `{ seen: string[]; checks?: string }` — the review activity already reported, and the last
   *  check verdict reported, so only a CHANGE fires. Opaque to storage; the scheduler owns its grammar. */
  cursor: string | null
}

/** One row of `board_watch` (2026-12-07, `frizzctl watch-board`): a thread's wait on a BOARD — its own
 *  project's or another one this Frizz has open — waking it when a thread there comes to rest in the human's
 *  queue or hands them a new question or step. REPEATING, like a PR watcher, so it carries a cursor of what
 *  it has already reported; only its own `for` running out (`expired`) or the worker (`dropped`) ends it. */
export interface BoardWatchRow {
  id: string
  thread_slug: string
  /** The watched board's project id, or null for the watcher's own. */
  board: string | null
  /** How long a change must stand before it is reported, so a rest Frizz itself answers at once (a sign-off
   *  reminder, a correction) or the human acts on within the window never wakes the watcher. */
  settle_ms: number
  state: "armed" | "dropped" | "expired"
  created_at: number
  expires_at: number
  settled_at: number | null
  /** JSON, the scheduler's (board-watch.ts BoardWatchCursor): what each thread was last reported as. */
  cursor: string | null
  /** The event classes it reports, comma separated (WATCH_EVENT_CLASSES); null is the board default
   *  (`queued,question,steps`), which every row written before 2026-12-10 reads as. */
  events?: string | null
  /** 1 on a watch over EVERY board (`--all`, 2026-12-10), those opened later included; `board` is then null. */
  all_boards?: number
  /** How long a STUCK thread stands before it is reported; null is BOARD_WATCH_URGENT_SETTLE_DEFAULT_MS. */
  urgent_settle_ms?: number | null
  /** Only threads carrying this label (`--label`), folded as thread-labels.ts folds it. */
  label?: string | null
}

/** One row of `thread_status_watch` (2026-12-10, `frizzctl watch-thread`): a thread's wait on ONE OTHER
 *  THREAD — on its own board or another one this Frizz has open — waking it when that thread changes in a
 *  way its `events` ask for (WATCH_EVENT_CLASSES: a rest, a card, a stop, the human acting on it, an
 *  archive). REPEATING with a cursor like a board watch, unless `once`, which settles it (`fired`) at its
 *  first wake. `gone` is the watched thread deleted. Named apart from `thread_watch`, which is a thread's
 *  registered wait on its OWN shell or sub-agent. */
export interface ThreadStatusWatchRow {
  id: string
  /** The WATCHER. */
  thread_slug: string
  /** The watched thread's project id, or null for the watcher's own. */
  target_project: string | null
  target_slug: string
  /** Comma separated (WATCH_EVENT_CLASSES), never empty. */
  events: string
  settle_ms: number
  once: number
  state: "armed" | "dropped" | "expired" | "fired" | "gone"
  created_at: number
  expires_at: number
  settled_at: number | null
  /** JSON, the scheduler's (board-watch.ts BoardWatchCursor), keyed by the target's slug. */
  cursor: string | null
}

/** One row of `command_watch` — a shell command the SERVER re-runs on this thread's behalf until it
 *  exits 0 (2026-10-11, `frizzctl monitor`).
 *
 *  ONE-SHOT like a timer, unlike a PR watcher: the first passing run settles it (`passed`) and wakes the
 *  thread once. `expired` is its own `for:` running out, `cancelled` is Frizz stopping it because the
 *  thread's permission mode or sandbox changed under it, `dropped` is the worker withdrawing it. The
 *  `last_*` columns are the most recent check, kept so the worker's read-back and the expiry wake can say
 *  WHY it has not passed — a command failing on a missing binary looks exactly like one still waiting. */
export interface CommandWatchRow {
  id: string
  thread_slug: string
  command: string
  every_ms: number
  state: "armed" | "dropped" | "passed" | "expired" | "cancelled"
  created_at: number
  expires_at: number
  settled_at: number | null
  /** Checks run so far, the registration's own first check included. */
  runs: number
  /** Epoch ms the last check FINISHED — the next one is due `every_ms` after it. */
  last_run_at: number | null
  last_outcome: "exit" | "timeout" | "signal" | "error" | null
  last_exit: number | null
  last_output: string | null
  /** `check` is the one-shot command watch above; `monitor` (2026-11-02, `frizzctl monitor add --persistent`) is a script
   *  the server keeps RUNNING, each stdout line an event that wakes the thread. A monitor's `every_ms` is
   *  0, its `runs` counts STARTS (one, plus one per server restart that respawned it), its `last_*` is how
   *  the script ended, and `passed` is its state once the script ended on its own — the state CHECK
   *  predates monitors, and every live file has it, so the word is reused rather than the table rebuilt. */
  kind: "check" | "monitor"
  /** What it watches, in the worker's words: the row's name and its drawer's title. A check took one
   *  too from 2026-11-12; null on a row registered before that, or without one. */
  description: string | null
  /** A monitor's events so far, and the newest one. Zero and null on a check. */
  events: number
  last_event_at: number | null
  last_event: string | null
  /** The process group a RUNNING monitor leads, so a server that died without killing it can find and
   *  kill it on its next boot before starting a fresh one, and the wall-clock instant it was started, which
   *  is how that boot tells the group from a recycled pid (command-watch.ts reapStaleMonitor). Null on a
   *  check and on a monitor not running. */
  pid: number | null
  pid_started_at: number | null
}

/** What one finished check writes back onto its row. */
export interface CommandWatchRunRecord {
  atMs: number
  outcome: "exit" | "timeout" | "signal" | "error"
  exitCode: number | null
  output: string
}

/** A saved destination, independent of running work and completion. */
/** One box on a thread's to-do list. `done_at` is the tick; `reported_at` says a send told the worker
 *  this item is done, and is null while it has not (human-todos.ts). Both are ms. */
export interface ThreadHumanTodoRow {
  thread_slug: string
  item_id: string
  done_at: number | null
  reported_at: number | null
}

/** An aside asked about a thread (aside.ts), kept while its answer is read, and after a restart says it was lost. */
export interface ThreadAsideRow {
  id: string
  thread_slug: string
  question: string
  status: "waiting" | "running" | "done" | "failed"
  answer: string
  /** JSON array of one-line steps. */
  steps: string
  error: string | null
  asked_at: number
}

export interface ThreadLinkRow {
  id: string
  thread_slug: string
  kind: "link" | "file"
  label: string
  target: string
  created_at: number
}

/** A thread this one steered with `frizzctl steer` (2026-12-01), and whether it has steered back since.
 *  While `replied_at` is null (or older than `sent_at`) the steered thread counts as live for a `threads:`
 *  line in this thread's ```awaiting fence (child-threads.ts awaitedThreads). `to_project` is the target's
 *  project URL slug, this project's own included. */
export interface ThreadSteerRow {
  thread_slug: string
  to_project: string
  to_slug: string
  sent_at: number
  replied_at: number | null
}

/** How a question one thread asked another stands (ThreadAskRow). `open` is the only state anything waits on:
 *   - `answered`: `frizzctl reply` delivered an answer;
 *   - `withdrawn`: the asker no longer wants one (`frizzctl unask`), or the question never reached its thread;
 *   - `unanswered`: no answer is coming (the thread was marked done or deleted, or kept resting without one),
 *     and the asker has been told so;
 *   - `lapsed`: the ASKER was marked done or deleted, so nobody is left to answer. */
export type ThreadAskState = "open" | "answered" | "withdrawn" | "unanswered" | "lapsed"

/** A question one thread asked another with `frizzctl ask-thread` (maintainer 2026-12-15), which the thread
 *  asked has to answer before it may come to rest (scheduler SOURCE 21).
 *
 *  THE ROW LIVES WITH THE THREAD THAT OWES THE ANSWER: `project_id` and `thread_slug` are the thread ASKED,
 *  `from_project` and `from_slug` the one waiting, and the two are often on different boards. `from_project`
 *  is the registry id, not the URL slug a `thread_steer` row keeps, so renaming a project leaves it alone.
 *  Every project shares this one file, so the asker's side reads its own questions by `from_project`.
 *
 *  Like a question for the human, and unlike every watch, it has NO EXPIRY: what ends the wait is an answer,
 *  or the news that none is coming. */
export interface ThreadAskRow {
  /** `ask_` and twelve hex digits: what `reply`, `unask` and a `threads:` entry name it by. */
  id: string
  project_id: string
  thread_slug: string
  from_project: string
  from_slug: string
  /** Both threads' titles when it was asked, for a sentence naming one whose row is gone since. */
  from_title: string
  to_title: string
  question: string
  state: ThreadAskState
  /** How many rests Frizz has sent this question back to, and the last of them (the epoch-ms stamp of what
   *  the agent last said). A row counts one rest once, however many ticks see it. */
  reminders: number
  reminded_rest: number | null
  /** When the thread asked said it cannot answer yet (`frizzctl reply --later`): it may rest, not sign off done. */
  deferred_at: number | null
  /** When it was asked. Never restamped: the order questions were asked in is what keeps two threads from
   *  waiting on each other for good (unansweredAtRest). */
  asked_at: number
  /** When it was handed to the thread asked; null until then (thread-asks.ts neverDelivered). */
  delivered_at: number | null
  /** Since when it stands between THESE two threads: when it was asked, or a takeover moved it. */
  held_since: number
  settled_at: number | null
}

/** A checkout a thread registered as its own (`frizzctl worktree register`). `path` is canonical. */
export interface ThreadWorktreeRow {
  id: string
  thread_slug: string
  path: string
  base: string | null
  created_at: number
}

/** A worker's registered WATCH on its own running work — a background shell it launched or a sub-agent
 *  it dispatched (plans/rest-by-registration.md, 2026-08-26).
 *
 *  ONE-SHOT, unlike PrWatchRow: the thing it names either finishes, in which case the runtime's own
 *  completion notification wakes the thread and the row settles, or the row's own timeout elapses and
 *  frizz wakes the thread to re-decide. There is no cursor because there is no stream of events to be
 *  caught up on — a shell finishes once. */
export interface ThreadWatchRow {
  id: string
  thread_slug: string
  kind: "shell" | "agent"
  /** The handle the worker was shown — a runtime task id, a launch tool_use id, or the op's label. */
  target: string
  /** Epoch ms at which this watch cancels itself and wakes the thread. Never null: the registering tool
   *  refuses without one, which is the whole difference from a fence that could park indefinitely. */
  expires_at: number
  state: "armed" | "dropped" | "expired" | "settled"
  created_at: number
  settled_at: number | null
}

/** A worker's registered QUESTION for the human — one row per ROOT question, its follow-up tree inside
 *  `spec` (plans/rest-by-registration.md, 2026-08-26).
 *
 *  IT HAS NO EXPIRY, which is the one real difference from ThreadWatchRow. A watch waits on WORK, and
 *  work ends; a question waits on a PERSON, and a person owes an answer until they give one. A question
 *  that timed out would either re-ask as noise or silently drop something the human still owed. */
export interface ThreadQuestionRow {
  id: string
  thread_slug: string
  /** The question tree as JSON, validated at the RPC boundary and stored verbatim (AskedQuestion). */
  spec: string
  state: "open" | "answered" | "withdrawn" | "dismissed"
  /** The structured answer as JSON — keyed by question id and restating each question's text, because
   *  the worker never saw the id. Null until the human sends, and forever on a settled-unanswered row. */
  answer: string | null
  /** 0 until the worker has RECEIVED the answer — set when the wake carrying it reaches the outbox's
   *  `delivered` state (scheduler.settleQuestionAnswers), never when the wake is merely queued.
   *  Answering and DELIVERING are separate, exactly as they are for a wake: an answer given while the
   *  worker's process was down must survive the gap. */
  delivered: number
  /** The `wake_delivery` row currently carrying this settlement, or null before its first offer. Kept
   *  after a failed delivery (exhausted or superseded) as the record of that failure, which is what
   *  lets the scheduler re-offer the settlement rather than leave it stranded — see
   *  scheduler.evalQuestionAnswers. Absent from a row written before 2026-10-01 (null). */
  delivery_id: string | null
  /** The id the WORKER chose in its ```question fence (`settings-store`), unique within the thread for
   *  good; null on a question `ask` registered, which only ever had the minted `qst_…` above. Added by
   *  ALTER on older files (2026-10-13); optional so a hand-built fixture row need not spell it. */
  handle?: string | null
  /** A TAKEOVER'S CARRIED SETTLEMENT (storage takeOverThread): the id the OLD thread's worker asked it
   *  under, and its spec with every id in its tree. Read only by the answer wake (board wakeQuestionName,
   *  wakeQuestionSpec), so the new worker is told what the human said under the names it will find in the
   *  handoff. The row itself answers to no worker-visible name: its own `handle` is null, its `spec` has
   *  no ids, and its id carries CARRIED_QUESTION_ID_PREFIX. Null on every other row. */
  carried_handle?: string | null
  carried_spec?: string | null
  /** THE ROW THIS QUESTION WENT ON AS, once it left its thread with its card still open: a takeover's caller has
   *  it now, or the parent of a thread that became a child (moveChildQuestions). This row is `withdrawn`, and
   *  this says why. Null on every other row. */
  moved_to?: string | null
  asked_at: number
  settled_at: number | null
}

/** One open question as it stands on the thread it moved to: its row there, the id that thread names it by, and
 *  the id the thread it left had for it. */
export interface MovedQuestion {
  id: string
  name: string | null
  was: string | null
  spec: string
}

/** The id prefix of a takeover's carried settlement. It begins with `_`, which no worker id can (the
 *  question fence's id grammar, shared question-fence.ts), so no fence, reference or `unask` a worker
 *  writes can ever name one. */
export const CARRIED_QUESTION_ID_PREFIX = "_carried_"

/** One operator-authored steer that Frizz delivered into a sub-agent from its drawer.
 *
 * The Claude broker accepts the plaintext but does not write a user record into the child's JSONL,
 * so without this tiny delivery journal the drawer permanently forgets the operator's own message.
 * `delivery_id` is the transport idempotency key: a retried RPC is one visible message, not two. */
export interface SubAgentSteerRow {
  thread_slug: string
  subagent_id: string
  delivery_id: string
  message: string
  sent_at: number
}

/** A human lifecycle action on a thread (Snooze or Mark as done), spliced into its transcript as a
 *  `boundary: "human"` divider so it divides stretches for collapsing, queue windowing and landing. */
export type ThreadHumanInteractionKind = "snooze" | "done"

export interface ThreadHumanInteractionRow {
  id: string
  thread_slug: string
  kind: ThreadHumanInteractionKind
  at: string // ISO8601 UTC
}

/** One end of a takeover link: the other thread, by slug and title, and when the takeover happened. */
export interface ThreadContinuationLink {
  slug: string
  title: string
  at: string // ISO8601 UTC
}
export interface ThreadContinuations {
  from?: ThreadContinuationLink
  into: ThreadContinuationLink[]
}

/** What a takeover moved, by kind: each moved row's id, so the worker is told what it now owns. A question
 *  is asked again on the caller under a new id (the source's row is withdrawn): `questions` lists the new ids. */
/** A takeover's re-asked question renamed off an id the caller already used (`staging` → `staging-2`). */
export interface QuestionRename {
  from: string
  to: string
  /** What took the new id: a question asked again (`open`), or an answer or dismissal still owed. */
  state: "open" | "answered" | "dismissed"
}

/** What a committed takeover stored (SessionRow.continued_moves): what it moved, and WHICH thread it took
 *  over. A slug names a thread only while that thread exists; one forgotten frees its slug for another, so
 *  the receipt is replayed only for the same session id. */
export interface CommittedTakeover extends TakeoverMoves {
  source?: { slug: string; sessionId: string }
}

export interface TakeoverMoves {
  timers: string[]
  prWatches: string[]
  commandWatches: string[]
  /** Board watches (`bdw_…`) moved onto the caller. Optional: a takeover committed before 2026-12-10 dropped them. */
  boardWatches?: string[]
  /** Thread watches (`thw_…`) moved onto the caller (2026-12-10). */
  threadWatches?: string[]
  /** Questions other threads asked the source, which the caller now owes the answers to, and questions the
   *  source asked others, whose answers come to the caller (`ask_…`, 2026-12-15). */
  asksOwed?: string[]
  asksOut?: string[]
  /** Open questions asked again on the caller: each new row's id, and the id the worker names it by. */
  questions: { id: string; name: string | null }[]
  /** Ids the caller already answered to, so what was placed under them took the next free one: the one
   *  map the handoff, the reply and the wakes all name it by (allocateQuestionIds). */
  renamedQuestions: QuestionRename[]
  /** Answers (and dismissals) the human gave the source that had not reached its worker yet, copied onto
   *  the caller to be delivered there once: the new rows' ids. */
  answers: string[]
  worktrees: { id: string; path: string }[]
  links: string[]
  /** Saved links whose label the caller already used for a different target, kept under a new label. */
  relabeledLinks: { id: string; label: string }[]
  children: string[]
  /** The caller was a child of the source, or under one of its children, and reports to the human now: the
   *  parent it had (2026-12-22). */
  leftParent?: string
  /** The goal moved onto the caller; false when the source had none, or the caller already had its own. */
  goal: boolean
  /** The goal stayed on the source because the caller already had one of its own. */
  goalKept: boolean
  /** The source's title, with its provenance, is the caller's now. Optional, as are the next: a takeover
   *  committed before 2026-12-14 always copied it and recorded neither. */
  title?: boolean
  /** The caller kept its own title, because a human set it or pinned the thread. */
  titleKept?: boolean
  pinned: boolean
}

// ---- THE PER-THREAD REGISTRIES, READ WHOLE -------------------------------------------------------
// Five little tables hang off a thread — its timers, its PR watchers, its watches, its questions, its
// completion — and the board reads all five for EVERY row it assembles. One query per thread per table
// is fine at ten threads and is not fine at six hundred: measured on a copy of the maintainer's own
// board (558 rows), a single rebuild issued 2,794 statements, of which 2,790 were exactly these five
// asked 558 times each, and took 30.5ms. node:sqlite is SYNCHRONOUS, so that is 30.5ms of blocked event
// loop — and a rebuild fires on a 150ms debounce whenever any agent writes into `.frizz`, plus every
// 15s regardless. On the live server that landed as a board RPC answering in 49-1069ms (median ~270ms)
// against 4.5-10ms on an idle one, and 220 "tick took Nms" warnings in a day.
//
// So the board asks each table ONCE and indexes the answer by slug. These readers are the batched half;
// the per-thread `listX(slug)` calls remain for the worker tools and the scheduler, which genuinely
// want one thread. Each batched statement carries the SAME predicate and the SAME ORDER BY as the
// per-thread one it replaces — that is what makes the two byte-identical, and it is the thing to
// re-check if either statement is ever edited.
//
// Insertion order is what makes the grouping faithful: a Map preserves it, and so does an array push,
// so each bucket comes out in exactly the order the global ORDER BY produced — which is the per-slug
// ORDER BY restricted to that slug, because every one of these orders on columns the slug does not
// participate in.
// Two registry buckets hold the same rows: same length, and each row's columns equal. Rows are flat
// objects of SQLite scalars, so a key-by-key === is the whole comparison.
function sameRows<Row extends object>(a: readonly Row[], b: readonly Row[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as Record<string, unknown>
    const y = b[i] as Record<string, unknown>
    if (x === y) continue
    const keys = Object.keys(x)
    if (keys.length !== Object.keys(y).length) return false
    for (const key of keys) if (x[key] !== y[key]) return false
  }
  return true
}

// Where `slug` sits (or would sit) in a slug-ordered session snapshot — the ORDER BY slug of
// `selAll`. Slugs are ASCII (ThreadSlug), so JS string order is SQLite's BINARY order for them.
function sortedIndex(rows: readonly SessionRow[], slug: string): number {
  let lo = 0
  let hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (rows[mid].slug < slug) lo = mid + 1
    else hi = mid
  }
  return lo
}

function groupBySlug<Row extends { thread_slug: string }>(rows: Row[], slugOf: (row: Row) => string = (row) => row.thread_slug): Map<string, Row[]> {
  const bySlug = new Map<string, Row[]>()
  for (const row of rows) {
    const slug = slugOf(row)
    const bucket = bySlug.get(slug)
    if (bucket) bucket.push(row)
    else bySlug.set(slug, [row])
  }
  return bySlug
}

export interface Storage {
  /** The SHARED connection — raw, unscoped. Prefer `scope`; see project-scope.ts. */
  db: Database
  /** Every statement bound to this project. What wake-store.ts and tail-cache.ts build on. */
  scope: ProjectScope
  projectId: string
  interactions: InteractionStore
  getSession(slug: string): SessionRow | undefined
  // Every registered row, newest schema first. The array and the rows in it are SHARED and CACHED
  // between callers (see the cache note at the implementation) — read them, never mutate them.
  allSessions(): readonly SessionRow[]
  subscribeSessionLifecycle(listener: (event: SessionLifecycleEvent) => void): () => void
  upsertSession(row: SessionRow): void
  // Claim a previously-unowned slug without ever replacing its current owner. This is the registry
  // compare-and-swap used by cold adoption after spawn: a competing writer either wins atomically or
  // leaves its row byte-for-byte untouched. Unlike the legacy upsert, identity columns are part of the
  // same INSERT so backend/native-session ownership can never be partially updated across backends.
  insertSessionIfAbsent(row: SessionRow): boolean
  getAdoptionClaim(slug: string): AdoptionClaimRow | undefined
  getAdoptionRuntimeSnapshot(slug: string): {
    session: SessionRow | undefined
    claim: AdoptionClaimRow | undefined
  }
  allAdoptionClaims(): AdoptionClaimRow[]
  allRetiredAdoptionAttempts(): RetiredAdoptionAttemptRow[]
  // INSERT ... WHERE no session owner exists. The slug PK and token UNIQUE constraint serialize
  // separate Frizz processes/connections; a loser never reaches the spawn.
  reserveAdoptionClaim(reservation: AdoptionReservation): boolean
  recordAdoptionPane(
    slug: string,
    attemptToken: string,
    identity: AdoptionPaneIdentity,
    leaseExpiresAtMs: number,
  ): boolean
  // Revalidate the exact token while holding SQLite's write lock across the spawn and its first
  // identity bind. Recovery on another connection cannot retire the token in the validation→spawn
  // gap. LEGACY SHAPE: only the multiplexer-era adoption spawn bound an identity here — a
  // broker-backed adoption reserves and finalizes without one, so nothing outside the tests reaches
  // this today.
  withAdoptionSpawnFence<T>(
    slug: string,
    attemptToken: string,
    leaseExpiresAtMs: number,
    spawn: (bindPane: (identity: AdoptionPaneIdentity, leaseExpiresAtMs: number) => boolean) => T,
  ): AdoptionSpawnFenceResult<T>
  // The session INSERT and claim finalization are one SQLite transaction. False means another row
  // won; the spawned attempt remains recoverable and its owner/restart must clean it up against the
  // exact identity it recorded, never by name.
  finalizeAdoptionClaim(slug: string, attemptToken: string, row: SessionRow, finalizedAtMs: number): boolean
  // Reuse the durable binding for a legitimate resume without an unbound gap. While reserved/spawned,
  // every reader sees a conflict and fails closed; recovery restores a finalized binding with the
  // identity columns cleared.
  rearmFinalizedAdoptionClaim(reservation: AdoptionReservation, previousAttemptToken: string): boolean
  finalizeAdoptionRespawnClaim(
    slug: string,
    attemptToken: string,
    sessionId: string,
    finalizedAtMs: number,
  ): boolean
  // The live owner may abandon only its own non-finalized token after proving nothing still runs
  // under it.
  abandonAdoptionClaim(slug: string, attemptToken: string): boolean
  // Lease takeover is itself CAS + leased, so two booting servers cannot both clean one attempt and
  // a recovery process killed midway can be safely superseded after its recovery lease expires.
  beginAdoptionRecovery(
    slug: string,
    attemptToken: string,
    recoveryToken: string,
    nowMs: number,
    leaseExpiresAtMs: number,
  ): AdoptionClaimRow | undefined
  finishAdoptionRecovery(slug: string, attemptToken: string, recoveryToken: string): boolean
  retireFinalizedAdoptionClaim(slug: string, sessionId: string, attemptToken: string): boolean
  markRead(slug: string, at?: string): void
  setUnread(slug: string, unread: boolean): void
  setUnreadIfCurrent(slug: string, sessionId: string, generation: number, unread: boolean): boolean
  setExited(slug: string, exited: boolean): void
  setExitedIfCurrent(slug: string, sessionId: string, generation: number, exited: boolean): boolean
  // Completion is one CAS write: a verified stopped runtime becomes exited + Done together, while
  // clearing stale attention/wake state. A replaced owner/generation observes zero changes.
  // `at` stamps `archived_at` (now by default), unless the row was already archived.
  completeIfCurrent(slug: string, sessionId: string, generation: number, at?: string): boolean
  setRestedAt(slug: string, at: string): void
  setRestedAtIfCurrent(slug: string, sessionId: string, generation: number, at: string): boolean
  setSeenAt(slug: string, at: string): void
  // Cache/clear the discovered transcript filename stem (the read-side discovery fallback's result).
  setTranscriptId(slug: string, transcriptId: string | null): void
  setTranscriptIdIfCurrent(
    slug: string,
    sessionId: string,
    generation: number,
    transcriptId: string | null,
  ): boolean
  // Explicit lifecycle write (Archive button / Reopen), and the ONLY way to archive. Keeps the legacy
  // `archived` flag in sync so pre-restart readers of that column stay honest; archiving also clears
  // unread (never badge a deliberately-shelved thread).
  //
  // There was a `setArchived` beside this that wrote ONLY that legacy column. It is gone, because the
  // column is no longer what anything reads: `effectiveSessionState` (board.ts) consults it only when
  // `state` is NULL, and every row the dispatch path creates has an explicit `state`. So the legacy
  // setter's one caller (the archiveThread RPC) reported success while the card never moved.
  //
  // Archiving stamps `archived_at` with `at` (now by default), keeping the instant a row that was
  // already archived holds; opening clears it.
  setState(slug: string, state: "open" | "archived", at?: string): void
  setStateIfCurrent(
    slug: string,
    sessionId: string,
    generation: number,
    state: "open" | "archived",
    at?: string,
  ): boolean
  // THE HUMAN'S SNOOZE, whichever kind, replacing the one that stood; null wakes the thread. With
  // `ifCurrent` it writes only while the row is still that session and generation, and answers false when
  // it is not, so a stale card cannot park a thread that has since been re-dispatched.
  setSnooze(slug: string, snooze: SnoozeWrite | null, ifCurrent?: { sessionId: string; generation: number }): boolean
  // The scheduler's half: news a watcher delivered, or a bump that has settled, ends the CLOCK snooze and
  // nothing else. "Until activity" ends on what the human has to see, which the board decides.
  clearClockSnooze(slug: string): void
  // End the "until activity" snooze taken at exactly `since`, so an end decided against one snooze can never
  // undo a newer one.
  endActivitySnooze(slug: string, since: string): boolean
  // Pin/unpin: the instant is the pinned band's order, null clears it. Unguarded like setSnooze(null) —
  // the RPC resolves the owning session first.
  setPinnedAt(slug: string, at: string | null): void
  // The Running band's entry instant (SessionRow.running_since): the board writes it when it first finds
  // the thread in the band and clears it (null) when it first finds it outside. Unguarded: the board
  // writes what the row it just built from says.
  setRunningSince(slug: string, at: string | null): void
  // Rearrange the pinned band to `slugs`, top first, by re-dealing the instants it already holds — see
  // reorderPinnedStmts below. Pins and unpins nothing: a slug not on the shelf is ignored, and a pinned
  // thread the caller did not list keeps its place after the ones it did.
  reorderPinned(slugs: readonly string[]): void
  // Remember that Done on this thread leaves its pin alone (SessionRow.leave_pinned_at). Unguarded: the
  // completion RPC resolves the owning session first.
  setLeavePinnedAt(slug: string, at: string): void
  // Write the instants a drag in All projects' pinned band dealt out (the browser deals them, since the
  // band spans projects — shared PlacePinnedThreadsInput). Only a slug already pinned is written, so a
  // reorder can never pin anything.
  placePins(pins: readonly { slug: string; at: string }[]): void
  // The thread's labels, whole (SessionRow.labels): an empty list clears the column. Unguarded like the
  // pin: the RPC folds and merges the names (router editThreadLabels), and a label outlives a re-dispatch.
  setLabels(slug: string, labels: readonly string[]): void
  // Arm / edit / clear the thread's RECURRING PROMPT in ONE write, because the popover's textarea, its
  // two trigger toggles and its minutes field are all views of one row — split into separate writes, a
  // tab holding a stale copy of one of them would clobber the rest.
  //
  // GENERATION DISCIPLINE: a change to the TEXT or the INTERVAL mints a fresh `armed_at`, superseding
  // any delivery already queued under the old settings; a bare trigger flip preserves it, so switching
  // a trigger off and on cannot re-run a delivery the operator just watched land. A null prompt clears
  // the row outright.
  //
  // Session-guarded: this comes from a browser tab that may be looking at a thread which has since been
  // re-dispatched.
  setRecurringPromptIfCurrent(slug: string, sessionId: string, generation: number, write: RecurringWrite): boolean
  // The WORKER's path to the same row, from `frizzctl goal`. Deliberately keyed on the
  // slug ALONE, with no session/generation guard, because the MCP server cannot satisfy one: it is
  // spawned with its thread's slug and keeps it across a resume, while the session id and generation
  // bump underneath it — so a guard here would fail exactly on the long-lived thread this exists for.
  // The slug is stamped into that server's env by frizz itself and is not attacker-controlled.
  setRecurringPromptBySlug(slug: string, write: RecurringWrite): boolean
  // ---- ONE-OFF TIMERS (scheduler SOURCE 6) -------------------------------------------------------
  // Arm one. `id` is minted by the caller so the row and the scheduler's delivery id agree without a
  // read-back. Slug-keyed for the same reason the recurring prompt's worker path is.
  armThreadTimer(timer: { id: string; slug: string; prompt: string; description?: string | null; fireAtMs: number; createdAtMs: number }): void
  // A thread's timers, newest deadline last. `armedOnly` is what the worker's tool reads back; the full
  // set is for tests and diagnostics.
  listThreadTimers(slug: string, opts?: { armedOnly?: boolean }): ThreadTimerRow[]
  /** Every thread's ARMED timers at once, keyed by slug — the board's read (see groupBySlug above).
   *  Same predicate and same `fire_at, id` order as `listThreadTimers(slug, { armedOnly: true })`; a
   *  thread with none is ABSENT from the map, so a caller reads `?? []` for the empty array. */
  armedThreadTimersBySlug(): ReadonlyMap<string, readonly ThreadTimerRow[]>
  getThreadTimer(id: string): ThreadTimerRow | undefined
  // Every armed timer that is due, across all threads — the scheduler's one read per tick.
  dueThreadTimers(nowMs: number): ThreadTimerRow[]
  // Withdraw one. Scoped to the slug so a worker can only ever cancel its OWN, and only an ARMED timer
  // moves: cancelling one that already fired is a no-op, not a rewrite of history.
  cancelThreadTimer(slug: string, id: string, settledAtMs: number): boolean
  // Terminal for the scheduler: this timer's delivery has settled, so it must never be queued again.
  // Guarded on `armed` so a cancel that raced the delivery keeps its own verdict.
  markThreadTimerFired(id: string, settledAtMs: number): boolean
  // ---- REGISTERED PR WATCHERS --------------------------------------------------------------------
  // The same shape as the timers above and for the same reason: a thread may hold many, each with its own
  // identity, so the record of intent is a TABLE. `id` is minted by the caller so the row and the
  // scheduler's delivery ids agree without a read-back.
  /** `kind` defaults to `pull` — the registry was PR-only until 2026-09-14 and every older caller means that. */
  armPrWatch(watch: {
    id: string; slug: string; kind?: "pull" | "issue" | "run"; owner: string; repo: string; number: number; createdAtMs: number; expiresAtMs: number
    /** `run` rows only — see PrWatchRow. `cursor` seeds what the registration already told the worker. */
    runSha?: string | null; runWorkflow?: string | null; runNodeId?: string | null; cursor?: string | null
  }): void
  /** A commit-form run watch found its run: from now on it is an ordinary run watch. Guarded on `armed`. */
  resolveRunWatch(id: string, runId: number, nodeId: string): boolean
  /** Every armed watcher whose expiry has passed — settled by the scheduler, not polled again. */
  expiredPrWatches(nowMs: number): PrWatchRow[]
  // A thread's watchers, oldest first. `armedOnly` is what the worker's tool reads back and what the
  // board lists; the full set is for diagnostics.
  listPrWatches(slug: string, opts?: { armedOnly?: boolean }): PrWatchRow[]
  /** Every thread's ARMED watchers at once, keyed by slug — the board's read (see groupBySlug above).
   *  Same predicate and same `created_at, id` order as `listPrWatches(slug, { armedOnly: true })`;
   *  a thread with none is ABSENT from the map. */
  armedPrWatchesBySlug(): ReadonlyMap<string, readonly PrWatchRow[]>
  getPrWatch(id: string): PrWatchRow | undefined
  // Every armed watcher across all threads — the scheduler's one read per tick.
  armedPrWatches(): PrWatchRow[]
  // Withdraw one. Scoped to the slug so a worker can only ever drop its OWN, and only an ARMED row moves.
  dropPrWatch(slug: string, id: string, settledAtMs: number): boolean
  // Terminal, and NOT the ordinary path: a watcher settles only when its PR is merged or closed, because
  // there is nothing further to report. Everything else leaves it armed.
  settlePrWatch(id: string, settledAtMs: number): boolean
  // Persist what has already been reported. Guarded on `armed` so a cursor written after the worker
  // dropped the row cannot resurrect it.
  setPrWatchCursor(id: string, cursor: string): boolean
  // ---- REGISTERED COMMAND WATCHES (scheduler SOURCE 13) ------------------------------------------
  // Slug-keyed for the timers' reason. `id` is minted by the caller so the row and the scheduler's
  // delivery ids agree without a read-back. `firstRun` is the registration's own check, recorded on the
  // row it armed so the read-back and the cadence both start from it.
  armCommandWatch(watch: { id: string; slug: string; command: string; description?: string | null; everyMs: number; createdAtMs: number; expiresAtMs: number; firstRun?: CommandWatchRunRecord }): CommandWatchRow
  /** A thread's command watches, oldest first; `armedOnly` is what the worker reads back. */
  listCommandWatches(slug: string, opts?: { armedOnly?: boolean }): CommandWatchRow[]
  /** Every thread's ARMED command watches at once, keyed by slug — the board's read (see groupBySlug). */
  armedCommandWatchesBySlug(): ReadonlyMap<string, readonly CommandWatchRow[]>
  getCommandWatch(id: string): CommandWatchRow | undefined
  /** Every armed command watch across all threads — the scheduler's one read per tick. */
  armedCommandWatches(): CommandWatchRow[]
  /** Every armed watch whose `for` has run out. */
  expiredCommandWatches(nowMs: number): CommandWatchRow[]
  /** Record a finished check. Guarded on `armed`, so a run that lands after a drop cannot rewrite it. */
  recordCommandWatchRun(id: string, run: CommandWatchRunRecord): boolean
  /** The worker's own withdrawal. Scoped to the slug, so one thread can never drop another's. */
  dropCommandWatch(slug: string, id: string, settledAtMs: number): boolean
  /** Terminal: the command passed, ran out of time, or Frizz may no longer run it. Guarded on `armed`. */
  settleCommandWatch(id: string, state: "passed" | "expired" | "cancelled", settledAtMs: number): boolean
  // ---- BOARD WATCHES (`frizzctl watch-board`, 2026-12-07; scheduler SOURCE 19) ---------------------------
  armBoardWatch(watch: { id: string; slug: string; board: string | null; settleMs: number; createdAtMs: number; expiresAtMs: number; cursor: string; events?: string | null; allBoards?: boolean; urgentSettleMs?: number | null; label?: string | null }): BoardWatchRow
  /** Re-registration with other options (2026-12-10): same id, new options, a fresh expiry and cursor. Guarded on `armed`. */
  updateBoardWatch(id: string, watch: { settleMs: number; expiresAtMs: number; cursor: string; events: string | null; urgentSettleMs: number | null; label: string | null }): boolean
  /** A thread's board watches, oldest first; `armedOnly` is what the worker reads back. */
  listBoardWatches(slug: string, opts?: { armedOnly?: boolean }): BoardWatchRow[]
  getBoardWatch(id: string): BoardWatchRow | undefined
  /** Every thread's ARMED board watches at once, keyed by slug — the board's read (see groupBySlug). */
  armedBoardWatchesBySlug(): ReadonlyMap<string, readonly BoardWatchRow[]>
  /** Every armed board watch across all threads — the scheduler's one read per tick. */
  armedBoardWatches(): BoardWatchRow[]
  /** Persist what has been reported. Guarded on `armed`, so a cursor written after a drop cannot revive it. */
  setBoardWatchCursor(id: string, cursor: string): boolean
  /** The worker's own withdrawal. Scoped to the slug, so one thread can never drop another's. */
  dropBoardWatch(slug: string, id: string, settledAtMs: number): boolean
  /** Its `for` ran out. Guarded on `armed`. */
  expireBoardWatch(id: string, settledAtMs: number): boolean
  // ---- THREAD WATCHES (`frizzctl watch-thread`, 2026-12-10; scheduler SOURCE 20) ---------------------------
  armThreadStatusWatch(watch: { id: string; slug: string; targetProject: string | null; targetSlug: string; events: string; settleMs: number; once: boolean; createdAtMs: number; expiresAtMs: number; cursor: string }): ThreadStatusWatchRow
  /** Re-registration with other options: same id, new options, a fresh expiry and cursor. Guarded on `armed`. */
  updateThreadStatusWatch(id: string, watch: { events: string; settleMs: number; once: boolean; expiresAtMs: number; cursor: string }): boolean
  /** A thread's thread watches, oldest first; `armedOnly` is what the worker reads back. */
  listThreadStatusWatches(slug: string, opts?: { armedOnly?: boolean }): ThreadStatusWatchRow[]
  getThreadStatusWatch(id: string): ThreadStatusWatchRow | undefined
  /** Every thread's ARMED thread watches at once, keyed by the watcher's slug — the board's read. */
  armedThreadStatusWatchesBySlug(): ReadonlyMap<string, readonly ThreadStatusWatchRow[]>
  /** Every armed thread watch across all threads — the scheduler's one read per tick. */
  armedThreadStatusWatches(): ThreadStatusWatchRow[]
  /** Persist what has been reported. Guarded on `armed`. */
  setThreadStatusWatchCursor(id: string, cursor: string): boolean
  /** The worker's own withdrawal. Scoped to the slug, so one thread can never drop another's. */
  dropThreadStatusWatch(slug: string, id: string, settledAtMs: number): boolean
  /** Terminal: its `for` ran out, its one wake went out (`--once`), or the watched thread is gone. Guarded on `armed`. */
  settleThreadStatusWatch(id: string, state: "expired" | "fired" | "gone", settledAtMs: number): boolean
  // ---- MONITORS (`frizzctl monitor add --persistent`, 2026-11-02) — command_watch rows of kind 'monitor' ------------
  armMonitor(monitor: { id: string; slug: string; command: string; description?: string | null; createdAtMs: number; expiresAtMs: number }): CommandWatchRow
  /** A monitor's script was started (again): counts the start and records the group it leads. */
  noteMonitorStart(id: string, pid: number | null, startedAtMs: number): boolean
  /** One event printed. Returns the monitor's event count after it, or undefined when the row is no
   *  longer armed (a drop that landed while the line was in flight wins). */
  recordMonitorEvent(id: string, event: { atMs: number; text: string }): number | undefined
  /** How the script ended, and its process group forgotten. Not guarded on `armed`: an exit after a drop
   *  is still how it ended. */
  recordMonitorExit(id: string, run: CommandWatchRunRecord): boolean
  /** Keep a new aside, and drop the thread's oldest past `keep`. */
  addThreadAside(aside: { id: string; slug: string; question: string; askedAtMs: number }, keep: number): void
  updateThreadAside(id: string, progress: { status: ThreadAsideRow["status"]; answer: string; steps: string; error: string | null }): boolean
  getThreadAside(id: string): ThreadAsideRow | undefined
  /** A thread's newest asides, newest first. */
  listThreadAsides(slug: string, limit: number): ThreadAsideRow[]
  // A label is a stable slot: re-registering it updates the destination without moving the row.
  upsertThreadLink(link: { id: string; slug: string; kind: "link" | "file"; label: string; target: string; createdAtMs: number }): ThreadLinkRow
  listThreadLinks(slug: string): ThreadLinkRow[]
  threadLinksBySlug(): ReadonlyMap<string, readonly ThreadLinkRow[]>
  dropThreadLink(slug: string, id: string): boolean
  // A checkout is a stable slot per thread: registering it again keeps the row, and a `base` given
  // replaces the one it had (none given keeps it).
  upsertThreadWorktree(worktree: { id: string; slug: string; path: string; base: string | null; createdAtMs: number }): { row: ThreadWorktreeRow; existed: boolean }
  listThreadWorktrees(slug: string): ThreadWorktreeRow[]
  /** EVERY PROJECT'S registered checkouts, for the file readers' roots (worktree-changes.ts
   *  registeredWorktreeRoots). Unscoped on purpose: one machine database holds every project (frizz-db.ts),
   *  and every project's file gate has to answer alike, because the Console sends a path outside every
   *  project to whichever board is open first (web lib/consoleProjects.ts). */
  registeredCheckoutPaths(): string[]
  /** By `wtr_…` id or by path. */
  dropThreadWorktree(slug: string, idOrPath: string): boolean
  /** Tick or untick one box on the human's to-do list. */
  setHumanTodo(slug: string, itemId: string, done: boolean, atMs: number): void
  /** A send told the worker these ticks. Writes the ticks too, so the report stands even if it overtook
   *  its own tick request. */
  reportHumanTodos(slug: string, todos: readonly { id: string; done: boolean }[], atMs: number): void
  humanTodoTicksBySlug(): ReadonlyMap<string, readonly ThreadHumanTodoRow[]>
  /** Store the human's to-do list as `frizzctl todo` leaves it, whole (human-todos.ts). */
  putHumanSteps(slug: string, atMs: number, steps: readonly HumanStep[]): void
  /** Every thread's list as `frizzctl todo` last left it. */
  humanStepsBySlug(): ReadonlyMap<string, RegisteredHumanSteps>
  /** Save the next version of a thread's `SIGNOFF.md` and return its number. */
  saveSignOff(slug: string, version: { atMs: number; note: string; text: string }): number
  /** The version numbered `rev`, or with none the newest one saved. */
  signOffVersion(slug: string, rev?: number): SignOffVersionRow | undefined
  /** Every thread's newest version, for the board. */
  signOffsBySlug(): ReadonlyMap<string, SignOffVersionRow>
  /** Give `to` every version `from` had by `untilMs`: a fork starts from its original's sign-off, a takeover from
   *  the whole of it. */
  copySignOffs(from: string, to: string, untilMs?: number): void
  /** Stamp this thread as one that keeps a `SIGNOFF.md` — see SessionRow.sign_off_file. */
  setSignOffFile(slug: string): void
  /** Where the thread rests, as its last `frizzctl signoff` left it — see SessionRow.sign_off_rest. */
  setSignOffRest(slug: string, rest: string): void
  /** Register a watch, or return the armed one already covering this (thread, kind, target). Idempotent
   *  by that triple, so a worker re-registering the same wait after a wake gets one row, not two. */
  armThreadWatch(watch: { id: string; slug: string; kind: "shell" | "agent"; target: string; createdAtMs: number; expiresAtMs: number }): ThreadWatchRow
  listThreadWatches(slug: string, opts?: { armedOnly?: boolean }): ThreadWatchRow[]
  /** Every thread's ARMED watches at once, keyed by slug — the board's read (see groupBySlug above).
   *  Same predicate and same `created_at, id` order as `listThreadWatches(slug, { armedOnly: true })`;
   *  a thread with none is ABSENT from the map. */
  armedThreadWatchesBySlug(): ReadonlyMap<string, readonly ThreadWatchRow[]>
  getThreadWatch(id: string): ThreadWatchRow | undefined
  /** Every armed watch whose timeout has elapsed — the scheduler cancels these and wakes their threads. */
  expiredThreadWatches(nowMs: number): ThreadWatchRow[]
  /** Every armed watch on the machine, across threads — the scheduler's own sweep, which has to ask
   *  each one whether the work it names is still running. */
  armedThreadWatches(): ThreadWatchRow[]
  /** The worker's own unwatch. Scoped to the thread so one thread can never drop another's row. */
  dropThreadWatch(slug: string, id: string, settledAtMs: number): boolean
  /** The watched thing finished on its own — the runtime already woke the thread, so this only records
   *  that the row is no longer a reason to wait. */
  settleThreadWatch(id: string, settledAtMs: number, state?: "expired" | "settled"): boolean
  // ---- THE WORKER'S REGISTERED QUESTIONS -----------------------------------------------------------
  /** Register one root question. Never idempotent, unlike a watch: two identically-worded questions are
   *  two things the human owes an answer to, and collapsing them would silently drop one. */
  askThreadQuestion(q: { id: string; slug: string; spec: string; askedAtMs: number; handle?: string | null }): ThreadQuestionRow
  /** Replace an OPEN question's tree — the one write that changes what a registered question asks, and
   *  it only ever GROWS it: a follow-up the worker wrote in a later message, attached under the option it
   *  names (server question-fences.ts). Guarded on `state = 'open'` so a tree the human has already
   *  answered, or the worker withdrew, is never rewritten under its answer; false when nothing changed. */
  growThreadQuestionSpec(slug: string, id: string, spec: string): boolean
  listThreadQuestions(slug: string, opts?: { openOnly?: boolean }): ThreadQuestionRow[]
  /** Every thread's questions at once, keyed by slug — the board's read (see groupBySlug above).
   *  UNFILTERED, matching the board's own `listThreadQuestions(slug)` with no `openOnly`: the card
   *  renders the OPEN ones and `answersInFlight` reads the just-ANSWERED ones off the same list, so
   *  narrowing this to open rows here would silently drop the in-flight half. Same `asked_at, rowid`
   *  order; a thread with none is ABSENT from the map. */
  threadQuestionsBySlug(): ReadonlyMap<string, readonly ThreadQuestionRow[]>
  getThreadQuestion(id: string): ThreadQuestionRow | undefined
  /** Every OPEN question on the machine — what the `done` gate and the board both read. */
  openThreadQuestions(): ThreadQuestionRow[]
  /** The human's answer. Stored, not delivered: `undeliveredSettlements` finds it on the next pass.
   *  `evenWithdrawn`: the human was already answering when the worker took the question out of its sign-off file
   *  (plans/sign-off-file.md), so the card stood on their screen and their answer still counts. `spec`: the words they
   *  answered, when the file has reworded it since. */
  answerThreadQuestion(id: string, answer: string, atMs: number, options?: { evenWithdrawn?: boolean; spec?: string }): boolean
  /** Settled but not yet told to the worker — the scheduler's delivery queue. Answers AND dismissals,
   *  because a dismissal is news the worker needs ("decide it yourself") even though it wakes nobody on
   *  its own: it rides the next answer's wake. A withdrawal is absent because the worker DID that. */
  undeliveredSettlements(): ThreadQuestionRow[]
  /** Record which outbox row is carrying this settlement. Guarded on `delivered = 0`: a settlement the
   *  worker already has is never re-attached to a new delivery. */
  assignSettlementDelivery(id: string, deliveryId: string): boolean
  /** Mark every settlement the named delivery carried as RECEIVED; the count of rows it flipped. Called
   *  only once that delivery reached the outbox's `delivered` state. */
  markSettlementsDeliveredBy(deliveryId: string): number
  markSettlementDelivered(id: string): boolean
  /** The worker's own `unask`, thread-scoped so one thread can never withdraw another's question. */
  withdrawThreadQuestion(slug: string, id: string, atMs: number): boolean
  /** The human's x. Distinct from `withdrawn` on purpose: the two states answer different questions
   *  about what happened, and the worker is told which. */
  dismissThreadQuestion(id: string, atMs: number): boolean
  /** A send that carried these settlements never reached the worker and the human threw it away (router
   *  dismissFailedFollowUp): an ANSWERED row goes back to open, its card answerable again, and a DISMISSED
   *  row goes back to undelivered, to ride the next send. Thread-scoped; false when the row is in neither
   *  state any more. */
  unsettleUndelivered(slug: string, id: string): boolean
  // ---- THE WORKER'S OWN COMPLETION ----------------------------------------------------------------
  /** Record this thread as done, replacing any earlier record — a worker declaring itself done twice
   *  has not finished two things. The GATE (open questions, live registrations) lives at the RPC, not
   *  here: storage records what happened, it does not decide whether it was allowed. */
  markThreadDone(slug: string, body: string, atMs: number, archiveAtRest?: boolean): void
  /** The thread's completion, or undefined. It is the CALLER's job to check `doneAt` against the newest
   *  user record — a done row is spent by the human sending more work, and this returns it either way.
   *  `archiveAtRest`: the worker ran `frizzctl done --archive`, and the archive has not landed yet. */
  /** When the newest wake on its way to this thread may go out (wake-store.ts: the spacing between a thread's
   *  wakes can put that minutes off), or undefined with none. One whose delivery has failed is not counted. */
  wakeDueAt(slug: string): number | undefined
  getThreadDone(slug: string): { body: string; doneAt: number; archiveAtRest?: boolean } | undefined
  /** Every thread whose `frizzctl done --archive` is still waiting for its rest. */
  threadDoneArchivesPending(): string[]
  /** The pending archive is settled — landed, or spent — so the row stays a plain done. False when none
   *  was pending. */
  settleThreadDoneArchive(slug: string): boolean
  /** Every thread's completion at once, keyed by slug — the board's read (see groupBySlug above). One
   *  row per thread is the table's PRIMARY KEY, so this is a Map of VALUES rather than of arrays, and
   *  a thread with none is ABSENT — the same `undefined` `getThreadDone` returns. */
  threadDoneBySlug(): ReadonlyMap<string, { readonly body: string; readonly doneAt: number }>
  /** Forget it, so the thread is no longer done. */
  clearThreadDone(slug: string): boolean
  // ---- OPERATOR STEERS INTO SUB-AGENT DRAWERS -----------------------------------------------------
  /** Persist only AFTER the broker accepts delivery. Idempotent by delivery id. */
  recordSubAgentSteer(row: { slug: string; subAgentId: string; deliveryId: string; message: string; sentAtMs: number }): void
  listSubAgentSteers(slug: string, subAgentId: string): SubAgentSteerRow[]
  // ---- STEERS AWAITING A REPLY (`threads:` on a thread this one steered) ---------------------------
  /** `slug` steered `toSlug` in `toProject`: a fresh wait for its reply, replacing any earlier one. */
  recordThreadSteer(steer: { slug: string; toProject: string; toSlug: string; sentAtMs: number }): void
  /** `fromSlug` in `fromProject` steered `slug`: the reply to every steer of `slug`'s to it sent before then. */
  recordThreadSteerReply(reply: { slug: string; fromProject: string; fromSlug: string; atMs: number }): boolean
  listThreadSteers(slug: string): ThreadSteerRow[]
  /** Every thread's steers in one read, for the board's build. */
  threadSteersBySlug(): ReadonlyMap<string, readonly ThreadSteerRow[]>
  // ---- QUESTIONS BETWEEN THREADS (`frizzctl ask-thread`) ------------------------------------------
  /** Register a question for `slug`, a thread of THIS project, asked by any project's thread. */
  openThreadAsk(ask: { id: string; slug: string; fromProject: string; fromSlug: string; fromTitle: string; toTitle: string; question: string; askedAtMs: number }): ThreadAskRow
  /** One question by id, if this project's thread is on either end of it. */
  getThreadAsk(id: string): ThreadAskRow | undefined
  /** The questions `slug` still owes an answer to, oldest first. */
  listOwedAsks(slug: string): ThreadAskRow[]
  /** Every question this project's threads still owe an answer to. */
  openOwedAsks(): ThreadAskRow[]
  /** The questions `slug` asked others and has no answer to yet, oldest first. */
  listAsksOut(slug: string): ThreadAskRow[]
  /** …and the ones that have ended, for a park that still names one. */
  listSettledAsksOut(slug: string): ThreadAskRow[]
  /** Every thread's unanswered questions to others in one read, for the board's build. */
  asksOutBySlug(): ReadonlyMap<string, readonly ThreadAskRow[]>
  /** The thread asked has been handed it. */
  deliverThreadAsk(id: string, atMs: number): void
  /** End one that is open. False when it was not, so two endings racing settle it once. */
  settleThreadAsk(id: string, state: Exclude<ThreadAskState, "open">, settledAtMs: number): boolean
  /** The thread asked cannot answer yet, and said so. */
  deferThreadAsk(id: string, atMs: number): boolean
  /** Count one rest sent back over it. False when that rest is already counted, or it is settled. */
  noteAskReminder(id: string, restMs: number): boolean
  // ---- HUMAN LIFECYCLE INTERACTIONS (SNOOZE / MARK AS DONE) ---------------------------------------
  recordHumanInteraction(slug: string, kind: ThreadHumanInteractionKind, at?: string, id?: string): ThreadHumanInteractionRow
  listHumanInteractions(slug: string): ThreadHumanInteractionRow[]
  // ---- THE BUILT-IN SIGN-OFF NUDGE ----------------------------------------------------------------
  // Count one delivered nudge against this thread. It only ever INCREMENTS — the count is cleared by
  // `resetSignoffNudges` when the thread signs off, and by nothing else. It used to reset whenever a
  // supplied anchor changed, which was wrong twice over: anchored on the human's last word, frizz's own
  // delivery (a user record) reset it; anchored on the rest, every new rest reset it. Either way the cap
  // never bit. `anchor` is the delivery id being counted, and counting the SAME one twice is a no-op —
  // one rest yields one delivery id, so a repeat is always a double count rather than a second rest.
  countSignoffNudge(slug: string, anchor: string | null): void
  // Give the allowance back. Called when the thread SIGNS OFF — the only event that proves the nudge
  // worked, and the only one frizz cannot cause by nudging.
  resetSignoffNudges(slug: string): void
  // The same pair for the fence corrections' bumps (scheduler SOURCES 12, 14 and 15). `anchor` is the REST
  // being corrected, and counting the same one twice is a no-op: one rest spends one bump. The allowance
  // comes back when the thread rests on a park Frizz can honour, when a ```question fence registers, or
  // when the human types to the thread after the anchored rest (scheduler evalParkBumpRelease).
  countParkBump(slug: string, anchor: string | null): void
  resetParkBumps(slug: string): void
  // Stamp a delivered ON REST prompt, guarded on the generation so one settling after an edit cannot
  // write onto words it no longer describes.
  stampRecurringRestFired(slug: string, armedAt: string, firedAt: string): boolean
  // Stamp a delivered ON SCHEDULE prompt. Same guard, and load-bearing rather than cosmetic: the next
  // one is due an interval after THIS stamp.
  stampRecurringScheduleFired(slug: string, armedAt: string, firedAt: string): boolean
  // Stamp a delivered POST-COMPACTION prompt. Same guard; cosmetic like the rest trigger's, since a
  // compaction is an event rather than a deadline and every one of them fires.
  stampRecurringCompactFired(slug: string, armedAt: string, firedAt: string): boolean
  // Clears elapsed PROMPTLESS values atomically and returns the number changed. The board calls this at
  // each refresh and at its exact wake timer so restart/reload cannot leave a stale Snoozed marker behind.
  // A snooze carrying a prompt survives its deadline until the scheduler has delivered its bump.
  clearExpiredSnoozes(now: string): number
  // Persist an EXPLICIT human title and LOCK it against every backend auto-title. The flag flips are
  // atomic with the text write so no board refresh, transcript ai-title, resume upsert, or server
  // restart can see the new title as machine-generated or still replaceable.
  setTitle(slug: string, title: string): void
  // Persist the WORKER's own considered name (`frizzctl title`), marked `title_agent = 1` so the
  // display can trust it once live telemetry is gone. Refused — `false`, not a throw — when a human has
  // claimed the name, because that is a legitimate answer the worker should be told rather than an
  // error it will retry. Never touches `title_auto`: which machine wrote the current text does not
  // change the row's display provenance, and leaving it set is what keeps a human rename outranking.
  setAgentTitle(slug: string, title: string): boolean
  // AI rename is asynchronous. Commit only if this is still the same session with the same title
  // provenance captured at start, so a later manual rename/re-dispatch always wins.
  setTitleIfCurrent(
    slug: string,
    title: string,
    expected: { sessionId: string; title: string | null; titleAuto: number },
  ): boolean
  // Persist an automatically-derived title without changing its display provenance. The full runtime
  // identity and the title_locked guard make a late transcript fold harmless after manual rename,
  // resume, or same-slug replacement; a later trustworthy native auto-title may still supersede this
  // fallback. Deliberately NOT gated on title_auto: an uninformative title hard-coded by a dispatch
  // CALLER is displayable-but-replaceable, and this is the write that replaces it.
  setAutoTitleIfCurrent(slug: string, title: string, expected: AutoTitleExpectation): boolean
  // Hard-delete a session row — the "Dismiss/forget" verb for a phantom the user wants GONE, not merely
  // shelved (Archive only sets state='archived'). DELETEs the registry row AND records a TOMBSTONE on its
  // session_id + transcript_id, so foreign-discovery (which surfaces any fresh unregistered *.jsonl in the
  // log dir) can never resurrect the same transcript as a read-only "foreign" thread after the row is
  // gone. Idempotent: forgetting an absent/already-forgotten slug is a no-op. A fresh dispatch mints a NEW
  // session_id (never tombstoned), so re-dispatching the same slug still works — the tombstone keys on the
  // OLD session id only. Returns the forgotten row (for the caller to tear down its tailer state), or
  // undefined when nothing was there.
  forgetSession(slug: string): SessionRow | undefined
  // Forget only the row/runtime generation and finalized adoption owner the caller stopped. A
  // concurrent resume/replacement wins without having its new row or claim deleted by stale work.
  forgetSessionIfCurrent(slug: string, expected: ForgetSessionExpectation): SessionRow | undefined
  // Every tombstoned transcript id (session_id + any discovered transcript_id of a forgotten row). The
  // tailer's foreign-discovery consults this so a forgotten phantom's transcript stays excluded forever.
  forgottenIds(): Set<string>
  // ---- RETIRED BACKGROUND OPS — the × the operator clicked, remembered across restarts ----
  //
  // The tailer folds a background op into existence from its DISPATCH record and retires it on a
  // TERMINAL one. A killed shell never gets the terminal record — measured, twice: the provider writes
  // nothing to the transcript when it stops one (backend/_live_shell_stop_notice.mts) and leaves no
  // disk trace either (backend/_live_shell_stop_trace.mts, whose control shows a normally-finished
  // shell keeps its output file exactly as a killed one does). So the fold has no way to learn the op
  // ended, and any re-prime — a frizz restart above all — re-creates it as LIVE off a tool_use that
  // will never get a result.
  //
  // That is not hypothetical: the maintainer's own board carried a killed shell reading "57hr 18m",
  // and one cold fold of their real transcript reproduced it exactly. This table is the missing
  // memory, and it is the ONLY thing standing between a dismissed row and its own resurrection.
  retireOp(slug: string, sessionId: string, opId: string): void
  /** Every op id retired for this exact (slug, session) — consulted by the fold, so an id in here can
   *  never become a live row again. Empty for a session that has never had an × clicked. */
  retiredOps(slug: string, sessionId: string): Set<string>
  /** Lift a retirement, because the op RESTARTED under the same id. The dismissal was aimed at the run
   *  that ended; keeping it would silently hide the new one on the next prime. */
  unretireOp(slug: string, sessionId: string, opId: string): void
  // Codex-support epic (Phase 2): pin the agent backend + its native session id on a row AFTER
  // dispatch. Kept OFF the shared upsert (whose named-param statement every claude caller + test
  // fixture feeds) so the codex path is purely additive — a claude dispatch never calls these, so its
  // `backend` stays the column DEFAULT 'claude' and `agent_session_id` stays NULL.
  setBackend(slug: string, backend: string): void
  setAgentSession(slug: string, agentSessionId: string): void
  setCodexRuntime(slug: string, runtime: string): void
  setClaudeRuntime(slug: string, runtime: string): void
  setAcpAgent(slug: string, agentId: string): void
  /** Record which worker surface this thread's contract taught it — see SessionRow.worker_surface. */
  setWorkerSurface(slug: string, surface: "cli"): void
  /** The account a thread starts on, or none — see SessionRow.account_id. */
  setAccount(slug: string, account: { id: string; name: string } | undefined): void
  /** Link a child thread to the thread that spawned it, as it starts — see SessionRow.parent_slug. */
  setParentSlug(slug: string, parentSlug: string): void
  /** Give a thread that already exists another parent, or none, and record the change
   *  (SessionRow.parent_changes). The one writer of a role change: adoption, promotion, a takeover that
   *  would close a loop, and a parent that is forgotten. */
  changeParent(slug: string, parentSlug: string | null, at: string): void
  /** Record where a forked thread came from — see SessionRow.forked_from_slug. */
  setForkedFrom(slug: string, fromSlug: string, at: string, cutAt: string): void
  /** A takeover's links, both ways — see SessionRow.continued_from_slug. `from` is the thread this one
   *  continued; `into` the threads that continued this one (one in practice; takeoverThread refuses a second). */
  threadContinuations(slug: string): ThreadContinuations
  /** THE TAKEOVER'S MOVE, in one transaction (router takeoverThread): everything `from` registered that
   *  must wake the thread that can run moves onto `to`, and `to` is linked to `from`. See takeOverThread. */
  takeOverThread(move: { from: string; to: string; atMs: number }): TakeoverMoves
  /** Ask a child's open questions from its parent instead, secrets aside. Returns each as the parent has it. */
  moveChildQuestions(child: string, parent: string, atMs: number): MovedQuestion[]
  /** The row the question `id` moved here from (ThreadQuestionRow.moved_to), or undefined. */
  questionMovedFrom(id: string): { id: string; thread_slug: string } | undefined
  /** What the takeover `slug` made moved, as it committed (SessionRow.continued_moves). */
  continuedMoves(slug: string): CommittedTakeover | undefined
  /** Record the child rest its parent has been told of — see SessionRow.child_reported_at. `handoff` when the
   *  child's own words went with it, rather than the news of a stop (SessionRow.child_handoff_at). */
  setChildReportedAt(slug: string, at: string, handoff?: boolean): void
  setProfile(slug: string, model: string, effort: string): void
  setPermissionMode(slug: string, permissionMode: string): void
  setPermissionPending(slug: string, permissionMode: string | null): void
  beginRuntimeControl(
    slug: string,
    expected: { sessionId: string; nativeSessionId: string | null; generation: number },
    kind: RuntimeControlKind,
  ): number | null
  releaseRuntimeControl(
    slug: string,
    expected: { sessionId: string; generation: number; kind: RuntimeControlKind; revision: number },
  ): boolean
  setProfileTargetIfCurrent(
    slug: string,
    expected: { sessionId: string; nativeSessionId: string | null; generation: number },
    profile: { model: string; effort: string },
  ): boolean
  armProfileChange(
    slug: string,
    expected: { sessionId: string; nativeSessionId: string | null; generation: number },
    profile: { model: string; effort: string },
    handoff: ProfileHandoffJournal,
  ): { profileRevision: number; controlRevision: number; profileHandoff: string } | null
  checkpointProfileChange(
    slug: string,
    expected: ProfileChangeExpectation,
    handoff: ProfileHandoffJournal,
  ): string | null
  commitProfileChange(slug: string, expected: ProfileChangeExpectation): boolean
  restoreProfileChange(
    slug: string,
    expected: ProfileChangeExpectation,
    previous: { model: string; effort: string },
    error: string,
  ): boolean
  blockProfileChange(slug: string, expected: ProfileChangeExpectation, error: string): boolean
  failProfileChange(slug: string, expected: ProfileChangeExpectation, error: string): boolean
  setObservedProfileIfCurrent(
    slug: string,
    expected: { sessionId: string; generation: number },
    profile: { model: string; effort: string },
  ): boolean
  // Stamp a new process generation BEFORE spawn. The expected pending value is part of ownership:
  // a different/recovered permission request cannot be overtaken by a late starter.
  beginRuntimeGeneration(slug: string, expected: RuntimeExpectation, spawnedAt: string): number | null
  setPermissionStateIfCurrent(
    slug: string,
    expected: RuntimeExpectation,
    state: { exited: boolean; permissionMode: string; permissionPending: string | null; controlError: string | null },
  ): boolean
  setObservedPermissionIfCurrent(slug: string, sessionId: string, generation: number, permissionMode: string): boolean
  setControlErrorIfCurrent(slug: string, sessionId: string, generation: number, error: string | null): boolean
  setControlError(slug: string, error: string | null): void
  setDeliveryLedger(slug: string, ledger: string | null): void
  setHeldReleases(slug: string, releases: string | null): void
  getSetting(key: string): unknown
  setSetting(key: string, value: unknown): void
  deleteSetting(key: string): void
  close(): void
}

export type SessionLifecycleEvent =
  | { type: "replaced"; previous: SessionRow; current: SessionRow }
  | { type: "deleted"; previous: SessionRow }

/**
 * Every table Frizz keeps for a project, in ONE database shared by every project (2026-08-27).
 *
 * Complete AS OF the 2026-08-27 unification: this schema is only ever created by this code, into a
 * file this code owns, so there is no PRE-unification shape to reconcile with. Columns added since
 * ride the short additive ALTER list in ensureStorageSchema below — an existing unified file cannot
 * gain a column any other way. A project's pre-unification file is read by `legacy-project-db.ts`,
 * which still carries the old ALTER stack, and imported row by row by `frizz-db.ts`. Every table's first column is `project_id`, every
 * natural key is prefixed with it, and every index leads with it — a tenant only ever asks for its
 * own rows (project-scope.ts), so that is the prefix every lookup has.
 *
 * `title_locked` defaults to 1 for the reason the old ADD COLUMN did: a writer that forgets the
 * column fails safe, into a title that cannot be replaced rather than one silently overwritten.
 */
export const STORAGE_SCHEMA = `
    CREATE TABLE IF NOT EXISTS session (
      project_id  TEXT NOT NULL,
      slug        TEXT NOT NULL,
      session_id  TEXT NOT NULL,
      thread_name TEXT NOT NULL,
      spawned_at  TEXT NOT NULL,
      last_read_at TEXT,
      unread      INTEGER NOT NULL DEFAULT 0,
      exited      INTEGER NOT NULL DEFAULT 0,
      archived    INTEGER NOT NULL DEFAULT 0,
      title_auto  INTEGER NOT NULL DEFAULT 0,
      title_locked INTEGER NOT NULL DEFAULT 1,
      rested_at   TEXT,
      title       TEXT,
      state       TEXT,
      snoozed_until TEXT,
      snooze_prompt TEXT,
      bg_snooze_rested_at TEXT,
      indefinite_snooze_at TEXT,
      indefinite_snooze_crashed INTEGER NOT NULL DEFAULT 0,
      undated_snooze_by_agent INTEGER NOT NULL DEFAULT 0,
      pinned_at   TEXT,
      meta        TEXT,
      seen_at     TEXT,
      transcript_id TEXT,
      backend     TEXT NOT NULL DEFAULT 'claude',
      agent_session_id TEXT,
      model       TEXT,
      effort      TEXT,
      profile_pending_model TEXT,
      profile_pending_effort TEXT,
      profile_revision INTEGER NOT NULL DEFAULT 0,
      profile_handoff TEXT,
      permission_mode TEXT,
      permission_pending TEXT,
      permission_set_at TEXT,
      profile_set_at TEXT,
      control_error TEXT,
      delivery_ledger TEXT,
      runtime_generation INTEGER NOT NULL DEFAULT 0,
      runtime_control TEXT,
      runtime_control_revision INTEGER NOT NULL DEFAULT 0,
      -- Codex transport discriminator: 'app-server' = a bridge-owned JSON-RPC session. NULL/'tmux' is
      -- the pre-app-server legacy value, still readable on an imported row and never written again.
      codex_runtime TEXT,
      -- Claude transport discriminator: 'broker' = a session-broker-owned Agent SDK session; NULL/'tmux'
      -- is the pre-broker legacy value, same story.
      claude_runtime TEXT,
      -- ACP agent id (backend/acp-agents.ts) for backend='acp' rows; also in the ALTER list below.
      acp_agent TEXT,
      -- 'cli' = this thread's contract taught the frizzctl command line; NULL = it predates that and
      -- was taught the MCP tools (SessionRow.worker_surface). Also in the ALTER list below.
      worker_surface TEXT,
      -- The account the thread runs on (SessionRow.account_id). Both in the ALTER list below.
      account_id TEXT,
      account_name TEXT,
      -- The Console's own pin (SessionRow.console_pinned_at). Also in the ALTER list below.
      console_pinned_at TEXT,
      -- The Done and Running bands' order keys (SessionRow.archived_at / running_since). Both in the
      -- ALTER list below.
      archived_at TEXT,
      running_since TEXT,
      -- CHILD THREADS (SessionRow.parent_slug / child_reported_at): the spawning thread, and the child
      -- rest last reported to it. Both in the ALTER list below.
      parent_slug TEXT,
      child_reported_at TEXT,
      -- SessionRow.parent_changes and child_handoff_at. Both in the ALTER list below.
      parent_changes TEXT,
      child_handoff_at TEXT,
      -- SessionRow.held_releases. Also in the ALTER list below.
      held_releases TEXT,
      -- SessionRow.leave_pinned_at. Also in the ALTER list below.
      leave_pinned_at TEXT,
      -- SessionRow.labels. Also in the ALTER list below.
      labels TEXT,
      -- FORKS (SessionRow.forked_from_slug / forked_at). Also in the ALTER list below.
      forked_from_slug TEXT,
      forked_at TEXT,
      fork_cut_at TEXT,
      -- SessionRow.continued_from_slug / continued_at (a takeover). Both in the ALTER list below.
      continued_from_slug TEXT,
      continued_at TEXT,
      continued_moves TEXT,
      -- SessionRow.sign_off_file. Also in the ALTER list below.
      sign_off_file INTEGER,
      sign_off_rest TEXT,
      -- THE RECURRING PROMPT (scheduler.ts SOURCES 4, 5 and 7): one text, three independent triggers —
      -- every time the thread rests, every N ms on a clock, and/or every time its context is compacted.
      -- All flags 0 = off; there is no separate enable column, because another flag could only ever
      -- contradict the ones that decide the behaviour.
      recurring_prompt TEXT,
      recurring_on_rest INTEGER NOT NULL DEFAULT 0,
      recurring_on_schedule INTEGER NOT NULL DEFAULT 0,
      recurring_on_compact INTEGER NOT NULL DEFAULT 0,
      recurring_interval_ms INTEGER,
      recurring_armed_at TEXT,
      recurring_rest_fired_at TEXT,
      recurring_schedule_fired_at TEXT,
      recurring_compact_fired_at TEXT,
      -- THE BUILT-IN SIGN-OFF NUDGE (scheduler SOURCE 9): how many times in a row frizz has told this
      -- thread how to sign off without a fence appearing, and the last-nudged delivery id.
      signoff_nudges INTEGER NOT NULL DEFAULT 0,
      signoff_nudge_anchor TEXT,
      -- Cleared by resetParkBumps when a park is actually HONOURED.
      park_bumps INTEGER NOT NULL DEFAULT 0,
      park_bump_anchor TEXT,
      -- Title provenance for the CURRENT text: 1 = the worker's own title signal wrote it.
      title_agent INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (project_id, slug)
    );
    CREATE INDEX IF NOT EXISTS session_snoozed_until_idx ON session(project_id, snoozed_until);
    CREATE TABLE IF NOT EXISTS settings (
      project_id TEXT NOT NULL,
      key   TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY (project_id, key)
    );
    -- Forgotten-transcript graveyard: a transcript id (a session_id or a discovered transcript_id) whose
    -- registry row was hard-deleted via forgetSession. Foreign-discovery excludes these so a dismissed
    -- phantom can never re-surface as a read-only "foreign" thread on a later log-dir rescan.
    CREATE TABLE IF NOT EXISTS tombstone (
      project_id    TEXT NOT NULL,
      transcript_id TEXT NOT NULL,
      slug          TEXT NOT NULL,
      forgotten_at  TEXT NOT NULL,
      PRIMARY KEY (project_id, transcript_id)
    );
    CREATE TABLE IF NOT EXISTS adoption_claim (
      project_id          TEXT NOT NULL,
      slug                TEXT NOT NULL,
      attempt_token       TEXT NOT NULL,
      session_id          TEXT NOT NULL,
      state               TEXT NOT NULL CHECK (state IN ('reserved', 'spawned', 'recovering', 'finalized')),
      reserved_at_ms      INTEGER NOT NULL,
      lease_expires_at_ms INTEGER NOT NULL,
      recovery_token      TEXT,
      pane_id             TEXT,
      pane_pid            INTEGER,
      session_created     INTEGER,
      finalized_at_ms     INTEGER,
      PRIMARY KEY (project_id, slug),
      UNIQUE (project_id, attempt_token),
      UNIQUE (project_id, session_id),
      CHECK (
        (pane_id IS NULL AND pane_pid IS NULL AND session_created IS NULL) OR
        (pane_id IS NOT NULL AND pane_pid IS NOT NULL AND session_created IS NOT NULL)
      )
    );
    CREATE TABLE IF NOT EXISTS adoption_retired_attempt (
      project_id    TEXT NOT NULL,
      attempt_token TEXT NOT NULL,
      slug          TEXT NOT NULL,
      session_id    TEXT NOT NULL,
      retired_at_ms INTEGER NOT NULL,
      PRIMARY KEY (project_id, attempt_token)
    );
    CREATE INDEX IF NOT EXISTS adoption_retired_attempt_slug_idx
      ON adoption_retired_attempt(project_id, slug);
    -- A background op the operator RETIRED (the × on its row), by its dispatch tool_use id.
    --
    -- This has to be durable, and the reason is measured rather than defensive. Killing a background
    -- shell writes NOTHING anywhere frizz can re-read: not a tool_result in the session JSONL (verified
    -- in backend/_live_shell_stop_notice.mts — the transcript gains not one record), and not on disk
    -- (backend/_live_shell_stop_trace.mts — the output file survives the kill exactly as a normally
    -- finished shell's does, so file-absence proves nothing). The tailer's retirement therefore lived
    -- only in memory, and ANY re-prime re-created the row as live off a tool_use that will never get a
    -- result — forever. Reproduced from the maintainer's own 57-hour phantom: one cold fold of their
    -- real transcript brings the killed shell straight back.
    --
    -- Keyed by SESSION as well as slug: a re-dispatched slug is a different conversation whose ids
    -- come from a different transcript, and it must not inherit this one's retirements.
    CREATE TABLE IF NOT EXISTS retired_op (
      project_id TEXT NOT NULL,
      slug       TEXT NOT NULL,
      session_id TEXT NOT NULL,
      op_id      TEXT NOT NULL,
      retired_at TEXT NOT NULL,
      PRIMARY KEY (project_id, slug, session_id, op_id)
    );
    -- A worker's ONE-OFF TIMERS (scheduler SOURCE 6): text to hand back at one instant, once.
    --
    -- A TABLE rather than more recurring_* columns on the session, because the feature's whole premise
    -- is that a thread may hold ARBITRARILY MANY at a time — a row can hold one arrangement, and "check
    -- the deploy in 10 min AND re-read the spec in an hour" is two.
    --
    -- Keyed by SLUG, not by session: a timer is armed by the worker's MCP server, which keeps its slug
    -- across every resume while the session id underneath it bumps (the same reason
    -- setRecurringPromptBySlug is slug-keyed). A resumed thread is still the thread that set the alarm.
    --
    -- state is the whole lifecycle: 'armed' until the scheduler's delivery reaches a terminal state,
    -- then 'fired' — which is what stops a second delivery once the outbox has pruned the terminal row
    -- that would otherwise dedupe it — or 'cancelled' when the worker withdraws it.
    CREATE TABLE IF NOT EXISTS thread_timer (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL,
      thread_slug TEXT NOT NULL,
      prompt      TEXT NOT NULL,
      fire_at     INTEGER NOT NULL,
      state       TEXT NOT NULL CHECK (state IN ('armed', 'fired', 'cancelled')),
      created_at  INTEGER NOT NULL,
      settled_at  INTEGER
    );
    CREATE INDEX IF NOT EXISTS thread_timer_due
      ON thread_timer(project_id, state, fire_at);
    CREATE INDEX IF NOT EXISTS thread_timer_slug
      ON thread_timer(project_id, thread_slug, state, fire_at);
    -- A worker's registered PR WATCHERS (2026-08-14). Registered by tool call, never by a fence: the
    -- fence states what a thread is waiting on, and watching is a separate, orthogonal thing that
    -- happens whether or not anything is written down.
    --
    -- REPEATING, not one-shot. It reports CI turning green or red (or being held for an approval),
    -- every later review or comment, and the PR's own state moving — a label, a conflict, a review
    -- request — so it stays armed and carries a cursor; only a merge or a close settles it.
    CREATE TABLE IF NOT EXISTS pr_watch (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL,
      thread_slug TEXT NOT NULL,
      owner       TEXT NOT NULL,
      repo        TEXT NOT NULL,
      number      INTEGER NOT NULL,
      state       TEXT NOT NULL CHECK (state IN ('armed', 'dropped', 'settled')),
      created_at  INTEGER NOT NULL,
      settled_at  INTEGER,
      cursor      TEXT,
      -- 'pull' or 'issue' (2026-09-14). Defaulted so every row written before issues existed reads as
      -- the pull request it was; added to a live file by the ALTER in ensureStorageSchema.
      kind        TEXT NOT NULL DEFAULT 'pull',
      -- A 'run' row (2026-11-27, frizzctl watch-run): the commit and workflow a commit-form watch
      -- follows, and the run's GraphQL node id once known. Null on a PR or issue row.
      run_sha     TEXT,
      run_workflow TEXT,
      run_node_id TEXT,
      -- When this watcher stops polling by itself. REQUIRED at registration (2026-08-15): a PR nobody
      -- ever touches would otherwise be polled forever, and the thread parked on it would wait forever
      -- with it. Nullable in the column only so an imported older row reads; the tool refuses to arm
      -- without one.
      expires_at  INTEGER
    );
    CREATE INDEX IF NOT EXISTS pr_watch_armed
      ON pr_watch(project_id, state);
    CREATE INDEX IF NOT EXISTS pr_watch_slug
      ON pr_watch(project_id, thread_slug, state, created_at);
    -- A worker's registered COMMAND WATCHES (2026-10-11, \`frizzctl watch-command\`): a shell command the
    -- SERVER re-runs every every_ms until it exits 0, so a wait on an outside condition holds nothing in
    -- the thread's own process tree and the thread can hibernate under it. One-shot like a timer: the
    -- first pass settles the row ('passed') and wakes the thread once. expires_at is REQUIRED, chosen by
    -- the worker and capped at a week. The last_* columns are the most recent check, so the read-back and
    -- the expiry wake can say why it has not passed.
    CREATE TABLE IF NOT EXISTS command_watch (
      id           TEXT PRIMARY KEY,
      project_id   TEXT NOT NULL,
      thread_slug  TEXT NOT NULL,
      command      TEXT NOT NULL,
      every_ms     INTEGER NOT NULL,
      state        TEXT NOT NULL CHECK (state IN ('armed', 'dropped', 'passed', 'expired', 'cancelled')),
      created_at   INTEGER NOT NULL,
      expires_at   INTEGER NOT NULL,
      settled_at   INTEGER,
      runs         INTEGER NOT NULL DEFAULT 0,
      last_run_at  INTEGER,
      last_outcome TEXT,
      last_exit    INTEGER,
      last_output  TEXT
    );
    CREATE INDEX IF NOT EXISTS command_watch_armed
      ON command_watch(project_id, state, expires_at);
    CREATE INDEX IF NOT EXISTS command_watch_slug
      ON command_watch(project_id, thread_slug, state, created_at);
    -- A worker's registered BOARD WATCHES (2026-12-07, \`frizzctl watch-board\`): a wait on a board, its own
    -- project's (board NULL) or another open one's (its project id), that wakes the thread when a thread there
    -- comes to rest in the human's queue or hands them a new question or step. Repeating, with a cursor of what
    -- was reported; expires_at is REQUIRED, chosen by the worker.
    CREATE TABLE IF NOT EXISTS board_watch (
      id           TEXT PRIMARY KEY,
      project_id   TEXT NOT NULL,
      thread_slug  TEXT NOT NULL,
      board        TEXT,
      settle_ms    INTEGER NOT NULL,
      state        TEXT NOT NULL CHECK (state IN ('armed', 'dropped', 'expired')),
      created_at   INTEGER NOT NULL,
      expires_at   INTEGER NOT NULL,
      settled_at   INTEGER,
      cursor       TEXT
    );
    CREATE INDEX IF NOT EXISTS board_watch_armed
      ON board_watch(project_id, state, expires_at);
    CREATE INDEX IF NOT EXISTS board_watch_slug
      ON board_watch(project_id, thread_slug, state, created_at);
    -- A worker's registered THREAD WATCHES (2026-12-10, \`frizzctl watch-thread\`): a wait on one other thread,
    -- on this project's board (target_project NULL) or another open one's, that wakes the watcher when that
    -- thread changes in a way its events ask for. Repeating with a cursor unless \`once\`; expires_at is
    -- REQUIRED, chosen by the worker. Not \`thread_watch\`, which is a thread's wait on its own shell or agent.
    CREATE TABLE IF NOT EXISTS thread_status_watch (
      id             TEXT PRIMARY KEY,
      project_id     TEXT NOT NULL,
      thread_slug    TEXT NOT NULL,
      target_project TEXT,
      target_slug    TEXT NOT NULL,
      events         TEXT NOT NULL,
      settle_ms      INTEGER NOT NULL,
      once           INTEGER NOT NULL DEFAULT 0,
      state          TEXT NOT NULL CHECK (state IN ('armed', 'dropped', 'expired', 'fired', 'gone')),
      created_at     INTEGER NOT NULL,
      expires_at     INTEGER NOT NULL,
      settled_at     INTEGER,
      cursor         TEXT
    );
    CREATE INDEX IF NOT EXISTS thread_status_watch_armed
      ON thread_status_watch(project_id, state, expires_at);
    CREATE INDEX IF NOT EXISTS thread_status_watch_slug
      ON thread_status_watch(project_id, thread_slug, state, created_at);
    -- Saved destinations have no liveness or expiry. The label is a stable slot within one thread.
    CREATE TABLE IF NOT EXISTS thread_link (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL,
      thread_slug TEXT NOT NULL,
      kind        TEXT NOT NULL CHECK (kind IN ('link', 'file')),
      label       TEXT NOT NULL,
      target      TEXT NOT NULL,
      created_at  INTEGER NOT NULL,
      UNIQUE (project_id, thread_slug, label)
    );
    -- Asides asked about a thread (2026-12-04, aside.ts): a question answered from an unsaved, read-only
    -- copy of its conversation. Kept so a page polling one reads it from any server process, and one a
    -- restart cut off reads as lost; the router keeps a thread's newest ASIDE_KEEP and drops older ones.
    CREATE TABLE IF NOT EXISTS thread_aside (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL,
      thread_slug TEXT NOT NULL,
      question    TEXT NOT NULL,
      status      TEXT NOT NULL CHECK (status IN ('waiting', 'running', 'done', 'failed')),
      answer      TEXT NOT NULL DEFAULT '',
      steps       TEXT NOT NULL DEFAULT '[]',
      error       TEXT,
      asked_at    INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS thread_aside_slug
      ON thread_aside(project_id, thread_slug, asked_at);
    -- Checkouts a thread registered as its own (2026-11-14, worktree-changes.ts). Like a saved link, no
    -- liveness and no expiry: the rail diffs each one on read, and one removed from disk says so there.
    CREATE TABLE IF NOT EXISTS thread_worktree (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL,
      thread_slug TEXT NOT NULL,
      path        TEXT NOT NULL,
      base        TEXT,
      created_at  INTEGER NOT NULL,
      UNIQUE (project_id, thread_slug, path)
    );
    -- What the human has ticked on a thread's to-do list (2026-11-09, human-todos.ts). The list itself is
    -- folded from the transcript, and this is the part of it a transcript cannot hold. A row for a step
    -- no fence lists any more is a few stale bytes that nothing reads.
    CREATE TABLE IF NOT EXISTS thread_human_todo (
      project_id  TEXT NOT NULL,
      thread_slug TEXT NOT NULL,
      item_id     TEXT NOT NULL,
      done_at     INTEGER,
      reported_at INTEGER,
      PRIMARY KEY (project_id, thread_slug, item_id)
    );
    -- The human's to-do list as frizzctl todo last left it (2026-12-19, human-todos.ts "THE LIST, ONE
    -- STEP AT A TIME"): the whole list, as JSON HumanStep[], and the instant it was written. One row per
    -- thread. The fold of the transcript's steps: fences is the list's other writer, and the board
    -- holds whichever of the two wrote last (human-todos humanStepsNow); the ticks stay above.
    CREATE TABLE IF NOT EXISTS thread_human_steps (
      project_id  TEXT NOT NULL,
      thread_slug TEXT NOT NULL,
      at          INTEGER NOT NULL,
      steps       TEXT NOT NULL,
      PRIMARY KEY (project_id, thread_slug)
    );
    -- Every saved version of a thread's SIGNOFF.md (2026-12-25, sign-off-files.ts): the newest is what the
    -- chat draws, and the one before a row is what its diff in the opened chat is taken from.
    CREATE TABLE IF NOT EXISTS thread_sign_off (
      project_id  TEXT NOT NULL,
      thread_slug TEXT NOT NULL,
      rev         INTEGER NOT NULL,
      at          INTEGER NOT NULL,
      note        TEXT NOT NULL,
      text        TEXT NOT NULL,
      PRIMARY KEY (project_id, thread_slug, rev)
    );
    -- A worker's registered WATCHES on its own running work (2026-08-26). See
    -- plans/rest-by-registration.md: a wait stops being a line the worker re-writes at every rest and
    -- becomes a row it creates once, which the human sees in the queue and which wakes the thread itself.
    --
    -- KIND is stored and checked against the target's own shape at registration, so a PR ref can never
    -- arm as a shell. EXPIRES_AT is REQUIRED, chosen by the worker for this particular wait: on elapse
    -- the row is cancelled and the thread woken, so a registration cannot outlive its own relevance the
    -- way an un-restated fence never could. (An earlier thread_watch, retired 2026-08-14 with different
    -- kinds and no expiry, is dropped from a legacy file before import — see legacy-project-db.ts.)
    CREATE TABLE IF NOT EXISTS thread_watch (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL,
      thread_slug TEXT NOT NULL,
      kind        TEXT NOT NULL CHECK (kind IN ('shell', 'agent')),
      -- The handle the worker was shown: a runtime task id, a launch tool_use id, or the op's label.
      -- Resolved against live telemetry when the row is rendered; an unresolvable one still renders,
      -- naming itself, exactly as the fence-derived row did.
      target      TEXT NOT NULL,
      state       TEXT NOT NULL CHECK (state IN ('armed', 'dropped', 'expired', 'settled')),
      created_at  INTEGER NOT NULL,
      expires_at  INTEGER NOT NULL,
      settled_at  INTEGER
    );
    CREATE INDEX IF NOT EXISTS thread_watch_due
      ON thread_watch(project_id, state, expires_at);
    CREATE INDEX IF NOT EXISTS thread_watch_slug
      ON thread_watch(project_id, thread_slug, state, created_at);
    -- One armed watch per (thread, kind, target): re-registering the same wait is idempotent rather than
    -- a second row that has to be dropped twice. Partial, so a dropped row never blocks a re-arm.
    CREATE UNIQUE INDEX IF NOT EXISTS thread_watch_unique_armed
      ON thread_watch(project_id, thread_slug, kind, target) WHERE state = 'armed';
    -- A worker's registered QUESTIONS for the human (2026-08-26). The other half of
    -- plans/rest-by-registration.md, and the same argument as thread_watch directly above: a fenced
    -- question block has the LIFETIME OF THE MESSAGE CARRYING IT, so the stop hook clobbers it, a
    -- follow-up turn buries it, and the one copy the human owes an answer to is gone. A row is not.
    --
    -- ONE ROW PER ROOT QUESTION, not per ask CALL and not per node. The root is the unit the human
    -- acts on: it is what the x dismisses and what unask withdraws, so it is what needs an id. An ask
    -- naming three questions writes three rows; the follow-ups hanging off an option live inside this
    -- row's spec column, because a branch nobody took is not a question anybody owes an answer to.
    --
    -- NO EXPIRY COLUMN, deliberately, and the one real difference from thread_watch. A watch waits on
    -- work, which ends; a question waits on a PERSON, and a person owes an answer until they give one.
    -- A timing-out question either re-asks as noise or silently drops something a human still owed.
    CREATE TABLE IF NOT EXISTS thread_question (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL,
      thread_slug TEXT NOT NULL,
      -- The question TREE as the worker submitted it, validated at the RPC boundary and stored verbatim
      -- (AskedQuestion in @frizz/shared). JSON rather than columns because the shape is recursive: an
      -- option may carry follow-ups, three levels deep.
      spec        TEXT NOT NULL,
      state       TEXT NOT NULL CHECK (state IN ('open', 'answered', 'withdrawn', 'dismissed')),
      -- The structured answer, keyed by question id and RESTATING each question's text, because the
      -- worker never saw the id -- frizz minted it -- so an id alone cannot be correlated back. Null
      -- until the human sends; null forever on a withdrawn or dismissed row.
      answer      TEXT,
      -- Has the worker RECEIVED this answer yet? A question is answered by the human and DELIVERED
      -- separately, exactly as a wake is: the row must survive the gap, or an answer given while the
      -- worker's process was down is lost in the same silence the fence used to lose the question in.
      -- Set when the carrying wake is confirmed delivered, not when it is queued (2026-10-01).
      delivered   INTEGER NOT NULL DEFAULT 0,
      -- The wake_delivery row carrying it (ThreadQuestionRow.delivery_id). Added by ALTER on older files.
      delivery_id TEXT,
      -- The worker's own id for the question, from its question fence (2026-10-13). Null on a row the
      -- ask RPC registered. Unique per thread by the registrar's check, not a constraint, so a file that
      -- predates the column needs nothing but the ALTER below.
      handle      TEXT,
      -- A takeover's carried settlement: the old thread's id and spec, for the answer wake only
      -- (ThreadQuestionRow.carried_handle). Both in the ALTER list below.
      carried_handle TEXT,
      carried_spec   TEXT,
      -- The row it went on as, on the thread it moved to (ThreadQuestionRow.moved_to).
      moved_to       TEXT,
      asked_at    INTEGER NOT NULL,
      settled_at  INTEGER
    );
    CREATE INDEX IF NOT EXISTS thread_question_slug
      ON thread_question(project_id, thread_slug, state, asked_at);
    CREATE INDEX IF NOT EXISTS thread_question_undelivered
      ON thread_question(project_id, state, delivered);
    -- THE WORKER'S OWN COMPLETION, as a row (2026-08-27). The 'done' FENCE said the same thing and had
    -- the same weakness every fence has: it is a sentence in a message, so nothing can refuse it. A
    -- gate can refuse a TOOL CALL -- before the card renders -- while a fence can only be bumped after
    -- the fact, by which time the human has already read a completion the worker did not earn.
    --
    -- ONE ROW PER THREAD, replaced on each call: a worker declaring itself done twice has not finished
    -- two things. There is no state column and no settled_at, because a done row is spent by the human
    -- SENDING MORE WORK rather than by anything frizz does -- board.ts compares done_at against the
    -- newest user record and simply stops honouring an older one. That mirrors the fence exactly (the
    -- next assistant message replaced it) without a sweep to forget one.
    CREATE TABLE IF NOT EXISTS thread_done (
      project_id  TEXT NOT NULL,
      thread_slug TEXT NOT NULL,
      -- The markdown the card renders, the same body the fence carried between its backticks.
      body        TEXT NOT NULL,
      done_at     INTEGER NOT NULL,
      PRIMARY KEY (project_id, thread_slug)
    );
    -- Operator-authored steers sent from a sub-agent drawer. The Claude broker intentionally does not
    -- persist these as user records in the child's provider transcript, but Frizz possesses the text
    -- at delivery time and the drawer must not forget what the operator sent.
    CREATE TABLE IF NOT EXISTS subagent_steer (
      project_id  TEXT NOT NULL,
      thread_slug TEXT NOT NULL,
      subagent_id TEXT NOT NULL,
      delivery_id TEXT NOT NULL,
      message     TEXT NOT NULL,
      sent_at     INTEGER NOT NULL,
      PRIMARY KEY (project_id, thread_slug, subagent_id, delivery_id)
    );
    CREATE INDEX IF NOT EXISTS subagent_steer_timeline
      ON subagent_steer(project_id, thread_slug, subagent_id, sent_at);
    -- Only peer inputs, not the thread's transcript. A delivery can leave the ledger before the
    -- recipient processes it. Archiving it here has no bearing on a thread_ask or thread_steer.
    CREATE TABLE IF NOT EXISTS thread_inbox (
      project_id TEXT NOT NULL, thread_slug TEXT NOT NULL, session_id TEXT NOT NULL,
      seq INTEGER NOT NULL, delivery_id TEXT NOT NULL, received_at INTEGER NOT NULL, accepted_at INTEGER,
      sender TEXT NOT NULL, preview TEXT NOT NULL, message TEXT NOT NULL,
      mark TEXT CHECK(mark IN ('used','dismissed')),
      PRIMARY KEY (project_id, thread_slug, session_id, delivery_id),
      UNIQUE (project_id, thread_slug, session_id, seq)
    );
    CREATE INDEX IF NOT EXISTS thread_inbox_unmarked
      ON thread_inbox(project_id, thread_slug, session_id, seq) WHERE mark IS NULL;
    -- A thread's steers to other threads, and whether each has steered back (2026-12-01, ThreadSteerRow).
    -- One row per target: a newer steer to the same thread starts a new wait.
    CREATE TABLE IF NOT EXISTS thread_steer (
      project_id  TEXT NOT NULL,
      thread_slug TEXT NOT NULL,
      to_project  TEXT NOT NULL,
      to_slug     TEXT NOT NULL,
      sent_at     INTEGER NOT NULL,
      replied_at  INTEGER,
      PRIMARY KEY (project_id, thread_slug, to_project, to_slug)
    );
    -- A question one thread asked another, owed an answer before the thread asked may rest (2026-12-15,
    -- ThreadAskRow). project_id and thread_slug are the thread ASKED; from_project is the asker's.
    CREATE TABLE IF NOT EXISTS thread_ask (
      id            TEXT PRIMARY KEY,
      project_id    TEXT NOT NULL,
      thread_slug   TEXT NOT NULL,
      from_project  TEXT NOT NULL,
      from_slug     TEXT NOT NULL,
      from_title    TEXT NOT NULL,
      to_title      TEXT NOT NULL,
      question      TEXT NOT NULL,
      state         TEXT NOT NULL DEFAULT 'open',
      reminders     INTEGER NOT NULL DEFAULT 0,
      reminded_rest INTEGER,
      deferred_at   INTEGER,
      asked_at      INTEGER NOT NULL,
      delivered_at  INTEGER,
      held_since    INTEGER NOT NULL,
      settled_at    INTEGER
    );
    CREATE INDEX IF NOT EXISTS thread_ask_owed ON thread_ask(project_id, state, thread_slug);
    CREATE INDEX IF NOT EXISTS thread_ask_out ON thread_ask(from_project, state, from_slug);
    -- Human lifecycle interactions (Snooze / Mark as done): spliced into the transcript projection as
    -- boundary="human" dividers so stretches before them collapse and newer activity lands cleanly.
    CREATE TABLE IF NOT EXISTS thread_human_interaction (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL,
      thread_slug TEXT NOT NULL,
      kind        TEXT NOT NULL CHECK (kind IN ('snooze', 'done')),
      at          TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS thread_human_interaction_slug
      ON thread_human_interaction(project_id, thread_slug, at);
`

/** Every table this module owns, for the importer and the project purge. */
export const STORAGE_TABLES = [
  "session", "settings", "tombstone", "adoption_claim", "adoption_retired_attempt", "retired_op",
  "thread_timer", "pr_watch", "thread_watch", "thread_question", "thread_done", "subagent_steer", "thread_link",
  "command_watch", "thread_human_todo", "thread_human_steps", "thread_sign_off", "thread_worktree", "thread_steer", "thread_human_interaction",
  "thread_aside", "board_watch", "thread_status_watch", "thread_ask", "thread_inbox",
] as const

/** THE THREADS "UNTIL ACTIVITY" WAS HOLDING WHEN IT CHANGED (2026-12-23), once, with the column that marks them.
 *  It had been a snooze on one REST, standing while `bg_snooze_rested_at` equaled the row's `rested_at`, so an
 *  update alone would have put every one of them back in the queue at once. Each becomes the snooze it is now,
 *  taken at this moment, since everything the thread holds was already there. The row never said who set it, and
 *  the old one stopped holding a thread nothing could wake, so they carry over as `byAgent`: out of the queue as
 *  long as they would have been, and not on the human's list. */
function carryOverRestSnoozes(db: Database): void {
  try {
    db.exec("ALTER TABLE session ADD COLUMN undated_snooze_by_agent INTEGER NOT NULL DEFAULT 0")
  } catch {
    return // the file already has the column, so this ran the first time
  }
  db.prepare(`
    UPDATE session SET indefinite_snooze_at = ?, undated_snooze_by_agent = 1
    WHERE bg_snooze_rested_at = rested_at AND indefinite_snooze_at IS NULL AND snoozed_until IS NULL
      AND archived = 0 AND COALESCE(state, 'open') <> 'archived'
  `).run(new Date().toISOString())
}

/** Idempotent; run by every createStorage and by frizz-db.ts before an import. */
export function ensureStorageSchema(db: Database): void {
  db.exec(STORAGE_SCHEMA)
  // Columns added AFTER the 2026-08-27 unification. CREATE TABLE IF NOT EXISTS cannot add a column to
  // a file that already exists, and every live install predates any column below — so each rides one
  // additive ALTER here, exactly the stack the schema comment above says the unified file was born
  // without. Keep the list append-only; the try/catch is the "already there" case.
  for (const column of ["pinned_at TEXT", "acp_agent TEXT", "worker_surface TEXT", "console_pinned_at TEXT", "archived_at TEXT", "running_since TEXT", "parent_slug TEXT", "child_reported_at TEXT", "held_releases TEXT", "leave_pinned_at TEXT", "forked_from_slug TEXT", "forked_at TEXT", "fork_cut_at TEXT", "continued_from_slug TEXT", "continued_at TEXT", "continued_moves TEXT", "labels TEXT", "parent_changes TEXT", "child_handoff_at TEXT", "indefinite_snooze_at TEXT", "indefinite_snooze_crashed INTEGER NOT NULL DEFAULT 0", "sign_off_file INTEGER", "sign_off_rest TEXT", "account_id TEXT", "account_name TEXT"]) {
    try {
      db.exec(`ALTER TABLE session ADD COLUMN ${column}`)
    } catch {
      // duplicate column — the file already has it
    }
  }
  carryOverRestSnoozes(db)
  // Same stack, other tables. `pr_watch.kind` (2026-09-14): an issue watcher is a row in the PR
  // watcher's table, and every live file predates the column.
  // `thread_question.delivery_id` (2026-10-01): `delivered` used to be set when the answer was QUEUED,
  // so a wake that then failed every attempt left the answer reading delivered and nothing re-offered
  // it. The column names the carrying wake, so `delivered` can wait for that wake to land.
  // `thread_question.handle` (2026-10-13): the id a worker chose in its ```question fence.
  // `command_watch.kind` and the monitor columns (2026-11-02, `frizzctl monitor add --persistent`): a monitor is a row in
  // the command watch's table, and every live file predates them. See CommandWatchRow.
  for (const [table, column] of [
    ["pr_watch", "kind TEXT NOT NULL DEFAULT 'pull'"], ["thread_question", "delivery_id TEXT"], ["thread_question", "handle TEXT"],
    ["command_watch", "kind TEXT NOT NULL DEFAULT 'check'"], ["command_watch", "description TEXT"],
    ["command_watch", "events INTEGER NOT NULL DEFAULT 0"], ["command_watch", "last_event_at INTEGER"],
    ["command_watch", "last_event TEXT"], ["command_watch", "pid INTEGER"],
    ["command_watch", "pid_started_at INTEGER"],
    // `thread_timer.description` (2026-11-12): a timer's name for the human, which its prompt (written
    // to the worker's future self) is not.
    ["thread_timer", "description TEXT"],
    // `pr_watch.run_*` (2026-11-27): a workflow run watcher is a row in the PR watcher's table, and
    // every live file predates the columns. See PrWatchRow.
    ["pr_watch", "run_sha TEXT"], ["pr_watch", "run_workflow TEXT"], ["pr_watch", "run_node_id TEXT"],
    // `thread_done.archive_at_rest` (2026-12-02): `frizzctl done --archive`, a thread marking itself done
    // when its human asked it to. Set until the archive lands at the turn's end (router selfArchive).
    ["thread_done", "archive_at_rest INTEGER NOT NULL DEFAULT 0"],
    // `thread_question.carried_*` (2026-12-06): a takeover's carried settlement. See ThreadQuestionRow.
    ["thread_question", "carried_handle TEXT"], ["thread_question", "carried_spec TEXT"],
    // `thread_question.moved_to` (2026-12-25): where an open question went. See ThreadQuestionRow.
    ["thread_question", "moved_to TEXT"],
    // `board_watch` options (2026-12-10): `--on`, `--all`, `--urgent-settle`, `--label`. See BoardWatchRow.
    ["board_watch", "events TEXT"], ["board_watch", "all_boards INTEGER NOT NULL DEFAULT 0"],
    ["board_watch", "urgent_settle_ms INTEGER"], ["board_watch", "label TEXT"],
  ] as const) {
    try {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column}`)
    } catch {
      // duplicate column — the file already has it
    }
  }
  // Pins unified across project boards and All projects (2026-12-01): fold any thread that was pinned
  // only on the retired Console shelf into `pinned_at` once, and clear `console_pinned_at` so unpinning
  // it later stays unpinned.
  db.exec("UPDATE session SET pinned_at = console_pinned_at WHERE pinned_at IS NULL AND console_pinned_at IS NOT NULL")
  db.exec("UPDATE session SET console_pinned_at = NULL WHERE console_pinned_at IS NOT NULL")
}

/**
 * A project's view of the registry.
 *
 * `source` is either the SHARED connection (production: one file, every project — see frizz-db.ts),
 * in which case `close()` releases only this project's listeners and leaves the connection to its
 * owner, or a PATH (tests, and any caller that wants a private file), in which case the connection is
 * this storage's own and `close()` closes it. Either way every statement below is prepared through the
 * project scope, so it can only ever see `projectId`'s rows.
 */
export function createStorage(source: string | Database, projectId: string): Storage {
  const owned = typeof source === "string"
  const db = owned ? new Database(source) : source
  if (owned) {
    db.pragma("busy_timeout = 5000")
    db.pragma("journal_mode = WAL")
  }
  ensureStorageSchema(db)
  // Read here for the board (wakeDueAt); its writer is the scheduler's own store.
  ensureWakeDeliverySchema(db)
  const scope = scopeDatabase(db, projectId)

  const interactions = createInteractionStore(db, { projectId })
  const lifecycleListeners = new Set<(event: SessionLifecycleEvent) => void>()
  let closed = false
  const emitSessionLifecycle = (event: SessionLifecycleEvent) => {
    for (const listener of [...lifecycleListeners]) listener(event)
  }

  const selOne = scope.prepare<[string], SessionRow>("SELECT * FROM session WHERE project_id = @project_id AND slug = ?")
  // ORDER BY slug: a stated order, so a cache patched row by row (below) is the same sequence a fresh
  // read returns. Without it the order was the planner's — `session_snoozed_until_idx` on a populated
  // table, so a snooze reordered the registry — which nothing may depend on (the board's client
  // re-sorts every render) but which no incremental cache could reproduce. The primary key's index
  // serves both the predicate and this order, so it costs no sort.
  const selAll = scope.prepare<[], SessionRow>("SELECT * FROM session WHERE project_id = @project_id ORDER BY slug")
  ensureChangeTracking(db)

  // ---- the whole-table read, memoised --------------------------------------------------------------
  // `allSessions()` is the single hottest operation in the server. It is not a background chore: the
  // tailer calls it TWICE per tick (once at the top of tick(), once inside scanForeign), and the tick
  // is nudge-driven, so on a busy board it runs tens of times a second. A live CPU profile of the
  // maintainer's own server (290 rows, 60 columns) put it at 32% of the entire process — more than half
  // of all tailer time — with node:sqlite's row→object conversion (`plainRow`) alone at 24%. Every tick
  // was re-materialising ~17,000 cells that had not changed, and because a tick runs SYNCHRONOUSLY on
  // the event loop, that cost lands directly on RPC latency and board pushes. The cost also grows with
  // HISTORY, not with live work: 267 of those 290 rows were archived threads nobody was watching.
  //
  // So keep the last read and re-run the query only when the database actually moved. Two cheap probes
  // decide that, and they are deliberately BOTH here:
  //   * `scope.writes()` (a JS counter) counts every write this project made through its scope. It
  //     moves for any write we made, whatever table — over-invalidating (a `tail_state` flush) but never
  //     under-invalidating, which is the only direction that could serve stale rows.
  //   * `PRAGMA data_version` (~1.8µs) changes only when ANOTHER connection commits. Today one process
  //     owns each project DB, so this never fires; it is here so that if that ever stops being true the
  //     failure mode is a re-read rather than a board frozen forever.
  //
  // AND WHEN OUR OWN WRITE MOVED IT, ONLY THE ROWS IT TOUCHED ARE RE-READ (2026-10-14). The probes above
  // say only THAT something was written, so every write used to re-read the whole table — one `setState`
  // on a 5,000-thread board re-materialised 5,000 rows, a quarter of a ~260ms board refresh. The TEMP
  // triggers in change-tracking.ts log the (project, slug) of every session row this connection writes,
  // whatever statement wrote it, and the cache replays the log past its watermark: one write, one row
  // re-read, and every OTHER row object stays the identical object it was — which is what lets the board
  // skip re-deriving a thread whose row did not move (board.ts archivedViewMemo). A write to another
  // table logs nothing here and re-reads nothing. A moved data_version (another connection), a pruned
  // log, or a missing trigger still re-read the table whole.
  //
  // The returned array is SHARED, hence `readonly SessionRow[]` on the interface — the compiler is what
  // keeps a caller from sorting or splicing the cache out from under the next one. A patched snapshot is
  // a NEW array (so identity still answers "did the registry move", which the tailer's rowsMoved reads),
  // and an unchanged row in it is the SAME object as before.
  const dataVersionStmt = db.prepare<[], { data_version: number }>("PRAGMA data_version")
  let cachedSessions: SessionRow[] | null = null
  let cachedBySlug: Map<string, SessionRow> | null = null
  let cachedAtChanges = -1
  let cachedAtDataVersion = -1
  // The session-log sequence number the cache reflects (change-tracking.ts).
  let cachedAtLogSeq = 0
  const validSlug = (row: SessionRow) => ThreadSlug.safeParse(row.slug).success
  const readAllSessions = () => selAll.all().filter(validSlug)
  // Patch the cached snapshot with the rows written since its watermark. False when the log cannot
  // answer (pruned past the watermark, or a trigger went missing) and the table must be re-read.
  const patchCache = (logHead: number): boolean => {
    if (!cachedSessions || !cachedBySlug) return false
    if (!trackingIntact(db)) return false
    const slugs = sessionChangesSince(db, projectId, cachedAtLogSeq)
    if (slugs === null) return false
    cachedAtLogSeq = logHead
    if (slugs.length === 0) return true
    // A mass write (a migration, a repair) is cheaper to take as one fresh read.
    if (slugs.length > 64 && slugs.length * 4 > cachedSessions.length) return false
    const next = cachedSessions.slice()
    for (const slug of slugs) {
      const before = cachedBySlug.get(slug)
      const fresh = ThreadSlug.safeParse(slug).success ? selOne.get(slug) : undefined
      const at = sortedIndex(next, slug)
      // The snapshot and its index disagreeing would be a bug here, not a database state; re-read.
      if (before && next[at] !== before) return false
      if (before && fresh) next[at] = fresh
      else if (before) next.splice(at, 1)
      else if (fresh) next.splice(at, 0, fresh)
      if (fresh) cachedBySlug.set(slug, fresh)
      else cachedBySlug.delete(slug)
    }
    cachedSessions = next
    return true
  }
  // True while the memoised snapshot is (now) the database's current state. Both probes are read every
  // time; see the note above for why neither alone is enough.
  const cacheIsCurrent = (): boolean => {
    if (db.inTransaction) return false
    const changes = scope.writes()
    const dataVersion = dataVersionStmt.get()?.data_version ?? -1
    if (cachedSessions && changes === cachedAtChanges && dataVersion === cachedAtDataVersion) return true
    const logHead = sessionLogHead(db)
    if (cachedSessions && dataVersion === cachedAtDataVersion && patchCache(logHead)) {
      cachedAtChanges = changes
      pruneSessionChanges(db)
      return true
    }
    cachedSessions = null
    cachedBySlug = null
    cachedAtChanges = changes
    cachedAtDataVersion = dataVersion
    cachedAtLogSeq = logHead
    return false
  }
  const allSessions = (): readonly SessionRow[] => {
    // NEVER cache a read taken inside an open transaction. Its log entries (and the scope's write
    // count) describe writes a ROLLBACK may still undo, so a mid-transaction read stored under them
    // would survive the rollback as a view of data that no longer exists. Nothing on the hot path (the
    // tick, board assembly) runs inside a transaction, so this costs nothing.
    if (db.inTransaction) return readAllSessions()
    if (cacheIsCurrent() && cachedSessions) return cachedSessions
    // A full read. The watermark was taken by cacheIsCurrent BEFORE this read, so a write logged in
    // between (none can be — this is synchronous on the one connection) would be replayed, not lost.
    cachedSessions = readAllSessions()
    cachedBySlug = new Map(cachedSessions.map((row) => [row.slug, row]))
    return cachedSessions
  }
  // The single-row read rides the SAME snapshot, for the same reason. `tailer.get()` asks
  // `registeredStateIsCurrent` for every row the board assembles, so a 427-row board ran 427 of these
  // per build on top of the whole-table read — the residual `plainRow`/`get` cost left over once
  // allSessions stopped dominating. A slug lookup is answered off a Map built once per snapshot; a MISS
  // still hits the database, because a row this connection has not read is not a row this cache can
  // speak for. Freshness is identical to allSessions() by construction: same probes, same invalidation.
  const getSession = (slug: string): SessionRow | undefined => {
    if (!ThreadSlug.safeParse(slug).success) return undefined
    if (db.inTransaction) return selOne.get(slug)
    if (!cacheIsCurrent() || !cachedSessions) return selOne.get(slug)
    if (!cachedBySlug) cachedBySlug = new Map(cachedSessions.map((row) => [row.slug, row]))
    return cachedBySlug.get(slug) ?? selOne.get(slug)
  }

  // ---- the board's batched registry reads, memoised per table ------------------------------------------
  // Each of the `*BySlug()` reads below used to re-run its whole-table statement on every board build,
  // so a project's HISTORY (every question ever asked, every completion ever registered) was re-read and
  // re-grouped on every refresh. Each read is now kept until a write to ITS table moves that table's
  // counter (change-tracking.ts) or another connection commits (data_version), and a re-read hands back
  // the previous bucket OBJECT for every slug whose rows did not change — so the board can tell a thread
  // whose registries are untouched by identity alone. The returned maps and buckets are shared, hence
  // ReadonlyMap / readonly arrays on the interface. Never cached inside a transaction (see allSessions).
  const registryMemo = new Map<TrackedRegistryTable, { rev: number; dataVersion: number; value: Map<string, unknown> }>()
  function registryBySlug<V>(table: TrackedRegistryTable, read: () => Map<string, V>, same: (a: V, b: V) => boolean): ReadonlyMap<string, V> {
    if (db.inTransaction) return read()
    const dataVersion = dataVersionStmt.get()?.data_version ?? -1
    const rev = registryRevision(db, table)
    const memo = registryMemo.get(table) as { rev: number; dataVersion: number; value: Map<string, V> } | undefined
    if (memo && memo.rev === rev && memo.dataVersion === dataVersion && trackingIntact(db)) return memo.value
    const fresh = read()
    if (memo) {
      for (const [slug, bucket] of fresh) {
        const before = memo.value.get(slug)
        if (before !== undefined && same(before, bucket)) fresh.set(slug, before)
      }
    }
    registryMemo.set(table, { rev, dataVersion, value: fresh })
    return fresh
  }
  const upsertStmt = scope.prepare(`
    INSERT INTO session (project_id, slug, session_id, thread_name, spawned_at, last_read_at, unread, exited, title_auto, title_locked, title, state, snoozed_until, snooze_prompt, indefinite_snooze_at, indefinite_snooze_crashed, undated_snooze_by_agent, meta, seen_at, transcript_id, model, effort, profile_pending_model, profile_pending_effort, profile_revision, profile_handoff, permission_mode, permission_pending, control_error, runtime_generation, runtime_control, runtime_control_revision)
    VALUES (@project_id, @slug, @session_id, @thread_name, @spawned_at, @last_read_at, @unread, @exited, @title_auto, @title_locked, @title, @state, @snoozed_until, @snooze_prompt, @indefinite_snooze_at, @indefinite_snooze_crashed, @undated_snooze_by_agent, @meta, @seen_at, @transcript_id, @model, @effort, @profile_pending_model, @profile_pending_effort, @profile_revision, @profile_handoff, @permission_mode, @permission_pending, @control_error, @runtime_generation, @runtime_control, @runtime_control_revision)
    ON CONFLICT(project_id, slug) DO UPDATE SET
      session_id = excluded.session_id,
      thread_name  = excluded.thread_name,
      spawned_at = excluded.spawned_at,
      last_read_at = excluded.last_read_at,
      unread = excluded.unread,
      exited = excluded.exited,
      title_auto = excluded.title_auto,
      title_locked = excluded.title_locked,
      title = excluded.title,
      -- This statement REPLACES the title text, so the provenance of the old one cannot survive it: a
      -- re-dispatch over a slug whose worker had already named itself would otherwise keep reading as
      -- agent-written while displaying the fresh dispatch chop. The next title signal sets it again.
      title_agent = 0,
      snoozed_until = excluded.snoozed_until,
      -- Always moves WITH the instant: a spread row carries both, a re-dispatch clears both. An armed
      -- prompt outliving its deadline would be a wake nothing can ever fire.
      snooze_prompt = excluded.snooze_prompt,
      indefinite_snooze_at = excluded.indefinite_snooze_at,
      indefinite_snooze_crashed = excluded.indefinite_snooze_crashed,
      undated_snooze_by_agent = excluded.undated_snooze_by_agent,
      model = excluded.model,
      effort = excluded.effort,
      profile_pending_model = excluded.profile_pending_model,
      profile_pending_effort = excluded.profile_pending_effort,
      profile_revision = excluded.profile_revision,
      profile_handoff = excluded.profile_handoff,
      permission_mode = excluded.permission_mode,
      permission_pending = excluded.permission_pending,
      control_error = excluded.control_error,
      runtime_generation = CASE
        WHEN session.session_id = excluded.session_id THEN MAX(session.runtime_generation, excluded.runtime_generation)
        ELSE excluded.runtime_generation
      END,
      runtime_control = excluded.runtime_control,
      runtime_control_revision = excluded.runtime_control_revision,
      -- A re-dispatch/adopt carries a FRESH session_id, so the old discovered path is stale → adopt the
      -- incoming value (NULL for a fresh spawn); a resume spreads the existing row, preserving its cache.
      transcript_id = excluded.transcript_id,
      archived = 0,
      state = 'open'
  `)
  const insertSessionIfAbsentStmt = scope.prepare(`
    INSERT INTO session (
      project_id, slug, session_id, thread_name, spawned_at, last_read_at, unread, exited, archived, rested_at,
      title_auto, title_locked, title, transcript_id, state, snoozed_until, snooze_prompt,
      meta, seen_at, backend, agent_session_id,
      model, effort, profile_pending_model, profile_pending_effort, profile_revision, profile_handoff,
      permission_mode, permission_pending, control_error,
      runtime_generation, runtime_control, runtime_control_revision
    )
    VALUES (
      @project_id, @slug, @session_id, @thread_name, @spawned_at, @last_read_at, @unread, @exited, @archived,
      @rested_at, @title_auto, @title_locked, @title, @transcript_id, @state, @snoozed_until, @snooze_prompt,
      @meta, @seen_at,
      @backend, @agent_session_id, @model, @effort, @profile_pending_model,
      @profile_pending_effort, @profile_revision, @profile_handoff, @permission_mode, @permission_pending,
      @control_error, @runtime_generation, @runtime_control,
      @runtime_control_revision
    )
    ON CONFLICT(project_id, slug) DO NOTHING
  `)
  const selAdoptionClaim = scope.prepare<[string], AdoptionClaimRow>(
    "SELECT * FROM adoption_claim WHERE project_id = @project_id AND slug = ?",
  )
  const selAllAdoptionClaims = scope.prepare<[], AdoptionClaimRow>("SELECT * FROM adoption_claim WHERE project_id = @project_id")
  const selAllRetiredAdoptionAttempts = scope.prepare<[], RetiredAdoptionAttemptRow>(
    "SELECT * FROM adoption_retired_attempt WHERE project_id = @project_id ORDER BY retired_at_ms, attempt_token",
  )
  const selRetiredAdoptionAttempt = scope.prepare<[string], RetiredAdoptionAttemptRow>(
    "SELECT * FROM adoption_retired_attempt WHERE project_id = @project_id AND attempt_token = ?",
  )
  const putRetiredAdoptionAttempt = scope.prepare(`
    INSERT OR IGNORE INTO adoption_retired_attempt (project_id, attempt_token, slug, session_id, retired_at_ms)
    VALUES (@project_id, ?, ?, ?, ?)
  `)
  const reserveAdoptionClaimStmt = scope.prepare(`
    INSERT INTO adoption_claim (
      project_id, slug, attempt_token, session_id, state, reserved_at_ms, lease_expires_at_ms,
      recovery_token, pane_id, pane_pid, session_created, finalized_at_ms
    )
    SELECT @project_id, @slug, @attempt_token, @session_id, 'reserved', @reserved_at_ms, @lease_expires_at_ms,
           NULL, NULL, NULL, NULL, NULL
    WHERE NOT EXISTS (SELECT 1 FROM session WHERE project_id = @project_id AND slug = @slug)
      AND NOT EXISTS (
        SELECT 1 FROM adoption_retired_attempt WHERE project_id = @project_id AND attempt_token = @attempt_token
      )
    ON CONFLICT DO NOTHING
  `)
  const recordAdoptionPaneStmt = scope.prepare(`
    UPDATE adoption_claim
    SET state = 'spawned', pane_id = @pane_id, pane_pid = @pane_pid,
        session_created = @session_created, lease_expires_at_ms = @lease_expires_at_ms
    WHERE project_id = @project_id AND slug = @slug AND attempt_token = @attempt_token
      AND state IN ('reserved', 'spawned')
      AND (
        pane_id IS NULL OR
        (pane_id = @pane_id AND pane_pid = @pane_pid AND session_created = @session_created)
      )
  `)
  const renewAdoptionSpawnFenceStmt = scope.prepare(`
    UPDATE adoption_claim
    SET lease_expires_at_ms = ?
    WHERE project_id = @project_id AND slug = ? AND attempt_token = ? AND state IN ('reserved', 'spawned')
      AND recovery_token IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM adoption_retired_attempt
        WHERE adoption_retired_attempt.project_id = adoption_claim.project_id AND attempt_token = adoption_claim.attempt_token
      )
  `)
  const finalizeAdoptionClaimStmt = scope.prepare(`
    UPDATE adoption_claim
    SET state = 'finalized', finalized_at_ms = ?, recovery_token = NULL
    WHERE project_id = @project_id AND slug = ? AND attempt_token = ? AND session_id = ? AND state IN ('reserved', 'spawned')
  `)
  const rearmFinalizedAdoptionClaimStmt = scope.prepare(`
    UPDATE adoption_claim
    SET attempt_token = @attempt_token, state = 'reserved', reserved_at_ms = @reserved_at_ms,
        lease_expires_at_ms = @lease_expires_at_ms, recovery_token = NULL,
        pane_id = NULL, pane_pid = NULL, session_created = NULL, finalized_at_ms = NULL
    WHERE project_id = @project_id AND slug = @slug AND session_id = @session_id AND attempt_token = @previous_attempt_token
      AND state = 'finalized'
      AND EXISTS (
        SELECT 1 FROM session
        WHERE session.project_id = adoption_claim.project_id AND session.slug = adoption_claim.slug AND session.session_id = adoption_claim.session_id
      )
  `)
  const finalizeAdoptionRespawnClaimStmt = scope.prepare(`
    UPDATE adoption_claim
    SET state = 'finalized', finalized_at_ms = ?, recovery_token = NULL
    WHERE project_id = @project_id AND slug = ? AND attempt_token = ? AND session_id = ? AND state IN ('reserved', 'spawned')
      AND EXISTS (
        SELECT 1 FROM session
        WHERE session.project_id = adoption_claim.project_id AND session.slug = adoption_claim.slug AND session.session_id = adoption_claim.session_id
      )
  `)
  const restoreAdoptionNoPaneStmt = scope.prepare(`
    UPDATE adoption_claim
    SET state = 'finalized', recovery_token = NULL,
        pane_id = NULL, pane_pid = NULL, session_created = NULL,
        finalized_at_ms = COALESCE(finalized_at_ms, reserved_at_ms)
    WHERE project_id = @project_id AND slug = ? AND attempt_token = ? AND state IN ('reserved', 'spawned')
      AND EXISTS (
        SELECT 1 FROM session
        WHERE session.project_id = adoption_claim.project_id AND session.slug = adoption_claim.slug AND session.session_id = adoption_claim.session_id
      )
  `)
  const deleteAbandonedAdoptionClaimStmt = scope.prepare(`
    DELETE FROM adoption_claim
    WHERE project_id = @project_id AND slug = ? AND attempt_token = ? AND state IN ('reserved', 'spawned')
  `)
  const beginAdoptionRecoveryStmt = scope.prepare(`
    UPDATE adoption_claim
    SET state = 'recovering', recovery_token = ?, lease_expires_at_ms = ?
    WHERE project_id = @project_id AND slug = ? AND attempt_token = ? AND state != 'finalized' AND lease_expires_at_ms <= ?
  `)
  const restoreRecoveredAdoptionNoPaneStmt = scope.prepare(`
    UPDATE adoption_claim
    SET state = 'finalized', recovery_token = NULL,
        pane_id = NULL, pane_pid = NULL, session_created = NULL,
        finalized_at_ms = COALESCE(finalized_at_ms, reserved_at_ms)
    WHERE project_id = @project_id AND slug = ? AND attempt_token = ? AND state = 'recovering' AND recovery_token = ?
      AND EXISTS (
        SELECT 1 FROM session
        WHERE session.project_id = adoption_claim.project_id AND session.slug = adoption_claim.slug AND session.session_id = adoption_claim.session_id
      )
  `)
  const deleteRecoveredAdoptionClaimStmt = scope.prepare(`
    DELETE FROM adoption_claim
    WHERE project_id = @project_id AND slug = ? AND attempt_token = ? AND state = 'recovering' AND recovery_token = ?
  `)
  const delFinalizedAdoptionClaim = scope.prepare(`
    DELETE FROM adoption_claim WHERE project_id = @project_id AND slug = ? AND session_id = ? AND state = 'finalized'
  `)
  const retireFinalizedAdoptionClaimStmt = scope.prepare(`
    DELETE FROM adoption_claim
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND attempt_token = ? AND state = 'finalized'
  `)
  const readStmt = scope.prepare("UPDATE session SET last_read_at = ?, unread = 0 WHERE project_id = @project_id AND slug = ?")
  const unreadStmt = scope.prepare("UPDATE session SET unread = ? WHERE project_id = @project_id AND slug = ?")
  const unreadIfCurrentStmt = scope.prepare(`
    UPDATE session SET unread = ?
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND runtime_generation = ?
  `)
  const exitedStmt = scope.prepare("UPDATE session SET exited = ? WHERE project_id = @project_id AND slug = ?")
  const exitedIfCurrentStmt = scope.prepare(`
    UPDATE session SET exited = ?
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND runtime_generation = ?
  `)
  // Marking done ends the human's snooze, whichever kind. `bg_snooze_rested_at` stays: it records which
  // handoffs the human has reached (board.ts reachedSince), and it snoozes nothing.
  const CLEAR_SNOOZE = "snoozed_until = NULL, snooze_prompt = NULL, indefinite_snooze_at = NULL, indefinite_snooze_crashed = 0"
  const completeIfCurrentStmt = scope.prepare(`
    UPDATE session
    SET exited = 1, state = 'archived', archived = 1, unread = 0, ${CLEAR_SNOOZE},
      archived_at = CASE WHEN state = 'archived' AND archived_at IS NOT NULL THEN archived_at ELSE ? END
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND runtime_generation = ?
  `)
  const restedStmt = scope.prepare("UPDATE session SET rested_at = ? WHERE project_id = @project_id AND slug = ?")
  const restedIfCurrentStmt = scope.prepare(`
    UPDATE session SET rested_at = ?
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND runtime_generation = ?
  `)
  const seenStmt = scope.prepare("UPDATE session SET seen_at = ? WHERE project_id = @project_id AND slug = ?")
  const transcriptIdStmt = scope.prepare("UPDATE session SET transcript_id = ? WHERE project_id = @project_id AND slug = ?")
  const transcriptIdIfCurrentStmt = scope.prepare(`
    UPDATE session SET transcript_id = ?
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND runtime_generation = ?
  `)
  // The Done band's order key, written by every archiving statement: archiving stamps the instant it is
  // handed, unless the row is ALREADY archived with one (a second Mark as done does not move the row to
  // the top of Done), and opening clears it. SET reads the row as it was before the update, so `state`
  // and `archived_at` here are the old values. Takes two parameters: the archiving flag, then the instant.
  const ARCHIVED_AT_SET = "archived_at = CASE WHEN ? = 1 THEN CASE WHEN state = 'archived' AND archived_at IS NOT NULL THEN archived_at ELSE ? END ELSE NULL END"
  // CLEAR_SNOOZE, only where the write archives: three flags, one per column.
  const END_SNOOZE_IF_ARCHIVING = "snoozed_until = CASE WHEN ? = 1 THEN NULL ELSE snoozed_until END, snooze_prompt = CASE WHEN ? = 1 THEN NULL ELSE snooze_prompt END, indefinite_snooze_at = CASE WHEN ? = 1 THEN NULL ELSE indefinite_snooze_at END"
  const stateStmt = scope.prepare(
    `UPDATE session SET state = ?, archived = ?, unread = CASE WHEN ? = 1 THEN 0 ELSE unread END, ${END_SNOOZE_IF_ARCHIVING}, ${ARCHIVED_AT_SET} WHERE project_id = @project_id AND slug = ?`,
  )
  const stateIfCurrentStmt = scope.prepare(`
    UPDATE session SET state = ?, archived = ?,
      unread = CASE WHEN ? = 1 THEN 0 ELSE unread END,
      ${END_SNOOZE_IF_ARCHIVING},
      ${ARCHIVED_AT_SET}
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND runtime_generation = ?
  `)
  const runningSinceStmt = scope.prepare("UPDATE session SET running_since = ? WHERE project_id = @project_id AND slug = ?")
  // THE ONE WRITER OF THE HUMAN'S SNOOZE, whichever kind (shared ThreadSnooze): every column in one
  // statement, so a kind that replaces another can never leave the old one standing beside it. The guard is
  // for a write bound to the session the caller read.
  const snoozeStmt = scope.prepare(`
    UPDATE session SET snoozed_until = @until, snooze_prompt = @prompt, bg_snooze_rested_at = @since,
      indefinite_snooze_at = @since, indefinite_snooze_crashed = @crashed, undated_snooze_by_agent = @by_agent
    WHERE project_id = @project_id AND slug = @slug
      AND (@session_id IS NULL OR (session_id = @session_id AND runtime_generation = @generation))
  `)
  const clearClockSnoozeStmt = scope.prepare("UPDATE session SET snoozed_until = NULL, snooze_prompt = NULL WHERE project_id = @project_id AND slug = ?")
  const endActivitySnoozeStmt = scope.prepare("UPDATE session SET indefinite_snooze_at = NULL, indefinite_snooze_crashed = 0 WHERE project_id = @project_id AND slug = ? AND indefinite_snooze_at = ?")
  const pinnedAtStmt = scope.prepare("UPDATE session SET pinned_at = ? WHERE project_id = @project_id AND slug = ?")
  // THE PINNED BAND'S ORDER IS ITS INSTANTS (web groups.ts sectionThreads: oldest pin first, slug on a
  // tie), so a drag in the band is written as those same instants dealt back out in the new order: the
  // earliest goes to the top row, the next to the second, and so on. Nothing reads `pinned_at` as a time
  // — it is a sort key and a flag — and dealing out the SAME instants keeps the one rule a new pin needs:
  // it is stamped now, later than every instant on the shelf, so it still lands at the bottom.
  // Strictly increasing, so a same-millisecond pair cannot fall back on the slug order and undo the drag.
  // Read and write are one transaction, so the shelf cannot change between them.
  const pinShelfStmt = scope.prepare<[], { slug: string; pinned_at: string }>(
    "SELECT slug, pinned_at FROM session WHERE project_id = @project_id AND pinned_at IS NOT NULL ORDER BY pinned_at, slug",
  )
  const reorderPinned = db.transaction((slugs: readonly string[]) => {
    const shelf = pinShelfStmt.all() as { slug: string; pinned_at: string }[]
    const current = shelf.map((row) => row.slug)
    const onShelf = new Set(current)
    const listed = [...new Set(slugs)].filter((slug) => onShelf.has(slug))
    const named = new Set(listed)
    const order = [...listed, ...current.filter((slug) => !named.has(slug))]
    let previous = 0
    order.forEach((slug, index) => {
      const parsed = Date.parse(shelf[index]!.pinned_at)
      previous = Number.isFinite(parsed) && parsed > previous ? parsed : previous + 1
      pinnedAtStmt.run(new Date(previous).toISOString(), slug)
    })
  })
  const leavePinnedAtStmt = scope.prepare("UPDATE session SET leave_pinned_at = ? WHERE project_id = @project_id AND slug = ?")
  const labelsStmt = scope.prepare("UPDATE session SET labels = ? WHERE project_id = @project_id AND slug = ?")
  const placePinStmt = scope.prepare(
    "UPDATE session SET pinned_at = ? WHERE project_id = @project_id AND slug = ? AND pinned_at IS NOT NULL",
  )
  const placePins = db.transaction((pins: readonly { slug: string; at: string }[]) => {
    for (const pin of pins) placePinStmt.run(pin.at, pin.slug)
  })
  // Every SET expression here reads the ORIGINAL row (SQLite evaluates the whole SET list against the
  // pre-update values), which is what lets one statement decide whether this write is a new arming or
  // an edit of the existing one. The generation — and with it the last-fired stamp — is preserved
  // exactly when the TEXT is unchanged, so toggling off and on again does not supersede a bump already
  // in flight for those same words, while editing the text does.
  // THE RECURRING PROMPT'S SET LIST, shared verbatim by the session-guarded and the by-slug statements
  // so the operator's path and the worker's path can never drift in behaviour — only in their WHERE.
  //
  // Every expression on the right reads the ORIGINAL row, so ONE statement decides whether this write is
  // a fresh arming or an edit: the generation survives exactly when the text AND the interval are both
  // unchanged. That is what makes a bare trigger flip non-destructive.
  //
  // The three fired-stamps clear ASYMMETRICALLY, and deliberately. A prompt edit invalidates all three
  // (the words that fired are gone). An interval-only change invalidates only the SCHEDULE's clock — the
  // rest and post-compaction triggers have no cadence for the interval to describe, so wiping their
  // "last sent" readout would be a lie about when the operator's text last reached the worker.
  const RECURRING_SET = `
      recurring_prompt = ?,
      recurring_interval_ms = CASE WHEN ? IS NULL THEN NULL ELSE ? END,
      recurring_on_rest = ?,
      recurring_on_schedule = ?,
      recurring_on_compact = ?,
      recurring_armed_at = CASE
        WHEN ? IS NULL THEN NULL
        WHEN recurring_armed_at IS NOT NULL AND recurring_prompt IS ? AND recurring_interval_ms IS ? THEN recurring_armed_at
        ELSE ? END,
      recurring_rest_fired_at = CASE
        WHEN ? IS NULL THEN NULL
        WHEN recurring_armed_at IS NOT NULL AND recurring_prompt IS ? THEN recurring_rest_fired_at
        ELSE NULL END,
      recurring_schedule_fired_at = CASE
        WHEN ? IS NULL THEN NULL
        WHEN recurring_armed_at IS NOT NULL AND recurring_prompt IS ? AND recurring_interval_ms IS ? THEN recurring_schedule_fired_at
        ELSE NULL END,
      recurring_compact_fired_at = CASE
        WHEN ? IS NULL THEN NULL
        WHEN recurring_armed_at IS NOT NULL AND recurring_prompt IS ? THEN recurring_compact_fired_at
        ELSE NULL END`
  // The 17 bound values RECURRING_SET consumes, in order. Factored out for the same reason the SET list
  // is: writing this argument list twice is how the two paths silently diverge.
  const recurringArgs = ({ prompt, stopHook, heartbeat, postCompaction, intervalMs, armedAt }: RecurringWrite) => {
    // A cleared row keeps nothing: no cadence, and every trigger off. No trigger can be left on over a
    // null prompt, or the scheduler would hold an armed row with nothing to say.
    const ms = prompt === null ? null : intervalMs
    const flag = (on: boolean) => (prompt === null || !on ? 0 : 1)
    return [
      prompt,
      ms, ms,
      flag(stopHook),
      flag(heartbeat),
      flag(postCompaction),
      prompt, prompt, ms, armedAt,
      prompt, prompt,
      prompt, prompt, ms,
      prompt, prompt,
    ] as const
  }
  const recurringStmt = scope.prepare(`UPDATE session SET ${RECURRING_SET}
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND runtime_generation = ?`)
  const recurringBySlugStmt = scope.prepare(`UPDATE session SET ${RECURRING_SET} WHERE project_id = @project_id AND slug = ?`)
  const recurringRestFiredStmt = scope.prepare(`
    UPDATE session SET recurring_rest_fired_at = ?
    WHERE project_id = @project_id AND slug = ? AND recurring_armed_at = ?
  `)
  const recurringScheduleFiredStmt = scope.prepare(`
    UPDATE session SET recurring_schedule_fired_at = ?
    WHERE project_id = @project_id AND slug = ? AND recurring_armed_at = ?
  `)
  const recurringCompactFiredStmt = scope.prepare(`
    UPDATE session SET recurring_compact_fired_at = ?
    WHERE project_id = @project_id AND slug = ? AND recurring_armed_at = ?
  `)
  // ---- ONE-OFF TIMERS ----------------------------------------------------------------------------
  const armTimerStmt = scope.prepare(`
    INSERT INTO thread_timer (project_id, id, thread_slug, prompt, description, fire_at, state, created_at, settled_at)
    VALUES (@project_id, @id, @slug, @prompt, @description, @fireAtMs, 'armed', @createdAtMs, NULL)
  `)
  const timersBySlugStmt = scope.prepare<[string], ThreadTimerRow>(
    "SELECT * FROM thread_timer WHERE project_id = @project_id AND thread_slug = ? ORDER BY fire_at, id",
  )
  const armedTimersBySlugStmt = scope.prepare<[string], ThreadTimerRow>(
    "SELECT * FROM thread_timer WHERE project_id = @project_id AND thread_slug = ? AND state = 'armed' ORDER BY fire_at, id",
  )
  // The board's batched read of the same rows: every armed timer this project holds, in the SAME
  // `fire_at, id` order the per-slug statement above uses, so grouping it by slug reproduces that
  // statement's answer for every thread at once. Distinct from `dueTimersStmt` directly below, which
  // is the scheduler's and carries a deadline predicate this one must not.
  const armedTimersStmt = scope.prepare<[], ThreadTimerRow>(
    "SELECT * FROM thread_timer WHERE project_id = @project_id AND state = 'armed' ORDER BY fire_at, id",
  )
  const timerByIdStmt = scope.prepare<[string], ThreadTimerRow>("SELECT * FROM thread_timer WHERE project_id = @project_id AND id = ?")
  const dueTimersStmt = scope.prepare<[number], ThreadTimerRow>(
    "SELECT * FROM thread_timer WHERE project_id = @project_id AND state = 'armed' AND fire_at <= ? ORDER BY fire_at, id",
  )
  const cancelTimerStmt = scope.prepare(`
    UPDATE thread_timer SET state = 'cancelled', settled_at = ?
    WHERE project_id = @project_id AND id = ? AND thread_slug = ? AND state = 'armed'
  `)
  const fireTimerStmt = scope.prepare(`
    UPDATE thread_timer SET state = 'fired', settled_at = ?
    WHERE project_id = @project_id AND id = ? AND state = 'armed'
  `)
  const delThreadTimers = scope.prepare("DELETE FROM thread_timer WHERE project_id = @project_id AND thread_slug = ?")
  // IDEMPOTENT PER ANCHOR, which is what `settleSignoffNudge` has always claimed ("a retry of the same
  // delivery cannot count twice while a genuinely new fenceless rest does") and what the statement did
  // not do — it incremented unconditionally. That gap was harmless only while exactly one call site
  // counted; a nudge is now counted when it is SENT, and the confirm path that runs later for the same
  // item would otherwise count it a second time. `IS NOT` rather than `<>` so a NULL anchor (a fresh row,
  // or one just cleared by `resetSignoffNudges`) still counts.
  const countNudgeStmt = scope.prepare(`
    UPDATE session SET signoff_nudges = signoff_nudges + 1, signoff_nudge_anchor = ?
    WHERE project_id = @project_id AND slug = ? AND signoff_nudge_anchor IS NOT ?
  `)
  const resetNudgesStmt = scope.prepare(`
    UPDATE session SET signoff_nudges = 0, signoff_nudge_anchor = NULL
    WHERE project_id = @project_id AND slug = ? AND signoff_nudges > 0
  `)
  // IDEMPOTENT PER ANCHOR, like the nudge's count above, and the anchor is the REST being corrected
  // (2026-10-13). It incremented unconditionally while each correction passed its own delivery id, so a
  // rest with two things wrong spent two of the three bumps (scheduler parkCapSpent).
  const countParkBumpStmt = scope.prepare(`
    UPDATE session SET park_bumps = park_bumps + 1, park_bump_anchor = ?
    WHERE project_id = @project_id AND slug = ? AND park_bump_anchor IS NOT ?
  `)
  const resetParkBumpsStmt = scope.prepare(`
    UPDATE session SET park_bumps = 0, park_bump_anchor = NULL
    WHERE project_id = @project_id AND slug = ? AND park_bumps > 0
  `)
  const armPrWatchStmt = scope.prepare(`
    INSERT INTO pr_watch (project_id, id, thread_slug, kind, owner, repo, number, state, created_at, settled_at, cursor, expires_at, run_sha, run_workflow, run_node_id)
    VALUES (@project_id, @id, @slug, @kind, @owner, @repo, @number, 'armed', @createdAtMs, NULL, @cursor, @expiresAtMs, @runSha, @runWorkflow, @runNodeId)
  `)
  const resolveRunWatchStmt = scope.prepare(
    "UPDATE pr_watch SET number = ?, run_node_id = ? WHERE project_id = @project_id AND id = ? AND state = 'armed' AND kind = 'run'",
  )
  const expiredPrWatchesStmt = scope.prepare<[number], PrWatchRow>(
    "SELECT * FROM pr_watch WHERE project_id = @project_id AND state = 'armed' AND expires_at IS NOT NULL AND expires_at <= ? ORDER BY expires_at, id",
  )
  const prWatchesBySlugStmt = scope.prepare<[string], PrWatchRow>(
    "SELECT * FROM pr_watch WHERE project_id = @project_id AND thread_slug = ? ORDER BY created_at, id",
  )
  const armedPrWatchesBySlugStmt = scope.prepare<[string], PrWatchRow>(
    "SELECT * FROM pr_watch WHERE project_id = @project_id AND thread_slug = ? AND state = 'armed' ORDER BY created_at, id",
  )
  const prWatchByIdStmt = scope.prepare<[string], PrWatchRow>("SELECT * FROM pr_watch WHERE project_id = @project_id AND id = ?")
  const armedPrWatchesStmt = scope.prepare<[], PrWatchRow>(
    "SELECT * FROM pr_watch WHERE project_id = @project_id AND state = 'armed' ORDER BY created_at, id",
  )
  const dropPrWatchStmt = scope.prepare(`
    UPDATE pr_watch SET state = 'dropped', settled_at = ?
    WHERE project_id = @project_id AND id = ? AND thread_slug = ? AND state = 'armed'
  `)
  const settlePrWatchStmt = scope.prepare(`
    UPDATE pr_watch SET state = 'settled', settled_at = ?
    WHERE project_id = @project_id AND id = ? AND state = 'armed'
  `)
  const prWatchCursorStmt = scope.prepare("UPDATE pr_watch SET cursor = ? WHERE project_id = @project_id AND id = ? AND state = 'armed'")
  const delPrWatches = scope.prepare("DELETE FROM pr_watch WHERE project_id = @project_id AND thread_slug = ?")
  const armCommandWatchStmt = scope.prepare<{
    id: string; slug: string; command: string; description: string | null; everyMs: number; createdAtMs: number; expiresAtMs: number
    runs: number; lastRunAt: number | null; lastOutcome: string | null; lastExit: number | null; lastOutput: string | null
  }, CommandWatchRow>(`
    INSERT INTO command_watch (project_id, id, thread_slug, command, description, every_ms, state, created_at, expires_at, settled_at,
                               runs, last_run_at, last_outcome, last_exit, last_output)
    VALUES (@project_id, @id, @slug, @command, @description, @everyMs, 'armed', @createdAtMs, @expiresAtMs, NULL,
            @runs, @lastRunAt, @lastOutcome, @lastExit, @lastOutput)
    RETURNING *
  `)
  const commandWatchesBySlugStmt = scope.prepare<[string], CommandWatchRow>(
    "SELECT * FROM command_watch WHERE project_id = @project_id AND thread_slug = ? ORDER BY created_at, id",
  )
  const armedCommandWatchesBySlugStmt = scope.prepare<[string], CommandWatchRow>(
    "SELECT * FROM command_watch WHERE project_id = @project_id AND thread_slug = ? AND state = 'armed' ORDER BY created_at, id",
  )
  const commandWatchByIdStmt = scope.prepare<[string], CommandWatchRow>(
    "SELECT * FROM command_watch WHERE project_id = @project_id AND id = ?",
  )
  const armedCommandWatchesStmt = scope.prepare<[], CommandWatchRow>(
    "SELECT * FROM command_watch WHERE project_id = @project_id AND state = 'armed' ORDER BY created_at, id",
  )
  const expiredCommandWatchesStmt = scope.prepare<[number], CommandWatchRow>(
    "SELECT * FROM command_watch WHERE project_id = @project_id AND state = 'armed' AND expires_at <= ? ORDER BY expires_at, id",
  )
  const recordCommandWatchRunStmt = scope.prepare(`
    UPDATE command_watch SET runs = runs + 1, last_run_at = ?, last_outcome = ?, last_exit = ?, last_output = ?
    WHERE project_id = @project_id AND id = ? AND state = 'armed'
  `)
  const dropCommandWatchStmt = scope.prepare(`
    UPDATE command_watch SET state = 'dropped', settled_at = ?
    WHERE project_id = @project_id AND id = ? AND thread_slug = ? AND state = 'armed'
  `)
  const settleCommandWatchStmt = scope.prepare(`
    UPDATE command_watch SET state = ?, settled_at = ?
    WHERE project_id = @project_id AND id = ? AND state = 'armed'
  `)
  const delCommandWatches = scope.prepare("DELETE FROM command_watch WHERE project_id = @project_id AND thread_slug = ?")
  const armBoardWatchStmt = scope.prepare<{
    id: string; slug: string; board: string | null; settleMs: number; createdAtMs: number; expiresAtMs: number; cursor: string
    events: string | null; allBoards: number; urgentSettleMs: number | null; label: string | null
  }, BoardWatchRow>(`
    INSERT INTO board_watch (project_id, id, thread_slug, board, settle_ms, state, created_at, expires_at, settled_at, cursor, events, all_boards, urgent_settle_ms, label)
    VALUES (@project_id, @id, @slug, @board, @settleMs, 'armed', @createdAtMs, @expiresAtMs, NULL, @cursor, @events, @allBoards, @urgentSettleMs, @label)
    RETURNING *
  `)
  const updateBoardWatchStmt = scope.prepare<{
    id: string; settleMs: number; expiresAtMs: number; cursor: string; events: string | null; urgentSettleMs: number | null; label: string | null
  }>(`
    UPDATE board_watch SET settle_ms = @settleMs, expires_at = @expiresAtMs, cursor = @cursor, events = @events, urgent_settle_ms = @urgentSettleMs, label = @label
    WHERE project_id = @project_id AND id = @id AND state = 'armed'
  `)
  const boardWatchesBySlugStmt = scope.prepare<[string], BoardWatchRow>(
    "SELECT * FROM board_watch WHERE project_id = @project_id AND thread_slug = ? ORDER BY created_at, id",
  )
  const armedBoardWatchesBySlugStmt = scope.prepare<[string], BoardWatchRow>(
    "SELECT * FROM board_watch WHERE project_id = @project_id AND thread_slug = ? AND state = 'armed' ORDER BY created_at, id",
  )
  const boardWatchByIdStmt = scope.prepare<[string], BoardWatchRow>("SELECT * FROM board_watch WHERE project_id = @project_id AND id = ?")
  const armedBoardWatchesStmt = scope.prepare<[], BoardWatchRow>(
    "SELECT * FROM board_watch WHERE project_id = @project_id AND state = 'armed' ORDER BY created_at, id",
  )
  const boardWatchCursorStmt = scope.prepare("UPDATE board_watch SET cursor = ? WHERE project_id = @project_id AND id = ? AND state = 'armed'")
  const dropBoardWatchStmt = scope.prepare(`
    UPDATE board_watch SET state = 'dropped', settled_at = ?
    WHERE project_id = @project_id AND id = ? AND thread_slug = ? AND state = 'armed'
  `)
  const expireBoardWatchStmt = scope.prepare(`
    UPDATE board_watch SET state = 'expired', settled_at = ?
    WHERE project_id = @project_id AND id = ? AND state = 'armed'
  `)
  const delBoardWatches = scope.prepare("DELETE FROM board_watch WHERE project_id = @project_id AND thread_slug = ?")
  const armThreadStatusWatchStmt = scope.prepare<{
    id: string; slug: string; targetProject: string | null; targetSlug: string; events: string; settleMs: number; once: number; createdAtMs: number; expiresAtMs: number; cursor: string
  }, ThreadStatusWatchRow>(`
    INSERT INTO thread_status_watch (project_id, id, thread_slug, target_project, target_slug, events, settle_ms, once, state, created_at, expires_at, settled_at, cursor)
    VALUES (@project_id, @id, @slug, @targetProject, @targetSlug, @events, @settleMs, @once, 'armed', @createdAtMs, @expiresAtMs, NULL, @cursor)
    RETURNING *
  `)
  const updateThreadStatusWatchStmt = scope.prepare<{ id: string; events: string; settleMs: number; once: number; expiresAtMs: number; cursor: string }>(`
    UPDATE thread_status_watch SET events = @events, settle_ms = @settleMs, once = @once, expires_at = @expiresAtMs, cursor = @cursor
    WHERE project_id = @project_id AND id = @id AND state = 'armed'
  `)
  const threadStatusWatchesBySlugStmt = scope.prepare<[string], ThreadStatusWatchRow>(
    "SELECT * FROM thread_status_watch WHERE project_id = @project_id AND thread_slug = ? ORDER BY created_at, id",
  )
  const armedThreadStatusWatchesBySlugStmt = scope.prepare<[string], ThreadStatusWatchRow>(
    "SELECT * FROM thread_status_watch WHERE project_id = @project_id AND thread_slug = ? AND state = 'armed' ORDER BY created_at, id",
  )
  const threadStatusWatchByIdStmt = scope.prepare<[string], ThreadStatusWatchRow>("SELECT * FROM thread_status_watch WHERE project_id = @project_id AND id = ?")
  const armedThreadStatusWatchesStmt = scope.prepare<[], ThreadStatusWatchRow>(
    "SELECT * FROM thread_status_watch WHERE project_id = @project_id AND state = 'armed' ORDER BY created_at, id",
  )
  const threadStatusWatchCursorStmt = scope.prepare("UPDATE thread_status_watch SET cursor = ? WHERE project_id = @project_id AND id = ? AND state = 'armed'")
  const dropThreadStatusWatchStmt = scope.prepare(`
    UPDATE thread_status_watch SET state = 'dropped', settled_at = ?
    WHERE project_id = @project_id AND id = ? AND thread_slug = ? AND state = 'armed'
  `)
  const settleThreadStatusWatchStmt = scope.prepare(`
    UPDATE thread_status_watch SET state = ?, settled_at = ?
    WHERE project_id = @project_id AND id = ? AND state = 'armed'
  `)
  const delThreadStatusWatches = scope.prepare("DELETE FROM thread_status_watch WHERE project_id = @project_id AND thread_slug = ?")
  const armMonitorStmt = scope.prepare<{
    id: string; slug: string; command: string; description: string | null; createdAtMs: number; expiresAtMs: number
  }, CommandWatchRow>(`
    INSERT INTO command_watch (project_id, id, thread_slug, command, every_ms, state, created_at, expires_at, settled_at,
                               runs, kind, description, events)
    VALUES (@project_id, @id, @slug, @command, 0, 'armed', @createdAtMs, @expiresAtMs, NULL, 0, 'monitor', @description, 0)
    RETURNING *
  `)
  const noteMonitorStartStmt = scope.prepare(`
    UPDATE command_watch SET runs = runs + 1, pid = ?, pid_started_at = ?
    WHERE project_id = @project_id AND id = ? AND state = 'armed' AND kind = 'monitor'
  `)
  const recordMonitorEventStmt = scope.prepare<[number, string, string], { events: number }>(`
    UPDATE command_watch SET events = events + 1, last_event_at = ?, last_event = ?
    WHERE project_id = @project_id AND id = ? AND state = 'armed' AND kind = 'monitor'
    RETURNING events
  `)
  const recordMonitorExitStmt = scope.prepare(`
    UPDATE command_watch SET pid = NULL, pid_started_at = NULL, last_run_at = ?, last_outcome = ?, last_exit = ?, last_output = ?
    WHERE project_id = @project_id AND id = ? AND kind = 'monitor'
  `)
  const upsertThreadLinkStmt = scope.prepare<{
    id: string; slug: string; kind: "link" | "file"; label: string; target: string; createdAtMs: number
  }, ThreadLinkRow>(`
    INSERT INTO thread_link (project_id, id, thread_slug, kind, label, target, created_at)
    VALUES (@project_id, @id, @slug, @kind, @label, @target, @createdAtMs)
    ON CONFLICT (project_id, thread_slug, label) DO UPDATE SET kind = excluded.kind, target = excluded.target
    RETURNING *
  `)
  const threadLinksStmt = scope.prepare<[], ThreadLinkRow>(
    "SELECT * FROM thread_link WHERE project_id = @project_id ORDER BY created_at, rowid",
  )
  const threadLinksBySlugStmt = scope.prepare<[string], ThreadLinkRow>(
    "SELECT * FROM thread_link WHERE project_id = @project_id AND thread_slug = ? ORDER BY created_at, rowid",
  )
  const dropThreadLinkStmt = scope.prepare("DELETE FROM thread_link WHERE project_id = @project_id AND thread_slug = ? AND id = ?")
  const delThreadLinks = scope.prepare("DELETE FROM thread_link WHERE project_id = @project_id AND thread_slug = ?")
  const addThreadAsideStmt = scope.prepare<{ id: string; slug: string; question: string; askedAtMs: number }>(`
    INSERT INTO thread_aside (project_id, id, thread_slug, question, status, asked_at)
    VALUES (@project_id, @id, @slug, @question, 'waiting', @askedAtMs)
  `)
  const pruneThreadAsidesStmt = scope.prepare<[string, string, number]>(`
    DELETE FROM thread_aside WHERE project_id = @project_id AND thread_slug = ? AND id IN (
      SELECT id FROM thread_aside WHERE project_id = @project_id AND thread_slug = ?
      ORDER BY asked_at DESC, rowid DESC LIMIT -1 OFFSET ?
    )
  `)
  const updateThreadAsideStmt = scope.prepare<[string, string, string, string | null, string]>(
    "UPDATE thread_aside SET status = ?, answer = ?, steps = ?, error = ? WHERE project_id = @project_id AND id = ?",
  )
  const getThreadAsideStmt = scope.prepare<[string], ThreadAsideRow>("SELECT * FROM thread_aside WHERE project_id = @project_id AND id = ?")
  const listThreadAsidesStmt = scope.prepare<[string, number], ThreadAsideRow>(
    "SELECT * FROM thread_aside WHERE project_id = @project_id AND thread_slug = ? ORDER BY asked_at DESC, rowid DESC LIMIT ?",
  )
  const delThreadAsides = scope.prepare("DELETE FROM thread_aside WHERE project_id = @project_id AND thread_slug = ?")
  const findThreadWorktreeStmt = scope.prepare<[string, string], ThreadWorktreeRow>(
    "SELECT * FROM thread_worktree WHERE project_id = @project_id AND thread_slug = ? AND path = ?",
  )
  const insertThreadWorktreeStmt = scope.prepare<{ id: string; slug: string; path: string; base: string | null; createdAtMs: number }, ThreadWorktreeRow>(`
    INSERT INTO thread_worktree (project_id, id, thread_slug, path, base, created_at)
    VALUES (@project_id, @id, @slug, @path, @base, @createdAtMs)
    ON CONFLICT (project_id, thread_slug, path) DO UPDATE SET base = COALESCE(excluded.base, thread_worktree.base)
    RETURNING *
  `)
  const registeredCheckoutPathsStmt = db.prepare<[], { path: string }>("SELECT DISTINCT path FROM thread_worktree ORDER BY path")
  const threadWorktreesBySlugStmt = scope.prepare<[string], ThreadWorktreeRow>(
    "SELECT * FROM thread_worktree WHERE project_id = @project_id AND thread_slug = ? ORDER BY created_at, rowid",
  )
  const dropThreadWorktreeStmt = scope.prepare(
    "DELETE FROM thread_worktree WHERE project_id = @project_id AND thread_slug = ? AND (id = ? OR path = ?)",
  )
  const delThreadWorktrees = scope.prepare("DELETE FROM thread_worktree WHERE project_id = @project_id AND thread_slug = ?")
  const setHumanTodoStmt = scope.prepare<[string, string, number | null]>(`
    INSERT INTO thread_human_todo (project_id, thread_slug, item_id, done_at) VALUES (@project_id, ?, ?, ?)
    ON CONFLICT (project_id, thread_slug, item_id) DO UPDATE SET done_at = excluded.done_at
  `)
  // COALESCE keeps the instant of the human's own tick: a tick no later than its report is what
  // human-todos.ts reads as the one that report covered.
  const reportHumanTodoStmt = scope.prepare<[string, string, number | null, number | null]>(`
    INSERT INTO thread_human_todo (project_id, thread_slug, item_id, done_at, reported_at) VALUES (@project_id, ?, ?, ?, ?)
    ON CONFLICT (project_id, thread_slug, item_id) DO UPDATE SET
      done_at = CASE WHEN excluded.done_at IS NULL THEN NULL ELSE COALESCE(thread_human_todo.done_at, excluded.done_at) END,
      reported_at = excluded.reported_at
  `)
  const humanTodoTicksStmt = scope.prepare<[], ThreadHumanTodoRow>(
    "SELECT thread_slug, item_id, done_at, reported_at FROM thread_human_todo WHERE project_id = @project_id ORDER BY thread_slug, item_id",
  )
  const delHumanTodos = scope.prepare("DELETE FROM thread_human_todo WHERE project_id = @project_id AND thread_slug = ?")
  const putHumanStepsStmt = scope.prepare<[string, number, string]>(`
    INSERT INTO thread_human_steps (project_id, thread_slug, at, steps) VALUES (@project_id, ?, ?, ?)
    ON CONFLICT (project_id, thread_slug) DO UPDATE SET at = excluded.at, steps = excluded.steps
  `)
  const humanStepsStmt = scope.prepare<[], { thread_slug: string; at: number; steps: string }>(
    "SELECT thread_slug, at, steps FROM thread_human_steps WHERE project_id = @project_id",
  )
  const delHumanSteps = scope.prepare("DELETE FROM thread_human_steps WHERE project_id = @project_id AND thread_slug = ?")
  const saveSignOffStmt = scope.prepare<[string, string, number, string, string], { rev: number }>(`
    INSERT INTO thread_sign_off (project_id, thread_slug, rev, at, note, text)
    VALUES (@project_id, ?, 1 + COALESCE((SELECT MAX(rev) FROM thread_sign_off WHERE project_id = @project_id AND thread_slug = ?), 0), ?, ?, ?)
    RETURNING rev
  `)
  const signOffVersionStmt = scope.prepare<[string, number], SignOffVersionRow>(
    "SELECT thread_slug, rev, at, note, text FROM thread_sign_off WHERE project_id = @project_id AND thread_slug = ? AND rev = ?",
  )
  const newestSignOffStmt = scope.prepare<[string], SignOffVersionRow>(
    "SELECT thread_slug, rev, at, note, text FROM thread_sign_off WHERE project_id = @project_id AND thread_slug = ? ORDER BY rev DESC LIMIT 1",
  )
  const newestSignOffsStmt = scope.prepare<[], SignOffVersionRow>(`
    SELECT s.thread_slug, s.rev, s.at, s.note, s.text FROM thread_sign_off s
    JOIN (SELECT thread_slug, MAX(rev) AS rev FROM thread_sign_off WHERE project_id = @project_id GROUP BY thread_slug) n
      ON n.thread_slug = s.thread_slug AND n.rev = s.rev
    WHERE s.project_id = @project_id
  `)
  const copySignOffsStmt = scope.prepare<[string, string, number]>(`
    INSERT OR IGNORE INTO thread_sign_off (project_id, thread_slug, rev, at, note, text)
    SELECT project_id, ?, rev, at, note, text FROM thread_sign_off WHERE project_id = @project_id AND thread_slug = ? AND at <= ?
  `)
  const delSignOffs = scope.prepare("DELETE FROM thread_sign_off WHERE project_id = @project_id AND thread_slug = ?")
  const insertHumanInteractionStmt = scope.prepare<{ id: string; slug: string; kind: ThreadHumanInteractionKind; at: string }, ThreadHumanInteractionRow>(`
    INSERT INTO thread_human_interaction (project_id, id, thread_slug, kind, at)
    VALUES (@project_id, @id, @slug, @kind, @at)
    RETURNING id, thread_slug, kind, at
  `)
  const listHumanInteractionsStmt = scope.prepare<[string], ThreadHumanInteractionRow>(
    "SELECT id, thread_slug, kind, at FROM thread_human_interaction WHERE project_id = @project_id AND thread_slug = ? ORDER BY at, rowid",
  )
  const delHumanInteractions = scope.prepare("DELETE FROM thread_human_interaction WHERE project_id = @project_id AND thread_slug = ?")
  const armThreadWatchStmt = scope.prepare(`
    INSERT INTO thread_watch (project_id, id, thread_slug, kind, target, state, created_at, expires_at, settled_at)
    VALUES (@project_id, @id, @slug, @kind, @target, 'armed', @createdAtMs, @expiresAtMs, NULL)
  `)
  const armedThreadWatchStmt = scope.prepare<[string, string, string], ThreadWatchRow>(
    "SELECT * FROM thread_watch WHERE project_id = @project_id AND thread_slug = ? AND kind = ? AND target = ? AND state = 'armed'",
  )
  const threadWatchesBySlugStmt = scope.prepare<[string], ThreadWatchRow>(
    "SELECT * FROM thread_watch WHERE project_id = @project_id AND thread_slug = ? ORDER BY created_at, id",
  )
  const armedThreadWatchesBySlugStmt = scope.prepare<[string], ThreadWatchRow>(
    "SELECT * FROM thread_watch WHERE project_id = @project_id AND thread_slug = ? AND state = 'armed' ORDER BY created_at, id",
  )
  const threadWatchByIdStmt = scope.prepare<[string], ThreadWatchRow>("SELECT * FROM thread_watch WHERE project_id = @project_id AND id = ?")
  const armedThreadWatchesStmt = scope.prepare<[], ThreadWatchRow>(
    "SELECT * FROM thread_watch WHERE project_id = @project_id AND state = 'armed' ORDER BY created_at, id",
  )
  const expiredThreadWatchesStmt = scope.prepare<[number], ThreadWatchRow>(
    "SELECT * FROM thread_watch WHERE project_id = @project_id AND state = 'armed' AND expires_at <= ? ORDER BY expires_at, id",
  )
  const dropThreadWatchStmt = scope.prepare(`
    UPDATE thread_watch SET state = 'dropped', settled_at = ?
    WHERE project_id = @project_id AND id = ? AND thread_slug = ? AND state = 'armed'
  `)
  const settleThreadWatchStmt = scope.prepare(`
    UPDATE thread_watch SET state = ?, settled_at = ?
    WHERE project_id = @project_id AND id = ? AND state = 'armed'
  `)
  const delThreadWatches = scope.prepare("DELETE FROM thread_watch WHERE project_id = @project_id AND thread_slug = ?")
  const askThreadQuestionStmt = scope.prepare(`
    INSERT INTO thread_question (project_id, id, thread_slug, spec, state, answer, delivered, handle, asked_at, settled_at)
    VALUES (@project_id, @id, @slug, @spec, 'open', NULL, 0, @handle, @askedAtMs, NULL)
  `)
  const growThreadQuestionSpecStmt = scope.prepare(
    "UPDATE thread_question SET spec = ? WHERE project_id = @project_id AND id = ? AND thread_slug = ? AND state = 'open'",
  )
  // TIEBREAK ON ROWID, NOT ID. Every question of one `ask` call shares its `asked_at` — the router stamps
  // one `now` for the batch — and `qst_…` is random, so ordering by id read a batch back SHUFFLED: the
  // worker's own first/second was lost, on the card stack and in the `activity` readout alike. rowid is
  // insertion order, which is the order the worker wrote them (2026-08-28).
  const threadQuestionsBySlugStmt = scope.prepare<[string], ThreadQuestionRow>(
    "SELECT * FROM thread_question WHERE project_id = @project_id AND thread_slug = ? ORDER BY asked_at, rowid",
  )
  const openThreadQuestionsBySlugStmt = scope.prepare<[string], ThreadQuestionRow>(
    "SELECT * FROM thread_question WHERE project_id = @project_id AND thread_slug = ? AND state = 'open' ORDER BY asked_at, rowid",
  )
  const threadQuestionByIdStmt = scope.prepare<[string], ThreadQuestionRow>("SELECT * FROM thread_question WHERE project_id = @project_id AND id = ?")
  const openThreadQuestionsStmt = scope.prepare<[], ThreadQuestionRow>(
    "SELECT * FROM thread_question WHERE project_id = @project_id AND state = 'open' ORDER BY asked_at, rowid",
  )
  // The board's batched read. UNFILTERED by state, unlike the statement directly above: the board takes
  // both halves off one list — the open questions the card asks, and the just-answered ones still on
  // their way to the worker — so this is the whole-project twin of `threadQuestionsBySlugStmt`, right
  // down to the rowid tiebreak that keeps one ask's questions in the order the worker wrote them.
  const allThreadQuestionsStmt = scope.prepare<[], ThreadQuestionRow>(
    "SELECT * FROM thread_question WHERE project_id = @project_id ORDER BY asked_at, rowid",
  )
  const answerThreadQuestionStmt = scope.prepare(`
    UPDATE thread_question SET state = 'answered', answer = ?, settled_at = ?, spec = COALESCE(?, spec)
    WHERE project_id = @project_id AND id = ? AND state IN ('open', ?)
  `)
  // Settled but not yet told to the worker. ANSWERED and DISMISSED, never WITHDRAWN: a withdrawal is the
  // worker's own act, so telling it about one would be reading its own move back to it.
  //
  // ASKED order, not settled order — the same trap as the rowid tiebreak above, one statement over. The
  // delivery composes the Answers card the human reads back, and the question cards rendered in asked
  // order; answering a card stamps ONE `settled_at` for the whole batch (router.answerQuestions) and
  // `qst_…` is random, so `ORDER BY settled_at, id` read a batch back SHUFFLED against the questions —
  // and against the board's in-flight copy of the same card, which composes from the asked-ordered
  // listThreadQuestions (2026-09-02).
  const undeliveredSettlementsStmt = scope.prepare<[], ThreadQuestionRow>(
    "SELECT * FROM thread_question WHERE project_id = @project_id AND state IN ('answered', 'dismissed') AND delivered = 0 ORDER BY asked_at, rowid",
  )
  const markSettlementDeliveredStmt = scope.prepare(
    "UPDATE thread_question SET delivered = 1 WHERE project_id = @project_id AND id = ? AND delivered = 0",
  )
  const assignSettlementDeliveryStmt = scope.prepare(
    "UPDATE thread_question SET delivery_id = ? WHERE project_id = @project_id AND id = ? AND delivered = 0",
  )
  const markSettlementsDeliveredByStmt = scope.prepare(
    "UPDATE thread_question SET delivered = 1 WHERE project_id = @project_id AND delivery_id = ? AND delivered = 0",
  )
  const withdrawThreadQuestionStmt = scope.prepare(`
    UPDATE thread_question SET state = 'withdrawn', settled_at = ?
    WHERE project_id = @project_id AND id = ? AND thread_slug = ? AND state = 'open'
  `)
  const dismissThreadQuestionStmt = scope.prepare(`
    UPDATE thread_question SET state = 'dismissed', settled_at = ?
    WHERE project_id = @project_id AND id = ? AND state = 'open'
  `)
  const reopenAnsweredStmt = scope.prepare(`
    UPDATE thread_question SET state = 'open', answer = NULL, settled_at = NULL, delivered = 0, delivery_id = NULL
    WHERE project_id = @project_id AND id = ? AND thread_slug = ? AND state = 'answered'
  `)
  const undeliverDismissalStmt = scope.prepare(`
    UPDATE thread_question SET delivered = 0, delivery_id = NULL
    WHERE project_id = @project_id AND id = ? AND thread_slug = ? AND state = 'dismissed'
  `)
  const delThreadQuestions = scope.prepare("DELETE FROM thread_question WHERE project_id = @project_id AND thread_slug = ?")
  const delThreadDone = scope.prepare("DELETE FROM thread_done WHERE project_id = @project_id AND thread_slug = ?")
  const delSubAgentSteers = scope.prepare("DELETE FROM subagent_steer WHERE project_id = @project_id AND thread_slug = ?")
  const markThreadDoneStmt = scope.prepare(`
    INSERT INTO thread_done (project_id, thread_slug, body, done_at, archive_at_rest) VALUES (@project_id, ?, ?, ?, ?)
    ON CONFLICT(project_id, thread_slug) DO UPDATE SET body = excluded.body, done_at = excluded.done_at, archive_at_rest = excluded.archive_at_rest
  `)
  const getThreadDoneStmt = scope.prepare("SELECT body, done_at, archive_at_rest FROM thread_done WHERE project_id = @project_id AND thread_slug = ?")
  const pendingDoneArchivesStmt = scope.prepare<[], { thread_slug: string }>(
    "SELECT thread_slug FROM thread_done WHERE project_id = @project_id AND archive_at_rest = 1",
  )
  const settleDoneArchiveStmt = scope.prepare(
    "UPDATE thread_done SET archive_at_rest = 0 WHERE project_id = @project_id AND thread_slug = ? AND archive_at_rest = 1",
  )
  // The board's batched read. No ORDER BY to match: the table's primary key is (project_id,
  // thread_slug), so a slug selects at most one row and there is nothing for an order to decide.
  const wakeDueAtStmt = scope.prepare<[string], { at: number | null }>(`
    SELECT MAX(next_attempt_at) AS at FROM wake_delivery
    WHERE project_id = @project_id AND thread_slug = ? AND ((state = 'pending' AND attempts = 0) OR (state = 'leased' AND attempts = 1))
  `)
  const allThreadDoneStmt = scope.prepare<[], { thread_slug: string; body: string; done_at: number }>(
    "SELECT thread_slug, body, done_at FROM thread_done WHERE project_id = @project_id",
  )
  const clearThreadDoneStmt = scope.prepare("DELETE FROM thread_done WHERE project_id = @project_id AND thread_slug = ?")
  const recordSubAgentSteerStmt = scope.prepare(`
    INSERT OR IGNORE INTO subagent_steer (
      project_id, thread_slug, subagent_id, delivery_id, message, sent_at
    ) VALUES (@project_id, @slug, @subAgentId, @deliveryId, @message, @sentAtMs)
  `)
  const delThreadSteers = scope.prepare("DELETE FROM thread_steer WHERE project_id = @project_id AND thread_slug = ?")
  const delInbox = scope.prepare("DELETE FROM thread_inbox WHERE project_id = @project_id AND thread_slug = ?")
  // A forgotten thread's TAKEOVER LINK goes with it (SessionRow.continued_from_slug): a slug is reused, and a
  // link left behind would name the next thread to take the slug as the one that was continued.
  const clearContinuedFromStmt = scope.prepare("UPDATE session SET continued_from_slug = NULL, continued_at = NULL WHERE project_id = @project_id AND continued_from_slug = ?")
  const recordThreadSteerStmt = scope.prepare(`
    INSERT INTO thread_steer (project_id, thread_slug, to_project, to_slug, sent_at, replied_at)
    VALUES (@project_id, @slug, @toProject, @toSlug, @sentAtMs, NULL)
    ON CONFLICT (project_id, thread_slug, to_project, to_slug) DO UPDATE SET sent_at = excluded.sent_at, replied_at = NULL
  `)
  const recordThreadSteerReplyStmt = scope.prepare(`
    UPDATE thread_steer SET replied_at = @atMs
    WHERE project_id = @project_id AND thread_slug = @slug AND to_project = @fromProject AND to_slug = @fromSlug
      AND sent_at <= @atMs AND (replied_at IS NULL OR replied_at < sent_at)
  `)
  const threadSteersStmt = scope.prepare<[string], ThreadSteerRow>(
    "SELECT thread_slug, to_project, to_slug, sent_at, replied_at FROM thread_steer WHERE project_id = @project_id AND thread_slug = ? ORDER BY sent_at, rowid",
  )
  const allThreadSteersStmt = scope.prepare<[], ThreadSteerRow>(
    "SELECT thread_slug, to_project, to_slug, sent_at, replied_at FROM thread_steer WHERE project_id = @project_id ORDER BY sent_at, rowid",
  )
  // QUESTIONS BETWEEN THREADS (ThreadAskRow). A row belongs to the project of the thread ASKED; the asker's
  // reads and its takeover go by `from_project`, which is this project's id seen from the other end.
  const openThreadAskStmt = scope.prepare(`
    INSERT INTO thread_ask (id, project_id, thread_slug, from_project, from_slug, from_title, to_title, question, asked_at, held_since)
    VALUES (@id, @project_id, @slug, @fromProject, @fromSlug, @fromTitle, @toTitle, @question, @askedAtMs, @askedAtMs)
  `)
  const getThreadAskStmt = scope.prepare<[string], ThreadAskRow>("SELECT * FROM thread_ask WHERE (project_id = @project_id OR from_project = @project_id) AND id = ?")
  const owedAsksStmt = scope.prepare<[string], ThreadAskRow>("SELECT * FROM thread_ask WHERE project_id = @project_id AND state = 'open' AND thread_slug = ? ORDER BY asked_at, rowid")
  const allOwedAsksStmt = scope.prepare<[], ThreadAskRow>("SELECT * FROM thread_ask WHERE project_id = @project_id AND state = 'open' ORDER BY asked_at, rowid")
  const asksOutStmt = scope.prepare<[string], ThreadAskRow>("SELECT * FROM thread_ask WHERE from_project = @project_id AND state = 'open' AND from_slug = ? ORDER BY asked_at, rowid")
  const settledAsksOutStmt = scope.prepare<[string], ThreadAskRow>("SELECT * FROM thread_ask WHERE from_project = @project_id AND state != 'open' AND from_slug = ? ORDER BY settled_at, rowid")
  const allAsksOutStmt = scope.prepare<[], ThreadAskRow>("SELECT * FROM thread_ask WHERE from_project = @project_id AND state = 'open' ORDER BY asked_at, rowid")
  const settleThreadAskStmt = scope.prepare("UPDATE thread_ask SET state = ?, settled_at = ? WHERE (project_id = @project_id OR from_project = @project_id) AND id = ? AND state = 'open'")
  const deferThreadAskStmt = scope.prepare("UPDATE thread_ask SET deferred_at = ? WHERE project_id = @project_id AND id = ? AND state = 'open'")
  const noteAskReminderStmt = scope.prepare("UPDATE thread_ask SET reminders = reminders + 1, reminded_rest = @restMs WHERE project_id = @project_id AND id = @id AND state = 'open' AND reminded_rest IS NOT @restMs")
  const deliverThreadAskStmt = scope.prepare("UPDATE thread_ask SET delivered_at = ? WHERE (project_id = @project_id OR from_project = @project_id) AND id = ?")
  // A takeover stamps what it moves as held from NOW: a question older than its thread's row reads as that
  // thread being gone (thread-asks.ts threadAskEnd), and the thread taking over can be the younger one.
  const moveOwedAskStmt = scope.prepare("UPDATE thread_ask SET thread_slug = ?, held_since = ?, reminders = 0, reminded_rest = NULL, deferred_at = NULL WHERE project_id = @project_id AND id = ? AND state = 'open'")
  const moveAskOutStmt = scope.prepare("UPDATE thread_ask SET from_slug = ?, held_since = ? WHERE from_project = @project_id AND id = ? AND state = 'open'")
  // A forgotten thread's OPEN questions stay for the scheduler, which tells whoever is waiting before it
  // settles them (evalAskSettlements); only the settled ones go with the row. The slug can be taken again
  // meanwhile, so the scheduler reads a question older than its thread's row as that thread being gone.
  const delSettledAsks = scope.prepare("DELETE FROM thread_ask WHERE project_id = @project_id AND thread_slug = ? AND state != 'open'")
  const listSubAgentSteersStmt = scope.prepare<[string, string], SubAgentSteerRow>(`
    SELECT thread_slug, subagent_id, delivery_id, message, sent_at
    FROM subagent_steer
    WHERE project_id = @project_id AND thread_slug = ? AND subagent_id = ?
    ORDER BY sent_at, rowid
  `)
  // Only a PROMPTLESS snooze expires here. One that carries a prompt still owes the thread a bump, and
  // the scheduler — not the board — clears it once that wake reaches a terminal state. Erasing it on
  // elapse (the board refreshes far more often than the waker ticks) would drop the follow-up entirely.
  const clearExpiredSnoozesStmt = scope.prepare(`
    UPDATE session SET snoozed_until = NULL
    WHERE project_id = @project_id AND snoozed_until IS NOT NULL AND snoozed_until <= ? AND snooze_prompt IS NULL
  `)
  // Both human-title writers LOCK as they write: the text, the "not a guess" flag, and the lock move in
  // one statement, so no concurrent tail tick can land a backend auto-title between them.
  const titleStmt = scope.prepare("UPDATE session SET title = ?, title_auto = 0, title_locked = 1, title_agent = 0 WHERE project_id = @project_id AND slug = ?")
  const titleCasStmt = scope.prepare(
    "UPDATE session SET title = ?, title_auto = 0, title_locked = 1, title_agent = 0 WHERE project_id = @project_id AND slug = ? AND session_id = ? AND title IS ? AND title_auto = ?",
  )
  // Gated on the LOCK, not on title_auto: a caller-supplied dispatch title (`Investigate acme/app#391`,
  // a parent agent's guess) is unlocked, so the worker's own title supersedes it. title_auto is left
  // alone — the row's DISPLAY provenance is unchanged by which machine produced the current text.
  // `title_agent` IS moved, because it describes the text this statement is writing: the worker's own
  // name. It is what lets the display trust a persisted codex title once the live telemetry is gone.
  const autoTitleCasStmt = scope.prepare(`
    UPDATE session SET title = ?, title_agent = 1
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND agent_session_id IS ?
      AND runtime_generation = ? AND title_locked = 0
  `)
  // The WORKER's own considered name for its thread, from `frizzctl title`. Writes exactly what the
  // auto-title CAS writes — the text plus `title_agent = 1`, gated on the LOCK so a human rename always
  // outranks it — but keyed on the SLUG alone. The caller is the live worker's own MCP server, which
  // knows the slug frizz stamped into its env and nothing about the session id underneath it; that env
  // survives every resume, while the session id does not.
  const agentTitleStmt = scope.prepare(`
    UPDATE session SET title = ?, title_agent = 1
    WHERE project_id = @project_id AND slug = ? AND title_locked = 0
  `)
  const delSession = scope.prepare("DELETE FROM session WHERE project_id = @project_id AND slug = ?")
  const putRetiredOp = scope.prepare("INSERT OR IGNORE INTO retired_op (project_id, slug, session_id, op_id, retired_at) VALUES (@project_id, ?, ?, ?, ?)")
  const getRetiredOps = scope.prepare<[string, string], { op_id: string }>("SELECT op_id FROM retired_op WHERE project_id = @project_id AND slug = ? AND session_id = ?")
  const delRetiredOps = scope.prepare("DELETE FROM retired_op WHERE project_id = @project_id AND slug = ?")
  const delRetiredOp = scope.prepare("DELETE FROM retired_op WHERE project_id = @project_id AND slug = ? AND session_id = ? AND op_id = ?")
  const putTomb = scope.prepare("INSERT OR IGNORE INTO tombstone (project_id, transcript_id, slug, forgotten_at) VALUES (@project_id, ?, ?, ?)")
  const allTombs = scope.prepare<[], { transcript_id: string }>("SELECT transcript_id FROM tombstone WHERE project_id = @project_id")
  // Storage is constructed before the disabled app-server bridge, so this table may appear later in
  // the process. Resolve it lazily inside the same registry transaction. Detaching first makes a
  // matching native binding non-actionable even if the post-commit process cleanup is interrupted.
  const detachCodexBinding = (threadSlug: string, sessionId: string, at: string) => {
    const exists = db.prepare<[], { present: number }>(`
      SELECT 1 AS present FROM sqlite_master
      WHERE type = 'table' AND name = 'codex_app_server_session'
    `).get()
    if (!exists) return
    scope.prepare(`
      UPDATE codex_app_server_session
      SET state = 'detached', current_turn_id = NULL, updated_at = ?
      WHERE project_id = @project_id AND thread_slug = ? AND frizz_session_id = ?
    `).run(at, threadSlug, sessionId)
  }
  const forgetOwnedRow = (existing: SessionRow): SessionRow => {
    const at = new Date().toISOString()
    interactions.cancelForSession(existing.slug, existing.session_id, "session-deleted")
    detachCodexBinding(existing.slug, existing.session_id, at)
    putTomb.run(existing.session_id, existing.slug, at)
    if (existing.transcript_id) putTomb.run(existing.transcript_id, existing.slug, at)
    if (existing.agent_session_id) putTomb.run(existing.agent_session_id, existing.slug, at)
    const claim = selAdoptionClaim.get(existing.slug)
    if (claim?.state === "finalized" && claim.session_id === existing.session_id) {
      retireAdoptionAttempt(claim)
      delFinalizedAdoptionClaim.run(existing.slug, existing.session_id)
    }
    // Retirements are scoped to a session that no longer exists. Dropping them with the row keeps the
    // table from growing forever across re-dispatches of a busy slug; the (slug, session_id) key means
    // a replacement session could never have read them anyway.
    delRetiredOps.run(existing.slug)
    // Its child threads report to the human from now on, on the record: read off a parent that is merely gone,
    // every question they were refused as children would come alive on the next pass (SessionRow.parent_changes).
    for (const child of childSlugsStmt.all(existing.slug)) changeParent(child.slug, null, at)
    // Same reasoning for the thread's one-off timers: an alarm set for a thread that no longer exists
    // has nothing to wake, and the scheduler would otherwise carry the armed row for up to a year.
    delThreadTimers.run(existing.slug)
    // And its PR watchers, for the same reason: a watcher on a thread that no longer exists has nothing
    // to wake, and the scheduler polls every armed row.
    delPrWatches.run(existing.slug)
    // Its command watches too — and here the cost of leaving one is not a poll but a SHELL COMMAND the
    // server would keep running for a thread nobody can be woken for.
    delCommandWatches.run(existing.slug)
    delBoardWatches.run(existing.slug)
    delThreadStatusWatches.run(existing.slug)
    delThreadWatches.run(existing.slug)
    delThreadLinks.run(existing.slug)
    delThreadAsides.run(existing.slug)
    delThreadWorktrees.run(existing.slug)
    delHumanTodos.run(existing.slug)
    delHumanSteps.run(existing.slug)
    delSignOffs.run(existing.slug)
    delHumanInteractions.run(existing.slug)
    delThreadQuestions.run(existing.slug)
    delThreadDone.run(existing.slug)
    delSubAgentSteers.run(existing.slug)
    delThreadSteers.run(existing.slug)
    delInbox.run(existing.slug)
    delSettledAsks.run(existing.slug)
    clearContinuedFromStmt.run(existing.slug)
    delSession.run(existing.slug)
    return existing
  }

  // One transaction: drop the row and graveyard its transcript id(s), so a rescan mid-delete can never see
  // a half-forgotten state (row gone but transcript un-tombstoned, or vice-versa).
  const forget = db.transaction((slug: string): SessionRow | undefined => {
    const existing = selOne.get(slug)
    return existing ? forgetOwnedRow(existing) : undefined
  })

  const forgetIfCurrent = db.transaction(
    (slug: string, expected: ForgetSessionExpectation): SessionRow | undefined => {
      const existing = selOne.get(slug)
      if (
        !existing ||
        existing.session_id !== expected.sessionId ||
        (existing.runtime_generation ?? 0) !== expected.runtimeGeneration
      ) return undefined
      const claim = selAdoptionClaim.get(slug)
      if (expected.adoptionAttemptToken === null) {
        if (claim) return undefined
      } else if (
        !claim || claim.state !== "finalized" || claim.session_id !== expected.sessionId ||
        claim.attempt_token !== expected.adoptionAttemptToken
      ) {
        return undefined
      }
      return forgetOwnedRow(existing)
    },
  )
  const backendStmt = scope.prepare("UPDATE session SET backend = ? WHERE project_id = @project_id AND slug = ?")
  const agentSessionStmt = scope.prepare("UPDATE session SET agent_session_id = ? WHERE project_id = @project_id AND slug = ?")
  const codexRuntimeStmt = scope.prepare("UPDATE session SET codex_runtime = ? WHERE project_id = @project_id AND slug = ?")
  const claudeRuntimeStmt = scope.prepare("UPDATE session SET claude_runtime = ? WHERE project_id = @project_id AND slug = ?")
  const acpAgentStmt = scope.prepare("UPDATE session SET acp_agent = ? WHERE project_id = @project_id AND slug = ?")
  const workerSurfaceStmt = scope.prepare("UPDATE session SET worker_surface = ? WHERE project_id = @project_id AND slug = ?")
  const accountStmt = scope.prepare("UPDATE session SET account_id = ?, account_name = ? WHERE project_id = @project_id AND slug = ?")
  const signOffFileStmt = scope.prepare("UPDATE session SET sign_off_file = 1 WHERE project_id = @project_id AND slug = ?")
  const signOffRestStmt = scope.prepare("UPDATE session SET sign_off_rest = ? WHERE project_id = @project_id AND slug = ?")
  const parentSlugStmt = scope.prepare("UPDATE session SET parent_slug = ? WHERE project_id = @project_id AND slug = ?")
  const changeParentStmt = scope.prepare(`
    UPDATE session SET
      parent_changes = json_insert(CASE WHEN json_valid(parent_changes) THEN parent_changes ELSE '[]' END, '$[#]', json_object('at', ?, 'from', parent_slug)),
      parent_slug = ?,
      -- What the last parent was told, the next one has not been.
      child_reported_at = NULL,
      child_handoff_at = NULL
    WHERE project_id = @project_id AND slug = ? AND parent_slug IS NOT ?
  `)
  const changeParent = (slug: string, parentSlug: string | null, at: string) => void changeParentStmt.run(at, parentSlug, slug, parentSlug)
  const forkedFromStmt = scope.prepare("UPDATE session SET forked_from_slug = ?, forked_at = ?, fork_cut_at = ? WHERE project_id = @project_id AND slug = ?")
  const childReportedStmt = scope.prepare("UPDATE session SET child_reported_at = ?, child_handoff_at = CASE WHEN ? THEN ? ELSE child_handoff_at END WHERE project_id = @project_id AND slug = ?")
  // ---- A TAKEOVER (router takeoverThread) ----
  const continuedFromStmt = scope.prepare<[string], { slug: string; title: string | null; continued_from_slug: string; continued_at: string | null }>(
    "SELECT slug, title, continued_from_slug, continued_at FROM session WHERE project_id = @project_id AND slug = ? AND continued_from_slug IS NOT NULL",
  )
  const continuedIntoStmt = scope.prepare<[string], { slug: string; title: string | null; continued_at: string | null }>(
    "SELECT slug, title, continued_at FROM session WHERE project_id = @project_id AND continued_from_slug = ? ORDER BY continued_at, slug",
  )
  const sessionTitleStmt = scope.prepare<[string], { title: string | null }>("SELECT title FROM session WHERE project_id = @project_id AND slug = ?")
  // Only what is still LIVE moves: an armed timer or watcher, an open question. A fired, dropped or
  // answered row is the source's history, and stays with the transcript it belongs to.
  const armedTimerIdsStmt = scope.prepare<[string], { id: string }>("SELECT id FROM thread_timer WHERE project_id = @project_id AND thread_slug = ? AND state = 'armed'")
  const moveTimersStmt = scope.prepare("UPDATE thread_timer SET thread_slug = ? WHERE project_id = @project_id AND thread_slug = ? AND state = 'armed'")
  const armedPrWatchIdsStmt = scope.prepare<[string], { id: string }>("SELECT id FROM pr_watch WHERE project_id = @project_id AND thread_slug = ? AND state = 'armed'")
  const movePrWatchesStmt = scope.prepare("UPDATE pr_watch SET thread_slug = ? WHERE project_id = @project_id AND thread_slug = ? AND state = 'armed'")
  const armedCommandWatchIdsStmt = scope.prepare<[string], { id: string }>("SELECT id FROM command_watch WHERE project_id = @project_id AND thread_slug = ? AND state = 'armed'")
  // BOARD AND THREAD WATCHES move too (2026-12-10; a takeover dropped them before). One per board (or one
  // over every board) and one per watched thread is the rule they are registered by, so where the caller
  // already holds one the source's is dropped; and a thread watch on the caller itself is dropped, since no
  // thread watches its own.
  const armedBoardWatchRowsStmt = scope.prepare<[string], BoardWatchRow>("SELECT * FROM board_watch WHERE project_id = @project_id AND thread_slug = ? AND state = 'armed' ORDER BY created_at, id")
  const moveBoardWatchStmt = scope.prepare("UPDATE board_watch SET thread_slug = ? WHERE project_id = @project_id AND id = ? AND state = 'armed'")
  const dropMovedBoardWatchStmt = scope.prepare("UPDATE board_watch SET state = 'dropped', settled_at = ? WHERE project_id = @project_id AND id = ? AND state = 'armed'")
  const armedThreadStatusWatchRowsStmt = scope.prepare<[string], ThreadStatusWatchRow>("SELECT * FROM thread_status_watch WHERE project_id = @project_id AND thread_slug = ? AND state = 'armed' ORDER BY created_at, id")
  const moveThreadStatusWatchStmt = scope.prepare("UPDATE thread_status_watch SET thread_slug = ? WHERE project_id = @project_id AND id = ? AND state = 'armed'")
  const dropMovedThreadStatusWatchStmt = scope.prepare("UPDATE thread_status_watch SET state = 'dropped', settled_at = ? WHERE project_id = @project_id AND id = ? AND state = 'armed'")
  const moveCommandWatchesStmt = scope.prepare("UPDATE command_watch SET thread_slug = ? WHERE project_id = @project_id AND thread_slug = ? AND state = 'armed'")
  // An open question is WITHDRAWN on the source and asked again on the caller, rather than re-keyed. The
  // source's own transcript still carries the fence that asked it, and a withdrawn row is what draws that
  // fence as closed (threadSettledQuestions `closed`), takes no answer (answerThreadQuestion is guarded on
  // `open`), and keeps a refold of the source from registering it again (question-fences handleIndex). The
  // copy keeps the spec and the worker's handle, so the new worker can restate it under the same id.
  // RE-STAMPED to the takeover: a card sits at the rest after the instant it was asked (web questionAnchor),
  // and the new thread's transcript holds nothing that old. Asked "now", it draws at the new worker's next
  // rest, and it stands as the thread's ask until the human next types (question-fences standingQuestions).
  const openQuestionRowsStmt = scope.prepare<[string], { id: string; spec: string; handle: string | null }>(
    "SELECT id, spec, handle FROM thread_question WHERE project_id = @project_id AND thread_slug = ? AND state = 'open' ORDER BY asked_at, id",
  )
  const withdrawMovedQuestionStmt = scope.prepare("UPDATE thread_question SET state = 'withdrawn', settled_at = ?, moved_to = ? WHERE project_id = @project_id AND id = ? AND state = 'open'")
  const questionMovedFromStmt = scope.prepare<[string], { id: string; thread_slug: string }>("SELECT id, thread_slug FROM thread_question WHERE project_id = @project_id AND moved_to = ?")
  // A SETTLEMENT NOT YET DELIVERED: the human answered (or dismissed) while the source was stopped on its
  // limit, so the answer is stored and waits for a worker to hand it to. The scheduler never hands it to an
  // archived thread (evalQuestionAnswers), so on the source it would wait forever. It is COPIED onto the
  // caller, settled as it was and undelivered, and the scheduler delivers the copy there like any other.
  // The source keeps its row, answer and all, for its own history, marked delivered so a reopened source
  // never delivers it a second time: it was delivered, to the thread now doing the work.
  const undeliveredSettlementRowsStmt = scope.prepare<[string], { id: string; spec: string; handle: string | null; carried_handle: string | null; carried_spec: string | null; state: string; answer: string | null; settled_at: number | null }>(
    "SELECT id, spec, handle, carried_handle, carried_spec, state, answer, settled_at FROM thread_question WHERE project_id = @project_id AND thread_slug = ? AND state IN ('answered', 'dismissed') AND delivered = 0 ORDER BY asked_at, rowid",
  )
  const insertCarriedSettlementStmt = scope.prepare(`
    INSERT INTO thread_question (project_id, id, thread_slug, spec, state, answer, delivered, handle, carried_handle, carried_spec, asked_at, settled_at)
    VALUES (@project_id, @id, @slug, @spec, @state, @answer, 0, NULL, @carriedHandle, @carriedSpec, @askedAtMs, @settledAtMs)
  `)
  const markCarriedSettlementStmt = scope.prepare("UPDATE thread_question SET delivered = 1 WHERE project_id = @project_id AND id = ? AND delivered = 0")
  // THE CARRIED COPY SHARES NO NAME WITH THE CALLER'S QUESTIONS. The old thread's ids are its worker's,
  // and the new worker writes its own, so one id can mean two questions; a copy answering to it would be
  // found by the new thread's fences, references and `unask` in place of its own question. So the copy's
  // id is CARRIED_QUESTION_ID_PREFIX (no worker id can begin with it), its handle is null and its spec has
  // no ids in it. The old ids ride in carried_handle / carried_spec, which only the answer wake reads.
  const withoutQuestionIds = (spec: string): string => {
    const strip = (q: Record<string, unknown>): Record<string, unknown> => {
      const { handle: _handle, options, ...rest } = q
      return {
        ...rest,
        ...(Array.isArray(options) ? {
          options: options.map((o: Record<string, unknown>) => Array.isArray(o.followUps) ? { ...o, followUps: o.followUps.map(strip) } : o),
        } : {}),
      }
    }
    try { return JSON.stringify(strip(JSON.parse(spec) as Record<string, unknown>)) } catch { return spec }
  }
  // THE IDS A QUESTION IS NAMED BY ON THE CALLER: in its answer or dismissal wake, and, for a row of the
  // caller's own, in every lookup by name. The root's (a carried row's old id, else its handle) and each id
  // in its tree (the carried spec where there is one), lowercased, as the fence index reads them
  // (question-fences rowNames).
  type NamedRow = { handle: string | null; spec: string; carried_handle?: string | null; carried_spec?: string | null }
  const callerQuestionRowsStmt = scope.prepare<[string], NamedRow>("SELECT handle, spec, carried_handle, carried_spec FROM thread_question WHERE project_id = @project_id AND thread_slug = ?")
  const questionIds = (row: NamedRow): string[] => {
    const root = row.carried_handle ?? row.handle
    const out = root ? [root] : []
    const walk = (q: unknown) => {
      if (!q || typeof q !== "object") return
      const node = q as { handle?: unknown; options?: unknown }
      if (typeof node.handle === "string") out.push(node.handle)
      if (Array.isArray(node.options)) for (const o of node.options) if (o && Array.isArray(o.followUps)) for (const f of o.followUps) walk(f)
    }
    try { walk(JSON.parse(row.carried_spec ?? row.spec)) } catch { /* unreadable: no ids */ }
    return [...new Set(out.map((id) => id.toLowerCase()))]
  }
  // ONE NAME, ONE QUESTION, ON THE CALLER. Everything a takeover brings (each open question asked again,
  // each answer or dismissal still owed) keeps its ids where it can, and takes the first free
  // `<id>-2`, `-3`, … (valid in the worker id grammar, at most 64 characters) where the name is already
  // RESERVED: by any question the caller ever had, in any state, carried ones included, or by anything
  // this same takeover has already placed. One item at a time, its own kept names reserved before its
  // renamed ones are picked, so a rename never lands on a name of the same tree. Run inside the transfer
  // transaction, once: the handoff, the reply and every wake read the map it returns.
  const allocateQuestionIds = (names: readonly string[], reserved: Set<string>): Map<string, string> => {
    const renames = new Map<string, string>()
    const clashing = names.filter((name) => reserved.has(name))
    for (const name of names) if (!reserved.has(name)) reserved.add(name)
    for (const name of clashing) {
      let next = name
      for (let n = 2; reserved.has(next); n++) next = `${name.slice(0, 64 - `-${n}`.length)}-${n}`
      reserved.add(next)
      renames.set(name, next)
    }
    return renames
  }
  const renameQuestionIds = (spec: string, renames: ReadonlyMap<string, string>): string => {
    const walk = (q: Record<string, unknown>): Record<string, unknown> => {
      const handle = typeof q.handle === "string" ? renames.get(q.handle.toLowerCase()) ?? q.handle : q.handle
      const options = Array.isArray(q.options)
        ? q.options.map((o: Record<string, unknown>) => Array.isArray(o.followUps) ? { ...o, followUps: o.followUps.map(walk) } : o)
        : q.options
      return { ...q, ...(handle !== undefined ? { handle } : {}), ...(options !== undefined ? { options } : {}) }
    }
    try { return JSON.stringify(walk(JSON.parse(spec) as Record<string, unknown>)) } catch { return spec }
  }
  /** Put one open question to the human from another thread: withdrawn where it was, asked again on `to`. */
  const moveOpenQuestion = (q: { id: string; spec: string; handle: string | null }, to: string, atMs: number, renames: ReadonlyMap<string, string>): MovedQuestion => {
    const id = `qst_${randomUUID().replace(/-/g, "").slice(0, 12)}`
    withdrawMovedQuestionStmt.run(atMs, id, q.id)
    const name = q.handle ? renames.get(q.handle.toLowerCase()) ?? q.handle : null
    const spec = renames.size ? renameQuestionIds(q.spec, renames) : q.spec
    askThreadQuestionStmt.run({ id, slug: to, spec, handle: name, askedAtMs: atMs })
    return { id, name, was: q.handle, spec }
  }
  // A CHILD'S OPEN QUESTIONS BECOME ITS PARENT'S (2026-12-25; child-threads handUpQuestions says when).
  // A secret stays: its value is served once, to the thread that asked.
  const moveChildQuestionsTxn = db.transaction((child: string, parent: string, atMs: number): MovedQuestion[] => {
    const secret = (spec: string): boolean => {
      try { return (JSON.parse(spec) as { secret?: unknown }).secret === true } catch { return false }
    }
    const open = openQuestionRowsStmt.all(child).filter((q) => !secret(q.spec))
    if (open.length === 0) return []
    const reserved = new Set(callerQuestionRowsStmt.all(parent).flatMap(questionIds))
    return open.map((q) => moveOpenQuestion(q, parent, atMs, allocateQuestionIds(questionIds(q), reserved)))
  })
  const worktreeRowsStmt = scope.prepare<[string], { id: string; path: string }>("SELECT id, path FROM thread_worktree WHERE project_id = @project_id AND thread_slug = ? ORDER BY created_at")
  // OR IGNORE, then the leftovers dropped: a checkout (or a link label) the caller already registered keeps
  // the caller's own row.
  const moveWorktreesStmt = scope.prepare("UPDATE OR IGNORE thread_worktree SET thread_slug = ? WHERE project_id = @project_id AND thread_slug = ?")
  const dropWorktreesStmt = scope.prepare("DELETE FROM thread_worktree WHERE project_id = @project_id AND thread_slug = ?")
  // A saved link moves under its own label, unless the caller already saved one by that label. The same
  // target twice is one link, and the source's copy goes. A DIFFERENT target keeps both: the source's
  // moves under the first free `<label> (2)`, `(3)`, … so neither URL is lost.
  const linkRowsStmt = scope.prepare<[string], { id: string; label: string; target: string }>("SELECT id, label, target FROM thread_link WHERE project_id = @project_id AND thread_slug = ? ORDER BY created_at, id")
  const linkByLabelStmt = scope.prepare<[string, string], { target: string }>("SELECT target FROM thread_link WHERE project_id = @project_id AND thread_slug = ? AND label = ?")
  const moveLinkStmt = scope.prepare("UPDATE thread_link SET thread_slug = ?, label = ? WHERE project_id = @project_id AND id = ?")
  const dropLinkStmt = scope.prepare("DELETE FROM thread_link WHERE project_id = @project_id AND id = ?")
  const childSlugsStmt = scope.prepare<[string], { slug: string }>("SELECT slug FROM session WHERE project_id = @project_id AND parent_slug = ?")
  // The caller is left out of its own move: were it the source's child, the move would make it its own
  // parent. Its own parent is cleared only when the move would close a loop (below); any other stays.
  const moveChildrenStmt = scope.prepare("UPDATE session SET parent_slug = ? WHERE project_id = @project_id AND parent_slug = ? AND slug != ?")
  // The goal is COPIED as a fresh arming (armed now, nothing fired yet) onto a caller with none, then
  // cleared on the source. A caller that already has a goal of its own keeps it.
  const copyGoalStmt = scope.prepare(`
    UPDATE session SET
      recurring_prompt = src.recurring_prompt,
      recurring_on_rest = src.recurring_on_rest,
      recurring_on_schedule = src.recurring_on_schedule,
      recurring_on_compact = src.recurring_on_compact,
      recurring_interval_ms = src.recurring_interval_ms,
      recurring_armed_at = @at,
      recurring_rest_fired_at = NULL,
      recurring_schedule_fired_at = NULL,
      recurring_compact_fired_at = NULL
    FROM (SELECT recurring_prompt, recurring_on_rest, recurring_on_schedule, recurring_on_compact, recurring_interval_ms
          FROM session WHERE project_id = @project_id AND slug = @from) AS src
    WHERE session.project_id = @project_id AND session.slug = @to
  `)
  const clearGoalStmt = scope.prepare(`
    UPDATE session SET recurring_prompt = NULL, recurring_on_rest = 0, recurring_on_schedule = 0, recurring_on_compact = 0,
      recurring_interval_ms = NULL, recurring_armed_at = NULL, recurring_rest_fired_at = NULL,
      recurring_schedule_fired_at = NULL, recurring_compact_fired_at = NULL
    WHERE project_id = @project_id AND slug = ?
  `)
  // The title travels with its provenance, so a worker title stays the worker's to change and a human's
  // stays locked: the new thread is the same work under the same name. Only onto a caller whose own name
  // is still the machine's (takeOverThreadTxn decides).
  const copyTitleStmt = scope.prepare(`
    UPDATE session SET title = src.title, title_auto = src.title_auto, title_locked = src.title_locked, title_agent = src.title_agent
    FROM (SELECT title, title_auto, title_locked, title_agent FROM session WHERE project_id = @project_id AND slug = @from AND title IS NOT NULL) AS src
    WHERE session.project_id = @project_id AND session.slug = @to
  `)
  const movePinStmt = scope.prepare(`
    UPDATE session SET pinned_at = src.pinned_at
    FROM (SELECT pinned_at FROM session WHERE project_id = @project_id AND slug = @from AND pinned_at IS NOT NULL) AS src
    WHERE session.project_id = @project_id AND session.slug = @to
  `)
  const clearPinStmt = scope.prepare("UPDATE session SET pinned_at = NULL WHERE project_id = @project_id AND slug = ?")
  const linkContinuedStmt = scope.prepare("UPDATE session SET continued_from_slug = ?, continued_at = ?, continued_moves = ? WHERE project_id = @project_id AND slug = ?")
  const takeOverThreadTxn = db.transaction((move: { from: string; to: string; atMs: number }): TakeoverMoves => {
    const { from, to, atMs } = move
    const at = new Date(atMs).toISOString()
    // Asked again INSIDE the transaction, so two takeovers racing past the router's own checks cannot both
    // commit: the second finds the first's link and moves nothing.
    if (continuedIntoStmt.all(from).length > 0) throw new Error(`${from} was already taken over`)
    if (continuedFromStmt.get(to)) throw new Error(`${to} already continues another thread`)
    const ids = (rows: { id: string }[]) => rows.map((r) => r.id)
    const timers = ids(armedTimerIdsStmt.all(from))
    moveTimersStmt.run(to, from)
    const prWatches = ids(armedPrWatchIdsStmt.all(from))
    movePrWatchesStmt.run(to, from)
    const commandWatches = ids(armedCommandWatchIdsStmt.all(from))
    moveCommandWatchesStmt.run(to, from)
    const boardKey = (w: BoardWatchRow) => (w.all_boards ? "*" : w.board ?? "")
    const callerBoards = new Set(armedBoardWatchRowsStmt.all(to).map(boardKey))
    const boardWatches: string[] = []
    for (const w of armedBoardWatchRowsStmt.all(from)) {
      if (callerBoards.has(boardKey(w))) {
        dropMovedBoardWatchStmt.run(atMs, w.id)
        continue
      }
      moveBoardWatchStmt.run(to, w.id)
      callerBoards.add(boardKey(w))
      boardWatches.push(w.id)
    }
    const targetKey = (w: ThreadStatusWatchRow) => `${w.target_project ?? ""}/${w.target_slug}`
    const onThisBoard = (w: ThreadStatusWatchRow, slug: string) => (w.target_project === null || w.target_project === projectId) && w.target_slug === slug
    // The caller IS the source's continuation now, so its own watch on the source has nothing left to report.
    const callerRows = armedThreadStatusWatchRowsStmt.all(to).filter((w) => {
      if (!onThisBoard(w, from)) return true
      dropMovedThreadStatusWatchStmt.run(atMs, w.id)
      return false
    })
    const callerTargets = new Set(callerRows.map(targetKey))
    const threadWatches: string[] = []
    for (const w of armedThreadStatusWatchRowsStmt.all(from)) {
      if (onThisBoard(w, to) || callerTargets.has(targetKey(w))) {
        dropMovedThreadStatusWatchStmt.run(atMs, w.id)
        continue
      }
      moveThreadStatusWatchStmt.run(to, w.id)
      callerTargets.add(targetKey(w))
      threadWatches.push(w.id)
    }
    // A question between the two threads has nobody left on the other end of it: they are one thread now.
    const asksOwed: string[] = []
    for (const ask of owedAsksStmt.all(from)) {
      if (ask.from_project === projectId && ask.from_slug === to) {
        settleThreadAskStmt.run("withdrawn", atMs, ask.id)
        continue
      }
      moveOwedAskStmt.run(to, atMs, ask.id)
      asksOwed.push(ask.id)
    }
    const asksOut: string[] = []
    for (const ask of asksOutStmt.all(from)) {
      if (ask.project_id === projectId && ask.thread_slug === to) {
        settleThreadAskStmt.run("withdrawn", atMs, ask.id)
        continue
      }
      moveAskOutStmt.run(to, atMs, ask.id)
      asksOut.push(ask.id)
    }
    // Every name the caller already answers to, then each item placed (allocateQuestionIds): the open
    // questions first, since the new worker will name those, then the settlements still owed.
    const reserved = new Set(callerQuestionRowsStmt.all(to).flatMap(questionIds))
    const renamedQuestions: QuestionRename[] = []
    const placed = (row: NamedRow, state: QuestionRename["state"]) => {
      const renames = allocateQuestionIds(questionIds(row), reserved)
      for (const [from, to] of renames) renamedQuestions.push({ from, to, state })
      return renames
    }
    const renamed = (name: string | null | undefined, renames: ReadonlyMap<string, string>) => name ? renames.get(name.toLowerCase()) ?? name : null
    const questions = openQuestionRowsStmt.all(from).map((q) => {
      const { id, name } = moveOpenQuestion(q, to, atMs, placed(q, "open"))
      return { id, name }
    })
    const answers = undeliveredSettlementRowsStmt.all(from).map((q) => {
      const id = `${CARRIED_QUESTION_ID_PREFIX}${randomUUID().replace(/-/g, "").slice(0, 12)}`
      // A settlement already carried here from an earlier takeover keeps the ids it was carried with.
      const renames = placed(q, q.state === "dismissed" ? "dismissed" : "answered")
      const spec = q.carried_spec ?? q.spec
      insertCarriedSettlementStmt.run({
        id, slug: to, spec: withoutQuestionIds(q.spec), state: q.state, answer: q.answer,
        carriedHandle: renamed(q.carried_handle ?? q.handle, renames), carriedSpec: renames.size ? renameQuestionIds(spec, renames) : spec,
        // Settled, as far as the new thread can tell, when it got it: its answer-in-flight card and the
        // sign-off guard compare a settlement against the thread's own last human message, which on the
        // thread that took over is always later than the old answer (board.ts answersInFlight).
        askedAtMs: atMs, settledAtMs: atMs,
      })
      markCarriedSettlementStmt.run(q.id)
      return id
    })
    const worktrees = worktreeRowsStmt.all(from)
    moveWorktreesStmt.run(to, from)
    dropWorktreesStmt.run(from)
    const links: string[] = []
    const relabeledLinks: { id: string; label: string }[] = []
    for (const link of linkRowsStmt.all(from)) {
      const taken = linkByLabelStmt.get(to, link.label)
      if (taken?.target === link.target) {
        dropLinkStmt.run(link.id)
        continue
      }
      let label = link.label
      for (let n = 2; taken && linkByLabelStmt.get(to, label); n++) label = `${link.label} (${n})`
      moveLinkStmt.run(to, label, link.id)
      links.push(link.id)
      if (label !== link.label) relabeledLinks.push({ id: link.id, label })
    }
    const children = childSlugsStmt.all(from).map((r) => r.slug).filter((slug) => slug !== to)
    // NO PARENT CYCLE. The source's children now report to the caller, so if the caller's own chain of
    // parents runs through the source or one of those children, the move closes a loop and a handoff
    // would go round it for ever: the caller as the source's child (its parent becomes itself), or as a
    // grandchild after an earlier takeover gave it a parent among them. The caller's OWN parent link is
    // the one cut, so it reports to the human from now on. The alternative, leaving that child under the
    // archived source, would send its report to a thread nothing reads.
    const moving = new Set([from, ...children])
    const seen = new Set([to])
    let closesLoop = false
    for (let up = selOne.get(to)?.parent_slug; up && !seen.has(up); up = selOne.get(up)?.parent_slug) {
      if (moving.has(up)) { closesLoop = true; break }
      seen.add(up)
    }
    moveChildrenStmt.run(to, from, to)
    const leftParent = closesLoop ? selOne.get(to)?.parent_slug ?? undefined : undefined
    if (closesLoop) changeParent(to, null, at)
    const source = selOne.get(from)
    const target = selOne.get(to)
    const sourceGoal = !!source?.recurring_prompt
    const goalKept = sourceGoal && !!target?.recurring_prompt
    const goal = sourceGoal && !goalKept
    if (goal) {
      copyGoalStmt.run({ from, to, at })
      clearGoalStmt.run(from)
    }
    // THE CALLER'S OWN NAME STAYS WHEN THE HUMAN GAVE IT ONE (2026-12-14). The title move is for a fresh
    // thread started from the prompt box to continue the old one, whose name is still the prompt's chop or
    // its worker's first guess. A long-lived thread taking another over keeps its name: a human-set title
    // (sessionTitleLocked: a rename, native /rename, an adopted heading), or any title on a thread the
    // human pinned, which they find on the board by that name. Copying over the first renamed a pinned
    // thread to the watcher it took over, under a lock its worker could not lift.
    const sourceTitle = !!source?.title
    const titleKept = sourceTitle && !!target?.title && (sessionTitleLocked(target) || !!target.pinned_at)
    const title = sourceTitle && !titleKept
    if (title) copyTitleStmt.run({ from, to })
    const pinned = !!source?.pinned_at
    if (pinned) {
      movePinStmt.run({ from, to })
      clearPinStmt.run(from)
    }
    const moves: TakeoverMoves = { timers, prWatches, commandWatches, boardWatches, threadWatches, asksOwed, asksOut, questions, renamedQuestions, answers, worktrees, links, relabeledLinks, children, ...(leftParent ? { leftParent } : {}), goal, goalKept, title, titleKept, pinned }
    const committed: CommittedTakeover = { ...moves, ...(source ? { source: { slug: from, sessionId: source.session_id } } : {}) }
    linkContinuedStmt.run(from, at, JSON.stringify(committed), to)
    return moves
  })
  // Stamps profile_set_at alongside model/effort: the OPERATOR's set-time. Both backends' setThreadProfile
  // paths write through here, and the stamp is what marks the pair as CHOSEN rather than observed — the
  // board reads it to keep the composer selector on the pick (resolveSessionProfile), and the observed
  // write-back reads it to stay off a row the operator has claimed (observedProfileIfCurrentStmt, which
  // carries the account of what happened when it did not). Sibling of permissionModeStmt.
  const profileStmt = scope.prepare("UPDATE session SET model = ?, effort = ?, profile_set_at = ? WHERE project_id = @project_id AND slug = ?")
  // Stamps permission_set_at alongside the mode: this is the OPERATOR's set-time, which the board uses
  // to outrank an older observed telemetry reading (see resolveSessionPermission). The tailer's
  // observed write-back uses observedPermissionIfCurrentStmt and deliberately does NOT touch it.
  const permissionModeStmt = scope.prepare("UPDATE session SET permission_mode = ?, permission_set_at = ? WHERE project_id = @project_id AND slug = ?")
  const permissionPendingStmt = scope.prepare("UPDATE session SET permission_pending = ? WHERE project_id = @project_id AND slug = ?")
  const beginRuntimeControlStmt = scope.prepare(`
    UPDATE session
    SET runtime_control = ?, runtime_control_revision = runtime_control_revision + 1
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND agent_session_id IS ? AND runtime_generation = ?
      AND runtime_control IS NULL AND permission_pending IS NULL
      AND profile_pending_model IS NULL AND profile_pending_effort IS NULL
  `)
  const releaseRuntimeControlStmt = scope.prepare(`
    UPDATE session SET runtime_control = NULL
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND runtime_generation = ?
      AND runtime_control = ? AND runtime_control_revision = ?
  `)
  const profileTargetIfCurrentStmt = scope.prepare(`
    UPDATE session
    SET model = ?, effort = ?, profile_revision = profile_revision + 1, control_error = NULL
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND agent_session_id IS ? AND runtime_generation = ?
      AND runtime_control IS NULL AND permission_pending IS NULL
      AND profile_pending_model IS NULL AND profile_pending_effort IS NULL
  `)
  const armProfileChangeStmt = scope.prepare(`
    UPDATE session
    SET profile_pending_model = ?, profile_pending_effort = ?,
        profile_revision = profile_revision + 1,
        profile_handoff = ?,
        runtime_control = 'profile', runtime_control_revision = runtime_control_revision + 1,
        control_error = NULL
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND agent_session_id IS ? AND runtime_generation = ?
      AND runtime_control IS NULL AND permission_pending IS NULL
      AND profile_pending_model IS NULL AND profile_pending_effort IS NULL
  `)
  const checkpointProfileChangeStmt = scope.prepare(`
    UPDATE session SET profile_handoff = ?, control_error = NULL
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND agent_session_id IS ? AND runtime_generation = ?
      AND profile_revision = ? AND runtime_control = 'profile' AND runtime_control_revision = ?
      AND profile_pending_model = ? AND profile_pending_effort = ? AND profile_handoff IS ?
  `)
  const commitProfileChangeStmt = scope.prepare(`
    UPDATE session
    SET model = ?, effort = ?, profile_pending_model = NULL, profile_pending_effort = NULL,
        profile_handoff = NULL, runtime_control = NULL, control_error = NULL
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND agent_session_id IS ? AND runtime_generation = ?
      AND profile_revision = ? AND runtime_control = 'profile' AND runtime_control_revision = ?
      AND profile_pending_model = ? AND profile_pending_effort = ? AND profile_handoff IS ?
  `)
  const restoreProfileChangeStmt = scope.prepare(`
    UPDATE session
    SET model = ?, effort = ?, profile_pending_model = NULL, profile_pending_effort = NULL,
        profile_handoff = NULL, runtime_control = NULL, control_error = ?
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND agent_session_id IS ? AND runtime_generation = ?
      AND profile_revision = ? AND runtime_control = 'profile' AND runtime_control_revision = ?
      AND profile_pending_model = ? AND profile_pending_effort = ? AND profile_handoff IS ?
  `)
  const blockProfileChangeStmt = scope.prepare(`
    UPDATE session SET control_error = ?
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND agent_session_id IS ? AND runtime_generation = ?
      AND profile_revision = ? AND runtime_control = 'profile' AND runtime_control_revision = ?
      AND profile_pending_model = ? AND profile_pending_effort = ? AND profile_handoff IS ?
  `)
  const failProfileChangeStmt = scope.prepare(`
    UPDATE session
    SET profile_pending_model = NULL, profile_pending_effort = NULL,
        profile_handoff = NULL, runtime_control = NULL, control_error = ?
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND agent_session_id IS ? AND runtime_generation = ?
      AND profile_revision = ? AND runtime_control = 'profile' AND runtime_control_revision = ?
      AND profile_pending_model = ? AND profile_pending_effort = ? AND profile_handoff IS ?
  `)
  // ON A CLAUDE ROW THE WRITE-BACK ONLY EVER FILLS IN A PROFILE NOBODY CHOSE — it must never overwrite
  // one the operator did choose, which is what the `profile_set_at IS NULL OR backend = 'codex'` clause
  // fences. (`backend = 'codex'` is false for a NULL backend, so a migrated row is treated as claude —
  // the same `row.backend ?? "claude"` convention every other reader uses.)
  //
  // THE ASYMMETRY IS THE WHOLE POINT, and it is about WHEN each backend can honour a pick. Codex takes
  // model/effort per turn, so the very next turn runs on the new pair and the turn_context it writes is
  // a true reading of the operator's choice having landed — observed authority is meaningful there, and
  // the convergence it buys is deliberate (see resolveSessionProfile's tests). Claude fixes them at FORK
  // time: the SDK takes them at query start, so setThreadProfile persists the intent and a live daemon
  // goes on running what it was forked with (router.ts, and the bridge's `held ?? attach`). Every record
  // that daemon writes carries the OLD model and is therefore a reading of a session that STRUCTURALLY
  // cannot have honoured the pick — converging on it overwrites an instruction with a stale fact.
  //
  // Which is what it did, silently, until 2026-09-03: `opus` set on a live thread at 22:36:28 was back
  // to `fable` before 22:40 (`profile_revision` 0 → 1), and the composer's selector reads the same row,
  // so the pick simply vanished with nothing said. The identical write to the same thread once it had
  // stopped emitting held indefinitely — which is the tell that the guard cannot be a timestamp test.
  // "Skip while the pick is newer than the observation" lapses on the very next record a mid-turn thread
  // writes, and the clobber lands anyway.
  //
  // COST, stated because it is real: on a claude row whose profile was set by hand, a model change frizz
  // never made and cannot see — a worker's own `/model`, a provider substituting silently — is no longer
  // learned back. The scheduler's model-scoped fallback is unaffected: it goes through setProfile
  // (evalLimits), which re-stamps the target rather than needing to be observed.
  const observedProfileIfCurrentStmt = scope.prepare(`
    UPDATE session
    SET model = ?, effort = ?, profile_revision = profile_revision + 1
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND runtime_generation = ?
      AND runtime_control IS NULL AND profile_pending_model IS NULL AND profile_pending_effort IS NULL
      AND (profile_set_at IS NULL OR backend = 'codex')
      AND (model IS NOT ? OR effort IS NOT ?)
  `)
  const beginRuntimeGenerationStmt = scope.prepare(`
    UPDATE session
    SET runtime_generation = runtime_generation + 1, spawned_at = ?, exited = 0
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND runtime_generation = ? AND permission_pending IS ?
      AND runtime_control IS ?
  `)
  const permissionStateIfCurrentStmt = scope.prepare(`
    UPDATE session
    SET exited = ?, permission_mode = ?, permission_pending = ?, control_error = ?,
        runtime_control = CASE
          WHEN ? IS NULL AND runtime_control = 'permission' THEN NULL
          ELSE runtime_control
        END
    WHERE project_id = @project_id AND slug = ? AND session_id = ? AND runtime_generation = ? AND permission_pending IS ?
      AND runtime_control IS ?
  `)
  const observedPermissionIfCurrentStmt = scope.prepare(
    "UPDATE session SET permission_mode = ? WHERE project_id = @project_id AND slug = ? AND session_id = ? AND runtime_generation = ? AND permission_mode IS NOT ?",
  )
  const controlErrorIfCurrentStmt = scope.prepare(
    "UPDATE session SET control_error = ? WHERE project_id = @project_id AND slug = ? AND session_id = ? AND runtime_generation = ?",
  )
  const controlErrorStmt = scope.prepare("UPDATE session SET control_error = ? WHERE project_id = @project_id AND slug = ?")
  const deliveryLedgerStmt = scope.prepare("UPDATE session SET delivery_ledger = ? WHERE project_id = @project_id AND slug = ?")
  const heldReleasesStmt = scope.prepare("UPDATE session SET held_releases = ? WHERE project_id = @project_id AND slug = ?")
  const getSet = scope.prepare<[string], { value: string }>("SELECT value FROM settings WHERE project_id = @project_id AND key = ?")
  const putSet = scope.prepare(
    "INSERT INTO settings (project_id, key, value) VALUES (@project_id, ?, ?) ON CONFLICT(project_id, key) DO UPDATE SET value = excluded.value",
  )
  const delSet = scope.prepare("DELETE FROM settings WHERE project_id = @project_id AND key = ?")

  const normalizeSessionRow = (row: SessionRow) => ({
    ...row,
    title_locked: sessionTitleLocked(row) ? 1 : 0,
    backend: row.backend ?? "claude",
    agent_session_id: row.agent_session_id ?? null,
    model: row.model ?? null,
    effort: row.effort ?? null,
    profile_pending_model: row.profile_pending_model ?? null,
    profile_pending_effort: row.profile_pending_effort ?? null,
    profile_set_at: row.profile_set_at ?? null,
    profile_revision: row.profile_revision ?? 0,
    profile_handoff: row.profile_handoff ?? null,
    permission_mode: row.permission_mode ?? null,
    permission_pending: row.permission_pending ?? null,
    permission_set_at: row.permission_set_at ?? null,
    snoozed_until: row.snoozed_until ?? null,
    snooze_prompt: row.snooze_prompt ?? null,
    indefinite_snooze_at: row.indefinite_snooze_at ?? null,
    indefinite_snooze_crashed: row.indefinite_snooze_crashed ?? 0,
    undated_snooze_by_agent: row.undated_snooze_by_agent ?? 0,
    control_error: row.control_error ?? null,
    delivery_ledger: row.delivery_ledger ?? null,
    runtime_generation: row.runtime_generation ?? 0,
    runtime_control: row.runtime_control ?? null,
    runtime_control_revision: row.runtime_control_revision ?? 0,
    codex_runtime: row.codex_runtime ?? null,
    claude_runtime: row.claude_runtime ?? null,
    acp_agent: row.acp_agent ?? null,
    worker_surface: row.worker_surface ?? null,
    account_id: row.account_id ?? null,
    account_name: row.account_name ?? null,
    parent_slug: row.parent_slug ?? null,
    forked_from_slug: row.forked_from_slug ?? null,
    forked_at: row.forked_at ?? null,
    fork_cut_at: row.fork_cut_at ?? null,
    child_reported_at: row.child_reported_at ?? null,
    parent_changes: row.parent_changes ?? null,
    child_handoff_at: row.child_handoff_at ?? null,
    held_releases: row.held_releases ?? null,
    continued_from_slug: row.continued_from_slug ?? null,
    continued_at: row.continued_at ?? null,
    continued_moves: row.continued_moves ?? null,
    sign_off_file: row.sign_off_file ?? null,
    sign_off_rest: row.sign_off_rest ?? null,
  })

  const getAdoptionRuntimeSnapshot = db.transaction((slug: string) => ({
    // Claim first is intentional: a finalized claim disappearing before the current-row validation
    // must never make a stale adopted row look like an unbound legacy runtime.
    claim: selAdoptionClaim.get(slug),
    session: selOne.get(slug),
  }))

  const validateSessionIdentity = (row: SessionRow) => {
    const slug = ThreadSlug.parse(row.slug)
    if (row.thread_name !== threadIdentityName(slug)) throw new Error("invalid session thread identity")
  }

  const validateAdoptionReservation = (reservation: AdoptionReservation) => {
    ThreadSlug.parse(reservation.slug)
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(reservation.attemptToken)) {
      throw new Error("invalid adoption attempt token")
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(reservation.sessionId)) {
      throw new Error("invalid adoption session id")
    }
    if (
      !Number.isSafeInteger(reservation.reservedAtMs) ||
      !Number.isSafeInteger(reservation.leaseExpiresAtMs) ||
      reservation.leaseExpiresAtMs <= reservation.reservedAtMs
    ) {
      throw new Error("invalid adoption lease")
    }
  }

  const validateAdoptionPane = (identity: AdoptionPaneIdentity) => {
    if (
      !/^%\d+$/.test(identity.paneId) ||
      !Number.isSafeInteger(identity.panePid) ||
      identity.panePid <= 0 ||
      !Number.isSafeInteger(identity.sessionCreated) ||
      identity.sessionCreated <= 0
    ) {
      throw new Error("invalid adoption pane identity")
    }
  }

  const retireAdoptionAttempt = (claim: AdoptionClaimRow, retiredAtMs = Date.now()): void => {
    putRetiredAdoptionAttempt.run(claim.attempt_token, claim.slug, claim.session_id, retiredAtMs)
  }

  const withAdoptionSpawnFence = <T>(
    slug: string,
    attemptToken: string,
    leaseExpiresAtMs: number,
    spawn: (bindPane: (identity: AdoptionPaneIdentity, leaseExpiresAtMs: number) => boolean) => T,
  ): AdoptionSpawnFenceResult<T> => {
    ThreadSlug.parse(slug)
    if (!Number.isSafeInteger(leaseExpiresAtMs)) return { acquired: false }
    db.exec("BEGIN IMMEDIATE")
    let bound = false
    try {
      const claim = selAdoptionClaim.get(slug)
      if (
        !claim ||
        claim.attempt_token !== attemptToken ||
        (claim.state !== "reserved" && claim.state !== "spawned") ||
        claim.recovery_token !== null ||
        selRetiredAdoptionAttempt.get(attemptToken)
      ) {
        db.exec("ROLLBACK")
        return { acquired: false }
      }
      if (renewAdoptionSpawnFenceStmt.run(leaseExpiresAtMs, slug, attemptToken).changes !== 1) {
        db.exec("ROLLBACK")
        return { acquired: false }
      }
      // Hold BEGIN IMMEDIATE only through the spawn itself. The spawn calls bindPane the moment the
      // runtime exists, which commits the exact tuple and releases the recovery fence BEFORE the rest
      // of that runtime's setup continues. Thus a pre-bind SIGKILL rolls back to the durable
      // token-only reservation, while every later setup crash retains the exact tuple instead of
      // rolling it back with the spawn fence. (The multiplexer-era shape: a broker-backed adoption
      // binds no tuple at all — see finalizeAdoptionClaimTxn below.)
      const bindPane = (identity: AdoptionPaneIdentity, nextLeaseExpiresAtMs: number): boolean => {
        if (bound || !db.inTransaction) return false
        validateAdoptionPane(identity)
        if (!Number.isSafeInteger(nextLeaseExpiresAtMs)) return false
        const changed = recordAdoptionPaneStmt.run({
          slug,
          attempt_token: attemptToken,
          pane_id: identity.paneId,
          pane_pid: identity.panePid,
          session_created: identity.sessionCreated,
          lease_expires_at_ms: nextLeaseExpiresAtMs,
        }).changes === 1
        if (!changed) return false
        db.exec("COMMIT")
        bound = true
        return true
      }
      const value = spawn(bindPane)
      if (!bound) {
        if (db.inTransaction) db.exec("ROLLBACK")
        throw new Error("adoption spawn returned without binding its exact pane")
      }
      return { acquired: true, value }
    } catch (error) {
      if (db.inTransaction) db.exec("ROLLBACK")
      throw error
    }
  }


  const finalizeAdoptionClaimTxn = db.transaction(
    (slug: string, attemptToken: string, row: SessionRow, finalizedAtMs: number): boolean => {
      const claim = selAdoptionClaim.get(slug)
      if (
        !claim ||
        claim.attempt_token !== attemptToken ||
        claim.session_id !== row.session_id ||
        // A broker-backed adoption never binds a pane, so the old 'spawned'+pane-columns gate is gone:
        // the reservation IS the claim and the broker session is the identity.
        (claim.state !== "reserved" && claim.state !== "spawned")
      ) {
        return false
      }
      if (insertSessionIfAbsentStmt.run(normalizeSessionRow(row)).changes !== 1) return false
      if (finalizeAdoptionClaimStmt.run(finalizedAtMs, slug, attemptToken, row.session_id).changes !== 1) {
        throw new Error("adoption claim changed during finalization")
      }
      return true
    },
  )

  const rearmFinalizedAdoptionClaimTxn = db.transaction(
    (reservation: AdoptionReservation, previousAttemptToken: string): boolean => {
      const claim = selAdoptionClaim.get(reservation.slug)
      if (
        !claim ||
        claim.state !== "finalized" ||
        claim.session_id !== reservation.sessionId ||
        claim.attempt_token !== previousAttemptToken ||
        Boolean(selRetiredAdoptionAttempt.get(reservation.attemptToken))
      ) return false
      retireAdoptionAttempt(claim, reservation.reservedAtMs)
      return rearmFinalizedAdoptionClaimStmt.run({
        slug: reservation.slug,
        session_id: reservation.sessionId,
        attempt_token: reservation.attemptToken,
        previous_attempt_token: previousAttemptToken,
        reserved_at_ms: reservation.reservedAtMs,
        lease_expires_at_ms: reservation.leaseExpiresAtMs,
      }).changes === 1
    },
  )

  const abandonAdoptionClaimTxn = db.transaction((slug: string, attemptToken: string): boolean => {
    const claim = selAdoptionClaim.get(slug)
    if (!claim || claim.attempt_token !== attemptToken || (claim.state !== "reserved" && claim.state !== "spawned")) {
      return false
    }
    retireAdoptionAttempt(claim)
    if (restoreAdoptionNoPaneStmt.run(slug, attemptToken).changes === 1) return true
    return deleteAbandonedAdoptionClaimStmt.run(slug, attemptToken).changes === 1
  })

  const finishAdoptionRecoveryTxn = db.transaction(
    (slug: string, attemptToken: string, recoveryToken: string): boolean => {
      const claim = selAdoptionClaim.get(slug)
      if (
        !claim ||
        claim.attempt_token !== attemptToken ||
        claim.state !== "recovering" ||
        claim.recovery_token !== recoveryToken
      ) return false
      retireAdoptionAttempt(claim)
      if (restoreRecoveredAdoptionNoPaneStmt.run(slug, attemptToken, recoveryToken).changes === 1) return true
      return deleteRecoveredAdoptionClaimStmt.run(slug, attemptToken, recoveryToken).changes === 1
    },
  )

  const retireFinalizedAdoptionClaimTxn = db.transaction(
    (slug: string, sessionId: string, attemptToken: string): boolean => {
      const claim = selAdoptionClaim.get(slug)
      if (
        !claim || claim.state !== "finalized" || claim.session_id !== sessionId ||
        claim.attempt_token !== attemptToken
      ) return false
      retireAdoptionAttempt(claim)
      return retireFinalizedAdoptionClaimStmt.run(slug, sessionId, attemptToken).changes === 1
    },
  )

  const beginAdoptionRecoveryTxn = db.transaction(
    (
      slug: string,
      attemptToken: string,
      recoveryToken: string,
      nowMs: number,
      leaseExpiresAtMs: number,
    ): AdoptionClaimRow | undefined => {
      const changed = beginAdoptionRecoveryStmt.run(
        recoveryToken,
        leaseExpiresAtMs,
        slug,
        attemptToken,
        nowMs,
      ).changes === 1
      return changed ? selAdoptionClaim.get(slug) : undefined
    },
  )

  const upsertSessionTxn = db.transaction((row: SessionRow): SessionLifecycleEvent | undefined => {
    const existing = selOne.get(row.slug)
    upsertStmt.run(normalizeSessionRow(row))
    if (existing && existing.session_id !== row.session_id) {
      interactions.cancelForSession(existing.slug, existing.session_id, "session-replaced")
      detachCodexBinding(existing.slug, existing.session_id, new Date().toISOString())
      const replacedClaim = selAdoptionClaim.get(existing.slug)
      if (replacedClaim?.state === "finalized" && replacedClaim.session_id === existing.session_id) {
        retireAdoptionAttempt(replacedClaim)
      }
      delFinalizedAdoptionClaim.run(existing.slug, existing.session_id)
      return { type: "replaced", previous: existing, current: selOne.get(row.slug)! }
    }
    return undefined
  })

  const upsertSession = (row: SessionRow) => {
    validateSessionIdentity(row)
    const event = upsertSessionTxn(row)
    if (event) emitSessionLifecycle(event)
  }

  const forgetSession = (slug: string) => {
    const previous = forget(slug)
    if (previous) emitSessionLifecycle({ type: "deleted", previous })
    return previous
  }

  return {
    db,
    scope,
    projectId,
    interactions,
    // Databases created before the canonical guard may contain an overlong or otherwise unsafe id.
    // Keep those legacy/corrupt rows inert so boot reconciliation and pollers never feed them to
    // spawn, filesystem, transcript, or event boundaries.
    getSession,
    allSessions,
    subscribeSessionLifecycle(listener) {
      lifecycleListeners.add(listener)
      return () => lifecycleListeners.delete(listener)
    },
    retireOp: (slug, sessionId, opId) => void putRetiredOp.run(slug, sessionId, opId, new Date().toISOString()),
    retiredOps: (slug, sessionId) => new Set(getRetiredOps.all(slug, sessionId).map((r) => r.op_id)),
    unretireOp: (slug, sessionId, opId) => void delRetiredOp.run(slug, sessionId, opId),
    // Profile fields are optional in SessionRow so pre-migration fixtures/callers still typecheck;
    // normalize them for better-sqlite3, whose named statement requires every referenced parameter.
    upsertSession: (row) => void upsertSession(row),
    insertSessionIfAbsent: (row) => {
      validateSessionIdentity(row)
      return insertSessionIfAbsentStmt.run(normalizeSessionRow(row)).changes === 1
    },
    getAdoptionClaim: (slug) => ThreadSlug.safeParse(slug).success ? selAdoptionClaim.get(slug) : undefined,
    getAdoptionRuntimeSnapshot: (slug) => ThreadSlug.safeParse(slug).success
      ? getAdoptionRuntimeSnapshot.deferred(slug)
      : { session: undefined, claim: undefined },
    allAdoptionClaims: () => selAllAdoptionClaims.all().filter((claim) => ThreadSlug.safeParse(claim.slug).success),
    allRetiredAdoptionAttempts: () => selAllRetiredAdoptionAttempts.all()
      .filter((attempt) => ThreadSlug.safeParse(attempt.slug).success),
    reserveAdoptionClaim: (reservation) => {
      validateAdoptionReservation(reservation)
      return reserveAdoptionClaimStmt.run({
        slug: reservation.slug,
        attempt_token: reservation.attemptToken,
        session_id: reservation.sessionId,
        reserved_at_ms: reservation.reservedAtMs,
        lease_expires_at_ms: reservation.leaseExpiresAtMs,
      }).changes === 1
    },
    recordAdoptionPane: (slug, attemptToken, identity, leaseExpiresAtMs) => {
      ThreadSlug.parse(slug)
      validateAdoptionPane(identity)
      if (!Number.isSafeInteger(leaseExpiresAtMs)) throw new Error("invalid adoption lease")
      return recordAdoptionPaneStmt.run({
        slug,
        attempt_token: attemptToken,
        pane_id: identity.paneId,
        pane_pid: identity.panePid,
        session_created: identity.sessionCreated,
        lease_expires_at_ms: leaseExpiresAtMs,
      }).changes === 1
    },
    withAdoptionSpawnFence,
    finalizeAdoptionClaim: (slug, attemptToken, row, finalizedAtMs) => {
      ThreadSlug.parse(slug)
      validateSessionIdentity(row)
      if (row.slug !== slug || !Number.isSafeInteger(finalizedAtMs)) return false
      return finalizeAdoptionClaimTxn(slug, attemptToken, row, finalizedAtMs)
    },
    rearmFinalizedAdoptionClaim: (reservation, previousAttemptToken) => {
      validateAdoptionReservation(reservation)
      return rearmFinalizedAdoptionClaimTxn(reservation, previousAttemptToken)
    },
    finalizeAdoptionRespawnClaim: (slug, attemptToken, sessionId, finalizedAtMs) =>
      ThreadSlug.safeParse(slug).success &&
      Number.isSafeInteger(finalizedAtMs) &&
      finalizeAdoptionRespawnClaimStmt.run(finalizedAtMs, slug, attemptToken, sessionId).changes === 1,
    abandonAdoptionClaim: (slug, attemptToken) =>
      ThreadSlug.safeParse(slug).success && abandonAdoptionClaimTxn(slug, attemptToken),
    beginAdoptionRecovery: (slug, attemptToken, recoveryToken, nowMs, leaseExpiresAtMs) => {
      if (
        !ThreadSlug.safeParse(slug).success ||
        !/^[0-9a-f-]{36}$/i.test(recoveryToken) ||
        !Number.isSafeInteger(nowMs) ||
        !Number.isSafeInteger(leaseExpiresAtMs) ||
        leaseExpiresAtMs <= nowMs
      ) {
        return undefined
      }
      return beginAdoptionRecoveryTxn(slug, attemptToken, recoveryToken, nowMs, leaseExpiresAtMs)
    },
    finishAdoptionRecovery: (slug, attemptToken, recoveryToken) =>
      ThreadSlug.safeParse(slug).success &&
      finishAdoptionRecoveryTxn(slug, attemptToken, recoveryToken),
    retireFinalizedAdoptionClaim: (slug, sessionId, attemptToken) =>
      ThreadSlug.safeParse(slug).success &&
      retireFinalizedAdoptionClaimTxn(slug, sessionId, attemptToken),
    markRead: (slug, at = new Date().toISOString()) => void readStmt.run(at, slug),
    setUnread: (slug, unread) => void unreadStmt.run(unread ? 1 : 0, slug),
    setUnreadIfCurrent: (slug, sessionId, generation, unread) =>
      unreadIfCurrentStmt.run(unread ? 1 : 0, slug, sessionId, generation).changes === 1,
    setExited: (slug, exited) => void exitedStmt.run(exited ? 1 : 0, slug),
    setExitedIfCurrent: (slug, sessionId, generation, exited) =>
      exitedIfCurrentStmt.run(exited ? 1 : 0, slug, sessionId, generation).changes === 1,
    completeIfCurrent: (slug, sessionId, generation, at = new Date().toISOString()) =>
      completeIfCurrentStmt.run(at, slug, sessionId, generation).changes === 1,
    setRestedAt: (slug, at) => void restedStmt.run(at, slug),
    setRestedAtIfCurrent: (slug, sessionId, generation, at) =>
      restedIfCurrentStmt.run(at, slug, sessionId, generation).changes === 1,
    setSeenAt: (slug, at) => void seenStmt.run(at, slug),
    setTranscriptId: (slug, transcriptId) => void transcriptIdStmt.run(transcriptId, slug),
    setTranscriptIdIfCurrent: (slug, sessionId, generation, transcriptId) =>
      transcriptIdIfCurrentStmt.run(transcriptId, slug, sessionId, generation).changes === 1,
    // Six flags: archived, then the unread / snoozed_until / snooze_prompt / indefinite_snooze_at /
    // archived_at CASE guards,
    // in statement order, with archived_at's instant after its flag.
    setState: (slug, state, at = new Date().toISOString()) =>
      void stateStmt.run(
        state,
        state === "archived" ? 1 : 0,
        state === "archived" ? 1 : 0,
        state === "archived" ? 1 : 0,
        state === "archived" ? 1 : 0,
        state === "archived" ? 1 : 0,
        state === "archived" ? 1 : 0,
        at,
        slug,
      ),
    setStateIfCurrent: (slug, sessionId, generation, state, at = new Date().toISOString()) =>
      stateIfCurrentStmt.run(
        state,
        state === "archived" ? 1 : 0,
        state === "archived" ? 1 : 0,
        state === "archived" ? 1 : 0,
        state === "archived" ? 1 : 0,
        state === "archived" ? 1 : 0,
        state === "archived" ? 1 : 0,
        at,
        slug,
        sessionId,
        generation,
      ).changes === 1,
    setSnooze: (slug, snooze, ifCurrent) => snoozeStmt.run({
      slug,
      until: snooze?.kind === "until" ? snooze.until : null,
      prompt: snooze?.kind === "until" ? snooze.prompt ?? null : null,
      since: snooze?.kind === "activity" ? snooze.since : null,
      crashed: snooze?.kind === "activity" && snooze.crashed ? 1 : 0,
      by_agent: snooze?.kind === "activity" && snooze.byAgent ? 1 : 0,
      session_id: ifCurrent?.sessionId ?? null,
      generation: ifCurrent?.generation ?? 0,
    }).changes === 1,
    clearClockSnooze: (slug) => void clearClockSnoozeStmt.run(slug),
    endActivitySnooze: (slug, since) => endActivitySnoozeStmt.run(slug, since).changes === 1,
    setPinnedAt: (slug, at) => void pinnedAtStmt.run(at, slug),
    setRunningSince: (slug, at) => void runningSinceStmt.run(at, slug),
    reorderPinned: (slugs) => reorderPinned(slugs),
    setLeavePinnedAt: (slug, at) => void leavePinnedAtStmt.run(at, slug),
    placePins: (pins) => placePins(pins),
    setLabels: (slug, labels) => void labelsStmt.run(labels.length > 0 ? JSON.stringify(labels) : null, slug),
    setRecurringPromptIfCurrent: (slug, sessionId, generation, write) =>
      recurringStmt.run(...recurringArgs(write), slug, sessionId, generation).changes === 1,
    setRecurringPromptBySlug: (slug, write) =>
      recurringBySlugStmt.run(...recurringArgs(write), slug).changes === 1,
    countSignoffNudge: (slug, anchor) => void countNudgeStmt.run(anchor, slug, anchor),
    resetSignoffNudges: (slug) => void resetNudgesStmt.run(slug),
    countParkBump: (slug, anchor) => void countParkBumpStmt.run(anchor, slug, anchor),
    resetParkBumps: (slug) => void resetParkBumpsStmt.run(slug),
    armPrWatch: (watch) => void armPrWatchStmt.run({
      id: watch.id, slug: watch.slug, owner: watch.owner, repo: watch.repo, number: watch.number,
      createdAtMs: watch.createdAtMs, expiresAtMs: watch.expiresAtMs, kind: watch.kind ?? "pull",
      cursor: watch.cursor ?? null, runSha: watch.runSha ?? null, runWorkflow: watch.runWorkflow ?? null, runNodeId: watch.runNodeId ?? null,
    }),
    resolveRunWatch: (id, runId, nodeId) => resolveRunWatchStmt.run(runId, nodeId, id).changes === 1,
    listPrWatches: (slug, opts) =>
      (opts?.armedOnly ? armedPrWatchesBySlugStmt : prWatchesBySlugStmt).all(slug),
    // Grouped off `armedPrWatchesStmt` — the scheduler's own whole-project read, which already carries
    // the identical `state = 'armed'` predicate and `created_at, id` order the per-slug statement uses.
    armedPrWatchesBySlug: () => registryBySlug("pr_watch", () => groupBySlug(armedPrWatchesStmt.all()), sameRows),
    getPrWatch: (id) => prWatchByIdStmt.get(id),
    armedPrWatches: () => armedPrWatchesStmt.all(),
    expiredPrWatches: (nowMs) => expiredPrWatchesStmt.all(nowMs),
    dropPrWatch: (slug, id, settledAtMs) => dropPrWatchStmt.run(settledAtMs, id, slug).changes === 1,
    settlePrWatch: (id, settledAtMs) => settlePrWatchStmt.run(settledAtMs, id).changes === 1,
    setPrWatchCursor: (id, cursor) => prWatchCursorStmt.run(cursor, id).changes === 1,
    armCommandWatch: (watch) =>
      armCommandWatchStmt.get({
        id: watch.id,
        slug: watch.slug,
        command: watch.command,
        description: watch.description?.trim() || null,
        everyMs: watch.everyMs,
        createdAtMs: watch.createdAtMs,
        expiresAtMs: watch.expiresAtMs,
        runs: watch.firstRun ? 1 : 0,
        lastRunAt: watch.firstRun?.atMs ?? null,
        lastOutcome: watch.firstRun?.outcome ?? null,
        lastExit: watch.firstRun?.exitCode ?? null,
        lastOutput: watch.firstRun?.output ?? null,
      })!,
    listCommandWatches: (slug, opts) =>
      (opts?.armedOnly ? armedCommandWatchesBySlugStmt : commandWatchesBySlugStmt).all(slug),
    armedCommandWatchesBySlug: () => registryBySlug("command_watch", () => groupBySlug(armedCommandWatchesStmt.all()), sameRows),
    getCommandWatch: (id) => commandWatchByIdStmt.get(id),
    armedCommandWatches: () => armedCommandWatchesStmt.all(),
    expiredCommandWatches: (nowMs) => expiredCommandWatchesStmt.all(nowMs),
    recordCommandWatchRun: (id, run) =>
      recordCommandWatchRunStmt.run(run.atMs, run.outcome, run.exitCode, run.output, id).changes === 1,
    dropCommandWatch: (slug, id, settledAtMs) => dropCommandWatchStmt.run(settledAtMs, id, slug).changes === 1,
    settleCommandWatch: (id, state, settledAtMs) => settleCommandWatchStmt.run(state, settledAtMs, id).changes === 1,
    armBoardWatch: (watch) => armBoardWatchStmt.get({
      id: watch.id, slug: watch.slug, board: watch.board, settleMs: watch.settleMs, createdAtMs: watch.createdAtMs, expiresAtMs: watch.expiresAtMs, cursor: watch.cursor,
      events: watch.events ?? null, allBoards: watch.allBoards ? 1 : 0, urgentSettleMs: watch.urgentSettleMs ?? null, label: watch.label ?? null,
    })!,
    updateBoardWatch: (id, watch) => updateBoardWatchStmt.run({ id, ...watch }).changes === 1,
    listBoardWatches: (slug, opts) => (opts?.armedOnly ? armedBoardWatchesBySlugStmt : boardWatchesBySlugStmt).all(slug),
    getBoardWatch: (id) => boardWatchByIdStmt.get(id),
    armedBoardWatches: () => armedBoardWatchesStmt.all(),
    armedBoardWatchesBySlug: () => registryBySlug("board_watch", () => groupBySlug(armedBoardWatchesStmt.all()), sameRows),
    setBoardWatchCursor: (id, cursor) => boardWatchCursorStmt.run(cursor, id).changes === 1,
    dropBoardWatch: (slug, id, settledAtMs) => dropBoardWatchStmt.run(settledAtMs, id, slug).changes === 1,
    expireBoardWatch: (id, settledAtMs) => expireBoardWatchStmt.run(settledAtMs, id).changes === 1,
    armThreadStatusWatch: (watch) => armThreadStatusWatchStmt.get({ ...watch, once: watch.once ? 1 : 0 })!,
    updateThreadStatusWatch: (id, watch) => updateThreadStatusWatchStmt.run({ id, ...watch, once: watch.once ? 1 : 0 }).changes === 1,
    listThreadStatusWatches: (slug, opts) => (opts?.armedOnly ? armedThreadStatusWatchesBySlugStmt : threadStatusWatchesBySlugStmt).all(slug),
    getThreadStatusWatch: (id) => threadStatusWatchByIdStmt.get(id),
    armedThreadStatusWatches: () => armedThreadStatusWatchesStmt.all(),
    armedThreadStatusWatchesBySlug: () => registryBySlug("thread_status_watch", () => groupBySlug(armedThreadStatusWatchesStmt.all()), sameRows),
    setThreadStatusWatchCursor: (id, cursor) => threadStatusWatchCursorStmt.run(cursor, id).changes === 1,
    dropThreadStatusWatch: (slug, id, settledAtMs) => dropThreadStatusWatchStmt.run(settledAtMs, id, slug).changes === 1,
    settleThreadStatusWatch: (id, state, settledAtMs) => settleThreadStatusWatchStmt.run(state, settledAtMs, id).changes === 1,
    armMonitor: (monitor) =>
      armMonitorStmt.get({
        id: monitor.id,
        slug: monitor.slug,
        command: monitor.command,
        description: monitor.description?.trim() || null,
        createdAtMs: monitor.createdAtMs,
        expiresAtMs: monitor.expiresAtMs,
      })!,
    noteMonitorStart: (id, pid, startedAtMs) => noteMonitorStartStmt.run(pid, pid === null ? null : startedAtMs, id).changes === 1,
    recordMonitorEvent: (id, event) => recordMonitorEventStmt.get(event.atMs, event.text, id)?.events,
    recordMonitorExit: (id, run) =>
      recordMonitorExitStmt.run(run.atMs, run.outcome, run.exitCode, run.output, id).changes === 1,
    upsertThreadLink: (link) => upsertThreadLinkStmt.get(link)!,
    addThreadAside: (aside, keep) => {
      addThreadAsideStmt.run(aside)
      pruneThreadAsidesStmt.run(aside.slug, aside.slug, keep)
    },
    updateThreadAside: (id, p) => updateThreadAsideStmt.run(p.status, p.answer, p.steps, p.error, id).changes > 0,
    getThreadAside: (id) => getThreadAsideStmt.get(id),
    listThreadAsides: (slug, limit) => listThreadAsidesStmt.all(slug, limit),
    listThreadLinks: (slug) => threadLinksBySlugStmt.all(slug),
    threadLinksBySlug: () => registryBySlug("thread_link", () => groupBySlug(threadLinksStmt.all()), sameRows),
    dropThreadLink: (slug, id) => dropThreadLinkStmt.run(slug, id).changes === 1,
    upsertThreadWorktree: (worktree) => {
      const existed = findThreadWorktreeStmt.get(worktree.slug, worktree.path) !== undefined
      return { row: insertThreadWorktreeStmt.get(worktree)!, existed }
    },
    listThreadWorktrees: (slug) => threadWorktreesBySlugStmt.all(slug),
    registeredCheckoutPaths: () => registeredCheckoutPathsStmt.all().map((row) => row.path),
    dropThreadWorktree: (slug, idOrPath) => dropThreadWorktreeStmt.run(slug, idOrPath, idOrPath).changes > 0,
    setHumanTodo: (slug, itemId, done, atMs) => void setHumanTodoStmt.run(slug, itemId, done ? atMs : null),
    reportHumanTodos: db.transaction((slug: string, todos: readonly { id: string; done: boolean }[], atMs: number) => {
      for (const todo of todos) reportHumanTodoStmt.run(slug, todo.id, todo.done ? atMs : null, todo.done ? atMs : null)
    }),
    humanTodoTicksBySlug: () => registryBySlug("thread_human_todo", () => groupBySlug(humanTodoTicksStmt.all()), sameRows),
    putHumanSteps: (slug, atMs, steps) => void putHumanStepsStmt.run(slug, atMs, JSON.stringify(steps)),
    // Parsed once per change: a row that did not move keeps its object, so the board's merge memo
    // (human-todos humanStepsNow) holds across reads.
    humanStepsBySlug: () => registryBySlug("thread_human_steps", () => {
      const bySlug = new Map<string, RegisteredHumanSteps & { raw: string }>()
      for (const row of humanStepsStmt.all()) {
        const steps = parseHumanSteps(row.steps)
        if (steps) bySlug.set(row.thread_slug, { at: row.at, steps, raw: row.steps })
      }
      return bySlug
    }, (a, b) => a.at === b.at && a.raw === b.raw),
    saveSignOff: (slug, version) => saveSignOffStmt.get(slug, slug, version.atMs, version.note, version.text)!.rev,
    signOffVersion: (slug, rev) => (rev === undefined ? newestSignOffStmt.get(slug) : signOffVersionStmt.get(slug, rev)) ?? undefined,
    signOffsBySlug: () => registryBySlug("thread_sign_off", () => new Map(newestSignOffsStmt.all().map((row) => [row.thread_slug, row])), (a, b) => a.rev === b.rev && a.text === b.text),
    copySignOffs: (from, to, untilMs) => void copySignOffsStmt.run(to, from, untilMs ?? Number.MAX_SAFE_INTEGER),
    setSignOffFile: (slug) => void signOffFileStmt.run(slug),
    setSignOffRest: (slug, rest) => void signOffRestStmt.run(rest, slug),
    // IDEMPOTENT BY (thread, kind, target), which is what the partial unique index enforces. A worker
    // woken by an expiry re-registers the same wait, and a worker that simply calls twice must not end
    // up with two rows to drop — so an existing armed row is RETURNED rather than replaced. Replacing
    // would silently move an expiry the human may already be reading on the card.
    armThreadWatch: (w) => {
      const existing = armedThreadWatchStmt.get(w.slug, w.kind, w.target)
      if (existing) return existing
      armThreadWatchStmt.run(w)
      return threadWatchByIdStmt.get(w.id)!
    },
    listThreadWatches: (slug, opts) =>
      (opts?.armedOnly ? armedThreadWatchesBySlugStmt : threadWatchesBySlugStmt).all(slug),
    // Grouped off `armedThreadWatchesStmt`, for the same reason as the PR watchers above: it is already
    // the identical predicate and order, asked of the whole project instead of one slug.
    armedThreadWatchesBySlug: () => registryBySlug("thread_watch", () => groupBySlug(armedThreadWatchesStmt.all()), sameRows),
    getThreadWatch: (id) => threadWatchByIdStmt.get(id),
    expiredThreadWatches: (nowMs) => expiredThreadWatchesStmt.all(nowMs),
    armedThreadWatches: () => armedThreadWatchesStmt.all(),
    askThreadQuestion: (q) => {
      askThreadQuestionStmt.run({ ...q, handle: q.handle ?? null })
      return threadQuestionByIdStmt.get(q.id)!
    },
    growThreadQuestionSpec: (slug, id, spec) => growThreadQuestionSpecStmt.run(spec, id, slug).changes === 1,
    listThreadQuestions: (slug, opts) =>
      (opts?.openOnly ? openThreadQuestionsBySlugStmt : threadQuestionsBySlugStmt).all(slug),
    threadQuestionsBySlug: () => registryBySlug("thread_question", () => groupBySlug(allThreadQuestionsStmt.all()), sameRows),
    getThreadQuestion: (id) => threadQuestionByIdStmt.get(id),
    openThreadQuestions: () => openThreadQuestionsStmt.all(),
    answerThreadQuestion: (id, answer, atMs, options) => answerThreadQuestionStmt.run(answer, atMs, options?.spec ?? null, id, options?.evenWithdrawn ? "withdrawn" : "open").changes === 1,
    undeliveredSettlements: () => undeliveredSettlementsStmt.all(),
    assignSettlementDelivery: (id, deliveryId) => assignSettlementDeliveryStmt.run(deliveryId, id).changes === 1,
    markSettlementsDeliveredBy: (deliveryId) => Number(markSettlementsDeliveredByStmt.run(deliveryId).changes),
    markSettlementDelivered: (id) => markSettlementDeliveredStmt.run(id).changes === 1,
    withdrawThreadQuestion: (slug, id, atMs) => withdrawThreadQuestionStmt.run(atMs, id, slug).changes === 1,
    dismissThreadQuestion: (id, atMs) => dismissThreadQuestionStmt.run(atMs, id).changes === 1,
    unsettleUndelivered: (slug, id) => reopenAnsweredStmt.run(id, slug).changes === 1 || undeliverDismissalStmt.run(id, slug).changes === 1,
    markThreadDone: (slug, body, atMs, archiveAtRest = false) => { markThreadDoneStmt.run(slug, body, atMs, archiveAtRest ? 1 : 0) },
    wakeDueAt: (slug) => wakeDueAtStmt.get(slug)?.at ?? undefined,
    getThreadDone: (slug) => {
      const row = getThreadDoneStmt.get(slug) as { body: string; done_at: number; archive_at_rest: number } | undefined
      return row ? { body: row.body, doneAt: row.done_at, ...(row.archive_at_rest === 1 ? { archiveAtRest: true } : {}) } : undefined
    },
    threadDoneArchivesPending: () => pendingDoneArchivesStmt.all().map((r) => r.thread_slug),
    settleThreadDoneArchive: (slug) => settleDoneArchiveStmt.run(slug).changes > 0,
    // The same ms→`doneAt` mapping as `getThreadDone`, applied once per row instead of once per call,
    // so the board reads the identical shape out of the map that it read out of the single-row call.
    threadDoneBySlug: () => registryBySlug("thread_done", () => {
      const bySlug = new Map<string, { body: string; doneAt: number }>()
      for (const row of allThreadDoneStmt.all()) bySlug.set(row.thread_slug, { body: row.body, doneAt: row.done_at })
      return bySlug
    }, (a, b) => a.body === b.body && a.doneAt === b.doneAt),
    clearThreadDone: (slug) => clearThreadDoneStmt.run(slug).changes > 0,
    recordSubAgentSteer: (row) => { recordSubAgentSteerStmt.run(row) },
    listSubAgentSteers: (slug, subAgentId) => listSubAgentSteersStmt.all(slug, subAgentId),
    recordThreadSteer: (steer) => { recordThreadSteerStmt.run(steer) },
    recordThreadSteerReply: (reply) => recordThreadSteerReplyStmt.run(reply).changes > 0,
    listThreadSteers: (slug) => threadSteersStmt.all(slug),
    threadSteersBySlug: () => registryBySlug("thread_steer", () => groupBySlug(allThreadSteersStmt.all()), sameRows),
    openThreadAsk: (ask) => {
      openThreadAskStmt.run(ask)
      return getThreadAskStmt.get(ask.id)!
    },
    getThreadAsk: (id) => getThreadAskStmt.get(id),
    listOwedAsks: (slug) => owedAsksStmt.all(slug),
    openOwedAsks: () => allOwedAsksStmt.all(),
    listAsksOut: (slug) => asksOutStmt.all(slug),
    listSettledAsksOut: (slug) => settledAsksOutStmt.all(slug),
    asksOutBySlug: () => registryBySlug("thread_ask", () => groupBySlug(allAsksOutStmt.all(), (row) => row.from_slug), sameRows),
    deliverThreadAsk: (id, atMs) => void deliverThreadAskStmt.run(atMs, id),
    settleThreadAsk: (id, state, settledAtMs) => settleThreadAskStmt.run(state, settledAtMs, id).changes === 1,
    deferThreadAsk: (id, atMs) => deferThreadAskStmt.run(atMs, id).changes === 1,
    noteAskReminder: (id, restMs) => noteAskReminderStmt.run({ id, restMs }).changes === 1,
    recordHumanInteraction: (slug, kind, at = new Date().toISOString(), id = `hi_${randomUUID().replace(/-/g, "").slice(0, 12)}`) =>
      insertHumanInteractionStmt.get({ id, slug, kind, at })!,
    listHumanInteractions: (slug) => listHumanInteractionsStmt.all(slug),
    dropThreadWatch: (slug, id, settledAtMs) => dropThreadWatchStmt.run(settledAtMs, id, slug).changes === 1,
    settleThreadWatch: (id, settledAtMs, state = "settled") => settleThreadWatchStmt.run(state, settledAtMs, id).changes === 1,
    armThreadTimer: (timer) => void armTimerStmt.run({ ...timer, description: timer.description?.trim() || null }),
    listThreadTimers: (slug, opts) =>
      (opts?.armedOnly ? armedTimersBySlugStmt : timersBySlugStmt).all(slug),
    armedThreadTimersBySlug: () => registryBySlug("thread_timer", () => groupBySlug(armedTimersStmt.all()), sameRows),
    getThreadTimer: (id) => timerByIdStmt.get(id),
    dueThreadTimers: (nowMs) => dueTimersStmt.all(nowMs),
    cancelThreadTimer: (slug, id, settledAtMs) =>
      cancelTimerStmt.run(settledAtMs, id, slug).changes === 1,
    markThreadTimerFired: (id, settledAtMs) => fireTimerStmt.run(settledAtMs, id).changes === 1,
    stampRecurringRestFired: (slug, armedAt, firedAt) =>
      recurringRestFiredStmt.run(firedAt, slug, armedAt).changes === 1,
    stampRecurringScheduleFired: (slug, armedAt, firedAt) =>
      recurringScheduleFiredStmt.run(firedAt, slug, armedAt).changes === 1,
    stampRecurringCompactFired: (slug, armedAt, firedAt) =>
      recurringCompactFiredStmt.run(firedAt, slug, armedAt).changes === 1,
    clearExpiredSnoozes: (now) => clearExpiredSnoozesStmt.run(now).changes,
    setTitle: (slug, title) => void titleStmt.run(title, slug),
    setAgentTitle: (slug, title) => agentTitleStmt.run(title, slug).changes === 1,
    setTitleIfCurrent: (slug, title, expected) =>
      titleCasStmt.run(title, slug, expected.sessionId, expected.title, expected.titleAuto).changes === 1,
    setAutoTitleIfCurrent: (slug, title, expected) =>
      autoTitleCasStmt.run(
        title,
        slug,
        expected.sessionId,
        expected.nativeSessionId,
        expected.runtimeGeneration,
      ).changes === 1,
    forgetSession,
    forgetSessionIfCurrent: (slug, expected) => {
      if (!ThreadSlug.safeParse(slug).success || !Number.isSafeInteger(expected.runtimeGeneration)) return undefined
      const previous = forgetIfCurrent(slug, expected)
      if (previous) emitSessionLifecycle({ type: "deleted", previous })
      return previous
    },
    forgottenIds: () => new Set(allTombs.all().map((r) => r.transcript_id)),
    setBackend: (slug, backend) => void backendStmt.run(backend, slug),
    setAgentSession: (slug, agentSessionId) => void agentSessionStmt.run(agentSessionId, slug),
    setCodexRuntime: (slug, runtime) => void codexRuntimeStmt.run(runtime, slug),
    setClaudeRuntime: (slug, runtime) => void claudeRuntimeStmt.run(runtime, slug),
    setAcpAgent: (slug, agentId) => void acpAgentStmt.run(agentId, slug),
    setWorkerSurface: (slug, surface) => void workerSurfaceStmt.run(surface, slug),
    setAccount: (slug, account) => void accountStmt.run(account?.id ?? null, account?.name ?? null, slug),
    setParentSlug: (slug, parentSlug) => void parentSlugStmt.run(parentSlug, slug),
    changeParent,
    setForkedFrom: (slug, fromSlug, at, cutAt) => void forkedFromStmt.run(fromSlug, at, cutAt, slug),
    threadContinuations: (slug) => {
      const titled = (s: string, title: string | null | undefined) => title?.trim() || s
      const own = continuedFromStmt.get(slug)
      const from = own
        ? { slug: own.continued_from_slug, title: titled(own.continued_from_slug, sessionTitleStmt.get(own.continued_from_slug)?.title), at: own.continued_at ?? new Date(0).toISOString() }
        : undefined
      const into = continuedIntoStmt.all(slug).map((r) => ({ slug: r.slug, title: titled(r.slug, r.title), at: r.continued_at ?? new Date(0).toISOString() }))
      return { ...(from ? { from } : {}), into }
    },
    takeOverThread: (move) => takeOverThreadTxn(move),
    moveChildQuestions: (child, parent, atMs) => moveChildQuestionsTxn(child, parent, atMs),
    questionMovedFrom: (id) => questionMovedFromStmt.get(id),
    continuedMoves: (slug) => {
      const raw = selOne.get(slug)?.continued_moves
      if (!raw) return undefined
      try { return JSON.parse(raw) as CommittedTakeover } catch { return undefined }
    },
    setChildReportedAt: (slug, at, handoff) => void childReportedStmt.run(at, handoff ? 1 : 0, at, slug),
    setProfile: (slug, model, effort) => void profileStmt.run(model, effort, new Date().toISOString(), slug),
    setPermissionMode: (slug, permissionMode) => void permissionModeStmt.run(permissionMode, new Date().toISOString(), slug),
    setPermissionPending: (slug, permissionMode) => void permissionPendingStmt.run(permissionMode, slug),
    beginRuntimeControl: (slug, expected, kind) => {
      const changed = beginRuntimeControlStmt.run(
        kind,
        slug,
        expected.sessionId,
        expected.nativeSessionId,
        expected.generation,
      ).changes === 1
      if (!changed) return null
      const current = selOne.get(slug)
      return current?.runtime_control === kind ? current.runtime_control_revision ?? null : null
    },
    releaseRuntimeControl: (slug, expected) =>
      releaseRuntimeControlStmt.run(
        slug,
        expected.sessionId,
        expected.generation,
        expected.kind,
        expected.revision,
      ).changes === 1,
    setProfileTargetIfCurrent: (slug, expected, profile) =>
      profileTargetIfCurrentStmt.run(
        profile.model,
        profile.effort,
        slug,
        expected.sessionId,
        expected.nativeSessionId,
        expected.generation,
      ).changes === 1,
    armProfileChange: (slug, expected, profile, handoff) => {
      const serialized = JSON.stringify(handoff)
      const changed = armProfileChangeStmt.run(
        profile.model,
        profile.effort,
        serialized,
        slug,
        expected.sessionId,
        expected.nativeSessionId,
        expected.generation,
      ).changes === 1
      if (!changed) return null
      const current = selOne.get(slug)
      if (!current || current.runtime_control !== "profile") return null
      return {
        profileRevision: current.profile_revision ?? 0,
        controlRevision: current.runtime_control_revision ?? 0,
        profileHandoff: serialized,
      }
    },
    checkpointProfileChange: (slug, expected, handoff) => {
      const serialized = JSON.stringify(handoff)
      const changed = checkpointProfileChangeStmt.run(
        serialized,
        slug,
        expected.sessionId,
        expected.nativeSessionId,
        expected.generation,
        expected.profileRevision,
        expected.controlRevision,
        expected.model,
        expected.effort,
        expected.profileHandoff,
      ).changes === 1
      return changed ? serialized : null
    },
    commitProfileChange: (slug, expected) =>
      commitProfileChangeStmt.run(
        expected.model,
        expected.effort,
        slug,
        expected.sessionId,
        expected.nativeSessionId,
        expected.generation,
        expected.profileRevision,
        expected.controlRevision,
        expected.model,
        expected.effort,
        expected.profileHandoff,
      ).changes === 1,
    restoreProfileChange: (slug, expected, previous, error) =>
      restoreProfileChangeStmt.run(
        previous.model,
        previous.effort,
        error,
        slug,
        expected.sessionId,
        expected.nativeSessionId,
        expected.generation,
        expected.profileRevision,
        expected.controlRevision,
        expected.model,
        expected.effort,
        expected.profileHandoff,
      ).changes === 1,
    blockProfileChange: (slug, expected, error) =>
      blockProfileChangeStmt.run(
        error,
        slug,
        expected.sessionId,
        expected.nativeSessionId,
        expected.generation,
        expected.profileRevision,
        expected.controlRevision,
        expected.model,
        expected.effort,
        expected.profileHandoff,
      ).changes === 1,
    failProfileChange: (slug, expected, error) =>
      failProfileChangeStmt.run(
        error,
        slug,
        expected.sessionId,
        expected.nativeSessionId,
        expected.generation,
        expected.profileRevision,
        expected.controlRevision,
        expected.model,
        expected.effort,
        expected.profileHandoff,
      ).changes === 1,
    setObservedProfileIfCurrent: (slug, expected, profile) =>
      observedProfileIfCurrentStmt.run(
        profile.model,
        profile.effort,
        slug,
        expected.sessionId,
        expected.generation,
        profile.model,
        profile.effort,
      ).changes === 1,
    beginRuntimeGeneration: (slug, expected, spawnedAt) => {
      const changed = beginRuntimeGenerationStmt.run(
        spawnedAt,
        slug,
        expected.sessionId,
        expected.generation,
        expected.permissionPending,
        expected.runtimeControl ?? null,
      ).changes === 1
      return changed ? expected.generation + 1 : null
    },
    setPermissionStateIfCurrent: (slug, expected, state) =>
      permissionStateIfCurrentStmt.run(
        state.exited ? 1 : 0,
        state.permissionMode,
        state.permissionPending,
        state.controlError,
        state.permissionPending,
        slug,
        expected.sessionId,
        expected.generation,
        expected.permissionPending,
        expected.runtimeControl ?? null,
      ).changes === 1,
    setObservedPermissionIfCurrent: (slug, sessionId, generation, permissionMode) =>
      observedPermissionIfCurrentStmt.run(permissionMode, slug, sessionId, generation, permissionMode).changes === 1,
    setControlErrorIfCurrent: (slug, sessionId, generation, error) =>
      controlErrorIfCurrentStmt.run(error, slug, sessionId, generation).changes === 1,
    setControlError: (slug, error) => void controlErrorStmt.run(error, slug),
    setDeliveryLedger: (slug, ledger) => void deliveryLedgerStmt.run(ledger, slug),
    setHeldReleases: (slug, releases) => void heldReleasesStmt.run(releases, slug),
    getSetting: (key) => {
      const row = getSet.get(key)
      if (!row) return undefined
      try {
        return JSON.parse(row.value)
      } catch {
        return undefined
      }
    },
    setSetting: (key, value) => void putSet.run(key, JSON.stringify(value)),
    deleteSetting: (key) => void delSet.run(key),
    close: () => {
      if (closed) return
      closed = true
      lifecycleListeners.clear()
      interactions.dispose()
      // A shared connection belongs to frizz-db.ts, which closes it once every tenant is gone.
      if (owned) db.close()
    },
  }
}
