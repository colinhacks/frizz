#!/usr/bin/env node
// Seed an adhoc stack with the board a project that fans out gathers: finished threads whose child threads
// are still open and at rest, which a page's board leaves out (server board-window.ts).
//
//   lead        — open, at rest, with one resting child of its own (kid-lead).
//   done-0…N    — finished, each with `kids` resting children (kid-<n>-<k>), and a long last message in each.
//
// Usage: nub scripts/seed-finished-fanout.mjs <home> <projectDir> [done=40] [kids=5]
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { resolveSandboxDb, sessionProjectColumns } from "./lib/sandbox-db.mjs"

const [home, projectDir, doneArg = "40", kidsArg = "5"] = process.argv.slice(2)
if (!home || !projectDir) throw new Error("usage: seed-finished-fanout.mjs <home> <projectDir> [done] [kids]")

const transcriptDir = path.join(home, ".claude", "projects", projectDir.replace(/[/.]/g, "-"))
fs.mkdirSync(transcriptDir, { recursive: true })
const sandbox = resolveSandboxDb(home)
const { cols, vals } = sessionProjectColumns(sandbox)
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString()
const WORDS = "cache socket parser window thread ledger token render queue signal branch column buffer header cursor filter".split(" ")
// Different words in every thread, so the board compresses as a real one does.
const words = (seed, n) => Array.from({ length: n }, (_, i) => WORDS[(seed * 7919 + i * i * 31 + i * seed) % WORDS.length] + ((seed * i) % 97)).join(" ")

const threads = [{ slug: "lead", title: "Plan the next release", min: 30 }, { slug: "kid-lead", parent: "lead", title: "Draft the release notes", min: 25 }]
for (let d = 0; d < Number(doneArg); d++) {
  threads.push({ slug: `done-${d}`, title: `Finished plan ${d}`, min: 200 + d * 20, done: true })
  for (let k = 0; k < Number(kidsArg); k++) threads.push({ slug: `kid-${d}-${k}`, parent: `done-${d}`, title: `Helper ${d}.${k}: ${words(d * 10 + k, k ? 5 : 1)}`, min: 190 + d * 20 + k })
}

const sql = ["BEGIN;"]
threads.forEach((t, i) => {
  const sessionId = `bbbbbbbb-0000-4000-8000-${String(i).padStart(12, "0")}`
  const record = (type, at, message) => JSON.stringify({ type, timestamp: at, session_id: sessionId, cwd: projectDir, message })
  const text = `${t.title}: ${words(i + 1, 120)}.\n\n\`\`\`done\n- **Finished** ${words(i + 3, 60)}\n\`\`\``
  fs.writeFileSync(path.join(transcriptDir, `${sessionId}.jsonl`), [
    record("user", ago(t.min + 5), { role: "user", content: `Work on ${t.title}.` }),
    record("assistant", ago(t.min), { id: `m-${i}`, model: "claude-opus-5", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text }] }),
  ].join("\n") + "\n")
  sql.push(`INSERT INTO session (${cols}slug, session_id, thread_name, spawned_at, title, title_auto, backend, claude_runtime, model, effort, permission_mode, state, unread, exited, archived, parent_slug)
    VALUES (${vals}'${t.slug}', '${sessionId}', 'frizz-${t.slug}', '${ago(t.min + 5)}', '${t.title}', 0, 'claude', 'broker', 'opus', 'high', 'auto', '${t.done ? "archived" : "open"}', 0, 1, ${t.done ? 1 : 0}, ${t.parent ? `'${t.parent}'` : "NULL"});`)
})
sql.push("COMMIT;")
execFileSync("sqlite3", ["-cmd", ".timeout 10000", sandbox.db], { input: sql.join("\n") })
console.log(JSON.stringify({ threads: threads.length, transcriptDir }))
