import { test } from "node:test"
import assert from "node:assert/strict"
import { parseThreadCommand, withThreadCommands } from "./threadCommands.ts"

test("/fork and /btw take the words after them, and nothing else is one", () => {
  assert.deepEqual(parseThreadCommand("/fork try SQLite instead"), { name: "fork", text: "try SQLite instead" })
  assert.deepEqual(parseThreadCommand("  /btw which line sets the wait?\nand why?  "), { name: "btw", text: "which line sets the wait?\nand why?" })
  assert.deepEqual(parseThreadCommand("/btw"), { name: "btw", text: "" })
  assert.deepEqual(parseThreadCommand("/fork "), { name: "fork", text: "" })
  assert.equal(parseThreadCommand("/forked the repo"), null)
  assert.equal(parseThreadCommand("/btwx"), null)
  assert.equal(parseThreadCommand("please /fork this"), null)
  assert.equal(parseThreadCommand("/review"), null)
})

test("the typeahead lists Frizz's two first, and drops a harness command of the same name", () => {
  const listed = withThreadCommands([{ name: "review", description: "" }, { name: "btw", description: "the harness's own" }])
  assert.deepEqual(listed.map((s) => s.name), ["fork", "btw", "review"])
})
