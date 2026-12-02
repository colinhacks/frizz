import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { WorkingEmpty } from "./WorkingEmpty.tsx"

const render = (props: { emptiedHere?: boolean } = {}) => renderToStaticMarkup(createElement(WorkingEmpty, props))
const plays = (html: string) => html.includes("data-working-entrance")

// One module, one page: the first mount here is the first time the page shows the empty Working tab.
const landed = render()
const returned = render()
const emptied = render({ emptiedHere: true })

test("the entrance plays the first time the page shows the empty tab, and a return draws it settled", () => {
  assert.ok(plays(landed), "the page's first mount plays")
  assert.ok(!plays(returned), "a later mount is a return, not an arrival")
})

test("the entrance plays again when the last running thread leaves while the tab is open", () => {
  assert.ok(plays(emptied))
})


test("the demo is decoration: hidden from a screen reader, one row working, every row finished", () => {
  assert.ok(returned.match(/<div aria-hidden="true"[^>]*><div class="working-demo[^"]*">/), "the demo card is aria-hidden")
  assert.equal(returned.match(/data-working-demo-spinner/g)?.length, 1, "one row is working")
  assert.equal(returned.match(/class="[^"]*working-demo-check/g)?.length, 3, "and every row carries the check it settles on")
})
