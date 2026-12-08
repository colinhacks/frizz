import { test } from "node:test"
import assert from "node:assert/strict"
import type { ThreadView } from "@frizz/shared"
import { feedsQuestions, oldestAsk, openQuestionCount, orderFeed } from "./questionsFeed.ts"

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
  assert.equal(oldestAsk(asks), "2026-12-08T09:00:00Z")
})

test("the feed is in the queue's order setting, by each thread's first ask", () => {
  const groups = () => [
    { id: "late", askedAt: "2026-12-08T12:00:00Z" },
    { id: "early", askedAt: "2026-12-08T08:00:00Z" },
    { id: "mid", askedAt: "2026-12-08T10:00:00Z" },
  ]
  assert.deepEqual(orderFeed(groups(), "fifo").map((g) => g.id), ["early", "mid", "late"])
  assert.deepEqual(orderFeed(groups(), "lifo").map((g) => g.id), ["late", "mid", "early"])
})
