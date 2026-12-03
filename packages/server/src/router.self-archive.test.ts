// A THREAD MARKING ITSELF DONE (`frizzctl done --archive`) — the real router against real SQLite.
//
// The done row lands at the call, behind `done`'s own gate; the archive lands at the turn's END, through
// the same completion the human's Mark as done runs. These tests pin both halves and every way the
// request is called off.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AskedQuestion, BoardSnapshot, Settings } from "@frizz/shared"
import type { BoardManager } from "./board.ts"
import { Bus, Emitter } from "./bus.ts"
import { createRouter } from "./router.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import type { AppContext } from "./context.ts"
import type { Project } from "./project.ts"
import type { SessionTelemetry, Tailer } from "./tailer.ts"

function harness(seed?: (storage: ReturnType<typeof createStorage>) => void) {
  const dir = mkdtempSync(join(tmpdir(), "frizz-self-archive-"))
  const project: Project = { dir, id: "sa", name: "test", label: "test", stateDir: dir, cwdSlug: "test" }
  const storage = createStorage(join(dir, "ui.db"), "p")
  const snapshot: BoardSnapshot = { projectDir: dir, projectName: "test", projectLabel: "test", threads: [], errors: [], warnings: [] }
  const board: BoardManager = {
    snapshot: async () => snapshot, currentSeq: () => 0, deltasSince: () => null, snapshotState: async () => ({ board: ({}) as never, seq: 0 }), rebuild: async () => snapshot,
    refresh: () => snapshot, start: async () => {}, stop: async () => {},
  }
  // The worker's tail, as the tailer would fold it: mutated by each test to walk the turn forward.
  const tele: Partial<SessionTelemetry> = { turn: "in-flight", subAgents: [], bgShells: [] }
  const tailer: Tailer = {
    get: () => tele as SessionTelemetry,
    foreignIds: () => [], subAgent: () => undefined,
    forget: () => {}, start: () => {}, stop: () => {}, tick: () => {},
  }
  const bus = new Bus()
  const enders: (() => void)[] = []
  const ctx = {
    project, storage, board, tailer, bus,
    transcriptChange: new Emitter<string[]>(),
    endWithContext: (fn: () => void) => { enders.push(fn) },
    getSettings: () => ({ permissionMode: "auto" }) as unknown as Settings,
  } as unknown as AppContext
  seed?.(storage)
  const router = createRouter(ctx)
  /** The tailer's edge: the turn ended. Then give the router's handler its tick. */
  const rest = async (at: Date) => {
    tele.turn = "idle"
    tele.lastAssistantAt = at.toISOString()
    bus.publish({ type: "notify", slug: "t", kind: "turn-done", title: "t" })
    await new Promise((r) => setTimeout(r, 30))
  }
  return {
    storage, router, tele, rest,
    close: () => { for (const end of enders) end(); storage.close(); rmSync(dir, { recursive: true, force: true }) },
  }
}

function row(slug: string, over: Partial<SessionRow> = {}): SessionRow {
  return {
    slug, session_id: `sid-${slug}`, thread_name: `frizz-${slug}`, spawned_at: "2026-08-27T00:00:00.000Z",
    last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0,
    title: slug, state: "open", meta: null, seen_at: null, transcript_id: null, ...over,
  }
}

const later = () => new Date(Date.now() + 1_000)

test("done --archive archives at the turn's end, exactly as Mark as done does", async () => {
  const h = harness()
  try {
    h.storage.upsertSession(row("t"))
    const result = await h.router.markOwnDone.handler({ input: { slug: "t", body: "- **Fixed** it", archive: true } })
    assert.equal(result.done, true)
    // Mid-turn: the worker is still writing its sign-off, so nothing is archived yet.
    assert.equal(h.storage.getSession("t")?.state, "open")
    assert.equal(h.storage.getThreadDone("t")?.archiveAtRest, true)

    await h.rest(later())
    const after = h.storage.getSession("t")!
    assert.equal(after.state, "archived")
    assert.equal(after.archived, 1)
    assert.equal(after.exited, 1)
    assert.ok(after.archived_at, "files under Done with an archive time, as the button's completion does")
    // The transcript's "Marked as done" line, the same record the button leaves.
    assert.deepEqual(h.storage.listHumanInteractions("t").map((i) => i.kind), ["done"])
    // Settled, so a Reopen does not re-archive the thread at its next rest.
    assert.equal(h.storage.getThreadDone("t")?.archiveAtRest, undefined)
    assert.equal(h.storage.getThreadDone("t")?.body, "- **Fixed** it", "the done card stays")
  } finally { h.close() }
})

test("a rest the tail folded BEFORE the command does not archive it — the worker is mid-sign-off", async () => {
  const h = harness()
  try {
    h.storage.upsertSession(row("t"))
    // The tail still reads the previous rest: idle, its last word older than the done row.
    h.tele.turn = "idle"
    h.tele.lastAssistantAt = new Date(Date.now() - 60_000).toISOString()
    await h.router.markOwnDone.handler({ input: { slug: "t", body: "done", archive: true } })
    await h.rest(new Date(Date.now() - 60_000))
    assert.equal(h.storage.getSession("t")?.state, "open")
    assert.equal(h.storage.getThreadDone("t")?.archiveAtRest, true, "still pending for the real rest")
    await h.rest(later())
    assert.equal(h.storage.getSession("t")?.state, "archived")
  } finally { h.close() }
})

test("plain done never archives, at any rest", async () => {
  const h = harness()
  try {
    h.storage.upsertSession(row("t"))
    await h.router.markOwnDone.handler({ input: { slug: "t", body: "done" } })
    await h.rest(later())
    assert.equal(h.storage.getSession("t")?.state, "open")
    assert.equal(h.storage.getThreadDone("t")?.archiveAtRest, undefined)
    assert.deepEqual(h.storage.listHumanInteractions("t"), [])
  } finally { h.close() }
})

test("a later plain done takes the archive back", async () => {
  const h = harness()
  try {
    h.storage.upsertSession(row("t"))
    await h.router.markOwnDone.handler({ input: { slug: "t", body: "done", archive: true } })
    await h.router.markOwnDone.handler({ input: { slug: "t", body: "done, but leave it for the human" } })
    await h.rest(later())
    assert.equal(h.storage.getSession("t")?.state, "open")
  } finally { h.close() }
})

test("the gate still refuses it: an open question records nothing and archives nothing", async () => {
  const h = harness()
  try {
    h.storage.upsertSession(row("t"))
    const question: AskedQuestion = { question: "Ship it?", kind: "question", options: [{ label: "Yes" }, { label: "No" }] }
    await h.router.ask.handler({ input: { slug: "t", questions: [question] } })
    const result = await h.router.markOwnDone.handler({ input: { slug: "t", body: "done", archive: true } })
    assert.equal(result.done, false)
    assert.equal(result.blockingQuestions.length, 1)
    assert.equal(h.storage.getThreadDone("t"), undefined)
    await h.rest(later())
    assert.equal(h.storage.getSession("t")?.state, "open")
  } finally { h.close() }
})

test("an armed wait refuses it too", async () => {
  const h = harness()
  try {
    h.storage.upsertSession(row("t"))
    h.storage.armThreadWatch({ id: "wch_aaa", slug: "t", kind: "shell", target: "bzvtnt3ig", createdAtMs: Date.now(), expiresAtMs: Date.now() + 7_200_000 })
    const result = await h.router.markOwnDone.handler({ input: { slug: "t", body: "done", archive: true } })
    assert.equal(result.done, false)
    assert.deepEqual(result.blockingWatches.map((w) => w.id), ["wch_aaa"])
    await h.rest(later())
    assert.equal(h.storage.getSession("t")?.state, "open")
  } finally { h.close() }
})

test("the human typing before the rest calls the archive off", async () => {
  const h = harness()
  try {
    h.storage.upsertSession(row("t"))
    await h.router.markOwnDone.handler({ input: { slug: "t", body: "done", archive: true } })
    h.tele.restFromAt = later().toISOString()
    await h.rest(new Date(Date.now() + 2_000))
    assert.equal(h.storage.getSession("t")?.state, "open")
    assert.equal(h.storage.getThreadDone("t")?.archiveAtRest, undefined, "settled, not left pending")
  } finally { h.close() }
})

test("a newer park on an awaiting fence calls it off", async () => {
  const h = harness()
  try {
    h.storage.upsertSession(row("t"))
    await h.router.markOwnDone.handler({ input: { slug: "t", body: "done", archive: true } })
    h.tele.lastFence = { kind: "awaiting", body: "" } as SessionTelemetry["lastFence"]
    await h.rest(later())
    assert.equal(h.storage.getSession("t")?.state, "open")
  } finally { h.close() }
})

test("a running sub-agent holds the archive until it finishes", async () => {
  const h = harness()
  try {
    h.storage.upsertSession(row("t"))
    await h.router.markOwnDone.handler({ input: { slug: "t", body: "done", archive: true } })
    h.tele.subAgents = [{ id: "a1", state: "running", depth: 1 }] as unknown as SessionTelemetry["subAgents"]
    await h.rest(later())
    assert.equal(h.storage.getSession("t")?.state, "open")
    h.tele.subAgents = []
    await h.rest(new Date(Date.now() + 2_000))
    assert.equal(h.storage.getSession("t")?.state, "archived")
  } finally { h.close() }
})

test("a pending archive survives a restart: a router built over the row picks it up", async () => {
  const h = harness((storage) => {
    storage.upsertSession(row("t"))
    storage.markThreadDone("t", "done", Date.now(), true)
  })
  try {
    assert.deepEqual(h.storage.threadDoneArchivesPending(), ["t"])
    await h.rest(later())
    assert.equal(h.storage.getSession("t")?.state, "archived")
    assert.deepEqual(h.storage.threadDoneArchivesPending(), [])
  } finally { h.close() }
})
