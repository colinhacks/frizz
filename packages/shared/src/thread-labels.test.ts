import assert from "node:assert/strict"
import { test } from "node:test"
import { boardLabelCatalog, EditThreadLabelsInput, normalizeThreadLabel, sortThreadLabels, THREAD_LABEL_MAX, threadLabelProblem } from "./thread-labels.ts"

test("a label is folded to one spelling: lower case, whitespace collapsed", () => {
  assert.equal(normalizeThreadLabel("Bug"), "bug")
  assert.equal(normalizeThreadLabel("  Needs   Repro \n"), "needs repro")
  assert.equal(normalizeThreadLabel("Ünïcode"), "ünïcode")
  assert.equal(normalizeThreadLabel("x".repeat(THREAD_LABEL_MAX)), "x".repeat(THREAD_LABEL_MAX))
})

test("a name that cannot be a label is refused, with the reason a caller shows", () => {
  for (const raw of ["", "   ", "a,b", "tab\there-is-fine-but-\u0007-is-not", "x".repeat(THREAD_LABEL_MAX + 1)]) {
    assert.equal(normalizeThreadLabel(raw), null, JSON.stringify(raw))
  }
  assert.match(threadLabelProblem("a,b"), /comma/)
  assert.match(threadLabelProblem("x".repeat(40)), /longer than 32/)
  assert.match(threadLabelProblem("  "), /needs a name/)
})

test("a thread's labels are alphabetical and each once; the board's catalog is most-used first", () => {
  assert.deepEqual(sortThreadLabels(["ui", "bug", "ui"]), ["bug", "ui"])
  assert.deepEqual(boardLabelCatalog([{ labels: ["ui", "bug"] }, { labels: ["bug"] }, {}, { labels: ["docs"] }]), [
    { name: "bug", count: 2 },
    { name: "docs", count: 1 },
    { name: "ui", count: 1 },
  ])
})

test("an edit names only what it adds and removes", () => {
  assert.equal(EditThreadLabelsInput.safeParse({ slug: "x", add: ["bug"] }).success, true)
  assert.equal(EditThreadLabelsInput.safeParse({ slug: "x", labels: ["bug"] }).success, false)
})
