import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { SwipeRow } from "./MobileBoard.tsx"

// A row's two swipe actions sit BEHIND its content until a swipe opens it. They were hidden from
// assistive tech with `aria-hidden` and still focusable: two Tab stops per row on buttons nobody could
// see, and a screen reader landing on a control it had been told was not there.
const row = (open: boolean) =>
  renderToStaticMarkup(
    createElement(SwipeRow, { open, onOpenChange() {}, onSnooze: async () => false, onDone: async () => false, children: "a thread" }),
  )
/** The opening tag of the element that holds the two action buttons. */
const actionsTag = (html: string) => /<div[^>]*>(?=<button[^>]*data-mobile-swipe-snooze)/.exec(html)?.[0] ?? ""

test("a closed row's swipe actions are inert, so neither a Tab nor a screen reader reaches them", () => {
  const tag = actionsTag(row(false))
  assert.match(tag, /\sinert=""/)
  assert.doesNotMatch(tag, /aria-hidden/, "aria-hidden over a focusable button is the defect, not the fix")
})

test("an open row's actions are reachable and start at the first snooze preset", () => {
  const html = row(true)
  const tag = actionsTag(html)
  assert.notEqual(tag, "", "the actions are drawn")
  assert.doesNotMatch(tag, /inert|aria-hidden/)
  assert.match(html, /data-mobile-swipe-snooze-preset="1h"/)
  assert.match(html, /data-mobile-swipe-step="0"/)
  assert.match(html, /data-mobile-swipe-meter/)
  assert.match(html, /data-mobile-swipe-done/)
})

// The content covers the actions with the page's fill, and that fill drew a solid band across the empty
// queue's aurora as it faded under the first ask. A row at rest has neither the fill nor the actions.
test("a shut row has no fill and draws no actions, so whatever is under the list shows through it", () => {
  const contentTag = (html: string) => /<div class="relative [^"]*"[^>]*style="transform:[^"]*"[^>]*>/.exec(html)?.[0] ?? ""
  const shut = row(false)
  assert.match(actionsTag(shut), /visibility:hidden/)
  assert.notEqual(contentTag(shut), "", "the content layer is drawn")
  assert.doesNotMatch(contentTag(shut), /bg-bg/)
  assert.match(contentTag(row(true)), /bg-bg/, "an open row covers its actions")
})
