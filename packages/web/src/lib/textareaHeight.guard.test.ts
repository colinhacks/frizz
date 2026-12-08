import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"

// EVERY TEXTAREA THAT GROWS WITH ITS TEXT IS SIZED THROUGH fitTextareaHeight (lib/textareaHeight.ts). Collapsing
// one in place to measure it lays out the page around it at the collapsed size, and that moved the transcript
// under a reader at its bottom on every keystroke (composerGrowTail.e2e.test.ts). A collapse is written as
// `.style.height = "auto"`, or as `"0px"` / `"0"` (the transcript's comment box did that), so those are the
// lines this looks for.

const src = fileURLToPath(new URL("../", import.meta.url))
const COLLAPSE = /\.style\.height\s*=\s*["'`](?:auto|0|0px)["'`]/

test("no textarea is collapsed to measure it outside lib/textareaHeight.ts", () => {
  const offenders = globSync("**/*.{ts,tsx}", { cwd: src })
    .filter((file) => !file.endsWith(".test.ts") && file !== "lib/textareaHeight.ts")
    .filter((file) => COLLAPSE.test(readFileSync(`${src}${file}`, "utf8")))
  assert.deepEqual(offenders, [], "size the textarea with fitTextareaHeight instead")
})
