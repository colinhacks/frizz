import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import test from "node:test"
import { fileURLToPath } from "node:url"

// A `file:` URL's `.pathname` is percent-encoded, so in a checkout whose path holds a space it names a
// directory that does not exist: `navigation.guard.test.ts` globbed `/Users/a%20b/…`, found no files and
// failed (found by an outside contributor, colinhacks/frizz#180, 2026-12-02). Ten files read a path that
// way. `fileURLToPath` decodes it, so it is the only way a file's own URL becomes a path here.

const root = fileURLToPath(new URL("..", import.meta.url))
const PATHNAME_OF_OWN_URL = new RegExp(String.raw`import\.meta\.url\s*\)\s*\.pathname`)

test("no file turns its own URL into a path with .pathname", () => {
  const files = execFileSync("git", ["ls-files", "*.ts", "*.tsx", "*.mts", "*.mjs", "*.js"], { cwd: root, encoding: "utf8" }).split("\n").filter((file) => file && file !== "scripts/file-url-path.guard.test.mjs" && existsSync(`${root}${file}`))
  assert.ok(files.length > 500, "the scan found the repo")
  const offenders = files.flatMap((file) =>
    readFileSync(`${root}${file}`, "utf8")
      .split("\n")
      .flatMap((line, index) => (PATHNAME_OF_OWN_URL.test(line) ? [`${file}:${index + 1}: ${line.trim()}`] : [])),
  )
  assert.deepEqual(offenders, [], "use fileURLToPath(new URL(…, import.meta.url)), which decodes %20")
})

test("the scan catches each spelling", () => {
  for (const line of ['new URL(".", import.meta.url).pathname', "new URL(import.meta.url).pathname"]) {
    assert.ok(PATHNAME_OF_OWN_URL.test(line), line)
  }
  assert.equal(PATHNAME_OF_OWN_URL.test('fileURLToPath(new URL(".", import.meta.url))'), false)
})
