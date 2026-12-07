import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { matchesEveryWord } from "@frizz/shared"
import { createStorage, type SessionRow } from "./storage.ts"
import { Bus } from "./bus.ts"
import type { Project } from "./project.ts"
import type { AppContext } from "./context.ts"
import { createTailer, FOREIGN_KEPT_AT_REST_MS } from "./tailer.ts"
import { createBoard } from "./board.ts"
import { findRolloutById, ROLLOUT_SCAN_CAP } from "./backend/codex.ts"
import { createRouter } from "./router.ts"
import { fallbackTitle } from "./dispatch.ts"
import { createSessionHistory, readClaudeTranscript, searchHistory, TITLE_TAIL_BYTES, type HistorySession } from "./session-history.ts"
import { HEAD_BYTES } from "./discover.ts"

// THE WHOLE HISTORY OF A PROJECT'S OUTSIDE SESSIONS (session-history.ts): the same sessions the tailer's
// scans would surface were they fresh, named by the board's rule, read from heads and tails only.

const DAY = 24 * 60 * 60_000
const NOW = Date.parse("2026-12-08T12:00:00.000Z")

const user = (text: string) => JSON.stringify({ type: "user", timestamp: "2026-11-01T00:00:00.000Z", message: { role: "user", content: [{ type: "text", text }] } })
const toolResult = JSON.stringify({ type: "user", timestamp: "2026-11-01T00:00:00.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "output" }] } })
const assistant = (text = "ok") => JSON.stringify({ type: "assistant", timestamp: "2026-11-01T00:00:01.000Z", message: { role: "assistant", content: [{ type: "text", text }], stop_reason: "end_turn" } })
const aiTitle = (title: string) => JSON.stringify({ type: "ai-title", aiTitle: title, sessionId: "x" })

const ids = {
  named: "11111111-1111-4111-8111-111111111111",
  renamed: "22222222-2222-4222-8222-222222222222",
  unnamed: "33333333-3333-4333-8333-333333333333",
  silent: "44444444-4444-4444-8444-444444444444",
  owned: "55555555-5555-4555-8555-555555555555",
  dispatched: "66666666-6666-4666-8666-666666666666",
}

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

function writeAt(path: string, lines: string[], mtimeMs: number): void {
  writeFileSync(path, lines.map((l) => `${l}\n`).join(""))
  utimesSync(path, new Date(mtimeMs), new Date(mtimeMs))
}

function claudeFixture() {
  const root = tmp("frizz-history-")
  const logDir = join(root, "-a-project")
  mkdirSync(logDir, { recursive: true })
  const file = (id: string, lines: string[], ageMs: number) => writeAt(join(logDir, `${id}.jsonl`), lines, NOW - ageMs)
  // Claude writes `ai-title` again and again; the LAST one is the name, and in a long session it is far
  // past the head. The filler between makes the file larger than the tail window, so the head's older
  // name is out of the tail's reach and only reading the tail gets the newer one.
  const filler = Array.from({ length: Math.ceil((TITLE_TAIL_BYTES * 1.5) / 1000) }, () => assistant("x".repeat(960)))
  file(ids.renamed, [user("start the thing"), aiTitle("First name"), ...filler, aiTitle("Second name"), aiTitle("Final name"), assistant()], 3 * DAY)
  file(ids.named, [user("fix the flaky runner"), aiTitle("Flaky runner fix"), assistant()], 10 * DAY)
  // No name: the opening HUMAN turn names it, never a tool result before it nor a later turn.
  file(ids.unnamed, [toolResult, user("please investigate the windows build failure in CI today"), assistant(), user("now the linux one")], 40 * DAY)
  // No human turn at all: the short id.
  file(ids.silent, [assistant("hello")], 90 * DAY)
  // A row owns this one.
  file(ids.owned, [user("owned by a row"), assistant()], 5 * DAY)
  // Frizz dispatched this one: its opening names its own scratch directory, row or no row.
  file(ids.dispatched, [user(`Your scratch directory is \`.frizz/threads/${ids.dispatched}/\` — yours.`), assistant()], 5 * DAY)
  return { root, logDir }
}

test("session history: every outside Claude session, named by the board's rule, newest first", async () => {
  const { root, logDir } = claudeFixture()
  try {
    const history = createSessionHistory({
      sources: () => ({ logDir, cwds: [], codexHome: join(root, "no-codex") }),
      ownedIds: () => new Set([ids.owned]),
    })
    const listed = await history.list()
    assert.deepEqual(listed.map((s) => s.id), [ids.renamed, ids.named, ids.unnamed, ids.silent])
    const byId = new Map(listed.map((s) => [s.id, s]))
    assert.equal(byId.get(ids.renamed)?.title, "Final name", "the LAST ai-title wins, read from the tail")
    assert.equal(byId.get(ids.renamed)?.titleAuto, false)
    assert.equal(byId.get(ids.named)?.title, "Flaky runner fix", "a file that is all head names itself from it")
    assert.equal(byId.get(ids.unnamed)?.title, fallbackTitle("please investigate the windows build failure in CI today"))
    assert.equal(byId.get(ids.unnamed)?.titleAuto, true)
    assert.equal(byId.get(ids.silent)?.title, `Session ${ids.silent.slice(0, 8)}`)
    assert.equal(byId.get(ids.silent)?.backend, "claude")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("session history: a file's reading is kept until its size or mtime moves", async () => {
  const { root, logDir } = claudeFixture()
  try {
    const history = createSessionHistory({ sources: () => ({ logDir, cwds: [], codexHome: join(root, "no-codex") }), ownedIds: () => new Set() })
    const path = join(logDir, `${ids.named}.jsonl`)
    assert.equal((await history.list()).find((s) => s.id === ids.named)?.title, "Flaky runner fix")
    // Same size, same mtime, different bytes: the kept reading answers, so the file was not read again.
    const { mtimeMs, size } = statSync(path)
    const swapped = [user("fix the flaky runner"), aiTitle("Flaky runner FIX"), assistant()]
    writeAt(path, swapped, mtimeMs)
    assert.equal(statSync(path).size, size)
    assert.equal((await history.list()).find((s) => s.id === ids.named)?.title, "Flaky runner fix", "unchanged size and mtime are not re-read")
    // A moved mtime is a changed file.
    writeAt(path, swapped, mtimeMs + 1000)
    assert.equal((await history.list()).find((s) => s.id === ids.named)?.title, "Flaky runner FIX")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("session history: Codex rollouts of this project, named by codex's sidecar first, children and Frizz's own left out", async () => {
  const root = tmp("frizz-history-codex-")
  const home = join(root, "codex")
  const shard = join(home, "sessions", "2026", "11", "01")
  mkdirSync(shard, { recursive: true })
  const write = (id: string, meta: Record<string, unknown>, opening: string | undefined, ageMs: number) => writeAt(
    join(shard, `rollout-2026-11-01T00-00-00-${id}.jsonl`),
    [
      // Line 1 inlines base_instructions in real rollouts, past a small head read, and the opening turn
      // starts past the first head-sized read of the file.
      JSON.stringify({ timestamp: "2026-11-01T00:00:00.000Z", type: "session_meta", payload: { session_id: id, base_instructions: { text: "x".repeat(200_000) }, ...meta } }),
      JSON.stringify({ timestamp: "2026-11-01T00:00:00.500Z", type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "y".repeat(100_000) }] } }),
      ...(opening ? [JSON.stringify({ timestamp: "2026-11-01T00:00:01.000Z", type: "event_msg", payload: { type: "user_message", message: opening } })] : []),
    ],
    NOW - ageMs,
  )
  const NAMED = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
  const OPENING = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
  const CHILD = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
  const ELSEWHERE = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
  const FRIZZ = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
  write(NAMED, { cwd: "/work/app", thread_source: "user" }, "something long and specific", 2 * DAY)
  write(OPENING, { cwd: "/private/work/app", thread_source: "user" }, "refactor the billing module tonight", 30 * DAY)
  write(CHILD, { cwd: "/work/app", thread_source: "subagent" }, "child work", 3 * DAY)
  write(ELSEWHERE, { cwd: "/work/other", thread_source: "user" }, "other project", 3 * DAY)
  write(FRIZZ, { cwd: "/work/app", thread_source: "user", originator: "frizz" }, "frizz wrote this", 3 * DAY)
  writeFileSync(join(home, "session_index.jsonl"), `${JSON.stringify({ id: NAMED, thread_name: "Explain account status" })}\n`)
  try {
    const history = createSessionHistory({
      sources: () => ({ logDir: join(root, "no-claude"), cwds: ["/work/app", "/private/work/app"], codexHome: home }),
      ownedIds: () => new Set(),
    })
    const listed = await history.list()
    assert.deepEqual(listed.map((s) => [s.id, s.backend, s.title, s.titleAuto]), [
      [NAMED, "codex", "Explain account status", false],
      [OPENING, "codex", fallbackTitle("refactor the billing module tonight"), true],
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("searchHistory: every word in any order, the board's own left out, paged newest first", () => {
  const s = (id: string, title: string, modifiedMs: number): HistorySession => ({ id, title, modifiedMs, backend: "claude", path: `/x/${id}`, titleAuto: false })
  const sessions = [s("a", "Fix the auth cache", 50), s("b", "Auth flow cleanup", 40), s("c", "Cache warmup for auth", 30), s("d", "Unrelated", 20), s("e", "AUTH cache again", 10)]
  assert.equal(matchesEveryWord("Fix the auth cache", "CACHE auth"), true)
  assert.equal(matchesEveryWord("Fix the auth cache", "auth flow"), false)
  assert.deepEqual(searchHistory(sessions, "cache auth", 10, undefined, new Set()).sessions.map((x) => x.id), ["a", "c", "e"])
  assert.deepEqual(searchHistory(sessions, "auth", 10, undefined, new Set(["b"])).sessions.map((x) => x.id), ["a", "c", "e"], "a session the board shows is not offered again")
  const first = searchHistory(sessions, "auth", 2, undefined, new Set())
  assert.deepEqual(first.sessions.map((x) => x.id), ["a", "b"])
  assert.ok(first.next)
  const second = searchHistory(sessions, "auth", 2, first.next, new Set())
  assert.deepEqual(second.sessions.map((x) => x.id), ["c", "e"])
  assert.equal(second.next, undefined)
})

// ---- opening one: the tailer keeps it past the window, and the router takes only what the history found ----

function tailerHarness() {
  const root = tmp("frizz-history-tail-")
  const logDir = join(root, "-a-project")
  mkdirSync(logDir, { recursive: true })
  const storage = createStorage(join(root, "ui.db"), "p")
  const clock = { ms: NOW }
  const tailer = createTailer({
    project: { cwdSlug: "x", id: "p", dir: root, stateDir: root, name: "p", label: "p" } as Project,
    storage,
    bus: new Bus(),
    onChange: () => {},
    now: () => clock.ms,
    paneDead: () => false,
    sessionLogDir: logDir,
  })
  const router = createRouter({ project: { dir: root, stateDir: root, id: "p" }, storage, tailer } as unknown as AppContext)
  const board = () => createBoard({ cwdSlug: "x", id: "p", dir: root, stateDir: root, name: "p", label: "p" } as Project, storage, new Bus(), tailer, "boot")
  return { root, logDir, storage, tailer, router, board, clock, cleanup: () => { tailer.stop(); storage.close?.(); rmSync(root, { recursive: true, force: true }) } }
}

test("openSession: an old outside session joins the board past the window, only by an id the history lists, until a row owns it", async () => {
  const h = tailerHarness()
  try {
    const OLD = "77777777-7777-4777-8777-777777777777"
    const FRESH = "88888888-8888-4888-8888-888888888888"
    writeAt(join(h.logDir, `${OLD}.jsonl`), [user("dig up the old migration"), aiTitle("Old migration"), assistant("done")], NOW - 30 * DAY)
    writeAt(join(h.logDir, `${FRESH}.jsonl`), [user("today's work"), assistant("done")], NOW - 60_000)
    h.tailer.tick()
    assert.deepEqual(h.tailer.foreignIds(), [FRESH], "an old session is past the window")

    // The search offers the old one, and not the fresh one the board already shows.
    const found = await h.router.searchSessions.handler({ input: { query: "migration", limit: 10 } })
    assert.deepEqual(found.sessions.map((s) => s.id), [OLD])
    assert.deepEqual((await h.router.searchSessions.handler({ input: { query: "work", limit: 10 } })).sessions, [], "the fresh one is on the board already")

    // A uuid the history does not list is refused: not a file here, and not one a row owns.
    await assert.rejects(h.router.openSession.handler({ input: { id: "99999999-9999-4999-8999-999999999999" } }))

    assert.deepEqual(await h.router.openSession.handler({ input: { id: OLD } }), { slug: OLD })
    h.tailer.tick()
    assert.deepEqual(h.tailer.foreignIds(), [FRESH, OLD])
    assert.equal(h.tailer.get(OLD)?.aiTitle, "Old migration")
    assert.equal(h.tailer.get(OLD)?.turn, "idle")
    assert.deepEqual((await h.router.searchSessions.handler({ input: { query: "migration", limit: 10 } })).sessions, [], "once on the board it is not offered again")

    // Adopted (a row now owns its id): it is a registered thread, and the kept entry goes.
    h.storage.upsertSession({ slug: OLD, session_id: OLD, thread_name: `frizz-${OLD}`, spawned_at: "2026-12-08T00:00:00.000Z", last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0, title: null, state: null, meta: null, seen_at: null, transcript_id: null } as SessionRow)
    h.tailer.tick()
    for (let i = 0; i < 5; i++) h.tailer.tick() // the next scan tick
    assert.deepEqual(h.tailer.foreignIds(), [FRESH])
    await assert.rejects(h.router.openSession.handler({ input: { id: OLD } }), "a session a row owns is no longer an outside one")
  } finally {
    h.cleanup()
  }
})

// A file a little past the head: its tail window starts INSIDE the head, but the head still stops short of
// the end, and the newest name sits between the two. Reading the head alone for such a file lost the name.
test("session history: a name past the head is found when the tail window overlaps the head", async () => {
  const root = tmp("frizz-history-overlap-")
  try {
    const path = join(root, `${ids.named}.jsonl`)
    const pad = (bytes: number) => Array.from({ length: Math.ceil(bytes / 1000) }, () => assistant("x".repeat(940)))
    const lines = [user("open the thing"), aiTitle("Early name"), ...pad(150_000), aiTitle("Latest name"), ...pad(140_000)]
    writeAt(path, lines, NOW - DAY)
    const size = statSync(path).size
    assert.ok(size > HEAD_BYTES && size - TITLE_TAIL_BYTES < HEAD_BYTES, `fixture is ${size} bytes: past the head, its tail overlapping it`)
    assert.equal((await readClaudeTranscript(path, ids.named, size)).aiTitle, "Latest name")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// A terminal closed on a pending tool call leaves a transcript whose last turn never ended. Found in the
// history, it has to open for reading; a session still working in its terminal must not.
test("openSession: an interrupted old session opens and is listed; a recently written one is refused and offered again", async () => {
  const h = tailerHarness()
  try {
    const pending = JSON.stringify({ type: "assistant", timestamp: "2026-11-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "make" } }], stop_reason: "tool_use" } })
    const INTERRUPTED = "aaaaaaaa-1111-4111-8111-111111111111"
    writeAt(join(h.logDir, `${INTERRUPTED}.jsonl`), [user("build the release"), aiTitle("Release build"), pending], NOW - 30 * DAY)
    // Twenty sessions fresh enough for the board fill its cap, so a 21st, written ten minutes ago and still
    // mid-turn, is left to the history: the one way a session the board does not list can still be live.
    for (let i = 0; i < 20; i++) writeAt(join(h.logDir, `bbbbbbbb-0000-4000-8000-${String(i).padStart(12, "0")}.jsonl`), [user(`fresh ${i}`), assistant()], NOW - 60_000 - i * 1000)
    const LIVE = "cccccccc-2222-4222-8222-222222222222"
    writeAt(join(h.logDir, `${LIVE}.jsonl`), [user("run the live build"), aiTitle("Live build"), pending], NOW - 10 * 60_000)
    h.tailer.tick()
    assert.equal(h.tailer.foreignIds().length, 20)
    assert.ok(!h.tailer.foreignIds().includes(LIVE))

    assert.deepEqual(await h.router.openSession.handler({ input: { id: INTERRUPTED } }), { slug: INTERRUPTED })
    assert.equal(h.tailer.get(INTERRUPTED)?.turn, "in-flight", "its last turn never ended")
    assert.equal(h.tailer.foreignAtRest?.(INTERRUPTED), true, `kept, and unchanged for more than ${FOREIGN_KEPT_AT_REST_MS}ms`)
    const listed = (await h.board().snapshot()).threads.find((t) => t.id === INTERRUPTED)
    assert.equal(listed?.foreign, true, "the board lists it, read-only")
    assert.equal(listed?.title, "Release build")

    await assert.rejects(h.router.openSession.handler({ input: { id: LIVE } }), /still running/)
    assert.ok(!h.tailer.foreignIds().includes(LIVE), "let go again")
    assert.equal(h.tailer.foreignAtRest?.(LIVE), false, "so no message can adopt it")
    assert.ok(!(await h.board().snapshot()).threads.some((t) => t.id === LIVE), "and the board does not list it")
    assert.deepEqual((await h.router.searchSessions.handler({ input: { query: "live build", limit: 10 } })).sessions.map((s) => s.id), [LIVE], "the search offers it for another try")
    // A FRESH session mid-turn is in the board's set but not at rest, so nothing can adopt it either.
    const SPINNING = "dddddddd-3333-4333-8333-333333333333"
    writeAt(join(h.logDir, `${SPINNING}.jsonl`), [user("now"), pending], NOW - 1000)
    for (let i = 0; i < 5 && !h.tailer.foreignIds().includes(SPINNING); i++) h.tailer.tick()
    assert.ok(h.tailer.foreignIds().includes(SPINNING))
    assert.equal(h.tailer.foreignAtRest?.(SPINNING), false)
  } finally {
    h.cleanup()
  }
})

// The ranked walk the board's scan uses stops at ROLLOUT_SCAN_CAP files across every project on the
// machine. The history, and the lookup that reads an opened session's transcript, cover the whole tree.
test("codex: an old session behind more than the scan cap of newer rollouts is still listed and found", async () => {
  const root = tmp("frizz-history-codex-cap-")
  const home = join(root, "codex")
  const newer = join(home, "sessions", "2026", "11", "30")
  const older = join(home, "sessions", "2025", "01", "02")
  mkdirSync(newer, { recursive: true })
  mkdirSync(older, { recursive: true })
  try {
    const line = (id: string, cwd: string) => `${JSON.stringify({ timestamp: "2026-11-30T00:00:00.000Z", type: "session_meta", payload: { session_id: id, cwd, thread_source: "user" } })}\n`
    for (let i = 0; i <= ROLLOUT_SCAN_CAP; i++) {
      const id = `eeeeeeee-0000-4000-8000-${String(i).padStart(12, "0")}`
      writeFileSync(join(newer, `rollout-2026-11-30T00-00-00-${id}.jsonl`), line(id, "/work/other"))
    }
    const OLD = "ffffffff-1111-4111-8111-111111111111"
    writeAt(join(older, `rollout-2025-01-02T00-00-00-${OLD}.jsonl`), [line(OLD, "/work/app").trim(), JSON.stringify({ timestamp: "2025-01-02T00:00:01.000Z", type: "event_msg", payload: { type: "user_message", message: "tune the old cache" } })], Date.parse("2025-01-02T00:00:00.000Z"))
    assert.ok(findRolloutById(OLD, home)?.endsWith(`-${OLD}.jsonl`), "the lookup goes past the cap by name")
    const history = createSessionHistory({ sources: () => ({ logDir: join(root, "no-claude"), cwds: ["/work/app"], codexHome: home }), ownedIds: () => new Set() })
    assert.deepEqual((await history.list()).map((s) => s.id), [OLD])
    // Every other project's rollout is now known to be elsewhere: a second listing reads none of them.
    assert.deepEqual((await history.list()).map((s) => s.id), [OLD])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
