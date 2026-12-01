import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { PinnedEmpty } from "./PinnedEmpty.tsx"

const html = renderToStaticMarkup(createElement(PinnedEmpty))

test("the empty Pinned tab says what is missing and how to fill it", () => {
  assert.match(html, />Nothing pinned</)
  assert.match(html, />\s*Hold a thread in any list to pin it here\.\s*</)
  // The line it replaced, which described a gesture without showing it.
  assert.doesNotMatch(html, /Nothing pinned\. Hold a thread to pin it\./)
})

test("the demo is decoration: hidden from a screen reader, which reads the words alone", () => {
  const demo = html.match(/<div aria-hidden="true" class="pinned-demo[^"]*">/)
  assert.ok(demo, "the demo card is aria-hidden")
  assert.equal(html.match(/data-pinned-demo-held/g)?.length, 1, "one row is held")
  assert.equal(html.match(/data-pinned-demo-pin/g)?.length, 1, "and it alone gets the pin")
  assert.equal(html.match(/data-pinned-demo-finger/g)?.length, 1)
})
