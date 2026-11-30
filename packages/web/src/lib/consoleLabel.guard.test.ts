import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"

// THE CONSOLE'S NAME HAS ONE SPELLING, CONSOLE_LABEL in lib/base-path.ts. It was written by hand on the grid's
// tile, its tooltip, the phone's project row, the pin tooltips and the merged board, and the phone header and
// the tab title read it off the merged board, which is published late (colinhacks/frizz#117). Code may name
// the Console only through the constant; a comment may say "All projects" anywhere. Fixtures and tests are
// exempt: a fixture is its own page, and a test asserts the rendered words.

const src = fileURLToPath(new URL("../", import.meta.url))
const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1")

test("only lib/base-path.ts spells the Console's name", () => {
  const spellers = globSync("**/*.{ts,tsx}", { cwd: src })
    .map((file) => file.split("\\").join("/"))
    .filter((file) => !/\.test\.tsx?$/.test(file) && !/-fixture\.tsx$/.test(file))
    .filter((file) => withoutComments(readFileSync(`${src}/${file}`, "utf8")).includes("All projects"))
    .sort()
  assert.deepEqual(spellers, ["lib/base-path.ts"])
})
