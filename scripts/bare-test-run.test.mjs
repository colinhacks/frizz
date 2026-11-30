import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

// A bare `nub --test` (or `node --test`) with no files named runs everything node's DEFAULT patterns
// match, not the suite's globs in scripts/run-tests.mjs. So any file whose name happens to fit one of
// those patterns is executed as a test by a worker who forgot the file argument, or whose `$f` came
// out empty. scripts/dev-test.mjs fit `*-test`: it started a real dev server against the real HOME,
// and on 2026-11-30 that registered a since-removed worktree as a project in the live Frizz
// (colinhacks/frizz#119). The suite's own helpers fit `test-*` until they moved to scripts/test-guard/.
//
// So the rule is a shape: every file a bare run would execute is named `*.test.*`, and a script that
// is not a test takes a name no default pattern matches.

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

// Node's own default, `kDefaultPattern` in lib/internal/test_runner/utils.js (v26). Globbed the way the
// runner globs it: node_modules excluded, and `**` skips dot-directories such as .frizz/worktrees/.
const NODE_DEFAULT = "**/{test,test/**/*,test-*,*[._-]test}.{js,mjs,cjs,ts,mts,cts}"
const isTest = (file) => /\.test\.[cm]?[jt]s$/.test(file)

const picked = fs.globSync(NODE_DEFAULT, { cwd: root, exclude: (name) => name === "node_modules" }).sort()

test("the scan sees the files a bare run would", () => {
  assert.ok(picked.length > 500, `only ${picked.length} files matched — the pattern has stopped matching`)
  assert.ok(picked.includes("scripts/bare-test-run.test.mjs"))
  // The negative control: each of these names is one a bare run executes, and the rule refuses it.
  for (const name of ["scripts/dev-test.mjs", "scripts/test-guard-preload.mjs", "test.mjs", "pkg/test/fixture.mjs", "a_test.ts"]) {
    assert.ok(path.matchesGlob(name, NODE_DEFAULT) && !isTest(name), name)
  }
})

test("every file a bare `nub --test` executes is a test", () => {
  assert.deepEqual(
    picked.filter((file) => !isTest(file)),
    [],
    "these run as tests under a bare `nub --test` but are not named *.test.*; rename them so no default pattern matches",
  )
})
