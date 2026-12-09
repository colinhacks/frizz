import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { MemoryRouter } from "react-router"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { BoardSnapshot, ThreadView } from "@frizz/shared"
import { store } from "../store.ts"
import { prefs } from "../lib/prefs.ts"
import { MobileBoard } from "./MobileBoard.tsx"
import { TooltipProvider } from "./Tooltip.tsx"

// THE PHONE'S QUESTIONS TAB (MobileBoard.tsx): the desktop's questions view as a tab of the bar, behind the
// desktop row's own switch, and open exactly while the address is the view's (store.paneQuestions, which
// lib/router.ts reads off `/questions`).

const question = (id: string) => ({ id, spec: { question: `Question ${id}?` }, askedAt: "2026-12-09T10:00:00.000Z" })
const thread = (id: string, questions: ReturnType<typeof question>[]) =>
  ({
    id,
    title: id,
    kind: "session",
    backend: "claude",
    status: "active",
    state: "open",
    runtime: "turn-idle",
    needsYou: questions.length > 0,
    pendingQuestion: questions.length > 0,
    archived: false,
    foreign: false,
    questions,
    subAgents: [],
    agents: [],
    bgShells: [],
    errors: [],
    warnings: [],
    spawnedAt: "2026-12-09T09:00:00.000Z",
    lastAssistantAt: "2026-12-09T10:00:00.000Z",
  }) as unknown as ThreadView

function board(threads: ThreadView[], { questionsRow = false, address = false } = {}) {
  store.board = { threads, errors: [], projectDir: "/tmp/p", homeDir: "/tmp", projectSlug: "p" } as unknown as BoardSnapshot
  store.paneQuestions = address
  prefs.questionsRow = questionsRow
  try {
    return renderToStaticMarkup(
      createElement(
        MemoryRouter,
        { initialEntries: [address ? "/project/p/questions" : "/project/p"] },
        createElement(
          QueryClientProvider,
          { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
          createElement(TooltipProvider, null, createElement(MobileBoard)),
        ),
      ),
    )
  } finally {
    store.paneQuestions = false
    prefs.questionsRow = false
  }
}

const tabs = (html: string) => [...html.matchAll(/data-mobile-tab="([a-z]+)"/g)].map((m) => m[1])
const openTab = (html: string) => html.match(/data-mobile-tab="([a-z]+)"[^>]*aria-current="page"/)?.[1] ?? null
const asking = [thread("a", [question("q1"), question("q2")]), thread("b", [question("q3")])]

test("off, the bar is the four lists it was", () => {
  assert.deepEqual(tabs(board(asking)), ["queue", "running", "snoozed", "done"])
})

test("on, Questions is the bar's second tab and counts every open question", () => {
  const html = board(asking, { questionsRow: true })
  assert.deepEqual(tabs(html), ["queue", "questions", "running", "snoozed", "done"])
  assert.match(html, /data-mobile-tab="questions"[^>]*aria-label="Questions, 3"/)
  assert.equal(openTab(html), "queue")
})

test("the questions address opens the tab and draws the feed", () => {
  const html = board(asking, { questionsRow: true, address: true })
  assert.equal(openTab(html), "questions")
  assert.match(html, /data-mobile-board-list="questions"/)
  assert.match(html, /data-questions-feed/)
  assert.doesNotMatch(html, /data-mobile-questions-page/)
  assert.doesNotMatch(html, /data-mobile-thread-row=/)
})

test("with the switch off, the address draws the feed as a page and the bar keeps its four tabs", () => {
  const html = board(asking, { address: true })
  assert.deepEqual(tabs(html), ["queue", "running", "snoozed", "done"])
  assert.equal(openTab(html), null)
  assert.match(html, /data-mobile-questions-page/)
  assert.match(html, /data-questions-feed/)
})

test("with nothing open, the tab says so on the empty stage", () => {
  const html = board([thread("a", [])], { questionsRow: true, address: true })
  assert.match(html, /data-empty-band[^>]*>No open questions\.</)
  assert.doesNotMatch(html, /data-mobile-tab="questions"[^>]*aria-label="Questions, /)
})
