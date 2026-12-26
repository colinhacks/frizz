import { test } from "node:test"
import assert from "node:assert/strict"
import type { AskedQuestion, RegisteredQuestionView, ThreadView } from "@frizz/shared"
import { answerNewerWords, answeringQuestions, keepAskedQuestions, letGoOfQuestion, withHeldQuestions, type DrawnQuestion } from "./heldQuestions.ts"

const spec = (question: string): AskedQuestion => ({ kind: "question", question })
const q = (id: string, question: string, minute = 1): RegisteredQuestionView => ({ id, handle: id.slice(4), spec: spec(question), askedAt: `2026-12-01T10:0${minute}:00.000Z` })
type Asks = Pick<ThreadView, "questions" | "closedQuestions" | "signOffFile">
const thread = (questions: RegisteredQuestionView[], closed: Partial<NonNullable<ThreadView["closedQuestions"]>[number]>[] = []): Asks =>
  ({ signOffFile: 2, questions, closedQuestions: closed.map((c) => ({ handle: "x", state: "withdrawn", askedAt: "", ...c })) }) as Asks
const drawn = (t: Asks) => (withHeldQuestions(t).questions as DrawnQuestion[]).map((d) => `${d.id}:${d.spec.question}${d.superseded ? (d.superseded.now ? ` → ${d.superseded.now.question}` : " (withdrawn)") : ""}`)

test("a question being answered keeps its words through a rewording, and takes the new ones when asked to", (t) => {
  const me = {}
  t.after(() => answeringQuestions(me, []))
  answeringQuestions(me, [q("qst_a", "Which store?")])
  const reworded = thread([q("qst_a", "SQLite or Postgres?"), q("qst_b", "Ship it?", 2)])
  assert.deepEqual(drawn(reworded), ["qst_a:Which store? → SQLite or Postgres?", "qst_b:Ship it?"])
  // The surface reports what it draws, which is the held copy: that never becomes the words it is held at.
  answeringQuestions(me, withHeldQuestions(reworded).questions!.slice(0, 1))
  assert.deepEqual(drawn(reworded), ["qst_a:Which store? → SQLite or Postgres?", "qst_b:Ship it?"])
  answerNewerWords(withHeldQuestions(reworded).questions![0]!)
  assert.deepEqual(drawn(reworded), ["qst_a:SQLite or Postgres?", "qst_b:Ship it?"])
  answeringQuestions(me, [])
  const next = thread([q("qst_a", "Any store?")])
  assert.equal(withHeldQuestions(next), next, "let go, the board's own copy is what is drawn")
})

test("one the worker took back stays in its place until it is closed, and an answered or moved one does not", (t) => {
  const me = {}
  t.after(() => answeringQuestions(me, []))
  const [a, b] = [q("qst_a", "Which store?"), q("qst_b", "Ship it?", 2)]
  answeringQuestions(me, [a])
  assert.deepEqual(drawn(thread([b], [{ id: "qst_a" }])), ["qst_a:Which store? (withdrawn)", "qst_b:Ship it?"])
  assert.deepEqual(withHeldQuestions(thread([b], [{ id: "qst_a" }])).closedQuestions, [], "and is not drawn as closed beside it")
  assert.deepEqual(drawn(thread([b])), ["qst_b:Ship it?"], "answered: in neither list")
  assert.deepEqual(drawn(thread([b], [{ id: "qst_a", state: "dismissed" }])), ["qst_b:Ship it?"])
  assert.deepEqual(drawn(thread([b], [{ id: "qst_a", movedTo: "parent" }])), ["qst_b:Ship it?"])
  letGoOfQuestion("qst_a")
  assert.deepEqual(drawn(thread([b], [{ id: "qst_a" }])), ["qst_b:Ship it?"])
})

test("the words are the first surface's to hold, and the last one's to let go", (t) => {
  const [thread1, feed] = [{}, {}]
  t.after(() => { answeringQuestions(thread1, []); answeringQuestions(feed, []) })
  answeringQuestions(thread1, [q("qst_a", "One")])
  answeringQuestions(feed, [q("qst_a", "Two")])
  assert.deepEqual(drawn(thread([q("qst_a", "Three")])), ["qst_a:One → Three"])
  answeringQuestions(thread1, [])
  assert.deepEqual(drawn(thread([q("qst_a", "Three")])), ["qst_a:One → Three"])
  answeringQuestions(feed, [])
  assert.deepEqual(drawn(thread([q("qst_a", "Three")])), ["qst_a:Three"])
})

test("a thread that keeps no sign-off file is never touched", (t) => {
  const me = {}
  t.after(() => answeringQuestions(me, []))
  answeringQuestions(me, [q("qst_a", "One")])
  const old = { questions: [q("qst_a", "Two")] } as Asks
  assert.equal(withHeldQuestions(old), old)
})

const ask = (id: string) => `\`\`\`question\nid: ${id}\nkind: text\nquestion: Which?\n---\nOne line.\n\nAnother.\n\`\`\``

test("a question the file no longer asks is put back where it stood", () => {
  const before = `The importer works.\n\nThe old one still runs.\n\n${ask("old")}\n\nIt takes 9s.\n`
  // After the nearest thing above it that is still there…
  assert.equal(keepAskedQuestions(before, "The importer works.\n\nThe old one still runs.\n\nIt takes 7s.\n", ["old"]), `The importer works.\n\nThe old one still runs.\n\n${ask("old")}\n\nIt takes 7s.\n`)
  // …past a paragraph that went with it…
  assert.equal(keepAskedQuestions(before, "The importer works.\n\nIt takes 9s.\n", ["old"]), `The importer works.\n\n${ask("old")}\n\nIt takes 9s.\n`)
  // …before the thing right below it, when what was right above it was reworded in the same save…
  assert.equal(keepAskedQuestions(before, "The importer works.\n\nThe old one is off.\n\nIt takes 9s.\n", ["old"]), `The importer works.\n\nThe old one is off.\n\n${ask("old")}\n\nIt takes 9s.\n`)
  // …or when all above it is new…
  assert.equal(keepAskedQuestions(before, "All done.\n\nIt takes 9s.\n", ["old"]), `All done.\n\n${ask("old")}\n\nIt takes 9s.\n`)
  // …and at the end of a file that says something else entirely.
  assert.equal(keepAskedQuestions(before, "All done.\n", ["old"]), `All done.\n\n${ask("old")}`)
  assert.equal(keepAskedQuestions(before, "", ["old"]), ask("old"))
})

test("two put back keep their order, one still asked is left alone, and a code block is never split", () => {
  const code = "```sh\none\n\ntwo\n```"
  const before = `${code}\n\n${ask("a")}\n\n${ask("b")}\n\nEnd.`
  assert.equal(keepAskedQuestions(before, `${code}\n\nEnd.`, ["a", "b"]), before)
  const reworded = before.replace("Which?", "Which one?")
  assert.equal(keepAskedQuestions(before, reworded, ["a"]), reworded)
  assert.equal(keepAskedQuestions(before, "End.", ["never-asked"]), "End.")
})
