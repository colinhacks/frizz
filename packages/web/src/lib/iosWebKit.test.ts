import { test } from "node:test"
import assert from "node:assert/strict"
import { Virtualizer } from "@tanstack/react-virtual"
import { applyHeldCorrectionsUnlessReaderScrolls } from "./iosWebKit.ts"

// The hook reaches into members virtual-core keeps private, so it is driven against the real class: a release
// that renames `_iosDeferredAdjustment` or `_scrollToOffset` fails here instead of quietly bringing back the
// 150ms jump on an iPhone.
function virtualizer() {
  const writes: Array<number | undefined> = []
  const instance = new Virtualizer<HTMLElement, HTMLElement>({
    count: 10,
    getScrollElement: () => null,
    estimateSize: () => 100,
    scrollToFn: (_offset, { adjustments }) => { writes.push(adjustments) },
    observeElementRect: () => undefined,
    observeElementOffset: () => undefined,
  })
  const library = instance as unknown as { _iosDeferredAdjustment: number; _scrollToOffset: unknown; getMaxScrollOffset: unknown; getVirtualDistanceFromEnd: () => number }
  return { instance, library, writes }
}

test("virtual-core still keeps the members the hook relies on", () => {
  const { library } = virtualizer()
  assert.equal(library._iosDeferredAdjustment, 0)
  assert.equal(typeof library._scrollToOffset, "function")
  assert.equal(typeof library.getMaxScrollOffset, "function")
  assert.equal(typeof library.getVirtualDistanceFromEnd, "function")
})

test("a correction held back while nothing but the page scrolls is written at once", () => {
  const { library, writes } = virtualizer()
  applyHeldCorrectionsUnlessReaderScrolls(library, () => false)
  library._iosDeferredAdjustment += 267
  assert.deepEqual(writes, [267])
  assert.equal(library._iosDeferredAdjustment, 0)
})

test("a correction held back under the reader's finger or glide waits for the library's flush", () => {
  const { library, writes } = virtualizer()
  let touching = true
  applyHeldCorrectionsUnlessReaderScrolls(library, () => touching)
  library._iosDeferredAdjustment += 120
  library._iosDeferredAdjustment += 80
  assert.deepEqual(writes, [])
  assert.equal(library._iosDeferredAdjustment, 200)
  // The next one after the glide ends writes the whole sum, as the flush would.
  touching = false
  library._iosDeferredAdjustment += 10
  assert.deepEqual(writes, [210])
})

test("a pull up at the very bottom is dropped once its batch has measured, as the library's flush drops it", async () => {
  const { library, writes } = virtualizer()
  library.getVirtualDistanceFromEnd = () => 0
  applyHeldCorrectionsUnlessReaderScrolls(library, () => false)
  library._iosDeferredAdjustment += -40
  await Promise.resolve()
  assert.deepEqual(writes, [])
  assert.equal(library._iosDeferredAdjustment, 0)
})

// A row above shrinking and a row on screen growing in one batch: the pull is judged against the bottom the
// batch leaves, which the DOM does not show yet.
test("a pull up at the old bottom is written once its batch has made room for it", async () => {
  const { library, writes } = virtualizer()
  let fromEnd = 0
  library.getVirtualDistanceFromEnd = () => fromEnd
  applyHeldCorrectionsUnlessReaderScrolls(library, () => false)
  library._iosDeferredAdjustment += -40
  fromEnd = 60
  assert.deepEqual(writes, [])
  await Promise.resolve()
  assert.deepEqual(writes, [-40])
})

test("hooking twice changes nothing", () => {
  const { library, writes } = virtualizer()
  applyHeldCorrectionsUnlessReaderScrolls(library, () => false)
  applyHeldCorrectionsUnlessReaderScrolls(library, () => true)
  library._iosDeferredAdjustment += 5
  assert.deepEqual(writes, [5])
})
