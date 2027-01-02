import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createServer, type Server } from "node:http"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
// @ts-expect-error — the worker plugin is plain .mjs shipped loose beside the server; it has no types.
import { CLI, TOOLS } from "../../../cc-worker/lib/frizz-tools.mjs"
import { questionFenceBlocks, readSignedOff, signedOffOutput } from "@frizz/shared"
import type { Api } from "../../web/src/api/contract.ts"
import { buildWorkerPrompt } from "./workerPrompt.ts"

// Drives the REAL cc-worker/bin/frizzctl as a child process — its real argv, stdin, stdout and exit code
// — against a REAL http server standing in for Frizz's RPC surface. Nothing is imported from the command
// line itself: a worker reaches it through a shell, so that is the only honest way to test it.

// The module is run directly where a test only needs an answer; the tests that go through a real shell
// put the plugin's own bin/ on PATH and call `frizzctl`, which is the launcher a worker actually runs.
const BIN = fileURLToPath(new URL("../../../cc-worker/bin", import.meta.url))
const FRIZZCTL = join(BIN, "frizzctl.mjs")

interface Seen { url: string; body: any }
interface Fake { port: number; seen: Seen[]; close(): void; stateDir: string }

/** What a procedure answers when a test has nothing particular to say about it: the smallest result its
 *  handler accepts as success. A handler that reads a field this leaves out fails the examples test.
 *
 *  TYPED BY THE SERVER'S OWN CONTRACT, so a canned answer the server would never send fails the type-check.
 *  Untyped until 2026-12-22, `projectsList` answered `{ dir, open }` here, the two fields `frizzctl
 *  projects` had made up, and the suite was green while the command printed `undefined` for every project. */
const PLAUSIBLE: { [P in keyof Api]?: (body: any) => Awaited<ReturnType<Api[P]>> } = {
  dispatch: () => ({ slug: "spawned-child", sessionId: "sid-spawned-child" }),
  ownInbox: () => ({ items: [] }),
  steerThread: (body) => ({ slug: body.to, title: "The other thread", delivery: "resting" }),
  askThread: (body) => ({ id: "ask_ab12cd34ef56", slug: body.to, title: "The other thread", delivery: "running" }),
  replyThreadAsk: (body) => ({ id: body.id, outcome: body.later ? "deferred" : "answered", slug: "asker", title: "The asker", stillOwed: [] }),
  spawnThread: (body) => ({ slug: "spawned-child", sessionId: "sid-spawned-child", project: body.project }),
  spawnChild: () => ({ slug: "spawned-child", sessionId: "sid-spawned-child" }),
  adoptChildThread: (body) => ({ slug: body.thread, title: "Fix the resolver", delivery: "running", questions: [], steps: 0 }),
  promoteChildThread: (body) => ({ slug: body.thread, title: "Fix the resolver", delivery: "resting", parent: { slug: body.from, title: "The parent" } }),
  upsertOwnLink: (body) => ({ link: { id: "lnk_1", kind: "link", label: body.label, target: body.target } }),
  dropOwnLink: () => ({ dropped: true }),
  addOwnHumanTodo: (body) => ({ todos: [{ id: "a1b2c3d4e5f60718", text: body.text, done: false, staged: false }], added: { id: "a1b2c3d4e5f60718", outcome: "added" } }),
  removeOwnHumanTodos: () => ({ todos: [], removed: [] }),
  listOwnHumanTodos: () => ({ todos: [] }),
  shareFile: (body) => ({ id: "shr_000000000001", path: body.path, createdAt: Date.now(), expiresAt: Date.now() + body.ttlMs, url: `https://board.example/s/${"x".repeat(43)}` }),
  listShares: () => ({ shares: [] }),
  revokeShare: () => ({ revoked: true }),
  addOwnWorktree: (body) => ({ worktree: { id: "wtr_1", path: body.path, ...(body.base ? { base: body.base } : {}) }, alreadyRegistered: false, worktrees: [{ id: "wtr_1", path: body.path }] }),
  dropOwnWorktree: () => ({ dropped: true, worktrees: [] }),
  listOwnWorktrees: () => ({ worktrees: [] }),
  listThreads: () => ({ project: { slug: "frizz", id: "proj-1", name: "frizz" }, threads: [], counts: { rested: 0, active: 0, snoozed: 0, done: 0 } }),
  findThreads: (body) => ({ query: body.query, matches: [], total: 0, projects: 1 }),
  findDecisions: (body) => ({ ...(body.query ? { query: body.query } : {}), decisions: [], total: 0, projects: body.allProjects ? 3 : 1 }),
  searchTranscripts: (body) => ({ state: "ready", hits: [], total: 0, projects: body.allProjects ? 3 : 1 }),
  readThread: (body) => ({
    project: { slug: body.project ?? "frizz", id: "proj-1", name: "frizz" },
    thread: { slug: body.slug, title: "Fix the resolver", band: "rested", runtime: "turn-idle", questions: 1, subAgents: 0, shells: 0, watches: [] },
    queue: { queued: true, card: true, plainReport: false },
    registrations: { subAgents: [], shells: [], watches: [], children: [], links: [] },
    questions: [{ id: "qst_1", handle: "merge-it", askedAt: "2026-12-07T11:00:00.000Z", standing: true, spec: { question: "Merge it?", kind: "question", options: [{ label: "Merge it", description: "CI is green", recommended: true }, { label: "Close it" }] } }],
    steps: [], lastHuman: { at: "2026-12-07T10:00:00.000Z", text: "Fix the resolver." },
    signOffs: [{ at: "2026-12-07T11:00:00.000Z", text: "**Needs you** — merge it?" }], signOffsOmitted: 0,
  }),
  controlThread: (body) => ({
    ok: true,
    slug: body.target ?? body.from ?? "the-caller",
    title: "Fix the resolver",
    ...(body.project ? { project: body.project } : {}),
    ...(body.command?.action === "fork" ? { forkedSlug: "forked-thread" } : {}),
    ...(body.command?.action === "answer" ? { answered: ["qst_1"], openQuestions: [] } : {}),
    ...(body.command?.action === "dismiss" ? { dismissed: ["qst_1"], openQuestions: [] } : {}),
    summary: `Executed ${body.command?.action ?? "action"} on ${body.target ?? body.from}.`,
  }),
  projectsList: () => [{ id: "proj-1", slug: "frizz", name: "frizz", path: "/code/frizz", lastOpenedAt: "2026-12-07T10:00:00.000Z", stale: false, iconStatus: "none" }],
  projectsRailCounts: () => ({ "proj-1": { queued: 2, running: 1, asks: 1 } }),
  addOwnBoardWatch: (body) => ({ id: "bdw_1", alreadyArmed: false, watches: [{ id: "bdw_1", board: { slug: body.project ?? "frizz", name: "frizz" }, settle: body.settle ?? "2m", createdAt: "2026-12-07T12:00:00.000Z", expiresAt: "2026-12-14T12:00:00.000Z" }] }),
  dropOwnBoardWatch: () => ({ dropped: true, watches: [] }),
  listOwnBoardWatches: () => ({ watches: [] }),
  addOwnThreadWatch: (body) => ({ id: "thw_1", alreadyArmed: false, watches: [{ id: "thw_1", target: { slug: body.target, title: "Fix the resolver", project: { slug: body.project ?? "frizz", name: "frizz" }, own: !body.project }, events: (body.on ?? "queued,done,question,steps,stuck,human,archived").split(","), settle: body.settle ?? "0s", once: body.once === true, createdAt: "2026-12-10T12:00:00.000Z", expiresAt: "2026-12-11T12:00:00.000Z" }] }),
  dropOwnThreadWatch: () => ({ dropped: true, watches: [] }),
  listOwnThreadWatches: () => ({ watches: [] }),
  setOwnThreadTitle: (body) => ({ accepted: true, title: body.title, lockedByHuman: false }),
  editThreadLabels: (body) => ({ slug: body.slug, title: "Fix the resolver", labels: [...new Set([...(body.add ?? [])])].sort() }),
  takeoverThread: (body) => ({ slug: body.source, title: "Fix the resolver", handoffPath: "/tmp/handoff.md", orientation: `You have taken over «Fix the resolver» (\`${body.source}\`).` }),
  mcpReload: () => ({ backend: "claude", agent: "Claude Code", supported: true, thread: { added: [], removed: [], changed: [], unchanged: 0, errors: {}, unapproved: [] }, others: { reloaded: 0, stale: 0, failed: 0 }, servers: [] }),
  ask: (body) => ({ registered: body.questions.map((q: any, i: number) => ({ id: `qst_${i}`, spec: q, ...(q.secret ? { secretPath: "/tmp/a dir/secret" } : {}) })), open: [] }),
  unask: () => ({ withdrawn: true, open: [] }),
  markOwnDone: () => ({ done: true, blockingQuestions: [], blockingWatches: [] }),
  saveSignOff: (body) => ({ output: signedOffOutput({ rev: 1, saved: (body.edits?.length ?? 0) > 0, reply: body.reply ?? "", fence: "```awaiting\nstatus: needs_input\ntitle: Fixed\n```" }) }),
  addOwnWatch: (body) => ({ id: "wch_1", kind: body.kind, target: body.target, alreadyArmed: false, watches: [] }),
  dropOwnWatch: () => ({ dropped: true, watches: [] }),
  addOwnPrWatch: (body) => ({ id: "prw_1", target: body.target, alreadyArmed: false, expiresAt: "2026-10-11T20:00:00.000Z", watches: [] }),
  dropOwnPrWatch: () => ({ dropped: true, watches: [] }),
  addOwnCommandWatch: () => ({ id: "cmw_1", alreadyArmed: false, passed: false, every: "5m", expiresAt: "2026-10-11T20:00:00.000Z", firstRun: { at: "2026-10-11T14:00:00.000Z", outcome: "exit", exitCode: 1, output: "" }, watches: [] }),
  dropOwnCommandWatch: () => ({ dropped: true, watches: [] }),
  listOwnCommandWatches: () => ({ watches: [] }),
  setOwnThreadTimer: (body) => ({ id: "tmr_1", fireAt: "2026-10-11T20:00:00.000Z", prompt: body.prompt, timers: [] }),
  cancelOwnThreadTimer: () => ({ cancelled: true, timers: [] }),
  setOwnThreadRecurringPrompt: (body) => ({ replaced: null, recurringPrompt: body.prompt === null ? null : { prompt: body.prompt, stopHook: !!body.stopHook, heartbeat: !!body.heartbeat, postCompaction: !!body.postCompaction, armedAt: "2026-10-11T14:00:00.000Z" } }),
  claudeModels: () => [{ alias: "opus", label: "Opus 5.5" }, { alias: "sonnet", label: "Sonnet 5.5" }, { alias: "haiku", label: "Haiku 4.5" }],
  codexModels: () => [{ slug: "gpt-5.6-sol", displayName: "GPT-5.6 Sol", defaultEffort: "medium", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"] }],
  antigravityModels: () => ({ available: true, version: "1.5.16", tier: "Google AI Pro", defaultModel: "gemini-4-neon", models: [{ id: "gemini-4-neon", name: "Gemini 4 Neon", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high" }, { id: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)", efforts: [] }] }),
  acpAgents: () => [{ id: "opencode", label: "OpenCode", command: "opencode", available: true, native: true }, { id: "cursor", label: "Cursor agent", command: "cursor-agent", available: true }, { id: "gemini", label: "Gemini CLI", command: "gemini", available: false }],
  acpAgentModels: () => ({ agentId: "cursor", current: "claude-4-sonnet", models: [{ id: "claude-4-sonnet", name: "Claude 4 Sonnet" }, { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" }], probedAt: "2026-11-24T10:00:00.000Z" }),
  opencodeModels: () => ({ available: true, version: "2.1.0", defaultModel: "opencode:anthropic/claude-opus-4", models: [{ providerID: "anthropic", id: "claude-opus-4", name: "Claude Opus 4", variants: ["low", "high"] }, { providerID: "openai", id: "gpt-5", name: "GPT-5", variants: ["minimal", "high"] }] }),
}

function plausible(procedure: string, body: any): unknown {
  return PLAUSIBLE[procedure as keyof Api]?.(body) ?? {}
}

/** `error` answers the RPC's failure envelope (`{ error }`) in place of a result; `silent` never answers. */
async function fakeFrizz(answer: (procedure: string, body: any) => { status?: number; result?: unknown; error?: string; silent?: true } | undefined = () => undefined): Promise<Fake> {
  const seen: Seen[] = []
  const http: Server = createServer((req, res) => {
    let raw = ""
    req.on("data", (c) => (raw += c))
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : undefined
      const url = req.url ?? ""
      seen.push({ url, body })
      const procedure = (url.split("/rpc/")[1] ?? "").split("?")[0] ?? ""
      const custom = answer(procedure, body)
      if (custom?.silent) return
      res.writeHead(custom?.status ?? 200, { "content-type": "application/json" })
      res.end(JSON.stringify(custom?.error !== undefined ? { error: custom.error } : { result: custom?.result ?? plausible(procedure, body) }))
    })
  })
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve))
  const port = (http.address() as { port: number }).port
  // A state dir shaped like the real one — `<root>/projects/<project id>` — because the command line
  // reads its project id off that path.
  const stateDir = join(mkdtempSync(join(tmpdir(), "frizzctl-root-")), "projects", "proj-1")
  mkdirSync(stateDir, { recursive: true })
  writeFileSync(join(stateDir, "server.lock"), JSON.stringify({ port }))
  return { port, seen, stateDir, close: () => { http.close(); http.closeAllConnections() } }
}

interface Ran { code: number | null; stdout: string; stderr: string }

/** This process's environment minus the Frizz identity a test runner inside a worker would leak in:
 *  left set, FRIZZ_SERVER_LOCK points a child at the LIVE server the worker belongs to. */
function unleaked(): NodeJS.ProcessEnv {
  return { ...process.env, FRIZZ_THREAD: "", FRIZZ_THREAD_SLUG: "", FRIZZ_STATE_DIR: "", FRIZZ_PERM_DIR: "", FRIZZ_SERVER_LOCK: "", FRIZZ_PROJECT_ID: "" }
}

/** One invocation. `env` REPLACES the Frizz identity a test runner inside a worker would leak in. */
function run(argv: string[], opts: { env?: Record<string, string>; stdin?: string; cwd?: string; holdStdinOpen?: boolean } = {}): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [FRIZZCTL, ...argv], {
      cwd: opts.cwd ?? mkdtempSync(join(tmpdir(), "frizzctl-cwd-")),
      env: { ...unleaked(), ...opts.env },
      stdio: ["pipe", "pipe", "pipe"],
    })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (c) => (stdout += c))
    child.stderr.on("data", (c) => (stderr += c))
    child.on("error", reject)
    child.on("close", (code) => resolve({ code, stdout, stderr }))
    if (opts.stdin !== undefined) child.stdin.end(opts.stdin)
    else if (!opts.holdStdinOpen) child.stdin.end()
  })
}

const worker = (fake: Fake, slug = "the-caller") => ({ FRIZZ_STATE_DIR: fake.stateDir, FRIZZ_THREAD: slug })

test("every registry command has a command-line spelling, and the spelling names real arguments", () => {
  for (const tool of TOOLS as Array<{ name: string; inputSchema: { properties?: Record<string, unknown> } }>) {
    const spec = CLI[tool.name]
    assert.ok(spec, `${tool.name} has no CLI entry — \`frizzctl --help\` would not list it`)
    assert.ok(spec.summary && !spec.summary.includes("\n"), `${tool.name} needs a one-line summary`)
    // A RETIRED command is in no group (so the index does not list it) and has nothing to run as an
    // example: what it prints instead of running is its whole page.
    if (spec.retired) {
      assert.equal(spec.group, undefined, `${tool.name} is retired, and must not be listed`)
      assert.deepEqual(spec.examples, [], `${tool.name} is retired, and has nothing to show as an example`)
      continue
    }
    assert.ok(["Sign off", "Waiting", "This thread", "Other threads"].includes(spec.group), `${tool.name} is in no listed group`)
    const props = Object.keys(tool.inputSchema.properties ?? {})
    for (const key of [...(spec.positional ?? []), ...Object.values(spec.then ?? {}).flat(), ...(spec.wrap ? [spec.wrap] : []), ...(spec.words ? [spec.words] : [])] as string[]) {
      assert.ok(props.includes(key), `${tool.name} spells an argument \`${key}\` its schema does not have`)
    }
    assert.ok(spec.examples?.length, `${tool.name} has no example`)
  }
  assert.deepEqual(Object.keys(CLI).sort(), (TOOLS as Array<{ name: string }>).map((t) => t.name).sort())
})

// `nub run typecheck` holds every readout to the server's contract, and `any` is the one way out of it.
test("no readout takes the server's answer as `any`", () => {
  const lines = readFileSync(join(BIN, "../lib/frizz-tools.mjs"), "utf8").split("\n")
  const untyped = lines.flatMap((line, i) => (/@(?:param|type|returns|typedef) \{[^}]*\bany\b/.test(line) ? [`frizz-tools.mjs:${i + 1}: ${line.trim()}`] : []))
  assert.deepEqual(untyped, [], "type it with `Result<\"<procedure>\">`")
})

test("`frizzctl --help` is the short index; a command's own `--help` is the full reference", async () => {
  const top = await run(["--help"])
  assert.equal(top.code, 0)
  for (const tool of TOOLS as Array<{ name: string; description: string }>) {
    if (CLI[tool.name].retired) {
      assert.doesNotMatch(top.stdout, new RegExp(`^  ${tool.name}\\s`, "m"), `${tool.name} is retired, and must not be listed`)
      continue
    }
    assert.match(top.stdout, new RegExp(`^  ${tool.name.replace(/_/g, "-")}\\s+${CLI[tool.name].summary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m"))
    // The index must stay an index: no command's long description leaks into it.
    assert.ok(!top.stdout.includes(tool.description.slice(0, 60)), `${tool.name}'s description is in the top-level help`)
  }
  // One line per command plus the framing: 60 lines after the orchestrator commands and `label` (2026-12-08),
  // 65 after `decisions` (2026-12-17), 66 after `search` (2026-12-17), 67 after `todo` (2026-12-19), 69 after
  // `adopt` and `promote` (2026-12-22), 70 after `signoff` (2026-12-25).
  assert.ok(top.stdout.split("\n").length <= 70, "the top-level help is meant to be read whole")
  assert.equal((await run([])).stdout, top.stdout, "no arguments at all prints the same index")

  const one = await run(["watch-pr", "--help"])
  assert.equal(one.code, 0)
  assert.match(one.stdout, /^frizzctl watch-pr — /)
  assert.match(one.stdout, /REGISTER A PULL REQUEST/)
  assert.match(one.stdout, /--for {2}<string>/)
  assert.match(one.stdout, /frizzctl watch-pr add acme\/app#391 --for 180d/)
  assert.equal((await run(["help", "watch_pr"])).stdout, one.stdout, "`help <command>` and the underscore spelling are the same page")

  // A retired command's page is what it prints instead of running: the fence that replaced it.
  const ask = await run(["ask", "--help"])
  assert.equal(ask.code, 0)
  assert.match(ask.stdout, /^frizzctl ask — Retired: a question is a ```question fence in your own message\n/)
  assert.match(ask.stdout, /```question\nid: settings-store\nkind: choice\n/)

  const schema = await run(["timer", "--schema"])
  assert.deepEqual(JSON.parse(schema.stdout), (TOOLS as Array<{ name: string; inputSchema: unknown }>).find((t) => t.name === "timer")!.inputSchema)
})

test("a misspelled command or flag fails with the fix in the message, and reaches no server", async () => {
  const fake = await fakeFrizz()
  try {
    const cmd = await run(["wach", "shell", "x"], { env: worker(fake) })
    assert.equal(cmd.code, 1)
    assert.match(cmd.stderr, /has no command "wach"\. Did you mean: watch/)

    const flag = await run(["timer", "set", "--in-secs", "5"], { env: worker(fake) })
    assert.equal(flag.code, 1)
    assert.match(flag.stderr, /`frizzctl timer` has no --in-secs\. It takes: --action, --prompt, --description, --in, --in-seconds, --at, --id\./)
    assert.match(flag.stderr, /frizzctl timer --help/)

    const extra = await run(["title", "Fix", "queue", "focus"], { env: worker(fake) })
    assert.equal(extra.code, 1)
    assert.match(extra.stderr, /got an extra "queue"\. Quote a value that has spaces\./)

    const typed = await run(["timer", "set", "--in-seconds", "soon"], { env: worker(fake) })
    assert.match(typed.stderr, /--in-seconds takes a whole number, not "soon"/)

    // A JSON key the command does not take is refused, not dropped: `heartbeat` for
    // `heartbeat_seconds` would otherwise arm a goal with no clock and say nothing.
    const key = await run(["goal", '{"action":"start","prompt":"p","heartbeat":600}'], { env: worker(fake) })
    assert.equal(key.code, 1)
    assert.match(key.stderr, /does not take: heartbeat\. It takes: action, thread, project, prompt, stop_hook, heartbeat_seconds, post_compaction\./)
    assert.deepEqual(fake.seen, [])
  } finally {
    fake.close()
  }
})

test("flags, bare arguments, inline JSON, `--input <file>` and `--input -` all say the same thing", async () => {
  const fake = await fakeFrizz()
  try {
    const cwd = mkdtempSync(join(tmpdir(), "frizzctl-cwd-"))
    writeFileSync(join(cwd, "timer.json"), JSON.stringify({ action: "set", prompt: "re-check the deploy", description: "Deploy check", in_seconds: 600 }))
    const ways: Array<{ argv: string[]; stdin?: string }> = [
      { argv: ["timer", "set", "--prompt", "re-check the deploy", "--description", "Deploy check", "--in-seconds", "600"] },
      { argv: ["timer", "--action=set", "--prompt=re-check the deploy", "--description=Deploy check", "--in_seconds=600"] },
      { argv: ["timer", '{"action":"set","prompt":"re-check the deploy","description":"Deploy check","in_seconds":600}'] },
      { argv: ["timer", "--input", "timer.json"] },
      { argv: ["timer", "--input", "-"], stdin: '{"action":"set","prompt":"re-check the deploy","description":"Deploy check","in_seconds":600}' },
      // A flag wins over the JSON it rides beside.
      { argv: ["timer", "--input", "-", "--in-seconds", "600"], stdin: '{"action":"set","prompt":"re-check the deploy","description":"Deploy check","in_seconds":5}' },
    ]
    for (const way of ways) {
      fake.seen.length = 0
      const ran = await run(way.argv, { env: worker(fake), cwd, stdin: way.stdin })
      assert.equal(ran.code, 0, `${way.argv.join(" ")}: ${ran.stderr}`)
      assert.equal(fake.seen.length, 1, way.argv.join(" "))
      assert.equal(fake.seen[0].url, "/_frizz/proj-1/rpc/setOwnThreadTimer")
      assert.equal(fake.seen[0].body.slug, "the-caller")
      assert.equal(fake.seen[0].body.prompt, "re-check the deploy")
      assert.equal(fake.seen[0].body.description, "Deploy check")
    }

    // A switch: alone, negated, and spelled out.
    for (const [argv, stopHook] of [
      [["goal", "start", "--prompt", "p", "--post-compaction", "--no-stop-hook"], false],
      [["goal", "start", "--prompt", "p", "--post-compaction", "--stop-hook=false"], false],
      [["goal", "start", "--prompt", "p", "--stop-hook"], true],
    ] as Array<[string[], boolean]>) {
      fake.seen.length = 0
      const ran = await run(argv, { env: worker(fake) })
      assert.equal(ran.code, 0, ran.stderr)
      assert.equal(fake.seen[0].body.stopHook, stopHook, argv.join(" "))
    }

    // An action given as a flag leaves the next bare argument for what that action takes.
    fake.seen.length = 0
    assert.equal((await run(["watch-pr", "--action", "drop", "prw_9"], { env: worker(fake) })).code, 0)
    assert.equal((await run(["watch-pr", "drop", "prw_9"], { env: worker(fake) })).code, 0)
    assert.deepEqual(fake.seen.map((s) => [s.url, s.body.id]), [["/_frizz/proj-1/rpc/dropOwnPrWatch", "prw_9"], ["/_frizz/proj-1/rpc/dropOwnPrWatch", "prw_9"]])

    // The action said twice, as the leading word and as its flag, is said once. A worker that had just
    // read `Usage: frizzctl goal <action>` above `--action <start | stop | get> (required)` wrote both.
    fake.seen.length = 0
    const twice = await run(["goal", "start", "--action", "start", "--prompt", "p", "--heartbeat-seconds", "60", "--no-stop-hook"], { env: worker(fake) })
    assert.equal(twice.code, 0, twice.stderr)
    assert.deepEqual([fake.seen[0].url, fake.seen[0].body.prompt, fake.seen[0].body.stopHook], ["/_frizz/proj-1/rpc/setOwnThreadRecurringPrompt", "p", false])
    // …an alias of it counts as the same action, and what the action takes still follows.
    fake.seen.length = 0
    assert.equal((await run(["watch-pr", "remove", "--action", "drop", "prw_9"], { env: worker(fake) })).code, 0)
    assert.deepEqual(fake.seen.map((s) => [s.url, s.body.id]), [["/_frizz/proj-1/rpc/dropOwnPrWatch", "prw_9"]])
    // Two DIFFERENT actions is the mistake, and it is named rather than one of them being picked.
    fake.seen.length = 0
    const two = await run(["goal", "stop", "--action", "start", "--prompt", "p"], { env: worker(fake) })
    assert.equal(two.code, 1)
    assert.match(two.stderr, /`frizzctl goal` was given two actions, `stop` and --action start\. Give one\./)
    assert.equal(fake.seen.length, 0, "and Frizz is not asked")
    // The help says the flag and the bare word are one argument.
    const help = await run(["goal", "--help"], { env: worker(fake) })
    assert.match(help.stdout, /--action {2}<start \| stop \| get> {2}\(required\)\n {6}The bare <action> in the usage above, or this flag\./)
  } finally {
    fake.close()
  }
})

// `ask` AND `secret` ARE RETIRED (2026-10-13): a question is a ```question fence the worker writes in its
// own message. Both commands stay, so the worker that reaches for one — a contract that predates the fence,
// a project doc that still names it — is taught the fence at that moment. They refuse (exit 2) whatever
// they are given, WITHOUT calling Frizz and without reading the stdin a heredoc hands them, and the fence
// in the refusal is one the shared parser registers as written.
test("`ask` and `secret` refuse with the fence that replaced them, and call nothing", async () => {
  const fake = await fakeFrizz()
  try {
    const question = { question: "SQLite or a JSON file?", kind: "question", options: [{ label: "SQLite", recommended: true }, { label: "JSON file" }] }
    for (const argv of [["ask", "--input", "-"], ["ask", JSON.stringify({ questions: [question] })], ["ask", "--no-such-flag"], ["ask"]]) {
      const ran = await run(argv, { env: worker(fake), stdin: JSON.stringify({ questions: [question] }) })
      assert.equal(ran.code, 2, `${argv.join(" ")}: ${ran.stderr}`)
      assert.equal(ran.stderr, "")
      assert.match(ran.stdout, /^NOT registered — `frizzctl ask` is retired \(2026-10-13\), and nothing was sent\./)
      const fences = questionFenceBlocks(ran.stdout)
      assert.equal(fences.length, 1)
      assert.equal(fences[0].read.form, "ask")
    }
    const secret = await run(["secret", "The npm one-time code", "--header", "npm OTP"], { env: worker(fake) })
    assert.equal(secret.code, 2)
    assert.match(secret.stdout, /^NOT registered — `frizzctl secret` is retired/)
    const [otp] = questionFenceBlocks(secret.stdout)
    assert.ok(otp.read.form === "ask" && otp.read.spec.secret, "the secret refusal shows a `kind: secret` fence")
    assert.match(secret.stdout, /--otp "\$\(cat '<path>'\)"/)
    assert.deepEqual(fake.seen, [], "a retired command calls nothing")
  } finally {
    fake.close()
  }
})

// THE REASON TEXT GOES THROUGH A FILE OR A QUOTED HEREDOC. A handoff is full of backticked commands and
// paths; this is the path the contract teaches for them, driven through a real shell.
test("a body through a quoted heredoc reaches Frizz byte for byte — backticks, `$( )` and quotes unrun", async () => {
  const fake = await fakeFrizz()
  try {
    const marker = join(mkdtempSync(join(tmpdir(), "frizzctl-marker-")), "ran")
    const body = `- **Fixed the lookup** in \`src/resolver.ts\`; \`touch ${marker}\` and $(touch ${marker}) stayed text.\n- It's "done", $HOME and all.`
    const script = `frizzctl done --body-file - <<'EOF'\n${body}\nEOF`
    const ran = await new Promise<Ran>((resolve) => {
      const child = spawn("sh", ["-c", script], {
        env: { ...unleaked(), ...worker(fake), FRIZZ_THREAD_SLUG: "", FRIZZ_NODE: process.execPath, PATH: `${BIN}${delimiter}${process.env.PATH}` },
        stdio: ["ignore", "pipe", "pipe"],
      })
      let stdout = ""
      let stderr = ""
      child.stdout.on("data", (c) => (stdout += c))
      child.stderr.on("data", (c) => (stderr += c))
      child.on("close", (code) => resolve({ code, stdout, stderr }))
    })
    assert.equal(ran.code, 0, ran.stderr)
    assert.deepEqual(fake.seen, [{ url: "/_frizz/proj-1/rpc/markOwnDone", body: { slug: "the-caller", body } }])
    assert.match(ran.stdout, /^Marked done\./)
    assert.equal(existsSync(marker), false, "the shell ran a command out of the body")
  } finally {
    fake.close()
  }
})

// `frizzctl signoff` ends the turn, so a payload it did not read would be a turn that saved nothing and said so to no
// one: it reads its stdin without being asked, and reads JSON the way a worker types a page of Markdown into it.
test("`signoff` takes its JSON from a bare heredoc, and what it prints is the message the turn rests on", async () => {
  const fake = await fakeFrizz()
  const env = worker(fake)
  try {
    const ran = await run(["signoff"], { env, stdin: '{"note":"Fixed","edits":[{"text":"One.\\n\\nTwo."}]}\n' })
    assert.equal(ran.code, 0, ran.stderr)
    assert.deepEqual(fake.seen.at(-1), { url: "/_frizz/proj-1/rpc/saveSignOff", body: { slug: "the-caller", note: "Fixed", edits: [{ text: "One.\n\nTwo." }] } })
    assert.equal(readSignedOff(ran.stdout)?.saved, true)

    const typed = await run(["signoff"], { env, stdin: '{"note":"Fixed","edits":[{"text":"One.\n\n- `a\\\\b`, \\`c\\`, \\d and \\$5"}]}' })
    assert.equal(typed.code, 0, typed.stderr)
    assert.equal(fake.seen.at(-1)?.body.edits[0].text, "One.\n\n- `a\\b`, `c`, \\d and $5")

    await run(["signoff", "{}"], { env })
    assert.deepEqual(fake.seen.at(-1)?.body, { slug: "the-caller" })
    await run(["signoff", "--done"], { env, holdStdinOpen: true })
    assert.deepEqual(fake.seen.at(-1)?.body, { slug: "the-caller", done: true }, "a pipe nobody writes to is not waited on for long")

    const calls = fake.seen.length
    const broken = await run(["signoff"], { env, stdin: '{"note": Fixed}' })
    assert.equal(broken.code, 1)
    assert.match(broken.stderr, /stdin is not valid JSON/)
    assert.equal(fake.seen.length, calls)
  } finally {
    fake.close()
  }
})

// `--title` rides INSIDE the body, in the ```done fence's own grammar, so the server's one splitter
// heads a registered card exactly as it heads a fenced one (2026-10-13).
test("`done --title` sends the body as `title:`, `---`, then the ledger — and the flag replaces a title the body opens with", async () => {
  const fake = await fakeFrizz()
  try {
    const ran = await run(["done", "--title", "Resolver cache\n  keyed on the normalized id ", "--body-file", "-"], { env: worker(fake), stdin: "- **Fixed** the lookup.\n" })
    assert.equal(ran.code, 0, ran.stderr)
    assert.deepEqual(fake.seen, [{ url: "/_frizz/proj-1/rpc/markOwnDone", body: { slug: "the-caller", body: "title: Resolver cache keyed on the normalized id\n---\n- **Fixed** the lookup." } }])

    // The body's own heading block goes; one written lower down is the ledger's prose and stays.
    fake.seen.length = 0
    const both = await run(["done", "--title", "From the flag", "--body-file", "-"], { env: worker(fake), stdin: "title: From the body\n  continued\n---\n- Fixed.\ntitle: a sentence\n" })
    assert.equal(both.code, 0, both.stderr)
    assert.equal(fake.seen[0]?.body.body, "title: From the flag\n---\n- Fixed.\ntitle: a sentence")

    // `--title-file` comes free with the string property, as for every text argument.
    fake.seen.length = 0
    const dir = mkdtempSync(join(tmpdir(), "frizzctl-title-"))
    writeFileSync(join(dir, "title.txt"), "From a file\n")
    const file = await run(["done", "--title-file", join(dir, "title.txt"), "--body", "- Fixed."], { env: worker(fake) })
    assert.equal(file.code, 0, file.stderr)
    assert.equal(fake.seen[0]?.body.body, "title: From a file\n---\n- Fixed.")

    // No title, or a blank one, sends the body exactly as before.
    fake.seen.length = 0
    await run(["done", "--title", "  ", "--body", "---\n- Fixed."], { env: worker(fake) })
    assert.equal(fake.seen[0]?.body.body, "---\n- Fixed.")
  } finally {
    fake.close()
  }
})

test("`done --archive` asks for the archive, and says the thread is marked done when the turn ends", async () => {
  const fake = await fakeFrizz()
  try {
    const ran = await run(["done", "--archive", "--body", "- Fixed."], { env: worker(fake) })
    assert.equal(ran.code, 0, ran.stderr)
    assert.deepEqual(fake.seen, [{ url: "/_frizz/proj-1/rpc/markOwnDone", body: { slug: "the-caller", body: "- Fixed.", archive: true } }])
    assert.match(ran.stdout, /When this turn ends, Frizz marks the thread done/)

    // Without the flag nothing about archiving goes over the wire.
    fake.seen.length = 0
    await run(["done", "--body", "- Fixed."], { env: worker(fake) })
    assert.deepEqual(fake.seen[0]?.body, { slug: "the-caller", body: "- Fixed." })
  } finally {
    fake.close()
  }
})

test("inbox only addresses the caller; list, read and mark are distinct operations", async () => {
  const id = "586dfc81-a792-45a3-8ce8-311f053b3078"
  const fake = await fakeFrizz((name, body) => name !== "ownInbox" ? undefined : { result: {
    items: [{ id, sender: "atlas/alpha", receivedAt: 1000, preview: "Sample", mark: body.mark ?? null }],
    ...(!body.id ? { next: 6 } : !body.mark ? { message: "Full sample" } : {}),
  } })
  try {
    const inbox = (...args: string[]) => run(["inbox", ...args], { env: worker(fake) })
    assert.match((await inbox("--all", "--before", "26")).stdout, /frizzctl inbox --all --before 6/)
    assert.match((await inbox(id)).stdout, /Full sample/)
    const marked = JSON.parse((await inbox(id, "--mark", "used", "--json")).stdout)
    assert.equal(marked.items[0].mark, "used")
    assert.equal(marked.message, undefined)
    for (const args of [["--mark", "used"], ["--project", "other"], ["--slug", "other"], [id, "--all"]]) {
      assert.equal((await inbox(...args)).code, 1)
    }
    assert.deepEqual(fake.seen.map((s) => s.body), [
      { slug: "the-caller", all: true, before: 26 }, { slug: "the-caller", id }, { slug: "the-caller", id, mark: "used" },
    ])
  } finally { fake.close() }
})

test("the caller is the environment's thread and nothing a command line can say", async () => {
  const fake = await fakeFrizz()
  try {
    // FRIZZ_THREAD is what every worker shell has; the explicit stamp wins when a front-end set one.
    await run(["title", "Fix queue focus"], { env: { FRIZZ_STATE_DIR: fake.stateDir, FRIZZ_THREAD: "from-thread" } })
    await run(["title", "Fix queue focus"], { env: { FRIZZ_STATE_DIR: fake.stateDir, FRIZZ_THREAD: "from-thread", FRIZZ_THREAD_SLUG: "from-stamp" } })
    assert.deepEqual(fake.seen.map((s) => s.body.slug), ["from-thread", "from-stamp"])

    // There is no argument for it, in either spelling.
    fake.seen.length = 0
    const flag = await run(["title", "x", "--slug", "someone-else"], { env: worker(fake) })
    assert.equal(flag.code, 1)
    assert.match(flag.stderr, /has no --slug/)
    const key = await run(["title", '{"title":"x","slug":"someone-else"}'], { env: worker(fake) })
    assert.equal(key.code, 1)
    assert.match(key.stderr, /does not take: slug/)

    // Outside a worker there is no thread, and the message says so rather than naming a command.
    const outside = await run(["activity"], { env: { FRIZZ_STATE_DIR: fake.stateDir } })
    assert.equal(outside.code, 1)
    assert.match(outside.stderr, /could not tell which thread is calling/)
    assert.deepEqual(fake.seen, [])
  } finally {
    fake.close()
  }
})

// `spawn-thread` goes to OUR project's `spawnThread`, with or without `--project`, and never to a
// `dispatch`: our project verifies the caller, starts the new thread no looser than the caller runs, and
// writes the footer, because it knows our slug and we hold its id.
test("`spawn-thread --project` asks our own project, with the raw prompt, and links the thread into the other one", async () => {
  const fake = await fakeFrizz()
  try {
    const ran = await run(["spawn-thread", "--project", "nub", "--model", "opus", "--effort", "high", "--title", "Bump the SDK", "--prompt", "do it"], { env: worker(fake, "the-caller") })
    assert.equal(ran.code, 0, ran.stderr)
    assert.deepEqual(fake.seen, [{
      url: "/_frizz/proj-1/rpc/spawnThread",
      body: { model: "opus", effort: "high", title: "Bump the SDK", prompt: "do it", from: "the-caller", project: "nub" },
    }])
    assert.match(ran.stdout, /now on the `nub` project's board/)
    assert.match(ran.stdout, /with `frizzctl steer spawned-child --project nub`/)
    assert.match(ran.stdout, /\[Bump the SDK\]\(\/project\/nub\/thread\/spawned-child\)/)

    // Any link into that board names the project as well as its slug does.
    fake.seen.length = 0
    await run(["spawn-thread", "--project", "http://localhost:9393/project/nub/thread/some-thread/full", "--model", "opus", "--effort", "high", "--prompt", "x"], { env: worker(fake) })
    assert.equal(fake.seen[0]?.body.project, "nub")

    // With no project it is the same call naming none: a `dispatch` knows no caller, so until
    // 2026-11-10 a same-project spawn started at the Settings default whatever its spawner ran as.
    fake.seen.length = 0
    const local = await run(["spawn-thread", "--model", "opus", "--effort", "high", "--prompt", "x"], { env: worker(fake, "the-caller") })
    assert.equal(local.code, 0, local.stderr)
    assert.deepEqual(fake.seen, [{ url: "/_frizz/proj-1/rpc/spawnThread", body: { model: "opus", effort: "high", prompt: "x", from: "the-caller" } }])
    assert.match(local.stdout, /\(\/thread\/spawned-child\)/)

    // `--account` is passed on as it was typed: the server knows the accounts.
    for (const command of ["spawn-thread", "spawn-child"]) {
      fake.seen.length = 0
      const on = await run([command, "--account", "research@example.com", "--model", "opus", "--effort", "high", "--prompt", "x"], { env: worker(fake, "the-caller") })
      assert.equal(on.code, 0, on.stderr)
      assert.deepEqual(fake.seen.map((s) => s.body), [{ model: "opus", effort: "high", prompt: "x", account: "research@example.com", from: "the-caller" }])
    }

    // `--pin` pins the spawned thread atomically on the server (same project, cross-project, and terminal).
    fake.seen.length = 0
    const pinned = await run(["spawn-thread", "--pin", "--model", "opus", "--title", "Copywriter", "--prompt", "x"], { env: worker(fake, "the-caller") })
    assert.equal(pinned.code, 0, pinned.stderr)
    assert.deepEqual(fake.seen, [{ url: "/_frizz/proj-1/rpc/spawnThread", body: { model: "opus", title: "Copywriter", prompt: "x", from: "the-caller", pin: true } }])

    // Only a shell with no thread at all (a person's own terminal) dispatches plainly: nobody is asking.
    fake.seen.length = 0
    const terminal = await run(["spawn-thread", "--pin", "--model", "opus", "--effort", "high", "--prompt", "x"], { env: { FRIZZ_STATE_DIR: fake.stateDir } })
    assert.equal(terminal.code, 0, terminal.stderr)
    assert.equal(fake.seen[0]?.url.endsWith("/rpc/dispatch"), true)
    assert.equal(fake.seen[0]?.body.prompt, "x")
    assert.equal(fake.seen[0]?.body.pin, true)

    // The other project's board takes a real caller: a shell with no thread has none to send.
    fake.seen.length = 0
    const outside = await run(["spawn-thread", "--project", "nub", "--model", "opus", "--effort", "high", "--prompt", "x"], { env: { FRIZZ_STATE_DIR: fake.stateDir } })
    assert.equal(outside.code, 1)
    assert.match(outside.stderr, /could not tell which thread is calling/)
    assert.deepEqual(fake.seen, [])
  } finally {
    fake.close()
  }
})

test("thread reports the quota window, reset and recovery, including a child with no reset clock", async (t) => {
  const at = "2026-12-01T10:00:00.000Z"
  const fake = await fakeFrizz((procedure, body) => {
    const result = plausible(procedure, body) as any
    result.thread.limitPause = { backend: "claude", window: "weekly", at, resumesAt: Date.parse(at) / 1000 + 3600, autoResume: true }
    result.registrations.children.push({ slug: "child", title: "Check", limitPause: { backend: "codex", window: "unknown", at, autoResume: false } })
    return { result }
  })
  t.after(() => fake.close())
  const ran = await run(["thread", "other"], { env: worker(fake, "caller") })
  assert.equal(ran.code, 0, ran.stderr)
  assert.match(ran.stdout, /claude weekly; resets 2026-12-01T11:00:00.000Z; auto-resume armed/)
  assert.match(ran.stdout, /child thread child .*codex; no auto-resume/)
})

// `threads` asks OUR project's `listThreads`, naming the other project when there is one, and prints the
// board banded the way the sidebar is — the caller marked, the Done band counted even when it is left out.
test("`threads` lists a board by band, marks the caller, reads a project out of a link, and prints JSON on request", async () => {
  const now = Date.now()
  const ago = (ms: number) => new Date(now - ms).toISOString()
  const listing = {
    project: { slug: "frizz", id: "proj-1", name: "frizz" },
    threads: [
      { slug: "fix-queue-focus", title: "Fix queue focus", band: "rested", runtime: "turn-idle", fence: "done", questions: 0, subAgents: 0, shells: 0, watches: [], lastLine: "**Fixed** — the queue keeps focus.", lastActivityAt: ago(2 * 3600_000 + 5 * 60_000) },
      { slug: "the-caller", title: "List the threads", band: "active", runtime: "running", doing: "Running the focused tests", questions: 0, subAgents: 1, shells: 0, watches: [], lastActivityAt: ago(5 * 60_000) },
      { slug: "bump-the-pin", title: "Bump the pin", band: "snoozed", runtime: "turn-idle", fence: "awaiting", questions: 0, subAgents: 0, shells: 0, watches: ["acme/app#391"], pinned: true, lastActivityAt: ago(3 * 86400_000) },
    ],
    counts: { rested: 1, active: 1, snoozed: 1, done: 122 },
  }
  const fake = await fakeFrizz((procedure) => (procedure === "listThreads" ? { result: listing } : undefined))
  try {
    const ran = await run(["threads"], { env: worker(fake, "the-caller") })
    assert.equal(ran.code, 0, ran.stderr)
    assert.deepEqual(fake.seen, [{ url: "/_frizz/proj-1/rpc/listThreads", body: {} }])
    assert.equal(ran.stdout, [
      "frizz (`frizz`) — 3 open threads (1 rested, 1 active, 1 snoozed); 122 done, not listed (`--all` lists them).",
      "",
      "Rested — in the human's queue",
      "  fix-queue-focus  Fix queue focus",
      "    signed off done · last moved 2h 5m ago",
      "    > **Fixed** — the queue keeps focus.",
      "",
      "Active — spinning",
      "  the-caller  List the threads  (this thread)",
      "    turn in flight: Running the focused tests · 1 sub-agent running · last moved 5m ago",
      "",
      "Snoozed — parked",
      "  bump-the-pin  Bump the pin  (pinned)",
      "    watching acme/app#391 · last moved 3d ago",
      "",
      "Message one with `frizzctl steer <slug>`. `--json` prints every field.",
      "",
    ].join("\n"))

    // Another project's board, named by any link into it; the caller is not marked there, and the steer
    // hint carries the project it needs.
    fake.seen.length = 0
    const other = { ...listing, project: { slug: "nub", id: "proj-nub", name: "nub" } }
    const fakeOther = await fakeFrizz((procedure) => (procedure === "listThreads" ? { result: other } : undefined))
    try {
      const there = await run(["threads", "http://localhost:9393/project/nub/thread/x/full", "--all"], { env: worker(fakeOther, "the-caller") })
      assert.equal(there.code, 0, there.stderr)
      assert.deepEqual(fakeOther.seen[0]?.body, { project: "nub", all: true })
      assert.doesNotMatch(there.stdout, /this thread/)
      assert.match(there.stdout, /; 122 done\.\n/)
      assert.match(there.stdout, /`frizzctl steer <slug> --project nub`/)
    } finally {
      fakeOther.close()
    }

    // `--json` is the listing itself, and a shell with no thread of its own can read a board too.
    const json = await run(["threads", "--json"], { env: { FRIZZ_STATE_DIR: fake.stateDir } })
    assert.equal(json.code, 0, json.stderr)
    assert.deepEqual(JSON.parse(json.stdout), listing)
  } finally {
    fake.close()
  }
})

// `todo` edits the human's to-do list one step at a time (human-todos.ts). Unquoted words are one title, as
// `search` takes its query; several steps to take off ride comma-joined, which the server splits.
test("`todo` adds a step from bare words, reopens on request, takes steps off by number, clears, and lists with ids", async () => {
  const listed = [
    { id: "aaaaaaaaaaaaaaaa", text: "Sign in to npm", done: true, staged: false },
    { id: "bbbbbbbbbbbbbbbb", text: "Approve the staging deploy", done: false, staged: false },
    { id: "cccccccccccccccc", text: "Reply to octocat", done: true, staged: true },
  ]
  const fake = await fakeFrizz((procedure, body) => {
    if (procedure === "listOwnHumanTodos") return { result: { todos: listed } }
    if (procedure === "addOwnHumanTodo") return { result: { todos: listed, added: { id: "aaaaaaaaaaaaaaaa", outcome: body.reopen ? "reopened" : "done" } } }
    if (procedure === "removeOwnHumanTodos") return { result: { todos: listed, removed: body.all ? listed.map(({ id, text }) => ({ id, text })) : [{ id: "bbbbbbbbbbbbbbbb", text: "Approve the staging deploy" }], unknown: body.all ? undefined : ["9"] } }
    return undefined
  })
  try {
    const env = worker(fake)
    const add = await run(["todo", "add", "Sign", "in", "to", "npm", "--body", "Use the release account."], { env })
    assert.equal(add.code, 0, add.stderr)
    assert.deepEqual(fake.seen.at(-1), { url: "/_frizz/proj-1/rpc/addOwnHumanTodo", body: { slug: "the-caller", text: "Sign in to npm", body: "Use the release account." } })
    assert.match(add.stdout, /--reopen/, "a done step points at the way to hand it over again")

    const reopen = await run(["todo", "add", "Sign in to npm", "--reopen"], { env })
    assert.equal(reopen.code, 0, reopen.stderr)
    assert.deepEqual(fake.seen.at(-1)?.body, { slug: "the-caller", text: "Sign in to npm", reopen: true })

    const remove = await run(["todo", "rm", "2", "9"], { env })
    assert.equal(remove.code, 0, remove.stderr)
    assert.deepEqual(fake.seen.at(-1), { url: "/_frizz/proj-1/rpc/removeOwnHumanTodos", body: { slug: "the-caller", items: ["2,9"] } })
    assert.match(remove.stdout, /«Approve the staging deploy»[^]*`9`/)

    const clear = await run(["todo", "clear"], { env })
    assert.equal(clear.code, 0, clear.stderr)
    assert.deepEqual(fake.seen.at(-1)?.body, { slug: "the-caller", all: true })

    const list = await run(["todo", "list"], { env })
    assert.equal(list.code, 0, list.stderr)
    assert.deepEqual(fake.seen.at(-1)?.body, { slug: "the-caller" })
    const rows = list.stdout.split("\n").filter((line) => /^\s+\d+\. \[/.test(line))
    assert.deepEqual(rows.map((line) => line.match(/^\s+(\d+)\. \[(.)\] (.*?)  `([0-9a-f]+)`/)?.slice(1)), [
      ["1", "x", "Sign in to npm", "aaaaaaaaaaaaaaaa"],
      ["2", " ", "Approve the staging deploy", "bbbbbbbbbbbbbbbb"],
      ["3", "x", "Reply to octocat", "cccccccccccccccc"],
    ])

    const bare = await run(["todo", "remove"], { env })
    assert.equal(bare.code, 1, "nothing named to take off")
  } finally {
    fake.close()
  }
})

// `label` files names on this thread, or on another named by `--thread`; several bare words are several labels,
// and `list` reads the board's labels off the listing, Done included.
test("`label` adds and removes on this thread or another, takes several words, and lists the board's labels", async () => {
  const listing = {
    project: { slug: "frizz", id: "proj-1", name: "frizz" },
    threads: [
      { slug: "the-caller", title: "List the threads", band: "active", runtime: "running", questions: 0, subAgents: 0, shells: 0, watches: [], labels: ["bug", "ui"] },
      { slug: "old-fix", title: "Old fix", band: "done", runtime: "turn-idle", questions: 0, subAgents: 0, shells: 0, watches: [], labels: ["bug"] },
    ],
    counts: { rested: 0, active: 1, snoozed: 0, done: 1 },
  }
  const fake = await fakeFrizz((procedure) => (procedure === "listThreads" ? { result: listing } : undefined))
  try {
    const add = await run(["label", "add", "bug", "needs repro"], { env: worker(fake, "the-caller") })
    assert.equal(add.code, 0, add.stderr)
    assert.deepEqual(fake.seen.at(-1), { url: "/_frizz/proj-1/rpc/editThreadLabels", body: { slug: "the-caller", add: ["bug", "needs repro"] } })
    assert.equal(add.stdout, "This thread now carries: bug, needs repro.\n")

    const other = await run(["label", "rm", "bug", "--thread", "http://localhost:9393/project/frizz/thread/old-fix"], { env: worker(fake, "the-caller") })
    assert.equal(other.code, 0, other.stderr)
    assert.deepEqual(fake.seen.at(-1)?.body, { slug: "old-fix", project: "frizz", remove: ["bug"] }, "a link's project rides along, as every command that takes a thread sends it")
    assert.match(other.stdout, /^«Fix the resolver» \(`old-fix`\) now carries: no labels\.\n$/)

    const list = await run(["label", "list"], { env: worker(fake, "the-caller") })
    assert.equal(list.code, 0, list.stderr)
    assert.deepEqual(fake.seen.at(-1)?.body, { all: true })
    assert.equal(list.stdout, "This thread carries: bug, ui.\n\nLabels on the board, Done included:\n  bug  (2 threads)\n  ui  (1 thread)\n")

    const bare = await run(["label", "add"], { env: worker(fake, "the-caller") })
    assert.equal(bare.code, 1)
    assert.match(bare.stderr, /needs at least one label name/)
  } finally {
    fake.close()
  }
})

// `threads --find` asks `findThreads`, which searches every board, and prints the matches best first with
// the project each is on; the caller is marked only on its own project.
test("`threads --find` names each match's project and band, marks the caller, and refuses a board to narrow to", async () => {
  const now = Date.now()
  const found = {
    query: "releaser",
    matches: [
      { slug: "cut-a-patch", title: "Releaser", band: "active", runtime: "running", questions: 0, subAgents: 0, shells: 0, watches: [], pinned: true, lastActivityAt: new Date(now - 60_000).toISOString(), project: { slug: "frizz", id: "proj-1", name: "frizz" } },
      { slug: "ship-nub", title: "Ship 0.10", band: "done", runtime: "exited", questions: 0, subAgents: 0, shells: 0, watches: [], archivedAt: new Date(now - 2 * 86400_000).toISOString(), matchedName: "Releaser for nub", project: { slug: "nub", id: "proj-nub", name: "nub" } },
    ],
    total: 2,
    projects: 25,
  }
  const fake = await fakeFrizz((procedure) => (procedure === "findThreads" ? { result: found } : undefined))
  try {
    const ran = await run(["threads", "--find", "the releaser"], { env: worker(fake, "cut-a-patch") })
    assert.equal(ran.code, 0, ran.stderr)
    assert.deepEqual(fake.seen, [{ url: "/_frizz/proj-1/rpc/findThreads", body: { query: "the releaser" } }])
    assert.equal(ran.stdout, [
      "2 threads on 25 projects match “releaser”, best first:",
      "",
      "  cut-a-patch  Releaser  (this project, active, this thread, pinned)",
      "    turn in flight · last moved 1m ago",
      "  ship-nub  Ship 0.10  (project `nub`, done)",
      "    matched its other name «Releaser for nub»",
      "    archived 2d ago",
      "",
      "Message one with `frizzctl steer <slug>`, adding `--project <slug>` for a thread on another project. `--json` prints every field.",
      "",
    ].join("\n"))

    const json = await run(["threads", "--find", "releaser", "--json"], { env: worker(fake, "cut-a-patch") })
    assert.deepEqual(JSON.parse(json.stdout), found)

    // Unquoted, the words after `--find` are all the query, up to the next flag; a project named BEFORE
    // it is still a project, and still refused.
    fake.seen.length = 0
    const unquoted = await run(["threads", "--find", "the", "releaser", "--json"], { env: worker(fake, "cut-a-patch") })
    assert.equal(unquoted.code, 0, unquoted.stderr)
    assert.deepEqual(fake.seen, [{ url: "/_frizz/proj-1/rpc/findThreads", body: { query: "the releaser" } }])

    fake.seen.length = 0
    const narrowed = await run(["threads", "nub", "--find", "releaser"], { env: worker(fake, "cut-a-patch") })
    assert.notEqual(narrowed.code, 0)
    assert.match(narrowed.stdout + narrowed.stderr, /`--find` already searches every project/)
    assert.deepEqual(fake.seen, [], "nothing was asked")
  } finally {
    fake.close()
  }
})

// `decisions` asks `findDecisions` and prints each decision as the human made it: the question, what they
// picked over what they turned down, their note and the follow-ups under it, and where it was asked.
test("`decisions --find` prints each call, what was picked over what, and where it was asked", async () => {
  const now = Date.now()
  const found = {
    query: "cancel button",
    decisions: [
      {
        id: "qst_1", handle: "dialog-footer", project: { slug: "frizz", id: "proj-1", name: "frizz" }, thread: { slug: "settings-dialog", title: "Settings dialog footer" },
        askedAt: new Date(now - 3 * 3600_000).toISOString(), answeredAt: new Date(now - 2 * 3600_000).toISOString(),
        question: "Put a Cancel button beside the close mark?",
        options: [{ label: "No Cancel", recommended: true }, { label: "Add Cancel" }],
        answer: { questionId: "qst_1", question: "Put a Cancel button beside the close mark?", chosen: ["No Cancel"], text: "The footer holds\nthe real answers only.",
          followUps: [{ questionId: "qst_1.1", question: "Where does Escape go?", chosen: ["Closes the dialog"] }] },
      },
      {
        id: "qst_2", project: { slug: "nub", id: "proj-nub", name: "nub" }, thread: { slug: "release-cut", title: "Releaser" },
        askedAt: new Date(now - 4 * 86400_000).toISOString(), answeredAt: new Date(now - 3 * 86400_000).toISOString(),
        question: "Cancel the 0.10 release?",
        options: [{ label: "Cancel it", recommended: true }, { label: "Keep it" }],
        answer: { questionId: "qst_2", question: "Cancel the 0.10 release?", chosen: ["Keep it"] },
      },
    ],
    total: 7,
    projects: 3,
  }
  const fake = await fakeFrizz((procedure) => (procedure === "findDecisions" ? { result: found } : undefined))
  try {
    const ran = await run(["decisions", "--find", "cancel", "button", "--all-projects", "--limit", "2"], { env: worker(fake, "the-caller") })
    assert.equal(ran.code, 0, ran.stderr)
    assert.deepEqual(fake.seen, [{ url: "/_frizz/proj-1/rpc/findDecisions", body: { query: "cancel button", allProjects: true, limit: 2 } }])
    const day = (iso: string) => new Date(iso).toLocaleDateString("en-CA")
    assert.equal(ran.stdout, [
      "The best 2 of 7 decisions on 3 projects match “cancel button”:",
      "",
      `${day(found.decisions[0].answeredAt)}, 2h ago  «Settings dialog footer» (\`settings-dialog\`)`,
      "  Q  Put a Cancel button beside the close mark?",
      "  A  No Cancel",
      "     note: “The footer holds the real answers only.”",
      "     ↳ Where does Escape go?",
      "       Closes the dialog",
      "     over: Add Cancel",
      "",
      `${day(found.decisions[1].answeredAt)}, 3d ago  «Releaser» (\`release-cut\`, project \`nub\`)`,
      "  Q  Cancel the 0.10 release?",
      "  A  Keep it",
      "     over: Cancel it (recommended)",
      "",
      "An answer to the same call is yours to follow; one made for another situation is context, not permission. " +
        "`frizzctl thread <slug>` reads the thread; `--json` prints every field, each card's context included.",
      "",
    ].join("\n"))

    const json = await run(["decisions", "--find", "cancel", "--json"], { env: worker(fake, "the-caller") })
    assert.deepEqual(JSON.parse(json.stdout), found)

    fake.seen.length = 0
    const both = await run(["decisions", "--project", "nub", "--all-projects"], { env: worker(fake, "the-caller") })
    assert.notEqual(both.code, 0)
    assert.match(both.stdout + both.stderr, /`--all-projects` already reads every project/)
    assert.deepEqual(fake.seen, [], "nothing was asked")
  } finally {
    fake.close()
  }
})

// `search` asks `searchTranscripts` with every bare word as the query, and prints each thread with the words
// around its best match, the matched ones in bold.
test("`search` joins its bare words into the query and prints each thread with the words around its match", async () => {
  const now = Date.now()
  const found = {
    state: "ready",
    hits: [
      {
        project: { slug: "frizz", id: "proj-1", name: "frizz" }, thread: { slug: "sandbox-keychain", title: "Keychain dialog on a sandbox home" },
        role: "agent", at: new Date(now - 2 * 3600_000).toISOString(),
        snippet: { text: "…the keychain dialog came from Chrome…", marks: [[5, 13], [14, 20]] }, matches: 3,
      },
      {
        project: { slug: "nub", id: "proj-nub", name: "nub" }, thread: { slug: "4f2a9c1e-0000-4000-8000-000000000000", title: "Session 4f2a9c1e" }, outside: true,
        role: "human", snippet: { text: "why the keychain prompt", marks: [[8, 16]] }, matches: 1,
      },
    ],
    total: 9,
    projects: 3,
  }
  const fake = await fakeFrizz((procedure) => (procedure === "searchTranscripts" ? { result: found } : undefined))
  try {
    const ran = await run(["search", "keychain", "dialog", "--all-projects", "--limit", "2"], { env: worker(fake, "the-caller") })
    assert.equal(ran.code, 0, ran.stderr)
    assert.deepEqual(fake.seen, [{ url: "/_frizz/proj-1/rpc/searchTranscripts", body: { query: "keychain dialog", allProjects: true, limit: 2 } }])
    const day = new Date(found.hits[0].at!).toLocaleDateString("en-CA")
    assert.equal(ran.stdout, [
      "The best 2 of 9 threads on 3 projects have messages matching “keychain dialog”, best first:",
      "",
      `${day}, 2h ago  «Keychain dialog on a sandbox home» (\`sandbox-keychain\`)`,
      "  agent: …the **keychain** **dialog** came from Chrome…  (3 messages match)",
      "",
      "«Session 4f2a9c1e» (`4f2a9c1e-0000-4000-8000-000000000000`, project `nub`, an outside session)",
      "  human: why the **keychain** prompt",
      "",
      "What an earlier thread found is evidence to check against the code as it is now. `frizzctl thread <slug>` reads one; `--json` prints every field.",
      "",
    ].join("\n"))

    const json = await run(["search", "keychain", "--json"], { env: worker(fake, "the-caller") })
    assert.deepEqual(JSON.parse(json.stdout), found)
  } finally {
    fake.close()
  }
})

test("`search` with nothing found says where it looked, and that a half-built index may miss older threads", async () => {
  const fake = await fakeFrizz((procedure, body) => (procedure === "searchTranscripts" ? { result: { state: "indexing", hits: [], total: 0, projects: body.allProjects ? 3 : 1 } } : undefined))
  try {
    const miss = await run(["search", "zzz", "qqq"], { env: worker(fake, "the-caller") })
    assert.equal(miss.code, 0, miss.stderr)
    assert.match(miss.stdout, /^No thread on this project has a message matching “zzz qqq”\. `--all-projects` searches every project\./)
    assert.match(miss.stdout, /The index is still being built/)
    const none = await run(["search"], { env: worker(fake, "the-caller") })
    assert.notEqual(none.code, 0)
  } finally {
    fake.close()
  }
})

test("`decisions` with nothing to show says where it looked", async () => {
  const fake = await fakeFrizz()
  try {
    const none = await run(["decisions"], { env: worker(fake, "the-caller") })
    assert.equal(none.code, 0, none.stderr)
    assert.equal(none.stdout, "No question card has been answered on this project yet.\n")
    const miss = await run(["decisions", "--find", "zzz"], { env: worker(fake, "the-caller") })
    assert.match(miss.stdout, /^No decision on this project matches “zzz”\. `--all-projects` searches every project\./)
  } finally {
    fake.close()
  }
})

test("`threads --find` with no match says how many projects it searched", async () => {
  const fake = await fakeFrizz((procedure) => (procedure === "findThreads" ? { result: { query: "zzz", matches: [], total: 0, projects: 3 } } : undefined))
  try {
    const ran = await run(["threads", "--find", "zzz"], { env: worker(fake, "the-caller") })
    assert.equal(ran.code, 0, ran.stderr)
    assert.match(ran.stdout, /^No thread on 3 projects has a name matching “zzz”, in any band\./)
  } finally {
    fake.close()
  }
})

// A worker forked by a Frizz that predates the command line was never handed FRIZZ_STATE_DIR. Its shell
// has had FRIZZ_PERM_DIR all along, and that is enough to find the server and name the project.
test("a shell that only has FRIZZ_PERM_DIR still finds the server and its own project", async () => {
  const fake = await fakeFrizz()
  try {
    const ran = await run(["activity"], { env: { FRIZZ_PERM_DIR: join(fake.stateDir, "perm-requests"), FRIZZ_THREAD: "old-worker" } })
    assert.equal(ran.code, 0, ran.stderr)
    assert.deepEqual(fake.seen, [{ url: "/_frizz/proj-1/rpc/listOwnThreadActivity", body: { slug: "old-worker" } }])

    const nowhere = await run(["activity"], { env: { FRIZZ_THREAD: "lost" } })
    assert.equal(nowhere.code, 1)
    assert.match(nowhere.stderr, /cannot locate the Frizz server/)
    assert.match(nowhere.stderr, /NOTHING WAS SAVED/)
  } finally {
    fake.close()
  }
})

// What a worker read when Frizz said no, until 2026-11-10: `frizzctl steer failed: steerThread returned
// HTTP 500: {"error":"no thread …"}`. The sentence inside was written for the worker; the RPC name, the
// status and the JSON around it were not.
test("a refusal the server wrote is printed as its sentence and exits 2; a fault keeps its sentence and exits 1", async () => {
  const fake = await fakeFrizz((procedure) => {
    if (procedure === "steerThread") return { status: 409, error: "no thread `nope` in this project or any other open one. Pass the slug exactly as a thread link names it (`/thread/<slug>`), or the thread's full link, which names its project too" }
    if (procedure === "addOwnWatch") return { status: 409, error: "nothing running on this thread answers to `deadbeef` — `frizzctl activity` lists what is" }
    if (procedure === "setOwnThreadTitle") return { status: 500, error: "database is locked" }
    if (procedure === "upsertOwnLink") return { status: 400, error: "label: String must contain at least 1 character(s)" }
    if (procedure === "listOwnThreadTimers") return { status: 404, error: "unknown RPC procedure `listOwnThreadTimers` — this server does not implement it. A caller built against a different version of frizz is the usual cause." }
    return undefined
  })
  try {
    const steer = await run(["steer", "nope", "--message", "hello"], { env: worker(fake) })
    assert.equal(steer.code, 2)
    assert.equal(steer.stderr, "")
    assert.equal(steer.stdout, "`frizzctl steer` was refused: no thread `nope` in this project or any other open one. Pass the slug exactly as a thread link names it (`/thread/<slug>`), or the thread's full link, which names its project too\n")

    const watch = await run(["watch", "shell", "deadbeef", "--for", "1h"], { env: worker(fake) })
    assert.equal(watch.code, 2)
    assert.match(watch.stdout, /^`frizzctl watch` was refused: nothing running on this thread answers to `deadbeef`/)
    for (const out of [steer.stdout, watch.stdout]) assert.doesNotMatch(out, /HTTP|\{"error"|steerThread|addOwnWatch/)

    // A fault is a failure, not a refusal: the sentence leads, and what failed follows it.
    const fault = await run(["title", "Fix queue focus"], { env: worker(fake) })
    assert.equal(fault.code, 1)
    assert.equal(fault.stdout, "")
    assert.equal(fault.stderr, "frizzctl title failed: database is locked (Frizz's `setOwnThreadTitle`, HTTP 500)\n")

    // The input validator names a field of the request, so its words are introduced as that.
    const invalid = await run(["link", "Docs", "https://example.com"], { env: worker(fake) })
    assert.equal(invalid.code, 1)
    assert.equal(invalid.stderr, "frizzctl link failed: Frizz did not accept this command's arguments (label: String must contain at least 1 character(s)). Run it with --help for what it takes.\n")

    const skew = await run(["timer", "list"], { env: worker(fake) })
    assert.equal(skew.code, 1)
    assert.match(skew.stderr, /^frizzctl timer failed: unknown RPC procedure `listOwnThreadTimers` — this server does not implement it\..* \(Frizz's `listOwnThreadTimers`, HTTP 404\)\n$/)
  } finally {
    fake.close()
  }
})

// `addOwnPrWatch request failed: This operation was aborted` said neither what happened nor whether
// running the command again was safe, which is the one thing a worker has to decide next.
test("a request Frizz never answers says so, and says whether the command can be run again", async () => {
  const fake = await fakeFrizz((procedure) => (procedure === "listOwnPrWatches" ? undefined : { silent: true }))
  const env = { ...worker(fake), FRIZZ_RPC_TIMEOUT_MS: "300" }
  try {
    const watch = await run(["watch-pr", "add", "acme/app#391", "--for", "3d"], { env })
    assert.equal(watch.code, 1)
    assert.equal(watch.stderr, "frizzctl watch-pr failed: Frizz did not answer within 300ms (`addOwnPrWatch`). Whether it took effect is not known, and running the same command again is safe: a second run changes nothing the first already did.\n")

    const steer = await run(["steer", "fix-tests", "--message", "hello"], { env })
    assert.equal(steer.code, 1)
    assert.equal(steer.stderr, "frizzctl steer failed: Frizz did not answer within 300ms (`steerThread`). Whether the message was delivered is not known, and sending it again can deliver it twice.\n")

    const timer = await run(["timer", "set", "--in", "10m", "--prompt", "look again", "--description", "Look again"], { env })
    assert.match(timer.stderr, /Whether the timer was set is not known: run `frizzctl timer list`, and set it again only if it is not listed\./)

    const spawn = await run(["spawn-thread", "--model", "opus", "--effort", "high", "--prompt", "do it"], { env })
    assert.match(spawn.stderr, /Whether the thread was started is not known: run `frizzctl threads`, and start it again only if it is not listed\./)
  } finally {
    fake.close()
  }
})

// Each command withdraws under its own verb (`drop`, `cancel`, `stop`), and a worker that reached for a
// neighbour's was told its action did not exist: `watch-pr remove` and `goal status` were both tried.
test("a command's withdrawing action answers to its neighbours' verbs, and `goal status` reads the goal", async () => {
  const fake = await fakeFrizz()
  const calls = () => fake.seen.map((s) => [s.url.split("/rpc/")[1], s.body.id].filter(Boolean).join(" "))
  try {
    for (const argv of [
      ["watch-pr", "remove", "prw_1"], ["watch-pr", "rm", "prw_2"], ["watch-pr", "cancel", "prw_3"], ["watch-issue", "remove", "isw_1"],
      ["monitor", "remove", "cmw_1"], ["timer", "drop", "tmr_1"], ["timer", "remove", "tmr_2"], ["timer", "rm", "tmr_3"],
      ["goal", "cancel"], ["goal", "remove"], ["goal", "status"], ["timer", "--action", "drop", "--id", "tmr_4"],
    ]) {
      const ran = await run(argv, { env: worker(fake) })
      assert.equal(ran.code, 0, `${argv.join(" ")}: ${ran.stderr}`)
    }
    assert.deepEqual(calls(), [
      "dropOwnPrWatch prw_1", "dropOwnPrWatch prw_2", "dropOwnPrWatch prw_3", "dropOwnPrWatch isw_1",
      "dropOwnCommandWatch cmw_1", "cancelOwnThreadTimer tmr_1", "cancelOwnThreadTimer tmr_2", "cancelOwnThreadTimer tmr_3",
      "setOwnThreadRecurringPrompt", "setOwnThreadRecurringPrompt", "getOwnThreadRecurringPrompt", "cancelOwnThreadTimer tmr_4",
    ])
    // The two goal withdrawals are stops: the prompt is cleared.
    assert.deepEqual(fake.seen.filter((s) => s.url.endsWith("setOwnThreadRecurringPrompt")).map((s) => s.body.prompt), [null, null])
    // A word that is no action anywhere is still refused, by name.
    const unknown = await run(["watch-pr", "snooze", "prw_1"], { env: worker(fake) })
    assert.equal(unknown.code, 1)
  } finally {
    fake.close()
  }
})

test("`timer set --in` takes a duration with its unit, and `watch-pr add` asks for `--for` in its own words", async () => {
  const fake = await fakeFrizz()
  try {
    const before = Date.now()
    const set = await run(["timer", "set", "--in", "10m", "--prompt", "Re-check the deploy and report", "--description", "Re-check the deploy"], { env: worker(fake) })
    assert.equal(set.code, 0, set.stderr)
    const sent = fake.seen.find((s) => s.url.endsWith("setOwnThreadTimer"))!.body
    const delay = Date.parse(sent.fireAt) - before
    assert.ok(delay >= 600_000 && delay < 660_000, `fires ten minutes out, not ${delay}ms`)
    assert.equal(sent.prompt, "Re-check the deploy and report")
    assert.equal(sent.description, "Re-check the deploy")

    // The human's name for it is required: the prompt is written to the worker's future self.
    const unnamed = await run(["timer", "set", "--in", "10m", "--prompt", "x"], { env: worker(fake) })
    assert.equal(unnamed.code, 1)
    assert.match(unnamed.stderr, /`description` is required to set a timer/)

    const bare = await run(["timer", "set", "--in", "600", "--prompt", "x", "--description", "x"], { env: worker(fake) })
    assert.equal(bare.code, 1)
    assert.match(bare.stderr, /`--in 600` is not a duration — give a number with its unit, like `90s`, `10m`, `2h` or `3d`/)

    const seen = fake.seen.length
    const watch = await run(["watch-pr", "add", "acme/app#391"], { env: worker(fake) })
    assert.equal(watch.code, 1)
    assert.match(watch.stderr, /^frizzctl watch-pr failed: `for` is required — a DURATION like `2h`, `3d` or `180d` \(max 365d\), never an instant/)
    assert.equal(fake.seen.length, seen, "and the server is not asked")
  } finally {
    fake.close()
  }
})

test("exit 0 is done, 1 is a failure, and 2 is a gate that held", async () => {
  const fake = await fakeFrizz((procedure) => {
    if (procedure === "markOwnDone") return { result: { done: false, blockingQuestions: [{ id: "settings-store", question: "SQLite or JSON?" }], blockingWatches: [] } }
    if (procedure === "setOwnThreadTitle") return { status: 500 }
    return undefined
  })
  try {
    const refused = await run(["done", "--body", "all finished"], { env: worker(fake) })
    assert.equal(refused.code, 2)
    assert.match(refused.stdout, /^NOT marked done\./)
    // The server names a question by the worker's own id where it has one — the id `unask` takes.
    assert.match(refused.stdout, /settings-store {2}SQLite or JSON\?/)
    assert.equal(refused.stderr, "")

    const failed = await run(["title", "Fix queue focus"], { env: worker(fake) })
    assert.equal(failed.code, 1)
    assert.equal(failed.stdout, "")
    assert.match(failed.stderr, /^frizzctl title failed: setOwnThreadTitle returned HTTP 500/)

    const ok = await run(["unask", "settings-store"], { env: worker(fake) })
    assert.equal(ok.code, 0)
    assert.match(ok.stdout, /^Question settings-store withdrawn\./)
  } finally {
    fake.close()
  }
})

test("unask reports the question that actually went, and why nothing did when nothing did", async () => {
  // The server resolves a follow-up's id to the root it rides in (router `unask`); each reading below is
  // what the worker is told for one answer of that call.
  const answers: Record<string, unknown> = {
    "sqlite-path": { withdrawn: false, id: "settings-store", state: "open", open: [] },
    "settings-store": { withdrawn: true, id: "settings-store", state: "open", open: [] },
    "npm-scope": { withdrawn: false, id: "npm-scope", state: "answered", open: [] },
    "retry-backoff": { withdrawn: false, id: "retry-backoff", state: "dismissed", open: [] },
    "no-such-id": { withdrawn: false, open: [] },
  }
  const fake = await fakeFrizz((procedure, body) => (procedure === "unask" ? { result: answers[body.id] } : undefined))
  try {
    const out = async (id: string) => (await run(["unask", id], { env: worker(fake) })).stdout
    const viaFollowUp = await out("sqlite-path")
    assert.match(viaFollowUp, /^Nothing was withdrawn: sqlite-path is a follow-up of settings-store/)
    assert.match(viaFollowUp, /run `frizzctl unask settings-store`/)
    assert.match(await out("settings-store"), /^Question settings-store withdrawn\./)
    assert.match(await out("npm-scope"), /^Question npm-scope was already answered, so nothing was withdrawn — the answer reaches you as its own message\./)
    assert.match(await out("retry-backoff"), /^Question retry-backoff was already dismissed by the human/)
    assert.match(await out("no-such-id"), /^No OPEN question no-such-id on this thread/)
  } finally {
    fake.close()
  }
})

// `monitor` (`watch-command` from 2026-10-11 until 2026-11-06): the server runs the check, so what the command line owes is the right
// body, the refusal as exit 2 (it is the permission gate holding, with the background-shell fallback in
// it), a first check that already passed read as "nothing armed", and `unwatch` reaching the right RPC.
test("`monitor add --every` registers for the calling thread, reads a refusal as exit 2, and `unwatch` drops a cmw_ id", async () => {
  let mode: "armed" | "refused" | "passed" = "armed"
  const fake = await fakeFrizz((procedure, body) => {
    if (procedure !== "addOwnCommandWatch") return undefined
    if (mode === "refused") {
      return { result: { refused: "Frizz will not run a monitor for this thread: this thread runs in `default` permission mode. Run the check in a background shell instead.", alreadyArmed: false, passed: false, watches: [] } }
    }
    if (mode === "passed") {
      return { result: { alreadyArmed: false, passed: true, firstRun: { at: "2026-10-11T14:00:00.000Z", outcome: "exit", exitCode: 0, output: "0.13.12\n" }, watches: [] } }
    }
    return { result: {
      id: "cmw_abc", alreadyArmed: false, passed: false, every: "5m", expiresAt: "2026-10-11T20:00:00.000Z",
      firstRun: { at: "2026-10-11T14:00:00.000Z", outcome: "exit", exitCode: 1, output: "npm error 404 No match found for version 0.13.12" },
      watches: [{ id: "cmw_abc", command: body.command, description: body.description, every: "5m", state: "armed", createdAt: "2026-10-11T14:00:00.000Z", expiresAt: "2026-10-11T20:00:00.000Z", runs: 1, lastRun: { at: "2026-10-11T14:00:00.000Z", outcome: "exit", exitCode: 1, output: "" } }],
    } }
  })
  try {
    const armed = await run(["monitor", "add", "npm view frizz@0.13.12 version", "--description", "frizz 0.13.12 on npm", "--every", "5m", "--for", "6h"], { env: worker(fake) })
    assert.equal(armed.code, 0, armed.stderr)
    assert.deepEqual(fake.seen.at(-1)?.body, { slug: "the-caller", command: "npm view frizz@0.13.12 version", description: "frizz 0.13.12 on npm", every: "5m", for: "6h" })
    assert.match(armed.stdout, /^Monitoring as cmw_abc: Frizz runs it every 5m until it exits 0/)
    assert.match(armed.stdout, /Its first check exited 1\./)
    assert.match(armed.stdout, /`monitors: \[cmw_abc\]`, `status: watching`/)
    assert.match(armed.stdout, /cmw_abc "frizz 0\.13\.12 on npm" {2}every 5m, until 2026-10-11T20:00:00.000Z — 1 check, last check exited 1\n {4}\$ npm view frizz@0\.13\.12 version/)

    mode = "refused"
    const refused = await run(["monitor", "add", "true", "--description", "x", "--every", "5m", "--for", "1h"], { env: worker(fake) })
    assert.equal(refused.code, 2)
    assert.match(refused.stdout, /^NOT registered\. Frizz will not run a monitor for this thread/)
    assert.match(refused.stdout, /background shell instead/)

    mode = "passed"
    const passed = await run(["monitor", "add", "true", "--description", "x", "--every", "5m", "--for", "1h"], { env: worker(fake) })
    assert.equal(passed.code, 0)
    assert.match(passed.stdout, /^NOTHING WAS ARMED: your command exited 0 on its first check/)
    assert.match(passed.stdout, /0\.13\.12/)

    const missing = await run(["monitor", "add", "true", "--description", "x", "--for", "1h"], { env: worker(fake) })
    assert.equal(missing.code, 1)
    assert.match(missing.stderr, /`every` is required/)

    // A check is named for the human too, since 2026-11-12: its command is not a name anyone reads.
    const seenBefore = fake.seen.length
    const unnamed = await run(["monitor", "add", "true", "--every", "5m", "--for", "1h"], { env: worker(fake) })
    assert.equal(unnamed.code, 1)
    assert.match(unnamed.stderr, /`description` is required — what you are waiting for/)
    assert.equal(fake.seen.length, seenBefore, "and the server is not asked")

    fake.seen.length = 0
    const dropped = await run(["unwatch", "cmw_abc"], { env: worker(fake) })
    assert.equal(dropped.code, 0)
    assert.ok(fake.seen[0]?.url.endsWith("/rpc/dropOwnCommandWatch"), fake.seen[0]?.url)
    assert.match(dropped.stdout, /^Monitor cmw_abc dropped\./)
  } finally {
    fake.close()
  }
})

// `monitor add --persistent` (2026-11-06): a script the server keeps
// running. The command line owes the right body, the lines the script printed in registration's window, a
// refusal as exit 2, a script that ended at once read as "nothing running", and neither shape quietly
// taking the other's argument.
test("`monitor add --persistent` starts for the calling thread, hands back its first lines, reads a refusal as exit 2, and drops", async () => {
  let mode: "running" | "refused" | "exited" = "running"
  const view = (command: string) => ({
    id: "cmw_mon", command, every: "0s", state: "armed", createdAt: "2026-11-02T14:00:00.000Z", expiresAt: "2026-11-03T14:00:00.000Z", runs: 1,
    monitor: { description: "errors in app.log", events: 1, lastEvent: { at: "2026-11-02T14:00:01.000Z", text: "ERROR boot" } },
  })
  const fake = await fakeFrizz((procedure, body) => {
    if (procedure === "dropOwnCommandWatch") return { result: { dropped: true, watches: [] } }
    if (procedure !== "addOwnMonitor") return undefined
    if (mode === "refused") {
      return { result: { refused: "Frizz will not run a persistent monitor for this thread: this thread runs in `default` permission mode. Run the script with Claude Code's Monitor tool, or in a background shell, instead.", alreadyArmed: false, running: false, events: [], watches: [] } }
    }
    if (mode === "exited") {
      return { result: { id: "cmw_mon", alreadyArmed: false, running: false, events: ["done"], exited: { at: "2026-11-02T14:00:00.000Z", outcome: "exit", exitCode: 0, output: "done\n" }, watches: [] } }
    }
    return { result: { id: "cmw_mon", alreadyArmed: false, running: true, events: ["ERROR boot"], expiresAt: "2026-11-03T14:00:00.000Z", watches: [view(body.command as string)] } }
  })
  try {
    const add = (...rest: string[]) => run(["monitor", "add", ...rest], { env: worker(fake) })
    const script = "tail -F app.log | grep --line-buffered ERROR"
    const armed = await add(script, "--persistent", "--description", "errors in app.log", "--for", "1d")
    assert.equal(armed.code, 0, armed.stderr)
    assert.deepEqual(fake.seen.at(-1)?.body, { slug: "the-caller", command: script, for: "1d", description: "errors in app.log" })
    assert.match(armed.stdout, /^Monitoring as cmw_mon: Frizz keeps your script running until 2026-11-03T14:00:00.000Z/)
    assert.match(armed.stdout, /It printed in its first 2s \(handed to you here, not as a wake\):\n {2}ERROR boot/)
    assert.match(armed.stdout, /`monitors: \[cmw_mon\]`, `status: watching`/)
    assert.match(armed.stdout, /frizzctl monitor drop cmw_mon/)
    assert.match(armed.stdout, /cmw_mon {2}persistent "errors in app\.log", running until 2026-11-03T14:00:00.000Z — 1 event so far, the latest at 2026-11-02T14:00:01.000Z: ERROR boot\n {4}\$ tail -F/)

    mode = "refused"
    const refused = await add("true", "--persistent", "--description", "x", "--for", "1h")
    assert.equal(refused.code, 2)
    assert.match(refused.stdout, /^NOT registered\. Frizz will not run a persistent monitor for this thread/)

    // The flag on a check is the likely mistake, so the reply names the shape it wanted.
    mode = "exited"
    const exited = await add("echo done", "--persistent", "--description", "x", "--for", "1h")
    assert.equal(exited.code, 0)
    assert.match(exited.stdout, /^NOTHING IS RUNNING: your script exited 0 within its first 2s/)
    assert.match(exited.stdout, /A check that finishes takes `--every` instead/)

    const posted = fake.seen.length
    const missing = await add("true", "--persistent")
    assert.equal(missing.code, 1)
    assert.match(missing.stderr, /`for` is required/)
    // A persistent watch is named by its description on every surface, so one without a name is refused.
    const unnamed = await add("true", "--persistent", "--for", "1h")
    assert.equal(unnamed.code, 1)
    assert.match(unnamed.stderr, /`description` is required — what it watches/)
    const cadence = await add("true", "--persistent", "--every", "5m", "--description", "x", "--for", "1h")
    assert.equal(cadence.code, 1)
    assert.match(cadence.stderr, /`every` does not go with `persistent`/)
    assert.equal(fake.seen.length, posted, "none of those reached the server")

    fake.seen.length = 0
    const dropped = await run(["monitor", "drop", "cmw_mon"], { env: worker(fake) })
    assert.equal(dropped.code, 0)
    assert.ok(fake.seen[0]?.url.endsWith("/rpc/dropOwnCommandWatch"), fake.seen[0]?.url)
    assert.match(dropped.stdout, /^Monitor cmw_mon dropped\./)
  } finally {
    fake.close()
  }
})

// A resumed worker keeps the contract it started with, so it may still call the old command.
test("`watch-command` is retired: it refuses with the command to run, and calls nothing", async () => {
  const fake = await fakeFrizz(() => undefined)
  try {
    for (const argv of [["watch-command", "add", "true", "--every", "5m", "--for", "1h"], ["watch-command", "list"], ["watch-command", "drop", "cmw_mon"]]) {
      const refused = await run(argv, { env: worker(fake) })
      assert.equal(refused.code, 2, argv.join(" "))
      assert.match(refused.stdout, /`frizzctl watch-command` is retired/)
      assert.match(refused.stdout, /frizzctl monitor add "<check that exits 0 once it holds>" --description "<what it waits for>" --every 5m --for 6h/)
      assert.match(refused.stdout, /frizzctl monitor add "<script>" --persistent --description/)
      assert.match(refused.stdout, /`monitors: \[cmw_…\]`/)
    }
    assert.equal(fake.seen.length, 0)
    const help = await run(["--help"], { env: worker(fake) })
    assert.match(help.stdout, /^\s*monitor\b/m)
    assert.doesNotMatch(help.stdout, /watch-command/, "it is out of the listing")
  } finally {
    fake.close()
  }
})

// Three ways a command line can mean something other than it says, each of which used to run anyway: a
// help flag that is really a flag's VALUE, a flag that is really the missing value of the flag before
// it, and a JSON value of the wrong type that the handler then reads as absent.
test("a value is never read as a flag, a flag never as a value, and a JSON value has the schema's type", async () => {
  const fake = await fakeFrizz()
  try {
    const steered = await run(["steer", "other-thread", "--message", "-h"], { env: worker(fake) })
    assert.equal(steered.code, 0, steered.stderr)
    assert.deepEqual(fake.seen.map((s) => s.body), [{ from: "the-caller", to: "other-thread", message: "-h" }])
    // …while `-h` standing as a flag of its own is still help, and reads no stdin to get there.
    const help = await run(["steer", "--input", "-", "-h"], { env: worker(fake), holdStdinOpen: true })
    assert.equal(help.code, 0)
    assert.match(help.stdout, /^frizzctl steer — /)

    fake.seen.length = 0
    const missing = await run(["goal", "start", "--prompt", "--post-compaction"], { env: worker(fake) })
    assert.equal(missing.code, 1)
    assert.match(missing.stderr, /--prompt needs a value, and the next argument is the flag --post-compaction/)
    // A value that really starts with `--` says so with `=`.
    const dashed = await run(["goal", "start", "--prompt=--resume the audit", "--post-compaction"], { env: worker(fake) })
    assert.equal(dashed.code, 0, dashed.stderr)

    const mistyped = await run(["goal", '{"action":"start","prompt":"x","stop_hook":"false"}'], { env: worker(fake) })
    assert.equal(mistyped.code, 1)
    assert.match(mistyped.stderr, /stop_hook must be a boolean, not "false"/)
    assert.deepEqual(fake.seen.map((s) => s.body?.prompt), ["--resume the audit"])
  } finally {
    fake.close()
  }
})

// A codex thread a human narrowed to `workspace-write` or `read-only` cannot open a socket, loopback
// included, and codex says so in the shell's environment. "fetch failed" there reads as Frizz being
// down, which a worker answers by retrying; the message has to say that no retry can work.
test("a shell sandboxed off the network is told so, and told not to retry", async () => {
  const fake = await fakeFrizz()
  fake.close()
  await new Promise((resolve) => setTimeout(resolve, 50))

  const sandboxed = await run(["title", "Fix queue focus"], { env: { ...worker(fake), CODEX_SANDBOX_NETWORK_DISABLED: "1" } })
  assert.equal(sandboxed.code, 1)
  assert.equal(sandboxed.stdout, "")
  assert.match(sandboxed.stderr, /sandboxed with network access off/)
  assert.match(sandboxed.stderr, /NOTHING WAS SAVED/)
  assert.match(sandboxed.stderr, /do not retry/)

  // The same dead port from an ordinary shell is an ordinary failure, which IS worth a retry.
  const down = await run(["title", "Fix queue focus"], { env: { ...worker(fake), CODEX_SANDBOX_NETWORK_DISABLED: "" } })
  assert.equal(down.code, 1)
  assert.match(down.stderr, /setOwnThreadTitle request failed/)
  assert.doesNotMatch(down.stderr, /sandboxed/)
})

// An agent's shell hands a command an OPEN PIPE for stdin more often than a terminal. A command that
// reads it uninvited never returns, and that reads as the command being broken.
test("stdin is never read unless `-` asks for it", async () => {
  const fake = await fakeFrizz()
  // Cleared when the command returns: left armed, the losing side of this race held the file's
  // process open for ten seconds after its last test.
  let giveUp: NodeJS.Timeout | undefined
  try {
    const ran = await Promise.race([
      run(["activity"], { env: worker(fake), holdStdinOpen: true }),
      new Promise<"hung">((resolve) => { giveUp = setTimeout(() => resolve("hung"), 10_000) }),
    ])
    assert.notEqual(ran, "hung", "`frizzctl activity` waited on a stdin nobody asked it to read")
    assert.equal((ran as Ran).code, 0)
  } finally {
    clearTimeout(giveUp)
    fake.close()
  }
})

// The examples are what a worker copies. Every one of them is run, through a real shell, against the
// fake — so an example that names a flag the command lost, or a heredoc that no longer parses, fails here.
test("every example in every command's help runs as written", async () => {
  const fake = await fakeFrizz()
  try {
    const cwd = mkdtempSync(join(tmpdir(), "frizzctl-examples-"))
    for (const file of ["handoff.md", "prompt.md", "resume-prompt.md"]) writeFileSync(join(cwd, file), "Some text with `backticks`.\n")
    for (const [name, spec] of Object.entries(CLI as Record<string, { examples: string[] }>)) {
      for (const example of spec.examples) {
        fake.seen.length = 0
        const ran = await new Promise<Ran>((resolve) => {
          const child = spawn("sh", ["-c", example], {
            cwd,
            env: { ...unleaked(), ...worker(fake), FRIZZ_THREAD_SLUG: "", FRIZZ_NODE: process.execPath, PATH: `${BIN}${delimiter}${process.env.PATH}` },
            stdio: ["ignore", "pipe", "pipe"],
          })
          let stdout = ""
          let stderr = ""
          child.stdout.on("data", (c) => (stdout += c))
          child.stderr.on("data", (c) => (stderr += c))
          child.on("close", (code) => resolve({ code, stdout, stderr }))
        })
        assert.equal(ran.code, 0, `${name}: \`${example.split("\n")[0]}\` exited ${ran.code}: ${ran.stderr}`)
        const expectedCalls = name === "models" && example.trim() === "frizzctl models" ? 4 : name === "projects" ? 2 : 1
        assert.equal(fake.seen.length, expectedCalls, `${name}: \`${example.split("\n")[0]}\` made ${fake.seen.length} calls`)
      }
    }
  } finally {
    fake.close()
  }
})

// THE CONTRACT'S OWN SPELLINGS. The system prompt (workerPrompt.ts) is where a worker first meets the
// command line, and it lives in another file from the registry that defines it. So every `sh` fence the
// contract writes out is run here through a real shell, and every `frizzctl <command>` it names in
// prose must be a command that exists, in the hyphenated spelling the help prints. A rename in the
// registry would otherwise leave every worker taught a command that exits 1.
test("every frizzctl example the worker contract writes out runs as written, and every command it names exists", async () => {
  const fake = await fakeFrizz()
  try {
    const commands = new Set((TOOLS as Array<{ name: string }>).map((t) => t.name.replace(/_/g, "-")))
    for (const [kind, signOffFile] of (["claude", "codex", "acp"] as const).flatMap((k) => [[k, false], [k, true]] as const)) {
      const prompt = buildWorkerPrompt(kind, { signOffFile })
      assert.doesNotMatch(prompt, /mcp__frizz__/, `${kind}: the contract still names an MCP tool`)
      const named = [...prompt.matchAll(/`frizzctl ([a-z][a-z_-]*)/g)].map((m) => m[1])
      assert.ok(named.length >= 30, `${kind}: the contract names the command line throughout (${named.length})`)
      for (const name of named) assert.ok(commands.has(name), `${kind}: the contract names \`frizzctl ${name}\`, which is not a command`)
      // …nor one that only refuses: a question is a fence the worker writes, never a command it runs.
      for (const name of named) assert.ok(!CLI[name.replace(/-/g, "_")]?.retired, `${kind}: the contract teaches the retired \`frizzctl ${name}\``)
      // Every capability a worker is told about by name is one it was introduced to as `frizzctl`.
      assert.match(prompt, /`frizzctl --help` lists every command; `frizzctl <command> --help` is that command's full\s+reference/)

      // One may start with the worker's own command (`git commit … && frizzctl signoff`), which this shell has no repo for.
      const examples = [...prompt.matchAll(/```sh\n(?:[^\n]*? && )?(frizzctl [^]*?)\n```/g)].map((m) => m[1])
      const calls: { rpc: string; body: Record<string, unknown> }[] = []
      for (const example of examples) {
        fake.seen.length = 0
        const ran = await new Promise<Ran>((resolve) => {
          const child = spawn("sh", ["-c", example], {
            cwd: mkdtempSync(join(tmpdir(), "frizzctl-contract-")),
            env: { ...unleaked(), ...worker(fake), FRIZZ_THREAD_SLUG: "", FRIZZ_NODE: process.execPath, PATH: `${BIN}${delimiter}${process.env.PATH}` },
            stdio: ["ignore", "pipe", "pipe"],
          })
          let stdout = ""
          let stderr = ""
          child.stdout.on("data", (c) => (stdout += c))
          child.stderr.on("data", (c) => (stderr += c))
          child.on("close", (code) => resolve({ code, stdout, stderr }))
        })
        const first = example.split("\n")[0]
        assert.equal(ran.code, 0, `${kind}: \`${first}\` exited ${ran.code}: ${ran.stderr}`)
        assert.equal(fake.seen.length, 1, `${kind}: \`${first}\` made ${fake.seen.length} calls`)
        const { url, body } = fake.seen[0]
        calls.push({ rpc: url.split("/rpc/")[1], body })
      }
      if (signOffFile) {
        assert.equal(calls.filter((c) => c.rpc === "saveSignOff").length, 2, `${kind}: a first version, and a wait`)
      } else {
        assert.deepEqual(calls.map((c) => c.rpc), ["markOwnDone"], kind)
        assert.equal(calls[0].body.body, "- **Fixed the lookup** in `src/resolver.ts`; `npm test` green.")
      }
    }
  } finally {
    fake.close()
  }
})

test("`mcp reload` reloads as the calling thread and prints what changed, what failed and what nothing approves", async () => {
  const fake = await fakeFrizz((procedure) => procedure === "mcpReload"
    ? {
        result: {
          backend: "claude",
          agent: "Claude Code",
          supported: true,
          thread: { added: ["docs"], removed: ["old"], changed: ["browser"], unchanged: 2, errors: { broken: "connect ECONNREFUSED" }, unapproved: ["unsure"] },
          others: { reloaded: 2, stale: 1, failed: 0 },
          servers: [{ name: "notion", state: "needs-auth", remote: true }],
        },
      }
    : undefined)
  try {
    const ran = await run(["mcp", "reload"], { env: worker(fake) })
    assert.equal(ran.code, 0, ran.stderr)
    assert.deepEqual(fake.seen.map((s) => [s.url.split("/rpc/")[1], s.body]), [["mcpReload", { slug: "the-caller" }]])
    assert.equal(ran.stdout, [
      "Reloaded this thread's MCP servers from the project's configuration.",
      "Added: `docs`",
      "Changed, so restarted: `browser`",
      "Removed: `old`",
      "Unchanged: 2",
      "Failed to connect: `broken`: connect ECONNREFUSED",
      "Not loaded, because nothing approves it: `unsure`. A `.mcp.json` server loads once its name is in `enabledMcpjsonServers` in `.claude/settings.local.json` (or `enableAllProjectMcpServers` is true); add it there and reload again.",
      "Needs a sign-in: `notion`. The human signs in from the plug menu beside the prompt box.",
      "Also reloaded 2 other running threads of this project; 1 more runs a session too old to reload, and gets the change when it next starts.",
      "",
    ].join("\n"))
    const unchanged = await run(["mcp", "reload"], { env: worker(fake) })
    assert.equal(unchanged.code, 0)
    const bad = await run(["mcp", "restart"], { env: worker(fake) })
    assert.equal(bad.code, 1)
    assert.match(bad.stderr, /the one action is `reload`/)
  } finally {
    fake.close()
  }
})

test("worktree register sends the checkout's path resolved against the worker's own directory", async () => {
  const fake = await fakeFrizz()
  try {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), "frizzctl-worktree-")))
    const ran = await run(["worktree", "register", "../sibling-checkout", "--base", "main"], { env: worker(fake), cwd })
    assert.equal(ran.code, 0, ran.stderr)
    const call = fake.seen.find((s) => s.url.endsWith("/rpc/addOwnWorktree"))
    assert.deepEqual(call?.body, { slug: "the-caller", path: join(dirname(cwd), "sibling-checkout"), base: "main" })
    assert.match(ran.stdout, /^Registered .*sibling-checkout as wtr_1, measured from main\./)

    const dropped = await run(["worktree", "rm", "wtr_1"], { env: worker(fake), cwd })
    assert.equal(dropped.code, 0, dropped.stderr)
    assert.deepEqual(fake.seen.find((s) => s.url.endsWith("/rpc/dropOwnWorktree"))?.body, { slug: "the-caller", target: "wtr_1" })
  } finally { fake.close() }
})

test("`spawn-thread` and `spawn-child` support `antigravity`, `opencode`, and `acp`, normalize slugs, and reject unknown or mismatched backends", async () => {
  const fake = await fakeFrizz()
  try {
    // Bare Antigravity model id is normalized to `antigravity:<id>` on the wire.
    const bare = await run(["spawn-thread", "--backend", "antigravity", "--model", "gemini-4-neon", "--effort", "high", "--title", "Gemini pass", "--prompt", "check it"], { env: worker(fake) })
    assert.equal(bare.code, 0, bare.stderr)
    assert.deepEqual(fake.seen.at(-1), {
      url: "/_frizz/proj-1/rpc/spawnThread",
      body: { prompt: "check it", model: "antigravity:gemini-4-neon", effort: "high", title: "Gemini pass", backend: "antigravity", from: "the-caller" },
    })

    // Already-prefixed `antigravity:<id>` infers `--backend antigravity`, and `--effort` is optional (e.g. orchestrators).
    fake.seen.length = 0
    const inferred = await run(["spawn-thread", "--model", "antigravity:gemini-pro-orchestrator-neon", "--prompt", "orchestrate it"], { env: worker(fake) })
    assert.equal(inferred.code, 0, inferred.stderr)
    assert.deepEqual(fake.seen.at(-1), {
      url: "/_frizz/proj-1/rpc/spawnThread",
      body: { prompt: "orchestrate it", model: "antigravity:gemini-pro-orchestrator-neon", backend: "antigravity", from: "the-caller" },
    })

    // ACP: bare `<agent>` or `<agent>@<model>` normalizes to `acp:<agent>[@<model>]`, and prefixed `acp:` infers `--backend acp`.
    fake.seen.length = 0
    const acpBare = await run(["spawn-thread", "--backend", "acp", "--model", "cursor@claude-4-sonnet", "--prompt", "review"], { env: worker(fake) })
    assert.equal(acpBare.code, 0, acpBare.stderr)
    assert.deepEqual(fake.seen.at(-1), {
      url: "/_frizz/proj-1/rpc/spawnThread",
      body: { prompt: "review", model: "acp:cursor@claude-4-sonnet", backend: "acp", from: "the-caller" },
    })
    fake.seen.length = 0
    const acpInferred = await run(["spawn-child", "--model", "acp:gemini", "--prompt", "check"], { env: worker(fake) })
    assert.equal(acpInferred.code, 0, acpInferred.stderr)
    assert.deepEqual(fake.seen.at(-1), {
      url: "/_frizz/proj-1/rpc/spawnChild",
      body: { prompt: "check", model: "acp:gemini", backend: "acp", from: "the-caller" },
    })

    // OpenCode: bare `<provider>/<id>` normalizes to `opencode:<provider>/<id>`, and `--effort` folds into `#<variant>` (even non-Frizz variants like `minimal`).
    fake.seen.length = 0
    const oc = await run(["spawn-thread", "--backend", "opencode", "--model", "openai/gpt-5", "--effort", "minimal", "--prompt", "quick check"], { env: worker(fake) })
    assert.equal(oc.code, 0, oc.stderr)
    assert.deepEqual(fake.seen.at(-1), {
      url: "/_frizz/proj-1/rpc/spawnThread",
      body: { prompt: "quick check", model: "opencode:openai/gpt-5#minimal", backend: "opencode", from: "the-caller" },
    })

    // `spawn-child` accepts Antigravity the same way.
    fake.seen.length = 0
    const child = await run(["spawn-child", "--backend", "antigravity", "--model", "gemini-4-neon", "--effort", "xhigh", "--prompt", "review it"], { env: worker(fake) })
    assert.equal(child.code, 0, child.stderr)
    assert.deepEqual(fake.seen.at(-1), {
      url: "/_frizz/proj-1/rpc/spawnChild",
      body: { prompt: "review it", model: "antigravity:gemini-4-neon", effort: "xhigh", backend: "antigravity", from: "the-caller" },
    })

    // Unknown backends fail loudly with targeted hints; bare `acp:` and contradictory backend/model fail without calling the server.
    fake.seen.length = 0
    const gemini = await run(["spawn-thread", "--backend", "gemini", "--model", "gemini-4-neon", "--effort", "high", "--prompt", "x"], { env: worker(fake) })
    assert.equal(gemini.code, 1)
    assert.match(gemini.stderr, /--backend antigravity.*--backend acp --model gemini/)

    const cursor = await run(["spawn-thread", "--backend", "cursor", "--model", "claude-4-sonnet", "--prompt", "x"], { env: worker(fake) })
    assert.equal(cursor.code, 1)
    assert.match(cursor.stderr, /--backend acp --model cursor/)

    const emptyAcp = await run(["spawn-thread", "--backend", "acp", "--model", "acp:", "--prompt", "x"], { env: worker(fake) })
    assert.equal(emptyAcp.code, 1)
    assert.match(emptyAcp.stderr, /must name an ACP agent/)

    const mismatch = await run(["spawn-thread", "--backend", "claude", "--model", "acp:cursor", "--effort", "high", "--prompt", "x"], { env: worker(fake) })
    assert.equal(mismatch.code, 1)
    assert.match(mismatch.stderr, /disagrees with `--backend claude`/)
    assert.deepEqual(fake.seen, [], "none of the invalid calls reached the server")
  } finally {
    fake.close()
  }
})

test("`frizzctl models` lists models across all backends, ACP agents, `acp:<agent>`, OpenCode, `--refresh`, and `--json`", async () => {
  const fake = await fakeFrizz()
  try {
    const all = await run(["models"], { env: worker(fake) })
    assert.equal(all.code, 0, all.stderr)
    assert.match(all.stdout, /Claude Code \(`--backend claude`, default\)/)
    assert.match(all.stdout, /Codex \(`--backend codex`\)/)
    assert.match(all.stdout, /Antigravity \(`--backend antigravity` — Google AI Pro, agy 1\.5\.16\)/)
    assert.match(all.stdout, /OpenCode \(`--backend opencode`\)\n  installed \(native\)/)
    assert.match(all.stdout, /ACP agents \(`--backend acp`\)/)
    assert.match(all.stdout, /acp:cursor\s+Cursor agent\s+\(cursor-agent\)/)
    assert.match(all.stdout, /not on PATH: gemini \(gemini\)/)

    fake.seen.length = 0
    const acpAgent = await run(["models", "acp:cursor", "--refresh"], { env: worker(fake) })
    assert.equal(acpAgent.code, 0, acpAgent.stderr)
    assert.equal(fake.seen.length, 1)
    assert.equal(fake.seen[0]?.url, `/_frizz/proj-1/rpc/acpAgentModels?input=${encodeURIComponent(JSON.stringify({ agentId: "cursor", refresh: true }))}`)
    assert.match(acpAgent.stdout, /claude-4-sonnet\s+Claude 4 Sonnet\s+\[default\]/)
    assert.match(acpAgent.stdout, /gemini-2\.5-pro\s+Gemini 2\.5 Pro/)

    fake.seen.length = 0
    const oc = await run(["models", "opencode"], { env: worker(fake) })
    assert.equal(oc.code, 0, oc.stderr)
    assert.equal(fake.seen.length, 1)
    assert.match(oc.stdout, /OpenCode \(`--backend opencode` — opencode 2\.1\.0\)/)
    assert.match(oc.stdout, /anthropic\/claude-opus-4\s+Claude Opus 4\s+variants: low, high\s+\[default\]/)
    assert.match(oc.stdout, /openai\/gpt-5\s+GPT-5\s+variants: minimal, high/)

    fake.seen.length = 0
    const agyJson = await run(["models", "antigravity", "--refresh", "--json"], { env: worker(fake) })
    assert.equal(agyJson.code, 0, agyJson.stderr)
    assert.equal(fake.seen.length, 1)
    assert.equal(fake.seen[0]?.url, `/_frizz/proj-1/rpc/antigravityModels?input=${encodeURIComponent(JSON.stringify({ refresh: true }))}`)
    assert.equal(JSON.parse(agyJson.stdout).defaultModel, "gemini-4-neon")
  } finally {
    fake.close()
  }

  const noAgy = await fakeFrizz((proc) => proc === "antigravityModels" ? { result: { available: false, models: [], error: "Antigravity is not installed: `agy` is not on PATH." } } : undefined)
  try {
    const out = await run(["models", "antigravity"], { env: worker(noAgy) })
    assert.equal(out.code, 0, out.stderr)
    assert.match(out.stdout, /unavailable: Antigravity is not installed/)
  } finally {
    noAgy.close()
  }
})

// QUESTIONS BETWEEN THREADS: the caller is the env's thread on both ends, the target is read out of a link as
// `steer` reads one, and each receipt hands back the id the next command takes.
test("ask-thread and reply send the env's thread, and the receipts carry the question's id", async () => {
  const fake = await fakeFrizz()
  try {
    const asked = await run(["ask-thread", "http://localhost:9393/project/lib/thread/fix-the-resolver", "--question-file", "-"], { env: worker(fake), stdin: "Which `id` shape?\n" })
    assert.equal(asked.code, 0, asked.stderr)
    const call = fake.seen.at(-1)!
    assert.match(call.url, /\/rpc\/askThread$/)
    assert.deepEqual(call.body, { from: "the-caller", to: "fix-the-resolver", project: "lib", question: "Which `id` shape?" })
    assert.match(asked.stdout, /`threads: \[ask_ab12cd34ef56\]`/)

    const later = await run(["reply", "ask_ab12cd34ef56", "--later", "--answer", "Waiting on the build."], { env: worker(fake) })
    assert.deepEqual([later.code, fake.seen.at(-1)!.body.later, fake.seen.at(-1)!.body.answer], [0, true, "Waiting on the build."])
    await run(["reply", "ask_ab12cd34ef56", "--answer", "The normalized one."], { env: worker(fake) })
    assert.equal("later" in fake.seen.at(-1)!.body, false)
  } finally {
    fake.close()
  }
})

test("a question between threads is named wherever it holds the caller: a refused done, activity, and a steer that answers nothing", async () => {
  const owed = { id: "ask_ab12cd34ef56", from: { slug: "asker", title: "The asker", project: "lib" }, question: "Which id shape?", askedAt: "2026-12-15T10:00:00.000Z" }
  const fake = await fakeFrizz((procedure) =>
    procedure === "markOwnDone" ? { result: { done: false, blockingQuestions: [], blockingWatches: [], blockingAsks: [owed] } }
      : procedure === "listOwnThreadActivity" ? { result: { activity: [{ kind: "thread", id: "ask_000000000001", label: "question to «Other»" }], questions: [], asks: [owed] } }
      : procedure === "steerThread" ? { result: { slug: "asker", title: "The asker", delivery: "resting", owes: [owed.id] } }
      : undefined)
  try {
    const done = await run(["done", "--body", "- Landed it"], { env: worker(fake) })
    assert.equal(done.code, 2)
    for (const out of [done.stdout + done.stderr, (await run(["activity"], { env: worker(fake) })).stdout, (await run(["steer", "asker", "--message", "Looking."], { env: worker(fake) })).stdout]) {
      assert.match(out, /frizzctl reply/)
      assert.match(out, /ask_ab12cd34ef56/)
    }
    assert.match((await run(["activity"], { env: worker(fake) })).stdout, /threads: \[ask_000000000001\]\n\s+status: watching/, "its own question is a wait on somebody else")
  } finally {
    fake.close()
  }
})

// `frizzctl takeover`: the caller is the env's thread, a link is reduced to its slug, and what the worker
// reads back is the server's orientation, word for word.
test("takeover sends the env's thread as the caller and prints the server's orientation", async () => {
  const fake = await fakeFrizz()
  try {
    const ran = await run(["takeover", "http://localhost:9393/project/frizz/thread/fix-the-resolver?x=1"], { env: worker(fake) })
    assert.equal(ran.code, 0, ran.stderr)
    const call = fake.seen.find((s) => s.url.includes("/rpc/takeoverThread"))
    // The link's project rides along, so the server can refuse another project's namesake.
    assert.deepEqual(call?.body, { from: "the-caller", source: "fix-the-resolver", project: "frizz" })
    assert.equal(ran.stdout.trim(), "You have taken over «Fix the resolver» (`fix-the-resolver`).")
    fake.seen.length = 0
    for (const [arg, body] of [
      ["/thread/other~fix-the-resolver", { from: "the-caller", source: "fix-the-resolver", project: "other" }],
      ["fix-the-resolver", { from: "the-caller", source: "fix-the-resolver" }],
      ["/thread/fix-the-resolver", { from: "the-caller", source: "fix-the-resolver" }],
    ] as const) {
      fake.seen.length = 0
      const again = await run(["takeover", arg], { env: worker(fake) })
      assert.equal(again.code, 0, again.stderr)
      assert.deepEqual(fake.seen.find((s) => s.url.includes("/rpc/takeoverThread"))?.body, body, arg)
    }
  } finally {
    fake.close()
  }
})

test("a refused takeover exits 2 with the server's sentence", async () => {
  const fake = await fakeFrizz((procedure) => procedure === "takeoverThread" ? { status: 409, error: "«Fix the resolver» is mid-turn, so nothing was taken over." } : undefined)
  try {
    const ran = await run(["takeover", "fix-the-resolver"], { env: worker(fake) })
    assert.equal(ran.code, 2, ran.stderr)
    assert.match(ran.stderr + ran.stdout, /mid-turn, so nothing was taken over/)
  } finally {
    fake.close()
  }
})

test("orchestrator commands (`projects`, `archive`, `pin`, `rename`, `snooze`, `goal --thread`, `answer`, `manage`) send the exact controlThread payloads", async () => {
  const fake = await fakeFrizz((procedure, body) => {
    if (procedure === "controlThread" && body.command?.action === "archive" && body.target === "busy-thread" && !body.command.force) {
      return {
        result: {
          ok: false, slug: "busy-thread", title: "Busy work",
          needsConfirmation: true, hold: { turnInFlight: true, subAgents: [], bgShells: [] },
          summary: "Busy work still has active work.",
        },
      }
    }
    return undefined
  })
  try {
    // projects
    const projs = await run(["projects"], { env: worker(fake) })
    assert.equal(projs.code, 0, projs.stderr)
    assert.match(projs.stdout, /frizz\s+frizz\s+\(this project\) — 2 rested, 1 active/)

    // archive self (no target) vs archive busy (refused exit 2) vs archive --force
    fake.seen.length = 0
    assert.equal((await run(["archive"], { env: worker(fake) })).code, 0)
    assert.deepEqual(fake.seen[0]?.body, { from: "the-caller", command: { action: "archive" } })

    const hold = await run(["archive", "busy-thread"], { env: worker(fake) })
    assert.equal(hold.code, 2)
    assert.match(hold.stdout, /turn is currently running/)
    assert.match(hold.stdout, /frizzctl archive busy-thread --force/)

    fake.seen.length = 0
    assert.equal((await run(["archive", "/project/nub/thread/busy-thread", "--force", "--leave-pinned"], { env: worker(fake) })).code, 0)
    assert.deepEqual(fake.seen[0]?.body, {
      from: "the-caller", target: "busy-thread", project: "nub",
      command: { action: "archive", force: true, leavePinned: true },
    })

    // pin & unpin
    fake.seen.length = 0
    assert.equal((await run(["pin", "other", "--off"], { env: worker(fake) })).code, 0)
    assert.deepEqual(fake.seen[0]?.body, { from: "the-caller", target: "other", command: { action: "pin", pinned: false } })

    // rename
    fake.seen.length = 0
    assert.equal((await run(["rename", "other", "Clean title", "--project", "nub"], { env: worker(fake) })).code, 0)
    assert.deepEqual(fake.seen[0]?.body, { from: "the-caller", target: "other", project: "nub", command: { action: "rename", title: "Clean title" } })

    // snooze with --for + --prompt, and --off
    fake.seen.length = 0
    assert.equal((await run(["snooze", "other", "--for", "2h", "--prompt", "Ping"], { env: worker(fake) })).code, 0)
    const snoozeCmd = fake.seen[0]?.body.command as Record<string, any>
    assert.equal(snoozeCmd.action, "snooze")
    assert.equal(snoozeCmd.prompt, "Ping")
    assert.ok(Date.parse(snoozeCmd.until) > Date.now() + 7_000_000)

    fake.seen.length = 0
    assert.equal((await run(["snooze", "other", "--off"], { env: worker(fake) })).code, 0)
    assert.deepEqual(fake.seen[0]?.body, { from: "the-caller", target: "other", command: { action: "snooze", until: null, prompt: null } })

    // answer & dismiss & step
    fake.seen.length = 0
    assert.equal((await run(["answer", "other", "--question", "store", "--option", "SQLite", "--danger"], { env: worker(fake) })).code, 0)
    assert.deepEqual(fake.seen[0]?.body, {
      from: "the-caller", target: "other",
      command: { action: "answer", answers: [{ questionId: "store", chosen: ["SQLite"] }], allowDanger: true },
    })

    fake.seen.length = 0
    assert.equal((await run(["answer", "other", "--step", "step_1", "--undone"], { env: worker(fake) })).code, 0)
    assert.deepEqual(fake.seen[0]?.body, {
      from: "the-caller", target: "other",
      command: { action: "step", id: "step_1", done: false },
    })

    // manage permission & stop-op & approve
    fake.seen.length = 0
    assert.equal((await run(["manage", "permission", "other", "auto"], { env: worker(fake) })).code, 0)
    assert.deepEqual(fake.seen[0]?.body, {
      from: "the-caller", target: "other",
      command: { action: "permission", mode: "auto" },
    })

    fake.seen.length = 0
    assert.equal((await run(["manage", "stop-op", "other", "cmw_1"], { env: worker(fake) })).code, 0)
    assert.deepEqual(fake.seen[0]?.body, {
      from: "the-caller", target: "other",
      command: { action: "stop_op", id: "cmw_1" },
    })

    fake.seen.length = 0
    assert.equal((await run(["manage", "approve", "other", "int_1", "--decision", "allow"], { env: worker(fake) })).code, 0)
    assert.deepEqual(fake.seen[0]?.body, {
      from: "the-caller", target: "other",
      command: { action: "approve", interactionId: "int_1", decisionId: "allow" },
    })
  } finally {
    fake.close()
  }
})

test("`share` asks the server: the path as given, the lifetime as granted, and a second word only for `revoke`", async () => {
  const fake = await fakeFrizz()
  const procedures = () => fake.seen.map((s) => (s.url.split("/rpc/")[1] ?? "").split("?")[0])
  try {
    const listed = await run(["share", "list"], { env: worker(fake) })
    assert.equal(listed.code, 0, listed.stderr)

    // The path goes as given, a trailing space included, and the lifetime reads back without rounding.
    const minted = await run(["share", "report ", "--for", "90m"], { env: worker(fake) })
    assert.equal(minted.code, 0, minted.stderr)
    const mint = fake.seen.at(-1)!
    assert.match(mint.body.path, /report $/)
    assert.equal(mint.body.ttlMs, 90 * 60_000)
    assert.equal(mint.body.slug, "the-caller")
    assert.match(minted.stdout, / for 90m \(until \d{4}-\d\d-\d\d \d\d:\d\d\)/)
    assert.ok(minted.stdout.includes(`https://board.example/s/${"x".repeat(43)}`))

    const revoked = await run(["share", "revoke", "shr_000000000001"], { env: worker(fake) })
    assert.equal(revoked.code, 0, revoked.stderr)
    assert.equal(fake.seen.at(-1)!.body.id, "shr_000000000001")

    // A second word is `revoke`'s alone: `share report draft` must not quietly share `report`.
    const extra = await run(["share", "report", "draft"], { env: worker(fake) })
    assert.notEqual(extra.code, 0)
    assert.deepEqual(procedures(), ["listShares", "shareFile", "revokeShare"])
  } finally {
    fake.close()
  }
})
