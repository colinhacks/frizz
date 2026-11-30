import assert from "node:assert/strict"
import test from "node:test"
import { PANE_HEADER_HEIGHT_CLASS } from "../lib/paneHeaderHeight.ts"
import { THREAD_HEADER_CLASS, THREAD_HEADER_CONTROLS_CLASS, THREAD_HEADER_TITLE_CLASS } from "../lib/threadHeaderLayout.ts"

// The thread header is the one pane header not drawn by ui/SheetHeader, so it is the one that can
// drift: it measured 52.75px beside the file viewer's 48 when it carried a minimum plus padding. One
// row wide it is the shared fixed height, bare of vertical padding; only the ≤640px wrap goes auto.
test("thread header is the fixed pane-header height, and only the two-row wrap may exceed it", () => {
  const wide = THREAD_HEADER_CLASS.split(/\s+/).filter((token) => !token.startsWith("max-header-row:"))
  assert.ok(wide.includes(PANE_HEADER_HEIGHT_CLASS), `wide tokens carry ${PANE_HEADER_HEIGHT_CLASS}: ${wide.join(" ")}`)
  assert.equal(wide.find((token) => /^(min-h-|py-|pt-|pb-)/.test(token)), undefined)
  assert.match(THREAD_HEADER_CLASS, /max-header-row:h-auto/)
  assert.match(THREAD_HEADER_CLASS, /max-header-row:min-h-12/)
})

test("drawer thread header reserves a separate, unbroken control row before the sheet becomes cramped", () => {
  assert.match(THREAD_HEADER_CLASS, /max-header-row:flex-wrap/)
  assert.match(THREAD_HEADER_CLASS, /max-header-row:gap-y-2/)
  assert.match(THREAD_HEADER_TITLE_CLASS, /min-w-0/)
  assert.match(THREAD_HEADER_TITLE_CLASS, /max-header-row:basis-full/)
  assert.match(THREAD_HEADER_CONTROLS_CLASS, /max-header-row:w-full/)
  assert.doesNotMatch(THREAD_HEADER_CLASS, /provider/i)
})

// The drawer's Close-X leads the title rather than closing the action strip, so the title group must
// lay it out on the title's own line — at ≤640px too, where the group wraps onto a row of its own.
test("the title group lays the drawer's leading close button out on the title's line", () => {
  assert.match(THREAD_HEADER_TITLE_CLASS, /(^|\s)flex(\s|$)/)
  assert.match(THREAD_HEADER_TITLE_CLASS, /(^|\s)items-center(\s|$)/)
})
