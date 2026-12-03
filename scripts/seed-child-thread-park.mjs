#!/usr/bin/env node
// Seed an adhoc stack with a parent thread at rest on a quiet park that names its two CHILD THREADS, and the
// two children, each still working. The shape behind "the thread is under Running, but its page shows
// nothing running and only offers Done" (2026-12-03).
//
//   parent  — last word is ```awaiting / threads: [kid-a, kid-b] / status: working / for: 1d
//             EXPECT: Running on the board, its row line "Waiting on 2 threads", and on its page the
//             resting card rowing both children.
//   kid-a   — mid-turn (a tool call in flight).
//   kid-b   — mid-turn.
//
// Usage: nub scripts/seed-child-thread-park.mjs <home> <unused> <projectDir>
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { resolveSandboxDb, sessionProjectColumns } from "./lib/sandbox-db.mjs"

const [home, _unused, projectDir] = process.argv.slice(2)
if (!home || !projectDir) throw new Error("usage: seed-child-thread-park.mjs <home> <unused> <projectDir>")

const transcriptDir = path.join(home, ".claude", "projects", projectDir.replace(/[/.]/g, "-"))
fs.mkdirSync(transcriptDir, { recursive: true })
const sandbox = resolveSandboxDb(home)
const { cols, vals } = sessionProjectColumns(sandbox)
// Broker threads, as seed-phone-board.mjs seeds them: a liveness record per session naming one stand-in
// daemon whose only job is to own a pid that answers `kill -0`. Kill it by the pid printed below.
const daemon = spawn("sleep", ["14400"], { detached: true, stdio: "ignore" })
daemon.unref()
fs.mkdirSync(path.join(sandbox.stateDir, "claude-broker"), { recursive: true })
console.log(`stand-in daemon pid ${daemon.pid}`)

// Minutes before now, so the park's `for:` and every staleness clock are still live when the board reads it.
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString()

const user = (sessionId, at, content) => ({ type: "user", timestamp: at, session_id: sessionId, cwd: projectDir, message: { role: "user", content } })
const said = (sessionId, at, id, text) => ({ type: "assistant", timestamp: at, session_id: sessionId, cwd: projectDir, message: { id, model: "claude-opus-5", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text }] } })
const calling = (sessionId, at, id, command) => ({ type: "assistant", timestamp: at, session_id: sessionId, cwd: projectDir, message: { id, model: "claude-opus-5", role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: `toolu_${id}`, name: "Bash", input: { command, description: "Running the benchmark" } }] } })

const threads = [
  {
    slug: "parent", sessionId: "aaaaaaaa-0000-4000-8000-000000000001", title: "Code Red: where the gap is now", spawned: ago(60),
    records: (s) => [
      user(s, ago(60), "Keep the Code Red lanes moving."),
      said(s, ago(20), "p-1", "Two lanes are out:\n\n- Go's walk on threads.\n- TypeScript runs with no graph decode."),
      said(s, ago(18), "p-2", "```awaiting\nthreads: [kid-a, kid-b]\nstatus: working\nfor: 1d\n```"),
    ],
  },
  {
    slug: "kid-a", parent: "parent", sessionId: "aaaaaaaa-0000-4000-8000-000000000002", title: "Go's walk on threads", spawned: ago(40),
    records: (s) => [user(s, ago(40), "Put Go's walk on threads."), calling(s, ago(1), "a-1", "nub run bench")],
  },
  {
    slug: "kid-b", parent: "parent", sessionId: "aaaaaaaa-0000-4000-8000-000000000003", title: "TypeScript runs with no graph decode", spawned: ago(30),
    records: (s) => [user(s, ago(30), "Drop TypeScript's graph decode."), calling(s, ago(1), "b-1", "nub run test")],
  },
]

for (const t of threads) {
  const record = path.join(sandbox.stateDir, "claude-broker", `${createHash("sha256").update(t.sessionId).digest("hex").slice(0, 16)}.json`)
  fs.writeFileSync(record, JSON.stringify({ sessionId: t.sessionId, daemonPid: daemon.pid, socketPath: path.join(sandbox.stateDir, "claude-broker", `${t.slug}.sock`) }))
  fs.writeFileSync(path.join(transcriptDir, `${t.sessionId}.jsonl`), t.records(t.sessionId).map((r) => JSON.stringify(r)).join("\n") + "\n")
  execFileSync("sqlite3", ["-cmd", ".timeout 10000", sandbox.db,
    `INSERT INTO session (${cols}slug, session_id, thread_name, spawned_at, title, title_auto, backend, claude_runtime, model, effort, permission_mode, state, unread, exited, archived, parent_slug)
     VALUES (${vals}'${t.slug}', '${t.sessionId}', 'frizz-${t.slug}', '${t.spawned}', '${t.title.replace(/'/g, "''")}', 0, 'claude', 'broker', 'opus', 'high', 'auto', 'open', 0, 0, 0, ${t.parent ? `'${t.parent}'` : "NULL"})`,
  ])
  console.log(`seeded ${t.slug} (${t.sessionId})`)
}
