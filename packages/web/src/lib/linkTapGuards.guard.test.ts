import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"

// A card that takes a tap or a key for itself lets a link inside it keep its own with a
// `closest("a, …")` guard. A markdown link to a local file is not an anchor: it is a span with the button
// role (lib/markdown.ts says why), so a guard that names `a` must name `[role=button]` too, or a tap on a
// file link in a phone question opened the answer sheet as well as the file (colinhacks/frizz#250).

const src = fileURLToPath(new URL("../", import.meta.url))
const files = globSync("**/*.{ts,tsx}", { cwd: src })
  .map((file) => file.replaceAll("\\", "/"))
  .filter((file) => !file.includes(".test.") && !file.includes("fixture"))

const KEEPS_FILE_LINK = new Set(["[role=button]", "[role='button']", '[role="button"]', ".local-file-action", "[data-local-path]"])

test("every guard that lets a link keep its tap lets a file link keep it too", () => {
  const missing: string[] = []
  for (const file of files) {
    const source = readFileSync(`${src}/${file}`, "utf8")
    for (const [, selector] of source.matchAll(/\.closest(?:<[^>]*>)?\(\s*["'`]([^"'`]*)["'`]/g)) {
      const parts = selector.split(",").map((part) => part.trim())
      if (!parts.some((part) => part === "a" || part === "a[href]")) continue
      if (!parts.some((part) => KEEPS_FILE_LINK.has(part))) missing.push(`${file}: closest("${selector}")`)
    }
  }
  assert.deepEqual(missing, [])
})
