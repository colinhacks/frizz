// A thread a standing card keeps in the queue re-rests on a bare fence at every wake it handles quietly,
// and a board watch reported each of those rests as news: reylo's CI watcher woke its orchestrator for
// nothing several times an hour (2026-12-08). The board's view says when a rest is its fence alone, and
// the watch skips it. Built on a real storage, tailer and board, so the reading is the tailer's own.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { wakeDeliveryToken, type BoardSnapshot } from "@frizz/shared"
import { createBoard } from "./board.ts"
import { boardWatchBaseline, diffBoard } from "./board-watch.ts"
import { Bus } from "./bus.ts"
import type { Project } from "./project.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import { createTailer } from "./tailer.ts"

const T0 = Date.now() - 60 * 60_000
const at = (second: number) => new Date(T0 + second * 1000).toISOString()
const prompt = (second: number) => JSON.stringify({ type: "user", timestamp: at(second), message: { role: "user", content: "go" } })
const wake = (second: number) => JSON.stringify({ type: "user", timestamp: at(second), message: { role: "user", content: `main is green again.\n\n${wakeDeliveryToken(`w${second}`)}` } })
const reply = (second: number, text: string) => JSON.stringify({ type: "assistant", timestamp: at(second), message: { stop_reason: "end_turn", content: [{ type: "text", text }] } })
const REPORT = "**Needs you**: the cache test fails on a real bug.\n\n```awaiting\nstatus: needs_input\nfor: 1d\n---\nRead the cause above.\n```"
const BARE = "```awaiting\nstatus: needs_input\nfor: 1d\n```"

async function withBoard(run: (board: BoardSnapshot) => void) {
  const root = mkdtempSync(join(tmpdir(), "frizz-fence-alone-rest-"))
  const dir = join(root, "project")
  mkdirSync(join(dir, ".frizz"), { recursive: true })
  const logDir = join(root, "-a-project")
  mkdirSync(logDir)
  const project: Project = { dir, id: "p", name: "fixture", label: "fixture", stateDir: root, cwdSlug: "fixture" }
  const storage = createStorage(join(root, "ui.db"), "p")
  const thread = (slug: string, lines: string[]) => {
    const row: SessionRow = { slug, session_id: `${slug}-sid`, thread_name: `frizz-${slug}`, spawned_at: at(0), last_read_at: null, unread: 0, exited: 1, archived: 0, rested_at: at(9), title_auto: 1, title: `Thread ${slug}`, state: "open", meta: null, seen_at: null, transcript_id: null }
    storage.upsertSession(row)
    storage.setBackend(slug, "claude")
    writeFileSync(join(logDir, `${row.session_id}.jsonl`), lines.map((line) => line + "\n").join(""))
  }
  // Reported at 4s; a wake at 7s it answered with the fence alone at 8s.
  thread("quiet", [prompt(1), reply(4, REPORT), wake(7), reply(8, BARE)])
  // The same, but it answered the wake with something new.
  thread("said", [prompt(1), reply(4, REPORT), wake(7), reply(8, `CI is green again.\n\n${BARE}`)])
  const tailer = createTailer({ project, storage, bus: new Bus(), onChange: () => {}, sessionLogDir: logDir, now: () => T0 + 120_000, brokerDaemonAlive: () => false, shellAlive: () => true })
  for (let i = 0; i < 200 && !storage.allSessions().every((row) => tailer.get(row.slug)); i++) tailer.tick()
  const board = createBoard(project, storage, new Bus(), tailer, "fence-alone-rest", {
    now: () => T0 + 120_000,
    claudeBrokerDaemonAlive: () => false,
    subscribe: (async () => ({ unsubscribe: async () => {} })) as never,
  })
  try {
    run(await board.rebuild())
  } finally {
    await board.stop()
    tailer.stop()
    storage.close()
    rmSync(root, { recursive: true, force: true })
  }
}

test("a re-rest on the fence alone is marked on the view, and a board watch does not report it", async () => {
  await withBoard((board) => {
    const view = (slug: string) => board.threads.find((t) => t.id === slug)!
    assert.equal(view("quiet").restFenceAlone, true)
    assert.equal(view("said").restFenceAlone, undefined)
    assert.equal(view("quiet").needsYou, true, "its sign-off before still holds it in the queue")
    assert.equal(view("said").needsYou, true)

    // A watch armed before both rests: only the one that said something is news.
    const before = boardWatchBaseline([], "me")
    const { changes } = diffBoard(board.threads, before, { watcher: "me", nowMs: T0 + 120_000, settleMs: 0 })
    assert.deepEqual(changes.map((c) => c.slug), ["said"])
  })
})
