import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { MemoryRouter } from "react-router"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ProjectCard, ProjectRailCounts } from "@frizz/shared"
import { CONSOLE_SCOPE } from "../lib/phoneScope.ts"
import { MobileProjectRows } from "./MobileProjectRows.tsx"

const project = (slug: string): ProjectCard =>
  ({ id: slug, slug, name: slug, path: `/Users/me/code/${slug}`, lastOpenedAt: "2026-11-30T00:00:00.000Z", stale: false, iconStatus: "none" }) as ProjectCard

const render = (projects: ProjectCard[], counts: Record<string, ProjectRailCounts>) =>
  renderToStaticMarkup(
    createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(MemoryRouter, null,
        createElement(MobileProjectRows, { projects, home: "/Users/me", counts }))),
  )

// A ROW SAYS WHAT NEEDS YOU THERE, AND NOTHING ELSE (2026-11-30). A muted "N working" stood beside the asks
// on every row and on All projects; what is running in a project is no reason to go to it.
test("a row shows its asks, and never how many threads are working", () => {
  const counts = { zod: { queued: 3, running: 4, asks: 2 }, nub: { queued: 0, running: 5, asks: 0 } } as Record<string, ProjectRailCounts>
  const html = render([project("zod"), project("nub")], counts)
  assert.doesNotMatch(html, /working/)
  const zod = html.match(/<a[^>]*data-mobile-project-row="zod"[^>]*>.*?<\/a>/)?.[0] ?? ""
  assert.match(zod, /data-mobile-project-counts[^>]*><span[^>]*>2<\/span>/)
  // A project with nothing to answer draws no number at all, however busy it is.
  const nub = html.match(/<a[^>]*data-mobile-project-row="nub"[^>]*>.*?<\/a>/)?.[0] ?? ""
  assert.doesNotMatch(nub, /data-mobile-project-counts/)
  // All projects sums the asks alone.
  const all = html.match(/<a[^>]*data-mobile-console-row[^>]*>.*?<\/a>/)?.[0] ?? ""
  assert.match(all, /data-mobile-project-counts[^>]*><span[^>]*>2<\/span>/)
})

// THE CURRENT ROW WEARS ITS CHECK IN PLACE OF ITS BADGE (2026-12-01): that board's asks are in its own Queue.
test("the board in view's row draws its check and no badge; the other rows keep theirs", () => {
  const counts = { zod: { queued: 1, running: 0, asks: 1 }, nub: { queued: 2, running: 0, asks: 2 } } as Record<string, ProjectRailCounts>
  for (const current of ["zod", CONSOLE_SCOPE]) {
    const html = renderToStaticMarkup(
      createElement(QueryClientProvider, { client: new QueryClient() },
        createElement(MemoryRouter, null,
          createElement(MobileProjectRows, { projects: [project("zod"), project("nub")], home: "/Users/me", counts, current }))),
    )
    const row = (sel: string) => html.match(new RegExp(`<a[^>]*${sel}[^>]*>.*?</a>`))?.[0] ?? ""
    const own = current === "zod" ? row('data-mobile-project-row="zod"') : row("data-mobile-console-row")
    assert.match(own, /data-mobile-project-current/)
    assert.doesNotMatch(own, /data-mobile-project-counts/)
    assert.match(row('data-mobile-project-row="nub"'), /data-mobile-project-counts/)
    assert.doesNotMatch(row('data-mobile-project-row="nub"'), /data-mobile-project-current/)
  }
})
