import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

// THE TRANSCRIPT'S SCROLLER HAS ONE OWNER AT A TIME (claimScroller in ChatView's VirtualizedThreadTranscript).
// A hold that writes the scroller across frames — the opening landing, the full-screen hand-off, a fold
// opening, an earlier page landing — claims it, and schedules each frame through its claim (`claim.frame`),
// which runs the frame only while the claim still holds. A newer claim, a move to the tail and the unmount
// then end every hold's frames without knowing what the holds are. Until 2026-11-29 each hold kept its own
// frame ids and every move to the tail its own list of which to cancel: the send's named one hold of four,
// and a reply sent while a thread opened was put back on the landing, 1,012px above it (colinhacks/frizz#90).
//
// If this fails on your change: claim the scroller and schedule the frames with `claim.frame`. A loop that
// genuinely must not claim it goes in SCHEDULED below, with the reason, the way the head trim's is.

const source = readFileSync(new URL("./ChatView.tsx", import.meta.url), "utf8")
const start = source.indexOf("function VirtualizedThreadTranscript(")
const end = source.indexOf("\n}\n", start)
assert.ok(start >= 0 && end > start, "VirtualizedThreadTranscript is found in ChatView.tsx")
// The code alone: a comment that names a timer schedules nothing.
const body = source.slice(start, end).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1")
const count = (needle: string) => body.split(needle).length - 1

// Every frame or timer the transcript schedules, and why each may.
const SCHEDULED: { site: string; times: number; why: string }[] = [
  { site: "pending = requestAnimationFrame(", times: 1, why: "claim.frame itself" },
  { site: "const firstFrame = requestAnimationFrame(", times: 1, why: "the head trim's restore, which claims nothing on purpose (see there)" },
  { site: "secondFrame = requestAnimationFrame(holdStill)", times: 1, why: "the head trim's restore" },
  { site: "requestAnimationFrame(inspect)", times: 2, why: "reads where the reader is and runs tail-follow, which yields to a claim" },
  { site: "timer = window.setTimeout(check, 16)", times: 2, why: "\"Jump to latest\"'s hold against momentum, timed rather than framed; its claim's end clears it" },
  { site: "premeasureFrameRef.current = requestAnimationFrame(premeasureStep)", times: 1, why: "an iPhone measuring the rows above a resting reader: it mounts rows, writes nothing, and waits while a claim holds" },
  { site: "window.setTimeout(() => schedulePremeasureRef.current(), ", times: 2, why: "the same, asking again once a hold or a finger has let go" },
]

test("every frame loop in the transcript goes through a claim on its scroller, or is listed with its reason", () => {
  for (const { site, times } of SCHEDULED) assert.equal(count(site), times, `${site} is scheduled ${times} time(s); update SCHEDULED with what changed`)
  for (const api of ["requestAnimationFrame(", "setTimeout(", "setInterval(", "queueMicrotask("]) {
    const listed = SCHEDULED.filter(({ site }) => site.includes(api)).reduce((sum, { times }) => sum + times, 0)
    assert.equal(count(api), listed, `a ${api.slice(0, -1)} in VirtualizedThreadTranscript that is not listed: schedule a hold's frames with claim.frame`)
  }
})

// The virtualizer's own scrolls are frame loops too, and nothing here can end one: after `scrollToIndex` or
// `scrollToEnd`, virtual-core 3.17.5's reconcileScroll writes the scroller again whenever the row's offset
// moves, for up to five seconds, whatever the reader or a claim is doing. Write the scroller instead, inside a
// claim. The full-screen hand-off and the tail opening started one until 2026-11-30.
const LIBRARY_SCROLLS: { call: string; times: number; why: string }[] = [
  { call: "virtualizer.scrollToEnd(", times: 1, why: "\"Jump to latest\", as colinhacks/frizz#90 shipped it; its hold and tail-follow own the reader meanwhile (see there)" },
  // A fixed offset, not a row: the loop writes it again only once the scroller is within 1px of it, then
  // stops. And it is the one call that drops the corrections an iPhone saved up during a scroll.
  { call: "virtualizer.scrollToOffset(", times: 3, why: "the phone header's jump to the top, and its hold against momentum (see jumpToTop)" },
]

test("the transcript starts the virtualizer's own scroll loop only where it is listed", () => {
  for (const call of ["virtualizer.scrollToIndex(", "virtualizer.scrollToEnd(", "virtualizer.scrollToOffset(", "virtualizer.scrollBy("]) {
    const listed = LIBRARY_SCROLLS.find((site) => site.call === call)?.times ?? 0
    assert.equal(count(call), listed, `${call.slice(0, -1)} can go on writing the scroller for five seconds after it is called`)
  }
})

test("only claimScroller and releaseClaim change who holds the scroller", () => {
  assert.equal(count("claimRef.current = "), 2)
  assert.equal(count("claimRef.current = claim\n"), 1, "claimScroller")
  assert.equal(count("claimRef.current = null\n"), 1, "releaseClaim")
})
