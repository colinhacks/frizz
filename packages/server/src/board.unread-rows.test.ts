// A restarted server starts its board before the tailer has read a single transcript, and a thread with a
// live process and no telemetry reads as running. These pin that nobody is shown, stamped or notified of
// such a board: the first one anybody sees is built from threads that have been read.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BoardSnapshot } from "@frizz/shared"
import { createBoard } from "./board.ts"
import { Bus } from "./bus.ts"
import type { Project } from "./project.ts"
import { ProducerStoppedError } from "./shutdown.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import type { SessionTelemetry, Tailer } from "./tailer.ts"

const T0 = "2026-07-09T10:00:00.000Z"

function row(over: Partial<SessionRow>): SessionRow {
  return { slug: "t", session_id: "s", thread_name: "frizz-t", spawned_at: T0, last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0, title: null, state: "open", meta: null, seen_at: null, transcript_id: null, ...over }
}
function tele(over: Partial<SessionTelemetry>): SessionTelemetry {
  return { turn: "idle", permPrompt: false, subAgents: [], bgShells: [], pendingQuestion: false, ...over }
}

function unreadBoard(t: { after(fn: () => unknown): void }, deps: { unreadMaxMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "frizz-board-unread-"))
  const project: Project = { dir, id: "project-uw", name: "fixture", label: "fixture", stateDir: dir, cwdSlug: "fixture" }
  const storage = createStorage(join(dir, "ui.db"), "p")
  for (const slug of ["first", "late"]) {
    storage.upsertSession(row({ slug, session_id: `sess-${slug}`, thread_name: `frizz-${slug}` }))
    storage.setRestedAt(slug, T0)
    storage.setBackend(slug, "claude")
    storage.setClaudeRuntime(slug, "broker")
  }
  const read = new Map<string, SessionTelemetry>()
  let finish = () => {}
  const rowsRead = new Promise<void>((resolve) => { finish = resolve })
  const tailer = {
    get: (slug: string) => read.get(slug),
    foreignIds: () => [], subAgent: () => undefined, forget: () => {},
    start: () => {}, stop: () => {}, tick: () => {},
    whenBoardRowsRead: () => rowsRead,
  } satisfies Tailer
  const bus = new Bus()
  const published: string[] = []
  bus.subscribe((event) => { published.push(event.type === "notify" ? `notify ${event.slug}` : event.type) })
  const board = createBoard(project, storage, bus, tailer, "uw", { claudeBrokerDaemonAlive: () => true, ...deps })
  t.after(async () => {
    await board.stop()
    storage.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { board, storage, read, finish, published }
}

test("a board whose threads are not read yet is neither served, published nor stamped until they are", async (t) => {
  const { board, storage, read, finish, published } = unreadBoard(t)
  await board.start()
  let served: BoardSnapshot | undefined
  const asked = board.snapshotState().then((state) => { served = state.board })
  board.refresh()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(served, undefined, "a page that asks now waits rather than counting a resting thread as running")
  assert.equal(published.length, 0)
  assert.equal(storage.getSession("first")!.running_since ?? null, null)

  read.set("first", tele({ turn: "idle" }))
  finish()
  await asked
  assert.equal(served!.threads.find((thread) => thread.id === "first")!.runtime, "turn-idle")
  assert.equal(published.join(), "board-delta", "the first board, and no notification for a thread already at rest")

  // `late` was not read when the first board went out.
  read.set("late", tele({ turn: "idle" }))
  assert.equal(board.refresh().threads.find((thread) => thread.id === "late")!.needsYou, true)
  assert.ok(!published.includes("notify late"), "its first reading is a baseline, not an arrival")
  read.set("late", tele({ turn: "in-flight" }))
  board.refresh()
  read.set("late", tele({ turn: "idle" }))
  board.refresh()
  assert.equal(published.filter((event) => event === "notify late").length, 1, "the next rest is one")
})

test("a board whose threads are never all read is served anyway, once it has waited long enough", async (t) => {
  const { board } = unreadBoard(t, { unreadMaxMs: 5 })
  await board.start()
  assert.equal((await board.snapshot()).threads.length, 2)
})

test("stopping a board refuses whoever is waiting for its first snapshot, rather than leaving or answering them", async (t) => {
  const { board } = unreadBoard(t)
  await board.start()
  const asked = [board.snapshot(), board.snapshotState()].map((ask) => assert.rejects(ask, ProducerStoppedError))
  await board.stop()
  await Promise.all(asked)
})
