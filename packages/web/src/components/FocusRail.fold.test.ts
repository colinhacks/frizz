import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { WaitGrid } from "./AwaitingBackgroundCard.tsx"
import { toggleChangesFold } from "./FocusRail.tsx"

test("a single Changes checkout persists its fold directly", () => {
  const folded = toggleChangesFold(["/repo/.frizz/worktrees/a"], "/repo/.frizz/worktrees/a", {}, false)
  assert.equal(folded.nextDefault, true)
  assert.deepEqual(folded.overrides, {})

  const opened = toggleChangesFold(["/repo/.frizz/worktrees/a"], "/repo/.frizz/worktrees/a", { "/repo/.frizz/worktrees/a": true }, false)
  assert.equal(opened.nextDefault, false)
  assert.deepEqual(opened.overrides, {})
})

test("multiple Changes checkouts toggle independently and only persist once they agree", () => {
  const roots = ["/repo/.frizz/worktrees/a", "/repo/.frizz/worktrees/b"]

  // Folding A leaves B expanded and does not flip the shared default.
  const step1 = toggleChangesFold(roots, roots[0], {}, false)
  assert.deepEqual(step1.overrides, { [roots[0]]: true, [roots[1]]: false })
  assert.equal(step1.nextDefault, undefined)

  // Folding B now makes both folded, so the shared default catches up.
  const step2 = toggleChangesFold(roots, roots[1], step1.overrides, false)
  assert.deepEqual(step2.overrides, { [roots[0]]: true, [roots[1]]: true })
  assert.equal(step2.nextDefault, true)

  // Opening A leaves B folded.
  const step3 = toggleChangesFold(roots, roots[0], step2.overrides, true)
  assert.deepEqual(step3.overrides, { [roots[0]]: false, [roots[1]]: true })
  assert.equal(step3.nextDefault, undefined)
})

test("collapsible wait-group headings hug their content so empty rail space does not hover-tint them", () => {
  const html = renderToStaticMarkup(
    createElement(WaitGrid, {
      divider: false,
      groups: [
        { head: "Pull requests", rows: [createElement("div", { key: "pr" }, "pr")] },
        { head: "Changes in check-evolution-note", count: 500, collapsed: true, onToggle: () => {}, rows: [createElement("div", { key: "1" }, "row")] },
        { head: "Scratch files", count: 4, collapsed: true, onToggle: () => {}, rows: [createElement("div", { key: "2" }, "row")] },
      ],
    }),
  )
  const buttons = [...html.matchAll(/<button[^>]*class="([^"]+)"[^>]*>/g)].map((m) => m[1])
  assert.equal(buttons.length, 2)
  assert.equal(buttons[0], buttons[1], "both collapsible headings wear the exact same classes")
  assert.match(buttons[0], /\bself-start\b/)
  assert.match(buttons[0], /\btext-muted-45\b/)
})
