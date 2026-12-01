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

// THE BROWSER OPENS IN THE LIST, NOT OVER IT (2026-12-01). The row is a disclosure: it says whether the browser
// under it is open, and the same row closes it again, so there is no Cancel beside it. Driven on a real stack
// by phoneAddProject.e2e.test.ts; here, the closed state every list starts in.
test("the add row is a disclosure, closed, with the projects under it", () => {
  const html = render([project("zod"), project("nub")])
  const row = html.match(/<button[^>]*data-mobile-add-project[^>]*>/)?.[0] ?? ""
  assert.match(row, /aria-expanded="false"/)
  assert.doesNotMatch(html, />Cancel</)
  assert.match(html, /data-mobile-list-pane="projects"/)
  assert.doesNotMatch(html, /data-mobile-list-pane="browser"|data-inline-folder-browser/)
})

// A LONG-PRESS NEVER RAISES THE BROWSER'S OWN MENU. A project's row opens its sheet; All projects has no actions,
// and was the one row that answered a long-press with "Open in new tab" and the link preview.
test("no row in the list offers the browser's long-press menu", () => {
  const html = render([project("zod"), project("nub")])
  const list = html.match(/<ul[^>]*>/)?.[0] ?? ""
  assert.match(list, /select-none/)
  assert.match(list, /\[-webkit-touch-callout:none\]/)
  const console = html.match(/<a[^>]*data-mobile-console-row[^>]*>/)?.[0] ?? ""
  assert.match(console, /\[-webkit-touch-callout:none\]/, "All projects draws no callout of its own")
})

// HOME ALONE IS A NEW MACHINE'S LIST (the server registers it at boot, and it cannot be deleted), so that list
// says what Home is and what adding gets. A second project, or a session that cannot add, says nothing.
test("a list of Home alone says what Home is for, and goes quiet once there is more", () => {
  const home = { ...project("home"), name: "Home", path: "/Users/me", builtin: "home" } as ProjectCard
  assert.match(render([home]), /data-mobile-home-only/)
  assert.match(render([home]), /npx frizz/)
  assert.doesNotMatch(render([home, project("zod")]), /data-mobile-home-only/)
  assert.doesNotMatch(render([home], { remoteAccess: "read-and-answer", remoteHost: "colin's Mac" }), /data-mobile-home-only/)
})
