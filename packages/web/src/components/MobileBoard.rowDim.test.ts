import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ThreadView } from "@frizz/shared"
import { MobileThreadRow } from "./MobileBoard.tsx"
import { ThreadRow } from "./Sidebar.tsx"
import { TooltipProvider } from "./Tooltip.tsx"
import type { PhoneList } from "../lib/phoneLists.ts"

// A ROW IS GRAYED BY ONE RULE ON EVERY SURFACE (groups.ts rowDimmed): snoozed or done, wherever it rows.
// The phone decided it for itself off the mark alone until 2026-12-21, so a done thread left pinned stood
// at full weight on the Pinned shelf atop the Queue tab, indistinguishable from the queued handoffs below
// it, while the desktop rail grayed the same thread. Each case renders BOTH rows and asks both for the dim.
// The dim is two halves, the row's opacity and the title's ink, and both are asked for: the light theme holds
// the opacity at .95, so a row dimmed by opacity alone looks untouched there.
const base = {
  id: "thread", kind: "session", backend: "claude", title: "A thread", status: "active", state: "open",
  runtime: "turn-idle", needsYou: true, subAgents: [],
} as unknown as ThreadView
const PINNED = { pinnedAt: "2026-12-01T10:00:00.000Z" } as Partial<ThreadView>
const DONE = { state: "archived", archived: true, needsYou: false } as Partial<ThreadView>
const SNOOZED = { needsYou: false, snooze: { kind: "until", until: "2099-01-01T00:00:00.000Z" } } as Partial<ThreadView>

function wrap(node: ReturnType<typeof createElement>): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(TooltipProvider, null, node)))
}

function phoneDimmed(t: ThreadView, list: PhoneList): boolean {
  const html = wrap(createElement(MobileThreadRow, { t, list, openSwipe: false, setOpenSwipe: () => {}, openActions: () => {} }))
  assert.match(html, /data-mobile-thread-row="thread"/, "the row renders")
  const row = html.startsWith('<div class="mobile-row-dim"')
  assert.equal(grayTitle(html, "data-mobile-row-title"), row, "the title's ink and the row's opacity agree")
  return row
}

/** Whether the title carries the dimmed ink. `at` is something only the title's own tag holds. */
function grayTitle(html: string, at: string): boolean {
  const i = html.indexOf(at)
  assert.notEqual(i, -1, "the row renders its title")
  const start = html.lastIndexOf("<span", i)
  return html.slice(start, html.indexOf(">", start)).includes("text-fg/75")
}

function railDimmed(t: ThreadView): boolean {
  const html = wrap(createElement(ThreadRow, { t }))
  const at = html.indexOf("data-sidebar-item=")
  assert.notEqual(at, -1, "the row renders")
  const start = html.indexOf('class="', at) + 'class="'.length
  const row = html.slice(start, html.indexOf('"', start)).split(" ").includes("sidebar-row-dim")
  assert.equal(grayTitle(html, "text-[13px]"), row, "the title's ink and the row's opacity agree")
  return row
}

const cases: { name: string; over: Partial<ThreadView>; list: PhoneList; dimmed: boolean }[] = [
  { name: "a queued handoff", over: {}, list: "queue", dimmed: false },
  { name: "a pinned thread at rest", over: PINNED, list: "pinned", dimmed: false },
  { name: "a pinned DONE thread on the shelf", over: { ...DONE, ...PINNED }, list: "pinned", dimmed: true },
  { name: "a done thread in Done", over: DONE, list: "done", dimmed: true },
  { name: "a running-yet-archived thread", over: { ...DONE, runtime: "running" }, list: "running", dimmed: false },
  { name: "a snoozed thread", over: SNOOZED, list: "snoozed", dimmed: true },
  { name: "a pinned snoozed thread on the shelf", over: { ...SNOOZED, ...PINNED }, list: "pinned", dimmed: true },
]
for (const { name, over, list, dimmed } of cases) {
  test(`${name}: ${dimmed ? "grayed" : "full weight"} on the phone and the rail alike`, () => {
    const t = { ...base, ...over } as ThreadView
    assert.equal(phoneDimmed(t, list), dimmed, "phone")
    assert.equal(railDimmed(t), dimmed, "rail")
  })
}
