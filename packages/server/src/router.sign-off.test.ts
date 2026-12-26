// `frizzctl signoff` THROUGH THE REAL ROUTER AND REAL SQLITE (sign-off-save.ts): what a save does to the file, the
// thread's questions, the human's steps and where it rests, and everything it refuses without changing any of them.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readSignedOff, type BoardSnapshot, type SaveSignOffInput, type Settings, type SignedOff } from "@frizz/shared"
import type { BoardManager } from "./board.ts"
import { Bus, Emitter } from "./bus.ts"
import type { AppContext } from "./context.ts"
import { scratchDirPath } from "./dispatch.ts"
import type { Project } from "./project.ts"
import { createRouter } from "./router.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import type { SessionTelemetry, Tailer } from "./tailer.ts"

const row = (slug: string, over: Partial<SessionRow> = {}): SessionRow => ({
  slug, session_id: `sid-${slug}`, thread_name: `frizz-${slug}`, spawned_at: "2026-12-01T00:00:00.000Z",
  last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0,
  title: slug, state: "open", meta: null, seen_at: null, transcript_id: null, ...over,
})

function harness(t: { after: (fn: () => void) => void }, over: Partial<SessionRow> = {}, keeps = true) {
  const dir = mkdtempSync(join(tmpdir(), "frizz-sign-off-"))
  const project: Project = { dir, id: "so", name: "test", label: "test", stateDir: dir, cwdSlug: "test" }
  const storage = createStorage(join(dir, "ui.db"), "p")
  const snapshot: BoardSnapshot = { projectDir: dir, projectName: "test", projectLabel: "test", threads: [], errors: [], warnings: [] }
  const board: BoardManager = {
    snapshot: async () => snapshot, currentSeq: () => 0, deltasSince: () => null, snapshotState: async () => ({ board: ({}) as never, seq: 0 }), rebuild: async () => snapshot,
    refresh: () => snapshot, start: async () => {}, stop: async () => {},
  }
  const tele: Partial<SessionTelemetry> = { turn: "in-flight", subAgents: [], bgShells: [] }
  const tailer: Tailer = { get: () => tele as SessionTelemetry, foreignIds: () => [], subAgent: () => undefined, forget: () => {}, start: () => {}, stop: () => {}, tick: () => {} }
  // What is running, as the scheduler would find it: the park's own check is scheduler.sign-off.test.ts's.
  const running = new Set<string>()
  const scheduler = { kick: () => {}, waitRefusal: (_: string, fence: { hints: { shells?: string[] } }) => (JSON.stringify(fence.hints).match(/bash_\d+/g) ?? []).some((id) => !running.has(id)) ? "`waiting` names something that is not running" : undefined, runningNow: () => ({ shells: [...running] }) }
  const enders: (() => void)[] = []
  const ctx = {
    project, storage, board, tailer, scheduler, bus: new Bus(),
    transcriptChange: new Emitter<string[]>(),
    endWithContext: (fn: () => void) => { enders.push(fn) },
    getSettings: () => ({ permissionMode: "auto" }) as unknown as Settings,
  } as unknown as AppContext
  storage.upsertSession(row("t", over))
  if (keeps) storage.setSignOffFile("t")
  const scratch = scratchDirPath(dir, "sid-t")
  mkdirSync(scratch, { recursive: true })
  const router = createRouter(ctx)
  t.after(() => { for (const end of enders) end(); storage.close(); rmSync(dir, { recursive: true, force: true }) })
  const run = async (input: Omit<SaveSignOffInput, "slug">): Promise<SignedOff & { output: string }> => {
    const { output } = await router.saveSignOff.handler({ input: { slug: "t", ...input } })
    const signed = readSignedOff(output)
    assert.ok(signed, `the command prints a sign-off: ${output}`)
    return { ...signed, output }
  }
  return {
    storage, router, tele, running, run,
    write: (text: string, extra: Omit<SaveSignOffInput, "slug" | "edits"> = {}) => run({ edits: [{ text }], note: "First version", ...extra }),
    file: () => readFileSync(join(scratch, "SIGNOFF.md"), "utf8"),
    handEdit: (text: string) => writeFileSync(join(scratch, "SIGNOFF.md"), text),
    refused: (input: Omit<SaveSignOffInput, "slug">, why: RegExp) => assert.rejects(run(input), why),
    questions: () => storage.listThreadQuestions("t").map((q) => `${q.handle}:${q.state}`),
  }
}

const choice = (id: string, question = "SQLite or a JSON file?") =>
  `\`\`\`question\nid: ${id}\nkind: choice\nquestion: ${question}\noptions:\n  - label: SQLite\n    recommended: true\n  - label: JSON file\n\`\`\``

test("a save writes the file, keeps the version, and rests the thread on the human", async (t) => {
  const h = harness(t)
  const first = await h.write("The importer reads both files.")
  assert.deepEqual([first.rev, first.saved, first.note, first.reply], [1, true, "First version", ""])
  assert.match(first.fence, /^```awaiting\nstatus: needs_input\ntitle: The importer reads both files\.\n```$/)
  assert.equal(h.file(), "The importer reads both files.\n")
  const second = await h.run({ edits: [{ at: "The importer", text: "The importer reads all three files." }], note: "Added the third file", reply: "Yes, it does now." })
  assert.deepEqual([second.rev, second.reply], [2, "Yes, it does now."])
  assert.deepEqual(await h.router.signOffVersion.handler({ input: { slug: "t", rev: 2 } }), { before: "The importer reads both files.\n", after: "The importer reads all three files.\n" })
})

test("a refused save changes nothing, and says what the next try needs", async (t) => {
  const h = harness(t)
  await h.refused({}, /no sign-off yet/)
  await h.refused({ edits: [{ text: "Fixed." }] }, /`note`/)
  await h.write("Fixed the importer.")
  await h.refused({ edits: [{ at: "Broke", text: "x" }], note: "n" }, /Nothing in the sign-off starts with "Broke"[\s\S]*Fixed the importer\./)
  await h.refused({ edits: [{ text: choice("a") }], note: "n", reply: choice("b") }, /A question goes in the sign-off/)
  await h.refused({ reply: "```done\nx\n```" }, /`done` or `waiting`/)
  await h.refused({ edits: [{ text: "```question\nid: broken\nkind: choice\nquestion: Which?\n```" }], note: "n" }, /`broken`/)
  await h.refused({ waiting: { status: "working", for: "1h", shells: ["bash_1"] }, done: true }, /Send one of them/)
  assert.equal(h.file(), "Fixed the importer.\n")
  assert.equal(h.storage.signOffVersion("t")?.rev, 1)
  assert.deepEqual(h.questions(), [])
})

test("a turn the human wrote in does not end without a word to them", async (t) => {
  const h = harness(t)
  h.tele.humanInTurn = true
  await h.refused({ edits: [{ text: "Fixed." }], note: "Fixed it" }, /The human wrote to you this turn/)
  assert.equal((await h.write("Fixed.", { reply: "" })).reply, "", "an empty reply says the sign-off answers it")
})

test("where the turn goes on past the command, its closing message is the word to them, and the command asks for it", async (t) => {
  const h = harness(t)
  h.storage.setBackend("t", "codex")
  h.tele.humanInTurn = true
  assert.match((await h.write("Fixed.")).output, /^Saved\. Now end your turn on a short message to the human/)
  h.tele.humanInTurn = undefined
  assert.match((await h.run({})).output, /^Noted\. Now end your turn on `Nothing to add\.`\n/)
})

test("a hand edit on disk is what the next save starts from, and is told like any other change", async (t) => {
  const h = harness(t)
  await h.write("One.")
  h.handEdit("Two.\n")
  await h.refused({}, /changed on disk/)
  await h.run({ edits: [{ text: "Three." }], note: "Rewrote it" })
  assert.equal(h.file(), "Two.\n\nThree.\n")
})

test("a question is open while its block stands in the file, and one row through every rewording", async (t) => {
  const h = harness(t)
  await h.write(`Settings are read on every request.\n\n${choice("store")}`)
  assert.deepEqual(h.questions(), ["store:open"])
  const [asked] = h.storage.listThreadQuestions("t")
  await h.run({ edits: [{ at: "question: SQLite", text: "question: Which store should settings use?" }], note: "Clearer question" })
  const [reworded] = h.storage.listThreadQuestions("t")
  assert.equal(reworded.id, asked.id)
  assert.equal(JSON.parse(reworded.spec).question, "Which store should settings use?")
  await h.run({ edits: [{ at: "```question", to: "\n```", text: "" }, { text: "Went with SQLite." }], note: "Decided the store" })
  assert.deepEqual(h.questions(), ["store:withdrawn"])
  // The human was answering when it went: what they said still counts, and reaches the worker.
  const { answered } = await h.router.answerQuestions.handler({ input: { slug: "t", answers: [{ questionId: asked.id, question: "SQLite or a JSON file?", chosen: ["JSON file"] }] } })
  assert.deepEqual(answered, [asked.id])
  assert.deepEqual(h.storage.undeliveredSettlements().map((q) => q.state), ["answered"])
})

test("a question the human answered leaves the file by itself, and its id can be asked again", async (t) => {
  const h = harness(t)
  await h.write(`Two stores fit.\n\n${choice("store")}\n\nThe rest is done.`)
  const [asked] = h.storage.listThreadQuestions("t")
  await h.router.answerQuestions.handler({ input: { slug: "t", answers: [{ questionId: asked.id, question: "SQLite or a JSON file?", chosen: ["SQLite"] }] } })
  const quiet = await h.run({})
  assert.equal(quiet.saved, false, "taking it out is not a change the worker made")
  assert.match(quiet.output, /has settled it: `store`/)
  assert.equal(h.file(), "Two stores fit.\n\nThe rest is done.\n")
  await h.run({ edits: [{ text: choice("store", "And where should the file live?") }], note: "Asked where it lives" })
  assert.deepEqual(h.questions(), ["store:answered", "store:open"])
})

test("an answer given to the earlier words settles the question as it was asked then, and does not ask it again", async (t) => {
  const h = harness(t)
  const reworded = choice("store", "Which store?").replace("JSON file", "Postgres")
  await h.write(`Settings are slow.\n\n${choice("store")}`)
  const id = h.storage.listThreadQuestions("t")[0]!.id
  await h.run({ edits: [{ at: "```question", to: "\n```", text: reworded }], note: "Dropped the file" })
  assert.equal(JSON.parse(h.storage.getThreadQuestion(id)!.spec).question, "Which store?")
  await h.router.answerQuestions.handler({ input: { slug: "t", answers: [{ questionId: id, question: "SQLite or a JSON file?", chosen: ["JSON file"] }] } })
  const row = h.storage.getThreadQuestion(id)!
  assert.deepEqual([row.state, JSON.parse(row.spec).question], ["answered", "SQLite or a JSON file?"])
  const next = await h.run({ edits: [{ at: "Settings", text: "Settings are fast." }], note: "Moved it to a file" })
  assert.match(next.output, /human has settled it: `store`/)
  assert.equal(h.file(), "Settings are fast.\n")
  assert.deepEqual(h.questions(), ["store:answered"])
})

test("a question no longer in a message: every older way of asking, handing over and finishing points at the file", async (t) => {
  const h = harness(t)
  const spec = JSON.parse('{"question":"Which?","kind":"text"}')
  await assert.rejects(h.router.ask.handler({ input: { slug: "t", questions: [spec] } }), /frizzctl signoff/)
  await assert.rejects(h.router.unask.handler({ input: { slug: "t", id: "store" } }), /frizzctl signoff/)
  await assert.rejects(h.router.addOwnHumanTodo.handler({ input: { slug: "t", text: "Sign in" } }), /frizzctl signoff/)
  await assert.rejects(h.router.markOwnDone.handler({ input: { slug: "t", body: "Done." } }), /frizzctl signoff/)
  const plain = harness(t, {}, false)
  await plain.refused({ edits: [{ text: "x" }], note: "n" }, /no sign-off file/)
  assert.equal((await plain.router.markOwnDone.handler({ input: { slug: "t", body: "Done." } })).done, true)
})

test("a question a child it adopted had open can be settled as it is, or asked in the file", async (t) => {
  const h = harness(t)
  await h.write(`Settings are slow.\n\n${choice("store")}`)
  h.storage.upsertSession(row("kid"))
  h.storage.setParentSlug("kid", "t")
  const asks = (handle: string) => h.storage.askThreadQuestion({ id: `qst_${handle}`, slug: "kid", spec: JSON.stringify({ question: `Which ${handle}?`, kind: "text", handle }), handle, askedAtMs: Date.now() })
  asks("region")
  asks("name")
  h.storage.moveChildQuestions("kid", "t", Date.now())
  // An edit elsewhere leaves both standing, and neither can be lost under a done.
  await h.run({ edits: [{ at: "Settings", text: "Settings are fast." }], note: "Sped it up" })
  assert.deepEqual(h.questions().sort(), ["name:open", "region:open", "store:open"])
  assert.equal((await h.router.unask.handler({ input: { slug: "t", id: "region" } })).withdrawn, true)
  await h.run({ edits: [{ text: "```question\nid: name\nkind: text\nquestion: What is it called?\n```" }], note: "Asked for the name" })
  assert.deepEqual(h.questions().sort(), ["name:open", "region:withdrawn", "store:open"])
  await assert.rejects(h.router.unask.handler({ input: { slug: "t", id: "name" } }), /frizzctl signoff/)
})

test("a decision is not the human's on a thread told to make its own, or on a child; a secret is", async (t) => {
  const secret = "```question\nid: code\nkind: secret\nquestion: The one-time code\n```"
  const goal = harness(t)
  goal.storage.setRecurringPromptBySlug("t", { prompt: "Keep going", stopHook: true, heartbeat: false, postCompaction: false, intervalMs: null, armedAt: new Date().toISOString() })
  await goal.refused({ edits: [{ text: choice("store") }], note: "n" }, /`store`: This thread is running autonomously/)
  await goal.write(`Needs a code.\n\n${secret}`)
  assert.deepEqual(goal.questions(), ["code:open"])
  const child = harness(t)
  child.storage.upsertSession(row("up"))
  child.storage.setParentSlug("t", "up")
  await child.refused({ edits: [{ text: choice("store") }], note: "n" }, /child thread of «up»/)
})

test("a `- [ ]` item is a step on the human's list, and keeps their tick through an edit", async (t) => {
  const h = harness(t)
  await h.write("The release is ready.\n\n- [ ] Approve [the run](https://example.com/run)\n- [ ] Add the DNS record\n\n  `TXT _acme 1234`")
  const listed = () => h.storage.humanStepsBySlug().get("t")?.steps.filter((s) => s.listed).map((s) => s.text)
  assert.deepEqual(listed(), ["Approve [the run](https://example.com/run)", "Add the DNS record"])
  const step = h.storage.humanStepsBySlug().get("t")!.steps[1]!
  assert.equal(step.body, "`TXT _acme 1234`")
  await h.router.setHumanTodo.handler({ input: { slug: "t", id: step.id, done: true } })
  await h.refused({ done: true }, /a step the human has not done: Approve/)
  await h.run({ edits: [{ at: "- [ ] Approve", text: "" }], note: "The run went through without it" })
  assert.deepEqual(listed(), ["Add the DNS record"])
  assert.match((await h.run({ done: true })).fence, /^```done/, "the one left is ticked, so nothing is owed")
})

test("done is refused over anything still open, and a wake with nothing new keeps it", async (t) => {
  const h = harness(t)
  h.storage.armThreadTimer({ id: "tmr_1", slug: "t", prompt: "Look again", fireAtMs: Date.now() + 3_600_000, createdAtMs: Date.now() })
  await h.refused({ edits: [{ text: `Shipped.\n\n${choice("store")}` }], note: "Finished", done: true }, /`store`, a question[\s\S]*`tmr_1`, still running or armed/)
  assert.equal(h.storage.getThreadDone("t"), undefined)
  h.storage.cancelThreadTimer("t", "tmr_1", Date.now())
  await h.write("The importer ships in 2.1.", { done: true })
  const done = h.storage.getThreadDone("t")!
  assert.equal(done.body, "title: The importer ships in 2.1.\n---\nThe importer ships in 2.1.\n")
  assert.match((await h.run({})).fence, /^```done/)
  assert.equal(h.storage.getThreadDone("t")?.doneAt, done.doneAt)
  assert.match((await h.run({ reply: "It is in the changelog." })).fence, /needs_input/)
  assert.equal(h.storage.getThreadDone("t"), undefined, "said something new, so it is the human's move again")
})

test("a wait has to be on something running, and a quiet wake cannot rest on one that ended", async (t) => {
  const h = harness(t)
  const waiting = { status: "working" as const, for: "2h", shells: ["bash_1"] }
  await h.refused({ waiting }, /not running/)
  h.running.add("bash_1")
  const parked = await h.run({ waiting })
  assert.equal(parked.fence, '```awaiting\nshells: ["bash_1"]\nstatus: working\nfor: 2h\n```')
  assert.equal(parked.rev, 0, "a thread can wait before it has anything to say")
  assert.equal((await h.run({})).fence, parked.fence)
  assert.equal((await h.run({ waiting: { status: "working", for: "2h" } })).fence, parked.fence, "naming nothing, it is on everything running")
  h.running.delete("bash_1")
  assert.match((await h.run({})).fence, /needs_input/, "a wait that came to nothing, before there was anything to sign off")
  assert.match((await h.write("The build is green.")).fence, /needs_input/)
  assert.match((await h.run({})).fence, /needs_input/)
})

test("a wait the sign-off was not changed for goes back to where the thread stood once it is over", async (t) => {
  const h = harness(t)
  const waiting = { status: "working" as const, for: "2h", shells: ["bash_1"] }
  await h.write("The importer ships in 2.1.", { done: true })
  for (const id of ["bash_1", "bash_2"]) {
    h.running.add(id)
    assert.match((await h.run({ waiting: { ...waiting, shells: [id] } })).fence, /^```awaiting\nshells/)
  }
  h.running.clear()
  assert.match((await h.run({})).fence, /^```done/, "through any number of waits")
  assert.ok(h.storage.getThreadDone("t"))

  h.running.add("bash_1")
  await h.write("The importer ships in 2.1. The upload is running.", { waiting })
  h.running.clear()
  await h.refused({}, /last said it was waiting on/)
})

test("a turn another thread started, with nothing for the human, rests as a reply to that thread", async (t) => {
  const h = harness(t)
  await h.write("The importer is fixed.", { done: true })
  h.tele.peerTurn = true
  assert.deepEqual([(await h.run({})).fence, (await h.run({ reply: "It moved." })).fence.slice(0, 11)], ["", "```awaiting"])
})
