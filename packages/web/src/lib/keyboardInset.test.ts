import { test } from "node:test"
import assert from "node:assert/strict"
import { keyboardInsetFrom, strayPan } from "./keyboardInset.ts"

// A 390×844 phone. The bar's panel is pinned to the bottom of the layout viewport (844).
const visual = (height: number, offsetTop = 0, scale = 1) => ({ height, offsetTop, scale })
// A phone page one screen tall: the document has no scroll range of its own.
const oneScreen = { scrollHeight: 844, clientHeight: 844, locked: false }

test("no keyboard: the visual viewport reaches the panel's bottom, so the bar stays put", () => {
  assert.equal(keyboardInsetFrom({ pinnedBottom: 844, visual: visual(844) }), 0)
})

test("a keyboard that shrinks only the visual viewport lifts the bar by exactly what it covers", () => {
  // Android Chrome (resizes-visual) and iOS Safari before any pan: 336px of keyboard.
  assert.equal(keyboardInsetFrom({ pinnedBottom: 844, visual: visual(508) }), 336)
})

test("an iOS pan that scrolled the visual viewport down is subtracted, not double-counted", () => {
  // iOS moved the visible band 120px down to reveal the field: the keyboard now covers 216px of it.
  assert.equal(keyboardInsetFrom({ pinnedBottom: 844, visual: visual(508, 120) }), 216)
})

test("a pinch zoom is not a keyboard", () => {
  assert.equal(keyboardInsetFrom({ pinnedBottom: 844, visual: visual(422, 0, 2) }), 0)
})

test("a toolbar-sized sliver is noise, never a keyboard; and no visual viewport means no inset", () => {
  assert.equal(keyboardInsetFrom({ pinnedBottom: 844, visual: visual(800) }), 0)
  assert.equal(keyboardInsetFrom({ pinnedBottom: 844, visual: null }), 0)
})

test("a browser that shrinks the layout itself (resizes-content) reads 0 — the panel already moved", () => {
  assert.equal(keyboardInsetFrom({ pinnedBottom: 508, visual: visual(508) }), 0)
})

test("an iOS pan left while the prompt has the focus is stray: the page scrolls back to its top", () => {
  // The visual viewport panned 120px down, or the document scrolled, to reveal the bar.
  assert.equal(strayPan({ scrollY: 0, home: 0, visual: visual(508, 120), page: oneScreen }), true)
  assert.equal(strayPan({ scrollY: 57, home: 0, visual: visual(508, 57), page: oneScreen }), true)
})

test("an unpanned page, a zoomed page, a page the reader can scroll and a sub-pixel offset are left alone", () => {
  assert.equal(strayPan({ scrollY: 0, home: 0, visual: visual(508), page: oneScreen }), false)
  assert.equal(strayPan({ scrollY: 200, home: 0, visual: visual(422, 200, 2), page: oneScreen }), false)
  // Taller than the layout viewport: the offset may be the reader's own scroll.
  assert.equal(strayPan({ scrollY: 300, home: 0, visual: visual(508, 300), page: { scrollHeight: 2171, clientHeight: 844, locked: false } }), false)
  assert.equal(strayPan({ scrollY: 0.3, home: 0, visual: visual(508, 0.3), page: oneScreen }), false)
  assert.equal(strayPan({ scrollY: 0, home: 0, visual: null, page: oneScreen }), false)
})

test("behind a layer that locks the page, a pan is stray however tall the page is, measured from where it stood", () => {
  // A thread open over a list scrolled to 300: the reader cannot scroll that list, so only iOS moved it.
  const list = { scrollHeight: 2171, clientHeight: 844, locked: true }
  assert.equal(strayPan({ scrollY: 636, home: 300, visual: visual(508, 336), page: list }), true)
  assert.equal(strayPan({ scrollY: 300, home: 300, visual: visual(508, 336), page: list }), true)
  assert.equal(strayPan({ scrollY: 300, home: 300, visual: visual(508), page: list }), false)
})
