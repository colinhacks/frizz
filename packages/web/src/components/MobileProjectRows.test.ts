import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { MemoryRouter } from "react-router"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ProjectCard } from "@frizz/shared"
import { SUPERVISOR_STATUS_KEY } from "../api/supervisorStatus.ts"
import { MobileProjectRows } from "./MobileProjectRows.tsx"

// THE PHONE'S LIST OFFERS "ADD A PROJECT", FIRST. It was desktop-only until 2026-11-30, while adding meant a
// native picker on the computer running Frizz (39db08a6); since the server answers a page on another machine
// with the typed-path dialog (5a58f118), the phone adds one the way the rail does. The row heads the list in
// the grid's order (Add, All projects, the projects), and both phone lists draw it, because both draw these
// rows: the Projects page on `/` and the board's Projects tab. The tap itself is driven on a real stack by
// phoneAddProject.e2e.test.ts.
const project = (slug: string): ProjectCard =>
  ({ id: slug, slug, name: slug, path: `/Users/me/code/${slug}`, lastOpenedAt: "2026-11-30T00:00:00.000Z", stale: false, iconStatus: "none" }) as ProjectCard

const render = (projects: ProjectCard[], status?: Record<string, unknown>) => {
  const client = new QueryClient()
  if (status) client.setQueryData(SUPERVISOR_STATUS_KEY, { protocol: 1, state: "ready", requestedAt: Date.now(), ...status })
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client },
      createElement(MemoryRouter, null,
        createElement(MobileProjectRows, { projects, home: "/Users/me", counts: undefined }))),
  )
}

test("the add row heads the list, before All projects and every project", () => {
  const html = render([project("zod"), project("nub")])
  const add = html.indexOf("data-mobile-add-project")
  assert.ok(add >= 0, "the row is drawn")
  assert.ok(add < html.indexOf("data-mobile-console-row"), "before All projects")
  assert.ok(add < html.indexOf('data-mobile-project-row="zod"'), "before the first project")
  const row = html.match(/<button[^>]*data-mobile-add-project[^>]*>.*?<\/button>/)?.[0] ?? ""
  assert.match(row, />Add a project</)
  // The rows' own shape: the 62px row, its 18px inset, and the 34px square where a project's sits.
  assert.match(row, /min-h-\[62px\]/)
  assert.match(row, /px-\[18px\]/)
  assert.match(row, /width:34px;height:34px/)
  assert.match(row, /border-dotted/)
  assert.doesNotMatch(row, /disabled=""/)
})

test("an empty machine still gets the add row, alone", () => {
  const html = render([])
  assert.match(html, /data-mobile-add-project/)
  assert.doesNotMatch(html, /data-mobile-console-row|data-mobile-project-row=/)
})

test("a read-and-answer session draws no add row: the server refuses it projectPick and projectAdd", () => {
  const html = render([project("zod")], { remoteAccess: "read-and-answer", remoteHost: "colin's Mac" })
  assert.doesNotMatch(html, /data-mobile-add-project/)
  assert.match(html, /data-mobile-project-row="zod"/)
  // Control: the same list under full control draws it, so the absence above is the access and not the render.
  assert.match(render([project("zod")], { remoteAccess: "full" }), /data-mobile-add-project/)
})
