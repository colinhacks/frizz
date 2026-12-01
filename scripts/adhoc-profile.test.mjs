import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { pinAdhocProfile } from "./lib/adhoc-profile.mjs"
import { readMachineDispatchPreferences, setDispatchPreference } from "../packages/server/src/dispatch-preferences.ts"
import { defaultSettings } from "../packages/server/src/settings.ts"
import { createStorage } from "../packages/server/src/storage.ts"

const sandbox = (t) => {
  const home = mkdtempSync(join(tmpdir(), "frizz-adhoc-profile-"))
  mkdirSync(join(home, ".frizz"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return home
}

// The server computes a default (OpenCode, on a signed-out machine that has it) only where none is saved.
test("a fresh sandbox has a saved Claude profile", (t) => {
  const home = sandbox(t)
  pinAdhocProfile(home)
  assert.equal(readMachineDispatchPreferences(home)?.backend, "claude")
})

test("a sandbox whose profile was chosen keeps it", (t) => {
  const home = sandbox(t)
  const storage = createStorage(join(home, "ui.db"), "p")
  t.after(() => storage.close())
  setDispatchPreference(storage, defaultSettings(), home, { field: "backend", value: "codex" })
  pinAdhocProfile(home)
  assert.equal(readMachineDispatchPreferences(home)?.backend, "codex")
})
