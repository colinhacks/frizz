import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { BoardSnapshot, DispatchInput } from "@frizz/shared"
import type { AuditRecord } from "./audit.ts"
import type { BoardManager } from "./board.ts"
import { Bus, Emitter } from "./bus.ts"
import type { AppContext } from "./context.ts"
import type { Project } from "./project.ts"
import { registerProject } from "./project-registry.ts"
import { createRouter } from "./router.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import type { Tailer } from "./tailer.ts"

// A SCHEDULE STARTS NO LOOSER THAN THE WORKER THAT WROTE IT (Pullfrog on colinhacks/frizz#234). A worker's
// `frizzctl spawn-thread` starts its thread no looser than the worker (dispatch.ts spawnedThreadPermission),
// and a schedule is a spawn on a clock, so its runs take the same cap, kept on the schedule row so it
// outlives the thread that set it. A real router over a real storage; only the dispatcher is a recorder.

const PROJECT = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f"

function sandbox(t: { after: (fn: () => void) => void }) {
  const home = mkdtempSync(join(tmpdir(), "frizz-schedule-cap-"))
  const previous = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
  const dir = join(home, "code", "app")
  mkdirSync(dir, { recursive: true })
  registerProject({ dir, id: PROJECT }, home)
  const project: Project = { dir, id: PROJECT, name: "app", label: "app", stateDir: dir, cwdSlug: "app" }
  const storage = createStorage(join(dir, "ui.db"), PROJECT)
  t.after(() => {
    storage.close()
    process.env.HOME = previous.HOME
    process.env.USERPROFILE = previous.USERPROFILE
    rmSync(home, { recursive: true, force: true })
  })
  const snapshot = { threads: [] } as unknown as BoardSnapshot
  const dispatched: Array<{ input: DispatchInput; permissionMode: unknown }> = []
  const ctx = {
    project, storage,
    board: { refresh: () => snapshot, snapshot: async () => snapshot } as unknown as BoardManager,
    tailer: { get: () => ({ turn: "idle" }), foreignIds: () => [], subAgent: () => undefined, forget: () => {}, start: () => {}, stop: () => {}, tick: () => {} } as unknown as Tailer,
    transcriptChange: new Emitter<string[]>(),
    bus: new Bus(),
    dispatcher: {
      dispatch: async (input: DispatchInput, opts: { permissionMode?: unknown }) => {
        dispatched.push({ input, permissionMode: opts.permissionMode })
        return { slug: `run-${dispatched.length}`, sessionId: `sid-run-${dispatched.length}` }
      },
    },
    audit: { append: (_record: AuditRecord) => {} },
    activeTenants: () => [],
    // This machine starts new threads with no permission prompts at all.
    getSettings: () => ({ permissionMode: "bypassPermissions" }),
  } as unknown as AppContext
  const router = createRouter(ctx)
  const worker = (slug: string, permission_mode: string, backend = "claude") => {
    storage.upsertSession({
      slug, session_id: `sid-${slug}`, thread_name: `frizz-${slug}`, spawned_at: "2026-12-04T00:00:00.000Z",
      last_read_at: null, unread: 0, exited: 1, archived: 0, rested_at: null, title_auto: 0, title: slug,
      state: "open", meta: null, seen_at: null, transcript_id: null, permission_mode,
    } as SessionRow)
    // An upsert never writes the backend column; a thread's harness is stamped on its own.
    storage.setBackend(slug, backend)
    assert.equal(storage.getSession(slug)?.backend, backend)
  }
  const runNow = async (id: string) => {
    await router.scheduleRunNow.handler({ input: { id } })
    return dispatched.at(-1)!.permissionMode
  }
  /** A run by the clock: the wake scheduler's pass (context.ts `scheduledThreads`) on a run that is due. */
  const runByClock = async (id: string) => {
    const row = storage.getSchedule(id)!
    storage.updateSchedule(id, {
      title: row.title, prompt: row.prompt, cron: row.cron, backend: row.backend, model: row.model, effort: row.effort,
      enabled: true, nextRunAtMs: Date.now() - 1_000, permissionCaps: row.permission_caps,
    }, Date.now())
    const before = dispatched.length
    await ctx.scheduledThreads!()
    assert.equal(dispatched.length, before + 1, "the due run opened a thread")
    return dispatched.at(-1)!.permissionMode
  }
  return { storage, router, worker, runNow, runByClock }
}

const schedule = { prompt: "Triage the new issues.", cron: "0 9 * * 1-5", backend: "claude" as const, model: "opus" }

test("a worker's schedule runs no looser than that worker, after the worker is gone too", async (t) => {
  const { storage, router, worker, runNow } = sandbox(t)
  worker("careful", "acceptEdits")
  const made = await router.scheduleCreate.handler({ input: { ...schedule, title: "Triage", from: "careful" } })
  assert.equal(await runNow(made.id), "acceptEdits")
  storage.forgetSession("careful")
  assert.equal(await runNow(made.id), "acceptEdits", "the cap is the schedule's, not a lookup of a thread that may be gone")
})

test("a schedule only the human wrote takes the server's default, and a worker's prompt edit caps it", async (t) => {
  const { router, worker, runNow } = sandbox(t)
  worker("careful", "acceptEdits")
  const made = await router.scheduleCreate.handler({ input: { ...schedule, title: "Triage" } })
  assert.equal(await runNow(made.id), undefined, "no cap: the dispatcher's own default, as for any human dispatch")

  await router.scheduleUpdate.handler({ input: { id: made.id, enabled: false, from: "careful" } })
  assert.equal(await runNow(made.id), undefined, "a pause changes nothing a run may do")

  await router.scheduleUpdate.handler({ input: { id: made.id, prompt: "Triage, then close the stale ones.", from: "careful" } })
  assert.equal(await runNow(made.id), "acceptEdits")
})

test("a second worker's write keeps the tighter of the two caps", async (t) => {
  const { router, worker, runNow } = sandbox(t)
  worker("careful", "acceptEdits")
  worker("loose", "bypassPermissions")
  const made = await router.scheduleCreate.handler({ input: { ...schedule, title: "Triage", from: "careful" } })
  await router.scheduleUpdate.handler({ input: { id: made.id, prompt: "Triage everything.", from: "loose" } })
  assert.equal(await runNow(made.id), "acceptEdits")
})

test("a worker on another backend cannot loosen a cap by editing the profile", async (t) => {
  const { router, worker, runNow, runByClock } = sandbox(t)
  worker("careful", "acceptEdits")
  worker("elsewhere", "bypassPermissions", "opencode")
  const made = await router.scheduleCreate.handler({ input: { ...schedule, title: "Triage", from: "careful" } })
  await router.scheduleUpdate.handler({ input: { id: made.id, model: "sonnet", from: "elsewhere" } })
  assert.equal(await runNow(made.id), "acceptEdits")
  assert.equal(await runByClock(made.id), "acceptEdits")
})

test("two worker edits that overlap both keep their caps", async (t) => {
  const { router, worker, runNow } = sandbox(t)
  worker("careful", "acceptEdits")
  worker("elsewhere", "bypassPermissions", "opencode")
  const made = await router.scheduleCreate.handler({ input: { ...schedule, title: "Triage" } })
  // Each reads the row, then awaits its profile check, before it writes: both touch the profile.
  await Promise.all([
    router.scheduleUpdate.handler({ input: { id: made.id, prompt: "Triage, carefully.", effort: "high", from: "careful" } }),
    router.scheduleUpdate.handler({ input: { id: made.id, model: "sonnet", from: "elsewhere" } }),
  ])
  assert.equal(await runNow(made.id), "acceptEdits")
})
