import assert from "node:assert/strict"
import { test } from "node:test"
import { boardLabelHues, labelHue, passesLabelFilter } from "./threadLabels.ts"

test("each label on a board wears its own hue, and a label keeps its name's hue when nothing else claims it", () => {
  // The seven labels of the first board shot, where hashing alone gave "server" and "docs" one amber.
  const names = ["bug", "ui", "release", "server", "docs", "phone", "security"]
  const hues = boardLabelHues(names)
  assert.equal(new Set(names.map((n) => hues.get(n))).size, names.length)
  assert.equal(boardLabelHues(["bug"]).get("bug"), labelHue("bug"))
})

test("the filter shows a thread carrying any picked label, and every thread when none is picked", () => {
  assert.equal(passesLabelFilter({ labels: ["bug"] }, []), true)
  assert.equal(passesLabelFilter({}, []), true)
  assert.equal(passesLabelFilter({ labels: ["ui"] }, ["bug", "ui"]), true)
  assert.equal(passesLabelFilter({ labels: ["docs"] }, ["bug", "ui"]), false)
  assert.equal(passesLabelFilter({}, ["bug"]), false)
})
