import assert from "node:assert/strict"
import { test } from "node:test"
import { bootViewTitle, preparedTarget } from "./boot-view.ts"

// The board reads what an update gets ready back out of the launcher's prepare title, so the reading has
// to invert the spelling for every title the launcher can write, whatever the words are.
test("a prepare title reads back as the release or commit it names, and whether it is a build", () => {
  for (const build of [false, true]) {
    for (const version of [undefined, "0.5.0", "a1b2c3d-dirty", "1.0.0 beta"]) {
      assert.deepEqual(preparedTarget(bootViewTitle("prepare", version, build)), { build, ...(version ? { version } : {}) })
    }
  }
  assert.deepEqual(preparedTarget("Something else entirely"), { build: false })
})
