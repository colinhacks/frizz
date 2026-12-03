import assert from "node:assert/strict"
import test from "node:test"
import type { AskedQuestion, RegisteredQuestionView } from "@frizz/shared"
import { placeQuestions } from "./questionShadow.ts"
import { nextQuestionIndex, orderedOpenQuestions, questionCardScrollTop, type OrderedQuestionMessage } from "./openQuestionNav.ts"

const q = (id: string, handle: string, askedAt: string, standing?: boolean): RegisteredQuestionView => ({
  id,
  handle,
  askedAt,
  standing,
  spec: {
    handle,
    kind: "question",
    question: `Question ${handle}?`,
    options: [{ label: "Yes" }, { label: "No" }],
  } as AskedQuestion,
})

test("orderedOpenQuestions orders placed cards by fence position within a message and follows transcript order across messages", () => {
  const q1 = q("qst_1", "first", "2026-12-01T10:01:00Z")
  const q2 = q("qst_2", "second", "2026-12-01T10:02:00Z")
  const q3 = q("qst_3", "third", "2026-12-01T10:03:00Z")
  const q4 = q("qst_4", "tail", "2026-12-01T10:04:00Z")
  const messages: OrderedQuestionMessage[] = [
    { role: "user", at: "2026-12-01T10:00:00Z", text: "Start" },
    {
      role: "assistant",
      at: "2026-12-01T10:02:30Z",
      // q2 fence appears BEFORE q1 fence even though q1 was registered first.
      text: "Intro\n\n```question\nid: second\n```\n\nMiddle\n\n```question\nid: first\n```\n\nTrailing prose.",
    },
    { role: "user", at: "2026-12-01T10:02:45Z", text: "Keep going" },
    {
      role: "assistant",
      at: "2026-12-01T10:04:30Z",
      text: "Section\n\n```question\nid: third\n```\n\nMore prose.",
    },
  ]
  const open = [q1, q2, q3, q4]
  const placement = placeQuestions(messages, open)
  const ordered = orderedOpenQuestions(messages, open, placement)
  assert.deepEqual(ordered.map((x) => x.id), ["qst_2", "qst_1", "qst_3", "qst_4"])
})

test("orderedOpenQuestions respects windowStart and omits non-standing questions above the window while keeping standing hoisted ones", () => {
  const stale = q("qst_stale", "stale", "2026-12-01T10:01:00Z", false)
  const standing = q("qst_standing", "standing", "2026-12-01T10:01:30Z", true)
  const current = q("qst_cur", "cur", "2026-12-01T10:03:00Z", true)
  const messages: OrderedQuestionMessage[] = [
    { role: "user", at: "2026-12-01T10:00:00Z", text: "First" },
    { role: "assistant", at: "2026-12-01T10:01:30Z", text: "```question\nid: stale\n```" },
    { role: "user", at: "2026-12-01T10:02:00Z", text: "Second" },
    { role: "assistant", at: "2026-12-01T10:03:00Z", text: "```question\nid: cur\n```" },
  ]
  const open = [stale, standing, current]
  const placement = placeQuestions(messages, open)
  // Full window shows all three.
  assert.deepEqual(orderedOpenQuestions(messages, open, placement, { from: 0 }).map((x) => x.id), ["qst_stale", "qst_standing", "qst_cur"])
  // Queue window starting at message 2 hoists standing (head), drops non-standing above window, keeps cur.
  assert.deepEqual(orderedOpenQuestions(messages, open, placement, { from: 2 }).map((x) => x.id), ["qst_standing", "qst_cur"])
})

test("nextQuestionIndex cycles cleanly and prefers unanswered on the first jump", () => {
  const ids = ["q1", "q2", "q3"]
  // Fresh jump with no unanswered set
  assert.equal(nextQuestionIndex(ids, null, 1), 0)
  assert.equal(nextQuestionIndex(ids, null, -1), 2)
  // Fresh jump prefers unanswered
  assert.equal(nextQuestionIndex(ids, null, 1, new Set(["q2", "q3"])), 1)
  assert.equal(nextQuestionIndex(ids, null, -1, new Set(["q1", "q2"])), 1)
  // Stepping from current wraps cleanly
  assert.equal(nextQuestionIndex(ids, "q1", 1), 1)
  assert.equal(nextQuestionIndex(ids, "q3", 1), 0)
  assert.equal(nextQuestionIndex(ids, "q1", -1), 2)
  // Single question always returns 0
  assert.equal(nextQuestionIndex(["q1"], "q1", 1), 0)
  assert.equal(nextQuestionIndex(["q1"], "q1", -1), 0)
  assert.equal(nextQuestionIndex([], null, 1), -1)
})

test("questionCardScrollTop centers short cards and top-aligns tall cards so the heading is never clipped", () => {
  // Short card (200px) in 700px viewport -> desiredTop = 250px
  assert.equal(
    questionCardScrollTop({ scrollTop: 1000, scrollerTop: 50, viewportHeight: 700, cardTop: -200, cardHeight: 200 }),
    500,
  )
  // Tall card (900px) in 700px viewport -> desiredTop = 24px (not negative!)
  assert.equal(
    questionCardScrollTop({ scrollTop: 1000, scrollerTop: 50, viewportHeight: 700, cardTop: -200, cardHeight: 900 }),
    726,
  )
  // Never scrolls negative
  assert.equal(
    questionCardScrollTop({ scrollTop: 100, scrollerTop: 50, viewportHeight: 700, cardTop: 60, cardHeight: 200 }),
    0,
  )
})
