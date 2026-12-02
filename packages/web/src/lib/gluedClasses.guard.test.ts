import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"

// A utility glued to a template expression is not one Tailwind generates: its scanner splits candidates on
// whitespace and quotes, so `-rotate-90${known ? "" : " animate-spin"}` yields the candidate
// `-rotate-90${known` and no `-rotate-90` rule. Three download rings were written that way and every one
// drew its arc from 3 o'clock instead of 12, and the wake divider's `group-hover/wake:text-fg` never
// brightened its label (both found 2026-12-02). A glued class still lands in the DOM, so nothing looks
// wrong in the markup; only the stylesheet is missing it.
//
// It bites only a class written nowhere else: one the scanner also sees unglued is generated anyway, and
// a class of a hand-written sheet (styles.css, lib/diff/diff.css) needs no generating. A token ending in `-` builds a name
// (`ftk-${kind}`) and is not a class on its own. Anything else glued fails here: leave a space before `${`.
const src = fileURLToPath(new URL("../", import.meta.url))
const files = globSync("**/*.tsx", { cwd: src }).filter((file) => !/\.test\.tsx$/.test(file))
const texts = files.map((file) => [file, readFileSync(`${src}/${file}`, "utf8")] as const)
const sheet = globSync("**/*.css", { cwd: src }).map((file) => readFileSync(`${src}/${file}`, "utf8")).join("\n")
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")

test("no Tailwind class is glued to a template expression where the scanner would miss it", () => {
  const missed: string[] = []
  for (const [file, text] of texts) {
    for (const match of text.matchAll(/className=\{`[^`]*`\}/g)) {
      for (const hit of match[0].matchAll(/(?<=[\s`])(-?[a-z][\w:/.[\]-]*)\$\{/g)) {
        const token = hit[1]!
        if (token.endsWith("-")) continue
        if (new RegExp(`\\.${escape(token.replace(/[:/[\]]/g, "\\$&"))}\\b`).test(sheet)) continue
        const unglued = new RegExp(`(?<=[\\s"'\`])${escape(token)}(?=[\\s"'\`])`)
        if (texts.some(([, other]) => unglued.test(other))) continue
        missed.push(`${file}: ${token}`)
      }
    }
  }
  assert.deepEqual(missed, [])
})
