// Idle-thread hibernation — reclaim the memory a RESTING worker holds, without ending it.
//
// A worker is expensive at rest and cheap to bring back. Measured on the maintainer's machine
// 2026-12-22 (64 GB, 82 threads loaded): a resting Claude thread holds ~130 MB (`claude` 90, its broker
// daemon 40) and an Antigravity one ~230 MB, more for whatever each has started. 50 of the 82 were at
// rest and 39 of those had nothing running, holding 7.6 GB between them.
//
// HOW LONG A THREAD RESTS FIRST DEPENDS ON WHAT ITS PROCESS IS KNOWN TO HOLD.
//
//  - FIVE MINUTES when the process says it holds nothing but the conversation (`settled`). What that
//    costs is the wake: 5 to 11s from the message to the first request for Claude on that machine at
//    its busiest, against about 1s warm, and about 3s for Antigravity. A week of that machine's messages
//    puts 14 more of a person's own messages a day on a cold thread than the hour did (25 already were).
//    Most of those no longer wait either: starting to write one starts the process (thread-typing.ts).
//  - AN HOUR when something is still open in it, or nothing can say: an MCP server that has been started
//    (a browser's page, a database session), a watcher, a daemon from an older build.
//
// THE PROMPT CACHE IS NO REASON TO WAIT, though this comment gave it as one until 2026-12-22 and the hour
// was its lifetime. The cache is a prefix match on Anthropic's side, not something the process holds, and
// a resumed `claude` sends the same bytes: against a mock API the whole earlier request came back
// identical after a resume, with nothing changed, after a commit, after an edited CLAUDE.md and after a
// new worker contract. Resumes inside the hour in that machine's own transcripts read their context from
// the cache. The hour still decides whether a WAKE is cold (cold-wake-compaction.ts), whatever process
// serves it.
//
// The MECHANISM is not new. `killBroker` + the next input's `resume: true` is exactly what a usage-limit
// resume and a permission-mode change already do in production ("Nothing durable is lost — the
// transcript is on disk and `resume: true` reads it back — beyond the in-memory sub-agents"). This
// module is the DECISION: which threads may be torn down unattended, and when.
//
// SAFETY — it fails CLOSED, everywhere, because the two outcomes are not comparable. A thread wrongly
// left running costs a couple of hundred megabytes. A thread wrongly hibernated destroys whatever the
// maintainer had in flight: the in-memory sub-agents die with the process, a turn mid-tool-call is lost
// with no record of what it was doing, and an approval the daemon is parked on can never be answered.
// So every unknown — no telemetry, no transcript, an unparseable timestamp, an enumeration that threw —
// is a REFUSAL to hibernate, and the predicate below is the union of every "this thread is busy"
// reading frizz already has rather than the minimum that would look sufficient.
import { isDirectSubAgent, type Backend } from "@frizz/shared"
import type { ClaudeLiveWork } from "./backend/claude-agent-sdk-protocol.ts"
import { parseDeliveryLedger } from "./delivery-ledger.ts"
import { isBrokerClaudeRow, type SessionRow } from "./storage.ts"
import type { SessionTelemetry } from "./tailer.ts"

// ---- Which backends hibernate, and how ----------------------------------------------------------
//
// EVERY backend answers here, and the type makes the answer compulsory: a backend added to `Backend`
// without an entry fails typecheck, and one marked `hibernates: true` fails it again until the sweep is
// handed its daemons and its teardown (`HibernationDeps.backends`). Until 2026-12-09 the sweep asked
// "is this a broker Claude row?" and refused everything else, so a backend that was not Claude fell
// outside hibernation with nothing to say so: every Antigravity thread held its `agy acp` (~190 MB) and
// its daemon (~25 MB) until it was archived, 32 of them and ~6.9 GB on the maintainer's Mac on
// 2026-12-08, nine idle for four to eight days.
export type BackendHibernation =
  | { readonly hibernates: true; readonly how: string }
  | { readonly hibernates: false; readonly why: string }

export const BACKEND_HIBERNATION = {
  claude: {
    hibernates: true,
    how: "Retire the thread's broker daemon (the `claude` CLI and its MCP servers). The next input cold-resumes the transcript with `resume: true`.",
  },
  antigravity: {
    hibernates: true,
    how: "Stop the thread's ACP daemon and its `agy acp`. The next input opens a new one and `session/resume`s the pinned session, which restores the conversation and the appended contract (_live_antigravity.mts `resume`).",
  },
  acp: {
    hibernates: false,
    why: "Whether a stopped ACP agent can come back with its conversation is the agent's own `loadSession` capability, and no agent this backend runs has been checked restoring context through it.",
  },
  codex: {
    hibernates: false,
    why: "One `codex app-server` serves every Codex thread in a project, so a resting thread holds no process of its own to give back. That app-server is stopped instead, once none of the project's threads has had anything running in it for the same idle hour (startCodexAppServerRetirement, below).",
  },
  opencode: {
    hibernates: false,
    why: "An OpenCode thread is a session in the person's own `opencode` service, shared by every thread and every other OpenCode client; Frizz started no process for it.",
  },
} as const satisfies { readonly [B in Backend]: BackendHibernation }

/** The backends whose resting threads give their process back. */
export type HibernatingBackend = { [B in Backend]: (typeof BACKEND_HIBERNATION)[B] extends { hibernates: true } ? B : never }[Backend]

/** The backend a row runs on, for this table. A Claude row only hibernates on the broker runtime: a
 *  legacy one has no daemon to retire. */
export function hibernatingBackendOf(row: Pick<SessionRow, "backend" | "claude_runtime">): HibernatingBackend | undefined {
  const backend = (row.backend ?? "claude") as Backend
  const entry = (BACKEND_HIBERNATION as Record<string, BackendHibernation>)[backend]
  if (!entry?.hibernates) return undefined
  if (backend === "claude" && !isBrokerClaudeRow(row)) return undefined
  return backend as HibernatingBackend
}

/** How long a thread rests before its process goes when something may still be open in it (the header). */
export const HIBERNATE_IDLE_MS = 60 * 60_000
/** How long when its process is known to hold nothing but the conversation. Below this the extra wakes
 *  climb faster than the memory falls: at two minutes the same machine saves 0.6 GB more. */
export const HIBERNATE_SETTLED_IDLE_MS = 5 * 60_000
/** How often the sweep looks. Cheap — an in-memory pass over rows frizz already holds. */
export const HIBERNATE_SWEEP_INTERVAL_MS = 60_000
/** A daemon younger than this is never hibernated regardless of its transcript's age: a thread woken
 *  seconds ago still reads as idle for the moment before its first record lands. The delivery-ledger
 *  and turn checks below both catch that too — this is the belt to their braces. */
export const HIBERNATE_MIN_DAEMON_AGE_MS = 5 * 60_000

/** Minutes, from FRIZZ_HIBERNATE_IDLE_MINUTES. A missing/garbage/non-positive value keeps the default
 *  rather than disabling the guard — an operator who wants it off has FRIZZ_HIBERNATE_OFF. */
export function hibernateIdleMs(env: NodeJS.ProcessEnv = process.env): number {
  const minutes = Number(env.FRIZZ_HIBERNATE_IDLE_MINUTES)
  return Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : HIBERNATE_IDLE_MS
}

/** The same setting for a settled thread: an operator who names a rest means it for every thread. */
export function hibernateSettledIdleMs(env: NodeJS.ProcessEnv = process.env): number {
  const minutes = Number(env.FRIZZ_HIBERNATE_IDLE_MINUTES)
  return Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : HIBERNATE_SETTLED_IDLE_MS
}

/** Seconds, from FRIZZ_HIBERNATE_SWEEP_SECONDS. Paired with the threshold above rather than a knob of
 *  its own: a ten-second threshold swept every minute is incoherent, and moving one without the
 *  other is the mistake this exists to make impossible. */
export function hibernateSweepIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  const seconds = Number(env.FRIZZ_HIBERNATE_SWEEP_SECONDS)
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : HIBERNATE_SWEEP_INTERVAL_MS
}

export function hibernationEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.FRIZZ_HIBERNATE_OFF !== "1"
}

/** What a Claude session reports it is running, as a reason to leave its process alone: a Workflow run, a
 *  Monitor, any background task Claude Code counts as work. The tailer reads a thread's shells and
 *  sub-agents off its transcript and none of the others, so without this a thread resting beside a
 *  Workflow was ended with it. A daemon from a build that does not say adds nothing here. */
export function claudeLiveWorkHold(work: ClaudeLiveWork | undefined): HibernationBlock | undefined {
  return work?.tasks.some((task) => !task.ambient) ? "background-tasks" : undefined
}

/** Whether a Claude session said it holds nothing but its conversation (HibernationCandidate.settled). A
 *  remote MCP server does not count against it: what it holds is on its own side of the network. */
export function claudeSettled(work: ClaudeLiveWork | undefined): boolean {
  return work !== undefined && work.tasks.length === 0 && work.mcpServers.length === 0
}

/** Everything one decision reads, gathered by the caller so the decision itself stays pure. */
export interface HibernationCandidate {
  slug: string
  sessionId: string
  row: SessionRow
  /** `undefined` means the tailer has no state for this thread — which is NOT evidence of no work. */
  telemetry: SessionTelemetry | undefined
  /** Interactions still awaiting a human for this exact session (approvals, native asks). Each one is
   *  a promise living INSIDE the daemon; retiring the process leaves it unanswerable forever. */
  pendingInteractions: number
  /** BrokerRecord.createdAt for the daemon under consideration. */
  daemonStartedAtMs: number
  /** When Frizz last handed the agent a message, or saw one being written. The transcript shows a message only once the
   *  agent has read it, and a cold wake takes seconds to get there: a sweep that lands in between would
   *  read the old rest and end the process the message is on its way to. */
  lastInputAtMs?: number
  /** The backend's own reading of work the telemetry above cannot see (a Claude Workflow run, an
   *  Antigravity sub-agent, a schedule inside the agent), or why it cannot read it. Asked LAST, once
   *  nothing cheaper has refused: it may read the transcript. Required, because every caller of the
   *  verdict ends a process, and one that forgot to ask would end that work without a word. */
  runtimeHold: () => HibernationBlock | undefined
  /** Whether the thread's process is KNOWN to hold nothing but its conversation, which is what lets it go
   *  after HIBERNATE_SETTLED_IDLE_MS. Asked after `runtimeHold`. Absent, false and "cannot tell" are one
   *  answer: wait the hour. */
  settled?: () => boolean
}

/** Why a thread was left alone. A string rather than an enum because its only consumer is the log line
 *  an operator greps when they ask why nothing is being reclaimed. */
export type HibernationBlock =
  | "backend-cannot-hibernate"
  | "not-a-broker-thread"
  | "not-attached"
  | "no-resume-handle"
  | "agent-schedule"
  | "archived"
  | "stopped"
  | "no-telemetry"
  | "no-transcript"
  | "turn-in-flight"
  | "awaiting-a-human"
  | "pending-approval"
  | "sub-agents"
  | "background-shells"
  | "background-tasks"
  | "undelivered-input"
  | "daemon-too-young"
  | "no-activity-timestamp"
  | "not-idle-long-enough"

export type HibernationVerdict = { hibernate: true; idleMs: number } | { hibernate: false; blockedBy: HibernationBlock }

/** ISO8601 → epoch ms, or NaN. An unparseable timestamp must never read as "long ago". */
function instant(value: string | null | undefined): number {
  if (!value) return Number.NaN
  const t = Date.parse(value)
  return Number.isFinite(t) ? t : Number.NaN
}

/**
 * When did anything last happen on this thread?
 *
 * The tailer's folded record timestamps, not the transcript file's mtime. The mtime moves for reasons
 * that are not activity (a cache write-back, an editor, a copy) and stands still for one that is (a
 * record written with an older timestamp), whereas `lastActivityAt` is the last timestamped record of
 * ANY kind the fold actually saw — the same reading the board's rest time is derived from, so the sweep
 * and the row the operator is looking at can never disagree about how long a thread has rested.
 *
 * All three are maxed rather than trusting `lastActivityAt` alone: they are independently maintained
 * fields, and taking the newest can only ever make the thread look MORE recently active, which is the
 * safe direction.
 */
export function lastActivityMs(tele: Pick<SessionTelemetry, "lastActivityAt" | "lastAssistantAt" | "lastUserAt">): number {
  const times = [instant(tele.lastActivityAt), instant(tele.lastAssistantAt), instant(tele.lastUserAt)].filter((t) => !Number.isNaN(t))
  return times.length ? Math.max(...times) : Number.NaN
}

/**
 * May this thread's daemon be torn down right now?
 *
 * Ordered cheapest-and-most-decisive first, and every arm is a REFUSAL — there is exactly one way to
 * reach `true`. The three work-in-flight readings are deliberately WIDER than the ones
 * `completionConfirmationHold` (router.ts) uses to gate Mark-as-done, and the difference is the point:
 *
 *  - that gate asks "is a HUMAN about to lose something they can see", and a human who clicks through
 *    it has decided; this asks the same question with NOBODY WATCHING, so `stale` and `rested`
 *    sub-agents count too. A `rested` child means its own fan-out is still running IN-PROCESS, and a
 *    `stale` child is one whose completion signal frizz merely lost.
 *  - a pending permission card is safe to STOP through (the session is ending anyway) and catastrophic
 *    to hibernate through (the session is not — and the promise it is parked on dies unanswered).
 */
export function hibernationVerdict(
  candidate: HibernationCandidate,
  opts: {
    nowMs: number
    idleMs: number
    /** The shorter rest a `settled` thread needs. Left out, every thread waits `idleMs`. */
    settledIdleMs?: number
    minDaemonAgeMs?: number
  },
): HibernationVerdict {
  const { row, telemetry: tele } = candidate
  // Only a backend that runs a process per thread, and can bring the conversation back after it is
  // gone, says yes in BACKEND_HIBERNATION.
  if (!hibernatingBackendOf(row)) return { hibernate: false, blockedBy: "backend-cannot-hibernate" }
  // An archived or stopped row should have no daemon at all; one that does is a leak for
  // releaseSession/the orphan reaper to answer for, not a resting thread to reclaim.
  if (row.state === "archived" || row.archived === 1) return { hibernate: false, blockedBy: "archived" }
  if (row.exited === 1) return { hibernate: false, blockedBy: "stopped" }

  // No state is not evidence of no work. On 2026-08-06 a 566 MB transcript could not be primed, the
  // tailer held NO state for the busiest thread on the machine, a guard read that absence as "nothing
  // running", and retiring the daemon killed seven sub-agents whose reports were never delivered. That
  // is this exact class of decision, and it is why absence refuses here.
  if (!tele) return { hibernate: false, blockedBy: "no-telemetry" }
  // The transcript never materialized, so there is nothing for `resume: true` to read back. Hibernating
  // this thread would not park it — it would strand it.
  if (tele.noTranscript) return { hibernate: false, blockedBy: "no-transcript" }
  if (tele.turn !== "idle") return { hibernate: false, blockedBy: "turn-in-flight" }
  // Each of these is the daemon holding a promise open for a person. The turn check above already
  // covers them in practice (a blocked tool call keeps the turn in flight by construction); they are
  // asked again because "in practice" is not the standard this decision is held to.
  if (tele.permPrompt || tele.pendingAsk) return { hibernate: false, blockedBy: "awaiting-a-human" }
  if (candidate.pendingInteractions > 0) return { hibernate: false, blockedBy: "pending-approval" }
  // DIRECT children only, matching every other thread-state predicate — a descendant always sits under
  // a direct child, so reading the top level loses nothing. Any state counts, unlike the queue rules.
  if (tele.subAgents.some(isDirectSubAgent)) return { hibernate: false, blockedBy: "sub-agents" }
  if (tele.bgShells.length > 0) return { hibernate: false, blockedBy: "background-shells" }
  // A send frizz has accepted but not yet watched land is text sitting in the DAEMON'S queue. Killing
  // the process throws it away, and the ledger row would go on claiming for an hour that the provider
  // holds it — the exact failure the dropped-input diagnostic exists to prevent, caused by frizz itself.
  // A write-ahead `sending` send is a delivery (often a cold resume) in progress right now. A `failed`
  // one does NOT hold the daemon: its words are in the ledger, not the process.
  if (parseDeliveryLedger(row.delivery_ledger).some((d) => d.state === "sending" || d.state === "pending" || d.state === "enqueued" || d.state === "unconfirmed")) {
    return { hibernate: false, blockedBy: "undelivered-input" }
  }
  const minDaemonAge = opts.minDaemonAgeMs ?? HIBERNATE_MIN_DAEMON_AGE_MS
  if (!(opts.nowMs - candidate.daemonStartedAtMs >= minDaemonAge)) return { hibernate: false, blockedBy: "daemon-too-young" }

  const last = lastActivityMs(tele)
  if (Number.isNaN(last)) return { hibernate: false, blockedBy: "no-activity-timestamp" }
  const idle = opts.nowMs - Math.max(last, candidate.lastInputAtMs ?? 0)
  if (idle < Math.min(opts.settledIdleMs ?? opts.idleMs, opts.idleMs)) return { hibernate: false, blockedBy: "not-idle-long-enough" }
  const held = candidate.runtimeHold()
  if (held) return { hibernate: false, blockedBy: held }
  if (idle < opts.idleMs && candidate.settled?.() !== true) return { hibernate: false, blockedBy: "not-idle-long-enough" }
  return { hibernate: true, idleMs: idle }
}

/** One hibernating backend's part in the sweep. */
export interface HibernationBackendDeps {
  /** Every live per-thread daemon this backend has under the project's state dir. */
  liveDaemons: () => { sessionId: string; createdAt: string }[]
  /** Tear the daemon down. Returns whether a live one was actually retired. */
  retire: (input: { threadSlug: string; sessionId: string; reason: "hibernate" }) => boolean
  /** HibernationCandidate.runtimeHold, for one row. */
  runtimeHold: (row: SessionRow) => HibernationBlock | undefined
  /** HibernationCandidate.lastInputAtMs, for one row. */
  lastInputAt?: (row: SessionRow) => number | undefined
  /** HibernationCandidate.settled, for one row. Required: a backend that cannot tell says so here. */
  settled: (row: SessionRow) => boolean
  /** Whether this row's process is down, and bringing it back would only bring it back (thread-typing.ts). */
  asleep: (row: SessionRow) => boolean
  /** Bring it back with nothing to say to it yet: the process the row's next message would have started. */
  wake: (row: SessionRow) => Promise<void>
}

export interface HibernationDeps {
  /** Every backend that hibernates, by name: `null` when its bridge is not running here. A required
   *  key, so a backend marked `hibernates: true` cannot be left out of the sweep by accident. */
  backends: { readonly [B in HibernatingBackend]: HibernationBackendDeps | null }
  /** This project's registry rows, by session id. */
  rows: () => readonly SessionRow[]
  telemetry: (slug: string) => SessionTelemetry | undefined
  /** How many interactions still await a human on this exact session. */
  pendingInteractions: (slug: string, sessionId: string) => number
  /** When someone was last writing to this session (thread-typing.ts). It keeps a thread awake as a message
   *  does: the process was started for the one being written. */
  typedAt?: (sessionId: string) => number | undefined
  now?: () => number
  idleMs?: number
  settledIdleMs?: number
  minDaemonAgeMs?: number
  log?: (msg: string) => void
}

export interface HibernationResult {
  /** Threads whose daemon was torn down this pass. */
  hibernated: { slug: string; idleMs: number }[]
  /** Why each live daemon was left alone — the answer to "why is nothing being reclaimed". */
  blocked: { slug: string; blockedBy: HibernationBlock }[]
}

/** One sweep: enumerate live daemons → decide each → retire the ones that qualify. Never throws, and
 *  every enumeration failure reclaims NOTHING rather than guessing (fail closed, exactly like the
 *  orphan reaper's). */
export function sweepHibernationOnce(deps: HibernationDeps): HibernationResult {
  const nowMs = deps.now?.() ?? Date.now()
  const idleMs = deps.idleMs ?? hibernateIdleMs()
  const settledIdleMs = deps.settledIdleMs ?? hibernateSettledIdleMs()
  const empty: HibernationResult = { hibernated: [], blocked: [] }

  const daemons: { backend: HibernatingBackend; port: HibernationBackendDeps; sessionId: string; createdAt: string }[] = []
  let rows: readonly SessionRow[]
  try {
    for (const [backend, port] of Object.entries(deps.backends) as [HibernatingBackend, HibernationBackendDeps | null][]) {
      if (!port) continue
      for (const daemon of port.liveDaemons()) daemons.push({ backend, port, ...daemon })
    }
    rows = deps.rows()
  } catch {
    return empty // cannot see the board ⇒ touch nothing
  }
  if (daemons.length === 0) return empty
  const bySessionId = new Map(rows.map((row) => [row.session_id, row]))

  const result: HibernationResult = { hibernated: [], blocked: [] }
  for (const daemon of daemons) {
    const row = bySessionId.get(daemon.sessionId)
    // A daemon with no registry row belongs to nothing this project can reason about — another
    // project's state dir would not be enumerated here, so this is a row that was hard-deleted out from
    // under a running daemon. That is the orphan reaper's business, not a rest to reclaim.
    if (!row) continue
    // Daemons of one KIND can serve rows of several backends (an ACP agent and an Antigravity agent live
    // in the same daemon directory). Each row is decided once, by the port of its own backend; a row of
    // a backend that does not hibernate is reported as such, once.
    const rowBackend = hibernatingBackendOf(row)
    if (rowBackend !== daemon.backend) {
      if (!rowBackend && !result.blocked.some((b) => b.slug === row.slug)) result.blocked.push({ slug: row.slug, blockedBy: "backend-cannot-hibernate" })
      continue
    }
    let verdict: HibernationVerdict
    try {
      verdict = hibernationVerdict(
        {
          slug: row.slug,
          sessionId: daemon.sessionId,
          row,
          telemetry: deps.telemetry(row.slug),
          // A store that cannot be read answers "there might be one", never "there is none".
          pendingInteractions: (() => { try { return deps.pendingInteractions(row.slug, daemon.sessionId) } catch { return 1 } })(),
          daemonStartedAtMs: instant(daemon.createdAt),
          lastInputAtMs: Math.max(daemon.port.lastInputAt?.(row) ?? 0, deps.typedAt?.(daemon.sessionId) ?? 0),
          runtimeHold: () => daemon.port.runtimeHold(row),
          settled: () => daemon.port.settled(row),
        },
        { nowMs, idleMs, settledIdleMs, minDaemonAgeMs: deps.minDaemonAgeMs },
      )
    } catch {
      continue // a decision that threw decided nothing
    }
    if (!verdict.hibernate) {
      result.blocked.push({ slug: row.slug, blockedBy: verdict.blockedBy })
      continue
    }
    let retired = false
    try {
      retired = daemon.port.retire({ threadSlug: row.slug, sessionId: daemon.sessionId, reason: "hibernate" })
    } catch {
      continue
    }
    if (retired) result.hibernated.push({ slug: row.slug, idleMs: verdict.idleMs })
  }
  if (result.hibernated.length) {
    const detail = result.hibernated
      .map(({ slug, idleMs: ms }) => `${slug} (idle ${Math.round(ms / 60_000)}m)`)
      .join(", ")
    deps.log?.(
      `hibernate: retired ${result.hibernated.length} idle worker daemon(s); each wakes on its next input by resuming its session: ${detail}`,
    )
  }
  return result
}

/** Start the periodic sweep. Returns a stop handle. The timer is unref'd — housekeeping never holds
 *  the event loop open. Deliberately NO startup sweep, unlike the orphan reaper: at boot the tailer has
 *  not primed yet, so every thread would read `no-telemetry` and the pass would be pure noise. */
export function startThreadHibernator(deps: HibernationDeps & { intervalMs?: number }): () => void {
  const intervalMs = deps.intervalMs ?? hibernateSweepIntervalMs()
  const timer = setInterval(() => {
    try {
      sweepHibernationOnce(deps)
    } catch {
      // never let a sweep error escape the timer
    }
  }, intervalMs)
  timer.unref?.()
  return () => clearInterval(timer)
}

// ---- Why Codex does not hibernate, and what is reclaimed instead ---------------------------------
//
// ONE `codex app-server` serves every Codex thread in a PROJECT, so there is no per-thread process to
// reclaim, and the per-thread cost inside it (the model session) has no teardown verb the bridge
// exposes. What there is to reclaim is the app-server itself. Detached so that a turn outlives a Frizz
// restart, it had nothing that ended it: on 2026-12-17 the maintainer's Mac held 23 of them, up to five
// days old and 1.6 GB together, 15 in projects with no open Codex thread and 9 in projects that had
// never had one (the prompt box's skills and MCP readings had started those).
//
// So the bridge stops a project's app-server once nothing has run in it for HIBERNATE_IDLE_MS, under a
// hold as wide as the hibernation verdict above: a turn in flight, a background command, an approval
// waiting on a person, an MCP sign-in waiting on the browser, an operation mid-flight
// (CodexAppServerBridge.appServerHold). The next turn starts a new one and resumes its thread from the
// rollout, as every Codex thread already does after the Mac restarts. The hour is the hibernator's,
// so one setting governs both (FRIZZ_HIBERNATE_OFF, FRIZZ_HIBERNATE_IDLE_MINUTES). It stays at the hour
// where a Claude thread goes at five minutes, because this process does hold more than conversations:
// code mode keeps the variables a thread's earlier code left behind in a helper that dies with it, and
// nothing in the app-server's protocol says whether any thread has some. Stopping it at five minutes
// would have given back about 0.5 GB on the same machine.

/** The part of the Codex bridge the sweep drives (CodexAppServerBridge.retireIfIdle). */
export interface CodexAppServerRetiree {
  retireIfIdle: (idleMs: number) => Promise<{ retired: true; idleMs: number } | { retired: false; heldBy: string }>
}

/** Start the periodic look at one project's Codex app-server. Returns a stop handle; the timer is
 *  unref'd, like the hibernator's. */
export function startCodexAppServerRetirement(deps: {
  bridge: CodexAppServerRetiree
  idleMs?: number
  intervalMs?: number
  log?: (msg: string) => void
}): () => void {
  const idleMs = deps.idleMs ?? hibernateIdleMs()
  const timer = setInterval(() => {
    void deps.bridge.retireIfIdle(idleMs).then((result) => {
      if (result.retired) deps.log?.(`hibernate: stopped the project's idle Codex app-server (idle ${(result.idleMs / 3_600_000).toFixed(1)}h); the next Codex turn starts a new one`)
    }, () => undefined)
  }, deps.intervalMs ?? hibernateSweepIntervalMs())
  timer.unref?.()
  return () => clearInterval(timer)
}
