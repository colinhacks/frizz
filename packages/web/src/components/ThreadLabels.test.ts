import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ThreadView } from "@frizz/shared"
import { fitLabelPillCount, LABEL_ROW, LabelDotStack, ThreadLabelPills } from "./ThreadLabels.tsx"
import { ThreadHeaderFacts } from "./ThreadHeaderFacts.tsx"

test("fitLabelPillCount fits every pill when room holds, and reserves +N space instead of slicing a pill", () => {
  assert.equal(fitLabelPillCount([40, 50, 60], 200, 4, 28), 3)
  assert.equal(fitLabelPillCount([40, 50, 60], 158, 4, 28), 3)
  // 40 + 4 + 50 + 4 + 28 = 126 <= 140, so 2 whole pills + "+1" fit cleanly
  assert.equal(fitLabelPillCount([40, 50, 60], 140, 4, 28), 2)
  // 40 + 4 + 28 = 72 <= 100, so 1 whole pill + "+2" fit cleanly
  assert.equal(fitLabelPillCount([40, 50, 60], 100, 4, 28), 1)
  // Too narrow for even pill 0 + "+3": collapse to "+3"
  assert.equal(fitLabelPillCount([80, 50, 60], 60, 4, 28), 0)
  // A single over-long pill stays visible so it truncates inside its pill rather than turning into "+1"
  assert.equal(fitLabelPillCount([240], 120, 4, 28), 1)
  assert.equal(fitLabelPillCount([], 200, 4, 28), 0)
})

test("LabelDotStack applies bareEndClass only when no +N overflow renders and sizes +N off dot", () => {
  const style = () => ({})
  const bare = renderToStaticMarkup(
    createElement(LabelDotStack, { names: ["a", "b"], labelStyle: style, dot: 8, bareEndClass: "mr-[1.75px]" }),
  )
  assert.match(bare, /mr-\[1\.75px\]/)
  assert.doesNotMatch(bare, />\+\d+</)

  const overflow8 = renderToStaticMarkup(
    createElement(LabelDotStack, { names: ["a", "b", "c", "d", "e", "f"], labelStyle: style, dot: 8, bareEndClass: "mr-[1.75px]" }),
  )
  assert.doesNotMatch(overflow8, /mr-\[1\.75px\]/)
  assert.match(overflow8, /text-\[11px\][^>]*>\+1</)

  const overflow9 = renderToStaticMarkup(
    createElement(LabelDotStack, { names: ["a", "b", "c", "d", "e", "f"], labelStyle: style, dot: 9, bareEndClass: "mr-[0.75px]" }),
  )
  assert.doesNotMatch(overflow9, /mr-\[0\.75px\]/)
  assert.match(overflow9, /text-\[12px\][^>]*>\+1</)
})

test("LABEL_ROW uses a whole-pixel line height so menu rows never snap to fractional heights", () => {
  assert.match(LABEL_ROW, /\bleading-5\b/)
})

test("ThreadHeaderFacts keeps LastActive non-shrinking beside ThreadLabelPills", () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(["settingsGet"], { threadLabels: true })
  const thread = {
    id: "labeled-header",
    kind: "session",
    title: "Labeled thread",
    status: "active",
    subAgents: [],
    labels: ["bug", "design"],
    lastAssistantAt: new Date(Date.now() - 20 * 60_000).toISOString(),
  } as unknown as ThreadView

  const html = renderToStaticMarkup(
    createElement(QueryClientProvider, { client: qc }, createElement(ThreadHeaderFacts, { thread })),
  )
  assert.match(html, /<time[^>]*class="[^"]*\bshrink-0\b/)
  assert.match(html, /data-thread-labels[^>]*translate-y-px/)
  assert.match(html, /data-label-pill="bug"/)
  assert.match(html, /data-label-pill="design"/)

  const barePills = renderToStaticMarkup(
    createElement(QueryClientProvider, { client: qc }, createElement(ThreadLabelPills, { thread })),
  )
  assert.match(barePills, /data-pill-probe/)
})
