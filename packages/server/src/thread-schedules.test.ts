// SCHEDULED THREADS: the runner against real SQLite, and the RPCs through the real router. The dispatch
// is the one stand-in, because what is under test is when a run happens, how many times, and what it
// records, not how a worker starts (dispatch.ts has its own tests for that).
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { RpcRefusal } from "@frizz/rpc/server"
import { localClock, ScheduleCreateInput, ScheduleUpdateInput, type BoardSnapshot, type DispatchInput, type DispatchPreferences, type Settings } from "@frizz/shared"
import type { BoardManager } from "./board.ts"
import type { AppContext } from "./context.ts"
import type { DispatchOptions } from "./dispatch.ts"
import type { Project } from "./project.ts"
import { createRouter } from "./router.ts"
import Database from "./sqlite.ts"
import { createStorage, type Storage } from "./storage.ts"
import type { Tailer } from "./tailer.ts"
import { createScheduleRunner, scheduledThreadFooter } from "./thread-schedules.ts"

const HOUR = 3_600_000
const quiet = { info: () => {}, warn: () => {} }

function tempStorage(): { storage: Storage; dir: string; close(): void } {
  const dir = mkdtempSync(join(tmpdir(), "frizz-schedules-"))
  const storage = createStorage(join(dir, "ui.db"), "p")
  return { storage, dir, close: () => { storage.close(); rmSync(dir, { recursive: true, force: true }) } }
}

function seed(storage: Storage, over: { id?: string; cron?: string; nextRunAtMs: number | null; enabled?: boolean; title?: string }) {
  const id = over.id ?? "sch_000000000001"
  storage.createSchedule({
    id, title: over.title ?? "Triage new issues", prompt: "Triage the issues opened since yesterday.", cron: over.cron ?? "0 * * * *",
    backend: null, model: null, effort: null, enabled: over.enabled ?? true, nextRunAtMs: over.nextRunAtMs,
    ceilingBackend: null, ceilingMode: null, createdBy: null, createdAtMs: 1,
  })
  return id
}

test("a due run is claimed once: two runners on one database open ONE thread", async () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-schedules-race-"))
  const db = new Database(join(dir, "ui.db"))
  const a = createStorage(db, "p")
  const b = createStorage(db, "p")
  try {
    const now = Date.now()
    const id = seed(a, { nextRunAtMs: now - 1_000 })
    // The claim itself is a compare-and-set: the same expected value lands once.
    const row = a.getSchedule(id)!
    assert.equal(a.claimScheduleRun(id, row.next_run_at!, now + HOUR, now), true)
    assert.equal(b.claimScheduleRun(id, row.next_run_at!, now + HOUR, now), false)
    a.updateSchedule(id, { title: row.title, prompt: row.prompt, cron: row.cron, backend: null, model: null, effort: null, enabled: true, nextRunAtMs: now - 1_000, ceilingBackend: null, ceilingMode: null }, now)

    let dispatched = 0
    const dispatch = async () => {
      dispatched++
      await new Promise((r) => setTimeout(r, 20))
      return { slug: `made-${dispatched}` }
    }
    const one = createScheduleRunner({ storage: a, dispatch, log: quiet })
    const two = createScheduleRunner({ storage: b, dispatch, log: quiet })
    await Promise.all([one.tick(), two.tick(), one.tick(), two.tick()])
    assert.equal(dispatched, 1)
    const after = a.getSchedule(id)!
    assert.equal(after.last_thread_slug, "made-1")
    assert.ok(after.next_run_at! > now, "the claim moved the next run past now")
    one.stop()
    two.stop()
  } finally {
    a.close()
    b.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("runs missed while the server was down make ONE catch-up run, then the next run after now", async () => {
  const t = tempStorage()
  try {
    const now = Date.parse("2026-12-05T12:30:00Z")
    // Hourly, last due three days ago: 72 runs were missed.
    const id = seed(t.storage, { cron: "0 * * * *", nextRunAtMs: now - 72 * HOUR })
    const slugs: string[] = []
    const runner = createScheduleRunner({ storage: t.storage, dispatch: async () => { slugs.push("made"); return { slug: "made" } }, now: () => now, log: quiet })
    await runner.tick()
    await runner.tick()
    assert.equal(slugs.length, 1)
    const row = t.storage.getSchedule(id)!
    assert.equal(row.next_run_at, Date.parse("2026-12-05T13:00:00Z"))
    assert.equal(row.last_run_at, now)
    runner.stop()
  } finally { t.close() }
})

test("a dispatch that throws records last_error and keeps the schedule on; the next run that works clears it", async () => {
  const t = tempStorage()
  try {
    let now = Date.parse("2026-12-05T12:00:30Z")
    const id = seed(t.storage, { cron: "0 * * * *", nextRunAtMs: Date.parse("2026-12-05T12:00:00Z") })
    let fail = true
    const runner = createScheduleRunner({
      storage: t.storage, now: () => now, log: quiet,
      dispatch: async () => {
        if (fail) throw new Error("AUTH_REQUIRED:claude — sign in to Claude to start a thread")
        return { slug: "opened" }
      },
    })
    await runner.tick()
    let row = t.storage.getSchedule(id)!
    assert.equal(row.last_error, "AUTH_REQUIRED:claude — sign in to Claude to start a thread")
    assert.equal(row.enabled, 1)
    assert.equal(row.next_run_at, Date.parse("2026-12-05T13:00:00Z"), "the failed run is spent; the next one is still armed")
    fail = false
    now = Date.parse("2026-12-05T13:00:05Z")
    await runner.tick()
    row = t.storage.getSchedule(id)!
    assert.equal(row.last_error, null)
    assert.equal(row.last_thread_slug, "opened")
    runner.stop()
  } finally { t.close() }
})

test("a paused schedule never runs, and runNow opens a thread without moving the next run", async () => {
  const t = tempStorage()
  try {
    const now = Date.parse("2026-12-05T12:00:30Z")
    const paused = seed(t.storage, { id: "sch_00000000000a", nextRunAtMs: now - 1_000, enabled: false })
    const live = seed(t.storage, { id: "sch_00000000000b", nextRunAtMs: now + HOUR })
    const opened: string[] = []
    const runner = createScheduleRunner({ storage: t.storage, now: () => now, log: quiet, dispatch: async (row) => { opened.push(row.id); return { slug: `t-${opened.length}` } } })
    await runner.tick()
    assert.deepEqual(opened, [])
    assert.deepEqual(await runner.runNow(live), { slug: "t-1" })
    const row = t.storage.getSchedule(live)!
    assert.equal(row.next_run_at, now + HOUR)
    assert.equal(row.last_run_at, now)
    assert.equal(row.last_thread_slug, "t-1")
    await assert.rejects(runner.runNow("sch_ffffffffffff"), /no schedule sch_ffffffffffff/)
    assert.equal(t.storage.getSchedule(paused)!.last_run_at, null)
    runner.stop()
  } finally { t.close() }
})

test("a run that comes due while the last run's thread is still working is skipped, and the next one runs", async () => {
  const t = tempStorage()
  try {
    let now = Date.parse("2026-12-05T12:00:30Z")
    const id = seed(t.storage, { cron: "0 * * * *", nextRunAtMs: Date.parse("2026-12-05T12:00:00Z") })
    t.storage.recordScheduleOutcome(id, { threadSlug: "slow-run" })
    const working = new Set(["slow-run"])
    const opened: string[] = []
    const runner = createScheduleRunner({
      storage: t.storage, now: () => now, log: quiet,
      stillWorking: (slug) => working.has(slug),
      dispatch: async () => { opened.push("new"); return { slug: `run-${opened.length}` } },
    })
    await runner.tick()
    let row = t.storage.getSchedule(id)!
    assert.deepEqual(opened, [], "no second thread while the first is working")
    assert.equal(row.last_skipped, 1)
    assert.equal(row.last_error, null)
    assert.equal(row.next_run_at, Date.parse("2026-12-05T13:00:00Z"), "the skipped run is spent")
    // Run now is the human's own act: never skipped.
    assert.deepEqual(await runner.runNow(id), { slug: "run-1" })
    working.clear()
    now = Date.parse("2026-12-05T13:00:05Z")
    await runner.tick()
    row = t.storage.getSchedule(id)!
    assert.deepEqual(opened, ["new", "new"])
    assert.equal(row.last_thread_slug, "run-2")
    assert.equal(row.last_skipped, 0)
    runner.stop()
  } finally { t.close() }
})

test("a run whose still-working check fails opens nothing and is recorded as failed", async () => {
  const t = tempStorage()
  try {
    const now = Date.parse("2026-12-05T12:00:30Z")
    const id = seed(t.storage, { cron: "0 * * * *", nextRunAtMs: Date.parse("2026-12-05T12:00:00Z") })
    t.storage.recordScheduleOutcome(id, { threadSlug: "slow-run" })
    const opened: string[] = []
    const runner = createScheduleRunner({
      storage: t.storage, now: () => now, log: quiet,
      stillWorking: async () => { throw new Error("board unavailable") },
      dispatch: async () => { opened.push("new"); return { slug: "second" } },
    })
    await runner.tick()
    const row = t.storage.getSchedule(id)!
    assert.deepEqual(opened, [], "an unanswered check is not a yes to a second thread")
    assert.match(row.last_error ?? "", /board unavailable/)
    assert.equal(row.last_thread_slug, "slow-run")
    assert.equal(row.next_run_at, Date.parse("2026-12-05T13:00:00Z"), "the run is spent; the next one is still armed")
    runner.stop()
  } finally { t.close() }
})

test("the footer names the schedule and its cadence, in the page's clock", () => {
  assert.equal(
    scheduledThreadFooter({ title: "Triage new issues", cron: "0 9 * * 1-5" }),
    `\n\nStarted by schedule "Triage new issues" (every weekday at ${localClock(9, 0)}).`,
  )
  assert.match(scheduledThreadFooter({ title: "Odd", cron: "*/30 9-17 * * 1-5" }), /\(\*\/30 9-17 \* \* 1-5\)/)
})

// ---- the RPCs ----

function harness(prefs: DispatchPreferences = { backend: "codex", claude: { permissionMode: "auto" }, codex: { model: "gpt-5.6-sol", effort: "high", permissionMode: "default" } }) {
  const t = tempStorage()
  const project: Project = { dir: t.dir, id: "schedules", name: "test", label: "test", stateDir: t.dir, cwdSlug: "test" }
  const snapshot: BoardSnapshot = { projectDir: t.dir, projectName: "test", projectLabel: "test", threads: [], errors: [], warnings: [] }
  const board: BoardManager = {
    snapshot: async () => snapshot, currentSeq: () => 0, deltasSince: () => null, snapshotState: async () => ({ board: ({}) as never, seq: 0 }), rebuild: async () => snapshot,
    refresh: () => snapshot, start: async () => {}, stop: async () => {},
  }
  const tailer: Tailer = { get: () => undefined, foreignIds: () => [], subAgent: () => undefined, forget: () => {}, start: () => {}, stop: () => {}, tick: () => {} }
  const dispatched: Array<{ input: DispatchInput; opts?: DispatchOptions }> = []
  const ends: Array<() => void> = []
  let failWith: Error | undefined
  const ctx = {
    project, storage: t.storage, board, tailer,
    getSettings: () => ({ permissionMode: "auto" }) as unknown as Settings,
    getDispatchPreferences: () => prefs,
    hasSavedDispatchPreferences: () => true,
    endWithContext: (end: () => void) => void ends.push(end),
    dispatcher: {
      dispatch: async (input: DispatchInput, opts?: DispatchOptions) => {
        if (failWith) throw failWith
        dispatched.push({ input, opts })
        return { slug: `opened-${dispatched.length}`, sessionId: `sid-${dispatched.length}` }
      },
    },
  } as unknown as AppContext
  return {
    storage: t.storage, router: createRouter(ctx), dispatched, fail: (err?: Error) => { failWith = err },
    close: () => { for (const end of ends) end(); t.close() },
  }
}

const refusal = async (run: Promise<unknown>, pattern: RegExp) => {
  await assert.rejects(run, (err: unknown) => {
    assert.ok(err instanceof RpcRefusal, `expected an RpcRefusal, got ${String(err)}`)
    assert.match((err as Error).message, pattern)
    return true
  })
}

test("scheduleCreate refuses a cadence the parser cannot read, or one under 15 minutes, in the parser's sentence", async () => {
  const h = harness()
  try {
    const create = (cron: string) => h.router.scheduleCreate.handler({ input: { title: "Triage", prompt: "Triage the issues.", cron } })
    await refusal(create("0 24 * * *"), /^The hour field takes 0–23; got 24\.$/)
    await refusal(create("0 9 * *"), /^A schedule takes five fields/)
    await refusal(create("*/5 * * * *"), /^Schedules can run at most every 15m/)
    await refusal(create("0 0 30 2 *"), /next five years/)
    assert.deepEqual(h.storage.listSchedules(), [])
    // The wire shape refuses what no handler should see.
    assert.equal(ScheduleCreateInput.safeParse({ title: "", prompt: "x", cron: "0 9 * * *" }).success, false)
    assert.equal(ScheduleCreateInput.safeParse({ title: "x".repeat(121), prompt: "x", cron: "0 9 * * *" }).success, false)
    assert.equal(ScheduleCreateInput.safeParse({ title: "x", prompt: "x", cron: "0 9 * * *", surprise: 1 }).success, false)
    assert.equal(ScheduleUpdateInput.safeParse({ id: "not-an-id" }).success, false)
  } finally { h.close() }
})

test("create, pause, resume, edit and delete: the next run follows the cadence and the pause", async () => {
  const h = harness()
  try {
    const before = Date.now()
    const made = await h.router.scheduleCreate.handler({ input: { title: "Triage new issues", prompt: "Triage the issues.", cron: " 0  9 * * 1-5 " } })
    assert.match(made.id, /^sch_[0-9a-f]{12}$/)
    assert.equal(made.cron, "0 9 * * 1-5")
    assert.equal(made.description, "Every weekday at 09:00")
    assert.equal(made.enabled, true)
    assert.ok(Date.parse(made.nextRunAt!) > before)
    assert.equal(new Date(made.nextRunAt!).getHours(), 9)
    assert.equal(made.createdBy, null)
    assert.equal(made.backend, undefined, "no profile picked ⇒ none stored")

    const paused = await h.router.scheduleUpdate.handler({ input: { id: made.id, enabled: false } })
    assert.equal(paused.enabled, false)
    assert.equal(paused.nextRunAt, null)
    assert.equal(h.storage.getSchedule(made.id)!.next_run_at, null)

    const resumed = await h.router.scheduleUpdate.handler({ input: { id: made.id, enabled: true } })
    assert.equal(resumed.nextRunAt, made.nextRunAt)

    const moved = await h.router.scheduleUpdate.handler({ input: { id: made.id, cron: "30 17 * * 5", title: "Friday wrap-up" } })
    assert.equal(moved.description, "Every Friday at 17:30")
    assert.equal(new Date(moved.nextRunAt!).getDay(), 5)
    assert.equal(moved.title, "Friday wrap-up")
    assert.equal(moved.prompt, "Triage the issues.")
    await refusal(h.router.scheduleUpdate.handler({ input: { id: made.id, cron: "* * * * *" } }), /at most every 15m/)
    await refusal(h.router.scheduleUpdate.handler({ input: { id: "sch_ffffffffffff", title: "x" } }), /There is no schedule sch_ffffffffffff/)

    assert.equal((await h.router.schedulesList.handler({ input: undefined })).schedules.length, 1)
    assert.deepEqual(await h.router.scheduleDelete.handler({ input: { id: made.id } }), { deleted: true })
    assert.deepEqual(await h.router.scheduleDelete.handler({ input: { id: made.id } }), { deleted: false })
    assert.deepEqual((await h.router.schedulesList.handler({ input: undefined })).schedules, [])
  } finally { h.close() }
})

test("a run with no profile dispatches on the project's new-thread profile, with the title and the footer", async () => {
  const h = harness()
  try {
    const made = await h.router.scheduleCreate.handler({ input: { title: "Triage new issues", prompt: "Triage the issues.", cron: "0 9 * * 1-5" } })
    assert.deepEqual(await h.router.scheduleRunNow.handler({ input: { id: made.id } }), { slug: "opened-1" })
    const [run] = h.dispatched
    assert.equal(run!.input.title, "Triage new issues")
    assert.equal(run!.input.prompt, `Triage the issues.${scheduledThreadFooter({ title: "Triage new issues", cron: "0 9 * * 1-5" })}`)
    // The saved prompt-box profile, NOT the dispatcher's own Claude fallback.
    assert.equal(run!.input.backend, "codex")
    assert.equal(run!.input.model, "gpt-5.6-sol")
    assert.equal(run!.input.effort, "high")
    assert.equal(run!.opts?.backend, "codex")
    assert.equal(run!.input.permissionMode, undefined, "permission is the server's to decide, as for a human dispatch")
    const view = (await h.router.schedulesList.handler({ input: undefined })).schedules[0]!
    assert.equal(view.lastThread, "opened-1")
    assert.equal(view.nextRunAt, made.nextRunAt, "running it now leaves the real run where it was")
  } finally { h.close() }
})

test("a run with its own profile uses it, and a failed run now records why and says so", async () => {
  const h = harness()
  try {
    const made = await h.router.scheduleCreate.handler({ input: { title: "Nightly audit", prompt: "Audit.", cron: "0 2 * * *", backend: "claude", model: "opus", effort: "max" } })
    assert.deepEqual([made.backend, made.model, made.effort], ["claude", "opus", "max"])
    await h.router.scheduleRunNow.handler({ input: { id: made.id } })
    assert.deepEqual([h.dispatched[0]!.input.backend, h.dispatched[0]!.input.model, h.dispatched[0]!.input.effort], ["claude", "opus", "max"])

    // Clearing the profile puts it back on the project default.
    const cleared = await h.router.scheduleUpdate.handler({ input: { id: made.id, backend: null, model: null, effort: null } })
    assert.deepEqual([cleared.backend, cleared.model, cleared.effort], [undefined, undefined, undefined])

    h.fail(new Error("Codex is not installed on this machine"))
    await assert.rejects(h.router.scheduleRunNow.handler({ input: { id: made.id } }), /Codex is not installed/)
    const view = (await h.router.schedulesList.handler({ input: undefined })).schedules[0]!
    assert.equal(view.lastError, "Codex is not installed on this machine")
    assert.equal(view.enabled, true)
  } finally { h.close() }
})

test("a schedule made by a worker names it, and a caller that is not a thread here is refused", async () => {
  const h = harness()
  try {
    await refusal(h.router.scheduleCreate.handler({ input: { title: "x", prompt: "x", cron: "0 9 * * *", from: "ghost" } }), /the calling thread ghost is not registered/)
    h.storage.upsertSession({
      slug: "maker", session_id: "sid-maker", thread_name: "frizz-maker", spawned_at: "2026-12-05T00:00:00.000Z", last_read_at: null,
      unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0, title: "maker", state: "open", meta: null, seen_at: null, transcript_id: null,
    })
    const made = await h.router.scheduleCreate.handler({ input: { title: "x", prompt: "x", cron: "0 9 * * *", from: "maker" } })
    assert.equal(made.createdBy, "maker")
  } finally { h.close() }
})
