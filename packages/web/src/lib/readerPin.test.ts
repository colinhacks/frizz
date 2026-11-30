import assert from "node:assert/strict"
import test from "node:test"
import { readerPinIndex, readingTopUnder } from "./readerPin.ts"

// The two readings the hold rests on: WHEN the list changed in a way that can move the reader, and
// WHICH item the reader is in. The browser half — that putting the item back holds the page, with and
// without native anchoring — is pinned in queueRailSettle.e2e.test.ts.

test("the reader is in the card with the most of itself on screen", () => {
  // A 900px window. The first card's last 40px, then the second filling the rest.
  assert.equal(readerPinIndex([{ top: -1000, bottom: 40 }, { top: 120, bottom: 1300 }], 0, 900), 1)
  // Mostly the first card, the second just starting below it.
  assert.equal(readerPinIndex([{ top: -200, bottom: 700 }, { top: 780, bottom: 1900 }], 0, 900), 0)
  // One card taller than the window, read from its middle.
  assert.equal(readerPinIndex([{ top: -3000, bottom: 2000 }], 0, 900), 0)
})

test("among equal rows it is the first wholly under the header, and nothing on screen is no pin", () => {
  // 65px phone rows under a 101px fixed header: the row half behind the header loses to the next one.
  const rows = [36, 101, 166, 231].map((top) => ({ top, bottom: top + 65 }))
  assert.equal(readerPinIndex(rows, 101, 844), 1)
  assert.equal(readerPinIndex([{ top: -500, bottom: -10 }, { top: 950, bottom: 1500 }], 0, 900), -1)
  assert.equal(readerPinIndex([], 0, 900), -1)
})

test("a section header stuck under the board header moves the top of what the reader sees", () => {
  // A 57px board header. Stuck: the Snoozed header sits at its bottom and hides 33px more.
  assert.equal(readingTopUnder(57, [{ top: 57, bottom: 90 }]), 90)
  // Being pushed off by the next section, it still covers part of the band; the next header, below it in
  // the flow, covers no row.
  assert.equal(readingTopUnder(57, [{ top: 40, bottom: 73 }, { top: 73, bottom: 106 }]), 73)
  // Unstuck further down the list, it is a row of the page, not a cover.
  assert.equal(readingTopUnder(57, [{ top: 300, bottom: 333 }]), 57)
  assert.equal(readingTopUnder(57, []), 57)
  // So the row half behind the stuck header loses to the next one, where the board header alone ties them.
  const rows = [57, 122].map((top) => ({ top, bottom: top + 65 }))
  assert.equal(readerPinIndex(rows, 57, 844), 0)
  assert.equal(readerPinIndex(rows, readingTopUnder(57, [{ top: 57, bottom: 90 }]), 844), 1)
})
