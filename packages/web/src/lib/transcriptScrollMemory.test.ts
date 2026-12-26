import assert from "node:assert/strict"
import test from "node:test"
import {
  clearRememberedTranscriptScroll,
  MAX_REMEMBERED_THREADS,
  reloadRememberedTranscriptScroll,
  rememberedAnchor,
  rememberedTranscriptMessage,
  rememberedTranscriptOpenFolds,
  rememberTranscriptScroll,
  resolveRememberedTranscriptScroll,
  sinceLead,
  transcriptLandingEpoch,
  type TranscriptEpochMsgLike,
} from "./transcriptScrollMemory.ts"

const human = (sourceId: string, text = "do it"): TranscriptEpochMsgLike => ({ role: "user", sourceId, text })
const work = (sourceId: string, text = "working"): TranscriptEpochMsgLike => ({ role: "assistant", sourceId, text })
const signOff = (sourceId: string, text = "done"): TranscriptEpochMsgLike => ({ role: "assistant", sourceId, text, signOff: true })
const wake = (sourceId: string): TranscriptEpochMsgLike => ({ role: "user", sourceId, text: "wake", wake: true })

const ROWS = [{ key: "head-anchor" }, { key: "u1" }, { key: "a1" }, { key: "a2" }, { key: "runtime-status" }]
const NONE: ReadonlySet<string> = new Set()
const AT = "2026-11-27T10:00:00.000Z"
const LATER = "2026-11-27T10:05:00.000Z"

test("a thread the reader never moved in uses the cold-open landing", () => {
  clearRememberedTranscriptScroll()
  const epoch = transcriptLandingEpoch([human("u1"), work("a1"), work("a2")], AT)
  assert.equal(resolveRememberedTranscriptScroll("t", epoch, ROWS), null)
})

test("a reader who scrolled or jumped to the tail returns to the tail", () => {
  clearRememberedTranscriptScroll()
  const epoch = transcriptLandingEpoch([human("u1"), work("a1"), work("a2")], AT)
  rememberTranscriptScroll("t", { epoch, followingTail: true, anchor: null, openFolds: NONE })
  assert.deepEqual(resolveRememberedTranscriptScroll("t", epoch, ROWS), { kind: "tail" })
})

test("a reader parked mid-thread returns to the same row and viewport offset across session switches", () => {
  clearRememberedTranscriptScroll()
  const epoch = transcriptLandingEpoch([human("u1"), work("a1"), signOff("s1")], AT)
  rememberTranscriptScroll("t", { epoch, followingTail: false, anchor: { rowKey: "a1", viewportTop: -24 }, openFolds: NONE })
  const place = { kind: "anchor", index: 2, anchor: { rowKey: "a1", viewportTop: -24 } }
  assert.deepEqual(resolveRememberedTranscriptScroll("t", epoch, ROWS), place)
  // Reading does not consume the memory: switching A -> B -> A -> C -> A preserves the place.
  assert.deepEqual(resolveRememberedTranscriptScroll("t", epoch, ROWS), place)
})

test("a mid-thread place in a thread that moved while the reader was away opens on its landing, whatever its cached transcript says", () => {
  clearRememberedTranscriptScroll()
  const before = [human("u1"), work("a1"), signOff("s1")]
  const anchor = { rowKey: "a1", viewportTop: 18 }
  rememberTranscriptScroll("t", { epoch: transcriptLandingEpoch(before, AT, AT), followingTail: false, anchor, openFolds: new Set(["fold:a1"]) })

  // The revisit paints the transcript the tab cached when it left, and the board says the thread has moved.
  const stale = transcriptLandingEpoch(before, LATER, AT)
  assert.equal(resolveRememberedTranscriptScroll("t", stale, ROWS), null)
  assert.equal(rememberedTranscriptOpenFolds("t", stale).size, 0)
  // A new sign-off, and a new steer, once the transcript has them.
  assert.equal(resolveRememberedTranscriptScroll("t", transcriptLandingEpoch([...before, wake("w1"), signOff("s2")], LATER, AT), ROWS), null)
  assert.equal(resolveRememberedTranscriptScroll("t", transcriptLandingEpoch([...before, human("u2"), work("a5")], LATER, LATER), ROWS), null)
})

test("a reader who left on the tail comes back to it after wakes and sign-offs, with their folds", () => {
  clearRememberedTranscriptScroll()
  const before = [human("u1"), work("a1"), signOff("s1")]
  rememberTranscriptScroll("t", { epoch: transcriptLandingEpoch(before, AT, AT), followingTail: true, anchor: null, openFolds: new Set(["fold:a1"]) })

  // The cached transcript, with the board already past it.
  const stale = transcriptLandingEpoch(before, LATER, AT)
  assert.deepEqual(resolveRememberedTranscriptScroll("t", stale, ROWS), { kind: "tail" })
  assert.deepEqual([...rememberedTranscriptOpenFolds("t", stale)], ["fold:a1"])
  // A child thread's handoff woke it, and it signed off again.
  const woke = transcriptLandingEpoch([...before, wake("w1"), work("a2"), signOff("s2")], LATER, AT)
  assert.deepEqual(resolveRememberedTranscriptScroll("t", woke, ROWS), { kind: "tail" })
})

test("a reader who left on the tail opens on the landing once the human has written since", () => {
  clearRememberedTranscriptScroll()
  const before = [human("u1"), work("a1"), signOff("s1")]
  rememberTranscriptScroll("t", { epoch: transcriptLandingEpoch(before, AT, AT), followingTail: true, anchor: null, openFolds: NONE })

  // From another tab or device: the board knows before the cached transcript does.
  assert.equal(resolveRememberedTranscriptScroll("t", transcriptLandingEpoch(before, LATER, LATER), ROWS), null)
  // And the transcript shows the new message.
  assert.equal(resolveRememberedTranscriptScroll("t", transcriptLandingEpoch([...before, human("u2"), work("a5")], LATER, LATER), ROWS), null)
})

test("a place the reader moved to after the thread moved under them belongs to the thread as it is now", () => {
  clearRememberedTranscriptScroll()
  const now = transcriptLandingEpoch([human("u1"), work("a1"), signOff("s1"), wake("w1"), signOff("s2")], LATER)
  rememberTranscriptScroll("t", { epoch: transcriptLandingEpoch([human("u1"), work("a1"), signOff("s1")], AT), followingTail: true, anchor: null, openFolds: NONE })
  rememberTranscriptScroll("t", { epoch: now, followingTail: false, anchor: { rowKey: "a2", viewportTop: 12 }, openFolds: NONE })
  assert.deepEqual(resolveRememberedTranscriptScroll("t", now, ROWS), { kind: "anchor", index: 3, anchor: { rowKey: "a2", viewportTop: 12 } })
})

test("the folds the reader had open come back with the place", () => {
  clearRememberedTranscriptScroll()
  const epoch = transcriptLandingEpoch([human("u1"), work("a1"), signOff("s1")], AT)
  rememberTranscriptScroll("t", { epoch, followingTail: false, anchor: { rowKey: "a1", viewportTop: 18 }, openFolds: new Set(["fold:a1"]) })
  assert.deepEqual([...rememberedTranscriptOpenFolds("t", epoch)], ["fold:a1"])
})

function withPathname<T>(pathname: string, body: () => T): T {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "location")
  Object.defineProperty(globalThis, "location", { configurable: true, writable: true, value: { pathname } })
  try {
    return body()
  } finally {
    if (previous) Object.defineProperty(globalThis, "location", previous)
    else Reflect.deleteProperty(globalThis, "location")
  }
}

test("a thread's place belongs to its project: the same slug in another project opens on its own landing", () => {
  clearRememberedTranscriptScroll()
  const epoch = transcriptLandingEpoch([human("u1"), work("a1"), signOff("s1")], AT)
  withPathname("/project/acme/thread/fix-auth", () => rememberTranscriptScroll("fix-auth", { epoch, followingTail: true, anchor: null, openFolds: NONE }))
  assert.equal(withPathname("/project/other/thread/fix-auth", () => resolveRememberedTranscriptScroll("fix-auth", epoch, ROWS)), null)
  assert.deepEqual(withPathname("/project/acme", () => resolveRememberedTranscriptScroll("fix-auth", epoch, ROWS)), { kind: "tail" })
})

test("only the threads read most recently are remembered", () => {
  clearRememberedTranscriptScroll()
  const epoch = transcriptLandingEpoch([human("u1"), work("a1"), signOff("s1")], AT)
  const tail = { epoch, followingTail: true, anchor: null, openFolds: NONE }
  for (let i = 0; i < MAX_REMEMBERED_THREADS; i++) rememberTranscriptScroll(`t${i}`, tail)
  // Reading t0 again moves it to the front, so the next thread pushes out t1, the one read longest ago.
  rememberTranscriptScroll("t0", tail)
  rememberTranscriptScroll("one-more", tail)
  assert.equal(resolveRememberedTranscriptScroll("t1", epoch, ROWS), null)
  assert.deepEqual(resolveRememberedTranscriptScroll("t0", epoch, ROWS), { kind: "tail" })
  assert.deepEqual(resolveRememberedTranscriptScroll("one-more", epoch, ROWS), { kind: "tail" })
})

test("an anchor row the transcript no longer draws falls back to the landing", () => {
  clearRememberedTranscriptScroll()
  const epoch = transcriptLandingEpoch([human("u1"), work("a1"), signOff("s1")], AT)
  rememberTranscriptScroll("t", { epoch, followingTail: false, anchor: { rowKey: "gone", viewportTop: 0 }, openFolds: NONE })
  assert.equal(resolveRememberedTranscriptScroll("t", epoch, ROWS), null)
})

test("a place outlives a browser that was killed: the tail, a mid-thread row and its folds", () => {
  const stored = new Map<string, string>()
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) },
  })
  try {
    clearRememberedTranscriptScroll()
    const epoch = transcriptLandingEpoch([human("u1"), work("a1"), signOff("s1")], AT, AT)
    rememberTranscriptScroll("tail", { epoch, followingTail: true, anchor: null, openFolds: NONE })
    rememberTranscriptScroll("mid", { epoch, followingTail: false, anchor: { rowKey: "a1", viewportTop: -24 }, openFolds: new Set(["fold:a1"]) })

    reloadRememberedTranscriptScroll()
    assert.deepEqual(resolveRememberedTranscriptScroll("tail", epoch, ROWS), { kind: "tail" })
    assert.deepEqual(resolveRememberedTranscriptScroll("mid", epoch, ROWS), { kind: "anchor", index: 2, anchor: { rowKey: "a1", viewportTop: -24 } })
    assert.deepEqual([...rememberedTranscriptOpenFolds("mid", epoch)], ["fold:a1"])
    // The tail rule holds after a restart too: a wake keeps it, a typed message does not.
    assert.deepEqual(resolveRememberedTranscriptScroll("tail", transcriptLandingEpoch([human("u1"), work("a1"), signOff("s1"), wake("w1")], LATER, AT), ROWS), { kind: "tail" })
    assert.equal(resolveRememberedTranscriptScroll("tail", transcriptLandingEpoch([human("u1"), work("a1"), signOff("s1")], LATER, LATER), ROWS), null)
  } finally {
    clearRememberedTranscriptScroll()
    reloadRememberedTranscriptScroll()
    if (previous) Object.defineProperty(globalThis, "localStorage", previous)
    else delete (globalThis as { localStorage?: unknown }).localStorage
  }
})

test("a reader who left on the tail opens on the first row that arrived under it, a landing's lead down", () => {
  clearRememberedTranscriptScroll()
  const before = [human("u1"), work("a1"), signOff("s1")]
  const row = (key: string, kind = "message") => ({ key, kind })
  const seen = [row("head-anchor", "head-anchor"), row("u1"), row("fold:a1", "fold"), row("s1"), row("runtime-status", "runtime-status")]
  rememberTranscriptScroll("t", { epoch: transcriptLandingEpoch(before, AT, AT), followingTail: true, anchor: null, openFolds: NONE, tailKey: "s1" })

  // A child's handoff woke it, it worked, and it signed off again.
  const woke = transcriptLandingEpoch([...before, wake("w1"), work("a2"), signOff("s2")], LATER, AT)
  const now = [...seen.slice(0, 4), row("w1"), row("fold:a2", "fold"), row("s2"), row("runtime-status", "runtime-status")]
  const place = { kind: "since", index: 4, rowKey: "w1" }
  assert.deepEqual(resolveRememberedTranscriptScroll("t", woke, now), place)
  assert.deepEqual(rememberedAnchor(resolveRememberedTranscriptScroll("t", woke, now), 800), { kind: "anchor", index: 4, anchor: { rowKey: "w1", viewportTop: sinceLead(800) } })
  // Only furniture under the old tail (a status row, a question's card) is nothing new: the tail.
  assert.deepEqual(resolveRememberedTranscriptScroll("t", woke, [...seen.slice(0, 4), row("questions:4", "questions"), row("runtime-status", "runtime-status")]), { kind: "tail" })
  // Nor is the transcript the tab cached before the wake, nor one whose old tail row is gone.
  assert.deepEqual(resolveRememberedTranscriptScroll("t", woke, seen), { kind: "tail" })
  assert.deepEqual(resolveRememberedTranscriptScroll("t", woke, now.filter((r) => r.key !== "s1")), { kind: "tail" })
  // And a thread that has not moved is the tail it was.
  assert.deepEqual(resolveRememberedTranscriptScroll("t", transcriptLandingEpoch(before, AT, AT), now), { kind: "tail" })
})

test("a place comes back in a transcript that loads less of the thread than it was left with", () => {
  clearRememberedTranscriptScroll()
  const left = transcriptLandingEpoch([human("u1"), work("a1"), signOff("s1"), work("a2")], AT, AT)
  rememberTranscriptScroll("t", { epoch: left, followingTail: false, anchor: { rowKey: "a1", viewportTop: -24 }, openFolds: NONE })
  const short = [work("a1"), signOff("s1"), work("a2")]
  assert.deepEqual(resolveRememberedTranscriptScroll("t", transcriptLandingEpoch(short, AT, AT), ROWS), { kind: "anchor", index: 2, anchor: { rowKey: "a1", viewportTop: -24 } })
  assert.equal(resolveRememberedTranscriptScroll("t", transcriptLandingEpoch(short, LATER, AT), ROWS), null, "the board says the thread moved")
  assert.equal(resolveRememberedTranscriptScroll("t", transcriptLandingEpoch(short, AT, LATER), ROWS), null, "or that the human wrote")
})

test("a place on a row that has folded since comes back to the fold that holds it", () => {
  clearRememberedTranscriptScroll()
  const messages = [human("u1"), work("a1"), work("a2"), work("a3"), signOff("s1"), human("u2"), signOff("s2")]
  const epoch = transcriptLandingEpoch(messages, AT, AT)
  const rows = [
    { key: "head-anchor", kind: "head-anchor" },
    { key: "u1", kind: "message", messageIndex: 0 },
    { key: "a1", kind: "message", messageIndex: 1 },
    { key: "fold:a2", kind: "fold" },
    { key: "s1", kind: "message", messageIndex: 4 },
    { key: "u2", kind: "message", messageIndex: 5 },
    { key: "s2", kind: "message", messageIndex: 6 },
  ]
  const back = (rowKey: string, viewportTop: number, message: string) => {
    rememberTranscriptScroll("t", { epoch, followingTail: false, anchor: { rowKey, viewportTop }, openFolds: NONE, message })
    return resolveRememberedTranscriptScroll("t", epoch, rows, messages)
  }
  assert.deepEqual(back("a3", -155, "a3"), { kind: "anchor", index: 3, anchor: { rowKey: "fold:a2", viewportTop: 0 } })
  assert.deepEqual(back("questions:s1", 40, "s1"), { kind: "anchor", index: 4, anchor: { rowKey: "s1", viewportTop: 40 } }, "a question gone from under a message comes back to that message")
  assert.equal(back("gone", 0, "gone"), null)
})

test("a read reaches back to the message a place is at, unless the board says the place is gone", () => {
  clearRememberedTranscriptScroll()
  const epoch = transcriptLandingEpoch([human("u1"), work("a1")], AT, AT)
  assert.equal(rememberedTranscriptMessage("t", undefined), undefined)
  rememberTranscriptScroll("t", { epoch, followingTail: false, anchor: { rowKey: "fold:a1", viewportTop: 0 }, openFolds: NONE, message: "u1" })
  assert.equal(rememberedTranscriptMessage("t", undefined), "u1", "before the board has loaded")
  assert.equal(rememberedTranscriptMessage("t", { lastActivityAt: AT, lastHumanAt: AT }), "u1")
  assert.equal(rememberedTranscriptMessage("t", { lastActivityAt: LATER, lastHumanAt: AT }), undefined)
  rememberTranscriptScroll("t", { epoch, followingTail: true, anchor: null, openFolds: NONE, tailKey: "a1", message: "a1" })
  assert.equal(rememberedTranscriptMessage("t", { lastActivityAt: LATER, lastHumanAt: AT }), "a1", "a reader on the tail comes back to what arrived under it")
  assert.equal(rememberedTranscriptMessage("t", { lastActivityAt: LATER, lastHumanAt: LATER }), undefined)
})
