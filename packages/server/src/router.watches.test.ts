import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { BoardSnapshot, ThreadView } from "@frizz/shared"
import type { BoardManager } from "./board.ts"
import { Bus, Emitter } from "./bus.ts"
import type { AppContext } from "./context.ts"
import type { Project } from "./project.ts"
import { registerProject } from "./project-registry.ts"
import { createRouter } from "./router.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import type { Tailer } from "./tailer.ts"

// `frizzctl watch-thread` and the options `frizzctl watch-board` gained on 2026-12-10, through the real
// router over real SQLite: two projects wired the way index.ts wires them (activeTenants), so a watch on
// another board resolves its target there and reads it back with that board's own names.

const FRIZZ = "5d6e7f80-1a2b-4c3d-8e9f-0a1b2c3d4e5f"
const NUB = "0b1f3a52-58c4-4c6e-9d0e-7f8a2b3c4d5e"

/** Project resolution reads the registry off `$HOME`, so the sandbox is `$HOME` itself for this file. */
function homeSandbox(t: { after: (fn: () => void) => void }): string {
  const home = mkdtempSync(join(tmpdir(), "frizz-watches-"))
  const previous = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
  t.after(() => {
    process.env.HOME = previous.HOME
    process.env.USERPROFILE = previous.USERPROFILE
    rmSync(home, { recursive: true, force: true })
  })
  return home
}

function row(slug: string): SessionRow {
  return {
    slug, session_id: `sid-${slug}`, thread_name: `frizz-${slug}`, spawned_at: "2026-12-10T00:00:00.000Z",
    last_read_at: null, unread: 0, exited: 1, archived: 0, rested_at: null, title_auto: 0, title: slug,
    state: "open", meta: null, seen_at: null, transcript_id: null, permission_mode: null,
  }
}

function view(id: string, title: string): ThreadView {
  return {
    id, title, status: "active", mechanism: null, humanBlocked: false, ready: false, dependsOn: [],
    externalDeps: [], agents: [], errors: [], warnings: [], runtime: "turn-idle", unread: false,
    archived: false, hasPlan: false, subAgents: [], bgShells: [], watches: [], questions: [],
    pendingQuestion: false, kind: "session", state: "open",
  } as unknown as ThreadView
}

const idleTailer = {
  get: () => ({ turn: "idle" }), foreignIds: () => [], subAgent: () => undefined,
  forget: () => {}, start: () => {}, stop: () => {}, tick: () => {},
} as unknown as Tailer

function tenant(home: string, id: string, name: string) {
  const dir = join(home, "code", name)
  mkdirSync(dir, { recursive: true })
  registerProject({ dir, id }, home)
  const project: Project = { dir, id, name, label: name, stateDir: dir, cwdSlug: name }
  const storage = createStorage(join(dir, "ui.db"), id)
  const snapshot = { threads: [] as ThreadView[] } as unknown as BoardSnapshot
  const board = { refresh: () => snapshot, snapshot: async () => snapshot } as unknown as BoardManager
  const tenants: Array<ReturnType<NonNullable<AppContext["activeTenants"]>>[number]> = []
  const ctx = {
    project, storage, board, tailer: idleTailer,
    transcriptChange: new Emitter<string[]>(),
    bus: new Bus(),
    activeTenants: () => tenants,
  } as unknown as AppContext
  const router = createRouter(ctx)
  const thread = (slug: string, title = slug) => {
    storage.upsertSession({ ...row(slug), title })
    snapshot.threads.push(view(slug, title))
  }
  return { project, storage, ctx, router, tenants, thread }
}

function serve(...all: Array<ReturnType<typeof tenant>>) {
  for (const t of all) t.tenants.push(...all.map((o) => ({ project: o.project, board: o.ctx.board, storage: o.storage, threadInbox: o.ctx.threadInbox })))
  return () => { for (const t of all) t.storage.close() }
}

test("watch-thread arms once per watched thread, updates in place, and reads back its target by its own board's names", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  t.after(serve(frizz, nub))
  frizz.thread("orchestrator", "Orchestrate the release")
  frizz.thread("fix-cache", "Fix the resolver cache")
  nub.thread("bump-sdk", "Bump the SDK")
  const add = (input: Record<string, unknown>) => frizz.router.addOwnThreadWatch.handler({ input: { slug: "orchestrator", for: "1d", ...input } as never })

  const first = await add({ target: "fix-cache" })
  assert.match(first.id, /^thw_[0-9a-f]{12}$/)
  assert.equal(first.alreadyArmed, false)
  assert.deepEqual(first.watches.map((w) => [w.target, w.settle, w.once]), [[
    { slug: "fix-cache", title: "Fix the resolver cache", project: { slug: "frizz", name: "frizz" }, own: true }, "0s", false,
  ]])
  assert.deepEqual(first.watches[0]!.events, ["queued", "done", "question", "steps", "stuck", "human", "archived"])

  // The same options again: the same watch, untouched. Other options: the same id, updated.
  const again = await add({ target: "fix-cache" })
  assert.deepEqual([again.id, again.alreadyArmed, again.updated], [first.id, true, undefined])
  const narrowed = await add({ target: "fix-cache", on: "rest,stuck", once: true, settle: "30s" })
  assert.deepEqual([narrowed.id, narrowed.alreadyArmed, narrowed.updated], [first.id, false, true])
  assert.deepEqual(narrowed.watches.map((w) => [w.events, w.settle, w.once]), [[["rest", "stuck"], "30s", true]])

  // Another board's thread, by `project`: its own name, and `for` past the ceiling is clamped and said.
  const far = await add({ target: "bump-sdk", project: "nub", for: "90d" })
  assert.deepEqual(far.clamped, { for: "90d" })
  const farView = far.watches.find((w) => w.id === far.id)!
  assert.deepEqual(farView.target, { slug: "bump-sdk", title: "Bump the SDK", project: { slug: "nub", name: "nub" }, own: false })
  assert.equal(Date.parse(farView.expiresAt) - Date.parse(farView.createdAt), 30 * 86_400_000)

  // `frizzctl activity` lists both by their ids, the way a `threads:` line may name them.
  const activity = await frizz.router.listOwnThreadActivity.handler({ input: { slug: "orchestrator" } })
  const listed = activity.activity.filter((a) => a.id.startsWith("thw_"))
  assert.deepEqual(listed.map((a) => [a.kind, a.id]), [["thread", first.id], ["thread", far.id]])
  assert.match(listed[1]!.label, /«Bump the SDK» \(`bump-sdk` on nub\)/)

  // Dropped by the watched thread's slug, or by its id.
  const bySlug = await frizz.router.dropOwnThreadWatch.handler({ input: { slug: "orchestrator", id: "fix-cache" } })
  assert.equal(bySlug.dropped, true)
  const byId = await frizz.router.dropOwnThreadWatch.handler({ input: { slug: "orchestrator", id: far.id } })
  assert.deepEqual([byId.dropped, byId.watches], [true, []])
  assert.equal((await frizz.router.dropOwnThreadWatch.handler({ input: { slug: "orchestrator", id: far.id } })).dropped, false)
})

test("watch-thread refuses itself, an unknown thread, a bad --on and an archived watcher, naming the fix", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  t.after(serve(frizz, nub))
  frizz.thread("me")
  frizz.thread("other")
  nub.thread("me")
  const add = (input: Record<string, unknown>) => frizz.router.addOwnThreadWatch.handler({ input: { slug: "me", for: "1d", ...input } as never })

  await assert.rejects(add({ target: "me" }), /a thread cannot watch itself/)
  await assert.rejects(add({ target: "missing" }), /no thread `missing` in this project or any other open one, so nothing is watched/)
  await assert.rejects(add({ target: "other", on: "rests" }), /`--on rests`/)
  await assert.rejects(add({ target: "other", for: "soon" }), /`--for soon` is not a duration/)
  // The same slug on ANOTHER board is a different thread, and may be watched.
  assert.equal((await add({ target: "me", project: "nub" })).watches[0]!.target.own, false)

  frizz.storage.setState("me", "archived")
  await assert.rejects(add({ target: "other" }), /Reopen this thread/)
  assert.equal(frizz.storage.listThreadStatusWatches("me", { armedOnly: true }).length, 1)
})

test("watch-board: --all, --on, --urgent-settle and --label read back, update in place, and refuse what conflicts", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  t.after(serve(frizz, nub))
  frizz.thread("orchestrator")
  const add = (input: Record<string, unknown>) => frizz.router.addOwnBoardWatch.handler({ input: { slug: "orchestrator", for: "1d", ...input } as never })

  await assert.rejects(add({ all: true, project: "nub" }), /`--all` watches every board, so it takes no `--project`/)
  await assert.rejects(add({ label: "   " }), /`--label`/)
  await assert.rejects(add({ on: "everything" }), /`--on everything`/)

  // The default watch reads back exactly what a board watch always reported.
  const own = await add({})
  assert.deepEqual(own.watches.map((w) => [w.board.slug, w.events, w.settle, w.urgentSettle, w.all]), [["frizz", ["queued", "question", "steps"], "2m", "30s", undefined]])
  assert.equal(frizz.storage.getBoardWatch(own.id)?.events, null, "the default classes store as null, as before they existed")

  const all = await add({ all: true, on: "queued,stuck", urgentSettle: "10s", label: "release" })
  assert.notEqual(all.id, own.id, "every board is a watch of its own beside this board's")
  const allView = all.watches.find((w) => w.id === all.id)!
  assert.deepEqual([allView.board, allView.all, allView.events, allView.urgentSettle, allView.label], [{ slug: "*", name: "every board" }, true, ["queued", "stuck"], "10s", "release"])

  assert.equal((await add({ all: true, on: "queued,stuck", urgentSettle: "10s", label: "release" })).alreadyArmed, true)
  const relabeled = await add({ all: true, on: "queued,stuck", urgentSettle: "10s", label: "ci" })
  assert.deepEqual([relabeled.id, relabeled.updated], [all.id, true])
  assert.equal(relabeled.watches.find((w) => w.id === all.id)!.label, "ci")

  // An urgent settle longer than the settle reads back as the settle: a stuck thread never waits longer.
  const slow = await add({ urgentSettle: "5m" })
  assert.deepEqual([slow.id, slow.updated, slow.watches.find((w) => w.id === own.id)!.urgentSettle], [own.id, true, "2m"])
})
