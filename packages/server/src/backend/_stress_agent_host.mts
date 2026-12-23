// Manual stress run, not CI: many Claude threads in ONE agent host, against the stand-in `claude`, with
// everything that can happen to them happening at random for a while: messages sent alone, in pairs and against
// a wake, threads put to sleep, agents killed, the Frizz server replaced (politely and not), and the host itself
// killed outright. It spends no quota. From the repo root:
//
//   nub packages/server/src/backend/_stress_agent_host.mts [seconds] [threads] [seed]     default: 45 16 random
//
// Exit 0 only when, at the end:
//   - no conversation ever had two agents on it once its starts had settled;
//   - no message reached an agent twice, and none the sender was told had arrived was lost;
//   - no send hung, and every thread still answers;
//   - nothing is left running, and nothing was rejected unhandled.
import { randomUUID } from "node:crypto"
import { execFileSync } from "node:child_process"
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { createClaudeAgentBrokerBridge, type ClaudeAgentBrokerBridge } from "./claude-agent-broker-bridge.ts"
import { claudeBrokerRecordPath, killBroker, liveBrokerRecord } from "./claude-broker-host.ts"

const SECONDS = Number(process.argv[2] ?? 45), THREADS = Number(process.argv[3] ?? 16)
const seed = Number(process.argv[4] ?? Math.floor(Math.random() * 1e9))
let state = seed
/** mulberry32: a failing run can be asked for again by its seed, as far as timing allows. */
const random = (): number => {
  state = (state + 0x6d2b79f5) | 0
  let t = Math.imul(state ^ (state >>> 15), 1 | state)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const pick = <T,>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!

const failures: string[] = []
const fail = (what: string): void => { failures.push(what); console.log(`  ✖ ${what}`) }
let unhandled = 0
process.on("unhandledRejection", (error) => { unhandled++; console.log("unhandled rejection", error) })
process.on("uncaughtException", (error) => { unhandled++; console.log("uncaught exception", error) })

const root = realpathSync(mkdtempSync(join(tmpdir(), "host-stress-")))
interface Thread { slug: string; sessionId: string; cwd: string; gen: number; endedAt: number }
const threads: Thread[] = Array.from({ length: THREADS }, (_, i) => {
  const cwd = join(root, `t${i}`)
  mkdirSync(cwd)
  return { slug: `t${i}`, sessionId: randomUUID(), cwd, gen: 0, endedAt: 0 }
})
// One executable a thread, so each agent writes what it was sent beside itself (fake-claude-cli.mjs).
const exe = (thread: Thread): string => join(thread.cwd, "fake-claude--basic.mjs")
for (const thread of threads) { copyFileSync(fileURLToPath(new URL("./claude-agent-sdk.fixtures/fake-claude-cli.mjs", import.meta.url)), exe(thread)); chmodSync(exe(thread), 0o700) }
const received = (thread: Thread): string[] => {
  let text = ""
  try { text = readFileSync(join(thread.cwd, "capture.jsonl"), "utf8") } catch { return [] }
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { kind: string; uuid?: string }).filter((r) => r.kind === "user-input").map((r) => r.uuid!)
}

// ONE BRIDGE A THREAD, because a bridge has one executable; the host does not care whose bridge asks.
const env = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", CLAUDE_CONFIG_DIR: join(root, "config") }
const results = new Map<string, number>()
const open = (thread: Thread): ClaudeAgentBrokerBridge => createClaudeAgentBrokerBridge({
  stateDir: root, executablePath: exe(thread), env,
  onEvent: (_slug, sessionId, event) => { if (event.kind === "result") results.set(sessionId, (results.get(sessionId) ?? 0) + 1) },
  ownedSessions: () => [{ threadSlug: thread.slug, sessionId: thread.sessionId, cwd: thread.cwd }],
})
const bridges = new Map(threads.map((thread) => [thread.slug, open(thread)]))
const bridge = (thread: Thread): ClaudeAgentBrokerBridge => bridges.get(thread.slug)!

// What was sent, and what its sender was told. `disturbed`: the thread's agent or its host was ended while the
// message was out, or just before or after, so it may have gone with the process before the agent read it. (Frizz
// puts no thread to sleep that soon after a message; here it is one more way to end an agent.) A server that is
// replaced excuses nothing: what an agent took, it keeps.
interface Sent { thread: Thread; id: string; told?: "arrived" | "failed"; error?: string; disturbed: boolean; /** When it was sent, then when its sender was told. */ at: number; sentAt: number }
const sent: Sent[] = []
const disturb = (which: readonly Thread[]): void => { for (const s of sent) if (which.includes(s.thread) && Date.now() - s.at < 1_500) s.disturbed = true; for (const t of which) { t.gen++; t.endedAt = Date.now() } }
// What happened to a thread, for the failure that has to be explained.
const started = Date.now()
const history: { slug: string; at: number; what: string }[] = []
const note = (slug: string, what: string): void => { history.push({ slug, at: Date.now() - started, what }) }
const around = (s: Sent): string => {
  const from = s.sentAt - started - 4_000, to = s.at - started + 2_500
  return history.filter((h) => (h.slug === s.thread.slug || h.slug === "*") && h.at > from && h.at < to).map((h) => `\n      ${h.at}ms ${h.what}`).join("")
}
const at = (thread: Thread) => ({ threadSlug: thread.slug, sessionId: thread.sessionId, cwd: thread.cwd })
async function send(thread: Thread): Promise<void> {
  const message: Sent = { thread, id: randomUUID(), disturbed: Date.now() - thread.endedAt < 1_500, at: Date.now(), sentAt: Date.now() }
  sent.push(message)
  note(thread.slug, `sending ${message.id.slice(0, 8)}`)
  const gen = thread.gen
  const late = sleep(40_000).then(() => "late" as const)
  const answer = bridge(thread).followUp({ ...at(thread), text: `message ${sent.length}`, deliveryId: message.id })
    .then(() => { message.told = "arrived" }, (error: Error) => { message.told = "failed"; message.error = error.message }).finally(() => { message.at = Date.now(); note(thread.slug, `${message.id.slice(0, 8)} ${message.told}${message.error ? `: ${message.error.slice(0, 70)}` : ""}`) })
  if (await Promise.race([answer, late]) === "late") fail(`${thread.slug}: a send was still unanswered after 40s`)
  if (thread.gen !== gen) message.disturbed = true
}
/** The agents running, one entry each: under a `node` that is itself a wrapper (Nub's), the stand-in is two
 *  processes with one command line, and the one Frizz started is the parent. */
const agents = (): { pid: number; sessionId: string }[] => {
  const all = execFileSync("ps", ["-Awwo", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 1 << 28 })
    .split("\n").filter((line) => line.includes(root) && line.includes("fake-claude--basic.mjs"))
    .flatMap((line) => { const m = /^\s*(\d+)\s+(\d+) .*--(?:session-id|resume)[ =]([\da-f-]{36})/u.exec(line); return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), sessionId: m[3]! }] : [] })
  return all.filter((agent) => !all.some((parent) => parent.pid === agent.ppid))
}
const record = (thread: Thread) => liveBrokerRecord(claudeBrokerRecordPath(root, thread.sessionId))
const hosts = new Set<number>()
const kill = (pid: number, signal: NodeJS.Signals): void => { try { process.kill(pid, signal) } catch {} }

const counts: Record<string, number> = {}
const acts: Record<string, (thread: Thread) => Promise<void>> = {
  "send": send,
  "send twice at once": async (t) => { await Promise.all([send(t), send(t)]) },
  "wake, then send": async (t) => { void bridge(t).wake(at(t)).catch(() => {}); await sleep(random() * 60); await send(t) },
  "sleep": async (t) => { disturb([t]); bridge(t).retireDaemon({ ...at(t), reason: "hibernate" }) },
  "sleep, then send": async (t) => { disturb([t]); bridge(t).retireDaemon({ ...at(t), reason: "hibernate" }); await send(t) },
  "sleep during a wake": async (t) => { const wake = bridge(t).wake(at(t)).catch(() => {}); await sleep(random() * 80); disturb([t]); bridge(t).retireDaemon({ ...at(t), reason: "hibernate" }); await wake },
  "interrupt": async (t) => { bridge(t).interruptTurn(at(t)) },
  "agent killed": async (t) => { const r = record(t); disturb([t]); if (r) kill(r.daemonPid, pick(["SIGKILL", "SIGTERM"])) },
  "server replaced": async (t) => { const old = bridge(t); bridges.set(t.slug, open(t)); await old.shutdown(); await bridge(t).warmUp() },
  "server killed": async (t) => { bridge(t).close(); bridges.set(t.slug, open(t)); await bridge(t).warmUp() },
}

console.log(`seed ${seed}: ${THREADS} threads for ${SECONDS}s`)
await Promise.all(threads.map((t) => bridge(t).spawnDispatch({ ...at(t), prompt: "begin" })))
for (const t of threads) { const r = record(t); if (r?.hostPid) hosts.add(r.hostPid) }
if (hosts.size !== 1) fail(`the threads started in ${hosts.size} hosts, not one`)

const until = Date.now() + SECONDS * 1_000
const lives = threads.map(async (thread) => {
  while (Date.now() < until) {
    const act = pick(Object.keys(acts))
    counts[act] = (counts[act] ?? 0) + 1
    if (!act.startsWith("send")) note(thread.slug, act)
    try { await acts[act]!(thread) } catch (error) { fail(`${thread.slug}: "${act}" threw: ${(error as Error).message}`) }
    const r = record(thread)
    if (r?.hostPid) hosts.add(r.hostPid)
    await sleep(random() * 250)
  }
})
const doom = (async () => {
  while (Date.now() < until - 6_000) {
    await sleep(6_000 + random() * 6_000)
    const host = threads.map(record).find((r) => r?.hostPid)?.hostPid
    if (!host) continue
    disturb(threads)
    note("*", `host ${host} killed`)
    counts["host killed"] = (counts["host killed"] ?? 0) + 1
    kill(host, "SIGKILL")
  }
})()
await Promise.all([...lives, doom])
console.log(`  ${Object.entries(counts).map(([what, n]) => `${what} ${n}`).join(" · ")}`)

await sleep(3_000)
const settled = agents().map((agent) => agent.sessionId)
const doubled = new Set(settled.filter((id, i) => settled.indexOf(id) !== i))
if (doubled.size) fail(`${doubled.size} conversation(s) with more than one agent: ${[...doubled].join(", ")}`)
for (const agent of agents()) if (!threads.some((t) => record(t)?.daemonPid === agent.pid)) fail(`agent ${agent.pid} runs and no record names it`)

const answered = await Promise.all(threads.map(async (thread) => {
  const before = results.get(thread.sessionId) ?? 0
  await send(thread)
  for (let i = 0; i < 200 && (results.get(thread.sessionId) ?? 0) <= before; i++) await sleep(50)
  return (results.get(thread.sessionId) ?? 0) > before
}))
if (answered.includes(false)) fail(`${answered.filter((ok) => !ok).length} thread(s) no longer answer: ${threads.filter((_, i) => !answered[i]).map((t) => t.slug)}`)

const arrivals = new Map(threads.map((t) => [t, received(t)]))
const times = (s: Sent): number => arrivals.get(s.thread)!.filter((id) => id === s.id).length
const twice = sent.filter((s) => times(s) > 1)
const lost = sent.filter((s) => s.told === "arrived" && !s.disturbed && times(s) === 0)
const refused = sent.filter((s) => s.told === "failed" && !s.disturbed)
if (twice.length) fail(`${twice.length} message(s) reached an agent twice`)
if (lost.length) fail(`${lost.length} message(s) were lost after their sender was told they had arrived: ${lost.slice(0, 3).map((s) => `\n    ${s.id.slice(0, 8)} on ${s.thread.slug}${around(s)}`).join("")}`)
if (refused.length) fail(`${refused.length} send(s) failed with nothing done to their thread: ${refused.slice(0, 3).map((s) => `\n    ${s.id.slice(0, 8)} on ${s.thread.slug}${around(s)}`).join("")}`)
console.log(`  ${sent.length} sent, ${sent.filter((s) => s.told === "arrived").length} arrived, ${sent.filter((s) => s.told === "failed").length} refused; ${hosts.size} host(s) over the run`)
const reasons = new Map<string, number>()
for (const s of sent) if (s.told === "failed") { const why = (s.error ?? "").replace(/[\da-f-]{36}/gu, "…").slice(0, 160); reasons.set(why, (reasons.get(why) ?? 0) + 1) }
for (const [why, n] of reasons) console.log(`    ${n} × ${why}`)

for (const thread of threads) { bridge(thread).close(); killBroker(root, thread.sessionId) }
for (let i = 0; i < 300 && (agents().length || [...hosts].some((pid) => { try { process.kill(pid, 0); return true } catch { return false } })); i++) await sleep(100)
const left = agents()
if (left.length) { fail(`${left.length} agent(s) left running`); for (const agent of left) kill(agent.pid, "SIGKILL") }
for (const pid of hosts) { let up = false; try { process.kill(pid, 0); up = true } catch {} if (up) { fail(`host ${pid} still runs with no thread in it`); kill(pid, "SIGKILL") } }
if (unhandled) fail(`${unhandled} unhandled rejection(s) or exception(s)`)
rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
console.log(failures.length ? `${failures.length} failure(s)` : "✔ passed")
process.exit(failures.length ? 1 : 0)
