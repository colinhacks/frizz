// WHAT A START SENDS OF THE FINISHED THREADS: nothing, unless one was written to while the server was down. The
// threads are read 25 a tick after the board is already being served, and each one that changes as it is read goes
// out whole to every open page (board-window.ts patchedBoardDelta). A real storage, tailer and board over real transcripts.
import { test } from "node:test"
import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import type { Backend, BoardDelta, ThreadView } from "@frizz/shared"
import { acpTranscriptPath, createAcpBackend } from "./backend/acp-transcript.ts"
import { antigravityTranscriptPath, createAntigravityBackend } from "./backend/antigravity-transcript.ts"
import { createClaudeBackend } from "./backend/claude.ts"
import { createCodexBackend } from "./backend/codex.ts"
import { createOpencodeBackend, opencodeTranscriptPath } from "./backend/opencode-transcript.ts"
import { createBoard } from "./board.ts"
import { Bus } from "./bus.ts"
import { serializeDeliveryLedger } from "./delivery-ledger.ts"
import type { Project } from "./project.ts"
import { createStorage, type Storage } from "./storage.ts"
import { createTailer } from "./tailer.ts"

const T0 = Date.now() - 60 * 60_000
const at = (second: number) => new Date(T0 + second * 1000).toISOString()
const user = (second: number, content: string) => JSON.stringify({ type: "user", timestamp: at(second), message: { role: "user", content } })
const reply = (second: number, text: string) => JSON.stringify({ type: "assistant", timestamp: at(second), message: { model: "claude-opus-5-6", stop_reason: "end_turn", content: [{ type: "text", text }] } })

const acpTurn = (second: number, text: string) => [
  { kind: "user-message", at: at(second), text: "go" },
  { kind: "turn-end", at: at(second + 3), finalText: text, successful: true },
].map((record) => JSON.stringify(record)).join("\n")
const codexTurn = (second: number, text: string) => [
  { timestamp: at(second), type: "event_msg", payload: { type: "task_started", turn_id: `turn-${second}` } },
  { timestamp: at(second + 2), type: "event_msg", payload: { type: "agent_message", message: text, phase: "final_answer" } },
  { timestamp: at(second + 3), type: "event_msg", payload: { type: "task_complete", turn_id: `turn-${second}`, last_agent_message: text } },
].map((record) => JSON.stringify(record)).join("\n")
const codexRollout = (home: string, sid: string) => join(home, "sessions", "2026", "07", "10", `rollout-2026-07-10T21-58-43-${sid}.jsonl`)
/** A Codex child that ends in its own rollout, which writes nothing to its parent's. */
const CHILD = "00000000-0000-4000-8000-0000000000c1"
const childStarted = (second: number) => JSON.stringify({ timestamp: at(second), type: "event_msg", payload: { type: "item_completed", item: { type: "SubAgentActivity", id: "call_child", kind: "started", agent_thread_id: CHILD, agent_path: "/root/child" } } })

// More than a few ticks of them (tailer.ts MAX_PRIME_ROWS_PER_TICK).
const FINISHED = Array.from({ length: 80 }, (_, n) => `finished-${n}`)
/** Filed away without a transcript: Claude Code deletes old ones. */
const GONE = "transcript-gone"
const OPEN = "still-open"
/** A message canceled before the worker took it stays on its thread for good. */
const CANCELED = "message-canceled"
/** Read by the first server, and its transcript deleted before the next one starts. */
const DELETED = "transcript-deleted"
const EMPTIED = "transcript-emptied"
/** Codex, and done before its child was. */
const PARENT = "codex-with-a-child"
const PARENT_SID = "00000000-0000-4000-8000-000000000003"
const AGENTS = ["codex", "antigravity", "opencode", "acp"] as const satisfies readonly Backend[]
const quiet = (kind: Backend) => `${kind}-untouched`
const touched = (kind: Backend) => `${kind}-written-to`

test("a start resends no finished thread but the ones written to while the server was down", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-board-restart-"))
  const logDir = join(root, "-a-project")
  mkdirSync(logDir)
  const dir = join(root, "project")
  mkdirSync(dir)
  const project: Project = { dir, id: "p", name: "fixture", label: "fixture", stateDir: root, cwdSlug: "fixture" }
  const file = (slug: string) => join(logDir, `${slug}-sid.jsonl`)
  const codexHome = join(root, "codex")
  const claude = createClaudeBackend({ logDir })
  const agents = {
    codex: { backend: createCodexBackend({ codexHome }), path: (sid: string) => codexRollout(codexHome, sid), turn: codexTurn },
    antigravity: { backend: createAntigravityBackend({ stateDir: root }), path: (sid: string) => antigravityTranscriptPath(root, sid), turn: acpTurn },
    opencode: { backend: createOpencodeBackend({ stateDir: root }), path: (sid: string) => opencodeTranscriptPath(root, sid), turn: acpTurn },
    acp: { backend: createAcpBackend({ stateDir: root }), path: (sid: string) => acpTranscriptPath(root, sid), turn: acpTurn },
  }
  const finishedRow = (slug: string) => ({ slug, session_id: `${slug}-sid`, thread_name: `frizz-${slug}`, spawned_at: at(0), last_read_at: null, unread: 0, exited: 1, archived: 1, rested_at: at(4), title_auto: 1 as const, title: `Thread ${slug}`, state: "archived" as const, meta: null, seen_at: null, transcript_id: null })
  const openRow = (slug: string) => ({ ...finishedRow(slug), exited: 0, archived: 0, state: "open" as const })
  const seed = createStorage(join(root, "ui.db"), "p")
  for (const kind of AGENTS) {
    for (const slug of [quiet(kind), touched(kind)]) {
      seed.upsertSession(slug === quiet(kind) ? openRow(slug) : finishedRow(slug)) // the first server marks it done
      seed.setBackend(slug, kind)
      const sid = kind === "codex" ? `00000000-0000-4000-8000-00000000000${slug === quiet(kind) ? 1 : 2}` : `${slug}-sid`
      if (kind === "codex") seed.setAgentSession(slug, sid)
      const path = agents[kind].path(sid)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, `${agents[kind].turn(1, `The report of ${slug}.`)}\n`)
    }
  }
  seed.upsertSession(finishedRow(PARENT))
  seed.setBackend(PARENT, "codex")
  seed.setAgentSession(PARENT, PARENT_SID)
  writeFileSync(codexRollout(codexHome, PARENT_SID), `${childStarted(0)}\n${codexTurn(1, "The child is on it.")}\n`)
  const childTurn = codexTurn(1, "The child's report.").split("\n")
  writeFileSync(codexRollout(codexHome, CHILD), `${childTurn[0]}\n`)
  for (const slug of [...FINISHED, GONE, CANCELED, DELETED, EMPTIED, OPEN]) {
    seed.upsertSession(slug === OPEN ? openRow(slug) : finishedRow(slug))
    seed.setBackend(slug, "claude")
    seed.setClaudeRuntime(slug, "broker")
    if (slug === CANCELED) seed.setDeliveryLedger(slug, serializeDeliveryLedger([{ id: "d1", text: "never mind", state: "cancelled", at: at(5), updatedAt: at(6) }]))
    if (slug !== GONE) writeFileSync(file(slug), `${user(1, "go")}\n${reply(4, `The report of ${slug}.`)}\n`)
  }
  seed.close()

  /** One server's life: its first board, read before any finished thread is, then everything it published until all were. */
  const serve = async (meanwhile?: (storage: Storage) => void) => {
    let clock = T0 + 120_000
    const now = () => clock
    const storage = createStorage(join(root, "ui.db"), "p")
    const tailer = createTailer({ project, storage, bus: new Bus(), onChange: () => {}, sessionLogDir: logDir, codexHome, backendFor: (kind) => agents[kind as keyof typeof agents]?.backend ?? claude, now, brokerDaemonAlive: () => true, shellAlive: () => true })
    const bus = new Bus()
    const board = createBoard(project, storage, bus, tailer, "boot", { now, claudeBrokerDaemonAlive: () => true })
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
      if (meanwhile) {
        clock += 31_000 // past the tail cache's flush interval: everything read so far is saved as it reads now
        tailer.tick()
        meanwhile(storage)
        tailer.tick()
      }
      const last = new Map((await board.rebuild()).threads.map((t) => [t.id, t]))
      return { first, sent, last }
    } finally {
      await board.stop()
      tailer.stop()
      storage.close()
    }
  }
  try {
    const before = await serve((storage) => {
      for (const slug of AGENTS.map(quiet)) {
        storage.setExited(slug, true)
        storage.setState(slug, "archived", at(60))
      }
      appendFileSync(codexRollout(codexHome, CHILD), `${childTurn.slice(1).join("\n")}\n`)
    })
    assert.equal(before.first.get(PARENT)?.subAgents.length, 0)
    assert.ok(before.sent.size >= FINISHED.length, "the first start ever has nothing saved, so it sends each as it reads it")

    const [written] = FINISHED
    appendFileSync(file(written!), `${user(30, "one more")}\n${reply(34, "And one more.")}\n`)
    for (const kind of AGENTS) {
      const sid = kind === "codex" ? "00000000-0000-4000-8000-000000000002" : `${touched(kind)}-sid`
      appendFileSync(agents[kind].path(sid), `${agents[kind].turn(30, "And one more.")}\n`)
    }
    rmSync(file(DELETED))
    writeFileSync(file(EMPTIED), "")
    const after = await serve()
    assert.deepEqual([...after.sent.keys()].filter((id) => id !== OPEN).sort(), [written, ...AGENTS.map(touched)].sort())
    for (const kind of AGENTS) assert.equal(after.sent.get(touched(kind))?.lastAssistant, "And one more.")
    assert.equal(after.sent.get(written!)?.lastAssistant, "And one more.")
    for (const slug of [...FINISHED, GONE, CANCELED, PARENT, ...AGENTS.map(quiet)]) assert.deepEqual(after.first.get(slug), before.last.get(slug), `${slug}: the first board has it as the last server left it`)
    assert.equal(after.first.get(OPEN)?.lastAssistant, undefined, "an open thread waits for the read: it may notify or queue")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
