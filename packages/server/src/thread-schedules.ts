import { describeCron, nextCronRun, parseCron, runAt, type ScheduleView } from "@frizz/shared"
import type { Storage, ThreadScheduleRow } from "./storage.ts"

// SCHEDULED THREADS (2026-12-05): the runner. A schedule is a prompt and a cron cadence (storage.ts
// `thread_schedule`); each time it comes due this opens a FRESH thread with that prompt, through the same
// dispatch a human's prompt box uses. A Goal re-prompts the SAME thread; a schedule never does.
//
// ONE RUNNER PER OPEN PROJECT, built by that project's router (router.ts createRouter) and ended with its
// context, beside the router's other sweeps. It lives there rather than beside the wake scheduler in
// context.ts because a run IS a dispatch: the router owns the audit trail a dispatch writes and the
// project's new-thread profile an unprofiled schedule runs on, and a second copy of either would drift.
//
// WHEN IT LOOKS. It sleeps until the nearest `next_run_at` through `runAt` (run-at.ts: a bare timer can
// wake before the clock reads its instant), re-arms after every pass, and is kicked whenever a schedule
// is written. A slow sweep backs that up, because a timer is measured on a clock that stops while the
// machine sleeps: a laptop that wakes past a run hears about it within a minute, not a sleep's length late.
//
// AT MOST ONCE. A due run is CLAIMED first: one compare-and-set moves `next_run_at` to the next run after
// NOW and stamps `last_run_at` (storage claimScheduleRun), and only the caller whose claim landed
// dispatches. Two runners, or a pass racing a restart, cannot both open a thread for one run, and a crash
// between the claim and the dispatch drops that run rather than doubling it, which is the right way to
// fail for something that spends a model's turn.
//
// MISSED RUNS. A server that was down across several runs makes ONE catch-up run when it comes back, then
// the next run after now: the claim always moves to the next run after now, never to the next one after
// the run it missed. Nobody wants five triage threads at once because the laptop was shut over a weekend.
//
// A FAILED DISPATCH (signed out, a runtime missing) is recorded as `last_error` and logged, and the
// schedule stays enabled: the next run tries again, and the human sees why this one did not happen.

/** How often the runner looks even when no timer is due — see WHEN IT LOOKS. */
export const SCHEDULE_SWEEP_MS = 60_000

/** How long after the project opens the first pass (the catch-up) waits. A project is opened while the
 *  server boots, and a run dispatched in the same breath as the runtimes coming up is a run that can fail
 *  for no reason a minute later would have. */
export const SCHEDULE_START_DELAY_MS = 5_000

export interface ScheduleRunnerDeps {
  storage: Pick<Storage, "getSchedule" | "dueSchedules" | "nextScheduleRunAt" | "claimScheduleRun" | "recordScheduleOutcome">
  /** Open the thread for one run, or throw why it could not. */
  dispatch: (schedule: ThreadScheduleRow) => Promise<{ slug: string }>
  /** After a run's outcome is recorded, so the page can show it. */
  onRun?: (schedule: ThreadScheduleRow, outcome: { threadSlug: string } | { error: string }) => void
  log?: { info(message: string): void; warn(message: string): void }
  now?: () => number
  sweepMs?: number
  startDelayMs?: number
}

export interface ScheduleRunner {
  /** Begin: one pass shortly (the catch-up), then the timer and the sweep. */
  start(): void
  /** Look again soon: a schedule was written, or a timer fired. Nothing until `start`. */
  kick(): void
  /** One pass, resolved when every due run it claimed has been dispatched and recorded. */
  tick(): Promise<void>
  /** Open a thread from this schedule now, leaving its next run where it is. Records the outcome as a run
   *  would, and throws what the dispatch threw. */
  runNow(id: string): Promise<{ slug: string }>
  stop(): void
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err)).trim() || "the dispatch failed with no message"

export function createScheduleRunner(deps: ScheduleRunnerDeps): ScheduleRunner {
  const now = deps.now ?? Date.now
  let stopped = false
  let cancelTimer: (() => void) | undefined
  let sweep: ReturnType<typeof setInterval> | undefined
  let first: ReturnType<typeof setTimeout> | undefined
  // One pass at a time. A kick while one is running asks for another after it, so a schedule written
  // mid-pass is never missed, and two passes never interleave their reads and claims.
  let running: Promise<void> | undefined
  let again = false

  async function dispatchRun(row: ThreadScheduleRow, ranAtMs?: number): Promise<{ slug: string }> {
    try {
      const made = await deps.dispatch(row)
      const outcome = { threadSlug: made.slug }
      deps.storage.recordScheduleOutcome(row.id, outcome, ranAtMs)
      deps.log?.info(`schedule ${row.id} ("${row.title}") opened ${made.slug}`)
      deps.onRun?.(row, outcome)
      return made
    } catch (err) {
      const outcome = { error: errorText(err) }
      deps.storage.recordScheduleOutcome(row.id, outcome, ranAtMs)
      deps.log?.warn(`schedule ${row.id} ("${row.title}") could not open a thread: ${outcome.error}`)
      deps.onRun?.(row, outcome)
      throw err
    }
  }

  async function pass(): Promise<void> {
    const at = now()
    for (const row of deps.storage.dueSchedules(at)) {
      if (stopped) return
      const parsed = parseCron(row.cron)
      // A row whose cadence no longer parses (written by hand, or by a newer Frizz) is parked rather
      // than retried every pass: its claim moves it to no next run, and the error says why.
      const next = parsed.ok ? nextCronRun(parsed.spec, at) ?? null : null
      if (!deps.storage.claimScheduleRun(row.id, row.next_run_at!, next, at)) continue
      if (!parsed.ok) {
        deps.storage.recordScheduleOutcome(row.id, { error: `The schedule's cadence no longer reads: ${parsed.error}` })
        continue
      }
      await dispatchRun(row).catch(() => {})
    }
  }

  function arm(): void {
    cancelTimer?.()
    cancelTimer = undefined
    if (stopped) return
    const at = deps.storage.nextScheduleRunAt()
    if (at !== undefined) cancelTimer = runAt(at, kick, now)
  }

  function tick(): Promise<void> {
    if (running) {
      again = true
      return running
    }
    running = (async () => {
      try {
        do {
          again = false
          await pass()
        } while (again && !stopped)
      } catch (err) {
        deps.log?.warn(`schedule pass failed: ${errorText(err)}`)
      } finally {
        running = undefined
        arm()
      }
    })()
    return running
  }

  // Only a STARTED runner looks on its own. One that was never started (FRIZZ_WAKERS_OFF) answers a
  // write's kick with nothing, so a schedule written there never runs by the clock; `runNow` still does.
  let started = false
  function kick(): void {
    if (started && !stopped) void tick()
  }

  return {
    start() {
      if (stopped || started) return
      started = true
      sweep = setInterval(kick, deps.sweepMs ?? SCHEDULE_SWEEP_MS)
      sweep.unref?.()
      first = setTimeout(kick, deps.startDelayMs ?? SCHEDULE_START_DELAY_MS)
      first.unref?.()
    },
    kick,
    tick,
    async runNow(id) {
      const row = deps.storage.getSchedule(id)
      if (!row) throw new Error(`no schedule ${id} in this project`)
      return dispatchRun(row, now())
    },
    stop() {
      stopped = true
      cancelTimer?.()
      cancelTimer = undefined
      if (sweep) clearInterval(sweep)
      if (first) clearTimeout(first)
      sweep = undefined
      first = undefined
    },
  }
}

/** What a scheduled run appends to its prompt, after a blank line: where the thread came from, and that
 *  the next run is not coming back to it. */
export function scheduledThreadFooter(row: Pick<ThreadScheduleRow, "title" | "cron">): string {
  const description = describeCron(row.cron)
  const when = description.charAt(0).toLowerCase() + description.slice(1)
  return `\n\nFrizz opened this thread on the schedule "${row.title}" (${when}). The next run opens a new thread; this one is yours alone.`
}

const isoOrNull = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString())

/** A stored schedule as the page and `frizzctl schedule` read it. */
export function scheduleView(row: ThreadScheduleRow): ScheduleView {
  return {
    id: row.id,
    title: row.title,
    prompt: row.prompt,
    cron: row.cron,
    description: describeCron(row.cron),
    ...(row.backend ? { backend: row.backend as NonNullable<ScheduleView["backend"]> } : {}),
    ...(row.model ? { model: row.model } : {}),
    ...(row.effort ? { effort: row.effort as NonNullable<ScheduleView["effort"]> } : {}),
    enabled: row.enabled === 1,
    nextRunAt: row.enabled === 1 ? isoOrNull(row.next_run_at) : null,
    lastRunAt: isoOrNull(row.last_run_at),
    lastThread: row.last_thread_slug,
    lastError: row.last_error,
    createdBy: row.created_by,
    createdAt: new Date(row.created_at).toISOString(),
  }
}
