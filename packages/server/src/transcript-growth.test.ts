import { test } from "node:test"
import assert from "node:assert/strict"
import fs, { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { StringDecoder } from "node:string_decoder"
import {
  __clearTranscriptCacheForTests,
  createBackendTranscriptFold,
  lineTranscriptFold,
  opencodeToolCards,
  projectWhole,
  readAntigravityChildTranscript,
  readCodexTranscriptFile,
  readLatestThreadTranscriptPage,
  readOpencodeChildTranscript,
  readThreadTranscript,
  readTranscriptFile,
  type TranscriptBackend,
  type TranscriptFold,
} from "./transcript.ts"
import { createLineFramer, isWholeJsonLine } from "./line-fold.ts"
import { createAntigravityNativeLineProjector } from "./antigravity-subagents.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import { createAcpBackend } from "./backend/acp-transcript.ts"
import { createOpencodeBackend, OPENCODE_TRANSCRIPT_DIR } from "./backend/opencode-transcript.ts"
import { ANTIGRAVITY_TRANSCRIPT_DIR, createAntigravityBackend } from "./backend/antigravity-transcript.ts"
import { createCodexBackend } from "./backend/codex.ts"
import type { AgentBackend } from "./backend/types.ts"
import type { Project } from "./project.ts"

// A transcript grows while its thread works, and it is read again after every append. Every reader must
// read only what was appended: the Codex, ACP, OpenCode and Antigravity readers read the WHOLE file on every
// read until 2026-12-17, each read a block a little bigger than the last, and macOS kept the freed blocks
// (plans/server-memory-2026-12.md). These two tests hold every backend to that: a fold fed the file in
// pieces holds what one pass over the same bytes projects, and no reader reads the file again as it grows.

// Deterministic, so a failing cut reproduces.
function prng(seed: number): () => number {
  return () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
}

const T = (s: number) => new Date(Date.UTC(2026, 11, 1, 12, 0, s)).toISOString()

/** A Frizz-written ACP-shaped transcript (the ACP, OpenCode and Antigravity bridges all write this). */
function acpRecords(turns: number): object[] {
  const out: object[] = [{ kind: "acp-session", at: T(0), agent: { id: "fake", name: "Fake", version: "1.0.0" }, acpSessionId: "ses_1", cwd: "/repo", model: "fake/model" }]
  for (let t = 0; t < turns; t++) {
    const s = t * 10
    out.push(
      { kind: "user-message", at: T(s + 1), text: `Question ${t}: héllo ✓ 日本語 — ${"words ".repeat(t % 7)}`, synthetic: false },
      { kind: "turn-start", at: T(s + 1) },
      { kind: "reasoning", at: T(s + 2), text: `Thinking about ${t}…` },
      { kind: "assistant-text", at: T(s + 2), text: `Working on ${t}. `, final: false, messageId: `m${t}a` },
      { kind: "tool-call", at: T(s + 3), id: `call_${t}`, name: t % 2 ? "bash" : "read", input: t % 2 ? { command: `echo ${t}` } : { filePath: `/repo/f${t}.ts` }, acp: { kind: t % 2 ? "execute" : "read", title: `step ${t}`, locations: [] } },
      { kind: "tool-result", at: T(s + 4), id: `call_${t}`, text: `output ${t} ✓\n${"line\n".repeat(t % 5)}` },
      { kind: "context-usage", at: T(s + 5), tokens: 1000 + t * 37, window: 200000 },
      { kind: "assistant-text", at: T(s + 6), text: `Done with ${t}.`, final: true, messageId: `m${t}b` },
      { kind: "turn-end", at: T(s + 6), finalText: `Done with ${t}.`, successful: true },
    )
    if (t === 3) out.push({ kind: "title", at: T(s + 7), title: "A fake thread" })
  }
  return out
}

/** An Antigravity sub-agent's own native transcript. */
function nativeRecords(steps: number): object[] {
  const out: object[] = []
  for (let i = 0; i < steps; i++) {
    const at = T(i)
    if (i % 4 === 0) out.push({ step_index: i, type: "USER_INPUT", status: "DONE", created_at: at, content: `Do part ${i} — ✓ ü` })
    else if (i % 4 === 1) out.push({ step_index: i, type: "PLANNER_RESPONSE", status: "DONE", created_at: at, model: "gemini-fake", content: `Plan ${i}`, tool_calls: [{ name: "run_command", args: { CommandLine: `"echo ${i}"` } }] })
    else if (i % 4 === 2) out.push({ step_index: i, type: "GENERIC", status: "DONE", created_at: at, content: `Command exited with code 0.\nCommand output:\n${i}\n` })
    else out.push({ step_index: i, type: "PLANNER_RESPONSE", status: "DONE", created_at: at, model: "gemini-fake", content: `Answer ${i}` })
  }
  return out
}

const jsonl = (records: object[]) => records.map((r) => JSON.stringify(r) + "\n").join("")

const CODEX_FIXTURES = join(import.meta.dirname, "backend/codex.fixtures")

function nativeFold(prefix: string): TranscriptFold {
  const { handle, out } = createAntigravityNativeLineProjector(prefix, opencodeToolCards)
  return lineTranscriptFold(createLineFramer(handle, isWholeJsonLine), () => out)
}

const CASES: Array<{ name: string; fold: (prefix: string) => TranscriptFold; files: () => Buffer[] }> = [
  ...(["acp", "opencode", "antigravity"] as const).map((backend: TranscriptBackend) => ({
    name: backend,
    fold: (prefix: string) => createBackendTranscriptFold(backend, prefix),
    files: () => [Buffer.from(jsonl(acpRecords(40)))],
  })),
  {
    name: "codex",
    fold: (prefix: string) => createBackendTranscriptFold("codex", prefix),
    files: () => readdirSync(CODEX_FIXTURES).filter((f) => f.endsWith(".jsonl")).map((f) => readFileSync(join(CODEX_FIXTURES, f))),
  },
  { name: "antigravity native", fold: nativeFold, files: () => [Buffer.from(jsonl(nativeRecords(80)))] },
]

for (const c of CASES) {
  test(`${c.name}: a fold fed the file in pieces holds what one pass over the same bytes projects, at every point it is read`, () => {
    const rand = prng(7)
    for (const file of c.files()) {
      // Read points at random bytes (mid-line and mid-character among them), each reached in random pieces
      // down to a single byte, the way appends and the bounded decode windows split a file.
      const cuts = [...new Set([...Array.from({ length: 24 }, () => Math.floor(rand() * file.length)), file.length])].sort((a, b) => a - b)
      const fold = c.fold("p")
      const decoder = new StringDecoder("utf8")
      let fed = 0
      for (const cut of cuts) {
        while (fed < cut) {
          const piece = Math.min(cut - fed, 1 + Math.floor(rand() * (rand() < 0.5 ? 8 : 4096)))
          const text = decoder.write(file.subarray(fed, fed + piece))
          fed += piece
          if (text) fold.ingest(text)
        }
        assert.equal(fold.stale?.() ?? false, false, "an append-only file never contradicts a line the fold already handled")
        const whole = projectWhole(c.fold("p"), new StringDecoder("utf8").write(file.subarray(0, cut)))
        assert.equal(JSON.stringify(fold.allMessages()), JSON.stringify(whole), `${c.name}: diverged at byte ${cut} of ${file.length}`)
      }
      assert.ok(fold.allMessages().length > 0, `${c.name}: the fixture projects something`)
    }
  })
}

test("a line handled before its newline that then grows makes the fold stale, and its owner refolds", () => {
  const fold = createBackendTranscriptFold("acp", "p")
  fold.ingest(JSON.stringify({ kind: "user-message", at: T(1), text: "one", synthetic: false }))
  assert.equal(fold.allMessages().length, 1, "a complete record is drawn before its newline lands")
  fold.ingest(` ${JSON.stringify({ kind: "user-message", at: T(2), text: "two", synthetic: false })}\n`)
  assert.equal(fold.stale?.(), true)
})

// ── The guard: every reader of a transcript file reads each appended byte about once ─────────────────

function readerCost(fn: () => void, path: string): { readSync: number; readFileSync: number } {
  const realReadSync = fs.readSync
  const realReadFileSync = fs.readFileSync
  const cost = { readSync: 0, readFileSync: 0 }
  fs.readSync = ((...args: Parameters<typeof fs.readSync>) => {
    const n = (realReadSync as (...a: Parameters<typeof fs.readSync>) => number)(...args)
    cost.readSync += n
    return n
  }) as typeof fs.readSync
  fs.readFileSync = ((...args: Parameters<typeof fs.readFileSync>) => {
    const out = (realReadFileSync as (...a: Parameters<typeof fs.readFileSync>) => string | Buffer)(...args)
    if (String(args[0]) === path) cost.readFileSync += out.length
    return out
  }) as typeof fs.readFileSync
  syncBuiltinESMExports()
  try {
    fn()
  } finally {
    fs.readSync = realReadSync
    fs.readFileSync = realReadFileSync
    syncBuiltinESMExports()
  }
  return cost
}

function row(over: Partial<SessionRow>): SessionRow {
  return { slug: "t", session_id: "frizz-uuid", thread_name: "frizz-t", spawned_at: new Date().toISOString(), last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0, title: null, state: "open", meta: null, seen_at: null, transcript_id: null, ...over }
}

interface GrowingReader {
  name: string
  /** Lay the thread out under `dir`: the file the reader reads, and the read itself. */
  setup(dir: string): { path: string; line: (i: number) => string; read: () => unknown }
}

const claudeLine = (i: number) => JSON.stringify(i % 2
  ? { type: "assistant", timestamp: T(i), message: { id: `a${i}`, content: [{ type: "text", text: `answer ${i} ✓ ${"x".repeat(300)}` }] } }
  : { type: "user", timestamp: T(i), message: { role: "user", content: `question ${i} ${"y".repeat(300)}` } })
const codexLine = (i: number) => JSON.stringify({ type: "event_msg", timestamp: T(i), payload: { type: i % 2 ? "agent_message" : "user_message", message: `${i % 2 ? "Answer" : "Question"} ${i} ✓ ${"z".repeat(300)}` } })
const ACP_POOL = acpRecords(200)
const NATIVE_POOL = nativeRecords(400)
const acpLine = (i: number) => JSON.stringify(ACP_POOL[i % ACP_POOL.length])
const nativeLine = (i: number) => JSON.stringify(NATIVE_POOL[i % NATIVE_POOL.length])

/** A thread row of an ACP-shaped backend, read by both of a thread's readers. */
function threadRow(name: string, kind: "acp" | "opencode" | "antigravity", subdir: string, make: (stateDir: string) => AgentBackend): GrowingReader {
  return {
    name: `${name} thread (the push reader and the page)`,
    setup(dir) {
      const store = createStorage(join(dir, "ui.db"), "p")
      store.upsertSession(row({}))
      store.setBackend("t", kind)
      const backend = make(dir)
      const backendFor = () => backend
      mkdirSync(join(dir, subdir), { recursive: true })
      const path = backend.transcriptPath("frizz-uuid")!
      const project = { cwdSlug: "-unused" } as unknown as Project
      return {
        path,
        line: acpLine,
        read: () => {
          readThreadTranscript(project, store, "t", backendFor)
          readLatestThreadTranscriptPage(project, store, "t", backendFor)
        },
      }
    },
  }
}

const READERS: GrowingReader[] = [
  { name: "a Claude sub-agent's file", setup: (dir) => { const path = join(dir, "agent-1.jsonl"); return { path, line: claudeLine, read: () => readTranscriptFile(path) } } },
  { name: "a Codex sub-agent's rollout", setup: (dir) => { const path = join(dir, "rollout-child.jsonl"); return { path, line: codexLine, read: () => readCodexTranscriptFile(path) } } },
  { name: "an OpenCode sub-agent's file", setup: (dir) => { const path = join(dir, "child.jsonl"); return { path, line: acpLine, read: () => readOpencodeChildTranscript(path) } } },
  { name: "an Antigravity sub-agent's native file", setup: (dir) => { const path = join(dir, "transcript.jsonl"); return { path, line: nativeLine, read: () => readAntigravityChildTranscript(path) } } },
  threadRow("an ACP", "acp", "acp", (stateDir) => createAcpBackend({ stateDir })),
  threadRow("an OpenCode", "opencode", OPENCODE_TRANSCRIPT_DIR, (stateDir) => createOpencodeBackend({ stateDir })),
  threadRow("an Antigravity", "antigravity", ANTIGRAVITY_TRANSCRIPT_DIR, (stateDir) => createAntigravityBackend({ stateDir })),
  {
    name: "a Codex thread (the push reader and the page)",
    setup(dir) {
      const id = "019f4e0c-8ab2-7bc3-8b19-fc108b2d3114"
      const day = join(dir, "sessions", "2026", "12", "01")
      mkdirSync(day, { recursive: true })
      const path = join(day, `rollout-2026-12-01T12-00-00-${id}.jsonl`)
      writeFileSync(path, JSON.stringify({ type: "session_meta", timestamp: T(0), payload: { id, cwd: "/repo", timestamp: T(0) } }) + "\n")
      const store = createStorage(join(dir, "ui.db"), "p")
      store.upsertSession(row({}))
      store.setBackend("t", "codex")
      store.setAgentSession("t", id)
      const backend = createCodexBackend({ codexHome: dir })
      const project = { cwdSlug: "-unused" } as unknown as Project
      return {
        path,
        line: codexLine,
        read: () => {
          readThreadTranscript(project, store, "t", () => backend)
          readLatestThreadTranscriptPage(project, store, "t", () => backend)
        },
      }
    },
  },
]

for (const reader of READERS) {
  test(`${reader.name}: read after every append, it reads only what was appended`, () => {
    __clearTranscriptCacheForTests()
    const dir = mkdtempSync(join(tmpdir(), "frizz-growth-"))
    try {
      const { path, line, read } = reader.setup(dir)
      // Half a megabyte of history, then forty appends of a few records each, read after every one. A
      // reader that reads the whole file again reads 20 MB over the forty; one that reads what was
      // appended reads about 60 KB.
      let i = 0
      let history = ""
      while (Buffer.byteLength(history) < 512 * 1024) history += line(i++) + "\n"
      appendFileSync(path, history)
      read()
      for (let round = 0; round < 40; round++) {
        let appended = ""
        for (let k = 0; k < 4; k++) appended += line(i++) + "\n"
        appendFileSync(path, appended)
        const cost = readerCost(read, path)
        assert.equal(cost.readFileSync, 0, `${reader.name}: read the whole file with readFileSync`)
        // Each of a thread's two readers may read the appended bytes once, plus a fixed peek at the head.
        const bound = 2 * Buffer.byteLength(appended) + 16 * 1024
        assert.ok(cost.readSync <= bound, `${reader.name}: read ${cost.readSync} bytes after a ${Buffer.byteLength(appended)}-byte append (bound ${bound})`)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

// More threads than any cache kept by count, read in turn as a board's subscribed pages read them: a cache
// that remembers fewer files than that forgets each one before its next read, and the read starts over
// from byte 0. The page's running hashes were kept for 16 files until 2026-12-17.
test("a board of forty threads read in turn reads only what was appended to each", () => {
  __clearTranscriptCacheForTests()
  const root = mkdtempSync(join(tmpdir(), "frizz-growth-board-"))
  try {
    const kinds = READERS.filter((r) => r.name.endsWith("thread (the push reader and the page)"))
    const board = Array.from({ length: 40 }, (_, k) => {
      const dir = join(root, String(k))
      mkdirSync(dir)
      return kinds[k % kinds.length]!.setup(dir)
    })
    let i = 0
    for (const thread of board) {
      let history = ""
      while (Buffer.byteLength(history) < 256 * 1024) history += thread.line(i++) + "\n"
      appendFileSync(thread.path, history)
      thread.read()
    }
    for (let round = 0; round < 3; round++) {
      let appended = 0
      let read = 0
      for (const thread of board) {
        const text = thread.line(i++) + "\n" + thread.line(i++) + "\n"
        appendFileSync(thread.path, text)
        appended += Buffer.byteLength(text)
        read += readerCost(thread.read, thread.path).readSync
      }
      const bound = 2 * appended + board.length * 16 * 1024
      assert.ok(read <= bound, `round ${round}: read ${read} bytes for ${appended} appended across ${board.length} threads (bound ${bound})`)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
