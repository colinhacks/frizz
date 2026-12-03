import { test } from "node:test"
import assert from "node:assert/strict"
import { phoneQueueEmptyLine } from "./phoneLists.ts"

test("the empty Queue's line under the shelf says 'else' while a pinned ask is queued", () => {
  assert.equal(phoneQueueEmptyLine("all", 0), "Nothing queued.")
  assert.equal(phoneQueueEmptyLine("all", 1), "Nothing else queued.")
  assert.equal(phoneQueueEmptyLine("asks", 0), "Nothing needs you.")
  assert.equal(phoneQueueEmptyLine("asks", 2), "Nothing else needs you.")
})
