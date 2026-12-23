import assert from "node:assert/strict"
import { test } from "node:test"
import { Backend, THREAD_TYPING_EVERY_MS } from "@frizz/shared"
import type { SessionRow } from "./storage.ts"
import type { SessionTelemetry } from "./tailer.ts"
import {
  BACKEND_HIBERNATION,
  HIBERNATE_IDLE_MS,
  HIBERNATE_SETTLED_IDLE_MS,
  HIBERNATE_SWEEP_INTERVAL_MS,
  claudeLiveWorkHold,
  claudeSettled,
  hibernateIdleMs,
  hibernateSettledIdleMs,
  hibernateSweepIntervalMs,
  hibernationEnabled,
  hibernatingBackendOf,
  hibernationVerdict,
  lastActivityMs,
  sweepHibernationOnce,
  type HibernationBackendDeps,
  type HibernationCandidate,
} from "./thread-hibernation.ts"

const NOW = Date.parse("2026-08-19T12:00:00.000Z")
const TWO_HOURS_AGO = new Date(NOW - 2 * 60 * 60_000).toISOString()
const TEN_MINUTES_AGO = new Date(NOW - 10 * 60_000).toISOString()
const DAEMON_STARTED = NOW - 3 * 60 * 60_000

function row(over: Partial<SessionRow> = {}): SessionRow {
  return {
    slug: "fix-the-queue", session_id: "sess-1", backend: "claude", claude_runtime: "broker",
    state: "open", archived: 0, exited: 0, delivery_ledger: null,
    ...over,
  } as SessionRow
}

function tele(over: Partial<SessionTelemetry> = {}): SessionTelemetry {
  return {
    turn: "idle", permPrompt: false, subAgents: [], bgShells: [], pendingQuestion: false,
    lastActivityAt: TWO_HOURS_AGO,
    ...over,
  } as SessionTelemetry
}

function candidate(over: Partial<HibernationCandidate> = {}): HibernationCandidate {
  return {
    slug: "fix-the-queue", sessionId: "sess-1", row: row(), telemetry: tele(),
    pendingInteractions: 0, daemonStartedAtMs: DAEMON_STARTED, runtimeHold: () => undefined,
    ...over,
  }
}

const decide = (over: Partial<HibernationCandidate> = {}, idleMs = HIBERNATE_IDLE_MS) =>
  hibernationVerdict(candidate(over), { nowMs: NOW, idleMs })

/** The only shape that reaches `true`. Everything below is a way of losing it. */
test("a broker thread resting past the threshold with nothing outstanding hibernates", () => {
  const verdict = decide()
  assert.equal(verdict.hibernate, true)
  assert.equal(verdict.hibernate && Math.round(verdict.idleMs / 60_000), 120)
})

const restingFor = (minutes: number) => ({ telemetry: tele({ lastActivityAt: new Date(NOW - minutes * 60_000).toISOString() }) })
const decideDefault = (over: Partial<HibernationCandidate>) =>
  hibernationVerdict(candidate(over), { nowMs: NOW, idleMs: HIBERNATE_IDLE_MS, settledIdleMs: HIBERNATE_SETTLED_IDLE_MS })

// THE MEMORY A RESTING THREAD HOLDS COMES BACK IN MINUTES. If this rule goes back to one threshold, a
// board of 60 loaded threads holds about 3 GB more (measured 2026-12-22).
test("a thread whose process holds nothing but its conversation sleeps after five minutes", () => {
  assert.equal(HIBERNATE_SETTLED_IDLE_MS, 5 * 60_000)
  assert.deepEqual(decideDefault({ ...restingFor(4), settled: () => true }), { hibernate: false, blockedBy: "not-idle-long-enough" })
  assert.equal(decideDefault({ ...restingFor(6), settled: () => true }).hibernate, true)
})

test("a thread that holds something else, or cannot say, waits the hour", () => {
  for (const settled of [() => false, undefined]) {
    assert.deepEqual(decideDefault({ ...restingFor(59), settled }), { hibernate: false, blockedBy: "not-idle-long-enough" })
    assert.equal(decideDefault({ ...restingFor(61), settled }).hibernate, true)
  }
})

test("only a Claude session that says it runs nothing is settled, and only real work holds it past the hour", () => {
  const workflow = { taskId: "wf-1", taskType: "local_workflow" }
  const watcher = { taskId: "watch-1", ambient: true }
  assert.equal(claudeSettled({ tasks: [], mcpServers: [] }), true)
  for (const work of [undefined, { tasks: [workflow], mcpServers: [] }, { tasks: [watcher], mcpServers: [] }, { tasks: [], mcpServers: ["browser"] }]) {
    assert.equal(claudeSettled(work), false, JSON.stringify(work))
  }
  assert.equal(claudeLiveWorkHold({ tasks: [watcher, workflow], mcpServers: [] }), "background-tasks")
  for (const work of [undefined, { tasks: [], mcpServers: ["browser"] }, { tasks: [watcher], mcpServers: [] }]) {
    assert.equal(claudeLiveWorkHold(work), undefined, JSON.stringify(work))
  }
})

test("60 minutes is the rest for everything else", () => {
  assert.equal(HIBERNATE_IDLE_MS, 60 * 60_000)
  const almost = { telemetry: tele({ lastActivityAt: new Date(NOW - 59 * 60_000).toISOString() }) }
  assert.deepEqual(decide(almost), { hibernate: false, blockedBy: "not-idle-long-enough" })
  const past = { telemetry: tele({ lastActivityAt: new Date(NOW - 61 * 60_000).toISOString() }) }
  assert.equal(decide(past).hibernate, true)
})

// EVERY unknown is a refusal. A thread wrongly left running costs 504 MB; a thread wrongly hibernated
// costs the maintainer's in-flight work, and the two are not comparable.
test("fails CLOSED on anything it cannot see", () => {
  // The 2026-08-06 shape: the tailer could not prime a 566 MB transcript, held no state for the busiest
  // thread on the machine, and a guard read that absence as "nothing running".
  assert.deepEqual(decide({ telemetry: undefined }), { hibernate: false, blockedBy: "no-telemetry" })
  // Nothing for `resume: true` to read back — hibernating this would strand it, not park it.
  assert.deepEqual(decide({ telemetry: tele({ noTranscript: true }) }), { hibernate: false, blockedBy: "no-transcript" })
  // A timestamp that will not parse must never read as "long ago".
  assert.deepEqual(
    decide({ telemetry: tele({ lastActivityAt: "not a date", lastAssistantAt: undefined, lastUserAt: undefined }) }),
    { hibernate: false, blockedBy: "no-activity-timestamp" },
  )
})

test("a turn in flight is never torn down", () => {
  assert.deepEqual(decide({ telemetry: tele({ turn: "in-flight" }) }), { hibernate: false, blockedBy: "turn-in-flight" })
})

// Each of these is a promise living inside the daemon. Retiring the process leaves it unanswerable.
test("a thread the daemon is holding open for a human is never torn down", () => {
  assert.deepEqual(decide({ telemetry: tele({ permPrompt: true }) }), { hibernate: false, blockedBy: "awaiting-a-human" })
  assert.deepEqual(
    decide({ telemetry: tele({ pendingAsk: { id: "ask-1", title: "pick one", kind: "select", questions: [] } as unknown as SessionTelemetry["pendingAsk"] }) }),
    { hibernate: false, blockedBy: "awaiting-a-human" },
  )
  assert.deepEqual(decide({ pendingInteractions: 1 }), { hibernate: false, blockedBy: "pending-approval" })
})

// WIDER than completionConfirmationHold's `running`-only filter, on purpose: that gate asks whether a
// HUMAN is about to lose something they can see, and a human who clicks through it has decided. This
// runs with nobody watching.
test("a sub-agent in ANY state blocks hibernation, including stale and rested", () => {
  for (const state of ["running", "stale", "rested"] as const) {
    assert.deepEqual(
      decide({ telemetry: tele({ subAgents: [{ label: "child", startedAt: TWO_HOURS_AGO, state, id: "t1" }] }) }),
      { hibernate: false, blockedBy: "sub-agents" },
      `a ${state} sub-agent must block`,
    )
  }
  // A DESCENDANT is surfaced for rendering and always sits under a direct child, so it is not read here.
  assert.equal(
    decide({ telemetry: tele({ subAgents: [{ label: "grandchild", startedAt: TWO_HOURS_AGO, state: "running", id: "t2", depth: 2 }] }) }).hibernate,
    true,
  )
})

test("a background shell blocks hibernation", () => {
  assert.deepEqual(
    decide({ telemetry: tele({ bgShells: [{ id: "s1", state: "running" }] as SessionTelemetry["bgShells"] }) }),
    { hibernate: false, blockedBy: "background-shells" },
  )
})

// THE COMMAND WATCH EXISTS FOR THIS CASE (2026-10-11). The same wait — "tell me when npm serves the
// version" — rested on two ways: a polling loop in a background shell pins the daemon (three threads idle
// 1h47m–21h held ~750 MB that way on the maintainer's machine), while a `frizzctl watch-command` rest has
// nothing of the thread's running, because the SERVER runs the check. The verdict reads no registry, so a
// rest on a command watch is an ordinary rest, and the wake that ends it cold-resumes the transcript.
test("a rest on a command watch hibernates where the same wait in a polling shell cannot", () => {
  const fence = (hints: { kind: "shell" | "command" | "status" | "for"; value: string }[]) =>
    ({ kind: "awaiting" as const, body: "", hints })
  const pollingShell = tele({
    bgShells: [{ id: "toolu_poll", taskId: "bpoll1", label: "until npm view frizz@0.13.12 version; do sleep 300; done", state: "running" }] as SessionTelemetry["bgShells"],
    lastFence: fence([{ kind: "shell", value: "bpoll1" }, { kind: "status", value: "watching" }, { kind: "for", value: "6h" }]),
  })
  assert.deepEqual(decide({ telemetry: pollingShell }), { hibernate: false, blockedBy: "background-shells" })
  const commandWatch = tele({
    lastFence: fence([{ kind: "command", value: "cmw_0123456789ab" }, { kind: "status", value: "watching" }, { kind: "for", value: "6h" }]),
  })
  assert.equal(decide({ telemetry: commandWatch }).hibernate, true)
})

// Text frizz accepted but has not watched land is sitting in the DAEMON'S queue. Killing the process
// throws it away, and the ledger row would go on claiming for an hour that the provider holds it.
test("an undelivered send blocks hibernation", () => {
  for (const state of ["pending", "enqueued", "unconfirmed"]) {
    const ledger = JSON.stringify([{ id: "d1", text: "carry on", at: TWO_HOURS_AGO, updatedAt: TWO_HOURS_AGO, state }])
    assert.deepEqual(
      decide({ row: row({ delivery_ledger: ledger }) }),
      { hibernate: false, blockedBy: "undelivered-input" },
      `a ${state} delivery must block`,
    )
  }
  // A cancelled tombstone is not an outstanding send.
  const cancelled = JSON.stringify([{ id: "d1", text: "carry on", at: TWO_HOURS_AGO, updatedAt: TWO_HOURS_AGO, state: "cancelled" }])
  assert.equal(decide({ row: row({ delivery_ledger: cancelled }) }).hibernate, true)
})

// A thread woken seconds ago reads as idle for the moment before its first record lands.
test("a freshly forked daemon is left alone however old its transcript is", () => {
  assert.deepEqual(decide({ daemonStartedAtMs: NOW - 30_000 }), { hibernate: false, blockedBy: "daemon-too-young" })
  // An unparseable createdAt is an unknown, and an unknown is a refusal.
  assert.deepEqual(decide({ daemonStartedAtMs: Number.NaN }), { hibernate: false, blockedBy: "daemon-too-young" })
})

test("a row that is not a resting thread of a hibernating backend is not this sweep's business", () => {
  assert.deepEqual(decide({ row: row({ backend: "codex", codex_runtime: "app-server" }) }), { hibernate: false, blockedBy: "backend-cannot-hibernate" })
  assert.deepEqual(decide({ row: row({ backend: "opencode" }) }), { hibernate: false, blockedBy: "backend-cannot-hibernate" })
  assert.deepEqual(decide({ row: row({ backend: "acp" }) }), { hibernate: false, blockedBy: "backend-cannot-hibernate" })
  // A Claude row off the broker has no daemon whose death `resume: true` recovers.
  assert.deepEqual(decide({ row: row({ claude_runtime: null }) }), { hibernate: false, blockedBy: "backend-cannot-hibernate" })
  assert.deepEqual(decide({ row: row({ state: "archived" }) }), { hibernate: false, blockedBy: "archived" })
  assert.deepEqual(decide({ row: row({ archived: 1 }) }), { hibernate: false, blockedBy: "archived" })
  assert.deepEqual(decide({ row: row({ exited: 1 }) }), { hibernate: false, blockedBy: "stopped" })
})

// ---- every backend answers ------------------------------------------------------------------------

// The category this ends: a check written for one backend, so every other backend fell outside it with
// nothing to say so. The table is typed over `Backend`; this pins the runtime side of the same promise.
test("every backend declares whether it hibernates, with its reason", () => {
  assert.deepEqual(Object.keys(BACKEND_HIBERNATION).sort(), [...Backend.options].sort())
  for (const entry of Object.values(BACKEND_HIBERNATION)) {
    const text = entry.hibernates ? entry.how : entry.why
    assert.ok(text.length > 40, "each answer says how, or why not")
  }
  assert.equal(hibernatingBackendOf({ backend: "antigravity", claude_runtime: null }), "antigravity")
  assert.equal(hibernatingBackendOf({ backend: "claude", claude_runtime: "broker" }), "claude")
  assert.equal(hibernatingBackendOf({ backend: "codex", claude_runtime: null }), undefined)
})

test("an Antigravity thread resting past the threshold with nothing outstanding hibernates", () => {
  const verdict = decide({ row: row({ backend: "antigravity", claude_runtime: null }) })
  assert.equal(verdict.hibernate, true)
})

// The shared guards run first; the backend's own reading is asked only once they have all passed, since
// it may read the transcript.
test("the backend's own hold refuses, and is asked only after every shared guard passed", () => {
  const agy = row({ backend: "antigravity", claude_runtime: null })
  for (const held of ["sub-agents", "agent-schedule", "background-shells", "not-attached", "no-resume-handle"] as const) {
    assert.deepEqual(decide({ row: agy, runtimeHold: () => held }), { hibernate: false, blockedBy: held })
  }
  let asked = 0
  const hold = () => { asked++; return undefined }
  decide({ row: agy, runtimeHold: hold, telemetry: tele({ turn: "in-flight" }) })
  decide({ row: agy, runtimeHold: hold, telemetry: tele({ lastActivityAt: TEN_MINUTES_AGO }) })
  assert.equal(asked, 0)
  assert.equal(decide({ row: agy, runtimeHold: hold }).hibernate, true)
  assert.equal(asked, 1)
})

// The newest of the three can only ever make a thread look MORE recently active, which is the safe
// direction. `lastActivityAt` alone would have called this thread two hours idle.
test("idle age takes the NEWEST activity reading, not just lastActivityAt", () => {
  assert.equal(lastActivityMs(tele({ lastUserAt: TEN_MINUTES_AGO })), Date.parse(TEN_MINUTES_AGO))
  assert.deepEqual(
    decide({ telemetry: tele({ lastUserAt: TEN_MINUTES_AGO }) }),
    { hibernate: false, blockedBy: "not-idle-long-enough" },
  )
})

// The transcript shows a message once the agent has read it. Until then a thread that was just woken reads
// exactly like the rested one it was, and the wake would be ended seconds after it began.
test("a message Frizz has just handed over counts as activity before the transcript shows it", () => {
  assert.equal(decideDefault({ ...restingFor(30), settled: () => true, lastInputAtMs: NOW - 3_000 }).hibernate, false)
  assert.equal(decideDefault({ ...restingFor(30), settled: () => true, lastInputAtMs: NOW - 31 * 60_000 }).hibernate, true)
})

// ---- the sweep ------------------------------------------------------------------------------------

type SweepOver = Partial<Omit<Parameters<typeof sweepHibernationOnce>[0], "backends">> & {
  liveDaemons?: HibernationBackendDeps["liveDaemons"]
  retire?: HibernationBackendDeps["retire"]
  runtimeHold?: HibernationBackendDeps["runtimeHold"]
  lastInputAt?: HibernationBackendDeps["lastInputAt"]
  settled?: HibernationBackendDeps["settled"]
  antigravity?: HibernationBackendDeps | null
}

/** The half of a port only thread-typing.ts uses. */
const NEVER_WOKEN = { asleep: () => { throw new Error("a sweep never asks") }, wake: () => { throw new Error("a sweep never wakes") } }

function sweepDeps(over: SweepOver = {}) {
  const retired: { threadSlug: string; sessionId: string; reason: string }[] = []
  const { liveDaemons, retire, runtimeHold, lastInputAt, settled, antigravity, ...rest } = over
  const deps = {
    backends: {
      claude: {
        liveDaemons: liveDaemons ?? (() => [{ sessionId: "sess-1", createdAt: new Date(DAEMON_STARTED).toISOString() }]),
        retire: retire ?? ((input: { threadSlug: string; sessionId: string; reason: "hibernate" }) => { retired.push(input); return true }),
        runtimeHold: runtimeHold ?? (() => undefined),
        settled: settled ?? (() => false),
        ...NEVER_WOKEN,
        ...(lastInputAt ? { lastInputAt } : {}),
      },
      antigravity: antigravity ?? null,
    },
    rows: () => [row()],
    telemetry: () => tele(),
    pendingInteractions: () => 0,
    now: () => NOW,
    idleMs: HIBERNATE_IDLE_MS,
    ...rest,
  }
  return { deps, retired }
}

test("the sweep retires exactly the qualifying daemons, naming hibernation as the reason", () => {
  const { deps, retired } = sweepDeps()
  const result = sweepHibernationOnce(deps)
  assert.deepEqual(result.hibernated.map((h) => h.slug), ["fix-the-queue"])
  assert.deepEqual(retired, [{ threadSlug: "fix-the-queue", sessionId: "sess-1", reason: "hibernate" }])
})

test("the sweep puts a settled thread to sleep in minutes, and never one with a workflow running", () => {
  const telemetry = () => tele({ lastActivityAt: TEN_MINUTES_AGO })
  assert.equal(sweepHibernationOnce(sweepDeps({ telemetry }).deps).hibernated.length, 0)
  assert.equal(sweepHibernationOnce(sweepDeps({ telemetry, settled: () => true }).deps).hibernated.length, 1)
  assert.equal(sweepHibernationOnce(sweepDeps({ telemetry, settled: () => true, lastInputAt: () => NOW - 1_000 }).deps).hibernated.length, 0)
  const { deps, retired } = sweepDeps({ runtimeHold: () => "background-tasks" })
  assert.deepEqual(sweepHibernationOnce(deps).blocked, [{ slug: "fix-the-queue", blockedBy: "background-tasks" }])
  assert.deepEqual(retired, [])
})

// A page says so every THREAD_TYPING_EVERY_MS while they write: a longer gap than the rest would put the
// thread to sleep under them.
test("a thread someone is writing to stays awake, and sleeps once they have stopped for as long as any other", () => {
  assert.ok(THREAD_TYPING_EVERY_MS < HIBERNATE_SETTLED_IDLE_MS)
  const typed = (msAgo: number) => sweepHibernationOnce(sweepDeps({ telemetry: () => tele({ lastActivityAt: TWO_HOURS_AGO }), settled: () => true, typedAt: () => NOW - msAgo }).deps)
  assert.equal(typed(THREAD_TYPING_EVERY_MS).hibernated.length, 0)
  assert.equal(typed(HIBERNATE_SETTLED_IDLE_MS).hibernated.length, 1)
})

test("a daemon whose registry row is gone is left to the orphan reaper", () => {
  const { deps, retired } = sweepDeps({ rows: () => [] })
  assert.deepEqual(sweepHibernationOnce(deps).hibernated, [])
  assert.deepEqual(retired, [])
})

// A sweep that cannot see the board reclaims nothing rather than guessing — the orphan reaper's rule.
test("every enumeration failure reclaims NOTHING", () => {
  for (const broken of [
    { liveDaemons: () => { throw new Error("ps failed") } },
    { rows: () => { throw new Error("db locked") } },
    { telemetry: () => { throw new Error("tailer threw") } },
  ]) {
    const { deps, retired } = sweepDeps(broken as never)
    assert.deepEqual(sweepHibernationOnce(deps).hibernated, [])
    assert.deepEqual(retired, [])
  }
})

// "There might be an approval" is the only honest answer from a store that will not answer.
test("an interaction store that throws blocks hibernation rather than reading as zero", () => {
  const { deps, retired } = sweepDeps({ pendingInteractions: () => { throw new Error("db locked") } })
  assert.deepEqual(sweepHibernationOnce(deps).blocked, [{ slug: "fix-the-queue", blockedBy: "pending-approval" }])
  assert.deepEqual(retired, [])
})

test("a retire that finds no live daemon is not counted as a hibernation", () => {
  const { deps } = sweepDeps({ retire: () => false })
  assert.deepEqual(sweepHibernationOnce(deps).hibernated, [])
})

// An ACP agent and an Antigravity agent live in the same daemon directory, so the Antigravity port
// enumerates both. Each row is retired only through the port of its own backend.
test("the sweep retires an Antigravity daemon through its own port, and never a plain ACP one", () => {
  const agyRetired: string[] = []
  const at = new Date(DAEMON_STARTED).toISOString()
  const { deps, retired } = sweepDeps({
    liveDaemons: () => [],
    antigravity: {
      liveDaemons: () => [{ sessionId: "agy-1", createdAt: at }, { sessionId: "acp-1", createdAt: at }],
      retire: ({ threadSlug }) => { agyRetired.push(threadSlug); return true },
      runtimeHold: () => undefined,
      settled: () => false,
      ...NEVER_WOKEN,
    },
    rows: () => [
      row({ slug: "agy-thread", session_id: "agy-1", backend: "antigravity", claude_runtime: null }),
      row({ slug: "acp-thread", session_id: "acp-1", backend: "acp", claude_runtime: null }),
    ],
  })
  const result = sweepHibernationOnce(deps)
  assert.deepEqual(result.hibernated.map((h) => h.slug), ["agy-thread"])
  assert.deepEqual(result.blocked, [{ slug: "acp-thread", blockedBy: "backend-cannot-hibernate" }])
  assert.deepEqual(agyRetired, ["agy-thread"])
  assert.deepEqual(retired, [])
})

test("an Antigravity port's hold keeps its thread awake", () => {
  const { deps } = sweepDeps({
    liveDaemons: () => [],
    antigravity: {
      liveDaemons: () => [{ sessionId: "agy-1", createdAt: new Date(DAEMON_STARTED).toISOString() }],
      retire: () => { throw new Error("must not retire") },
      runtimeHold: () => "sub-agents",
      settled: () => true,
      ...NEVER_WOKEN,
    },
    rows: () => [row({ slug: "agy-thread", session_id: "agy-1", backend: "antigravity", claude_runtime: null })],
  })
  assert.deepEqual(sweepHibernationOnce(deps), { hibernated: [], blocked: [{ slug: "agy-thread", blockedBy: "sub-agents" }] })
})

test("the sweep reports why each thread was left alone", () => {
  const { deps } = sweepDeps({ telemetry: () => tele({ turn: "in-flight" }) })
  assert.deepEqual(sweepHibernationOnce(deps).blocked, [{ slug: "fix-the-queue", blockedBy: "turn-in-flight" }])
})

// ---- configuration --------------------------------------------------------------------------------

test("the threshold and the kill switch read from the environment", () => {
  assert.equal(hibernateIdleMs({}), HIBERNATE_IDLE_MS)
  assert.equal(hibernateIdleMs({ FRIZZ_HIBERNATE_IDLE_MINUTES: "5" }), 5 * 60_000)
  // One setting, both rests: an operator who asks for two hours gets two hours on every thread.
  assert.equal(hibernateSettledIdleMs({}), HIBERNATE_SETTLED_IDLE_MS)
  assert.equal(hibernateSettledIdleMs({ FRIZZ_HIBERNATE_IDLE_MINUTES: "120" }), 120 * 60_000)
  // Garbage keeps the default rather than disabling the guard — off is FRIZZ_HIBERNATE_OFF's job.
  assert.equal(hibernateIdleMs({ FRIZZ_HIBERNATE_IDLE_MINUTES: "nonsense" }), HIBERNATE_IDLE_MS)
  assert.equal(hibernateIdleMs({ FRIZZ_HIBERNATE_IDLE_MINUTES: "0" }), HIBERNATE_IDLE_MS)
  assert.equal(hibernateIdleMs({ FRIZZ_HIBERNATE_IDLE_MINUTES: "-3" }), HIBERNATE_IDLE_MS)
  assert.equal(hibernateSweepIntervalMs({}), HIBERNATE_SWEEP_INTERVAL_MS)
  assert.equal(hibernateSweepIntervalMs({ FRIZZ_HIBERNATE_SWEEP_SECONDS: "20" }), 20_000)
  assert.equal(hibernateSweepIntervalMs({ FRIZZ_HIBERNATE_SWEEP_SECONDS: "nope" }), HIBERNATE_SWEEP_INTERVAL_MS)
  assert.equal(hibernationEnabled({}), true)
  assert.equal(hibernationEnabled({ FRIZZ_HIBERNATE_OFF: "1" }), false)
})
