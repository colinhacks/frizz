// `frizzctl takeover` — the real router's takeoverThread against real SQLite and a real Claude transcript
// on disk. What it pins is the whole act: the digest written where the reply says, the source archived
// (which is what ends its limit's auto-resume), every live registration on the caller, the history left
// behind, the link both ways, and each refusal leaving everything exactly as it was.
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BoardSnapshot, Settings } from "@frizz/shared"
import type { BoardManager } from "./board.ts"
import { Bus, Emitter } from "./bus.ts"
import { createRouter } from "./router.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import type { AppContext } from "./context.ts"
import type { Project } from "./project.ts"
import type { SessionTelemetry, Tailer } from "./tailer.ts"
import { readWholeThreadTranscript } from "./transcript.ts"

// The Claude log dir is read off HOME (transcript.ts logDirOf), so each run gets its own.
const home = mkdtempSync(join(tmpdir(), "frizz-takeover-home-"))
process.env.HOME = home

const rec = (r: Record<string, unknown>) => JSON.stringify(r)

function harness() {
  const dir = mkdtempSync(join(tmpdir(), "frizz-takeover-"))
  const project: Project = { dir, id: "tk", name: "test", label: "test", stateDir: dir, cwdSlug: "takeover-test" }
  const storage = createStorage(join(dir, "ui.db"), "p")
  const snapshot: BoardSnapshot = { projectDir: dir, projectName: "test", projectLabel: "test", threads: [], errors: [], warnings: [] }
  const board: BoardManager = {
    snapshot: async () => snapshot, currentSeq: () => 0, deltasSince: () => null, snapshotState: async () => ({ board: ({}) as never, seq: 0 }), rebuild: async () => snapshot,
    refresh: () => snapshot, start: async () => {}, stop: async () => {},
  }
  // Each thread's tail, as the tailer would fold it. A slug with none reads as "not known".
  const tele = new Map<string, Partial<SessionTelemetry>>()
  const tailer: Tailer = {
    get: (slug: string) => tele.get(slug) as SessionTelemetry | undefined,
    foreignIds: () => [], subAgent: () => undefined,
    forget: () => {}, start: () => {}, stop: () => {}, tick: () => {},
  }
  const enders: (() => void)[] = []
  const changed: string[][] = []
  const transcriptChange = new Emitter<string[]>()
  transcriptChange.on((slugs) => changed.push(slugs))
  const ctx = {
    project, storage, board, tailer, bus: new Bus(), transcriptChange,
    endWithContext: (fn: () => void) => { enders.push(fn) },
    getSettings: () => ({ permissionMode: "auto" }) as unknown as Settings,
  } as unknown as AppContext
  const router = createRouter(ctx)
  /** A Claude transcript for `sessionId`, where the project's log dir puts it. */
  const transcript = (sessionId: string, lines: string[]) => {
    const logs = join(home, ".claude", "projects", project.cwdSlug)
    mkdirSync(logs, { recursive: true })
    writeFileSync(join(logs, `${sessionId}.jsonl`), `${lines.join("\n")}\n`)
  }
  return {
    dir, project, storage, router, tele, transcript, changed,
    close: () => { for (const end of enders) end(); storage.close(); rmSync(dir, { recursive: true, force: true }) },
  }
}

function row(slug: string, over: Partial<SessionRow> = {}): SessionRow {
  return {
    slug, session_id: `sid-${slug}`, thread_name: `frizz-${slug}`, spawned_at: "2026-12-06T00:00:00.000Z",
    last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0,
    title: slug, state: "open", meta: null, seen_at: null, transcript_id: null, ...over,
  }
}

const resting: Partial<SessionTelemetry> = {
  turn: "idle", subAgents: [], bgShells: [],
  limitFault: { window: "weekly", at: "2026-12-06T10:07:00.000Z", resetClock: { hour: 9, minute: 0, timeZone: "Europe/London" } },
}

/** X, a Claude thread stopped on its weekly limit with everything a worker registers; Y, a Codex thread. */
function seedStuckThread(h: ReturnType<typeof harness>) {
  const now = Date.now()
  h.storage.upsertSession(row("x", { title: "Fix the resolver cache" }))
  h.storage.setPinnedAt("x", "2026-12-06T09:00:00.000Z")
  h.storage.upsertSession(row("y", { title: "Take over the resolver thread" }))
  h.storage.setBackend("y", "codex")
  h.storage.upsertSession(row("kid"))
  h.storage.setParentSlug("kid", "x")
  h.storage.armThreadTimer({ id: "tmr_live", slug: "x", prompt: "Re-check the deploy", fireAtMs: now + 3_600_000, createdAtMs: now })
  h.storage.armThreadTimer({ id: "tmr_spent", slug: "x", prompt: "old", fireAtMs: now + 60_000, createdAtMs: now })
  h.storage.markThreadTimerFired("tmr_spent", now)
  h.storage.armPrWatch({ id: "prw_live", slug: "x", owner: "acme", repo: "app", number: 391, createdAtMs: now, expiresAtMs: now + 86_400_000 })
  h.storage.armCommandWatch({ id: "cmw_live", slug: "x", command: "npm view x version", everyMs: 300_000, createdAtMs: now, expiresAtMs: now + 86_400_000 })
  h.storage.askThreadQuestion({ id: "qst_open", slug: "x", spec: JSON.stringify({ question: "Which store?", kind: "question", options: [{ label: "SQLite" }, { label: "JSON" }] }), askedAtMs: now - 60_000, handle: "store" })
  h.storage.askThreadQuestion({ id: "qst_done", slug: "x", spec: JSON.stringify({ question: "Old?", kind: "question", options: [{ label: "Yes" }] }), askedAtMs: now - 120_000, handle: "old" })
  h.storage.answerThreadQuestion("qst_done", JSON.stringify({ q2: "yes" }), now - 90_000)
  h.storage.upsertThreadWorktree({ id: "wtr_1", slug: "x", path: join(h.dir, "wt-resolver"), base: "main", createdAtMs: now })
  h.storage.upsertThreadLink({ id: "lnk_1", slug: "x", kind: "link", label: "Dev server", target: "http://localhost:5173", createdAtMs: now })
  h.storage.setRecurringPromptBySlug("x", { prompt: "Keep the PR green", stopHook: true, heartbeat: false, postCompaction: false, intervalMs: null, armedAt: "2026-12-06T08:00:00.000Z" })
  h.transcript("sid-x", [
    rec({ type: "user", timestamp: "2026-12-06T10:00:00.000Z", message: { role: "user", content: "Fix the resolver cache so it keys on the normalized id." } }),
    rec({ type: "assistant", timestamp: "2026-12-06T10:00:05.000Z", message: { id: "a1", role: "assistant", content: [{ type: "text", text: "The key drops the scope." }, { type: "tool_use", id: "t1", name: "Bash", input: { command: "npm test" } }] } }),
    rec({ type: "user", timestamp: "2026-12-06T10:00:30.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "3 failing" }] } }),
  ])
  h.tele.set("x", { ...resting })
  h.tele.set("y", { turn: "in-flight", subAgents: [], bgShells: [] })
}

test("takeover writes the digest, archives the source and moves its live registrations onto the caller", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    const result = await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })

    // The digest, where the reply says it is: the caller's scratch directory.
    assert.equal(result.handoffPath, join(h.dir, ".frizz", "threads", "sid-y", "handoff.md"))
    const digest = readFileSync(result.handoffPath, "utf8")
    assert.match(digest, /# Handoff from «Fix the resolver cache»/)
    assert.match(digest, /Fix the resolver cache so it keys on the normalized id\./)
    assert.match(digest, /- Bash: npm test\n```+\n3 failing/, "the last turn's tool output, where it stopped")
    assert.match(digest, /It stopped on its weekly usage limit at 2026-12-06 10:07Z, which resets at 09:00 \(Europe\/London\)\./)

    // The source is Done, which is what keeps its limit pause from resuming it.
    assert.equal(h.storage.getSession("x")?.state, "archived")

    // Every LIVE registration is the caller's now; the spent ones stay with the source's history.
    assert.deepEqual(h.storage.listThreadTimers("y", { armedOnly: true }).map((t) => t.id), ["tmr_live"])
    assert.equal(h.storage.getThreadTimer("tmr_spent")?.thread_slug, "x")
    assert.equal(h.storage.getPrWatch("prw_live")?.thread_slug, "y")
    assert.equal(h.storage.getCommandWatch("cmw_live")?.thread_slug, "y")
    // The open question is the caller's to ask now: withdrawn on the source, asked again on the caller
    // with its spec and handle, stamped at the takeover so it draws at the new worker's rest.
    assert.equal(h.storage.getThreadQuestion("qst_open")?.state, "withdrawn")
    const [asked] = h.storage.listThreadQuestions("y", { openOnly: true })
    assert.ok(asked && asked.id !== "qst_open")
    assert.equal(asked.handle, "store")
    assert.equal(JSON.parse(asked.spec).question, "Which store?")
    assert.ok(asked.asked_at > Date.now() - 10_000, "re-stamped to the takeover")
    assert.equal(h.storage.getThreadQuestion("qst_done")?.thread_slug, "x")
    assert.deepEqual(h.storage.listThreadWorktrees("y").map((w) => w.id), ["wtr_1"])
    assert.deepEqual(h.storage.listThreadWorktrees("x"), [])
    assert.deepEqual(h.storage.listThreadLinks("y").map((l) => l.id), ["lnk_1"])
    assert.equal(h.storage.getSession("kid")?.parent_slug, "y")

    // The goal, title and pin travel; the source keeps none of them.
    const y = h.storage.getSession("y")!
    const x = h.storage.getSession("x")!
    assert.equal(y.recurring_prompt, "Keep the PR green")
    assert.equal(y.recurring_on_rest, 1)
    assert.equal(x.recurring_prompt, null)
    assert.equal(y.title, "Fix the resolver cache")
    assert.equal(y.pinned_at, "2026-12-06T09:00:00.000Z")
    assert.equal(x.pinned_at, null)

    // Linked both ways.
    assert.equal(y.continued_from_slug, "x")
    assert.equal(h.storage.threadContinuations("y").from?.slug, "x")
    assert.deepEqual(h.storage.threadContinuations("x").into.map((l) => l.slug), ["y"])

    // The reply names what moved, by the ids the worker will see in `frizzctl activity`.
    for (const id of ["tmr_live", "prw_live", "cmw_live", asked.id, "kid", "lnk_1"]) assert.ok(result.orientation.includes(id), `the reply names ${id}`)
    assert.match(result.orientation, /ran on Claude Code\. It stopped on its weekly usage limit/)
    assert.match(result.orientation, /`\.frizz\/threads\/sid-x\/`/)
    assert.match(result.orientation, /may differ/)
    assert.deepEqual(h.changed.at(-1), ["x", "y"])

    // ON THE SOURCE the question reads as closed, the state a withdrawn one shows, and takes no answer: an
    // answer from a tab still showing it open settles nothing and does not reopen the source.
    const settled = await h.router.threadSettledQuestions.handler({ input: { slug: "x" } })
    assert.deepEqual(settled.closed?.map((c) => c.id), ["qst_open"])
    const late = await h.router.answerQuestions.handler({ input: { slug: "x", answers: [{ questionId: "qst_open", question: "Which store?", chosen: ["SQLite"] }] } })
    assert.deepEqual(late.answered, [])
    assert.equal(h.storage.getThreadQuestion("qst_open")?.state, "withdrawn")
    assert.equal(h.storage.getSession("x")?.state, "archived", "the late answer did not reopen the source")
    assert.equal(h.storage.listThreadQuestions("y", { openOnly: true }).length, 1, "nor touch the caller's copy")

    // One takeover per thread: a second is refused, and moves nothing back.
    h.storage.upsertSession(row("z"))
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "z", source: "x" } }), /already taken over by «Fix the resolver cache» \(`y`\)/)
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "y", source: "z" } }), /already continues/)
  } finally {
    h.close()
  }
})

test("each transcript draws the link where the takeover happened, in place of the source's Marked as done", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    // Read here as a Claude thread, so its transcript is the file below.
    h.storage.setBackend("y", "claude")
    h.transcript("sid-y", [
      rec({ type: "user", timestamp: "2026-12-06T11:00:00.000Z", message: { role: "user", content: "Take over the resolver thread." } }),
    ])
    await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })
    const x = readWholeThreadTranscript(h.project, h.storage, "x").messages
    const last = x.at(-1)!
    assert.deepEqual(last.continuation, { direction: "in", slug: "y", title: "Fix the resolver cache" })
    assert.equal(last.text, "Continued in «Fix the resolver cache»")
    assert.ok(!x.some((m) => m.humanInteraction === "done"), "one divider at the slot, not two")
    const y = readWholeThreadTranscript(h.project, h.storage, "y").messages
    assert.deepEqual(y.map((m) => m.continuation?.direction ?? m.role), ["user", "from"])
    assert.equal(y[1].continuation?.slug, "x")
  } finally {
    h.close()
  }
})

test("a takeover is refused, changing nothing, while the source is working, unknown, or the caller itself", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    const unchanged = () => {
      assert.equal(h.storage.getSession("x")?.state, "open")
      assert.equal(h.storage.getPrWatch("prw_live")?.thread_slug, "x")
      assert.equal(h.storage.getSession("y")?.continued_from_slug, null)
      assert.equal(existsSync(join(h.dir, ".frizz", "threads", "sid-y", "handoff.md")), false)
    }
    h.tele.set("x", { ...resting, turn: "in-flight" })
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "y", source: "x" } }), /is mid-turn, so nothing was taken over/)
    unchanged()
    h.tele.set("x", { ...resting, bgShells: [{ state: "running" } as never] })
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "y", source: "x" } }), /background shell or sub-agent running/)
    unchanged()
    h.tele.set("x", { ...resting, subAgents: [{ state: "running" } as never] })
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "y", source: "x" } }), /background shell or sub-agent running/)
    unchanged()
    // No tail at all is not evidence of no work.
    h.tele.delete("x")
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "y", source: "x" } }), /cannot read/)
    unchanged()
    h.tele.set("x", { ...resting })
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "y", source: "y" } }), /your own thread/)
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "y", source: "no-such-thread" } }), /no thread has the slug `no-such-thread`/)
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "ghost", source: "x" } }), /not registered/)
    unchanged()

    // An already archived source has no runtime left, so no tail is needed to take it over.
    h.tele.delete("x")
    h.storage.setState("x", "archived")
    const result = await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })
    assert.equal(result.slug, "x")
    assert.equal(h.storage.getPrWatch("prw_live")?.thread_slug, "y")
  } finally {
    h.close()
  }
})
