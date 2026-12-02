import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { MemoryRouter } from "react-router"
import type { ProjectCard, ProjectRailCounts } from "@frizz/shared"
import { ProjectSquare, RailLink, railCountsLabel } from "./ProjectRail.tsx"
import { TooltipProvider } from "./Tooltip.tsx"

// THE RAIL'S BADGE IS THE ASKS, AND ONLY THE ASKS (2026-12-02): the threads that need the human, the
// number the phone's Projects list draws. It was the whole queue from 2026-10-11, and with 22 projects
// every square wore an accent badge and one project read 28 on the desktop and 10 on the phone. Rows that
// ask nothing and threads in flight are named in the tooltip; a project with neither draws no badge.
const project = { id: "p", slug: "p", name: "zod", path: "/tmp/zod", lastOpenedAt: "2026-10-11T00:00:00.000Z", stale: false, iconStatus: "none" } as ProjectCard

const render = (counts: ProjectRailCounts | undefined) =>
  renderToStaticMarkup(
    createElement(MemoryRouter, null,
      createElement(TooltipProvider, null,
        createElement(RailLink, { project, current: false, counts, index: 0, drag: null, onPointerDown: () => {}, onKeyDown: () => {} }))),
  )
const badge = (html: string) => html.match(/<span[^>]*data-rail-asks-count[^>]*>.*?<\/span><\/span>/)?.[0] ?? ""

test("the badge shows the asks and leaves the rest of the queue and running threads out of it", () => {
  const html = render({ queued: 9, running: 3, asks: 2 })
  assert.match(badge(html), /data-rail-asks-count="2"/)
  assert.match(badge(html), /data-rail-asks-count[^>]*><span[^>]*>2<\/span>/)
})

test("a project whose queue asks nothing, or that is only working, draws no badge", () => {
  assert.equal(badge(render({ queued: 5, running: 0, asks: 0 })), "")
  assert.equal(badge(render({ queued: 0, running: 3, asks: 0 })), "")
  assert.equal(badge(render(undefined)), "")
})

// The whole square, not just the badge: the spinner was a sibling of the number, so only the full
// markup shows that nothing is drawn for a running thread any more.
test("running threads change nothing the square draws", () => {
  const still = render({ queued: 12, running: 0, asks: 4 })
  for (const running of [1, 12]) assert.equal(render({ queued: 12, running, asks: 4 }), still)
})

test("the built-in Home project renders its tilde glyph instead of a monogram, unless given a custom icon", () => {
  const home = { ...project, id: "home-id", slug: "home", name: "Home", path: "/Users/test", builtin: "home" as const, iconStatus: "none" as const }
  const html = renderToStaticMarkup(createElement(ProjectSquare, { project: home, size: 64 }))
  assert.match(html, /data-home-project-icon/)
  assert.match(html, /<svg/)
  assert.doesNotMatch(html, /<img/)
  assert.doesNotMatch(html, />HO</)

  const custom = { ...home, iconStatus: "icon" as const, iconIsCustom: true, iconVersion: "abc123" }
  const customHtml = renderToStaticMarkup(createElement(ProjectSquare, { project: custom, size: 64 }))
  assert.doesNotMatch(customHtml, /data-home-project-icon/)
  assert.match(customHtml, /<img/)
})

// The asks are a subset of the queue, so the tooltip nests them in the queue's clause: `2 need you, 5 in
// the queue` beside each other read as seven threads (Pullfrog on colinhacks/frizz#174).
test("the tooltip nests the asks inside the queue they belong to", () => {
  assert.equal(railCountsLabel(5, 1, 2), "1 running, 5 in the queue (2 need you)")
  assert.equal(railCountsLabel(5, 0, 0), "5 in the queue")
  assert.equal(railCountsLabel(0, 3, 0), "3 running")
  assert.equal(railCountsLabel(0, 0, 0), "")
})
