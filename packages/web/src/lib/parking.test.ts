import assert from "node:assert/strict"
import test from "node:test"
import { hiddenTime, PARK_AFTER_MS } from "./parking.ts"
import { fillAddress } from "./parkedTab.ts"
import { isKept } from "./unsavedText.ts"

const MINUTE = 60_000

test("a tab hidden at work reaches the parking time, and one whose machine slept does not", () => {
  let hidden = 0
  let looks = 0
  while (hidden < PARK_AFTER_MS) {
    hidden = hiddenTime(hidden, 5 * MINUTE)
    looks++
  }
  assert.equal(looks, 18, "ninety minutes of looks, five minutes apart")
  // A laptop closed for the night, opened on the tab that was in front: the first look comes nine hours late.
  assert.ok(hiddenTime(0, 9 * 60 * MINUTE) < PARK_AFTER_MS / 2, "a night asleep counts for no more than two looks")
  assert.equal(hiddenTime(7, -5 * MINUTE), 7, "a clock set back takes nothing off")
})

test("parking comes before Memory Saver's one look at two hours, the only one it takes", () => {
  assert.ok(PARK_AFTER_MS + 10 * MINUTE < 120 * MINUTE)
})

test("typed text counts as kept only where storage spells it, in the JSON drafts are written in", () => {
  const drafts = JSON.stringify({ version: 1, entries: { "thread:a": { value: 'say "hi"\nthen stop', touchedAt: 1 } } })
  assert.equal(isKept('say "hi"\nthen stop', [drafts]), true)
  assert.equal(isKept('say "hi"\nthen stop now', [drafts]), false)
  assert.equal(isKept("a new name", [drafts, "dark"]), false)
})

test("a thread's address is filled in on a project's page and on the Console", () => {
  assert.equal(fillAddress("/project/{project}?thread={slug}", { project: "acme", slug: "fix-auth" }), "/project/acme?thread=fix-auth")
  assert.equal(fillAddress("/console?thread={project}~{slug}", { project: "acme", slug: "fix-auth" }), "/console?thread=acme~fix-auth")
})
