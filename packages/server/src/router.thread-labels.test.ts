import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BoardSnapshot } from "@frizz/shared"
import type { AuditRecord } from "./audit.ts"
import type { BoardManager } from "./board.ts"
import { Bus, Emitter } from "./bus.ts"
import type { AppContext } from "./context.ts"
import type { Project } from "./project.ts"
import { createRouter } from "./router.ts"
import { RpcRefusal } from "@frizz/rpc/server"
import { createStorage, type SessionRow } from "./storage.ts"
import type { Tailer } from "./tailer.ts"

// LABELS ARE AN EXPERIMENT (Settings.threadLabels, 2026-12-09): off, which is the default, a label edit
// refuses with the switch's name, from `frizzctl label` and the web alike, and changes nothing stored.

const T0 = "2026-12-09T09:00:00.000Z"

function harness(t: { after: (fn: () => void) => void }, threadLabels: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "frizz-thread-labels-"))
  const storage = createStorage(join(dir, "ui.db"), "p")
  t.after(() => {
    storage.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const project: Project = { dir, id: "p", name: "fixture", label: "fixture", stateDir: dir, cwdSlug: "fixture" }
  const snapshot = { threads: [] } as unknown as BoardSnapshot
  const ctx = {
    project, storage,
    board: { refresh: () => snapshot, snapshot: async () => snapshot } as unknown as BoardManager,
    tailer: { get: () => undefined, foreignIds: () => [], forget: () => {}, start: () => {}, stop: () => {}, tick: () => {} } as unknown as Tailer,
    transcriptChange: new Emitter<string[]>(),
    bus: new Bus(),
    getSettings: () => ({ threadLabels }),
    audit: { append: (_record: AuditRecord) => {} },
  } as unknown as AppContext
  const row: SessionRow = {
    slug: "resolver", session_id: "sid-resolver", thread_name: "frizz-resolver", spawned_at: T0, last_read_at: null,
    unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0, title: "Fix the resolver",
    state: "open", meta: null, seen_at: null, transcript_id: null,
  }
  storage.upsertSession(row)
  return { storage, router: createRouter(ctx) }
}

test("a label edit refuses while the experiment is off, and stores nothing", async (t) => {
  const h = harness(t, false)
  await assert.rejects(
    h.router.editThreadLabels.handler({ input: { slug: "resolver", add: ["bug"] } }),
    (err: unknown) => err instanceof RpcRefusal && /switched off on this machine \(Settings → Experiments → Labels\)/.test(err.message),
  )
  assert.equal(h.storage.getSession("resolver")?.labels ?? null, null)
})

test("a label edit lands while the experiment is on", async (t) => {
  const h = harness(t, true)
  const made = await h.router.editThreadLabels.handler({ input: { slug: "resolver", add: ["Bug", "ui"] } })
  assert.deepEqual(made, { slug: "resolver", title: "Fix the resolver", labels: ["bug", "ui"] })
})
