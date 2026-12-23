// LIVE PROBE: does the real `claude` tell Frizz about everything ending its process would lose?
//   nub packages/server/src/backend/_live_broker_live_work.mts     [shell|subagent|workflow,…]   (FRIZZ_PROBE_CLAUDE as in _live_broker_wake.mts)
//
// Hibernation takes a rested thread's process after minutes only while its session reports nothing live
// (thread-hibernation.ts), so what `background_tasks_changed` leaves out is work Frizz would end. The real
// CLI runs under the real broker and bridge against a mock Messages API that asks for one tool call a
// turn: a background shell, a sub-agent, a Workflow. For each: is it reported while it runs, does a
// server that restarts beside it hear of it, and is the session settled again once it has ended?
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { claudeLiveWorkHold, claudeSettled } from "../thread-hibernation.ts"
import { createClaudeAgentBrokerBridge } from "./claude-agent-broker-bridge.ts"

const claudeBin = process.env.FRIZZ_PROBE_CLAUDE ?? execFileSync("which", ["claude"], { encoding: "utf8" }).trim()
const HELD_MS = 9_000 // how long the mock keeps a sub-agent or a workflow's agent thinking
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "frizz-live-work-")))
const stateDir = mkdtempSync(join(tmpdir(), "frizz-live-state-"))
execFileSync("git", ["init", "-q", cwd])

const TOOLS: Record<string, { name: string; input: object }> = {
  shell: { name: "Bash", input: { command: "sleep 9", description: "Waiting", run_in_background: true } },
  subagent: { name: "Agent", input: { description: "held helper", prompt: "HELD: say ok", subagent_type: "general-purpose", run_in_background: true } },
  workflow: { name: "Workflow", input: { script: "export const meta = { name: 'held', description: 'one held agent' }\nreturn await agent('HELD: say ok')" } },
}
const server = createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on("data", (c) => chunks.push(c)).on("end", async () => {
    if (!req.url?.startsWith("/v1/messages") || req.url.includes("count_tokens")) { res.writeHead(200, { "content-type": "application/json" }); res.end('{"input_tokens":1}'); return }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { model: string; stream?: boolean; tools?: { name: string }[]; messages: { role: string; content: unknown }[] }
    // Everything since the model last spoke: Claude Code sends its own notes as messages after the person's.
    const last = JSON.stringify(body.messages.slice(body.messages.findLastIndex((m) => m.role === "assistant") + 1))
    if (process.env.FRIZZ_PROBE_VERBOSE === "1") console.log(`  api: ${body.tools?.map((t) => t.name).join(" ")}; ${last.slice(0, 260)}`)
    const wanted = /RUN (\w+)/.exec(last)?.[1]
    const tool = wanted && !last.includes("tool_result") ? TOOLS[wanted] : undefined
    if (JSON.stringify(body.messages[0]?.content ?? "").includes("HELD: say ok")) await new Promise((r) => setTimeout(r, HELD_MS))
    const message = { id: `msg_${randomUUID()}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }
    const block = tool ? { type: "tool_use", id: `toolu_${randomUUID().replaceAll("-", "")}`, name: tool.name, input: tool.input } : { type: "text", text: "ok" }
    if (!body.stream) { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ...message, content: [block], stop_reason: tool ? "tool_use" : "end_turn" })); return }
    res.writeHead(200, { "content-type": "text/event-stream" })
    const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    send("message_start", { message })
    send("content_block_start", { index: 0, content_block: tool ? { ...block, input: {} } : { type: "text", text: "" } })
    send("content_block_delta", { index: 0, delta: tool ? { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } : { type: "text_delta", text: "ok" } })
    send("content_block_stop", { index: 0 })
    send("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } })
    send("message_stop", {})
    res.end()
  })
})
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

const threadSlug = "live-work-probe", sessionId = randomUUID()
let results = 0
const env = Object.fromEntries(["PATH", "HOME", "USER", "LANG", "SHELL", "TMPDIR"].filter((k) => process.env[k]).map((k) => [k, process.env[k]!]))
const open = () => createClaudeAgentBrokerBridge({
  stateDir, executablePath: claudeBin, env: { ...env, ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: "sk-ant-mock" },
  workerEnv: { pluginDir: resolve(import.meta.dirname, "../../../../cc-worker") },
  ownedSessions: () => [{ threadSlug, sessionId, cwd }],
  onEvent: (_slug, _session, event) => { if (process.env.FRIZZ_PROBE_VERBOSE === "1") console.log(`  event ${JSON.stringify(event).slice(0, 260)}`); if (event.kind === "result") results++ },
})
let bridge = open()
const until = async (what: string, ready: () => boolean, ms = 40_000) => {
  const deadline = Date.now() + ms
  while (!ready()) { if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 25)) }
}
let failed = 0
const check = (ok: boolean, what: string, detail: unknown = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${what} ${detail === "" ? "" : JSON.stringify(detail)}`) }
const work = () => bridge.liveWork(threadSlug, sessionId)
try {
  await bridge.spawnDispatch({ threadSlug, sessionId, cwd, prompt: "hello", permissionMode: "bypassPermissions", model: "opus" })
  await until("the first turn", () => results >= 1)
  check(claudeSettled(work()), "a session that ran one plain turn is settled", work())
  for (const kind of process.argv[2]?.split(",") ?? Object.keys(TOOLS)) {
    const before = results
    await bridge.followUp({ threadSlug, sessionId, cwd, text: `RUN ${kind}`, permissionMode: "bypassPermissions" } as Parameters<typeof bridge.followUp>[0])
    await until(`the turn that starts the ${kind}`, () => results > before)
    check(claudeLiveWorkHold(work()) === "background-tasks", `${kind}: reported once its turn has ended`, work())
    await bridge.shutdown()
    bridge = open()
    await bridge.warmUp()
    await until("the restarted server's first reading", () => work() !== undefined)
    check(claudeLiveWorkHold(work()) === "background-tasks", `${kind}: a restarted server hears of it`, work()?.tasks.map((t) => t.taskType))
    await until(`the ${kind} to end`, () => claudeSettled(work()))
    check(true, `${kind}: settled again once it ended`)
    await until("its report to be read", () => results > before + 1, 15_000).catch(() => console.log("  (no turn followed)"))
  }
} catch (error) {
  failed++
  console.log(`FAIL ${(error as Error).message}`, JSON.stringify(work()))
} finally {
  bridge.releaseSession(threadSlug, sessionId, "session-deleted")
  bridge.close()
  server.close(); server.closeAllConnections()
  await new Promise((r) => setTimeout(r, 500))
  rmSync(cwd, { recursive: true, force: true }); rmSync(stateDir, { recursive: true, force: true })
  rmSync(join(homedir(), ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-")), { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
