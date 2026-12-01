import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { PinnedEmpty } from "./PinnedEmpty.tsx"

const render = (props: { emptiedHere?: boolean } = {}) => renderToStaticMarkup(createElement(PinnedEmpty, props))
const plays = (html: string) => html.includes("data-pinned-entrance")

// One module, one page: the first mount here is the first time the page shows the empty shelf.
const landed = render()
const returned = render()
const emptied = render({ emptiedHere: true })

test("the entrance plays the first time the page shows the empty shelf, and a return draws it settled", () => {
  assert.ok(plays(landed), "the page's first mount plays")
  assert.ok(!plays(returned), "a later mount is a return, not an arrival")
})

test("the entrance plays again when the shelf empties while the tab is open", () => {
  assert.ok(plays(emptied))
})

test("the empty Pinned tab says what is missing and how to fill it", () => {
  assert.match(returned, />Nothing pinned</)
  assert.match(returned, />\s*Hold a thread in any list to pin it here\.\s*</)
  // The line it replaced, which described a gesture without showing it.
  assert.doesNotMatch(returned, /Nothing pinned\. Hold a thread to pin it\./)
})

test("the demo is decoration: hidden from a screen reader, which reads the words alone", () => {
  assert.ok(returned.match(/<div aria-hidden="true" class="pinned-demo[^"]*">/), "the demo card is aria-hidden")
  assert.equal(returned.match(/data-pinned-demo-held/g)?.length, 1, "one row is held")
  assert.equal(returned.match(/data-pinned-demo-pin/g)?.length, 1, "and it alone gets the pin")
  assert.equal(returned.match(/data-pinned-demo-finger/g)?.length, 1)
})
