#!/usr/bin/env node
// HOW OFTEN DOES THE SERVER RUN `lsof`, AND DOES A SHELL THAT DIES SILENTLY STILL GET RETIRED?
//
// The background-shell liveness probe (tailer.ts, probeShellVerdicts) asks `lsof` who holds each shell's
// `<taskId>.output`. On the maintainer's Mac (2026-12-02, ~40 live sessions) the server ran it 12 times in
// 15 seconds, one file per run, about 0.4 of a core of kernel time. This boots a disposable stack with
// several projects, seeds threads whose background shells are REAL processes holding their output files
// (launched by a stand-in Claude CLI that names its session in its argv, as the real one does), staggers
// their launch times so they fall due at different moments, keeps every board read the way an open
// browser would, and counts the `lsof` processes the server starts. Then it kills one shell's process
// without any completion notice and waits for the board to read that shell "stale".
//
//   nub scripts/verify-shell-probe-rate.mjs [--projects=4] [--threads=6] [--seconds=60]
//
// Exit 0 when the death was noticed; the run counts are printed either way, for comparing two builds.
import { spawn, execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, openSync, closeSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs"
import { join, dirname } from "node:path"
import { tmpdir } from "node:os"
import { createHash, randomUUID } from "node:crypto"
import { fileURLToPath } from "node:url"
import { createRpcClient } from "./lib/rpc-client.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const arg = (name, dflt) => Number(process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? dflt)
const PROJECTS = arg("projects", 4)
const THREADS = arg("threads", 6)
const SECONDS = arg("seconds", 60)
// `--checkout=/abs` boots another checkout's stack (a baseline worktree on main) with this script.
const checkout = process.argv.find((a) => a.startsWith("--checkout="))?.slice("--checkout=".length) ?? join(here, "..")
const port = 46000 + Math.floor(Math.random() * 2000)

const scratch = mkdtempSync(join(tmpdir(), "frizz-probe-rate-"))
const owned = [] // every process this script started, killed by exact pid at the end
let stack

function cleanup() {
  for (const p of owned) {
    try { process.kill(p, "SIGKILL") } catch { /* gone */ }
  }
  if (stack?.pid) {
    try { process.kill(stack.pid, "SIGTERM") } catch { /* gone */ }
  }
}
process.on("exit", cleanup)
process.on("SIGINT", () => process.exit(130))

// Throwaway git repos, one per project.
const dirs = Array.from({ length: PROJECTS }, (_, i) => {
  const d = join(scratch, `proj${i}`)
  mkdirSync(d, { recursive: true })
  execFileSync("git", ["init", "-q", d])
  return d
})

// Every `lsof` the server runs goes through this shim first on its PATH, which logs its arguments and
// its kernel time, then runs the real one. Sampling the process table misses a narrowed run, which is
// over in a few tens of milliseconds.
const realLsof = execFileSync("sh", ["-c", "command -v lsof"], { encoding: "utf8" }).trim()
const lsofLog = join(scratch, "lsof.log")
mkdirSync(join(scratch, "bin"))
writeFileSync(join(scratch, "bin", "lsof"), `#!/bin/sh
/usr/bin/time -p -o "${lsofLog}.t.$$" "${realLsof}" "$@"
status=$?
printf '%s|%s\\n' "$(awk '/^sys/ {print $2}' "${lsofLog}.t.$$")" "$*" >> "${lsofLog}"
rm -f "${lsofLog}.t.$$"
exit $status
`, { mode: 0o755 })
const log = join(scratch, "stack.log")
stack = spawn(process.execPath, [join(checkout, "scripts", "adhoc-stack.mjs"), `--port=${port}`, `--project=${dirs[0]}`, ...dirs.slice(1).map((d) => `--also-project=${d}`)], {
  stdio: ["ignore", openSync(log, "w"), openSync(log, "a")],
  env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("FRIZZ_"))), PATH: `${join(scratch, "bin")}:${process.env.PATH}` },
})
let info
for (const deadline = Date.now() + 180_000; !info; ) {
  if (Date.now() > deadline || stack.exitCode !== null) throw new Error(`stack did not boot; see ${log}`)
  const line = existsSync(log) ? readFileSync(log, "utf8").split("\n").find((l) => l.startsWith("{\"url\"")) : undefined
  if (line) info = JSON.parse(line)
  else await new Promise((r) => setTimeout(r, 500))
}
const projects = [
  { id: info.launcher.id, slug: info.launcher.slug, dir: dirs[0], stateDir: dirname(info.launcher.serverLock) },
  ...info.tenants.map((t) => ({ id: t.id, slug: t.slug, dir: t.dir, stateDir: t.stateDir })),
]
const api = createRpcClient(`http://127.0.0.1:${port}/`)
await api.waitForHealth()
const db = join(info.home, ".frizz/ui.db")
console.log(`checkout ${checkout}`)
console.log(`stack pid ${stack.pid} on :${port}, ${projects.length} projects, home ${info.home}`)

// A stand-in Claude CLI per thread: names its session in its argv and forks each shell with stdout and
// stderr on the output file, its own copy of that fd closed (the measured shape, tailer.test.ts).
const FAKE_CLI = `
const { spawn } = require("node:child_process")
const { openSync, closeSync } = require("node:fs")
const [outputFile] = process.argv.slice(-1)
const fd = openSync(outputFile, "w")
const child = spawn("/bin/sh", ["-c", "while :; do sleep 5; done"], { detached: true, stdio: ["ignore", fd, fd] })
closeSync(fd)
process.stdout.write(String(child.pid) + "\\n")
setInterval(() => {}, 1 << 30)
`
async function launchShell(sessionId, outputFile) {
  const cli = spawn(process.execPath, ["-e", FAKE_CLI, "--", `--session-id=${sessionId}`, outputFile], { stdio: ["ignore", "pipe", "inherit"] })
  owned.push(cli.pid)
  const pid = await new Promise((resolve) => cli.stdout.once("data", (b) => resolve(Number(String(b).trim()))))
  owned.push(pid)
  return { cli: cli.pid, pid }
}

// Every board read, as open browsers would make, once a second.
const reader = setInterval(() => {
  for (const p of projects) createRpcClient(`http://127.0.0.1:${port}/`, p.id).query("board").catch(() => {})
}, 1000)
const iso = (ms) => new Date(ms).toISOString()
const shells = []
let n = 0
for (const p of projects) {
  const cwdSlug = p.dir.replace(/[/.]/g, "-")
  const transcriptDir = join(info.home, ".claude", "projects", cwdSlug)
  mkdirSync(transcriptDir, { recursive: true })
  for (let t = 0; t < THREADS; t++, n++) {
    const sessionId = randomUUID()
    const slug = `probe-${n}`
    const taskId = `b${String(n).padStart(8, "0")}`
    const outputFile = join(scratch, "tasks", `${taskId}.output`)
    mkdirSync(dirname(outputFile), { recursive: true })
    const launchedAt = Date.now()
    const proc = await launchShell(sessionId, outputFile)
    const ackedAt = Date.now()
    // The TRANSCRIPT says the shell is 90s old, past the probe's grace window, so it is asked about the
    // moment its thread reaches the board. The fork window the process table reads is then wrong, but the
    // file is held, so the holder answer settles it; the table is only asked about unheld files.
    const age = 90_000
    const records = [
      { type: "user", timestamp: iso(launchedAt - age - 1000), message: { role: "user", content: "watch it" } },
      { type: "assistant", timestamp: iso(launchedAt - age), message: { id: `m${n}`, model: "claude-opus-5", role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: `toolu_${taskId}`, name: "Bash", input: { command: "until false; do sleep 5; done", description: "Watching", run_in_background: true } }] } },
      { type: "user", timestamp: iso(ackedAt - age), message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_${taskId}`, content: `Command running in background with ID: ${taskId}. Output is being written to: ${outputFile}. You will be notified when it completes.` }] } },
      { type: "assistant", timestamp: iso(ackedAt - age + 500), message: { id: `m${n}r`, model: "claude-opus-5", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Watching." }] } },
    ]
    writeFileSync(join(transcriptDir, `${sessionId}.jsonl`), records.map((r) => JSON.stringify({ ...r, sessionId })).join("\n") + "\n")
    execFileSync("sqlite3", [db, `INSERT INTO session (project_id, slug, session_id, thread_name, spawned_at, title, title_auto, backend, claude_runtime, model, effort, permission_mode, state, unread, exited, archived)
      VALUES ('${p.id}', '${slug}', '${sessionId}', 'frizz-${slug}', '${iso(launchedAt - age - 1000)}', 'Probe ${n}', 0, 'claude', 'broker', 'opus', 'high', 'auto', 'open', 0, 0, 0)`])
    // A broker row is alive while the daemon its record names is (defaultBrokerDaemonAlive); the
    // stand-in CLI is that process here, so the row's shells are watched as a live worker's are.
    const recordDir = join(p.stateDir, "claude-broker")
    mkdirSync(recordDir, { recursive: true })
    writeFileSync(join(recordDir, `${createHash("sha256").update(sessionId).digest("hex").slice(0, 16)}.json`), JSON.stringify({ daemonPid: proc.cli }))
    shells.push({ project: p, slug, sessionId, outputFile, ...proc })
    // Threads reach the board 1.25s apart, so each shell's first verdict, and every 30s re-probe after
    // it, falls due at its own moment, as on a real machine where shells start whenever their workers
    // launch them. Seeded all at once, every verdict lands in one pass and they stay in step forever.
    await new Promise((r) => setTimeout(r, 1250))
  }
}
console.log(`seeded ${shells.length} threads, one live background shell each`)

const boardRead = (p) => createRpcClient(`http://127.0.0.1:${port}/`, p.id).query("board")
const shellState = async (s) => {
  const board = await boardRead(s.project)
  return findThread(board, s.slug)?.bgShells?.[0]?.state
}
function findThread(node, slug) {
  if (!node || typeof node !== "object") return undefined
  if (node.id === slug && "bgShells" in node) return node
  for (const v of Object.values(node)) {
    const hit = findThread(v, slug)
    if (hit) return hit
  }
  return undefined
}

// The lsof runs the shim logged since `from` (a line count): how many, how many were narrowed to the
// likely holders (`-a -p`), and the kernel seconds they cost together.
function lsofRuns(from = 0) {
  const lines = existsSync(lsofLog) ? readFileSync(lsofLog, "utf8").split("\n").filter(Boolean).slice(from) : []
  const narrowed = lines.filter((l) => / -a -p /.test(` ${l.split("|")[1]} `)).length
  const sys = lines.reduce((sum, l) => sum + (Number(l.split("|")[0]) || 0), 0)
  return { total: lines.length, narrowed, full: lines.length - narrowed, sys }
}
async function countLsof(seconds) {
  const from = lsofRuns().total
  await new Promise((r) => setTimeout(r, seconds * 1000))
  return lsofRuns(from)
}

// Warm-up: every tenant's tailer starts on its first board read.
await new Promise((r) => setTimeout(r, 10_000))
const states = await Promise.all(shells.map(shellState))
console.log(`states after warm-up: ${JSON.stringify(Object.fromEntries(states.map((s, i) => [shells[i].slug, s])))}`)
const runs = await countLsof(SECONDS)
console.log(`RATE: ${runs.total} lsof runs in ${SECONDS}s (${runs.full} machine-wide, ${runs.narrowed} narrowed; ${runs.sys.toFixed(2)} kernel-s) across ${shells.length} live shells in ${projects.length} projects (${(runs.total * 15 / SECONDS).toFixed(1)} per 15s)`)

// A shell that dies WITHOUT its completion notice: kill its process, keep its CLI.
const victim = shells[Math.floor(shells.length / 2)]
const killedAt = Date.now()
process.kill(victim.pid, "SIGKILL")
let state
for (const deadline = killedAt + 120_000; Date.now() < deadline; ) {
  state = await shellState(victim)
  if (state === "stale") break
  await new Promise((r) => setTimeout(r, 1000))
}
const others = await Promise.all(shells.filter((s) => s !== victim).map(shellState))
const after = lsofRuns()
console.log(`ALL: ${after.total} lsof runs since boot (${after.full} machine-wide, ${after.narrowed} narrowed)`)
console.log(`DEATH: ${victim.slug} read ${state} ${((Date.now() - killedAt) / 1000).toFixed(1)}s after its process was killed; others: ${[...new Set(others)].join(",")}`)
clearInterval(reader)
cleanup()
await new Promise((r) => setTimeout(r, 1000))
rmSync(scratch, { recursive: true, force: true })
process.exit(state === "stale" && others.every((s) => s === "running") ? 0 : 1)
