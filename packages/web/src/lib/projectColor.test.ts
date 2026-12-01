import assert from "node:assert/strict"
import test from "node:test"
import { PROJECT_COLORS } from "@frizz/shared"
import { projectColorValue, projectRingWidth } from "./projectColor.ts"

test("a project with no color, or a name this build does not list, draws no marker", () => {
  assert.equal(projectColorValue({}), undefined)
  assert.equal(projectColorValue({ color: undefined }), undefined)
  // A newer server's name, reaching an older page: nothing, never `var(--project-chartreuse)`.
  assert.equal(projectColorValue({ color: "chartreuse" as never }), undefined)
})

test("a listed color names its theme variable, never a value", () => {
  for (const color of PROJECT_COLORS) assert.equal(projectColorValue({ color }), `var(--project-${color})`)
})

test("the ring is 1.5px on a row mark and 2px on the rail's square", () => {
  assert.equal(projectRingWidth(13), 1.5)
  assert.equal(projectRingWidth(16), 1.5)
  assert.equal(projectRingWidth(34), 2)
  assert.equal(projectRingWidth(40), 2)
})
