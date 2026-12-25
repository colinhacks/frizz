import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { join } from "node:path"
import { namedParameters } from "./sqlite.ts"

const directory = fileURLToPath(new URL("../queries", import.meta.url))

// A statement written as a .sql file runs on the shared connection, past the check `scope.prepare` makes
// at prepare time (project-scope.ts), so this makes the same one over the files.
test("every statement in packages/server/queries names :project_id", () => {
  const files = readdirSync(directory, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".sql"))
  assert.ok(files.length > 0, "the statements moved: point this test at them")
  const unscoped = files.filter((file) => !namedParameters(readFileSync(join(directory, file), "utf8")).includes("project_id"))
  assert.deepEqual(unscoped, [])
})
