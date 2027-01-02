import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"

// WHAT ENTER DOES IN A TEXT BOX IS DECIDED IN lib/composerKeyboard.ts, and whether a finger is the way in is
// read in lib/touch.ts. Both were spelled per call site until #94: eight hand-built key objects, and two
// different media queries, which is how the prompt box could have had one Return on a phone and the Goal
// and comment boxes another. If this fails on your change, ask the predicate rather than widening a list.

const src = fileURLToPath(new URL("../", import.meta.url))
const files = globSync("**/*.{ts,tsx}", { cwd: src })
  .map((file) => file.replaceAll("\\", "/"))
  .filter((file) => !file.includes(".test.") && !file.includes("fixture"))
  .map((file) => ({ file, source: readFileSync(`${src}/${file}`, "utf8") }))

// Enter read by hand: none of these is the send of a multi-line box.
const OWN_ENTER: Record<string, { reads: number; why: string }> = {
  "lib/composerKeyboard.ts": { reads: 2, why: "the predicates themselves" },
  "components/Composer.tsx": { reads: 1, why: "⇧⌘⏎, send and move on" },
  "components/SlashTypeahead.tsx": { reads: 1, why: "accepts the open menu's row" },
  "components/QuestionBlockCard.tsx": { reads: 1, why: "the one-line secret input" },
  "components/RecurringPromptControl.tsx": { reads: 1, why: "the heartbeat's one-line minutes" },
  "hooks/useThreadRename.ts": { reads: 1, why: "a title is one line" },
  "components/GithubPickerModal.tsx": { reads: 1, why: "activates a row" },
  "components/ChatView.tsx": { reads: 1, why: "activates a queued message's row" },
  "components/RestartOverlay.tsx": { reads: 2, why: "the restart scrim's buttons" },
  "lib/local-file-links.ts": { reads: 1, why: "activates a markdown file link, a span with the button role" },
  "components/UsageCard.tsx": { reads: 1, why: "opens an account's row, whose address is a span with the button role" },
  "lib/arrowNav.ts": { reads: 2, why: "Enter on a rail project, which lands in its sidebar as → does" },
}

test("no text box reads Enter for itself", () => {
  const found: Record<string, number> = {}
  for (const { file, source } of files) {
    const reads = source.match(/[!=]==\s*["'](?:Numpad)?Enter["']/g)?.length ?? 0
    if (reads) found[file] = reads
  }
  assert.deepEqual(found, Object.fromEntries(Object.entries(OWN_ENTER).map(([file, { reads }]) => [file, reads])))
})

test("the predicates are handed boxKey's reading of the element, never one built at the call site", () => {
  for (const { file, source } of files) {
    if (file === "lib/composerKeyboard.ts") continue
    assert.doesNotMatch(source, /\bmultiline:\s*(true|false)/, `${file} builds its own key`)
  }
})

test("one read of the touch screen", () => {
  for (const { file, source } of files) {
    if (file === "lib/touch.ts") continue
    const code = source.replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, "")
    assert.doesNotMatch(code, /\((?:any-)?pointer:\s*(?:coarse|fine)\)/, `${file} spells its own touch query`)
  }
})
