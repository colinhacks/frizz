import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"

// A HEADING NAMES THE PROJECT, NEVER ITS REPOSITORY (lib/projectName.ts). The phone board's header read the
// origin's owner/repo (`BoardSnapshot.projectLabel`) while every row and menu beside it read the project's
// name, so a folder `my-app` whose origin is `acme/widgets` was two projects, and the phone's new-thread page
// fell back to the repo half until the list answered (colinhacks/frizz#125). Both took the label because it
// was there to take.
//
// So the label is read in the files that have a reason to, and nowhere else. A new surface that wants to
// name a project reads `projectDisplayName`; one that wants the repository's link reads `githubRepo`.

const src = fileURLToPath(new URL("../", import.meta.url))

/** Each file allowed the label, and why. */
const READS_THE_LABEL: Record<string, string> = {
  "App.tsx": "the tab title leads with the repo: a tab truncates from the end",
  "components/ThreadPane.tsx": "a full-screen thread's tab title, the same mark",
  "components/StandaloneThreadPage.tsx": "the full-screen page's tab title, the same mark",
  "components/Sidebar.tsx": "projectIdentity, which says whether a board has a name yet (StatusRow's placeholder)",
  "api/consoleFeed.ts": "writes the Console's merged board, which needs the field",
  "lib/projectName.ts": "names a board from before projectName by its label's last segment",
}

const sources = globSync("**/*.{ts,tsx}", { cwd: src })
  .map((file) => file.split("\\").join("/"))
  .filter((file) => !/\.test\.tsx?$/.test(file) && !/-fixture\.tsx?$/.test(file))
  .map((file) => ({ file, text: readFileSync(`${src}/${file}`, "utf8") }))

test("only the tab titles, and the plumbing behind them, read a board's repo label", () => {
  const readers = sources.filter(({ text }) => /\bprojectLabel\b/.test(text)).map(({ file }) => file)
  // The scan is only worth its answer while it still finds the readers it allows.
  for (const known of Object.keys(READS_THE_LABEL)) assert.ok(readers.includes(known), `${known} no longer reads projectLabel: drop it from the list`)
  const strays = readers.filter((file) => !(file in READS_THE_LABEL))
  assert.deepEqual(strays, [], "name the project with projectDisplayName (lib/projectName.ts); link the repo with githubRepo")
})

test("nothing names a project from projectIdentity's repo fields", () => {
  const strays = sources.filter(({ text }) => /\bidentity\.(label|owner|repo)\b/.test(text)).map(({ file }) => file)
  assert.deepEqual(strays, [], "projectIdentity says whether a board has a name yet; the name is projectDisplayName's (lib/projectName.ts)")
})
