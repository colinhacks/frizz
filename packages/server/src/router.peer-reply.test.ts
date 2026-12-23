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
import type { SessionTelemetry, Tailer } from "./tailer.ts"

// A REPLY TO ANOTHER THREAD LEAVES THE HUMAN'S CHOICES WHERE THEY WERE (maintainer 2026-12-17). The board
// keeps the reply itself out of the queue (peer-reply.test.ts); these are the router's halves. Another
// thread's message no longer clears the snooze the human set, and a thread the human marked done goes
// back under Done once all it did was answer, though the message had to reopen it for the worker to read.
// One real router over real storage; the board's verdict and the tailer's reading are stubbed, since
// both are pinned where they are made.

function homeSandbox(t: { after: (fn: () => void) => void }): string {
  const home = mkdtempSync(join(tmpdir(), "frizz-peer-reply-router-"))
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
    slug, session_id: `sid-${slug}`, thread_name: `frizz-${slug}`, spawned_at: "2026-12-01T00:00:00.000Z",
    last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0, title: slug,
    state: "open", meta: null, seen_at: null, transcript_id: null, permission_mode: null,
  }
}

function fixture(t: { after: (fn: () => void) => void }) {
  const home = homeSandbox(t)
  const dir = join(home, "code", "acme")
  mkdirSync(dir, { recursive: true })
  const id = "0b1f3a52-58c4-4c6e-9d0e-7f8a2b3c4d5e"
  registerProject({ dir, id }, home)
  const project: Project = { dir, id, name: "acme", label: "acme", stateDir: dir, cwdSlug: "acme" }
  const storage = createStorage(join(dir, "ui.db"), id)
  t.after(() => storage.close())
  // What the board and the tailer say about each thread, set by the test.
  const views = new Map<string, Partial<ThreadView>>()
  const teles = new Map<string, Partial<SessionTelemetry>>()
  const snapshot = () => ({ threads: [...views].map(([slug, v]) => ({ id: slug, ...v })) }) as unknown as BoardSnapshot
  const board = { refresh: snapshot, snapshot: async () => snapshot() } as unknown as BoardManager
  const tailer = {
    get: (slug: string) => ({ turn: "idle", subAgents: [], bgShells: [], ...teles.get(slug) }), foreignIds: () => [], subAgent: () => undefined,
    forget: () => {}, start: () => {}, stop: () => {}, tick: () => {},
  } as unknown as Tailer
  const sent: string[] = []
  const bus = new Bus()
  const ctx = {
    project, storage, board, tailer, bus,
    transcriptChange: new Emitter<string[]>(),
    codexAppServer: {
      binding: () => ({ state: "active", currentTurnId: null }),
      turnLiveness: () => undefined,
      resumeOwnedSession: async () => {},
      followUp: async (input: { text: string }) => void sent.push(input.text),
    },
  } as unknown as AppContext
  const router = createRouter(ctx)
  const thread = (slug: string) => {
    storage.upsertSession(row(slug))
    storage.setBackend(slug, "codex")
    storage.setCodexRuntime(slug, "app-server")
  }
  const restAs = async (slug: string, tele: Partial<SessionTelemetry>, view: Partial<ThreadView>) => {
    teles.set(slug, tele)
    views.set(slug, view)
    bus.publish({ type: "notify", slug, kind: "turn-done", title: slug })
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return { storage, router, sent, thread, restAs }
}

test("another thread's message leaves the human's snooze in place; the human's own message clears it", async (t) => {
  const f = fixture(t)
  f.thread("releaser")
  f.thread("notes")
  const until = new Date(Date.now() + 86_400_000).toISOString()
  f.storage.setSnooze("notes", { kind: "until", until, prompt: "Check the notes tomorrow." })

  await f.router.steerThread.handler({ input: { from: "releaser", to: "notes", message: "0.15.90 is out." } })
  assert.equal(f.sent.length, 1, "delivered")
  assert.equal(f.storage.getSession("notes")?.snoozed_until, until)
  assert.equal(f.storage.getSession("notes")?.snooze_prompt, "Check the notes tomorrow.")

  await f.router.followUp.handler({ input: { slug: "notes", sessionId: "sid-notes", message: "Lead with search." } })
  assert.equal(f.storage.getSession("notes")?.snoozed_until, null)
})

test("a thread the human marked done goes back under Done after it only answered another thread", async (t) => {
  const f = fixture(t)
  f.thread("releaser")
  f.thread("notes")
  const markedAt = new Date(Date.now() - 60_000).toISOString()
  f.storage.markThreadDone("notes", "- **Finished** earlier.", Date.parse(markedAt) - 5_000)
  f.storage.recordHumanInteraction("notes", "done", markedAt)
  assert.ok(f.storage.completeIfCurrent("notes", "sid-notes", 0, markedAt))
  assert.ok(f.storage.getThreadDone("notes"), "pre-archive done row stays for the archived card until reopened")

  const receipt = await f.router.steerThread.handler({ input: { from: "releaser", to: "notes", message: "0.15.90 is out." } })
  assert.equal(receipt.delivery, "reopened")
  assert.equal(f.storage.getSession("notes")?.state, "open", "reopened so the worker can read it")
  assert.equal(f.storage.getThreadDone("notes"), undefined, "reopening clears the pre-archive done row so peerReply can refile it")

  await f.restAs("notes", { peerTurn: true, restFromAt: new Date(Date.parse(markedAt) - 60_000).toISOString() }, { peerReply: true })
  assert.equal(f.storage.getSession("notes")?.state, "archived")
  assert.deepEqual(f.storage.listHumanInteractions("notes").map((m) => m.kind), ["done"], "no second mark: the human did nothing")
})

test("a Done thread the human reopened themselves stays open when another thread's note is answered", async (t) => {
  const f = fixture(t)
  f.thread("releaser")
  f.thread("notes")
  const markedAt = new Date(Date.now() - 60_000).toISOString()
  f.storage.recordHumanInteraction("notes", "done", markedAt)
  assert.ok(f.storage.completeIfCurrent("notes", "sid-notes", 0, markedAt))
  // Reopen records no mark, so the newest one still reads Mark as done.
  assert.ok(f.storage.setStateIfCurrent("notes", "sid-notes", 0, "open"))
  const receipt = await f.router.steerThread.handler({ input: { from: "releaser", to: "notes", message: "0.15.90 is out." } })
  assert.equal(receipt.delivery, "resting")
  await f.restAs("notes", { peerTurn: true, restFromAt: new Date(Date.parse(markedAt) - 60_000).toISOString() }, { peerReply: true })
  assert.equal(f.storage.getSession("notes")?.state, "open")
})

for (const [what, tele, view, mark] of [
  ["the reply asked the human something", { peerTurn: true }, { needsYou: true }, "done"],
  ["the human typed since marking it done", { peerTurn: true, restFromAt: new Date(Date.now() + 1000).toISOString() }, { peerReply: true }, "done"],
  ["the human's last act was a snooze", { peerTurn: true }, { peerReply: true }, "snooze"],
  ["the reply left a sub-agent running", { peerTurn: true, subAgents: [{ id: "a", taskId: "a", label: "draft", startedAt: new Date().toISOString(), state: "running" }] }, { peerReply: true }, "done"],
  ["the turn was the human's", { peerTurn: false }, { peerReply: true }, "done"],
] as const) {
  test(`a Done thread another thread reopened stays open when ${what}`, async (t) => {
    const f = fixture(t)
    f.thread("releaser")
    f.thread("notes")
    const markedAt = new Date(Date.now() - 60_000).toISOString()
    f.storage.recordHumanInteraction("notes", mark, markedAt)
    assert.ok(f.storage.completeIfCurrent("notes", "sid-notes", 0, markedAt))
    await f.router.steerThread.handler({ input: { from: "releaser", to: "notes", message: "0.15.90 is out." } })
    await f.restAs("notes", tele as Partial<SessionTelemetry>, view as Partial<ThreadView>)
    assert.equal(f.storage.getSession("notes")?.state, "open")
  })
}
