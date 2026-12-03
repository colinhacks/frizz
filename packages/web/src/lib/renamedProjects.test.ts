import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import { noteProjectRenamed, renamedPath, renamedSlug, resetRenamedProjects } from "./renamedProjects.ts"

beforeEach(() => resetRenamedProjects())

test("a renamed slug answers its new one, and nothing else does", () => {
  noteProjectRenamed("app", "widgets")
  assert.equal(renamedSlug("app"), "widgets")
  assert.equal(renamedSlug("widgets"), null)
  assert.equal(renamedSlug("other"), null)
})

test("a second rename re-points the first, so every old slug lands on the latest", () => {
  noteProjectRenamed("app", "widgets")
  noteProjectRenamed("widgets", "gadgets")
  assert.equal(renamedSlug("app"), "gadgets")
  assert.equal(renamedSlug("widgets"), "gadgets")
})

test("renaming back makes the old slug live again rather than a loop", () => {
  noteProjectRenamed("app", "widgets")
  noteProjectRenamed("widgets", "app")
  assert.equal(renamedSlug("app"), null)
  assert.equal(renamedSlug("widgets"), "app")
})

test("the path keeps everything after the project's segment, and leaves another project's alone", () => {
  assert.equal(renamedPath("/project/app", "app", "widgets"), "/project/widgets")
  assert.equal(renamedPath("/project/app/status/archived", "app", "widgets"), "/project/widgets/status/archived")
  assert.equal(renamedPath("/project/apple", "app", "widgets"), "/project/apple")
  assert.equal(renamedPath("/", "app", "widgets"), "/")
})
