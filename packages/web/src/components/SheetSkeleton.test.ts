import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement, type ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { ChangelogNav } from "../lib/changelogNav.ts"
import { ChangelogSkeleton, DocumentSkeleton, PdfSkeleton, ReleaseListSkeleton, ReleasePageSkeleton, SourceSkeleton } from "./SheetSkeleton.tsx"

// A sheet that is still reading draws the shape of what it will show, never the Frizz mark, and a screen
// reader hears the one wait it is in.

const statuses = (html: string) => [...html.matchAll(/role="status" aria-label="([^"]*)"/g)].map((match) => match[1])

const nav = (release: string | null): ChangelogNav => ({ release, product: "server", setProduct() {}, open() {}, back() {} })

test("each sheet's placeholder is one status named by its wait, drawn in bones rather than the mark", () => {
  const cases: [name: string, element: ReactElement, label: string][] = [
    ["document", createElement(DocumentSkeleton, { label: "Loading document" }), "Loading document"],
    ["source", createElement(SourceSkeleton, { label: "Loading file" }), "Loading file"],
    ["pdf", createElement(PdfSkeleton, { label: "Loading file" }), "Loading file"],
    ["release list", createElement(ReleaseListSkeleton), "Loading changelog"],
    ["release page", createElement(ReleasePageSkeleton), "Loading changelog"],
  ]
  for (const [name, element, label] of cases) {
    const html = renderToStaticMarkup(element)
    assert.deepEqual(statuses(html), [label], `${name}: one status, named by its wait`)
    assert.doesNotMatch(html, /<svg\b/, `${name}: no mark`)
    assert.match(html, /class="skeleton-bone\b/, `${name}: drawn in bones`)
  }
})

test("a document's placeholder is real headings and paragraphs under .md-body, so the document's own rules set it", () => {
  // Hidden whole: a heading with nothing in it would be read out as one.
  const bodyOf = (html: string) => html.slice(html.indexOf('<div aria-hidden="true" class="md-body">'))
  const document = bodyOf(renderToStaticMarkup(createElement(DocumentSkeleton, { label: "Loading document" })))
  assert.match(document, /^<div aria-hidden="true" class="md-body"><h1>/, "a document opens on its title, inside .md-body")
  assert.match(document, /<h2>/)
  assert.match(document, /<p>/)
  // A release's notes open on their summary and run on in h3 sections of bullets, as the page sets them.
  const release = bodyOf(renderToStaticMarkup(createElement(ReleasePageSkeleton)))
  assert.match(release, /^<div aria-hidden="true" class="md-body"><p>/, "a release opens on its summary, inside .md-body")
  assert.match(release, /<h3>/)
  assert.match(release, /<ul style="list-style:none"><li>/, "its lists keep their indent and draw no bullets")
})

test("the changelog's fallback draws the real package switch over the list's placeholder, or a release's page", () => {
  const list = renderToStaticMarkup(createElement(ChangelogSkeleton, { nav: nav(null) }))
  assert.match(list, /role="radiogroup" aria-label="Package"/, "the switch is drawn for real")
  assert.match(list, /<div inert="">[^]*role="radiogroup"/, "but inert, so the hand-over to the view drops no focus")
  assert.match(list, />Frizz</)
  assert.match(list, />npx frizz</)
  assert.deepEqual(statuses(list), ["Loading changelog"])
  assert.match(list, /data-release-list-skeleton/)

  const page = renderToStaticMarkup(createElement(ChangelogSkeleton, { nav: nav("server@0.15.69") }))
  assert.doesNotMatch(page, /radiogroup/, "a release's page has no package switch")
  assert.match(page, /data-release-skeleton/)
  assert.deepEqual(statuses(page), ["Loading changelog"])
})
