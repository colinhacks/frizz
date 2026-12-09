import { test } from "node:test"
import assert from "node:assert/strict"
import type { ThreadView } from "@frizz/shared"
import { feedCards, feedsQuestions, openQuestionCount } from "./questionsFeed.ts"

const q = (id: string, askedAt: string) => ({ id, askedAt, spec: { question: id, kind: "question" } })
const thread = (id: string, questions: ReturnType<typeof q>[], more: Partial<ThreadView> = {}) =>
  ({ id, kind: "session", state: "open", archived: false, foreign: false, runtime: "turn-idle", questions, ...more }) as unknown as ThreadView

test("the feed takes every open question but a Done thread's or a terminal session's", () => {
  const asks = thread("asks", [q("a", "2026-12-08T10:00:00Z"), q("b", "2026-12-08T09:00:00Z")])
  const none = thread("none", [])
  const terminal = thread("terminal", [q("c", "2026-12-08T08:00:00Z")], { foreign: true })
  const done = thread("done", [q("d", "2026-12-08T07:00:00Z")], { state: "archived", archived: true, runtime: "exited" } as Partial<ThreadView>)
  assert.equal(feedsQuestions(asks), true)
  assert.equal(feedsQuestions(none), false)
  assert.equal(feedsQuestions(terminal), false)
  assert.equal(feedsQuestions(done), false)
  assert.equal(openQuestionCount([asks, none, terminal, done]), 2)
  assert.deepEqual(feedCards([asks, none, terminal, done], "fifo").map((c) => c.q.id), ["b", "a"])
})

test("the feed is one card per question, in the queue's order setting, by when each was asked", () => {
  const threads = () => [
    thread("one", [q("late", "2026-12-08T12:00:00Z"), q("early", "2026-12-08T08:00:00Z")]),
    thread("two", [q("mid", "2026-12-08T10:00:00Z")]),
  ]
  assert.deepEqual(feedCards(threads(), "fifo").map((c) => c.q.id), ["early", "mid", "late"])
  assert.deepEqual(feedCards(threads(), "lifo").map((c) => c.q.id), ["late", "mid", "early"])
})

test("questions one message asked together keep their asked order either way", () => {
  const together = [thread("one", [q("first", "2026-12-08T09:00:00Z"), q("second", "2026-12-08T09:00:00Z")])]
  assert.deepEqual(feedCards(together, "fifo").map((c) => c.q.id), ["first", "second"])
  assert.deepEqual(feedCards(together, "lifo").map((c) => c.q.id), ["first", "second"])
})
