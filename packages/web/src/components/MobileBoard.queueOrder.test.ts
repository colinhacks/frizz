import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { MemoryRouter } from "react-router"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { BoardSnapshot, ThreadView } from "@frizz/shared"
import type { QueueDirection } from "../groups.ts"
import { store } from "../store.ts"
import { prefs } from "../lib/prefs.ts"
import { MobileBoard } from "./MobileBoard.tsx"
import { TooltipProvider } from "./Tooltip.tsx"

// WHERE THE PHONE'S QUEUE ORDER STANDS (MobileBoard SectionHead and QueueOrderButton): at the end of the Queue's own
// head, which opens the tab with or without a Pinned shelf over it, so the control has one place. What a tap does
// to the rows and the page is phoneBoardTabs.e2e.test.ts's.

const thread = (id: string, minutesAgo: number, pinnedAt: string | null = null) =>
  ({
    id,
    title: id,
    kind: "session",
    backend: "claude",
    status: "active",
    state: "open",
    runtime: "turn-idle",
    needsYou: true,
    pendingQuestion: false,
    archived: false,
    foreign: false,
    pinnedAt,
    questions: [],
    subAgents: [],
    agents: [],
    bgShells: [],
    errors: [],
    warnings: [],
    spawnedAt: "2026-12-09T09:00:00.000Z",
    lastAssistantAt: new Date(Date.parse("2026-12-09T12:00:00.000Z") - minutesAgo * 60_000).toISOString(),
  }) as unknown as ThreadView

function board(threads: ThreadView[], { order = "fifo" as QueueDirection, questions = false } = {}) {
  store.board = { threads, errors: [], projectDir: "/tmp/p", homeDir: "/tmp", projectSlug: "p" } as unknown as BoardSnapshot
  store.paneQuestions = questions
  prefs.queueOrder = order
  try {
    return renderToStaticMarkup(
      createElement(
        MemoryRouter,
        { initialEntries: ["/project/p"] },
        createElement(
          QueryClientProvider,
          { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
          createElement(TooltipProvider, null, createElement(MobileBoard)),
        ),
      ),
    )
  } finally {
    store.paneQuestions = false
    prefs.queueOrder = "fifo"
  }
}

const heads = (html: string) => [...html.matchAll(/<(button|div)[^>]*data-mobile-section-header="([a-z]+)"/g)].map((m) => `${m[2]} ${m[1] === "button" ? "folds" : "stands"}`)
const orders = (html: string) => [...html.matchAll(/<button[^>]*data-mobile-queue-order="(fifo|lifo)"[^>]*>/g)].map((m) => `${m[1]}${/ disabled=""/.test(m[0]) ? " off" : ""}`)
const rows = (html: string) => [...html.matchAll(/data-row-motion="([^"]+)"/g)].map((m) => m[1])
const waiting = [thread("new", 5), thread("old", 90), thread("mid", 30)]
const pinned = thread("pin", 60, "2026-12-09T09:30:00.000Z")

test("with nothing pinned the Queue's head stands over the rows, folds nothing, and ends in the order", () => {
  const html = board(waiting)
  assert.deepEqual(heads(html), ["queue stands"])
  assert.deepEqual(orders(html), ["fifo"])
  assert.deepEqual(rows(html), ["old", "mid", "new"])
  const newest = board(waiting, { order: "lifo" })
  assert.deepEqual(orders(newest), ["lifo"])
  assert.deepEqual(rows(newest), ["new", "mid", "old"])
})

test("under a Pinned shelf the order is the Queue's head's alone, and goes gray with no row to order", () => {
  const html = board([pinned, ...waiting])
  assert.deepEqual(heads(html), ["pinned folds", "queue folds"])
  assert.deepEqual(orders(html), ["fifo"])
  assert.ok(html.indexOf("data-mobile-queue-order") > html.indexOf('data-mobile-section-header="queue"'), "at the end of the Queue's head")
  assert.deepEqual(orders(board([pinned])), ["fifo off"])
})

test("an empty Queue with nothing pinned draws no head: the aurora has the screen", () => {
  assert.deepEqual(heads(board([])), [])
  assert.deepEqual(orders(board([])), [])
})

test("the questions view, which the order arranges too, carries it in its page's header", () => {
  assert.deepEqual(orders(board(waiting, { questions: true })), ["fifo off"], "gray with no open question")
})
