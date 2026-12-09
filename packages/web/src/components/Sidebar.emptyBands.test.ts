import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { MemoryRouter } from "react-router"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { BoardSnapshot, ThreadView } from "@frizz/shared"
import { store } from "../store.ts"
import { prefs } from "../lib/prefs.ts"
import { RailViewChips } from "./RailViewChips.tsx"
import { Sidebar } from "./Sidebar.tsx"
import { TooltipProvider } from "./Tooltip.tsx"

// WHAT THE RAIL DRAWS WITH NOTHING OPEN (maintainer 2026-11-06, of a dim "No open threads" line sitting
// between a "Newest first" chip and a rule over Snoozed: "kind of looks out of place and sloppy"). An
// empty queue draws nothing where it would be: no stand-in line, no chip to order it, and no rule over
// the first band that is left, which would be a line under nothing.

const thread = (id: string, over: Partial<ThreadView>) =>
  ({
    id,
    title: id,
    kind: "session",
    backend: "claude",
    status: "active",
    state: "open",
    runtime: "turn-idle",
    needsYou: false,
    archived: false,
    foreign: false,
    subAgents: [],
    agents: [],
    bgShells: [],
    errors: [],
    warnings: [],
    spawnedAt: "2026-11-06T09:00:00.000Z",
    lastAssistantAt: "2026-11-06T10:00:00.000Z",
    ...over,
  }) as unknown as ThreadView

const LATER = new Date(Date.now() + 3_600_000).toISOString()
const snoozed = (id: string) => thread(id, { snoozedUntil: LATER })
const done = (id: string) => thread(id, { archived: true, state: "archived" })
const queued = (id: string) => thread(id, { needsYou: true })
const running = (id: string) => thread(id, { runtime: "running" })

function rail(threads: ThreadView[]) {
  store.board = { threads, errors: [], projectDir: "/tmp/p", homeDir: "/tmp" } as unknown as BoardSnapshot
  const html = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      null,
      createElement(
        QueryClientProvider,
        { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
        createElement(TooltipProvider, null, createElement(Sidebar)),
      ),
    ),
  )
  // Only the list under the prompt box: the box and its status row have chips and rules of their own.
  return html.slice(html.indexOf("data-sidebar-rail"))
}
const rules = (html: string) => html.match(/<hr/g)?.length ?? 0
// The bands under the Questions row, which heads the list and rules itself off from them (QuestionsRow.tsx,
// pinned in the last test): what is below says how the bands rule each other.
function bands(threads: ThreadView[]) {
  const html = rail(threads)
  const row = html.indexOf("data-questions-row")
  const rule = row === -1 ? -1 : html.indexOf("<hr", row)
  return rule === -1 ? html : html.slice(html.indexOf(">", rule) + 1)
}

test("with nothing open, the rail starts at the first band left: no line, no chip, no rule", () => {
  const html = bands([snoozed("parked")])
  assert.match(html, /Snoozed/)
  assert.doesNotMatch(rail([snoozed("parked")]), /No open threads|data-rail-view-chips/)
  assert.equal(rules(html), 0)
})

test("a rule still separates two bands, and only those two", () => {
  assert.equal(rules(bands([snoozed("parked"), done("finished")])), 1)
  assert.equal(rules(bands([done("finished")])), 0)
  assert.equal(rules(bands([thread("terminal", { foreign: true })])), 0)
  assert.equal(rules(bands([done("finished"), thread("terminal", { foreign: true })])), 1)
})

test("a pinned row counts as a band above Snoozed, and is not a queue for the chip to order", () => {
  const threads = [thread("kept", { pinnedAt: "2026-11-06T08:00:00.000Z" }), snoozed("parked")]
  assert.doesNotMatch(rail(threads), /data-rail-view-chips/)
  assert.equal(rules(bands(threads)), 1)
})

test("work that is running keeps the rule over Snoozed, and has no queue for the chip to order", () => {
  const threads = [running("busy"), snoozed("parked")]
  assert.match(bands(threads), /Running/)
  assert.doesNotMatch(rail(threads), /data-rail-view-chips/)
  assert.equal(rules(bands(threads)), 1)
})

test("a queue gets its order chip and its rules back", () => {
  const threads = [queued("waiting"), snoozed("parked"), done("finished")]
  assert.match(rail(threads), /data-rail-view-chip="order"/)
  assert.equal(rules(bands(threads)), 2)
})

test("the Console keeps its grouping chip with no queue, and loses only the order chip", () => {
  const chips = (queued: boolean) => renderToStaticMarkup(createElement(RailViewChips, { group: "status", queued }))
  assert.match(chips(false), /data-rail-view-chip="group"/)
  assert.doesNotMatch(chips(false), /data-rail-view-chip="order"/)
  assert.match(chips(true), /data-rail-view-chip="order"/)
})

test("the Questions row is off by default, and leaves the list as it was", () => {
  assert.equal(prefs.questionsRow, false)
  const html = rail([snoozed("parked")])
  assert.doesNotMatch(html, /data-questions-row/)
  assert.equal(rules(html), 0)
})

test("turned on, the Questions row heads the list, ruled off from whatever follows and from nothing", () => {
  prefs.questionsRow = true
  try {
    const html = rail([snoozed("parked")])
    assert.ok(html.indexOf("data-questions-row") < html.indexOf("Snoozed"))
    assert.equal(rules(html), 1)
    assert.equal(rules(rail([])), 0)
  } finally {
    prefs.questionsRow = false
  }
})
