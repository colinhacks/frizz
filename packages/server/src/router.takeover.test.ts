// `frizzctl takeover` — the real router's takeoverThread against real SQLite and a real Claude transcript
// on disk. What it pins is the whole act: the digest written where the reply says, the source archived
// (which is what ends its limit's auto-resume), every live registration on the caller, the history left
// behind, the link both ways, and each refusal leaving everything exactly as it was.
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { readdirSync } from "node:fs"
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
import { answersInFlight, wakeQuestionAnswer, wakeQuestionName } from "./board.ts"
import { handleIndex } from "./question-fences.ts"
import { questionRenameText, type QuestionRenameLine } from "./handoff-digest.ts"
import type { ThreadQuestionRow } from "./storage.ts"

// The Claude log dir is read off HOME (transcript.ts logDirOf), so each run gets its own.
const home = mkdtempSync(join(tmpdir(), "frizz-takeover-home-"))
process.env.HOME = home

const rec = (r: Record<string, unknown>) => JSON.stringify(r)

/** `extra` joins the router's context: a fake runtime bridge, for the tests that need one. */
function harness(extra: Record<string, unknown> = {}) {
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
    ...extra,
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

/** X, a Claude thread stopped on its weekly limit with everything a worker registers, named by the human;
 *  Y, a Codex thread just started from the prompt box, still under its prompt's automatic title. */
function seedStuckThread(h: ReturnType<typeof harness>) {
  const now = Date.now()
  h.storage.upsertSession(row("x", { title: "Fix the resolver cache" }))
  h.storage.setPinnedAt("x", "2026-12-06T09:00:00.000Z")
  h.storage.upsertSession(row("y", { title: "Take over the resolver thread", title_auto: 1, title_locked: 0 }))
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
    assert.equal(result.handoffPath, join(realpathSync(h.dir), ".frizz", "threads", "sid-y", "handoff.md"))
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

    // The goal and pin travel, and the source keeps neither. Its title goes onto a caller still under an
    // automatic one, with the human's lock it carried there.
    const y = h.storage.getSession("y")!
    const x = h.storage.getSession("x")!
    assert.equal(y.recurring_prompt, "Keep the PR green")
    assert.equal(y.recurring_on_rest, 1)
    assert.equal(x.recurring_prompt, null)
    assert.equal(y.title, "Fix the resolver cache")
    assert.equal(y.title_locked, 1)
    assert.equal(h.storage.continuedMoves("y")?.title, true)
    assert.equal(h.storage.continuedMoves("y")?.titleKept, false)
    assert.equal(y.pinned_at, "2026-12-06T09:00:00.000Z")
    assert.equal(x.pinned_at, null)

    // Linked both ways.
    assert.equal(y.continued_from_slug, "x")
    assert.equal(h.storage.threadContinuations("y").from?.slug, "x")
    assert.deepEqual(h.storage.threadContinuations("x").into.map((l) => l.slug), ["y"])

    // The reply names what moved, by the ids the worker will see in `frizzctl activity`.
    // The re-asked question by the id the worker knows it by.
    for (const id of ["tmr_live", "prw_live", "cmw_live", "`store`", "kid", "lnk_1"]) assert.ok(result.orientation.includes(id), `the reply names ${id}`)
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

test("a caller the human named or pinned keeps its own title; one named only by a machine takes the source's", async () => {
  const cases: { name: string; prepare: (h: ReturnType<typeof harness>) => void; title: string; kept: boolean }[] = [
    // A long-lived thread the human renamed, taking over another: the name they find it by stays.
    { name: "renamed by the human", prepare: (h) => h.storage.setTitle("y", "Release desk"), title: "Release desk", kept: true },
    // Pinned under the title it was given automatically: the human finds it in the pinned band by that name.
    { name: "pinned", prepare: (h) => h.storage.setPinnedAt("y", "2026-12-06T08:00:00.000Z"), title: "Take over the resolver thread", kept: true },
    // Its worker named it (or the provider's own titler did) before taking over: still the machine's name.
    { name: "named by its worker", prepare: (h) => assert.ok(h.storage.setAgentTitle("y", "Continue the resolver work")), title: "Fix the resolver cache", kept: false },
  ]
  for (const c of cases) {
    const h = harness()
    try {
      seedStuckThread(h)
      c.prepare(h)
      const before = h.storage.getSession("y")!
      await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })
      const y = h.storage.getSession("y")!
      assert.equal(y.title, c.title, c.name)
      assert.equal(h.storage.getSession("x")?.title, "Fix the resolver cache", `${c.name}: the source keeps its own`)
      assert.equal(h.storage.continuedMoves("y")?.titleKept, c.kept, c.name)
      assert.equal(h.storage.continuedMoves("y")?.title, !c.kept, c.name)
      if (c.kept) {
        // Kept whole: no lock borrowed from the source, so a worker named under a machine title stays free to rename it.
        assert.deepEqual([y.title_auto, y.title_locked, y.title_agent], [before.title_auto, before.title_locked, before.title_agent], c.name)
      }
    } finally {
      h.close()
    }
  }
})

test("takeover moves board and thread watches, keeping one per board and per watched thread, and none on the caller itself", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    const now = Date.now()
    const later = now + 86_400_000
    h.storage.upsertSession(row("z"))
    const board = (id: string, slug: string, over: { board?: string | null; allBoards?: boolean } = {}) =>
      h.storage.armBoardWatch({ id, slug, board: over.board ?? null, allBoards: over.allBoards, settleMs: 120_000, createdAtMs: now, expiresAtMs: later, cursor: "{}" })
    const watch = (id: string, slug: string, targetSlug: string, targetProject: string | null = null) =>
      h.storage.armThreadStatusWatch({ id, slug, targetProject, targetSlug, events: "queued,done", settleMs: 0, once: false, createdAtMs: now, expiresAtMs: later, cursor: "{}" })
    board("bdw_own_x", "x")
    board("bdw_all_x", "x", { allBoards: true })
    board("bdw_nub_x", "x", { board: "nub-id" })
    board("bdw_own_y", "y")
    watch("thw_kid_x", "x", "kid")
    watch("thw_y_x", "x", "y")
    watch("thw_z_x", "x", "z")
    watch("thw_z_y", "y", "z")
    watch("thw_x_y", "y", "x")
    watch("thw_far_x", "x", "y", "nub-id")

    const result = await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })

    // A board the caller already watches keeps the caller's watch; the others move.
    assert.deepEqual(h.storage.listBoardWatches("y", { armedOnly: true }).map((w) => w.id).sort(), ["bdw_all_x", "bdw_nub_x", "bdw_own_y"])
    assert.equal(h.storage.getBoardWatch("bdw_own_x")?.state, "dropped")
    // A thread watch on the caller itself, or on a thread the caller already watches, ends; a watch on a
    // same-named thread on ANOTHER board is not the caller. The caller's own watch on the source ends too.
    assert.deepEqual(h.storage.listThreadStatusWatches("y", { armedOnly: true }).map((w) => w.id).sort(), ["thw_far_x", "thw_kid_x", "thw_z_y"])
    for (const id of ["thw_y_x", "thw_z_x", "thw_x_y"]) assert.equal(h.storage.getThreadStatusWatch(id)?.state, "dropped", id)
    assert.deepEqual(h.storage.listThreadStatusWatches("x", { armedOnly: true }), [])
    for (const id of ["bdw_all_x", "bdw_nub_x", "thw_kid_x", "thw_far_x"]) assert.ok(result.orientation.includes(id), `the reply names ${id}`)
    assert.ok(!result.orientation.includes("bdw_own_x"), "a dropped watch is not named as moved")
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
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "y", source: "no-such-thread" } }), /no thread `no-such-thread` in this project or any other open one, so nothing was taken over/)
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "ghost", source: "x" } }), /not registered/)
    unchanged()

    // An archived source is asked the same: the state-only archive leaves its runtime as it was.
    h.storage.setState("x", "archived")
    h.tele.set("x", { ...resting, turn: "in-flight" })
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "y", source: "x" } }), /is mid-turn, so nothing was taken over/)
    h.tele.set("x", { ...resting, bgShells: [{ state: "running" } as never] })
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "y", source: "x" } }), /background shell or sub-agent running/)
    assert.equal(h.storage.getPrWatch("prw_live")?.thread_slug, "x")
    // With no tail at all there is nothing to say it runs, so an archived source is taken over.
    h.tele.delete("x")
    const result = await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })
    assert.equal(result.slug, "x")
    assert.equal(h.storage.getPrWatch("prw_live")?.thread_slug, "y")
  } finally {
    h.close()
  }
})

const unmoved = (h: ReturnType<typeof harness>) => {
  assert.equal(h.storage.getSession("x")?.state, "open", "the source is not marked done")
  assert.equal(h.storage.getPrWatch("prw_live")?.thread_slug, "x", "nothing moved")
  assert.equal(h.storage.getSession("y")?.continued_from_slug, null, "no link")
}

test("the handoff never overwrites a file in the caller's scratch directory, and never follows a symlink", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    const scratch = join(h.dir, ".frizz", "threads", "sid-y")
    mkdirSync(scratch, { recursive: true })
    writeFileSync(join(scratch, "handoff.md"), "my own notes")
    const outside = join(h.dir, "outside.txt")
    writeFileSync(outside, "not the worker's")
    symlinkSync(outside, join(scratch, "handoff-2.md"))
    const result = await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })
    assert.equal(readFileSync(join(scratch, "handoff.md"), "utf8"), "my own notes", "the worker's file is untouched")
    assert.equal(readFileSync(outside, "utf8"), "not the worker's", "the symlink was not followed")
    assert.equal(result.handoffPath, join(realpathSync(h.dir), ".frizz", "threads", "sid-y", "handoff-3.md"), "the first free name")
    assert.match(readFileSync(result.handoffPath, "utf8"), /# Handoff from «Fix the resolver cache»/)
    assert.ok(result.orientation.includes(result.handoffPath), "the reply names the file actually written")
  } finally {
    h.close()
  }
})

test("a scratch directory that is a symlink is refused before anything moves", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    const elsewhere = mkdtempSync(join(tmpdir(), "frizz-takeover-elsewhere-"))
    mkdirSync(join(h.dir, ".frizz", "threads"), { recursive: true })
    symlinkSync(elsewhere, join(h.dir, ".frizz", "threads", "sid-y"))
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "y", source: "x" } }), /could not write the handoff/)
    assert.equal(existsSync(join(elsewhere, "handoff.md")), false)
    unmoved(h)
    rmSync(elsewhere, { recursive: true, force: true })
  } finally {
    h.close()
  }
})

test("a link naming another project is refused, and this project's thread of the same slug is untouched", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "y", source: "x", project: "other-project" } }), /names a thread of project `other-project`/)
    unmoved(h)
    // This project's own name is a local link.
    const result = await h.router.takeoverThread.handler({ input: { from: "y", source: "x", project: h.project.id } })
    assert.equal(result.slug, "x")
  } finally {
    h.close()
  }
})

test("an answer the source never received is delivered to the caller, once, and stays in the source's history", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    const now = Date.now()
    h.storage.askThreadQuestion({ id: "qst_pending", slug: "x", spec: JSON.stringify({ question: "Ship it?", kind: "question", options: [{ label: "Yes" }] }), askedAtMs: now - 30_000, handle: "ship" })
    h.storage.answerThreadQuestion("qst_pending", JSON.stringify({ q1: "Yes" }), now - 20_000)
    assert.deepEqual(h.storage.undeliveredSettlements().map((q) => q.id).sort(), ["qst_done", "qst_pending"])
    h.storage.markSettlementDelivered("qst_done")
    const result = await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })
    const pending = h.storage.undeliveredSettlements()
    assert.equal(pending.length, 1, "exactly one delivery is owed")
    assert.equal(pending[0].thread_slug, "y")
    assert.equal(pending[0].state, "answered")
    assert.equal(pending[0].answer, JSON.stringify({ q1: "Yes" }))
    assert.equal(pending[0].carried_handle, "ship", "named in the wake by the id the source asked it under")
    assert.ok(pending[0].id.startsWith("_carried_"))
    const source = h.storage.getThreadQuestion("qst_pending")!
    assert.equal(source.thread_slug, "x")
    assert.equal(source.state, "answered", "the source keeps its history")
    assert.equal(source.answer, JSON.stringify({ q1: "Yes" }))
    assert.ok(result.orientation.includes(pending[0].id), "the reply says an answer is coming")
    // A delivered answer is history, and stays where it was.
    assert.equal(h.storage.listThreadQuestions("y").filter((q) => q.handle === "old").length, 0)
  } finally {
    h.close()
  }
})

test("the caller keeps its own parent, and only stops being the source's child", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    h.storage.upsertSession(row("boss"))
    h.storage.setParentSlug("y", "boss")
    await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })
    assert.equal(h.storage.getSession("y")?.parent_slug, "boss", "its parent still hears from it")
    assert.equal(h.storage.getSession("kid")?.parent_slug, "y")
  } finally {
    h.close()
  }
  const h2 = harness()
  try {
    seedStuckThread(h2)
    h2.storage.setParentSlug("y", "x")
    await h2.router.takeoverThread.handler({ input: { from: "y", source: "x" } })
    assert.equal(h2.storage.getSession("y")?.parent_slug, null, "never its own parent")
    assert.equal(h2.storage.getSession("kid")?.parent_slug, "y")
  } finally {
    h2.close()
  }
})

test("a source whose transcript cannot be read is refused before the handoff is written or anything moves", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    unlinkSync(join(home, ".claude", "projects", h.project.cwdSlug, "sid-x.jsonl"))
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "y", source: "x" } }), /cannot read «Fix the resolver cache»'s transcript/)
    unmoved(h)
    assert.equal(existsSync(join(h.dir, ".frizz", "threads", "sid-y", "handoff.md")), false)
  } finally {
    h.close()
  }
})

test("two takeovers of one source at once: one moves it, the other is refused", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    h.storage.upsertSession(row("z"))
    const [a, b] = await Promise.allSettled([
      h.router.takeoverThread.handler({ input: { from: "y", source: "x" } }),
      h.router.takeoverThread.handler({ input: { from: "z", source: "x" } }),
    ])
    assert.equal(a.status, "fulfilled")
    assert.equal(b.status, "rejected")
    assert.match(String((b as PromiseRejectedResult).reason), /takeover in progress/)
    assert.deepEqual(h.storage.threadContinuations("x").into.map((l) => l.slug), ["y"])
    assert.equal(h.storage.getSession("z")?.continued_from_slug, null)
  } finally {
    h.close()
  }
})

test("a saved link under a label the caller already uses keeps both targets", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    const now = Date.now()
    h.storage.upsertThreadLink({ id: "lnk_mine", slug: "y", kind: "link", label: "Dev server", target: "http://localhost:3000", createdAtMs: now })
    h.storage.upsertThreadLink({ id: "lnk_same", slug: "x", kind: "link", label: "Docs", target: "https://example.com/docs", createdAtMs: now })
    h.storage.upsertThreadLink({ id: "lnk_y_docs", slug: "y", kind: "link", label: "Docs", target: "https://example.com/docs", createdAtMs: now })
    const result = await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })
    const links = Object.fromEntries(h.storage.listThreadLinks("y").map((l) => [l.label, l.target]))
    assert.deepEqual(links, { "Dev server": "http://localhost:3000", "Dev server (2)": "http://localhost:5173", Docs: "https://example.com/docs" })
    assert.deepEqual(h.storage.listThreadLinks("x"), [])
    assert.match(result.orientation, /`lnk_1` as «Dev server \(2\)»/)
    assert.ok(!result.orientation.includes("lnk_same"), "the duplicate of a link it had is not reported as moved")
  } finally {
    h.close()
  }
})

test("carried questions share no id with the caller's: the wake still names them by the source's ids", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    const now = Date.now()
    h.storage.markSettlementDelivered("qst_done")
    h.storage.withdrawThreadQuestion("x", "qst_open", now - 50_000)
    const spec = (question: string, handle: string) => JSON.stringify({ question, kind: "question", handle, options: [{ label: "Yes" }, { label: "No" }] })
    const answer = (question: string, chosen: string) => JSON.stringify({ questionId: "q1", question, chosen: [chosen] })
    // The source asked one question twice under two ids, the human answered both, and dismissed a third,
    // all while it was stopped. A fourth is still open.
    h.storage.askThreadQuestion({ id: "qst_x_stg", slug: "x", spec: spec("Ship this build?", "staging"), askedAtMs: now - 40_000, handle: "staging" })
    h.storage.answerThreadQuestion("qst_x_stg", answer("Ship this build?", "Yes"), now - 35_000)
    h.storage.askThreadQuestion({ id: "qst_x_prd", slug: "x", spec: spec("Ship this build?", "production"), askedAtMs: now - 30_000, handle: "production" })
    h.storage.answerThreadQuestion("qst_x_prd", answer("Ship this build?", "No"), now - 25_000)
    h.storage.askThreadQuestion({ id: "qst_x_ship", slug: "x", spec: spec("Ship the old build?", "ship"), askedAtMs: now - 20_000, handle: "ship" })
    assert.ok(h.storage.dismissThreadQuestion("qst_x_ship", now - 15_000))
    h.storage.askThreadQuestion({ id: "qst_x_store", slug: "x", spec: spec("Which store?", "store"), askedAtMs: now - 14_000, handle: "store" })
    // The caller used every one of those ids itself: two settled, two still open.
    h.storage.askThreadQuestion({ id: "qst_y_stg", slug: "y", spec: spec("Old staging?", "staging"), askedAtMs: now - 13_000, handle: "staging" })
    h.storage.answerThreadQuestion("qst_y_stg", answer("Old staging?", "Yes"), now - 12_000)
    h.storage.markSettlementDelivered("qst_y_stg")
    h.storage.askThreadQuestion({ id: "qst_y_prd", slug: "y", spec: spec("Old production?", "production"), askedAtMs: now - 11_000, handle: "production" })
    h.storage.withdrawThreadQuestion("y", "qst_y_prd", now - 10_500)
    h.storage.askThreadQuestion({ id: "qst_y_ship", slug: "y", spec: spec("Ship the new build?", "ship"), askedAtMs: now - 10_000, handle: "ship" })
    h.storage.askThreadQuestion({ id: "qst_y_store", slug: "y", spec: spec("Which cache?", "store"), askedAtMs: now - 9_000, handle: "store" })
    await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })

    const own = new Set(["qst_y_stg", "qst_y_prd", "qst_y_ship", "qst_y_store"])
    const yRows = () => h.storage.listThreadQuestions("y")
    const carried = yRows().filter((q) => !own.has(q.id) && q.state !== "open")
    const reasked = yRows().find((q) => !own.has(q.id) && q.state === "open")!

    // THE WAKE names each answer, and the dismissal, by the id the source asked it under, or, where the
    // caller already answers to that id, by the next free one: never a label one of its own questions has.
    assert.equal(carried.length, 3)
    const named = carried.filter((q) => q.state === "answered").map((q) => wakeQuestionAnswer(q)).map((a) => `${a?.handle}: ${a?.question} ${a?.chosen.join()}`)
    assert.deepEqual(named, ["staging-2: Ship this build? Yes", "production-2: Ship this build? No"])
    assert.deepEqual(carried.filter((q) => q.state === "dismissed").map((q) => wakeQuestionName(q)), ["ship-2"])

    // FENCE REPLAY. Once the caller's own `ship` is answered, its name still means that question, never
    // the carried dismissal stamped later (which would read as the human dismissing it).
    h.storage.answerThreadQuestion("qst_y_ship", answer("Ship the new build?", "Yes"), now - 5_000)
    assert.equal(handleIndex(yRows()).get("ship")?.id, "qst_y_ship")
    assert.equal(handleIndex(yRows()).get("staging")?.id, "qst_y_stg")
    assert.equal(handleIndex(yRows()).get("store")?.id, "qst_y_store")

    // UNASK takes back the caller's own question, never the one carried over under the same id.
    const unasked = await h.router.unask.handler({ input: { slug: "y", id: "store" } })
    assert.equal(unasked.withdrawn, true, "unask store")
    assert.equal(h.storage.getThreadQuestion("qst_y_store")?.state, "withdrawn")
    assert.equal(h.storage.getThreadQuestion(reasked.id)?.state, "open", "the carried question still stands")
    assert.equal(JSON.parse(reasked.spec).question, "Which store?")

    // Carried rows answer to no name a worker can write: no handle, no ids in the tree, and the settled
    // copies an id no worker id can be.
    const names = (q: { handle?: string | null; spec: string }) => [q.handle, JSON.parse(q.spec).handle].filter(Boolean)
    for (const q of carried) assert.deepEqual(names(q), [], `${q.id} answers to no name`)
    for (const q of carried) assert.ok(q.id.startsWith("_carried_"), q.id)
    // The source's open `store`, asked again on a caller that used `store`, goes by the next free id.
    assert.deepEqual(names(reasked), ["store-2", "store-2"])
  } finally {
    h.close()
  }
})

test("successive takeovers never leave a parent cycle: the caller's own link is the one cut", async () => {
  const h = harness()
  try {
    const now = Date.now()
    for (const slug of ["a", "b", "c"]) h.storage.upsertSession(row(slug))
    // B is A's child, and C is B's (as an earlier takeover by B would have left it). C takes over A.
    h.storage.setParentSlug("b", "a")
    h.storage.setParentSlug("c", "b")
    h.storage.setState("a", "archived")
    h.storage.takeOverThread({ from: "a", to: "c", atMs: now })
    assert.equal(h.storage.getSession("b")?.parent_slug, "c", "A's child reports to the thread doing A's work")
    assert.equal(h.storage.getSession("c")?.parent_slug, null, "and C reports to the human, not back to B")
    // Every chain ends.
    for (const slug of ["a", "b", "c"]) {
      const seen = new Set<string>()
      for (let at: string | null | undefined = slug; at; at = h.storage.getSession(at)?.parent_slug) {
        assert.ok(!seen.has(at), `a cycle through ${at}`)
        seen.add(at)
      }
    }
  } finally {
    h.close()
  }
})

test("an open question asked again under an id the caller used takes the next free one, everywhere it is named", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    const now = Date.now()
    h.storage.markSettlementDelivered("qst_done")
    h.storage.withdrawThreadQuestion("x", "qst_open", now - 50_000)
    const spec = (question: string, handle: string) => JSON.stringify({ question, kind: "question", handle, options: [{ label: "Yes" }, { label: "No" }] })
    // The caller already used both ids, and settled both; it also has a `staging-2` of its own.
    for (const [id, handle] of [["qst_y_stg", "staging"], ["qst_y_prd", "production"], ["qst_y_stg2", "staging-2"]]) {
      h.storage.askThreadQuestion({ id, slug: "y", spec: spec(`Old ${handle}?`, handle), askedAtMs: now - 40_000, handle })
      h.storage.withdrawThreadQuestion("y", id, now - 39_000)
    }
    // The source asks one question under both ids, still open.
    h.storage.askThreadQuestion({ id: "qst_x_stg", slug: "x", spec: spec("Ship this build?", "staging"), askedAtMs: now - 30_000, handle: "staging" })
    h.storage.askThreadQuestion({ id: "qst_x_prd", slug: "x", spec: spec("Ship this build?", "production"), askedAtMs: now - 29_000, handle: "production" })
    const result = await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })

    const reasked = h.storage.listThreadQuestions("y", { openOnly: true })
    assert.deepEqual(reasked.map((q) => [q.handle, JSON.parse(q.spec).handle]), [["staging-3", "staging-3"], ["production-2", "production-2"]])
    // The reply and the handoff name them so.
    assert.match(result.orientation, /`staging-3`, `production-2`/)
    const said = "its open question `staging` is `staging-3` on your thread; its open question `production` is `production-2` on your thread"
    assert.ok(result.orientation.includes(said), result.orientation)
    assert.ok(readFileSync(result.handoffPath, "utf8").includes(said))
    // And so does the answer wake: two opposite answers to one question text, told apart by id.
    for (const [q, chosen] of [[reasked[0], "Yes"], [reasked[1], "No"]] as const) {
      h.storage.answerThreadQuestion(q.id, JSON.stringify({ questionId: "q1", question: "Ship this build?", chosen: [chosen] }), now)
    }
    const wake = h.storage.listThreadQuestions("y").filter((q) => q.state === "answered").map((q) => wakeQuestionAnswer(q)).map((a) => `${a?.handle}: ${a?.chosen.join()}`)
    assert.deepEqual(wake, ["staging-3: Yes", "production-2: No"])
  } finally {
    h.close()
  }
})

test("a settlement carried twice, by chained takeovers, keeps the ids it was first carried with", async () => {
  const h = harness()
  try {
    const now = Date.now()
    for (const slug of ["a", "b", "c"]) h.storage.upsertSession(row(slug))
    const spec = JSON.stringify({ question: "Ship it?", kind: "question", handle: "ship", options: [{ label: "Yes" }] })
    h.storage.askThreadQuestion({ id: "qst_a_ship", slug: "a", spec, askedAtMs: now - 10_000, handle: "ship" })
    h.storage.answerThreadQuestion("qst_a_ship", JSON.stringify({ questionId: "q1", question: "Ship it?", chosen: ["Yes"] }), now - 9_000)
    h.storage.setState("a", "archived")
    h.storage.takeOverThread({ from: "a", to: "b", atMs: now - 5_000 })
    h.storage.setState("b", "archived")
    h.storage.takeOverThread({ from: "b", to: "c", atMs: now })
    const pending = h.storage.undeliveredSettlements()
    assert.deepEqual(pending.map((q) => q.thread_slug), ["c"], "owed once, to the last thread")
    assert.equal(pending[0].carried_handle, "ship")
    assert.equal(wakeQuestionAnswer(pending[0])?.handle, "ship")
  } finally {
    h.close()
  }
})

// ---- one name, one question, on the caller: every label a takeover leaves there is unique ----------

/** Every id a caller row is named by in a wake or a lookup, root first, then its tree in walk order. */
function labelsOf(q: Pick<ThreadQuestionRow, "handle" | "spec" | "carried_handle" | "carried_spec">): string[] {
  const out: string[] = []
  const root = q.carried_handle ?? q.handle
  if (root) out.push(root)
  const walk = (n: { handle?: string; options?: { followUps?: unknown[] }[] }, top: boolean) => {
    if (n.handle && !(top && n.handle === root)) out.push(n.handle)
    for (const o of n.options ?? []) for (const f of o.followUps ?? []) walk(f as never, false)
  }
  walk(JSON.parse(q.carried_spec ?? q.spec), true)
  return out
}

function assertUniqueLabels(rows: readonly ThreadQuestionRow[], context: string) {
  const all = rows.flatMap((q) => labelsOf(q))
  const dupes = all.filter((l, i) => all.indexOf(l) !== i)
  assert.deepEqual(dupes, [], `labels shared on the caller (${context}): ${all.join(", ")}`)
}

const qspec = (question: string, handle: string, followUp?: string) => JSON.stringify({
  question, kind: "question", handle,
  options: [{ label: "Yes", ...(followUp ? { followUps: [{ question: `${question} (why)`, kind: "question", handle: followUp, options: [{ label: "Because" }] }] } : {}) }, { label: "No" }],
})
const qanswer = (question: string, chosen: string) => JSON.stringify({ questionId: "q1", question, chosen: [chosen] })

test("a rename never lands on a label an answer still owed already carries", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    const now = Date.now()
    h.storage.markSettlementDelivered("qst_done")
    h.storage.withdrawThreadQuestion("x", "qst_open", now - 60_000)
    h.storage.askThreadQuestion({ id: "qst_y_ship", slug: "y", spec: qspec("Old ship?", "ship"), askedAtMs: now - 50_000, handle: "ship" })
    h.storage.withdrawThreadQuestion("y", "qst_y_ship", now - 49_000)
    // The source: an answer still owed under `ship-2`, and an open `ship`.
    h.storage.askThreadQuestion({ id: "qst_x_ship2", slug: "x", spec: qspec("Ship two?", "ship-2"), askedAtMs: now - 40_000, handle: "ship-2" })
    h.storage.answerThreadQuestion("qst_x_ship2", qanswer("Ship two?", "Yes"), now - 39_000)
    h.storage.askThreadQuestion({ id: "qst_x_ship", slug: "x", spec: qspec("Ship one?", "ship"), askedAtMs: now - 30_000, handle: "ship" })
    await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })
    const rows = h.storage.listThreadQuestions("y")
    assertUniqueLabels(rows, "owed ship-2 + open ship")
    assert.deepEqual(rows.map((q) => labelsOf(q)[0]).sort(), ["ship", "ship-2", "ship-2-2"], "the open question takes ship-2 first, so the owed answer moves off it")
  } finally {
    h.close()
  }
})

test("an answer that lands while the source is being stopped is named in the handoff as the transfer named it", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    const now = Date.now()
    h.storage.markSettlementDelivered("qst_done")
    h.storage.withdrawThreadQuestion("x", "qst_open", now - 60_000)
    h.storage.askThreadQuestion({ id: "qst_y_ship", slug: "y", spec: qspec("Old ship?", "ship"), askedAtMs: now - 50_000, handle: "ship" })
    h.storage.askThreadQuestion({ id: "qst_x_ship", slug: "x", spec: qspec("Ship it?", "ship"), askedAtMs: now - 30_000, handle: "ship" })
    // The human answers the source's question during the stop, before the transfer.
    const complete = h.storage.completeIfCurrent
    h.storage.completeIfCurrent = (...args) => {
      h.storage.answerThreadQuestion("qst_x_ship", qanswer("Ship it?", "Yes"), Date.now())
      return complete(...args)
    }
    const result = await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })
    const carried = h.storage.listThreadQuestions("y").find((q) => q.carried_spec)!
    assert.equal(wakeQuestionName(carried), "ship-2")
    const handoff = readFileSync(result.handoffPath, "utf8")
    assert.ok(handoff.includes("the human's answer of `ship` reaches you as `ship-2`"), handoff.slice(0, 1200))
    assert.ok(!handoff.includes("open question `ship`"), "no rename the transfer did not make")
    assertUniqueLabels(h.storage.listThreadQuestions("y"), "answer during the stop")
  } finally {
    h.close()
  }
})

test("property: whatever collides, every label on the caller is unique and the handoff names exactly the committed renames", async () => {
  let seed = 0x2f6e2b1
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]
  const POOL = ["ship", "ship-2", "ship-3", "stage", "stage-2"]
  for (let round = 0; round < 40; round++) {
    const h = harness()
    try {
      seedStuckThread(h)
      const now = Date.now()
      h.storage.markSettlementDelivered("qst_done")
      h.storage.withdrawThreadQuestion("x", "qst_open", now - 90_000)
      let n = 0
      // The caller's history: distinct labels, any state.
      const callerNames = new Set<string>()
      for (let i = 0, count = Math.floor(rand() * 4); i < count; i++) {
        const name = pick(POOL)
        const follow = rand() < 0.3 ? pick(POOL) : undefined
        if (callerNames.has(name) || (follow && (follow === name || callerNames.has(follow)))) continue
        callerNames.add(name)
        if (follow) callerNames.add(follow)
        const id = `qst_y${n++}`
        const text = `Y${round}.${i}`
        h.storage.askThreadQuestion({ id, slug: "y", spec: qspec(text, name, follow), askedAtMs: now - 80_000 + i, handle: name })
        const state = pick(["open", "answered", "withdrawn"])
        if (state === "answered") { h.storage.answerThreadQuestion(id, qanswer(text, "No"), now - 70_000); h.storage.markSettlementDelivered(id) }
        if (state === "withdrawn") h.storage.withdrawThreadQuestion("y", id, now - 70_000)
      }
      // The source: open (distinct among the open), answers and dismissals still owed, settled history.
      const openNames = new Set<string>()
      const sourceItems: { text: string; names: string[]; state: QuestionRenameLine["state"] | "history" }[] = []
      for (let i = 0, count = 1 + Math.floor(rand() * 5); i < count; i++) {
        const name = pick(POOL)
        const follow = rand() < 0.3 ? pick(POOL.filter((p) => p !== name)) : undefined
        const state = pick(["open", "answered", "dismissed", "history"] as const)
        if (state === "open" && (openNames.has(name) || (follow && openNames.has(follow)))) continue
        const id = `qst_x${n++}`
        const text = `X${round}.${i}`
        h.storage.askThreadQuestion({ id, slug: "x", spec: qspec(text, name, follow), askedAtMs: now - 60_000 + i, handle: name })
        if (state === "open") { openNames.add(name); if (follow) openNames.add(follow) }
        if (state === "answered" || state === "history") h.storage.answerThreadQuestion(id, qanswer(text, "Yes"), now - 50_000)
        if (state === "history") h.storage.markSettlementDelivered(id)
        if (state === "dismissed") h.storage.dismissThreadQuestion(id, now - 50_000)
        sourceItems.push({ text, names: [name, ...(follow ? [follow] : [])], state })
      }
      const result = await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })
      const rows = h.storage.listThreadQuestions("y")
      assertUniqueLabels(rows, `round ${round}`)
      // The renames the committed rows show, item by item, against what the source called them.
      const expected: QuestionRenameLine[] = []
      for (const item of sourceItems) {
        if (item.state === "history") continue
        const row = rows.find((q) => JSON.parse(q.carried_spec ?? q.spec).question === item.text && (item.state === "open" ? q.state === "open" && !q.carried_spec : !!q.carried_spec))
        assert.ok(row, `round ${round}: ${item.text} arrived`)
        const now = labelsOf(row)
        item.names.forEach((from, k) => { if (now[k] !== from) expected.push({ from, to: now[k], state: item.state as QuestionRenameLine["state"] }) })
      }
      const handoff = readFileSync(result.handoffPath, "utf8")
      const line = handoff.split("\n").find((l) => l.startsWith("Your thread already used some of its question ids"))
      if (!expected.length) assert.equal(line, undefined, `round ${round}: no renames, no rename line`)
      else {
        assert.ok(line, `round ${round}: the handoff names the renames`)
        const said = line.replace(/^[^:]*: /, "").replace(/\.$/, "").split("; ")
        assert.deepEqual([...said].sort(), expected.map(questionRenameText).sort(), `round ${round}`)
      }
    } finally {
      h.close()
    }
  }
})

test("a handoff that fails to write after the transfer: the same caller runs it again and gets it whole, with the same names", async () => {
  const h = harness()
  const realWrite = fs.writeFileSync
  try {
    seedStuckThread(h)
    const now = Date.now()
    h.storage.askThreadQuestion({ id: "qst_y_store", slug: "y", spec: qspec("Old store?", "store"), askedAtMs: now - 50_000, handle: "store" })
    h.storage.withdrawThreadQuestion("y", "qst_y_store", now - 49_000)
    // The disk fills exactly when the handoff is written.
    let failed = 0
    fs.writeFileSync = ((file: unknown, ...rest: unknown[]) => {
      if (typeof file === "number" && failed === 0) {
        failed++
        throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" })
      }
      return (realWrite as (...a: unknown[]) => void)(file, ...rest)
    }) as typeof fs.writeFileSync
    syncBuiltinESMExports()
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "y", source: "x" } }), /Run the same `frizzctl takeover x` again/)
    fs.writeFileSync = realWrite
    syncBuiltinESMExports()
    assert.equal(failed, 1)
    // The transfer committed, and no partial handoff was left.
    assert.equal(h.storage.getSession("x")?.state, "archived")
    assert.equal(h.storage.getPrWatch("prw_live")?.thread_slug, "y")
    const scratch = join(realpathSync(h.dir), ".frizz", "threads", "sid-y")
    assert.deepEqual(readdirSync(scratch), [])
    const committed = h.storage.continuedMoves("y")!
    assert.deepEqual(committed.renamedQuestions, [{ from: "store", to: "store-2", state: "open" }])

    // Another thread asking is still refused.
    h.storage.upsertSession(row("z"))
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "z", source: "x" } }), /already taken over by/)

    // The same caller again: nothing moves twice, and the handoff and reply come back whole.
    const timersBefore = h.storage.listThreadTimers("y", { armedOnly: true }).length
    const questionsBefore = h.storage.listThreadQuestions("y").length
    const result = await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })
    assert.equal(h.storage.listThreadTimers("y", { armedOnly: true }).length, timersBefore)
    assert.equal(h.storage.listThreadQuestions("y").length, questionsBefore, "no question asked twice")
    const handoff = readFileSync(result.handoffPath, "utf8")
    assert.match(handoff, /# Handoff from «Fix the resolver cache»/)
    assert.match(handoff, /Fix the resolver cache so it keys on the normalized id\./)
    assert.ok(handoff.includes(questionRenameText({ from: "store", to: "store-2", state: "open" })), "the committed rename map")
    assert.match(handoff, /Full transcript: /, "written to the end")
    assert.ok(result.orientation.includes("tmr_live") && result.orientation.includes("`store-2`"))
    assert.deepEqual(h.storage.continuedMoves("y"), committed)
  } finally {
    fs.writeFileSync = realWrite
    syncBuiltinESMExports()
    h.close()
  }
})

test("a retry never replays the receipt against a different thread that reused the source's slug", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    const first = await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })
    assert.deepEqual(h.storage.continuedMoves("y")?.source, { slug: "x", sessionId: "sid-x" })
    // A new session now runs under the source's slug while the link still stands. (Forgetting the source
    // drops the link: see "forgetting a taken-over thread drops the link" below.)
    h.storage.upsertSession(row("x", { session_id: "sid-x-new", title: "Something else" }))
    h.transcript("sid-x-new", [rec({ type: "user", timestamp: "2026-12-06T12:00:00.000Z", message: { role: "user", content: "Unrelated work." } })])
    h.tele.set("x", { ...resting })
    const scratch = join(realpathSync(h.dir), ".frizz", "threads", "sid-y")
    const files = readdirSync(scratch)
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "y", source: "x" } }), /already/)
    assert.deepEqual(readdirSync(scratch), files, "no handoff written for the new thread")
    assert.equal(h.storage.getSession("x")?.state, "open", "the new thread is untouched")
    assert.ok(first.handoffPath)
  } finally {
    h.close()
  }
})

test("a source that starts working while the takeover is prepared refuses it, nothing moved and no handoff left", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    // Resting when the router first asks; a turn running by the time it stops the source (a wake, an
    // answer or the limit's resume landing while the transcript fold caught up).
    let reads = 0
    const tail: Partial<SessionTelemetry> = { ...resting }
    Object.defineProperty(tail, "turn", { enumerable: true, get: () => (reads++ === 0 ? "idle" : "in-flight") })
    h.tele.set("x", tail)
    await assert.rejects(h.router.takeoverThread.handler({ input: { from: "y", source: "x" } }), /started working again/)
    assert.ok(reads >= 2, "the stop read the source's state afresh")
    unmoved(h)
    assert.deepEqual(readdirSync(join(realpathSync(h.dir), ".frizz", "threads", "sid-y")), [], "no handoff left behind")
  } finally {
    h.close()
  }
})

test("a steer to a taken-over thread reaches the thread that took it over, and never reopens it", async () => {
  // A broker that records what it is handed, so the delivery's target is observable.
  const handed: { threadSlug: string; text: string }[] = []
  const claudeBroker = {
    isDaemonAlive: () => false,
    releaseSession: () => true,
    lastInputAt: () => undefined,
    followUp: async (f: { threadSlug: string; text: string }) => { handed.push({ threadSlug: f.threadSlug, text: f.text }); return { state: "delivered" } },
  }
  const h = harness({ claudeBroker })
  try {
    seedStuckThread(h)
    for (const slug of ["x", "y"]) {
      h.storage.setBackend(slug, "claude")
      h.storage.setClaudeRuntime(slug, "broker")
    }
    h.storage.upsertSession(row("peer", { title: "Spawned by the resolver thread" }))
    await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })
    assert.equal(h.storage.getSession("x")?.state, "archived")

    // A thread x spawned steers back to x, as its footer tells it to.
    const receipt = await h.router.steerThread.handler({ input: { from: "peer", to: "x", message: "The results you asked for." } })
    assert.equal(receipt.slug, "y")
    assert.notEqual(receipt.delivery, "reopened")
    assert.equal(h.storage.getSession("x")?.state, "archived", "x stays Done")
    assert.deepEqual(handed.map((f) => f.threadSlug), ["y"])
    assert.match(handed[0].text, /The results you asked for\./)
    // The wait is on the thread that will answer it.
    assert.deepEqual(h.storage.listThreadSteers("peer").map((s) => s.to_slug), ["y"])

    // The thread that took x over messaging x is messaging itself.
    await assert.rejects(h.router.steerThread.handler({ input: { from: "y", to: "x", message: "hello" } }), /was taken over by this thread/)
    assert.equal(handed.length, 1, "nothing was sent")
  } finally {
    h.close()
  }
})

test("forgetting a taken-over thread drops the link, so a new thread under its slug can be taken over", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })
    h.storage.forgetSession("x")
    assert.equal(h.storage.threadContinuations("y").from, undefined, "y continues nothing that exists")
    assert.equal(h.storage.getSession("y")?.continued_from_slug, null)

    // A new thread takes the slug, stops on its own limit, and another thread takes it over.
    h.storage.upsertSession(row("x", { session_id: "sid-x-new", title: "Something else" }))
    h.transcript("sid-x-new", [rec({ type: "user", timestamp: "2026-12-06T12:00:00.000Z", message: { role: "user", content: "Unrelated work." } })])
    h.tele.set("x", { ...resting })
    h.storage.upsertSession(row("z"))
    h.tele.set("z", { turn: "in-flight", subAgents: [], bgShells: [] })
    assert.deepEqual(h.storage.threadContinuations("x").into, [], "the new x was taken over by nobody")
    const result = await h.router.takeoverThread.handler({ input: { from: "z", source: "x" } })
    assert.equal(result.slug, "x")
    assert.equal(h.storage.getSession("x")?.state, "archived")
    assert.equal(h.storage.threadContinuations("z").from?.title, "Something else")
    assert.deepEqual(h.storage.threadContinuations("x").into.map((l) => l.slug), ["z"])
  } finally {
    h.close()
  }
})

test("an answer carried to the caller reads as on its way until the caller receives it", async () => {
  const h = harness()
  try {
    seedStuckThread(h)
    const now = Date.now()
    h.storage.askThreadQuestion({ id: "qst_pending", slug: "x", spec: JSON.stringify({ question: "Ship it?", kind: "question", options: [{ label: "Yes" }] }), askedAtMs: now - 600_000, handle: "ship" })
    h.storage.answerThreadQuestion("qst_pending", JSON.stringify({ questionId: "qst_pending", question: "Ship it?", chosen: ["Yes"] }), now - 300_000)
    // The human answered x's card, then started y and told it to take x over: y's newest user record is
    // after the answer and before the takeover.
    const receivedAt = new Date(now - 60_000).toISOString()
    await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })
    const rows = h.storage.listThreadQuestions("y")
    const carried = rows.find((q) => q.id.startsWith("_carried_"))
    assert.ok(carried && carried.delivered === 0)
    assert.ok(carried.settled_at! >= now, "stamped at the takeover, when it reached this thread")
    const inFlight = answersInFlight(rows, receivedAt)
    assert.ok(inFlight?.includes("ship"), "the caller's board shows the answer on its way, named by the source's id")
    // Once the caller has received something after the takeover, it is no longer on its way.
    assert.equal(answersInFlight(rows, new Date(Date.now() + 1_000).toISOString()), undefined)
  } finally {
    h.close()
  }
})

// THE SOURCE'S SIGN-OFF IS THE WORK'S (plans/sign-off-file.md). The human reads the caller's from here on, so when both
// keep one it goes on in the caller's file, with its questions under the ids they moved under and its steps on the
// caller's list; and it is in the handoff whichever way the caller signs off.
test("a sign-off file goes on in the caller's, and into the handoff", async () => {
  const text = "The resolver keys on the normalized id.\n\n```question\nid: store\nkind: choice\nquestion: Which store?\noptions:\n  - SQLite\n  - JSON\n```\n\n- [ ] Approve [the release run](https://example.com/run/1)\n"
  for (const callerKeeps of [true, false]) {
    const h = harness()
    try {
      seedStuckThread(h)
      h.storage.setSignOffFile("x")
      h.storage.saveSignOff("x", { atMs: Date.now() - 60_000, note: "First version", text: "Looking.\n" })
      h.storage.saveSignOff("x", { atMs: Date.now() - 30_000, note: "Found it", text })
      if (callerKeeps) h.storage.setSignOffFile("y")
      // A question of the caller's own already goes by `store`, so the source's takes the next free id.
      h.storage.askThreadQuestion({ id: "qst_own", slug: "y", spec: JSON.stringify({ question: "Mine?", kind: "question" }), askedAtMs: Date.now(), handle: "store" })
      h.storage.withdrawThreadQuestion("y", "qst_own", Date.now())
      const result = await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })
      const digest = readFileSync(result.handoffPath, "utf8")
      assert.ok(digest.includes(text.trim()), "the handoff holds it")

      const mine = h.storage.signOffVersion("y")?.text
      const file = join(h.dir, ".frizz", "threads", "sid-y", "SIGNOFF.md")
      if (!callerKeeps) {
        assert.equal(mine, undefined)
        assert.equal(existsSync(file), false)
        assert.doesNotMatch(result.orientation, /SIGNOFF\.md/)
        continue
      }
      const asked = h.storage.listThreadQuestions("y").find((q) => q.state === "open")!
      assert.notEqual(asked.handle, "store")
      assert.equal(mine, text.replace("id: store", `id: ${asked.handle}`))
      assert.equal(readFileSync(file, "utf8"), mine)
      assert.deepEqual(h.storage.humanStepsBySlug().get("y")?.steps.map((s) => s.text), ["Approve [the release run](https://example.com/run/1)"])
      assert.match(result.orientation, /which is your `SIGNOFF\.md` now/)
      // Asked again after a handoff that failed to write, it says the same and overwrites nothing.
      h.storage.saveSignOff("y", { atMs: Date.now(), note: "Went on", text: "Mine now.\n" })
      const again = await h.router.takeoverThread.handler({ input: { from: "y", source: "x" } })
      assert.equal(h.storage.signOffVersion("y")?.text, "Mine now.\n")
      assert.match(again.orientation, /which is your `SIGNOFF\.md` now/)
    } finally {
      h.close()
    }
  }
})
