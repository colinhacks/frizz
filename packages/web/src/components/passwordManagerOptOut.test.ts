import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { NO_AUTOFILL, useNoAutofill } from "../lib/autofill.ts"

// 1Password's browser extension pops "Create SSH key" on a bare <textarea>, and Safari puts the reader's contact
// card over the iPhone keyboard when the words near a box say "phone" or "address". lib/autofill.ts is the one
// opt-out from both, and it rides on the element itself. Every box where a person types free text carries it, so
// a new one that forgets fails here.

/** What puts it on a field: the constant, the hook's value, and the two shared sets of props built from them. */
const OPT_OUT = /\{\.\.\.(?:NO_AUTOFILL|noAutofill|nameField|rename\.editorProps)\}/

/** An input of these types is not free text, or is a credential's own field. */
const NOT_FREE_TEXT = /\btype="(?:checkbox|radio|file|number|date|time|datetime-local|password)"/

/** One-line inputs that stay open to AutoFill on purpose. */
const KEEPS_AUTOFILL: Record<string, string> = {
  "InteractionCards.tsx": "an agent's form can ask for the reader's own email or address",
  "SignInModal.tsx": "a one-time sign-in code",
}

test("every box for free text opts out of 1Password's inline menu and Safari's AutoFill", () => {
  const dir = fileURLToPath(new URL(".", import.meta.url))
  const missing: string[] = []
  const kept = new Set<string>()
  const seen = { textarea: 0, input: 0 }
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".tsx"))) {
    const source = readFileSync(`${dir}/${file}`, "utf8")
    for (const match of source.matchAll(/<(textarea|input)\s([\s\S]*?)\/>/g)) {
      const tag = match[1] as "textarea" | "input"
      const props = match[2]!
      if (tag === "input" && NOT_FREE_TEXT.test(props)) continue
      seen[tag]++
      if (OPT_OUT.test(props)) continue
      if (tag === "input" && file in KEEPS_AUTOFILL) kept.add(file)
      else missing.push(`${file}:${source.slice(0, match.index).split("\n").length}`)
    }
  }
  assert.ok(seen.textarea >= 6 && seen.input >= 6, `expected to find the app's boxes, found ${JSON.stringify(seen)}`)
  assert.deepEqual(missing, [])
  assert.deepEqual([...kept].sort(), Object.keys(KEEPS_AUTOFILL).sort(), "an exemption whose field is gone")
})

test("both opt-outs render 1Password's attribute and a name or id Safari leaves alone", () => {
  const Line = () => createElement("input", useNoAutofill())
  for (const [html, word] of [
    [renderToStaticMarkup(createElement("textarea", NO_AUTOFILL)), / name="[^"]*search/],
    [renderToStaticMarkup(createElement(Line)), / id="[^"]*search/],
  ] as const) {
    assert.match(html, / data-1p-ignore=/)
    assert.match(html, word)
  }
})
