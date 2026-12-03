import { test } from "node:test"
import assert from "node:assert/strict"
import type { ChatMessage } from "../hooks.ts"
import { buildVirtualTranscriptMessageRows, earlierLoadGate, initialTranscriptOffset, NO_READER_SCROLL, nextReaderScroll, nextTailFollow, readerMovement, REVERSAL_PX, TAIL_FOLLOW_DOWN_PX, TAIL_FOLLOW_PX, tailFollowBand, tailHold } from "./virtualTranscript.ts"

function message(over: Partial<ChatMessage>): ChatMessage {
  return {
    role: "assistant",
    text: "message",
    tools: [],
    sourceId: "message",
    ...over,
  } as ChatMessage
}

test("virtual transcript rows omit queued and empty messages while preserving source keys", () => {
  const rows = buildVirtualTranscriptMessageRows(
    [
      message({ sourceId: "first" }),
      message({ sourceId: "empty", text: "" }),
      message({ sourceId: "queued", queued: true }),
      message({ sourceId: "last" }),
    ],
    (candidate) => candidate.text === "",
    () => 14,
  )
  assert.deepEqual(rows.map(({ key, messageIndex, gap }) => ({ key, messageIndex, gap })), [
    { key: "first", messageIndex: 0, gap: 0 },
    { key: "last", messageIndex: 3, gap: 14 },
  ])
})

test("the gap of each row is charged against the previous RENDERED message", () => {
  // The skipped rows must not become the `previous` the gap is measured from — a queued bubble sits at
  // the bottom of the pane, and an empty message paints nothing, so neither is a neighbour of anything.
  const rows = buildVirtualTranscriptMessageRows(
    [
      message({ sourceId: "a" }),
      message({ sourceId: "queued", queued: true }),
      message({ sourceId: "b" }),
      message({ sourceId: "c" }),
    ],
    () => false,
    (previous, next) => (previous.sourceId === "a" && next.sourceId === "b" ? 10 : 14),
  )
  assert.deepEqual(rows.map((row) => ({ key: row.key, gap: row.gap })), [
    { key: "a", gap: 0 },
    { key: "b", gap: 10 },
    { key: "c", gap: 14 },
  ])
})

test("legacy duplicate rows still receive unique render keys", () => {
  const duplicate = message({ sourceId: undefined })
  const rows = buildVirtualTranscriptMessageRows([duplicate, duplicate], () => false, () => 14)
  assert.notEqual(rows[0]?.key, rows[1]?.key)
})

// A pane 700px tall over `scrollHeight` of content, with the reader `distance` px off the bottom.
function view(scrollHeight: number, distance: number, over: Partial<Parameters<typeof nextTailFollow>[0]> = {}) {
  const clientHeight = 700
  return {
    scrollHeight,
    clientHeight,
    scrollTop: scrollHeight - clientHeight - distance,
    previousScrollHeight: scrollHeight,
    following: true,
    readerMoved: false,
    ...over,
  }
}

test("growing content re-pins a reader who is at the tail", () => {
  // The transcript grew by 122px (a row mounting at its estimate) under a reader parked at the bottom.
  assert.deepEqual(
    nextTailFollow(view(2122, 122, { previousScrollHeight: 2000 })),
    { following: true, scrollTop: 1422 },
  )
})

test("growing content leaves a reader who scrolled away exactly where they are", () => {
  assert.deepEqual(
    nextTailFollow(view(2122, 722, { previousScrollHeight: 2000, following: false })),
    { following: false, scrollTop: null },
  )
})

test("a reader who nudged up even a couple of lines is not attached", () => {
  // The rule the reader expects, literally: if the bottom of the transcript is not at the bottom of the
  // pane, nothing that lands may move them. 24px is smaller than a single wheel notch and used to count
  // as "at the tail" — one append dragged such a reader 346px back down.
  for (const nudge of [8, 24, 64, 240]) {
    assert.deepEqual(nextTailFollow(view(2000, nudge)), { following: false, scrollTop: null }, `${nudge}px up must detach`)
    // …and content landing afterwards must leave them exactly where they are.
    assert.deepEqual(
      nextTailFollow(view(2122, nudge + 122, { previousScrollHeight: 2000, following: false })),
      { following: false, scrollTop: null },
    )
  }
})

test("the attachment band stays a rounding epsilon, not a comfort zone", () => {
  // Guards the constant itself: anything a reader could deliberately scroll UP to must be outside it.
  assert.ok(TAIL_FOLLOW_PX <= 4, `TAIL_FOLLOW_PX must stay sub-perceptual, got ${TAIL_FOLLOW_PX}`)
})

test("a reader-driven scroll reclassifies attachment but never writes back", () => {
  // Same scroll height ⇒ only the reader can have moved, so the distance is their intent. Beyond the
  // threshold detaches; inside it stays attached — and NEITHER writes, or the wheel gets fought.
  assert.deepEqual(nextTailFollow(view(2000, TAIL_FOLLOW_PX + 1)), { following: false, scrollTop: null })
  assert.deepEqual(nextTailFollow(view(2000, TAIL_FOLLOW_PX - 1)), { following: true, scrollTop: null })
})

test("a scroll landing in the same beat as a resize is the reader's while a gesture is live", () => {
  const scrolledUpMidStream = { previousScrollHeight: 2000, readerMoved: true }
  assert.deepEqual(nextTailFollow(view(2122, 500, scrolledUpMidStream)), { following: false, scrollTop: null })
  // Without the gesture the same shape is content growth, so attachment (and the re-pin) survives.
  assert.deepEqual(
    nextTailFollow(view(2122, 500, { previousScrollHeight: 2000 })),
    { following: true, scrollTop: 1422 },
  )
})

test("a shrink that brings the tail back to a detached reader re-attaches them", () => {
  assert.deepEqual(
    nextTailFollow(view(1400, 0, { previousScrollHeight: 2000, following: false })),
    { following: true, scrollTop: null },
  )
})

test("sub-pixel residue at the true bottom never provokes a write", () => {
  assert.deepEqual(nextTailFollow(view(2122, 1, { previousScrollHeight: 2000 })), { following: true, scrollTop: null })
})

test("content shorter than the pane is never scrolled", () => {
  assert.deepEqual(
    nextTailFollow({ scrollTop: 0, scrollHeight: 400, clientHeight: 700, previousScrollHeight: 200, following: true, readerMoved: false }),
    { following: true, scrollTop: null },
  )
})

test("a reader who scrolled DOWN and stopped just short of the bottom is attached", () => {
  // On a phone a thumb lifts wherever it lifts: scrolling down to the latest and stopping a few px short was
  // handed "Jump to latest", and the next message went in below them (2026-12-03).
  for (const short of [1, 10, TAIL_FOLLOW_DOWN_PX]) {
    assert.deepEqual(
      nextTailFollow(view(2000, short, { following: false, readerMoved: true, lastReaderDirection: "down" })),
      { following: true, scrollTop: null },
      `${short}px short on the way down must attach — and never write under the finger`,
    )
  }
  // The next arrival pins them, closing the gap they stopped short by.
  assert.deepEqual(
    nextTailFollow(view(2122, 10 + 122, { previousScrollHeight: 2000, following: true, lastReaderDirection: "down" })),
    { following: true, scrollTop: 1422 },
  )
  // Past the band, a down-scroll is reading, not arriving.
  assert.deepEqual(
    nextTailFollow(view(2000, TAIL_FOLLOW_DOWN_PX + 1, { following: false, lastReaderDirection: "down" })),
    { following: false, scrollTop: null },
  )
})

test("a reader who scrolled UP keeps the epsilon, however close they still are", () => {
  // Colin's case: a nudge up to re-read must never be dragged back by what lands next (the 346px drag).
  for (const nudge of [TAIL_FOLLOW_PX + 1, 10, TAIL_FOLLOW_DOWN_PX]) {
    assert.deepEqual(
      nextTailFollow(view(2000, nudge, { readerMoved: true, lastReaderDirection: "up" })),
      { following: false, scrollTop: null },
      `${nudge}px up must detach`,
    )
    assert.deepEqual(
      nextTailFollow(view(2122, nudge + 122, { previousScrollHeight: 2000, following: false, lastReaderDirection: "up" })),
      { following: false, scrollTop: null },
      `content landing must leave a reader ${nudge}px up where they are`,
    )
  }
  // Inside the rounding epsilon an up-scroll is still the bottom, as it always was.
  assert.deepEqual(nextTailFollow(view(2000, TAIL_FOLLOW_PX, { lastReaderDirection: "up" })), { following: true, scrollTop: null })
})

test("growth never grants the down band: only the reader's own scroll earns it", () => {
  // A detached reader whose last scroll was down, with content landing that leaves them 10px short, stays
  // detached: a resize may only re-attach at the true bottom.
  assert.deepEqual(
    nextTailFollow(view(2122, 10, { previousScrollHeight: 2000, following: false, lastReaderDirection: "down" })),
    { following: false, scrollTop: null },
  )
})

test("the down band attaches only on a pass the reader moved in, and holds whom it attached", () => {
  // A detached reader whose last scroll went down, left 20px short by a shrink: the still pass after it is
  // judged by the epsilon, as it always was. Nothing the reader did brought them there.
  assert.deepEqual(
    nextTailFollow(view(2000, 20, { following: false, lastReaderDirection: "down", previousScrollTop: 1280 })),
    { following: false, scrollTop: null },
  )
  // A glide still running after its gesture window moves the scroller with no resize: that is the reader.
  assert.deepEqual(
    nextTailFollow(view(2000, 10, { following: false, lastReaderDirection: "down", previousScrollTop: 1200 })),
    { following: true, scrollTop: null },
  )
  // And a reader the band attached stays attached on every still pass until something lands.
  assert.deepEqual(
    nextTailFollow(view(2000, 10, { following: true, lastReaderDirection: "down", previousScrollTop: 1290 })),
    { following: true, scrollTop: null },
  )
})

test("the three uses read one band, chosen by direction", () => {
  assert.equal(tailFollowBand(null), TAIL_FOLLOW_PX)
  assert.equal(tailFollowBand("up"), TAIL_FOLLOW_PX)
  assert.equal(tailFollowBand("down"), TAIL_FOLLOW_DOWN_PX)
  // A band wide enough to swallow a deliberate nudge up would bring the 346px drag back; this one is only
  // ever applied on the way down, but keep it under a single wheel notch all the same.
  assert.ok(TAIL_FOLLOW_DOWN_PX < 40, `TAIL_FOLLOW_DOWN_PX must stay under a wheel notch, got ${TAIL_FOLLOW_DOWN_PX}`)
})

test("the reader's direction is read off their own movement, never off the content moving", () => {
  const up = { direction: "up", upSince: 0 } as const
  const down = { direction: "down", upSince: 0 } as const
  const still = { previous: NO_READER_SCROLL, scrollTop: 1000, previousScrollTop: 1000, scrollHeight: 2000, previousScrollHeight: 2000, clientHeight: 700, previousClientHeight: 700, readerMoved: true }
  const dir = (over: Partial<typeof still>) => nextReaderScroll({ ...still, ...over }).direction
  assert.equal(dir({ scrollTop: 1012 }), "down")
  assert.equal(dir({ scrollTop: 999 }), "up", "from no direction, any movement up is up")
  assert.equal(dir({ scrollTop: 1001, previous: up }), "down", "any movement down turns an up into a down")
  assert.equal(dir({ scrollTop: 1000 - REVERSAL_PX, previous: down }), "up", "a deliberate nudge up turns a down into an up")
  // Nothing moved, or only sub-pixel rounding: the last direction carries.
  assert.equal(dir({ previous: down }), "down")
  assert.equal(dir({ scrollTop: 1000.3, previous: up }), "up")
  // No gesture in flight: whatever moved the scroller was not the reader (a hold, a re-pin) — carry.
  assert.equal(dir({ scrollTop: 1200, readerMoved: false, previous: up }), "up")
  // The content or the pane changed size: a row above correcting from its estimate pushes scrollTop down,
  // which must not read as the reader scrolling down.
  assert.equal(dir({ scrollTop: 1300, scrollHeight: 2300, previous: up }), "up")
  assert.equal(dir({ scrollTop: 1020, clientHeight: 680, previous: up }), "up")
  // Before the first reconciliation there is nothing to compare against.
  assert.equal(dir({ scrollTop: 1200, previousScrollTop: -1 }), null)
})

test("the wobble of a lifting finger is not a scroll up; a nudge is", () => {
  // Down to 14px short, then the finger rolls back 2px as it lifts: still going down, still attached.
  let scroll = readerMovement(NO_READER_SCROLL, 300)
  scroll = readerMovement(scroll, -2)
  assert.equal(scroll.direction, "down")
  assert.deepEqual(
    nextTailFollow(view(2000, 14, { following: false, readerMoved: true, lastReaderDirection: scroll.direction })),
    { following: true, scrollTop: null },
  )
  // Down, then 6px back up: that is a nudge to re-read, and it detaches.
  scroll = readerMovement(readerMovement(NO_READER_SCROLL, 300), -6)
  assert.equal(scroll.direction, "up")
  assert.deepEqual(
    nextTailFollow(view(2000, 18, { following: true, readerMoved: true, lastReaderDirection: scroll.direction })),
    { following: false, scrollTop: null },
  )
  // Measured from the furthest-down point, so tiny steps up add up like one…
  scroll = readerMovement(NO_READER_SCROLL, 300)
  for (const step of [-1, -1, -1]) scroll = readerMovement(scroll, step)
  assert.equal(scroll.direction, "down", "3px back up is still a wobble")
  assert.equal(readerMovement(scroll, -1).direction, "up", "the fourth px is a nudge")
  // …and a step back down moves that point only once it passes it.
  scroll = readerMovement(readerMovement(readerMovement(NO_READER_SCROLL, 300), -3), 1)
  assert.equal(readerMovement(scroll, -2).direction, "up", "2 up, 1 down, 2 up is 4px above the furthest-down point")
  // Through the scroller's own movement too.
  const still = { scrollTop: 1000, previousScrollTop: 1000, scrollHeight: 2000, previousScrollHeight: 2000, clientHeight: 700, previousClientHeight: 700, readerMoved: true }
  const wobbled = nextReaderScroll({ ...still, previous: { direction: "down", upSince: 0 }, scrollTop: 998 })
  assert.deepEqual(wobbled, { direction: "down", upSince: 2 })
  assert.equal(nextReaderScroll({ ...still, previous: wobbled, previousScrollTop: 998, scrollTop: 996 }).direction, "up")
})

test("a turn starting under a reader who nudged up holds the box where it was", () => {
  // The rest card (136px) gives way to the Thinking row (34px) under a reader 11px up: the rows now add up
  // to 102px less, past the bottom of their view, so the box stays at the height it had.
  const at = { hold: 0, boxHeight: 2000, readerBottom: 1989, estimated: false, canStart: true }
  assert.equal(tailHold({ ...at, natural: 1898 }), 2000)
  // A shrink that stays below their view pulls nobody: no hold.
  assert.equal(tailHold({ ...at, natural: 1990 }), 0)
  // Nor while nothing may start one: a reader following, mid-gesture or being put somewhere, or no turn running.
  assert.equal(tailHold({ ...at, natural: 1898, canStart: false }), 0)
  // Nor before the first reconciliation has seen where the reader is.
  assert.equal(tailHold({ ...at, natural: 1898, readerBottom: -1 }), 0)
})

test("a hold lets go once the rows reach past the reader's view, and not before", () => {
  // A reader one wheel notch (40px) up, held at the box's old height.
  const held = { hold: 2000, boxHeight: 2000, readerBottom: 1960, estimated: false, canStart: false }
  // Still short of their view, or reaching into the band just under it: held.
  assert.equal(tailHold({ ...held, natural: 1898 }), 2000)
  assert.equal(tailHold({ ...held, natural: 1960 + TAIL_FOLLOW_DOWN_PX }), 2000)
  // A reply that carries the rows past the band under their view lets go, and the box shrinking to the rows
  // leaves them that far from the bottom: detached, as they were.
  assert.equal(tailHold({ ...held, natural: 1960 + TAIL_FOLLOW_DOWN_PX + 1 }), 0)
  // As does the reader scrolling up out of the empty space.
  assert.equal(tailHold({ ...held, natural: 1898, readerBottom: 1850 }), 0)
  // And rows that reach the hold's own height.
  assert.equal(tailHold({ ...held, natural: 2000, readerBottom: 1990 }), 0)
  // But never on a reply still at its estimated height, which can be far taller than it draws.
  assert.equal(tailHold({ ...held, natural: 2060, estimated: true }), 2000)
})

test("earlier-page loading fires once at the top until the reader leaves or explicitly rearms", () => {
  const first = earlierLoadGate({ armed: true, scrollTop: 0, readerMoved: true, hasEarlier: true, loading: false })
  assert.deepEqual(first, { armed: false, shouldLoad: true })
  assert.deepEqual(
    earlierLoadGate({ armed: first.armed, scrollTop: 0, readerMoved: true, hasEarlier: true, loading: false }),
    { armed: false, shouldLoad: false },
  )
  const leftTop = earlierLoadGate({ armed: false, scrollTop: 700, readerMoved: true, hasEarlier: true, loading: false })
  assert.deepEqual(leftTop, { armed: true, shouldLoad: false })
  assert.equal(
    earlierLoadGate({ armed: leftTop.armed, scrollTop: 400, readerMoved: true, hasEarlier: true, loading: false }).shouldLoad,
    true,
  )
})

test("a pane that shrinks under a reader at the tail re-pins them, though the content did not grow", () => {
  // The footer under the transcript grew (the ops line arrived): the pane lost 20px, the content is the
  // same height, and the bottom of the transcript slid under the footer. Only the pane's height changed.
  assert.deepEqual(
    nextTailFollow({ ...view(2000, 20), clientHeight: 680, scrollTop: 1300, previousClientHeight: 700 }),
    { following: true, scrollTop: 1320 },
  )
  // Without the pane's previous height the same frame reads as the reader scrolling 20px up.
  assert.deepEqual(
    nextTailFollow({ ...view(2000, 20), clientHeight: 680, scrollTop: 1300 }),
    { following: false, scrollTop: null },
  )
})

test("initialTranscriptOffset aims tail-opening threads at the bottom viewport instead of 0 or past the end", () => {
  const base = {
    hasTranscriptKey: true,
    remembered: null,
    landingIndex: 25,
    rowCount: 40,
    estimateRow: () => 100,
    padPx: 20,
    viewportHeight: 750,
  }
  // Running / actionable-interaction thread: total is 40 * 100 + 40 = 4040, so the bottom viewport starts at 3290.
  assert.equal(initialTranscriptOffset({ ...base, openAtRest: false }), 3290)
  // Revisit left at the tail takes the same bottom viewport offset, not 4020 (which only mounted `overscan` rows).
  assert.equal(initialTranscriptOffset({ ...base, openAtRest: true, remembered: { kind: "tail" } }), 3290)
  // Short transcripts clamp at 0.
  assert.equal(initialTranscriptOffset({ ...base, openAtRest: false, rowCount: 4 }), 0)
  // Cold open at rest aims at the landing row; steer-leading opens at 0.
  assert.equal(initialTranscriptOffset({ ...base, openAtRest: true, landingIndex: 25 }), 2520)
  assert.equal(initialTranscriptOffset({ ...base, openAtRest: true, landingIndex: -1 }), 0)
  // Remembered mid-thread anchor clamps deeply negative viewportTop so the anchored row stays in the initial range.
  assert.equal(
    initialTranscriptOffset({ ...base, openAtRest: true, remembered: { kind: "anchor", index: 20, anchor: { viewportTop: 40 } } }),
    1980,
  )
  assert.equal(
    initialTranscriptOffset({ ...base, openAtRest: true, remembered: { kind: "anchor", index: 20, anchor: { viewportTop: -1200 } } }),
    2120,
  )
})
