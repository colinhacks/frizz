import { describeCron, localClock, nextCronRun, parseCron, type ScheduleView } from "@frizz/shared"
import type { ScheduleOutcome, Storage, ThreadScheduleRow } from "./storage.ts"

// SCHEDULED THREADS (2026-12-05): the runner. A schedule is a prompt and a cron cadence (storage.ts
// `thread_schedule`); each time it comes due this opens a FRESH thread with that prompt, through the same
// dispatch a human's prompt box uses. A Goal re-prompts the SAME thread; a schedule never does.
//
// ONE RUNNER PER OPEN PROJECT, built by that project's router (router.ts createRouter) and ended with its
// context, beside the router's other sweeps. It lives there rather than beside the wake scheduler in
// context.ts because a run IS a dispatch: the router owns the audit trail a dispatch writes and the
// project's new-thread profile an unprofiled schedule runs on, and a second copy of either would drift.
//
// ITS CLOCK IS THE WAKE SCHEDULER'S (scheduler.ts, `scheduledThreads`). The runner keeps no timer of its
// own: each tick of the project's wake scheduler asks it for a pass, so the one switch that holds the
// server's timed work (FRIZZ_WAKERS_OFF, which leaves the scheduler unstarted) holds this too, and a
// laptop waking from sleep is caught up by the same 10s tick that catches up its timers and Goals. A run
// fires within a tick of its minute. (It shipped with its own timer, sweep and start delay; one clock is
// one thing to gate and to reason about across sleep and restart.)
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
// ONE RUN AT A TIME. A run that comes due while the thread the last run opened is still working (in the
// board's Active band) is skipped, and records that it was (`last_skipped`, not an error): a slow run on a short cadence would otherwise stack a new
// thread every 15m on top of one still doing the same job. A thread that has rested, even one waiting on
// the human, does not hold the next run back. Run now is the human's own act and is never skipped.
//
// A FAILED DISPATCH (signed out, a runtime missing) is recorded as `last_error` and logged, and the
// schedule stays enabled: the next run tries again, and the human sees why this one did not happen.

export interface ScheduleRunnerDeps {
  storage: Pick<Storage, "getSchedule" | "dueSchedules" | "claimScheduleRun" | "recordScheduleOutcome">
  /** Open the thread for one run, or throw why it could not. */
  dispatch: (schedule: ThreadScheduleRow) => Promise<{ slug: string }>
  /** Whether this thread, the one a schedule's last run opened, is still working (ONE RUN AT A TIME). */
  stillWorking?: (slug: string) => boolean | Promise<boolean>
  /** After a run's outcome is recorded, so the page can show it. */
  onRun?: (schedule: ThreadScheduleRow, outcome: ScheduleOutcome) => void
  log?: { info(message: string): void; warn(message: string): void }
  now?: () => number
}

export interface ScheduleRunner {
  /** One pass, resolved when every due run it claimed has been dispatched and recorded. The wake
   *  scheduler's tick calls it; nothing else runs a schedule by the clock. */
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
  // One pass at a time. A tick while one is running asks for another after it, so a schedule written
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
      // The run is claimed, so a skip spends it: the next one is already armed. A check that fails is no
      // answer, so the run fails CLOSED: it is recorded as failed and opens nothing, where reading the
      // failure as "not working" would start the second thread this check exists to prevent.
      if (row.last_thread_slug && deps.stillWorking) {
        const working = await Promise.resolve(deps.stillWorking(row.last_thread_slug)).then(
          (value) => ({ value }),
          (err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }),
        )
        if ("error" in working) {
          const outcome = { error: `Couldn't check whether the last run's thread is still working: ${working.error}` }
          deps.storage.recordScheduleOutcome(row.id, outcome)
          deps.onRun?.(row, outcome)
          deps.log?.warn(`schedule ${row.id} ("${row.title}") skipped a run: ${outcome.error}`)
          continue
        }
        if (working.value) {
          const outcome = { skipped: true } as const
          deps.storage.recordScheduleOutcome(row.id, outcome)
          deps.onRun?.(row, outcome)
          deps.log?.info(`schedule ${row.id} ("${row.title}") skipped a run: ${row.last_thread_slug} is still working`)
          continue
        }
      }
      await dispatchRun(row).catch(() => {})
    }
  }

  function tick(): Promise<void> {
    if (stopped) return Promise.resolve()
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
      }
    })()
    return running
  }

  return {
    tick,
    async runNow(id) {
      const row = deps.storage.getSchedule(id)
      if (!row) throw new Error(`no schedule ${id} in this project`)
      return dispatchRun(row, now())
    },
    stop() {
      stopped = true
    },
  }
}

/** What a scheduled run appends to its prompt, after a blank line: which schedule started the thread. The
 *  human reads it in the thread's first message, so its time is written as the page writes one. */
export function scheduledThreadFooter(row: Pick<ThreadScheduleRow, "title" | "cron">): string {
  const description = describeCron(row.cron, localClock)
  const when = description.charAt(0).toLowerCase() + description.slice(1)
  return `\n\nStarted by schedule "${row.title}" (${when}).`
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
    lastSkipped: row.last_skipped === 1,
    createdBy: row.created_by,
    createdAt: new Date(row.created_at).toISOString(),
  }
}
