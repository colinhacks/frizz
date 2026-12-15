import assert from "node:assert/strict"
import test from "node:test"
import { arrowAction, type ArrowState } from "./arrowNav.ts"

// The arrow keys' model as one table (lib/arrowNav.ts arrowAction): which column takes which key, and the
// boxes and scrollers that keep theirs. The page layer that carries each action out is driven on a real stack
// by components/arrowNav.e2e.test.ts.

const at = (over: Partial<ArrowState>): ArrowState => ({
  key: "ArrowDown", column: "threads", on: "item", empty: false, atStart: false, atBottom: false, folded: false, repeat: false, ...over,
})

test("the sidebar's rows: ↑ and ↓ step, → opens, ← goes to the projects, and Enter stays the link's", () => {
  assert.deepEqual(arrowAction(at({ key: "ArrowDown" })), { kind: "step", delta: 1 })
  assert.deepEqual(arrowAction(at({ key: "ArrowUp" })), { kind: "step", delta: -1 })
  assert.deepEqual(arrowAction(at({ key: "ArrowRight" })), { kind: "open" })
  assert.deepEqual(arrowAction(at({ key: "ArrowLeft" })), { kind: "to-projects" })
  assert.deepEqual(arrowAction(at({ key: "Enter" })), { kind: "none" }, "a row's own link opens it, caret and all")
  // A control between the rows (a band's header) steps to the rows around it, and opens nothing.
  assert.deepEqual(arrowAction(at({ on: "other", key: "ArrowDown" })), { kind: "step", delta: 1 })
  assert.deepEqual(arrowAction(at({ on: "other", key: "ArrowRight" })), { kind: "none" })
})

test("the new-thread box hands ↓ to the first row only while it is empty", () => {
  assert.deepEqual(arrowAction(at({ on: "dispatch-box", key: "ArrowDown", empty: true })), { kind: "step", delta: 1 })
  assert.deepEqual(arrowAction(at({ on: "dispatch-box", key: "ArrowDown", empty: false })), { kind: "none" })
  for (const key of ["ArrowUp", "ArrowLeft", "ArrowRight", "Enter"] as const) {
    assert.deepEqual(arrowAction(at({ on: "dispatch-box", key, empty: true })), { kind: "none" }, `${key} moves the caret`)
  }
})

test("the projects: ↑ and ↓ move the focus, → and Enter open, ← is nothing", () => {
  const rail = (over: Partial<ArrowState>) => arrowAction(at({ column: "projects", ...over }))
  assert.deepEqual(rail({ key: "ArrowDown" }), { kind: "step", delta: 1 })
  assert.deepEqual(rail({ key: "ArrowRight" }), { kind: "open" })
  assert.deepEqual(rail({ key: "Enter" }), { kind: "open" })
  assert.deepEqual(rail({ key: "ArrowLeft" }), { kind: "none" })
  assert.deepEqual(rail({ on: "other", key: "Enter" }), { kind: "none" }, "the rail's own buttons keep Enter")
})

test("the thread: a box and a scroller keep their keys, and only the ones that would do nothing move on", () => {
  const thread = (over: Partial<ArrowState>) => arrowAction(at({ column: "thread", ...over }))
  assert.deepEqual(thread({ on: "prompt-box", key: "ArrowUp", empty: true }), { kind: "to-transcript", scroll: 0 })
  assert.deepEqual(thread({ on: "prompt-box", key: "ArrowUp", empty: false }), { kind: "none" }, "a line up in the draft")
  assert.deepEqual(thread({ on: "prompt-box", key: "ArrowLeft", empty: true, atStart: true }), { kind: "to-threads" })
  assert.deepEqual(thread({ on: "prompt-box", key: "ArrowLeft", empty: false, atStart: true }), { kind: "to-threads" }, "upper-left corner of a draft returns to the sidebar")
  assert.deepEqual(thread({ on: "prompt-box", key: "ArrowLeft", empty: false, atStart: false }), { kind: "none" }, "caret inside the draft moves left")
  assert.deepEqual(thread({ on: "prompt-box", key: "ArrowLeft", empty: false, atStart: true, repeat: true }), { kind: "none" }, "a held ← stops at the start of the draft")
  assert.deepEqual(thread({ on: "prompt-box", key: "ArrowRight", empty: true, atStart: true }), { kind: "none" })
  assert.deepEqual(thread({ on: "prompt-box", key: "ArrowDown", empty: true, atStart: true }), { kind: "none" })
  assert.deepEqual(thread({ on: "transcript", key: "ArrowLeft" }), { kind: "to-threads" })
  assert.deepEqual(thread({ on: "transcript", key: "ArrowDown" }), { kind: "none" }, "it scrolls")
  assert.deepEqual(thread({ on: "transcript", key: "ArrowUp", atBottom: true }), { kind: "none" })
  assert.deepEqual(thread({ on: "transcript", key: "ArrowDown", atBottom: true }), { kind: "to-prompt-box" })
  assert.deepEqual(thread({ on: "transcript", key: "ArrowDown", atBottom: true, repeat: true }), { kind: "none" }, "a held ↓ stops at the end")
  assert.deepEqual(thread({ on: "other", key: "ArrowLeft" }), { kind: "to-threads" })
  assert.deepEqual(thread({ on: "field", key: "ArrowLeft" }), { kind: "none" }, "a question's options keep their arrows")
})

test("nothing focused: the open row stands in, or the transcript full screen", () => {
  const rest = (over: Partial<ArrowState>) => arrowAction(at({ column: null, on: "other", ...over }))
  assert.deepEqual(rest({ key: "ArrowDown" }), { kind: "step", delta: 1 })
  assert.deepEqual(rest({ key: "ArrowUp", folded: true }), { kind: "to-transcript", scroll: -1 })
  assert.deepEqual(rest({ key: "ArrowLeft" }), { kind: "to-threads" })
  assert.deepEqual(rest({ key: "ArrowRight" }), { kind: "into-thread" })
  assert.deepEqual(rest({ key: "Enter" }), { kind: "none" }, "Enter at rest is the pane's open-first")
})
