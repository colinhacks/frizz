// The browser suite's own classification, run in the ORDINARY suite. `nub run test:e2e` refuses to run
// anything while an e2e file that drives the real app is missing from its NEEDS_REAL_STACK list (or a
// listed one has become a fixture test), and that suite is not part of the gate run before a commit. So a
// file landed unlisted on 2026-11-29 and the browser suite stopped for everyone, with every commit's
// `nub run test` green. This puts the same check where every commit meets it.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = dirname(dirname(fileURLToPath(import.meta.url)))

test("every e2e file is classified: a fixture test the browser suite runs, or one listed as needing a real stack", () => {
  const run = spawnSync(process.execPath, [join(root, "scripts/e2e-web.mjs"), "--check"], { cwd: root, encoding: "utf8" })
  assert.equal(run.status, 0, run.stderr || run.stdout)
  assert.match(run.stdout, /^\d+ e2e files run against a fixture vite; \d+ need a real stack$/m)
})
