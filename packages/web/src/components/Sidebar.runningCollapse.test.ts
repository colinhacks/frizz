import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { MemoryRouter } from "react-router"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { BoardSnapshot, ThreadView } from "@frizz/shared"
import { store } from "../store.ts"
import { resetBandFolds, setBandFolded } from "../lib/sidebarBands.ts"
import { Sidebar } from "./Sidebar.tsx"
import { TooltipProvider } from "./Tooltip.tsx"

// THE RUNNING BAND FOLDS (maintainer 2026-11-11), and OPENS by
// default (2026-11-14). Folded, its header still counts the spinning
// threads, so the glance survives. The Queue and Pinned bands above it fold the same way since 2026-12-17,
// and open by default. Which bands are folded is remembered per project (lib/sidebarBands.ts).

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
    spawnedAt: "2026-11-11T09:00:00.000Z",
    lastAssistantAt: "2026-11-11T10:00:00.000Z",
    ...over,
  }) as unknown as ThreadView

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
  return html.slice(html.indexOf("data-sidebar-rail"))
}

const board = [thread("waiting", { needsYou: true }), thread("busy-one", { runtime: "running" }), thread("busy-two", { runtime: "running" })]

test("the Queue and Running bands start open, each under a fold toggle", () => {
  const html = rail(board)
  assert.match(html, /<button[^>]*aria-expanded="true"[^>]*data-band-header="queue"/)
  assert.match(html, /data-sidebar-item="waiting"/)
  assert.match(html, /<button[^>]*aria-expanded="true"[^>]*data-band-header="running"/)
  assert.match(html, /data-sidebar-item="busy-one"/)
  assert.match(html, /data-sidebar-item="busy-two"/)
})

test("folded, the Queue keeps its count and drops its rows, and Running below it stays open", (t) => {
  setBandFolded("queue", true)
  t.after(() => resetBandFolds())
  const html = rail(board)
  assert.match(html, /<button[^>]*aria-expanded="false"[^>]*data-band-header="queue"[^>]*>(?:(?!<\/button>)[\s\S])*>1<\/span><\/button>/)
  assert.doesNotMatch(html, /data-sidebar-item="waiting"/)
  assert.match(html, /data-sidebar-item="busy-one"/)
})

const PIN = "2026-11-11T08:00:00.000Z"
const pinnedAsk = thread("pinned-ask", { needsYou: true, pendingQuestion: true, pinnedAt: PIN })
const pinnedPark = thread("pinned-park", { waitStatus: "watching", pinnedAt: PIN })

test("folded, the Pinned band drops its rows and wears the queue dot while it hides a pinned ask", (t) => {
  setBandFolded("pinned", true)
  t.after(() => resetBandFolds())
  const header = (html: string) => html.slice(html.indexOf('data-band-header="pinned"'), html.indexOf("</button>", html.indexOf('data-band-header="pinned"')))
  const withAsk = rail([...board, pinnedAsk, pinnedPark])
  assert.match(withAsk, /<button[^>]*aria-expanded="false"[^>]*data-band-header="pinned"/)
  assert.doesNotMatch(withAsk, /data-sidebar-item="pinned-ask"|data-sidebar-item="pinned-park"/)
  assert.match(header(withAsk), /data-band-queue-dot/)
  // Nothing queued on the shelf: no dot.
  assert.doesNotMatch(header(rail([...board, pinnedPark])), /data-band-queue-dot/)
  // The ask has its own Queue row (Settings › Queue › Include pinned threads): the Queue lists it, so no dot.
  const optedIn = rail([...board, { ...pinnedAsk, queuePinnedThreads: true } as ThreadView, pinnedPark])
  assert.doesNotMatch(header(optedIn), /data-band-queue-dot/)
  assert.match(optedIn, /data-sidebar-item="pinned-ask"/, "its Queue row")
})

test("folded, the Running band keeps its count and drops its rows", (t) => {
  setBandFolded("running", true)
  t.after(() => resetBandFolds())
  const html = rail(board)
  assert.match(html, /<button[^>]*>(?:(?!<\/button>)[\s\S])*Running(?:(?!<\/button>)[\s\S])*>2<\/span><\/button>/)
  assert.doesNotMatch(html, /data-sidebar-item="busy-one"/)
  assert.doesNotMatch(html, /data-sidebar-item="busy-two"/)
  assert.match(html, /data-sidebar-item="waiting"/)
})
