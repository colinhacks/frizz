import assert from "node:assert/strict"
import test from "node:test"
import { Virtualizer } from "@tanstack/react-virtual"

// ChatView's shouldAdjustScrollPositionOnItemSizeChange restates virtual-core's default rule, and the
// library's keep-at-end check, from members its types do not expose. A version that renames or drops one
// would make that predicate read `undefined` and quietly stop compensating rows above the reader, so the
// members are pinned here against the installed library.
test("the virtualizer still has the private members the transcript's size-change rule reads", () => {
  const virtualizer = new Virtualizer<HTMLElement, HTMLElement>({
    count: 3,
    getScrollElement: () => null,
    estimateSize: () => 100,
    scrollToFn: () => {},
    observeElementRect: () => {},
    observeElementOffset: () => {},
  })
  const library = virtualizer as unknown as Record<string, unknown>
  assert.equal(typeof library.getScrollOffset, "function")
  assert.equal(typeof library.getVirtualDistanceFromEnd, "function")
  assert.equal(typeof library.scrollAdjustments, "number")
  assert.ok("scrollState" in library, "scrollState")
  assert.ok(virtualizer.itemSizeCache instanceof Map)
  assert.equal(typeof virtualizer.options.scrollEndThreshold, "number")
})
