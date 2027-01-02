// LIVE PROOF: what Frizz runs around an agent's shell commands, on the real Claude Code and the real Codex.
//   nub packages/server/src/backend/_live_command_checks.mts            [claude|codex]
//   CLAUDE_BIN / CODEX_BIN name other binaries (default: Frizz's own provisioned pins, then PATH)
//
// Both run under Frizz's real bridges against a mock model on this machine, so neither needs an account.
// The mock asks for one command a turn. `node` is a wrapper that writes down what it was asked to run, so
// the run shows two things no unit test can: the refusal reaches the model from the real harness, in that
// harness's own words, and an ordinary command starts no Node on the way (agent-hook-cost.test.ts holds the
// registrations to the same). Claude's sub-agent and a plugin reload are covered too: a check that stopped
// answering after either would let a command through that it used to refuse.
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type ServerResponse } from "node:http"
import { homedir, tmpdir } from "node:os"
import { delimiter, join, resolve } from "node:path"
import Database from "../sqlite.ts"
import { codexScratchpadHookConfig } from "../dispatch.ts"
import { createInteractionStore } from "../interaction-store.ts"
import { provisionedBinary, runtimesRoot } from "../runtimes.ts"
import { createClaudeAgentBrokerBridge } from "./claude-agent-broker-bridge.ts"
import { CODEX_APP_SERVER_SUPPORTED_VERSION, CodexAppServerBridge } from "./codex-app-server.ts"
import { killNativeListener, nativeListenCodexAppServerHost } from "./codex-app-server-native.ts"

const only = process.argv[2]
const root = realpathSync(mkdtempSync(join(tmpdir(), "frizz-command-checks-")))
const repo = join(root, "repo"), bin = join(root, "bin"), starts = join(root, "node-starts.log")
for (const dir of [repo, bin]) mkdirSync(dir)
execFileSync("git", ["init", "-q", repo])
const plugin = resolve(import.meta.dirname, "../../../../cc-worker")
writeFileSync(join(bin, "node"), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(starts)}\nexec ${JSON.stringify(process.execPath)} "$@"\n`)
chmodSync(join(bin, "node"), 0o755)
const nodeStarts = (): string[] => (existsSync(starts) ? readFileSync(starts, "utf8").split("\n") : []).filter((line) => line.includes("/hooks/"))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (what: string, ready: () => boolean, ms = 40_000) => {
  for (const start = Date.now(); !ready(); await sleep(50)) if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`)
}
let failures = 0
const check = (label: string, ok: boolean, detail: unknown = "") => { if (!ok) failures++; console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok || detail === "" ? "" : ` — ${JSON.stringify(detail)?.slice(0, 600)}`}`) }

// ---- the mock model: `RUN[<command>]` in the newest message is one shell call, `AGENT[…]` one sub-agent ----
const seen: string[] = []
const server = createServer((req, res) => {
  let raw = ""
  req.on("data", (chunk) => { raw += chunk }).on("end", () => {
    const url = (req.url ?? "").split("?")[0]!
    if (url.endsWith("/responses")) return codexModel(JSON.parse(raw), res)
    if (url.endsWith("/v1/messages")) return claudeModel(JSON.parse(raw), res)
    res.writeHead(url.includes("count_tokens") ? 200 : 404, { "content-type": "application/json" }).end('{"input_tokens":1}')
  })
})
const sse = (res: ServerResponse) => {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
  return (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
}
function claudeModel(body: { model: string; stream?: boolean; messages: { role: string; content: unknown }[] }, res: ServerResponse): void {
  const last = JSON.stringify(body.messages.slice(body.messages.findLastIndex((m) => m.role === "assistant") + 1))
  seen.push(last)
  const run = /RUN\[(.*?)\]/.exec(last)?.[1], agent = /AGENT\[(.*?)\]/.exec(last)?.[1]
  const tool = last.includes("tool_result") ? undefined
    : agent ? { name: "Agent", input: { description: "helper", prompt: `RUN[${agent}]`, subagent_type: "general-purpose", run_in_background: true } }
    : run ? { name: "Bash", input: { command: run, description: "Probing" } } : undefined
  const block = tool ? { type: "tool_use", id: `toolu_${randomUUID().replaceAll("-", "")}`, ...tool } : { type: "text", text: "ok" }
  const stop = { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }
  const message = { id: `msg_${randomUUID()}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }
  if (!body.stream) { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ...message, content: [block], ...stop })); return }
  const send = sse(res)
  send("message_start", { message })
  send("content_block_start", { index: 0, content_block: tool ? { ...block, input: {} } : { type: "text", text: "" } })
  send("content_block_delta", { index: 0, delta: tool ? { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } : { type: "text_delta", text: "ok" } })
  send("content_block_stop", { index: 0 })
  send("message_delta", { delta: stop, usage: { output_tokens: 1 } })
  send("message_stop", {})
  res.end()
}
function codexModel(body: { input?: Record<string, any>[]; tools?: Record<string, any>[] }, res: ServerResponse): void {
  const input = body.input ?? []
  const text = (item: Record<string, any>) => (item.content ?? []).map((c: { text?: string }) => c.text ?? "").join("")
  const at = input.findLastIndex((item) => item.role === "user" && text(item).includes("RUN["))
  const since = input.slice(at + 1)
  seen.push(JSON.stringify(since))
  const run = at >= 0 && !since.some((item) => /call/.test(String(item.type))) ? /RUN\[(.*?)\]/.exec(text(input[at]!))?.[1] : undefined
  const id = randomUUID()
  const item = run
    ? { type: "function_call", id: `fc_${id}`, call_id: `call_${id}`, name: "exec_command", arguments: JSON.stringify({ cmd: run, yield_time_ms: 1_000 }) }
    : { type: "message", role: "assistant", id: `msg_${id}`, content: [{ type: "output_text", text: "done" }] }
  const send = sse(res)
  send("response.created", { response: { id } })
  send("response.output_item.done", { item })
  send("response.completed", { response: { id, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } })
  res.end()
}
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

/** One turn that asks for `command`: what the model was told came of it, and which hook scripts Node ran. */
async function ask(turn: (text: string) => Promise<void>, command: string): Promise<{ told: string; node: string[] }> {
  const from = seen.length, before = nodeStarts().length
  await turn(`RUN[${command}]`)
  return { told: seen.slice(from).join("\n"), node: nodeStarts().slice(before) }
}
async function shared(name: string, turn: (text: string) => Promise<void>, words: RegExp, rulesInNode: boolean): Promise<void> {
  const ordinary = await ask(turn, `touch ${name}-ran && echo made 2>&1`)
  check(`${name}: an ordinary command runs, and starts no Node`, existsSync(join(repo, `${name}-ran`)) && ordinary.node.length === 0, ordinary)
  const refused = await ask(turn, `sleep 0.2 && touch ${name}-escaped &`)
  await sleep(800)
  check(`${name}: an escaping background job is refused in this harness's words, and never runs`, words.test(refused.told) && !existsSync(join(repo, `${name}-escaped`)), refused)
  check(`${name}: the refusal ${rulesInNode ? "came from the rules, which Node was started for" : "started no Node either"}`, rulesInNode ? refused.node.length === 1 && refused.node[0]!.includes("bash-background.mjs") : refused.node.length === 0, refused.node)
  const joined = await ask(turn, `(sleep 0.1; touch ${name}-joined) & wait`)
  check(`${name}: a job the command waits for is let through`, existsSync(join(repo, `${name}-joined`)), joined)
}

async function claude(): Promise<void> {
  const threadSlug = "claude-checks", sessionId = randomUUID()
  let results = 0
  const keep = Object.fromEntries(["HOME", "USER", "LANG", "SHELL", "TMPDIR"].filter((k) => process.env[k]).map((k) => [k, process.env[k]!]))
  const stateDir = join(root, "claude-state"), loaded = join(root, "cc-worker")
  // A copy of the plugin the run can move under the session, beside the board its hooks import.
  execFileSync("cp", ["-R", plugin, loaded]); execFileSync("cp", ["-R", resolve(plugin, "../board"), join(root, "board")]); rmSync(join(loaded, "tsconfig.json"))
  const bridge = createClaudeAgentBrokerBridge({
    stateDir, executablePath: process.env.CLAUDE_BIN ?? execFileSync("which", ["claude"], { encoding: "utf8" }).trim(),
    env: { ...keep, PATH: `${bin}${delimiter}${process.env.PATH}`, ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: "sk-ant-mock" },
    workerEnv: { pluginDir: loaded },
    onEvent: (_slug, _sid, event) => { if (event.kind === "result") results++ },
  })
  const turn = async (text: string): Promise<void> => {
    const before = results
    await bridge.followUp({ threadSlug, sessionId, cwd: repo, text, permissionMode: "bypassPermissions" } as Parameters<typeof bridge.followUp>[0])
    await until(`the turn for ${text}`, () => results > before)
  }
  try {
    await bridge.spawnDispatch({ threadSlug, sessionId, cwd: repo, prompt: "hello", permissionMode: "bypassPermissions", model: "opus" })
    await until("the first turn", () => results > 0)
    const words = /Frizz blocked an untracked shell background job.*run_in_background:true/
    await shared("claude", turn, words, false)

    const from = seen.length
    await turn("AGENT[touch claude-child-escaped &]")
    await until("the sub-agent's command to be answered", () => seen.slice(from).some((told) => words.test(told)))
    await sleep(500)
    check("claude: a sub-agent's escaping job is refused too", !existsSync(join(repo, "claude-child-escaped")))

    mkdirSync(join(loaded, "skills", "added"), { recursive: true })
    writeFileSync(join(loaded, "skills", "added", "SKILL.md"), "---\nname: added\ndescription: moves the plugin\n---\n")
    const after = await ask(turn, "touch claude-reloaded-escaped &")
    await sleep(300)
    check("claude: and still is after the session re-read its plugin", words.test(after.told) && !existsSync(join(repo, "claude-reloaded-escaped")), after)
  } finally {
    bridge.releaseSession(threadSlug, sessionId, "session-deleted")
    bridge.close()
    rmSync(join(homedir(), ".claude", "projects", repo.replace(/[^a-zA-Z0-9]/g, "-")), { recursive: true, force: true })
  }
}

async function codex(): Promise<void> {
  const codexHome = join(root, "codex-home"), threadSlug = "codex-checks", sessionId = "session-codex-checks"
  mkdirSync(codexHome)
  writeFileSync(join(codexHome, "config.toml"), [`model = "mock-model"`, `model_provider = "mock"`, `[model_providers.mock]`, `name = "mock"`, `base_url = "${base}/v1"`, `wire_api = "responses"`, ``].join("\n"))
  // Inherited by the app-server, so nothing reads or writes the real ~/.codex.
  process.env.CODEX_HOME = codexHome
  process.env.PATH = `${bin}${delimiter}${process.env.PATH}`
  const db = new Database(join(root, "ui.db"))
  let id = 0
  const interactions = createInteractionStore(db, { projectId: "checks", now: () => new Date(), id: () => `i-${++id}` })
  const bridge = new CodexAppServerBridge({
    projectId: "checks", projectDir: repo, stateDir: root, db, interactions,
    workerConfig: (_slug, session) => codexScratchpadHookConfig(join(plugin, "hooks", "scratchpad.mjs"), session),
    codexBin: process.env.CODEX_BIN || provisionedBinary("codex", runtimesRoot(), CODEX_APP_SERVER_SUPPORTED_VERSION) || "codex",
    host: nativeListenCodexAppServerHost, now: () => new Date(), id: () => `c-${++id}`, requestTimeoutMs: 60_000, diagnostic: () => {},
  })
  const settled = () => until("the Codex turn", () => bridge.binding(threadSlug, sessionId)?.currentTurnId == null)
  try {
    await bridge.spawnDispatch({ threadSlug, sessionId, cwd: repo, prompt: "hello", sandbox: "danger-full-access", baseInstructions: "probe" })
    await settled()
    await shared("codex", async (text) => { await bridge.followUp({ threadSlug, sessionId, text }); await settled() }, /Frizz blocked an untracked shell background job.*yield_control\(\)/, true)
  } finally {
    bridge.close(); interactions.dispose?.(); db.close()
    try { killNativeListener(root, "checks") } catch { /* never started */ }
  }
}

for (const [name, run] of Object.entries({ claude, codex })) {
  if (only && only !== name) continue
  try { await run() } catch (error) { failures++; console.log(`FAIL  ${name}: ${(error as Error).stack ?? error}`) }
}
server.close(); server.closeAllConnections()
await sleep(1_000)
rmSync(root, { recursive: true, force: true })
console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
