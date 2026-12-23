import assert from "node:assert/strict"
import { test } from "node:test"
import { childThreadFooter, DISPATCH_TASK_BANNER_MARKER, formatThreadMessage, spawnedThreadFooter, wakeDeliveryToken, type ThreadView, type TranscriptMessage } from "@frizz/shared"
import { READING_SIGNOFFS_MAX, signOffsAfter, stretchStart, threadReading } from "./thread-reading.ts"

// `frizzctl thread` reads one thread whole. What is pinned: "the human" is the one who TYPED — never a
// Frizz wake, another thread's steer or a sub-agent's report, all of which arrive as user records; the
// sign-offs are the messages the thread rested on since then; and the card's place in the queue is the
// board's own reading (a pinned thread's plain report waits on its pinned row, not as a card).

const NOW = Date.parse("2026-12-07T12:00:00.000Z")
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString()

const user = (text: string, msAgo: number, over: Partial<TranscriptMessage> = {}): TranscriptMessage =>
  ({ role: "user", text, tools: [], parts: [], at: at(msAgo), ...over }) as TranscriptMessage
const agent = (text: string, msAgo: number, signOff = false): TranscriptMessage =>
  ({ role: "assistant", text, tools: [], parts: [], at: at(msAgo), ...(signOff ? { signOff: true } : {}) }) as TranscriptMessage

function thread(id: string, over: Partial<ThreadView> = {}): ThreadView {
  return {
    id, title: id, status: "active", mechanism: null, humanBlocked: false, ready: false, dependsOn: [],
    externalDeps: [], agents: [], errors: [], warnings: [], runtime: "turn-idle", unread: false,
    archived: false, hasPlan: false, subAgents: [], bgShells: [], watches: [], questions: [],
    pendingQuestion: false, kind: "session", state: "open", ...over,
  } as ThreadView
}

const TRANSCRIPT: TranscriptMessage[] = [
  user("Fix the flaky upload, and land it.", 7200_000),
  agent("**Fixed** — retries with backoff. `abc123` on `main`.", 7000_000, true),
  user("Actually use exponential backoff, capped at five tries.", 3600_000),
  agent("Working on it.", 3500_000),
  agent("**Needs you** — two ways to cap it.", 3000_000, true),
  user(`Your sign-off left out a question.\n\n${wakeDeliveryToken("dly_1")}`, 2900_000, { wake: true }),
  user(formatThreadMessage({ slug: "orchestrator", title: "Orchestrator" }, "Pick the first option."), 2000_000),
  user("<agent-message>child report</agent-message>", 1900_000, { peerFrom: "frizz:high" }),
  agent("**Fixed** — capped at five. `def456` on `main`.", 1000_000, true),
]

test("the human's last message is the last one they typed, past wakes, steers and sub-agent reports", () => {
  const found = stretchStart(TRANSCRIPT)
  assert.equal(found?.index, 2)
  assert.deepEqual(found?.lastHuman, { at: at(3600_000), text: "Actually use exponential backoff, capped at five tries." })
  assert.equal(stretchStart(TRANSCRIPT.slice(5)), undefined)
  // A dispatch prompt Frizz wrapped in its orientation is quoted as the words the human wrote.
  const wrapped = user("Your scratch directory is …\n\nYOUR TASK\n\nFix it.", 10, { displayText: "Fix it." })
  assert.equal(stretchStart([wrapped])?.lastHuman?.text, "Fix it.")
})

test("a prompt another thread opened this one with is quoted as that thread's, and the walk stops there", () => {
  const PROMPT = "Fix it, and land it."
  const opened = (footer: string, msAgo: number) =>
    user(`Your scratch directory is …\n${DISPATCH_TASK_BANNER_MARKER}${PROMPT}${footer}`, msAgo, { displayText: `${PROMPT}${footer}` })
  const spawned = opened(spawnedThreadFooter({ slug: "orchestrator", title: "Orchestrator" }), 7200_000)
  assert.deepEqual(stretchStart([spawned, agent("On it.", 7000_000)]), { index: 0, openedBy: { slug: "orchestrator", at: at(7200_000), text: PROMPT } })
  const across = opened(spawnedThreadFooter({ slug: "orchestrator", title: "Orchestrator", project: "widgets" }), 7200_000)
  assert.equal(stretchStart([across])?.openedBy?.project, "widgets")
  const child = opened(childThreadFooter({ slug: "orchestrator", title: "Orchestrator" }), 7200_000)
  assert.deepEqual(stretchStart([child])?.openedBy, { slug: "orchestrator", at: at(7200_000), text: PROMPT })
  // What the human typed above a fork's own prompt, they typed to the thread it was copied from.
  assert.equal(stretchStart([user("The original's task.", 9000_000), agent("Done.", 8000_000, true), spawned])?.index, 2)
  // Once they type here, that is the stretch's start.
  assert.deepEqual(stretchStart([spawned, user("Cap it at five.", 60_000)]), { index: 1, lastHuman: { at: at(60_000), text: "Cap it at five." } })
})

test("the sign-offs are the ones since the human typed, oldest first, the newest kept when there are many", () => {
  assert.deepEqual(signOffsAfter(TRANSCRIPT, 2).signOffs.map((m) => m.text), [
    "**Needs you** — two ways to cap it.",
    "**Fixed** — capped at five. `def456` on `main`.",
  ])
  const many = Array.from({ length: READING_SIGNOFFS_MAX + 3 }, (_, i) => agent(`rest ${i}`, 100 - i, true))
  const { signOffs, omitted } = signOffsAfter(many, -1)
  assert.equal(omitted, 3)
  assert.equal(signOffs[0]!.text, "rest 3")
})

test("a reading carries the card's whole spec, whether the human typed past it, the steps and the queue's verdict", () => {
  const view = thread("t", {
    needsYou: true, pinnedAt: at(86400_000), lastAssistantAt: at(1000_000),
    questions: [{ id: "qst_1", handle: "cap", askedAt: at(3000_000), standing: false, spec: { question: "Cap at five?", kind: "question", options: [{ label: "Yes", recommended: true }, { label: "No" }] } }],
    humanTodos: [{ id: "s1", text: "Approve the deploy", done: true, staged: false }],
    bgShells: [{ id: "bz1", label: "Running the suite", startedAt: at(60_000), state: "running" }],
  })
  const reading = threadReading(view, { slug: "app", id: "p1", name: "App" }, { nowMs: NOW, board: [view], messages: TRANSCRIPT })!
  assert.equal(reading.thread.band, "rested")
  assert.deepEqual(reading.queue, { queued: true, card: true, plainReport: false })
  assert.deepEqual(reading.questions, [{ id: "qst_1", handle: "cap", askedAt: at(3000_000), standing: false, spec: view.questions[0]!.spec }])
  assert.deepEqual(reading.steps, [{ id: "s1", text: "Approve the deploy", done: true }])
  assert.deepEqual(reading.registrations.shells, [{ id: "bz1", label: "Running the suite", since: at(60_000) }])
  assert.equal(reading.lastHuman?.text, "Actually use exponential backoff, capped at five tries.")
  assert.equal(reading.signOffs.length, 2)

  // The same pinned thread resting on a plain report: still waiting on the human, but drawing no card.
  const report = threadReading({ ...view, questions: [], plainReport: true }, { slug: "app", id: "p1", name: "App" }, { nowMs: NOW, board: [view] })!
  assert.deepEqual(report.queue, { queued: true, card: false, plainReport: true })
  assert.deepEqual(report.signOffs, [])
})
