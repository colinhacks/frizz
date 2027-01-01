// WHAT A START SENDS OF THE FINISHED THREADS: nothing, unless one was written to while the server was down. The
// threads are read 25 a tick after the board is already being served, and each one that changes as it is read goes
// out whole to every open page (board-window.ts patchedBoardDelta). A real storage, tailer and board over real transcripts.
import { test } from "node:test"
import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BoardDelta, ThreadView } from "@frizz/shared"
import { createBoard } from "./board.ts"
import { Bus } from "./bus.ts"
import type { Project } from "./project.ts"
import { createStorage } from "./storage.ts"
import { createTailer } from "./tailer.ts"

const T0 = Date.now() - 60 * 60_000
const at = (second: number) => new Date(T0 + second * 1000).toISOString()
const user = (second: number, content: string) => JSON.stringify({ type: "user", timestamp: at(second), message: { role: "user", content } })
const reply = (second: number, text: string) => JSON.stringify({ type: "assistant", timestamp: at(second), message: { model: "claude-opus-5-6", stop_reason: "end_turn", content: [{ type: "text", text }] } })

// More than a few ticks of them (tailer.ts MAX_PRIME_ROWS_PER_TICK).
const FINISHED = Array.from({ length: 80 }, (_, n) => `finished-${n}`)
/** Filed away without a transcript: Claude Code deletes old ones. */
const GONE = "transcript-gone"
const OPEN = "still-open"

test("a start resends no finished thread but the one written to while the server was down", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-board-restart-"))
  const logDir = join(root, "-a-project")
  mkdirSync(logDir)
  const dir = join(root, "project")
  mkdirSync(dir)
  const project: Project = { dir, id: "p", name: "fixture", label: "fixture", stateDir: root, cwdSlug: "fixture" }
  const file = (slug: string) => join(logDir, `${slug}-sid.jsonl`)
  const seed = createStorage(join(root, "ui.db"), "p")
  for (const slug of [...FINISHED, GONE, OPEN]) {
    const finished = slug !== OPEN
    seed.upsertSession({ slug, session_id: `${slug}-sid`, thread_name: `frizz-${slug}`, spawned_at: at(0), last_read_at: null, unread: 0, exited: finished ? 1 : 0, archived: finished ? 1 : 0, rested_at: at(4), title_auto: 1, title: `Thread ${slug}`, state: finished ? "archived" : "open", meta: null, seen_at: null, transcript_id: null })
    seed.setBackend(slug, "claude")
    seed.setClaudeRuntime(slug, "broker")
    if (slug !== GONE) writeFileSync(file(slug), `${user(1, "go")}\n${reply(4, `The report of ${slug}.`)}\n`)
  }
  seed.close()

  /** One server's life: its first board, read before any finished thread is, then everything it published until all were. */
  const serve = async () => {
    const storage = createStorage(join(root, "ui.db"), "p")
    const tailer = createTailer({ project, storage, bus: new Bus(), onChange: () => {}, sessionLogDir: logDir, now: () => T0 + 120_000, brokerDaemonAlive: () => true, shellAlive: () => true })
    const bus = new Bus()
    const board = createBoard(project, storage, bus, tailer, "boot", { now: () => T0 + 120_000, claudeBrokerDaemonAlive: () => true })
    const sent = new Map<string, ThreadView>()
    try {
      const first = new Map((await board.rebuild()).threads.map((t) => [t.id, t]))
      bus.subscribe((event) => {
        if (event.type === "board-delta") for (const t of (event as BoardDelta).upserts) sent.set(t.id, t)
      })
      for (let i = 0; i < 20; i++) {
        tailer.tick()
        await board.rebuild()
      }
      assert.ok(storage.allSessions().every((row) => tailer.get(row.slug, row)), "every thread was read")
      const last = new Map((await board.rebuild()).threads.map((t) => [t.id, t]))
      return { first, sent, last }
    } finally {
      await board.stop()
      tailer.stop()
      storage.close()
    }
  }
  try {
    const before = await serve()
    assert.ok(before.sent.size >= FINISHED.length, "the first start ever has nothing saved, so it sends each as it reads it")

    const [written] = FINISHED
    appendFileSync(file(written!), `${user(30, "one more")}\n${reply(34, "And one more.")}\n`)
    const after = await serve()
    assert.deepEqual([...after.sent.keys()].filter((id) => id !== OPEN), [written])
    assert.equal(after.sent.get(written!)?.lastAssistant, "And one more.")
    for (const slug of [...FINISHED, GONE]) assert.deepEqual(after.first.get(slug), before.last.get(slug), `${slug}: the first board has it as the last server left it`)
    assert.equal(after.first.get(OPEN)?.lastAssistant, undefined, "an open thread waits for the read: it may notify or queue")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
