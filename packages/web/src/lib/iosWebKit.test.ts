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

test("a pull up at the very bottom is dropped once the drawn bottom confirms it, as the library's flush drops it", async () => {
  const { library, writes } = virtualizer()
  library.getVirtualDistanceFromEnd = () => 0
  applyHeldCorrectionsUnlessReaderScrolls(library, () => false)
  library._iosDeferredAdjustment += -40
  await new Promise((r) => setTimeout(r, 40))
  assert.deepEqual(writes, [])
  assert.equal(library._iosDeferredAdjustment, 0)
})

// The virtualizer's sizes leave out the scroller's own bottom padding, so where they say there is no room,
// the drawn bottom a frame later decides.
test("a pull up the virtualizer's sizes leave no room for is written if the drawn bottom does", async () => {
  const { library, writes } = virtualizer()
  const bounds = library as unknown as { getMaxScrollOffset: () => number }
  library.getVirtualDistanceFromEnd = () => 0
  applyHeldCorrectionsUnlessReaderScrolls(library, () => false)
  library._iosDeferredAdjustment += -40
  await Promise.resolve()
  assert.deepEqual(writes, [], "not yet: the drawn bottom is a render behind")
  bounds.getMaxScrollOffset = () => 5
  await new Promise((r) => setTimeout(r, 40))
  assert.deepEqual(writes, [-40])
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

test("unhooking hands what is still held back to the library's own field", () => {
  const { library, writes } = virtualizer()
  const unhook = applyHeldCorrectionsUnlessReaderScrolls(library, () => true)
  library._iosDeferredAdjustment += 30
  unhook()
  assert.deepEqual(Object.getOwnPropertyDescriptor(library, "_iosDeferredAdjustment"), { value: 30, writable: true, enumerable: true, configurable: true })
  // Hooked again with a new test (an effect re-run), the new one decides.
  applyHeldCorrectionsUnlessReaderScrolls(library, () => false)
  library._iosDeferredAdjustment += 5
  assert.deepEqual(writes, [35])
})

test("a pull up still waiting on its batch writes nothing once unhooked", async () => {
  const { library, writes } = virtualizer()
  library.getVirtualDistanceFromEnd = () => 60
  const unhook = applyHeldCorrectionsUnlessReaderScrolls(library, () => false)
  library._iosDeferredAdjustment += -40
  unhook()
  await Promise.resolve()
  assert.deepEqual(writes, [])
  assert.equal(library._iosDeferredAdjustment, -40, "handed to the library's own field, which its flush applies")
})
