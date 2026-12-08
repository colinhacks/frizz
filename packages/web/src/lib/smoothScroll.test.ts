import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import { markSmoothScroll, smoothScrollInFlight } from "./smoothScroll.ts"

class FakeScroller extends EventTarget {}

test("a smooth scroll is in flight until its scroll events have been quiet for 150ms", async () => {
  const scroller = new FakeScroller() as unknown as Element
  assert.equal(smoothScrollInFlight(scroller), false)
  markSmoothScroll(scroller)
  assert.equal(smoothScrollInFlight(scroller), true)
  await new Promise((r) => setTimeout(r, 100))
  scroller.dispatchEvent(new Event("scroll"))
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(smoothScrollInFlight(scroller), true, "a scroll 100ms ago keeps it in flight")
  await new Promise((r) => setTimeout(r, 160))
  assert.equal(smoothScrollInFlight(scroller), false)
})

// A finished jump that nothing asked about since: a later scroll is someone else's, and does not revive it.
test("a scroll after a smooth scroll has gone quiet does not bring it back", async () => {
  const scroller = new FakeScroller() as unknown as Element
  markSmoothScroll(scroller)
  await new Promise((r) => setTimeout(r, 170))
  scroller.dispatchEvent(new Event("scroll"))
  assert.equal(smoothScrollInFlight(scroller), false)
})

// A smooth scroll in the transcript that skips the marker is cut short by the next correction a row above
// it writes, so every one goes through lib/smoothScroll.
test("every smooth scroll in the transcript is marked", () => {
  const chat = fs.readFileSync(new URL("../components/ChatView.tsx", import.meta.url), "utf8")
  assert.equal(chat.split('"smooth"').length - 1, chat.split("markSmoothScroll(scroller)").length - 1, "ChatView: one markSmoothScroll per smooth scroll")
  const comments = fs.readFileSync(new URL("../components/TranscriptComments.tsx", import.meta.url), "utf8")
  assert.doesNotMatch(comments, /behavior:\s*"smooth"/, "TranscriptComments scrolls smoothly through smoothScrollIntoView")
})
