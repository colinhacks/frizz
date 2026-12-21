import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ThreadView } from "@frizz/shared"
import { ThreadRow } from "./Sidebar.tsx"
import { TooltipProvider } from "./Tooltip.tsx"

const base = {
  id: "labeled-thread",
  kind: "session",
  backend: "claude",
  title: "Prepare v1.0 release notes",
  status: "active",
  runtime: "turn-idle",
  needsYou: true,
  subAgents: [],
  lastAssistantAt: new Date(Date.now() - 25 * 60_000).toISOString(),
} as unknown as ThreadView

function renderRow(extra: Partial<ThreadView>, { labelsEnabled = true, restedAge = true } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(["settingsGet"], { threadLabels: labelsEnabled })
  const t = { ...base, ...extra } as ThreadView
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(TooltipProvider, null, createElement(ThreadRow, { t, restedAge })),
    ),
  )
}

test("a labeled thread renders right-edge dots when labels are enabled and yields on hover beside RestedAge", () => {
  const html = renderRow({ labels: ["bug", "release"] })
  assert.match(html, /data-rail-label-dots/)
  assert.match(html, /data-rail-label-dots[^>]*group-hover:opacity-0/)
  assert.ok(html.indexOf("data-rail-label-dots") < html.indexOf("data-rail-rested-age"), "dots sit left of RestedAge")
  assert.equal((html.match(/class="label-dot/g) ?? []).length, 2)
})

test("rail label dots cap at 4 dots with a +N overflow count and stay hidden when labels are disabled", () => {
  const overflow = renderRow({ labels: ["a", "b", "c", "d", "e", "f"] })
  assert.equal((overflow.match(/class="label-dot/g) ?? []).length, 4)
  assert.match(overflow, />\+2</)

  const disabled = renderRow({ labels: ["bug", "release"] }, { labelsEnabled: false })
  assert.doesNotMatch(disabled, /data-rail-label-dots/)
})

test("a foreign row keeps its rail dots visible on hover when no hover strip exists", () => {
  const foreign = renderRow({ foreign: true, labels: ["bug"] })
  assert.match(foreign, /data-rail-label-dots/)
  assert.doesNotMatch(foreign, /data-rail-label-dots[^>]*group-hover:opacity-0/)
})

test("ThreadRow renders without a QueryClientProvider by omitting rail label dots cleanly", () => {
  const html = renderToStaticMarkup(
    createElement(TooltipProvider, null, createElement(ThreadRow, { t: { ...base, labels: ["bug"] } as ThreadView })),
  )
  assert.doesNotMatch(html, /data-rail-label-dots/)
})
