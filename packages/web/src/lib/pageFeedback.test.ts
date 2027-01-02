import assert from "node:assert/strict"
import { test } from "node:test"
import { placeOf, readFromPage } from "./pageFeedback.ts"
import { isThreadPageAddress, threadPageHref } from "./pageRoute.ts"

const anchor = { kind: "text", selector: "#a > p", quote: "the total", start: 4, end: 13, heading: "Option A" }
const rect = { x: 1, y: 2, width: 3, height: 4 }

// The page's own script runs beside Frizz's, so what comes off the port is read as anybody's.
test("a message off the page's port is read field by field, and anything else is dropped", () => {
  assert.deepEqual(readFromPage({ type: "pick", anchor: { ...anchor, extra: "dropped" }, rect }), { type: "pick", anchor, rect })
  assert.deepEqual(readFromPage({ type: "rects", draft: rect, focus: { x: "1" }, selection: null }), { type: "rects", draft: rect, focus: null, selection: null })
  assert.deepEqual(readFromPage({ type: "selection", anchor, rect: null }), { type: "selection", anchor: null, rect: null }, "a selection with no place is no selection")
  for (const bad of [
    null,
    "ready",
    { type: "send", text: "hello" },
    { type: "pick", anchor, rect: { ...rect, x: Number.NaN } },
    { type: "comment", anchor: { ...anchor, quote: "" }, rect },
    { type: "comment", anchor: { ...anchor, end: 4 }, rect },
    { type: "comment", anchor: { ...anchor, quote: "x".repeat(70_000) }, rect },
    // A box is said by its own message, never pointed at as one.
    { type: "pick", anchor: { ...anchor, kind: "field" }, rect },
    { type: "field", name: "", label: "", value: "x", state: "[]", start: 0 },
    { type: "field", name: "notes", label: "Notes", value: 3, state: "[]", start: 0 },
  ]) assert.equal(readFromPage(bad), null, JSON.stringify(bad)?.slice(0, 120))
})

test("a page reloading itself is heard, whatever else the message holds", () => {
  assert.deepEqual(readFromPage({ type: "leaving", to: "https://example.com/" }), { type: "leaving" })
})

test("a page's place in itself is only ever a hash", () => {
  assert.deepEqual(readFromPage({ type: "hash", hash: "#second" }), { type: "hash", hash: "#second" })
  assert.deepEqual(readFromPage({ type: "hash", hash: "" }), { type: "hash", hash: "" })
  for (const hash of ["&path=/Users/me/other.html", "second", undefined, 2]) assert.equal(readFromPage({ type: "hash", hash }), null, String(hash))
})

test("a page takes comments only when it says so", () => {
  assert.deepEqual(readFromPage({ type: "ready", title: "Demo" }), { type: "ready", title: "Demo", icon: null, asks: false })
  assert.deepEqual(readFromPage({ type: "ready", title: "Demo", asks: "yes" }), { type: "ready", title: "Demo", icon: null, asks: false })
  assert.deepEqual(readFromPage({ type: "ready", title: "Options", asks: true }), { type: "ready", title: "Options", icon: null, asks: true })
})

test("a page's icon is only ever a picture it carries", () => {
  const icon = (value: unknown) => (readFromPage({ type: "ready", title: "", icon: value }) as { icon: unknown }).icon
  const large = `data:image/png;base64,${"A".repeat(300_000)}`
  assert.equal(icon(large), large)
  for (const other of ["", "https://example.com/icon.png", "/_frizz/rpc/x", "data:text/html,x", `data:image/png,${"A".repeat(2 ** 20)}`, 3]) assert.equal(icon(other), null, String(other).slice(0, 40))
})

test("an emptied feedback box says nothing, and one with no label goes by its name", () => {
  assert.deepEqual(readFromPage({ type: "field", name: "notes", label: "", value: "", state: "[]", start: 7 }), { type: "field", name: "notes", label: "notes", value: null, state: "[]", start: 7 })
})

test("the page is handed a comment's place without the file it is in", () => {
  const page = { path: "/Users/me/repo/options.html", file: "options.html", kind: "text" as const, selector: "#a > p", heading: "Option A" }
  assert.deepEqual(placeOf({ quote: "the total", start: 4, end: 13, page }), anchor)
})

test("a page opened from a thread has an address under the thread's, whatever its path holds", () => {
  const href = threadPageHref("fix-auth", "/Users/me/my repo/a&b#1.html")
  assert.equal(href, "/thread/fix-auth/page?path=%2FUsers%2Fme%2Fmy%20repo%2Fa%26b%231.html")
  assert.equal(new URL(href, "http://127.0.0.1").searchParams.get("path"), "/Users/me/my repo/a&b#1.html")
  assert.ok(isThreadPageAddress("/thread/fix-auth/page"))
  for (const other of ["/thread/fix-auth", "/thread/fix-auth/full", "/thread/page", "/"]) assert.equal(isThreadPageAddress(other), false, other)
})
