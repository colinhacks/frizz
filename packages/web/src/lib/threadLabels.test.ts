import assert from "node:assert/strict"
import { test } from "node:test"
import { labelsOnArrival, labelsParam, labelsQuery } from "./labelFilter.ts"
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

test("the address spells the filter with its comma, reads it back in one order, and ignores what no label can be", () => {
  assert.equal(labelsQuery(["bug", "needs review"]), "labels=bug,needs%20review")
  assert.equal(labelsQuery([]), "")
  assert.deepEqual(labelsParam("?thread=a&labels=ui,bug,needs%20review"), ["bug", "needs review", "ui"])
  assert.deepEqual(labelsParam("?labels=bug,,bug, "), ["bug"])
  assert.deepEqual(labelsParam("?labels=bug%2Cui"), ["bug", "ui"])
  assert.deepEqual(labelsParam("?thread=a"), [])
})

test("a page keeps its filter through its own moves on one board, and takes the address's on a load, Back or Forward", () => {
  const held = { board: "/project/demo", labels: ["bug"] }
  assert.deepEqual(labelsOnArrival("?thread=a", "/project/demo", false, held), ["bug"])
  assert.deepEqual(labelsOnArrival("?thread=a", "/project/demo", true, held), [])
  assert.deepEqual(labelsOnArrival("?labels=ui", "/project/demo", false, held), ["ui"])
  assert.deepEqual(labelsOnArrival("", "/project/other", false, held), [])
  assert.deepEqual(labelsOnArrival("?labels=ui", "/project/other", true, held), ["ui"])
})
