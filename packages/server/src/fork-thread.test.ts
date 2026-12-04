// Forking a Claude thread (2026-12-04): the pieces a fork is built from, each at the level it lives at.
// The whole path (dialog → forkThread → a real SDK fork → the fork's own board row) is driven on a live
// stack; these pin the parts that decide WHERE the cut is and WHAT the fork owns.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { DISPATCH_TASK_BANNER_MARKER } from "@frizz/shared"
import { sessionOptions } from "./backend/claude-agent-sdk.ts"
import type { Project } from "./project.ts"
import { syncQuestionFences } from "./question-fences.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import { claudeLastTurnEnd, claudeTurnEnd, parseTranscript } from "./transcript.ts"
import { asidePrompt } from "./aside.ts"

const SID = "6f1d3c8e-2b4a-4c1e-9f0a-1b2c3d4e5f60"

test("a fork resumes the original's session as a COPY under the pinned id, cut at the kept turn", () => {
  assert.deepEqual(sessionOptions({ kind: "fork", sessionId: SID, from: "a1b2c3d4-0000-4000-8000-000000000001", at: "uuid-of-turn-1" }, SID), {
    resume: "a1b2c3d4-0000-4000-8000-000000000001",
    forkSession: true,
    sessionId: SID,
    resumeSessionAt: "uuid-of-turn-1",
  })
  assert.equal("resumeSessionAt" in sessionOptions({ kind: "fork", sessionId: SID, from: "a1b2c3d4-0000-4000-8000-000000000001" }, SID), false, "no cut keeps the whole conversation")
  assert.deepEqual(sessionOptions({ kind: "new", sessionId: SID }, SID), { sessionId: SID })
  assert.deepEqual(sessionOptions({ kind: "resume", sessionId: SID }, SID), { resume: SID })
  assert.throws(() => sessionOptions({ kind: "fork", sessionId: SID, from: "../escape" }, SID), "the original's id reaches a file path, so it is validated")
})

function transcriptHarness(lines: object[]) {
  const cwdSlug = `-tmp-frizz-fork-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  const dir = join(homedir(), ".claude", "projects", cwdSlug)
  mkdirSync(dir, { recursive: true })
  const id = `fork-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  const text = lines.map((l) => JSON.stringify(l) + "\n").join("")
  writeFileSync(join(dir, `${id}.jsonl`), text)
  const offsetOf = (i: number) => Buffer.byteLength(lines.slice(0, i).map((l) => JSON.stringify(l) + "\n").join(""))
  return { id, project: { cwdSlug } as unknown as Project, offsetOf, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test("a fork point is read back from the rest divider, and only a finished turn's last record is one", () => {
  const h = transcriptHarness([
    { type: "user", uuid: "u1", timestamp: "2026-12-04T10:00:00.000Z", message: { role: "user", content: "go" } },
    { type: "assistant", uuid: "a1", timestamp: "2026-12-04T10:00:01.000Z", message: { id: "m1", stop_reason: "tool_use", content: [{ type: "text", text: "working" }] } },
    { type: "assistant", uuid: "a2", timestamp: "2026-12-04T10:00:05.000Z", message: { id: "m2", stop_reason: "end_turn", content: [{ type: "text", text: "ALPHA" }] } },
  ])
  try {
    assert.deepEqual(claudeTurnEnd(h.project, h.id, `claude:${h.id}:${h.offsetOf(2)}#rest`), { uuid: "a2", at: "2026-12-04T10:00:05.000Z" })
    assert.equal(claudeTurnEnd(h.project, h.id, `claude:${h.id}:${h.offsetOf(1)}#rest`), undefined, "a record mid-turn would cut the turn in half")
    assert.equal(claudeTurnEnd(h.project, h.id, `claude:${h.id}:${h.offsetOf(0)}#rest`), undefined, "a user record is not a turn's end")
    assert.equal(claudeTurnEnd(h.project, h.id, `claude:${h.id}:${h.offsetOf(2)}`), undefined, "only a rest divider names a cut")
    assert.equal(claudeTurnEnd(h.project, h.id, `claude:other-transcript:${h.offsetOf(2)}#rest`), undefined, "a divider from another thread")
    assert.equal(claudeTurnEnd(h.project, h.id, `claude:${h.id}:-1#rest`), undefined)
    assert.equal(claudeTurnEnd(h.project, h.id, `claude:${h.id}:99999#rest`), undefined, "past the end of the file")
  } finally { h.cleanup() }
})

test("a fork's opening prompt lands mid-transcript and still shows only the human's words", () => {
  const composed = `orientation for the fork${DISPATCH_TASK_BANNER_MARKER}Try it with SQLite instead.`
  const raw = [
    JSON.stringify({ type: "user", timestamp: "2026-12-04T10:00:00.000Z", message: { role: "user", content: "the original's first message" } }),
    JSON.stringify({ type: "assistant", timestamp: "2026-12-04T10:00:01.000Z", message: { id: "m1", stop_reason: "end_turn", content: [{ type: "text", text: "ALPHA" }] } }),
    JSON.stringify({ type: "user", timestamp: "2026-12-04T10:01:00.000Z", message: { role: "user", content: composed } }),
    JSON.stringify({ type: "user", timestamp: "2026-12-04T10:02:00.000Z", message: { role: "user", content: "I typed the word YOUR TASK myself" } }),
  ].join("\n")
  const users = parseTranscript(raw).filter((m) => m.role === "user")
  assert.equal(users[1].displayText, "Try it with SQLite instead.")
  assert.equal(users[1].text, composed, "the worker's copy keeps every byte")
  assert.equal(users[2].displayText ?? users[2].text, "I typed the word YOUR TASK myself", "a plain later message is untouched")
})

test("a fork registers none of the questions it inherited, and its own after the cut", () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-fork-questions-"))
  const storage = createStorage(join(dir, "ui.db"), "p")
  try {
    const row: SessionRow = {
      slug: "f", session_id: "sid-f", thread_name: "frizz-f", spawned_at: "2026-10-01T00:00:00.000Z",
      last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0,
      title: "f", state: "open", meta: null, seen_at: null, transcript_id: null,
    }
    storage.upsertSession(row)
    const t0 = Date.now() + 7 * 86_400_000
    const at = (minute: number) => new Date(t0 + minute * 60_000).toISOString()
    const fence = (id: string) => `\`\`\`question\nid: ${id}\nkind: choice\nquestion: Which one?\noptions:\n  - Red\n  - Blue\n\`\`\``
    const result = syncQuestionFences(storage, {
      slug: "f",
      spawnedAt: row.spawned_at,
      inheritedUntil: at(10),
      sightings: [{ at: at(0), text: fence("inherited") }, { at: at(10), text: fence("at-the-cut") }, { at: at(11), text: fence("own") }],
    })
    assert.deepEqual(result.faults, [])
    assert.deepEqual(storage.listThreadQuestions("f").map((q) => q.handle), ["own"])
  } finally {
    storage.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a fork remembers where it came from", () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-fork-row-"))
  const storage = createStorage(join(dir, "ui.db"), "p")
  try {
    storage.upsertSession({
      slug: "f", session_id: "sid-f", thread_name: "frizz-f", spawned_at: "2026-10-01T00:00:00.000Z",
      last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0,
      title: "f", state: "open", meta: null, seen_at: null, transcript_id: null,
    })
    storage.setForkedFrom("f", "orig", "claude:orig:412#rest", "2026-12-04T10:00:05.000Z")
    const got = storage.getSession("f")
    assert.equal(got?.forked_from_slug, "orig")
    assert.equal(got?.forked_at, "claude:orig:412#rest")
    assert.equal(got?.fork_cut_at, "2026-12-04T10:00:05.000Z")
  } finally {
    storage.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("an aside reads up to the last FINISHED turn, never into one still being written", () => {
  const h = transcriptHarness([
    { type: "user", uuid: "u1", timestamp: "2026-12-04T10:00:00.000Z", message: { role: "user", content: "go" } },
    { type: "assistant", uuid: "a1", timestamp: "2026-12-04T10:00:05.000Z", message: { id: "m1", stop_reason: "end_turn", content: [{ type: "text", text: "ALPHA" }] } },
    { type: "user", uuid: "u2", timestamp: "2026-12-04T10:01:00.000Z", message: { role: "user", content: "next" } },
    { type: "assistant", uuid: "a2", timestamp: "2026-12-04T10:01:05.000Z", message: { id: "m2", stop_reason: "end_turn", content: [{ type: "text", text: "BETA" }] } },
    { type: "user", uuid: "u3", timestamp: "2026-12-04T10:02:00.000Z", message: { role: "user", content: "and now" } },
    { type: "assistant", uuid: "a3", timestamp: "2026-12-04T10:02:05.000Z", message: { id: "m3", stop_reason: "tool_use", content: [{ type: "text", text: "working" }] } },
  ])
  try {
    assert.deepEqual(claudeLastTurnEnd(h.project, h.id), { uuid: "a2", at: "2026-12-04T10:01:05.000Z" })
    assert.equal(claudeLastTurnEnd(h.project, "no-such-transcript"), undefined)
  } finally { h.cleanup() }
})

test("an aside about a passage sees the passage quoted above the question", () => {
  assert.equal(asidePrompt("  why 100ms?  "), "why 100ms?")
  assert.equal(asidePrompt("Why?", "first line\nsecond line"), "About this passage:\n\n> first line\n> second line\n\nWhy?")
})
