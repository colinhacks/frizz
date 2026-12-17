import assert from "node:assert/strict"
import test from "node:test"
import { createElement, createRef } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { boardQueuedThread, type ThreadView } from "@frizz/shared"
import { PinnedBand, ThreadRow } from "./Sidebar.tsx"
import { TooltipProvider } from "./Tooltip.tsx"

// THE QUEUE DOT (maintainer 2026-11-17). A queued row in the Queue band needs none, the band being
// its label; a queued row on a Pinned shelf, which mixes queued threads with ones that are not, wears it.
// A pinned plain report is not queued (2026-11-06) and stays unmarked (2026-11-09). The open row never
// draws it, and every
// other queued row does, read or not (2026-12-07), so the dots say which rows the rail's badge counts.

const base = {
  kind: "session",
  backend: "claude",
  title: "A thread",
  status: "active",
  state: "open",
  runtime: "turn-idle",
  subAgents: [],
} as unknown as ThreadView

const PIN = "2026-11-17T10:00:00.000Z"
const RESTED = "2026-11-17T11:00:00.000Z"
const ask = { ...base, id: "ask", needsYou: true, pendingQuestion: true, pinnedAt: PIN, lastAssistantAt: RESTED } as ThreadView
const report = { ...base, id: "report", needsYou: true, plainReport: true, pinnedAt: PIN } as ThreadView
const parked = { ...base, id: "parked", needsYou: false, waitStatus: "watching", pinnedAt: PIN } as ThreadView

function render(node: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
      createElement(TooltipProvider, null, node),
    ),
  )
}

/** The ids of the rows in `html` that wear the dot. */
function dotted(html: string): string[] {
  return html.split("data-sidebar-item=").slice(1).filter((row) => row.includes("data-sidebar-queue-dot")).map((row) => row.slice(1, row.indexOf('"', 1)))
}

test("a row draws the dot, and names it for a screen reader, only when asked to", () => {
  const on = render(createElement(ThreadRow, { t: ask, queueDot: true }))
  assert.match(on, /data-sidebar-queue-dot/)
  assert.match(on, /class="absolute left-\[8px\] top-\[10\.5px\] size-1\.5 rounded-full bg-accent"/, "the accent, in the gutter beside the status box")
  assert.match(on, /<span class="sr-only">In the queue\. <\/span>/)
  const off = render(createElement(ThreadRow, { t: ask }))
  assert.doesNotMatch(off, /data-sidebar-queue-dot|In the queue/)
})

test("the open row never draws the dot beside the pane's marker", () => {
  const open = render(createElement(ThreadRow, { t: ask, queueDot: true, active: true }))
  assert.match(open, /data-sidebar-scroll-marker/)
  assert.doesNotMatch(open, /data-sidebar-queue-dot|In the queue/)
})

test("a queued row keeps its dot once it has been read: the dot marks the queue, not news", () => {
  const read = { ...ask, seenAt: "2026-11-17T11:00:05.000Z" } as ThreadView
  assert.match(render(createElement(ThreadRow, { t: read, queueDot: true })), /data-sidebar-queue-dot/)
})

test("with pinned threads included in Queue, no pin is dotted: each has its Queue row", () => {
  const optIn = (t: ThreadView) => ({ ...t, queuePinnedThreads: true }) as ThreadView
  const html = render(createElement(PinnedBand, { threads: [optIn(ask), optIn(report), parked], railRef: createRef<HTMLDivElement>(), activeId: null }))
  assert.deepEqual(dotted(html), [])
  assert.equal(boardQueuedThread(optIn(report)), true, "the report is queued now too")
})

test("the open pin carries the pane's marker on its Queue row, and on the shelf while the Queue is folded", () => {
  const opted = { ...ask, queuePinnedThreads: true } as ThreadView
  const band = (queueFolded: boolean) => render(createElement(PinnedBand, { threads: [opted], railRef: createRef<HTMLDivElement>(), activeId: "ask", queueFolded }))
  assert.doesNotMatch(band(false), /data-sidebar-scroll-marker/)
  assert.match(band(true), /data-sidebar-scroll-marker/)
})

test("the Pinned shelf dots its asks, and neither its reports nor its parks", () => {
  const html = render(createElement(PinnedBand, { threads: [ask, report, parked], railRef: createRef<HTMLDivElement>(), activeId: null }))
  assert.deepEqual(dotted(html), ["ask"])
  assert.equal(boardQueuedThread(ask), true)
  assert.equal(boardQueuedThread(report), false)
  assert.equal(boardQueuedThread(parked), false)
})
