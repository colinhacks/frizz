#!/usr/bin/env node
// Seed an adhoc stack with the shape the sign-off marker exists for (2026-12-09, of colinhacks/frizz#257's
// review thread: "i'm still seeing a lot of repeated questions...when a thread prints one then gets
// bumps/awokedn a bunch of times").
//
//   • marker-relist   — the human's ask, the work, a sign-off that asks `merge-close` and carries the
//                       marker, then a review wake the worker answers with a line and the question again,
//                       and a CI wake it answers with "nothing new". Neither carries the marker. Expect: the
//                       ask, the worker's first words, one hairline, the sign-off with its live card, and
//                       one hairline over everything after it. ONE card.
//   • nomarker-relist — the same thread as a worker on the old contract writes it: no marker anywhere.
//                       Expect what Frizz drew before the marker: the re-listed card a second time, and the
//                       "nothing new" line, each kept as a sign-off.
//
// Every wake is the text Frizz really delivers, built by the server's own builders. Each row is a broker
// row, so the thread is at rest, as a real one is (seed-signoff-fold.mjs has the recipe).
//
// Usage: nub scripts/seed-signoff-marker.mjs <home> <projectDir>
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { formatGithubWakeSteer, prWatchWakeMessage, SIGN_OFF_MARKER, wakeDeliveryToken } from "../packages/shared/src/index.ts"
import { resolveSandboxDb, sessionProjectColumns } from "./lib/sandbox-db.mjs"

const [home, projectDir] = process.argv.slice(2)
if (!home || !projectDir) throw new Error("usage: seed-signoff-marker.mjs <home> <projectDir>")

const cwdSlug = projectDir.replace(/[/.]/g, "-")
const transcriptDir = path.join(home, ".claude", "projects", cwdSlug)
fs.mkdirSync(transcriptDir, { recursive: true })
const sandbox = resolveSandboxDb(home)
const { cols: sessionCols, vals: sessionVals } = sessionProjectColumns(sandbox)

const BASE = Date.now() - 90 * 60_000
let clock = 0
const at = (step = 1) => new Date(BASE + (clock += step) * 60_000).toISOString()
let ids = 0
const file = (p) => `${projectDir}/${p}`

const human = (s, text, step) => [{ type: "user", timestamp: at(step), sessionId: s, message: { role: "user", content: text } }]
let wakes = 0
const wake = (s, text, step) => human(s, `${text}\n\n${wakeDeliveryToken(`seed-marker-wake-${wakes++}`)}`, step)
const narrate = (s, text, calls, step) => {
  const id = `m${ids++}`
  const content = [{ type: "text", text }, ...calls.map((c, i) => ({ type: "tool_use", id: `${id}-t${i}`, ...c }))]
  return [
    { type: "assistant", timestamp: at(step), sessionId: s, message: { id, model: "claude-opus-5", role: "assistant", stop_reason: "tool_use", content } },
    ...calls.map((_, i) => ({ type: "user", timestamp: at(0.1), sessionId: s, message: { role: "user", content: [{ type: "tool_result", tool_use_id: `${id}-t${i}`, content: "ok" }] } })),
  ]
}
const restOn = (s, text, step) => [{ type: "assistant", timestamp: at(step), sessionId: s, message: { id: `m${ids++}`, model: "claude-opus-5", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text }] } }]

const read = (p) => ({ name: "Read", input: { file_path: file(p) } })
const edit = (p) => ({ name: "Edit", input: { file_path: file(p), old_string: "<Search />", new_string: "<Search close={onClose} />" } })
const bash = (command, description) => ({ name: "Bash", input: { command, description } })
const fence = (lang, body) => `\`\`\`${lang}\n${body}\n\`\`\``

const WORK = [
  ["Reading how the phone palette opens and what closes it today.", [read("src/components/CommandPalette.tsx"), bash("rg -n 'onClose' src/components", "Finding the palette's close paths")]],
  ["Nothing closes it on a phone but a reload. Adding a × at the end of the search field.", [edit("src/components/CommandPalette.tsx")]],
  ["Checking the placeholder still fits at 375px.", [bash("nub scripts/shot.mjs --width 375", "Shooting the palette at 375px")]],
  ["Running the palette tests and pushing.", [bash("nub run test src/components/CommandPalette.test.tsx && git push", "Running the palette tests and pushing")]],
]

function thread(s, mark) {
  const m = (text) => (mark ? `${SIGN_OFF_MARKER}\n${text}` : text)
  const signOff = m([
    "[acme/app#257](https://github.com/acme/app/pull/257) now closes the phone palette with a × at the end of the search field. I pushed it as `f11a5350e`.",
    "",
    "- The ×'s tap area reaches back over the end of the field, so the placeholder still fits on a 375px phone.",
    "",
    fence("question", [
      "id: merge-close",
      "kind: choice",
      "question: Merge acme/app#257 with the × that closes the phone palette?",
      "options:",
      "  - label: Merge it",
      "    description: Phones get a way out of the palette, the same × the New thread sheet uses",
      "    recommended: true",
      "  - label: Close it",
      "    description: The palette keeps trapping a phone until reload",
    ].join("\n")),
  ].join("\n"))
  return [
    ...human(s, "The phone palette has no way out. Add one, push it to acme/app#257, and get it ready to merge.", 1),
    ...WORK.flatMap(([text, calls]) => narrate(s, text, calls, 3)),
    ...restOn(s, signOff, 2),
    ...wake(s, formatGithubWakeSteer({ ref: "acme/app#257", omitted: 0, items: [{ label: "review", actor: "pullfrog", bot: true, at: at(0), url: "https://github.com/acme/app/pull/257#pullrequestreview-1" }] }), 3),
    ...narrate(s, "Reading the review.", [bash("gh api repos/acme/app/pulls/257/reviews/1 --jq .body", "Reading the review body")], 1),
    ...restOn(s, `Pullfrog's review found no new issues, so the merge is still yours.\n\n${fence("question", "id: merge-close")}`, 1),
    ...wake(s, prWatchWakeMessage({ target: "acme/app#257", checks: { verdict: "passing", passed: 48, failed: 0, failing: [] } }), 9),
    ...restOn(s, "CI is green again on acme/app#257; nothing new to report.", 1),
  ]
}

function write(slug, sessionId, title, records) {
  fs.writeFileSync(path.join(transcriptDir, `${sessionId}.jsonl`), records.map((r) => JSON.stringify(r)).join("\n") + "\n")
  const spawned = new Date(BASE - 60_000).toISOString()
  const rested = records.at(-1).timestamp
  execFileSync("sqlite3", [
    sandbox.db,
    `INSERT OR REPLACE INTO session (${sessionCols}slug, session_id, thread_name, spawned_at, title, title_auto, backend, claude_runtime, model, effort, permission_mode, state, unread, exited, archived, rested_at)
     VALUES (${sessionVals}'${slug}', '${sessionId}', 'frizz-${slug}', '${spawned}', '${title.replaceAll("'", "''")}', 0, 'claude', 'broker', 'opus', 'high', 'default', 'open', 0, 0, 0, '${rested}')`,
  ])
  console.log(`seeded ${slug} (${sessionId})`)
}

clock = 0
write("marker-relist", "5160ff00-0000-4000-8000-000000000001", "Phone palette close, sign-offs marked", thread("5160ff00-0000-4000-8000-000000000001", true))
clock = 0
write("nomarker-relist", "5160ff00-0000-4000-8000-000000000002", "Phone palette close, no marker", thread("5160ff00-0000-4000-8000-000000000002", false))
