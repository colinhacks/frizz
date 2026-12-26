import { test } from "node:test"
import assert from "node:assert/strict"
import { QueryClient } from "@tanstack/react-query"
import { diffJson, heldWindowSplice, type BoardDelta, type ThreadView, type TranscriptMessage, type TranscriptPage } from "@frizz/shared"
import { cachedMessages, expandBoardDelta, TranscriptTails } from "./wirePatch.ts"
import { keyThread, unkeyThread } from "./consoleFeed.ts"
import { writeTranscriptPush } from "./transcript-push.ts"
import { clearRememberedTranscriptScroll, rememberTranscriptScroll } from "../lib/transcriptScrollMemory.ts"

const msg = (text: string): TranscriptMessage => ({ role: "assistant", text, tools: [], parts: [] })
const thread = (id: string, over: Partial<ThreadView> = {}): ThreadView =>
  ({ id, title: id, status: "active", runtime: "turn-idle", dependsOn: [], ...over }) as unknown as ThreadView

test("a tail is spliced onto the window this socket last received, and refused against any other", () => {
  const tails = new TranscriptTails()
  const first = [msg("a"), msg("b"), msg("c")]
  tails.whole("t", first)
  const rebuilt = tails.tail({ t: "transcript-tail", slug: "t", from: 3, drop: 1, keep: 2, messages: [msg("d")] })
  assert.deepEqual(rebuilt, [msg("b"), msg("c"), msg("d")])
  assert.equal(rebuilt![0], first[1], "a kept message is the object already held")
  assert.deepEqual(tails.tail({ t: "transcript-tail", slug: "t", from: 3, drop: 0, keep: 3, messages: [msg("e")] }), [msg("b"), msg("c"), msg("d"), msg("e")])
  // Made against a window of another length: refused, and the slug is held no longer.
  assert.equal(tails.tail({ t: "transcript-tail", slug: "t", from: 9, drop: 0, keep: 1, messages: [] }), null)
  assert.equal(tails.tail({ t: "transcript-tail", slug: "t", from: 4, drop: 0, keep: 1, messages: [] }), null)
  assert.equal(tails.tail({ t: "transcript-tail", slug: "never", from: 0, drop: 0, keep: 0, messages: [] }), null)
  tails.whole("u", [msg("x")])
  tails.forget("u")
  assert.equal(tails.size, 0)
})

test("the window held for the next tail is the cache's own messages, not a second copy of them", () => {
  // The cache keeps the previous object of every unchanged message (preserveMessageIdentity), so a window
  // held as the socket parsed it was the whole transcript twice over for every live thread.
  const src = (id: string, text: string): TranscriptMessage => ({ ...msg(text), sourceId: id })
  const qc = new QueryClient()
  qc.setQueryData(["transcript", "t"], { messages: [src("1", "a"), src("2", "b"), src("3", "c")] })
  const read = cachedMessages(qc, "t")!
  const tails = new TranscriptTails()
  const wire = [src("1", "a"), src("2", "b"), src("3", "c")]
  tails.whole("t", wire)
  writeTranscriptPush(qc, "t", { t: "transcript", slug: "t", messages: wire })
  assert.equal(cachedMessages(qc, "t")![1], read[1], "precondition: the cache kept its own object for an unchanged message")
  tails.adopt("t", cachedMessages(qc, "t"))

  const rebuilt = tails.tail({ t: "transcript-tail", slug: "t", from: 3, drop: 1, keep: 2, messages: [src("4", "d")] })!
  assert.deepEqual(rebuilt, [src("2", "b"), src("3", "c"), src("4", "d")], "the splice reads positions, which adopting kept")
  assert.equal(rebuilt[0], read[1], "a kept message is the cache's object")
  assert.equal(rebuilt[1], read[2])

  // A message the cache holds with other content keeps the window's own object: only an equal one is swapped.
  const held = tails.tail({ t: "transcript-tail", slug: "t", from: 3, drop: 0, keep: 3, messages: [] })!
  tails.adopt("t", [held[0]!, { ...held[1]!, text: "edited" }, held[2]!])
  const after = tails.tail({ t: "transcript-tail", slug: "t", from: 3, drop: 0, keep: 3, messages: [] })!
  assert.equal(after[1], held[1])
})

test("a patched delta is expanded into whole upserts against the views held, or refused", () => {
  const before = thread("a", { activity: "Reading", agents: [] } as Partial<ThreadView>)
  const after = thread("a", { activity: "Writing", agents: [] } as Partial<ThreadView>)
  const fresh = thread("b")
  const event: BoardDelta = { type: "board-delta", seq: 2, bootId: "x", upserts: [fresh], removed: [], patches: [{ id: "a", ops: diffJson(before, after) as unknown[][] }] }
  const whole = expandBoardDelta(event, (id) => (id === "a" ? before : undefined))
  assert.ok(whole)
  assert.equal(whole.patches, undefined)
  assert.deepEqual(whole.upserts, [fresh, after])
  assert.equal(expandBoardDelta(event, () => undefined), null, "no view held: the board is read again")
  const plain: BoardDelta = { type: "board-delta", seq: 2, bootId: "x", upserts: [fresh], removed: [] }
  assert.equal(expandBoardDelta(plain, () => undefined), plain)
})

test("on the Console a patch is applied to the thread as its project holds it, then keyed again", () => {
  const before = thread("a", { dependsOn: ["b"], parentSlug: "p", activity: "Reading" } as Partial<ThreadView>)
  const after = thread("a", { dependsOn: ["b", "c"], parentSlug: "p", activity: "Writing" } as Partial<ThreadView>)
  const keyed = keyThread("proj", before)
  assert.deepEqual(unkeyThread(keyed), before)
  const event: BoardDelta = { type: "board-delta", seq: 2, bootId: "x", upserts: [], removed: [], patches: [{ id: "a", ops: diffJson(before, after) as unknown[][] }] }
  const whole = expandBoardDelta(event, (slug) => (slug === "a" ? unkeyThread(keyed) : undefined))
  assert.ok(whole)
  assert.deepEqual(keyThread("proj", whole.upserts[0]!), keyThread("proj", after))
})

// A CLAIM REACHES THE WINDOW'S HEAD. The server's latest window is up to 300 messages, extended by up to
// 100 to keep the human's ask, with earlier instructions before it and pinned background cards after
// (server transcript.ts latestTranscriptWindow). A claim that names only the last 300 misses that head
// and reuses nothing: the whole window again for a thread that did not move.
test("a claim names a long window whole, pinned cards included, and the server's splice keeps all of it", () => {
  const at = (i: number, over: Partial<TranscriptMessage> = {}) => ({ role: "assistant", text: `m${i}`, tools: [], parts: [], sourceId: `s${i}`, ...over }) as TranscriptMessage
  const window = [
    at(0, { role: "user", agentInstruction: true } as Partial<TranscriptMessage>),
    ...Array.from({ length: 398 }, (_, i) => at(i + 1)),
    at(999, { pinnedFromSourceId: "s-early", sourceId: "pinned:s-early" }),
  ]
  const tails = new TranscriptTails()
  const held = tails.claim("t", [...window, { ...at(1000), queued: true } as TranscriptMessage])!
  assert.equal(held.length, window.length, "every message the server sent, and not the page's own bubble")
  const parts = window.map((m) => JSON.stringify(m))
  assert.deepEqual(heldWindowSplice(held, parts), { drop: 0, keep: window.length })
  // What the tail is spliced onto is the window named.
  const rebuilt = tails.tail({ t: "transcript-tail", slug: "t", from: window.length, drop: 0, keep: window.length, messages: [] })
  assert.deepEqual(rebuilt, window)
})

test("a phone's subscription asks for the recent window from where its own begins, and a desktop's never does", () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "window")
  const layout = (phone: boolean) => Object.defineProperty(globalThis, "window", { configurable: true, value: { matchMedia: () => ({ matches: phone }) } })
  const sub = (cached?: Partial<TranscriptPage>, recent = true) => {
    const qc = new QueryClient()
    if (cached) qc.setQueryData(["transcript", "acme~t"], cached)
    return new TranscriptTails().sub("t", qc, "acme~t", { held: false, recent })
  }
  const plain = { t: "sub", topic: "transcript", slug: "t" }
  const page = { messages: [], transcriptKey: "k", hasEarlier: true, beforeCursor: "c-1" }
  try {
    layout(true)
    assert.deepEqual(sub(), { ...plain, recent: true })
    const at = "2026-11-27T10:00:00.000Z"
    rememberTranscriptScroll("acme~t", { epoch: { steerKey: "u1", latestSignOffKey: undefined, activityAt: at, humanAt: at }, followingTail: false, anchor: { rowKey: "a1", viewportTop: 0 }, openFolds: new Set(), message: "a1" })
    assert.deepEqual(sub(), { ...plain, recent: { through: "a1" } }, "with nothing held, back to where the reader left it")
    assert.deepEqual(sub(page), { ...plain, recent: "c-1" })
    assert.deepEqual(sub({ ...page, hasEarlier: false, beforeCursor: null }), plain, "a page holding the thread from its start asks for all of it")
    assert.deepEqual(sub(page, false), plain, "a server from before the field is not sent it")
    layout(false)
    assert.deepEqual(sub(page), plain)
  } finally {
    clearRememberedTranscriptScroll()
    if (saved) Object.defineProperty(globalThis, "window", saved)
    else delete (globalThis as { window?: unknown }).window
  }
})
