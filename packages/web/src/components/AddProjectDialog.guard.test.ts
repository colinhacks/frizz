import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"

// ADDING A PROJECT IS ONE FLOW, IN AddProjectDialog.tsx (useAddProject), and every "Add a project" control
// draws from it: the grid's tile and empty-machine card, the rail's dotted square, the phone lists' first
// row. Until 2026-11-30 the rail and the grid each carried a copy of the picker-then-dialog flow, and the
// phone's row was about to add a third: the copies already differed in whether the control waited on an open
// panel, and none stopped offering an add to a read-and-answer session, which the server refuses.
//
// If this fails on your change, the control you are adding takes `useAddProject()` and renders its `dialog`.

const src = fileURLToPath(new URL("../", import.meta.url))
const sources = new Map(globSync("**/*.{ts,tsx}", { cwd: src })
  .map((file) => file.split("\\").join("/"))
  .filter((file) => !/\.test\.tsx?$/.test(file) && !/-fixture\.tsx$/.test(file))
  .map((file) => [file, readFileSync(`${src}/${file}`, "utf8")]))
const filesWith = (pattern: RegExp) => [...sources].filter(([, text]) => pattern.test(text)).map(([file]) => file).sort()

test("the folder picker and the add are called from AddProjectDialog.tsx alone", () => {
  for (const call of [/rpc\.projectPick\(/, /rpc\.projectPickWarm\(/, /rpc\.projectAdd\(/]) {
    assert.deepEqual(filesWith(call), ["components/AddProjectDialog.tsx"], `${call.source}: take useAddProject() instead`)
  }
})

test("the three places that add a project each draw from the hook", () => {
  // The scan above is only worth its answer while it reads them: a glob that stopped matching would pass it.
  assert.deepEqual(filesWith(/useAddProject\(/), ["components/AddProjectDialog.tsx", "components/MobileProjectRows.tsx", "components/ProjectGrid.tsx", "components/ProjectRail.tsx"])
})
