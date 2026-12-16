import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { ThreadView } from "@frizz/shared"
import { ThreadRow } from "./Sidebar.tsx"
import { TooltipProvider } from "./Tooltip.tsx"

const thread = {
  id: "reading-position",
  kind: "session",
  title: "A currently visible queue card",
  backend: "codex",
  runtime: "turn-idle",
  status: "needs-human",
  needsYou: true,
  subAgents: [],
} as unknown as ThreadView

function row(active: boolean) {
  return renderToStaticMarkup(
    createElement(TooltipProvider, null, createElement(ThreadRow, { t: thread, active })),
  )
}

test("the scroll marker is a full-row-height vertical rule in a dedicated rail", () => {
  const html = row(true)
  const railStart = html.indexOf("data-sidebar-marker-rail")
  const markerStart = html.indexOf("data-sidebar-scroll-marker")
  const buttonStart = html.indexOf("<button")

  assert.ok(railStart >= 0, "every thread row reserves a marker rail")
  assert.ok(markerStart > railStart, "the active rule renders inside that rail")
  assert.ok(buttonStart > markerStart, "the row content follows the marker rail")
  assert.match(html, /w-5/, "the rail reserves a 20px gutter")
  assert.match(html, /data-sidebar-scroll-marker="true" class="[^"]*absolute inset-y-0 left-0[^"]*w-\[2px\] bg-accent\/35[^"]*group-has-\[\[data-arrow-nav\]:focus-visible\]:w-\[2\.5px\] group-has-\[\[data-arrow-nav\]:focus-visible\]:bg-accent/, "the rule is vertical, dimmed at rest and full accent at 2.5px on keyboard focus")
  assert.doesNotMatch(html, /after:inset-ring/, "keyboard focus uses neutral fill + bright bar with no competing border")
  assert.match(html, /after:rounded-r-md after:opacity-100/, "the open row's wash is square on the left, where the rule is its edge")
  assert.doesNotMatch(html, /after:rounded-md/, "the open row's wash is not rounded on the left")
  assert.doesNotMatch(html, /h-\[2px\] w-3/, "the obsolete horizontal bar cannot return")
  assert.match(html, /pl-5 pr-1\.5/, "the icon and text begin after the reserved rail")
})

test("inactive sidebar rows reserve the same rail without rendering a false current-position bar", () => {
  const html = row(false)
  assert.match(html, /data-sidebar-marker-rail/)
  assert.doesNotMatch(html, /data-sidebar-scroll-marker/)
  assert.match(html, /after:rounded-md after:opacity-0/, "a row with no edge to draw keeps its rounded hover wash")
})
