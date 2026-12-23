// WHAT THE AGENTS ON THIS MACHINE HOLD IN MEMORY, by kind of process and by thread, and what of it a
// resting thread should already have given back. It reads `ps`, `top` and `frizzctl` and changes nothing.
//
//   nub scripts/agent-memory.mjs            the readout
//   nub scripts/agent-memory.mjs --check    and exit 1 if a cost taken out on 2026-12-22 is back
//
// The costs, each with the test that pins its cause: a thread at rest with nothing running that still has its
// process (thread-hibernation.test.ts), a git file-system monitor under a worker (claude.test.ts), a process
// of Frizz's own beside each thread's agent (agent-host.test.ts), and the one there is now grown past its size
// (build-package.test.mjs). This looks at the outcome instead, on a board with real threads. A thread keeps
// the build it was started by, so after an update the check means something only once the threads have been
// round again.
//
// The figure is the memory FOOTPRINT, the one Activity Monitor calls Memory: resident size leaves out what
// macOS has compressed, which on a busy machine is most of an idle process.
import { execFile, execFileSync } from "node:child_process"
import { promisify } from "node:util"

const PER_THREAD = "per-thread helper" // what each thread had until 2026-12-22, and what an older Frizz still starts
const RESTED_TOO_LONG_MIN = 65 // the longest rest any thread with nothing running is allowed, and a sweep
const HOST_MB = 100, HOST_MB_PER_THREAD = 3 // what the agent host may hold: its own program, and each thread in it

if (process.platform !== "darwin") { console.error("agent-memory reads macOS memory footprints; there is no reading for this platform."); process.exit(2) }
const run = (file, args) => execFileSync(file, args, { encoding: "utf8", maxBuffer: 1 << 28 })
const UNIT = { B: 1 / 1e6, K: 1 / 1e3, M: 1, G: 1e3 }
const footprint = new Map(run("/usr/bin/top", ["-l", "1", "-n", "5000", "-stats", "pid,mem"]).split("\n").flatMap((line) => {
  const m = /^\s*(\d+)\s+(\d+)([BKMG])/.exec(line)
  return m ? [[Number(m[1]), Number(m[2]) * UNIT[m[3]]]] : []
}))
// The environment is read only for the thread a process belongs to, and is never printed.
const processes = new Map(run("ps", ["-axEww", "-o", "pid=,ppid=,command="]).split("\n").flatMap((line) => {
  const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
  if (!m) return []
  const thread = /(?:^| )FRIZZ_THREAD=(\S+)/.exec(m[3]) ?? /"FRIZZ_THREAD":"([^"]+)"/.exec(m[3])
  return [[Number(m[1]), { parent: Number(m[2]), kind: kindOf(m[3]), thread: thread?.[1], mb: footprint.get(Number(m[1])) ?? 0 }]]
}))
function kindOf(command) {
  const name = command.split(" ")[0].split("/").at(-1)
  if (command.includes("fsmonitor--daemon run")) return "file-system monitor"
  if (/\/agent-host-daemon\.(js|ts)( |$)/.test(command)) return "agent host"
  if (/\/(claude-agent-broker|acp-daemon)\.(js|ts)( |$)/.test(command)) return PER_THREAD
  if (/\/codex-app-server-daemon\.(js|ts)( |$)/.test(command)) return "codex daemon"
  if (name === "claude" || name === "agy") return name
  if (/^codex/.test(name) && command.includes("app-server")) return "codex app-server"
  if (/^codex-code-mode/.test(name)) return "codex code mode"
  return undefined
}
const threadOf = (pid) => {
  for (let at = pid, hops = 0; processes.has(at) && hops < 40; at = processes.get(at).parent, hops++) if (processes.get(at).thread) return processes.get(at).thread
}

const frizzctl = promisify(execFile)
const json = async (...args) => JSON.parse((await frizzctl("frizzctl", [...args, "--json"], { maxBuffer: 1 << 26 })).stdout)
const board = new Map()
await Promise.all((await json("projects")).projects.map(async ({ slug }) => {
  for (const t of (await json("threads", slug, "--all").catch(() => ({}))).threads ?? []) board.set(t.slug, t)
}))

const kinds = new Map(), threads = new Map()
for (const [pid, p] of processes) {
  const thread = threadOf(pid)
  if (p.kind) { const k = kinds.get(p.kind) ?? []; k.push(p.mb); kinds.set(p.kind, k) }
  if (!thread) continue
  const t = threads.get(thread) ?? { runtime: 0, other: 0, agent: false, monitors: 0 }
  if (p.kind) t.runtime += p.mb; else t.other += p.mb
  if (p.kind === "claude" || p.kind === "agy") t.agent = true
  if (p.kind === "file-system monitor") t.monitors++
  threads.set(thread, t)
}
const gb = (mb) => `${(mb / 1e3).toFixed(1)} GB`
const sum = (list) => list.reduce((a, b) => a + b, 0)
console.log(`${"kind".padEnd(22)}count    total   mean   largest`)
for (const [kind, sizes] of [...kinds].sort((a, b) => sum(b[1]) - sum(a[1]))) {
  console.log(`${kind.padEnd(22)}${String(sizes.length).padStart(5)} ${gb(sum(sizes)).padStart(8)} ${`${Math.round(sum(sizes) / sizes.length)} MB`.padStart(6)} ${`${Math.round(Math.max(...sizes))} MB`.padStart(9)}`)
}

const loaded = [...threads].filter(([slug, t]) => t.agent && board.has(slug)).map(([slug, t]) => {
  const row = board.get(slug)
  return { slug, ...t, rested: row.runtime === "turn-idle", held: row.subAgents > 0 || row.shells > 0 || t.other > 0, idle: (Date.now() - Date.parse(row.lastActivityAt)) / 60_000 }
})
const free = loaded.filter((t) => t.rested && !t.held)
const strangers = [...threads].filter(([slug, t]) => t.agent && !board.has(slug)).length
console.log(`\n${loaded.length} threads loaded${strangers ? ` (and ${strangers} no board lists, such as a test's)` : ""}, ${gb(sum(loaded.map((t) => t.runtime)))}. ${loaded.filter((t) => t.rested).length} at rest, ${free.length} of them with nothing running:`)
for (const minutes of [5, 15, 30, 60]) {
  const past = free.filter((t) => t.idle >= minutes)
  console.log(`  at rest ${String(minutes).padStart(2)}m or more: ${String(past.length).padStart(3)} threads, ${gb(sum(past.map((t) => t.runtime)))}`)
}

const faults = [
  ...free.filter((t) => t.idle >= RESTED_TOO_LONG_MIN).map((t) => `${t.slug} has rested ${Math.round(t.idle)}m with nothing running and still holds ${Math.round(t.runtime)} MB`),
  ...loaded.filter((t) => t.monitors > 0).map((t) => `${t.slug} runs ${t.monitors} file-system monitor(s)`),
  ...(kinds.has(PER_THREAD) ? [`${kinds.get(PER_THREAD).length} threads each run a process of Frizz's own beside their agent, ${gb(sum(kinds.get(PER_THREAD)))} together`] : []),
  ...(kinds.get("agent host") ?? []).filter((mb) => mb > HOST_MB + HOST_MB_PER_THREAD * loaded.length).map((mb) => `an agent host holds ${Math.round(mb)} MB for ${loaded.length} threads`),
]
if (process.argv.includes("--check")) {
  console.log(faults.length ? `\n${faults.length} to look at:\n${faults.map((f) => `  ${f}`).join("\n")}` : "\nNothing that was taken out is back.")
  process.exit(faults.length ? 1 : 0)
}
