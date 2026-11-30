import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { MemoryRouter } from "react-router"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { store } from "../store.ts"
import { windowLabel, windowTitle } from "../lib/windowTitle.ts"
import { MobileBoard } from "./MobileBoard.tsx"
import { TooltipProvider } from "./Tooltip.tsx"

// THE CONSOLE IS NAMED FROM ITS FIRST PAINT. Its merged board is held back until every project's first board
// arrives (api/consoleFeed.ts), and the phone header and the tab title read their name off it until
// colinhacks/frizz#117, so a reload of /console read "Frizz" until the slowest project answered. Both render
// here with no board at all, which is the Console before its feed publishes.

function header(path: string): string {
  const realLocation = globalThis.location
  Object.defineProperty(globalThis, "location", { configurable: true, value: { pathname: path, search: "", hash: "", origin: "http://localhost" } })
  store.board = null
  try {
    const html = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        { initialEntries: [path] },
        createElement(
          QueryClientProvider,
          { client: new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } }) },
          createElement(TooltipProvider, null, createElement(MobileBoard)),
        ),
      ),
    )
    const title = html.match(/data-mobile-board-title[^>]*>([^<]*)</)
    assert.ok(title, "the header draws its title")
    return title[1]
  } finally {
    Object.defineProperty(globalThis, "location", { configurable: true, value: realLocation })
  }
}

test("the phone header names the Console before its merged board is published", () => {
  assert.equal(header("/console"), "All projects")
  // The control: a project's board names itself from the server, so with no board yet it reads "Frizz".
  assert.equal(header("/project/demo"), "Frizz")
})

test("the tab title names the Console before its merged board is published", () => {
  assert.equal(windowTitle(windowLabel(null, true), false), "All projects — Frizz")
  assert.equal(windowTitle(windowLabel(null, true), true), "All projects")
  assert.equal(windowTitle(windowLabel(null, false), false), "Frizz")
  assert.equal(windowTitle(windowLabel({ projectLabel: "acme/app", projectName: "app" }, false), false), "acme/app — Frizz")
})
