// LIVE PROBE: what does waking a hibernated Claude thread cost — in time, and in prompt cache?
//   nub packages/server/src/backend/_live_broker_wake.mts [transcript.jsonl]
//
// The real `claude` runs under Frizz's real broker, against a mock Messages API on loopback, so it
// spends no tokens and the request bodies can be compared byte for byte. The prompt cache is a prefix
// match: a resume that sends the same prefix as the warm process reads the cache, and one that does
// not pays for the whole conversation again. Reported per scenario: how much of the earlier request is
// repeated exactly, what the first difference is, and the time from the wake to the API request.
//
// Given a transcript it resumes a COPY of it (in a throwaway project folder), for the wake at a real size.
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { connectClaudeBroker } from "./claude-broker-client.ts"
import { forkBroker, killBroker } from "./claude-broker-host.ts"

const VERBOSE = process.env.FRIZZ_PROBE_VERBOSE === "1"
const claudeBin = process.env.FRIZZ_PROBE_CLAUDE ?? execFileSync("which", ["claude"], { encoding: "utf8" }).trim()
const contract = readFileSync(new URL("../WORKER_PROMPT.claude.bypass.golden.txt", import.meta.url), "utf8")
const pluginDir = resolve(import.meta.dirname, "../../../../cc-worker")
// A stand-in `node` for the daemon alone (a shell script that adds flags and execs the real one).
if (process.env.FRIZZ_PROBE_NODE) process.execPath = process.env.FRIZZ_PROBE_NODE
const MODEL = process.env.FRIZZ_PROBE_MODEL ?? "opus"
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "frizz-wake-repo-")))
const stateDir = mkdtempSync(join(tmpdir(), "frizz-wake-state-"))
const projectDir = join(homedir(), ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"))
const git = (...a: string[]) => execFileSync("git", ["-C", cwd, ...a], { stdio: "ignore" })
execFileSync("git", ["init", "-q", cwd])
writeFileSync(join(cwd, "CLAUDE.md"), "Answer in one word.\n")
git("add", "-A"); git("-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "one")

type Body = { model: string; system?: unknown; tools?: unknown[]; messages: { role: string; content: unknown }[] }
const seen: { at: number; body: Body }[] = []
let asked = 0 // every request that could cost tokens, side ones included
const server = createServer((req, res) => {
  const chunks: Buffer[] = []
  if (VERBOSE) console.log(`  api ${req.method} ${req.url}`)
  if (req.url?.startsWith("/v1/messages")) asked++
  req.on("data", (c) => chunks.push(c)).on("end", () => {
    if (!req.url?.startsWith("/v1/messages") || req.url.includes("count_tokens")) { res.writeHead(200, { "content-type": "application/json" }); res.end('{"input_tokens":1}'); return }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Body & { stream?: boolean }
    // Side requests (a title, a quota probe) carry no tools; only the conversation's own are compared.
    if ((body.tools?.length ?? 0) > 3) seen.push({ at: Date.now(), body })
    const message = { id: `msg_${seen.length}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }
    if (!body.stream) { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ...message, content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" })); return }
    res.writeHead(200, { "content-type": "text/event-stream" })
    const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    send("message_start", { message })
    send("content_block_start", { index: 0, content_block: { type: "text", text: "" } })
    send("content_block_delta", { index: 0, delta: { type: "text_delta", text: "ok" } })
    send("content_block_stop", { index: 0 })
    send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } })
    send("message_stop", {})
    res.end()
  })
})
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

/** The request as the cache sees it: every block in order, without the markers that move along it. */
function blocks(body: Body): string[] {
  const strip = (v: unknown): unknown => Array.isArray(v) ? v.map(strip) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== "cache_control").map(([k, x]) => [k, strip(x)])) : v
  const list = (c: unknown) => typeof c === "string" ? [{ type: "text", text: c }] : (c as unknown[])
  return [
    ...(body.tools ?? []).map((t) => `tool ${JSON.stringify(strip(t))}`),
    ...list(body.system ?? []).map((s) => `system ${JSON.stringify(strip(s))}`),
    ...body.messages.flatMap((m) => list(m.content).map((c) => `${m.role} ${JSON.stringify(strip(c))}`)),
  ]
}
function compare(before: Body, after: Body): string {
  const a = blocks(before), b = blocks(after)
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  const size = (x: string[]) => x.reduce((n, s) => n + s.length, 0)
  if (i === a.length) return `the whole earlier request repeats (${a.length} blocks, ${size(a)} chars)`
  let at = 0
  while (a[i]![at] === b[i]?.[at] && at < a[i]!.length) at++
  return `${((100 * size(a.slice(0, i))) / size(a)).toFixed(0)}% repeats, then block ${i} differs:\n      was ${JSON.stringify(a[i]!.slice(Math.max(0, at - 60), at + 120))}\n      now ${JSON.stringify((b[i] ?? "(absent)").slice(Math.max(0, at - 60), at + 120))}`
}

// Where the wake's seconds go: the CPU the agent host and `claude` used until the request left.
interface Pids { host: number; claude: number }
function cpu(pids: Pids): string {
  const rows = execFileSync("ps", ["-axo", "pid=,time="], { encoding: "utf8", maxBuffer: 1 << 28 }).split("\n").map((l) => l.trim().split(/\s+/))
  const of = (pid: number) => rows.find((r) => r[0] === String(pid))?.[1]
  return `host ${of(pids.host)}, claude ${of(pids.claude)}`
}
function footprints(pids: Pids): string {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 1 << 28 }).split("\n").map((l) => l.trim().split(/\s+/))
  const of = (pid: string) => /Footprint: ([\d.]+ \w+)/.exec(execFileSync("/usr/bin/footprint", ["-p", pid], { encoding: "utf8" }))?.[1]
  const claude = rows.find((r) => r[0] === String(pids.claude))?.[0]
  const under = (pid: string): string[] => rows.filter((r) => r[1] === pid).flatMap((r) => [r.slice(2).join(" ").includes("fsmonitor--daemon") ? "fsmonitor" : r[2]!.split("/").at(-1)!, ...under(r[0]!)])
  return `host ${of(String(pids.host))}, claude ${claude ? of(claude) : "gone"}; under claude: ${claude ? under(claude).join(" ") || "nothing" : "-"}`
}
const base0 = Object.fromEntries(["PATH", "HOME", "USER", "LANG", "SHELL", "TMPDIR"].filter((k) => process.env[k]).map((k) => [k, process.env[k]!]))
// FRIZZ_PROBE_ENV="A=1,B=2" reaches `claude`, to measure one of its own switches.
const extraEnv = Object.fromEntries((process.env.FRIZZ_PROBE_ENV ?? "").split(",").filter(Boolean).map((e) => e.split("=") as [string, string]))
let running: string | undefined
async function start(sessionId: string, resume: boolean, append = contract) {
  const t0 = Date.now()
  const record = await forkBroker({
    stateDir, cwd, sessionId, ...(process.env.FRIZZ_PROBE_HOST ? { host: { entry: process.env.FRIZZ_PROBE_HOST } } : {}), executablePath: claudeBin, env: base0, permissionMode: "bypassPermissions", model: MODEL, effort: "high", resume, pluginDir, appendSystemPrompt: append,
    workerEnv: { ...extraEnv, ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: "sk-ant-mock", FRIZZ_THREAD: "wake-probe" },
  })
  const ready = Date.now() - t0
  running = sessionId
  let results = 0
  const client = connectClaudeBroker(record.socketPath, {
    onEvent: (e) => { if (VERBOSE) console.log(`  event ${JSON.stringify(e).slice(0, 220)}`); if (e.kind === "result") results++ },
    onDiagnostic: (d) => { if (VERBOSE) console.log(`  diagnostic ${JSON.stringify(d).slice(0, 300)}`) },
  })
  const send = async (text: string) => {
    const want = results + 1, from = seen.length, sent = Date.now()
    client.sendInput({ id: randomUUID(), text })
    while (results < want) { if (Date.now() - sent > 25_000) throw new Error("no result within 25s"); await new Promise((r) => setTimeout(r, 10)) }
    return { request: seen.slice(from).at(-1)!, toRequest: (seen[from]?.at ?? Number.NaN) - sent, requestAt: seen[from]?.at ?? Number.NaN }
  }
  return { t0, ready, send, settled: () => { const w = client.liveWork(); return w !== undefined && w.tasks.length === 0 && w.mcpServers.length === 0 }, pids: { host: record.hostPid!, claude: record.daemonPid }, stop: async () => { client.close(); killBroker(stateDir, sessionId, "hibernate"); await new Promise((r) => setTimeout(r, 1500)) } }
}

try {
  const real = process.argv[2]
  if (real) {
    const sessionId = randomUUID()
    mkdirSync(projectDir, { recursive: true })
    copyFileSync(real, join(projectDir, `${sessionId}.jsonl`))
    const mb = statSync(real).size / 1e6
    for (let i = 0; i < 2; i++) {
      const s = await start(sessionId, true)
      const r = await s.send("Reply with ok.")
      const used = cpu(s.pids)
      const warm = await s.send("Again.")
      console.log(`${mb.toFixed(1)} MB transcript: daemon ready ${s.ready} ms, API request ${r.requestAt - s.t0} ms after the wake (${blocks(r.request.body).join("").length} chars sent); a warm send reaches the API in ${warm.toRequest} ms; CPU by then: ${used}`)
      if (process.env.FRIZZ_PROBE_FOOTPRINT) { await new Promise((r) => setTimeout(r, 8000)); console.log(`at rest: ${footprints(s.pids)}; CPU ${cpu(s.pids)}`); break }
      await s.stop()
    }
  } else if (process.env.FRIZZ_PROBE_FOOTPRINT) {
    // What one resting thread's processes hold (macOS): a session, two turns, ten seconds of rest.
    const sessionId = randomUUID()
    const s = await start(sessionId, false)
    await s.send("Reply with ok.")
    await s.send("Again.")
    await new Promise((r) => setTimeout(r, 10_000))
    console.log(`at rest: ${footprints(s.pids)}`)
  } else {
    const sessionId = randomUUID()
    const s = await start(sessionId, false)
    await s.send("Reply with ok.")
    let last = await s.send("Again.")
    console.log(`warm: a send reaches the API in ${last.toRequest} ms; ${blocks(last.request.body).join("").length} chars`)
    await s.stop()
    const scenario = async (name: string, change: () => void, append = contract) => {
      change()
      const w = await start(sessionId, true, append)
      const r = await w.send(`After: ${name}.`)
      if (append !== contract) console.log(`  the new rule reached the model: ${JSON.stringify(r.request.body).includes("One more rule.")}, ${blocks(r.request.body).findIndex((b) => b.includes("One more rule."))} of ${blocks(r.request.body).length} blocks`)
      console.log(`- ${name}: API request ${r.requestAt - w.t0} ms after the wake (daemon ready ${w.ready}); ${compare(last.request.body, r.request.body)}`)
      last = r
      await w.stop()
    }
    await scenario("nothing changed", () => {})
    // Someone starts typing (thread-typing.ts): awake for a while with nothing said, then the message.
    const transcript = join(projectDir, `${sessionId}.jsonl`)
    const [bytes, before] = [statSync(transcript).size, asked]
    const typed = await start(sessionId, true)
    await new Promise((r) => setTimeout(r, 8_000))
    console.log(`- woken by typing: after 8s with nothing said, ${asked - before} model requests, transcript grew ${statSync(transcript).size - bytes} bytes, holds nothing but the conversation: ${typed.settled()}`)
    const said = await typed.send("After: typing.")
    console.log(`  then the message reaches the API in ${said.toRequest} ms; ${compare(last.request.body, said.request.body)}`)
    last = said
    await typed.stop()
    await scenario("a commit and a dirty file in the repo", () => { writeFileSync(join(cwd, "b.txt"), "b"); git("add", "-A"); git("-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "two"); writeFileSync(join(cwd, "c.txt"), "c") })
    await scenario("CLAUDE.md edited", () => writeFileSync(join(cwd, "CLAUDE.md"), "Answer in one word, politely.\n"))
    await scenario("the worker contract changed (a Frizz update)", () => {}, `${contract}\nOne more rule.\n`)
  }
} finally {
  if (running) killBroker(stateDir, running)
  server.close(); server.closeAllConnections()
  rmSync(cwd, { recursive: true, force: true }); rmSync(stateDir, { recursive: true, force: true }); rmSync(projectDir, { recursive: true, force: true })
}
process.exit(0)
