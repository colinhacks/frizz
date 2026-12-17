import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { BoardSnapshot, ThreadView } from "@frizz/shared"
import type { BoardManager } from "./board.ts"
import { Bus, Emitter } from "./bus.ts"
import type { AppContext } from "./context.ts"
import { decisionOf, findDecisions, type DecisionSource } from "./decisions.ts"
import type { Project } from "./project.ts"
import { registerProject } from "./project-registry.ts"
import { createRouter } from "./router.ts"
import { createStorage, type ThreadQuestionRow } from "./storage.ts"
import type { Tailer } from "./tailer.ts"

// `frizzctl decisions` reads the human's answered question cards. What is pinned: only a card the human
// answered with something is a decision (not a withdrawn, dismissed or secret one); a query needs every
// word somewhere in the decision, and ranks the call itself (question, answer, title) above words found
// only in its options or context; and the router reads the caller's board, a named one, or every one.

const T0 = Date.parse("2026-12-01T12:00:00.000Z")
const PROJECT = { slug: "frizz", id: "proj-frizz", name: "frizz" }

function row(id: string, over: Omit<Partial<ThreadQuestionRow>, "spec" | "answer"> & { spec?: object; answer?: object | null } = {}): ThreadQuestionRow {
  const { spec, answer, ...rest } = over
  return {
    id, thread_slug: "a-thread", state: "answered", delivered: 1, delivery_id: null, asked_at: T0, settled_at: T0 + 60_000,
    spec: JSON.stringify(spec ?? { question: "Merge the pull request?", kind: "question", options: [{ label: "Merge it", recommended: true }, { label: "Close it" }] }),
    answer: answer === null ? null : JSON.stringify(answer ?? { questionId: id, question: "Merge the pull request?", chosen: ["Merge it"] }),
    ...rest,
  }
}

function source(rows: ThreadQuestionRow[], titles: Record<string, string> = {}, project = PROJECT): DecisionSource {
  const questions = new Map<string, ThreadQuestionRow[]>()
  for (const r of rows) questions.set(r.thread_slug, [...(questions.get(r.thread_slug) ?? []), r])
  return { project, questions, titles: new Map(Object.entries(titles)) }
}

test("only a card the human answered with something is a decision", () => {
  const kept = decisionOf(row("qst_1", { spec: { handle: "merge-it", question: "Merge the pull request?", context: "CI is green.", kind: "question", options: [{ label: "Merge it", description: "Fixes the crash", recommended: true }, { label: "Close it" }] } }), PROJECT, "Fix the crash")
  assert.deepEqual(kept, {
    id: "qst_1", handle: "merge-it", project: PROJECT, thread: { slug: "a-thread", title: "Fix the crash" },
    askedAt: new Date(T0).toISOString(), answeredAt: new Date(T0 + 60_000).toISOString(),
    question: "Merge the pull request?", context: "CI is green.",
    options: [{ label: "Merge it", description: "Fixes the crash", recommended: true }, { label: "Close it" }],
    answer: { questionId: "qst_1", question: "Merge the pull request?", chosen: ["Merge it"] },
  })
  assert.equal(decisionOf(row("qst_2"), PROJECT, undefined)?.thread.title, "a-thread", "a thread off the board keeps its slug")
  assert.equal(decisionOf(row("qst_3", { state: "withdrawn", answer: null, settled_at: T0 }), PROJECT, undefined), null)
  assert.equal(decisionOf(row("qst_4", { state: "dismissed", answer: null, settled_at: T0 }), PROJECT, undefined), null)
  assert.equal(decisionOf(row("qst_5", { state: "open", answer: null, settled_at: null }), PROJECT, undefined), null)
  assert.equal(decisionOf(row("qst_6", { spec: { question: "The npm code", kind: "question", secret: true }, answer: { questionId: "qst_6", question: "The npm code", chosen: [], text: "(secret)" } }), PROJECT, undefined), null, "a secret")
  assert.equal(decisionOf(row("qst_7", { answer: { questionId: "qst_7", question: "Merge the pull request?", chosen: [], text: "  " } }), PROJECT, undefined), null, "an empty send decided nothing")
  assert.equal(decisionOf(row("qst_8", { spec: { nonsense: true } }), PROJECT, undefined), null, "a spec that no longer parses")
  const typed = decisionOf(row("qst_9", { spec: { question: "Which npm scope?", kind: "question" }, answer: { questionId: "qst_9", question: "Which npm scope?", chosen: [], text: "@frizzhq" } }), PROJECT, undefined)
  assert.equal(typed?.answer.text, "@frizzhq", "a typed answer is a decision")
})

test("a query needs every word, ranks the call above its options and context, then newest first", () => {
  const rows = [
    row("qst_old", { settled_at: T0 + 1_000, spec: { question: "Add a Cancel button beside the close mark?", kind: "question", options: [{ label: "No Cancel" }, { label: "Add Cancel" }] }, answer: { questionId: "qst_old", question: "Add a Cancel button beside the close mark?", chosen: ["No Cancel"] } }),
    row("qst_new", { settled_at: T0 + 9_000, thread_slug: "other", spec: { question: "Which footer for the dialog?", context: "A cancel button would sit beside the close mark.", kind: "question", options: [{ label: "Answers only" }, { label: "Answers and Cancel" }] }, answer: { questionId: "qst_new", question: "Which footer for the dialog?", chosen: ["Answers only"] } }),
    row("qst_newest", { settled_at: T0 + 20_000, thread_slug: "third", spec: { question: "Ship the release?", kind: "question", options: [{ label: "Ship it" }, { label: "Hold it" }] }, answer: { questionId: "qst_newest", question: "Ship the release?", chosen: ["Ship it"] } }),
  ]
  const found = findDecisions("should the cancel buttons", [source(rows)])
  assert.deepEqual(found.decisions.map((d) => d.id), ["qst_old", "qst_new"], "the filler is dropped, a plural still matches, the question outranks the context")
  assert.equal(found.total, 2)
  assert.equal(found.query, "should the cancel buttons")
  assert.deepEqual(findDecisions("cancel release", [source(rows)]).decisions, [], "every word must match")
  assert.deepEqual(findDecisions(undefined, [source(rows)]).decisions.map((d) => d.id), ["qst_newest", "qst_new", "qst_old"], "no query: newest first")
  const capped = findDecisions(undefined, [source(rows)], { limit: 1 })
  assert.deepEqual([capped.decisions.length, capped.total], [1, 3], "the cap leaves the total")
  assert.deepEqual(findDecisions("crash", [source(rows, { third: "Fix the crash" })]).decisions.map((d) => d.id), ["qst_newest"], "the thread's title is searched")
})

test("a follow-up's question and answer are part of the decision", () => {
  const rows = [row("qst_db", {
    spec: { question: "Should the settings store use SQLite?", kind: "question", options: [{ label: "SQLite", followUps: [{ question: "Where should the file live?", kind: "question", options: [{ label: "Beside the sessions database" }] }] }, { label: "JSON" }] },
    answer: { questionId: "qst_db", question: "Should the settings store use SQLite?", chosen: ["SQLite"], followUps: [{ questionId: "qst_db.1", question: "Where should the file live?", chosen: ["Beside the sessions database"] }] },
  })]
  assert.deepEqual(findDecisions("sessions database", [source(rows)]).decisions.map((d) => d.id), ["qst_db"])
})

// The router: the caller's board by default, another by name, every open one with `allProjects`.

function homeSandbox(t: { after: (fn: () => void) => void }): string {
  const home = mkdtempSync(join(tmpdir(), "frizz-decisions-"))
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

const idleTailer = {
  get: () => ({ turn: "idle" }), foreignIds: () => [], subAgent: () => undefined,
  forget: () => {}, start: () => {}, stop: () => {}, tick: () => {},
} as unknown as Tailer

function tenant(home: string, id: string, name: string, threads: Partial<ThreadView>[]) {
  const dir = join(home, "code", name)
  mkdirSync(dir, { recursive: true })
  registerProject({ dir, id }, home)
  const project: Project = { dir, id, name, label: name, stateDir: dir, cwdSlug: name }
  const storage = createStorage(join(dir, "ui.db"), id)
  const snapshot = { threads } as unknown as BoardSnapshot
  const board = { refresh: () => snapshot, snapshot: async () => snapshot } as unknown as BoardManager
  const tenants: Array<ReturnType<NonNullable<AppContext["activeTenants"]>>[number]> = []
  const ctx = {
    project, storage, board, tailer: idleTailer, transcriptChange: new Emitter<string[]>(), bus: new Bus(),
    activeTenants: () => tenants,
  } as unknown as AppContext
  return { project, storage, board, tenants, router: createRouter(ctx) }
}

function answered(storage: ReturnType<typeof createStorage>, id: string, slug: string, question: string, chosen: string, atMs: number): void {
  storage.askThreadQuestion({ id, slug, spec: JSON.stringify({ question, kind: "question", options: [{ label: chosen }, { label: "Something else" }] }), askedAtMs: atMs - 1_000, handle: id })
  assert.ok(storage.answerThreadQuestion(id, JSON.stringify({ questionId: id, question, chosen: [chosen] }), atMs))
}

test("`findDecisions` reads the caller's board, another named one, or every open one", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, "5d6e7f80-1a2b-4c3d-8e9f-0a1b2c3d4e5f", "frizz", [{ id: "dialog-footer", title: "Settings dialog footer", titleAuto: false }])
  const nub = tenant(home, "0b1f3a52-58c4-4c6e-9d0e-7f8a2b3c4d5e", "nub", [])
  for (const a of [frizz, nub]) a.tenants.push(...[frizz, nub].map((o) => ({ project: o.project, board: o.board, storage: o.storage })))
  t.after(() => { frizz.storage.close(); nub.storage.close() })
  answered(frizz.storage, "qst_f1", "dialog-footer", "Put a Cancel button beside the close mark?", "No Cancel", T0)
  answered(nub.storage, "qst_n1", "release-cut", "Cancel the 0.10 release?", "Keep it", T0 + 5_000)
  frizz.storage.askThreadQuestion({ id: "qst_f2", slug: "dialog-footer", spec: JSON.stringify({ question: "Cancel it all?", kind: "question", options: [{ label: "Yes" }, { label: "No" }] }), askedAtMs: T0 })
  frizz.storage.withdrawThreadQuestion("dialog-footer", "qst_f2", T0 + 1_000)

  const own = await frizz.router.findDecisions.handler({ input: { query: "cancel" } })
  assert.deepEqual(own.decisions.map((d) => [d.project.slug, d.thread.title, d.answer.chosen[0]]), [["frizz", "Settings dialog footer", "No Cancel"]], "the withdrawn card is not a decision")
  assert.equal(own.projects, 1)

  const other = await frizz.router.findDecisions.handler({ input: { query: "cancel", project: "nub" } })
  assert.deepEqual(other.decisions.map((d) => d.id), ["qst_n1"])
  assert.equal(other.decisions[0].thread.title, "release-cut", "a thread the board no longer has keeps its slug")

  const everywhere = await frizz.router.findDecisions.handler({ input: { query: "cancel", allProjects: true } })
  assert.deepEqual(everywhere.decisions.map((d) => d.id), ["qst_n1", "qst_f1"], "both match in the question, so the newer comes first, whichever board it is on")
  assert.equal(everywhere.projects, 2)

  await assert.rejects(frizz.router.findDecisions.handler({ input: { project: "nub", allProjects: true } }), /`--all-projects` already reads every project/)
  await assert.rejects(frizz.router.findDecisions.handler({ input: { project: "nowhere" } }), /no project `nowhere`/)
})
