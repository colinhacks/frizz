import { test } from "node:test"
import assert from "node:assert/strict"
import type { ThreadView } from "@frizz/shared"
import { displayTitle, SPINNING_UP_TITLE } from "@frizz/shared"
import { handleFor, registerThreadHandleSource, resolveThreadHandle, threadHandle, titleTail } from "./threadHandle.ts"

const thread = (id: string, number: number | undefined, title: string) =>
  ({ id, number, title, titleLocked: true, spawnedAt: "2026-12-01T00:00:00.000Z", backend: "claude", runtime: "turn-idle" }) as unknown as ThreadView

function board(threads: ThreadView[]): void {
  registerThreadHandleSource({ bySlug: (id) => threads.find((t) => t.id === id), all: () => threads })
}

test("a numbered thread's address is its number and its current title, not its slug", () => {
  const t = thread("i-d-like-to-improve-the-add", 142, "Improve the add-project flow")
  assert.equal(handleFor(t), "142-improve-the-add-project-flow")
  assert.equal(handleFor(thread("frizz~i-d-like-to-improve-the-add", 142, "Improve the add-project flow")), "frizz~142-improve-the-add-project-flow")
  // CONTROL — no number (a legacy file thread, an older server): the slug, as before.
  assert.equal(handleFor(thread("legacy-thread", undefined, "Legacy")), "legacy-thread")
})

test("the title part is cut at a word, and dropped when nothing of it survives", () => {
  assert.equal(titleTail("Thread slugs and the URL scheme"), "thread-slugs-and-the-url-scheme")
  const long = titleTail("Make the board's queue keep its order while every project's deltas arrive one after another")
  assert.ok(long.length <= 48, long)
  assert.ok(!long.endsWith("-"), long)
  assert.ok("make-the-board-s-queue-keep-its-order-while-every-project".startsWith(long), long)
  assert.equal(titleTail("…"), "")
  assert.equal(handleFor(thread("x", 7, "…")), "7")
})

test("an address resolves by number, whatever title it was minted with", () => {
  board([thread("i-d-like-to-improve-the-add", 142, "Improve the add-project flow"), thread("other", 3, "Other")])
  assert.equal(resolveThreadHandle("142-improve-the-add-project-flow"), "i-d-like-to-improve-the-add")
  assert.equal(resolveThreadHandle("142-an-older-title"), "i-d-like-to-improve-the-add")
  assert.equal(resolveThreadHandle("142"), "i-d-like-to-improve-the-add")
  assert.equal(threadHandle("i-d-like-to-improve-the-add"), "142-improve-the-add-project-flow")
  // A token nothing on the board answers to is left as it is, to be placed once the board can.
  assert.equal(resolveThreadHandle("999-gone"), "999-gone")
  assert.equal(threadHandle("unknown"), "unknown")
})

test("an old slug link still opens its thread, even one that reads like a number", () => {
  board([thread("2026-roadmap", 5, "Roadmap"), thread("plain", 2026, "Plain")])
  // The slug wins: `/thread/2026-roadmap` was minted for that thread, not for thread #2026.
  assert.equal(resolveThreadHandle("2026-roadmap"), "2026-roadmap")
  assert.equal(resolveThreadHandle("2026-plain"), "plain")
  assert.equal(resolveThreadHandle("i-d-like"), "i-d-like")
})

test("on the Console a number is looked up in its key's project, and a bare one in none", () => {
  board([thread("frizz~fix-it", 4, "Fix it"), thread("nub~other", 4, "Other")])
  assert.equal(resolveThreadHandle("nub~4-other"), "nub~other")
  assert.equal(resolveThreadHandle("frizz~4"), "frizz~fix-it")
  assert.equal(resolveThreadHandle("4-fix-it"), "4-fix-it")
  assert.equal(resolveThreadHandle("frizz~fix-it"), "frizz~fix-it")
})

test("a placeholder title stays out of the address: the bare number until a real title arrives", () => {
  // A new thread whose title is still provisional reads "Spinning up a thread…".
  const provisional = { ...thread("i-d-like", 9, "I'd like…"), titleLocked: false, titleAuto: true, runtime: "running", spawnedAt: new Date().toISOString() } as unknown as ThreadView
  assert.equal(displayTitle(provisional), SPINNING_UP_TITLE)
  assert.equal(handleFor(provisional), "9")
  // A title that falls back to the slug would put the prompt's opening words back in the address.
  const slugTitled = { ...thread("i-d-like", 9, ""), titleLocked: false, titleAuto: false } as unknown as ThreadView
  assert.equal(displayTitle(slugTitled), "i-d-like")
  assert.equal(handleFor(slugTitled), "9")
})
