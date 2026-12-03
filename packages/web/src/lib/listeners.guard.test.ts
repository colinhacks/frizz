import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"

// A set of callbacks the page tells about a change is a lib/listeners.ts set, and nothing else. Seventeen
// stores each kept their own `Set<() => void>` until 2026-12-03 and told it with `forEach` or `for…of`,
// which visit a listener added during the walk: the pixel-ratio listener re-arms from its own callback,
// and that walk never ended (colinhacks/frizz#208). Fixtures and tests are their own shells.

const src = fileURLToPath(new URL("../", import.meta.url))
const sources = globSync("**/*.{ts,tsx}", { cwd: src })
  .map((file) => file.split("\\").join("/"))
  .filter((file) => !/\.test\.tsx?$/.test(file) && !/-fixture\.tsx?$/.test(file) && file !== "lib/listeners.ts")
  .map((file) => [file, readFileSync(`${src}/${file}`, "utf8")] as const)
const isComment = (line: string) => /^\s*(?:\/\/|\/?\*|\{\/\*)/.test(line)

test("every set of callbacks in the page is a lib/listeners.ts set", () => {
  const sets = sources.flatMap(([file, text]) =>
    text.split("\n").flatMap((line, index) => (!isComment(line) && /new Set<\s*\(/.test(line) ? [`${file}:${index + 1}`] : [])),
  )
  assert.deepEqual(sets, [], "use createListeners() from lib/listeners.ts, which tells a snapshot of its listeners")
})
