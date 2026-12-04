import assert from "node:assert/strict"
import test from "node:test"
import type { ThreadView, TranscriptMessage } from "@frizz/shared"
import { forkPointOption, forkPoints, withChosenPoint } from "./ForkThreadDialog.tsx"
import { asideForkPrompt } from "./AsideDialog.tsx"
import { forkDividerOf, withForkDividers } from "../lib/forkDividers.ts"
import type { ChatMessage } from "../hooks.ts"

const msg = (sourceId: string, role: "user" | "assistant", text: string, at?: string): ChatMessage =>
  ({ sourceId, role, text, tools: [], parts: [], ...(at ? { at } : {}) }) as ChatMessage

const transcript: TranscriptMessage[] = [
  msg("claude:s:0", "user", "Reply ALPHA"),
  msg("claude:s:10", "assistant", "ALPHA"),
  msg("claude:s:10#rest", "assistant", "Agent rested"),
  msg("claude:s:20", "user", "Now reply BETA"),
  msg("claude:s:30", "assistant", "BETA"),
  msg("claude:s:30#rest", "assistant", "Agent rested"),
]

test("the picker lists every finished turn and every message after one, newest first", () => {
  assert.deepEqual(forkPoints(transcript).map((p) => [p.label, p.at, p.excerpt, p.rewrite]), [
    ["After turn 2, the latest", "claude:s:30#rest", "BETA", undefined],
    ["Rewrite message 2", "claude:s:10#rest", "Now reply BETA", "Now reply BETA"],
    ["After turn 1", "claude:s:10#rest", "ALPHA", undefined],
  ])
  assert.deepEqual(forkPoints(transcript.slice(0, 2)), [], "no finished turn, nothing to fork from")
})

test("each picker row says what the turn was, so a long thread's hundred turns can be told apart", () => {
  assert.deepEqual(forkPoints(transcript).map(forkPointOption), ["After turn 2, the latest · BETA", "Rewrite message 2 · Now reply BETA", "After turn 1 · ALPHA"])
  const long = { at: "a", label: "After turn 37", excerpt: "x".repeat(80) }
  assert.equal(forkPointOption(long), `After turn 37 · ${"x".repeat(60)}…`)
  assert.equal(forkPointOption({ ...long, excerpt: "" }), "After turn 37")
})

test("a queued message is not a rewrite point: it has not reached the worker", () => {
  const queued = [...transcript.slice(0, 3), { ...msg("claude:s:20", "user", "Now reply BETA"), queued: true }] as ChatMessage[]
  assert.deepEqual(forkPoints(queued).map((p) => p.label), ["After turn 1, the latest"])
})

const thread = (over: Partial<ThreadView>) => ({ id: "t", ...over }) as ThreadView

test("a fork's copied messages fold into one line that opens its original", () => {
  const page = [
    msg("claude:f:0", "user", "Reply ALPHA", "2026-12-04T10:00:00.000Z"),
    msg("claude:f:10", "assistant", "ALPHA", "2026-12-04T10:00:05.000Z"),
    msg("claude:f:10#rest", "assistant", "Agent rested", "2026-12-04T10:00:05.000Z"),
    msg("claude:f:20", "user", "Reply GAMMA", "2026-12-04T10:05:00.000Z"),
  ]
  const fork = thread({ id: "f", forkedFrom: { slug: "orig", at: "claude:orig:10#rest", cutAt: "2026-12-04T10:00:05.000Z" } })
  const shown = withForkDividers(page, fork, [])
  assert.deepEqual(shown.map((m) => forkDividerOf(m) ?? m.text), [{ direction: "from", slug: "orig" }, "Reply GAMMA"])

  const later = withForkDividers(page.slice(3), fork, [])
  assert.deepEqual(later.map((m) => m.text), ["Reply GAMMA"], "a page that starts past the copy draws no line")

  const orphan = withForkDividers(page, thread({ id: "f", forkedFrom: { at: "claude:gone:10#rest", cutAt: "2026-12-04T10:00:05.000Z" } }), [])
  assert.deepEqual(forkDividerOf(orphan[0]), { direction: "from", slug: "" }, "an original that is gone still folds the copy")
})

test("the original draws ONE line under each turn forks were cut after, however many", () => {
  const fork = (id: string, at: string, spawnedAt: string, from = "t") => thread({ id, spawnedAt, forkedFrom: { slug: from, at, cutAt: "x" } })
  const forks = [
    fork("f2", "claude:s:10#rest", "2026-12-04T10:02:00.000Z"),
    fork("f1", "claude:s:10#rest", "2026-12-04T10:01:00.000Z"),
    fork("f3", "claude:s:30#rest", "2026-12-04T10:03:00.000Z"),
    fork("other", "claude:s:30#rest", "2026-12-04T10:04:00.000Z", "someone-else"),
  ]
  const shown = withForkDividers(transcript as ChatMessage[], thread({ id: "t" }), forks)
  assert.deepEqual(shown.map((m) => forkDividerOf(m) ?? m.sourceId), [
    "claude:s:0", "claude:s:10", "claude:s:10#rest",
    { direction: "into", slugs: ["f1", "f2"] },
    "claude:s:20", "claude:s:30", "claude:s:30#rest",
    { direction: "into", slugs: ["f3"] },
  ])

  const hundred = Array.from({ length: 100 }, (_, i) => fork(`f${i}`, "claude:s:10#rest", new Date(Date.UTC(2026, 11, 4, 10, i)).toISOString()))
  const crowded = withForkDividers(transcript as ChatMessage[], thread({ id: "t" }), hundred)
  const lines = crowded.map(forkDividerOf).filter((d) => d !== undefined)
  assert.equal(lines.length, 1, "a hundred forks of one turn are one line")
  assert.equal(lines[0]!.direction === "into" && lines[0]!.slugs.length, 100)
})

test("Fork from here asks the fork what the aside was asked, under the passage it was about", () => {
  assert.equal(asideForkPrompt("Why this value?", "RETRY_MS = 250\nexported"), "About this passage:\n\n> RETRY_MS = 250\n> exported\n\nWhy this value?")
  assert.equal(asideForkPrompt("  Where are you with this?  "), "Where are you with this?")
})

test("a turn chosen before the dialog opened stays chosen when the latest page no longer has it", () => {
  const page = forkPoints(transcript)
  assert.equal(withChosenPoint(page, "claude:s:10#rest"), page, "a turn on the page is picked from the page")
  const older = withChosenPoint(page, "claude:s:2#rest")
  assert.deepEqual(older[0], { at: "claude:s:2#rest", label: "The turn the aside read up to", excerpt: "" })
  assert.equal(older.length, page.length + 1)
  assert.equal(withChosenPoint(page, undefined), page)
})
