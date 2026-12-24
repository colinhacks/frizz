import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ThreadView } from "@frizz/shared"
import { TooltipProvider } from "./Tooltip.tsx"

// CHILD THREADS ON THE RAIL, over the REAL <Sidebar/>: a child is no row of its own (shared
// isChildThread), and is drawn as an indented child row under its parent, after the parent's
// sub-agents (SubAgentRows → ChildThreadRows) — but only while it has something going on of its own
// (lib/childThreads railChildThread). A child resting on a handoff to its parent drops off the rail. A
// child held on the human stays there too (2026-12-19): its row wears the "?" or the "!" (ChildAttentionMark), and its
// parent is what the queue rows for it (ThreadView.queuedByChild).

const base = {
  kind: "session",
  state: "open",
  backend: "claude",
  status: "active",
  runtime: "turn-idle",
  needsYou: false,
  subAgents: [],
  bgShells: [],
  watches: [],
  questions: [],
  dependsOn: [],
  spawnedAt: "2026-11-04T10:00:00.000Z",
} as unknown as ThreadView

async function rail(threads: ThreadView[]): Promise<string> {
  const [{ MemoryRouter }, { Sidebar }, { store }] = await Promise.all([import("react-router"), import("./Sidebar.tsx"), import("../store.ts")])
  store.board = { projectDir: "/fixture", threads } as unknown as typeof store.board
  // The parents here spin, so they row in the Running band, which opens by default.
  try {
    return renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
        createElement(TooltipProvider, null, createElement(MemoryRouter, null, createElement(Sidebar))),
      ),
    )
  } finally {
    store.board = null
  }
}

const parent = { ...base, id: "ship-the-port", title: "Ship the port", runtime: "running" } as ThreadView
const working = { ...base, id: "fix-ci", title: "Fix the CI matrix", parentSlug: "ship-the-port", runtime: "running" } as ThreadView
const handedOff = { ...base, id: "write-docs", title: "Write the docs", parentSlug: "ship-the-port", handoffToParent: true } as ThreadView

test("a child is drawn under its parent and nowhere else on the rail", async () => {
  const html = await rail([parent, working, handedOff])
  assert.match(html, /data-sidebar-item="ship-the-port"/)
  assert.doesNotMatch(html, /data-sidebar-item="fix-ci"/, "no row of its own")
  assert.doesNotMatch(html, /data-sidebar-item="write-docs"/, "no row of its own")
  const under = html.slice(html.indexOf('data-sidebar-item="ship-the-port"'))
  assert.match(under, /aria-label="Open child thread: Fix the CI matrix"/)
  assert.doesNotMatch(html, /Write the docs/, "a child resting on its handoff is not drawn on the rail at all")
  // Marked as the parent's own row, so the parent's drawer stacks the child rather than dismissing.
  assert.match(under, /data-subagent-parent="ship-the-port"/)
  // The Running band counts the parent alone.
  assert.match(html, /Running[\s\S]*?>1</)
})

test("a child held on the human stays under its parent, wearing its mark, and rows nowhere else", async () => {
  const gated = { ...base, id: "approve-push", title: "Approve the push", parentSlug: "ship-the-port", runtime: "perm-prompt", needsYou: true } as ThreadView
  const blocked = { ...base, id: "port-docs", title: "Port the docs", parentSlug: "ship-the-port", needsYou: true, networkBlock: { backend: "claude", cause: "blocked", at: "2026-11-04T10:00:00.000Z", autoResume: true } } as unknown as ThreadView
  const queuedParent = { ...parent, runtime: "turn-idle", needsYou: true, queuedByChild: true } as ThreadView
  const html = await rail([queuedParent, gated, blocked, working])
  assert.doesNotMatch(html, /data-sidebar-item="approve-push"/, "no row of its own")
  assert.doesNotMatch(html, /data-sidebar-item="port-docs"/, "no row of its own")
  assert.match(html, /data-sidebar-item="ship-the-port"/)
  const under = html.slice(html.indexOf('data-sidebar-item="ship-the-port"'))
  const row = (label: string) => {
    const at = under.indexOf(`aria-label="Open child thread: ${label}"`)
    assert.ok(at >= 0, `${label} is drawn under its parent`)
    // The row's wrapper opens on the closest data-subagent-parent before its label.
    return under.slice(under.lastIndexOf("data-subagent-parent", at), under.indexOf("</a>", at))
  }
  assert.match(row("Approve the push"), /data-child-attention="asking"/, "a permission prompt asks")
  assert.match(row("Port the docs"), /data-child-attention="blocked"/, "a network block stopped it")
  assert.doesNotMatch(row("Fix the CI matrix"), /data-child-attention/, "a working child does not")
})

test("a resting child stays under its parent only while it crashed or waits on something of its own", async () => {
  const crashed = { ...base, id: "port-tests", title: "Port the tests", parentSlug: "ship-the-port", runtime: "exited", crashed: true } as ThreadView
  const parked = { ...base, id: "land-pr", title: "Land the PR", parentSlug: "ship-the-port", waitStatus: "watching" } as ThreadView
  const html = await rail([parent, handedOff, crashed, parked])
  const under = html.slice(html.indexOf('data-sidebar-item="ship-the-port"'))
  assert.match(under, /aria-label="Open child thread: Port the tests"/)
  assert.match(under, /aria-label="Open child thread: Land the PR"/)
  assert.match(under, />waiting</, "a child parked on its own wait says so")
  assert.doesNotMatch(html, /Write the docs/)
})

test("a parent whose only children rest on their handoffs draws no child rows", async () => {
  const resting = { ...parent, runtime: "turn-idle" } as ThreadView
  const html = await rail([resting, handedOff, { ...handedOff, id: "write-tests", title: "Write the tests" } as ThreadView])
  assert.match(html, /data-sidebar-item="ship-the-port"/)
  assert.doesNotMatch(html, /Open child thread/)
})
