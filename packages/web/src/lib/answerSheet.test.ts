import { test } from "node:test"
import assert from "node:assert/strict"
import type { RegisteredQuestionView } from "@frizz/shared"
import type { BlockAnswer } from "./questionBlocks.ts"
import { ROOT_PATH, childPath } from "./registeredQuestion.ts"
import { answerSteps, answeredCount, firstOpenStep, oneLineDescription, stepKey } from "./answerSheet.ts"

const blank: BlockAnswer = { chosen: null, chosenSet: [], text: "" }
const pick = (i: number): BlockAnswer => ({ chosen: i, chosenSet: [], text: "" })

const view = (id: string, spec: RegisteredQuestionView["spec"]): RegisteredQuestionView =>
  ({ id, spec, askedAt: "2026-09-30T00:00:00.000Z" }) as RegisteredQuestionView

const STORE = view("q1", {
  question: "Where should the settings live?",
  kind: "question",
  options: [
    { label: "SQLite", recommended: true, followUps: [{ question: "Which driver?", kind: "question", options: [{ label: "better-sqlite3" }, { label: "node:sqlite" }] }] },
    { label: "A JSON file" },
  ],
})
const POST = view("q2", { question: "Post the reply?", kind: "question", options: [{ label: "Post it" }, { label: "Leave it a draft" }] })

const staged = (entries: Record<string, Record<string, BlockAnswer>>) => (q: RegisteredQuestionView) =>
  new Map(Object.entries(entries[q.id] ?? {}))

test("one step per root until a pick opens a branch", () => {
  const steps = answerSteps([STORE, POST], staged({}))
  assert.deepEqual(steps.map((s) => s.key), [stepKey("q1", ROOT_PATH), stepKey("q2", ROOT_PATH)])
})

test("the follow-up a pick opens comes right under it, and leaves again with the pick", () => {
  const withSqlite = answerSteps([STORE, POST], staged({ q1: { [ROOT_PATH]: pick(0) } }))
  assert.deepEqual(withSqlite.map((s) => s.key), [stepKey("q1", ROOT_PATH), stepKey("q1", childPath(ROOT_PATH, 0, 0)), stepKey("q2", ROOT_PATH)])
  assert.equal(withSqlite[1].depth, 2)
  const withJson = answerSteps([STORE, POST], staged({ q1: { [ROOT_PATH]: pick(1) } }))
  assert.deepEqual(withJson.map((s) => s.key), [stepKey("q1", ROOT_PATH), stepKey("q2", ROOT_PATH)])
})

test("the page opens on the first unanswered question, and there is none once every one is answered", () => {
  const answers = staged({ q1: { [ROOT_PATH]: pick(1) } })
  const steps = answerSteps([STORE, POST], answers)
  assert.equal(firstOpenStep(steps, answers), stepKey("q2", ROOT_PATH))
  assert.equal(answeredCount(steps, answers), 1)
  const all = staged({ q1: { [ROOT_PATH]: pick(1) }, q2: { [ROOT_PATH]: pick(0) } })
  assert.equal(firstOpenStep(answerSteps([STORE, POST], all), all), null)
})

test("the page opens on a question whose box still holds the worker's starting text untouched", () => {
  const GUESS = view("q3", { question: "Which branch and remote does the release go to?", kind: "question", prefill: "main\norigin" })
  const unread = staged({ q1: { [ROOT_PATH]: pick(1) }, q3: { [ROOT_PATH]: { ...blank, text: "main\norigin", prefilled: true } } })
  assert.equal(firstOpenStep(answerSteps([STORE, GUESS], unread), unread), stepKey("q3", ROOT_PATH))
  assert.equal(answeredCount(answerSteps([STORE, GUESS], unread), unread), 1)
  // Once the human has been in the box, the same text is theirs.
  const read = staged({ q1: { [ROOT_PATH]: pick(1) }, q3: { [ROOT_PATH]: { ...blank, text: "main\norigin" } } })
  assert.equal(firstOpenStep(answerSteps([STORE, GUESS], read), read), null)
})

test("only a one-line description is a muted line; a multi-line one is the option's body", () => {
  assert.equal(oneLineDescription(" Round half to even. "), "Round half to even.")
  assert.equal(oneLineDescription("- one\n- two"), undefined)
  assert.equal(oneLineDescription(undefined), undefined)
})
