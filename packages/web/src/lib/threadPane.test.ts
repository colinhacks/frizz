import assert from "node:assert/strict"
import { test } from "node:test"
import { nextQueuedAfter, publishPaneQueue } from "./threadPane.ts"

// The desktop pane's half of the triage loop's pin rule (lib/mobileTriage `nextThreadNeedingYou`): moving on
// from a Queue row never brings up a pinned thread, wrapping included; moving on from a pin walks the rest.
test("moving on from a Queue row skips the pinned band, and from a pin walks the list", () => {
  publishPaneQueue(["pin-a", "pin-b", "q1", "q2"], ["pin-a", "pin-b"])
  assert.equal(nextQueuedAfter("q1"), "q2")
  assert.equal(nextQueuedAfter("q2"), "q1", "wraps to the first Queue row, not the first pin")
  assert.equal(nextQueuedAfter("pin-a"), "pin-b")
  assert.equal(nextQueuedAfter("pin-b"), "q1")
  publishPaneQueue(["pin-a", "q1"], ["pin-a"])
  assert.equal(nextQueuedAfter("q1"), null, "the last Queue row closes the pane rather than open a pin")
  publishPaneQueue(["pin-a", "q1", "q2"])
  assert.equal(nextQueuedAfter("q2"), "pin-a", "control: with no pins named, the wrap reaches the top row")
  publishPaneQueue([])
})
