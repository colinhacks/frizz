import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { mountRouter } from "@frizz/rpc/server"
import { serve as serveHttp } from "@hono/node-server"
import { Hono } from "hono"
import { codexScratchpadHookConfig } from "./dispatch.ts"
import { createLimitWallBook } from "./scheduler.ts"
import type { BoardSnapshot, DispatchInput } from "@frizz/shared"
import type { AuditRecord } from "./audit.ts"
import type { BoardManager } from "./board.ts"
import { Bus, Emitter } from "./bus.ts"
import type { AppContext } from "./context.ts"
import type { Project } from "./project.ts"
import { registerProject } from "./project-registry.ts"
import { createRouter } from "./router.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import type { Tailer } from "./tailer.ts"

// `frizzctl spawn-thread --project` (2026-10-28). The call lands on the spawner's own project, which
// verifies the spawner, finds the named project and writes the footer naming the way back; the thread is
// then dispatched by THAT project's router, through the spawner it binds on its context
// (AppContext.threadSpawner) and the server lists per open project (activeTenants). Two real routers over
// two real storages, wired the way index.ts wires them; only each project's dispatcher is a recorder.

const NUB = "0b1f3a52-58c4-4c6e-9d0e-7f8a2b3c4d5e"
const FRIZZ = "5d6e7f80-1a2b-4c3d-8e9f-0a1b2c3d4e5f"
const ZOD = "9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d"

/** A sandbox home the router will actually read — see router.cross-project-steer.test.ts. */
function homeSandbox(t: { after: (fn: () => void) => void }): string {
  const home = mkdtempSync(join(tmpdir(), "frizz-cross-spawn-"))
  const previous = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
  t.after(() => {
    process.env.HOME = previous.HOME
    process.env.USERPROFILE = previous.USERPROFILE
    rmSync(home, { recursive: true, force: true })
  })
  return home
}

function row(slug: string): SessionRow {
  return {
    slug, session_id: `sid-${slug}`, thread_name: `frizz-${slug}`, spawned_at: "2026-10-28T00:00:00.000Z",
    last_read_at: null, unread: 0, exited: 1, archived: 0, rested_at: null, title_auto: 0, title: slug,
    state: "open", meta: null, seen_at: null, transcript_id: null, permission_mode: null,
  }
}

const idleTailer = {
  get: () => ({ turn: "idle" }), foreignIds: () => [], subAgent: () => undefined,
  forget: () => {}, start: () => {}, stop: () => {}, tick: () => {},
} as unknown as Tailer

/** One project's router over its own storage, with a dispatcher and an audit log that record what they get. */
function tenant(home: string, id: string, name: string) {
  const dir = join(home, "code", name)
  mkdirSync(dir, { recursive: true })
  registerProject({ dir, id }, home)
  const project: Project = { dir, id, name, label: name, stateDir: dir, cwdSlug: name }
  const storage = createStorage(join(dir, "ui.db"), id)
  const snapshot = { threads: [] } as unknown as BoardSnapshot
  const board = { refresh: () => snapshot, snapshot: async () => snapshot } as unknown as BoardManager
  const dispatched: Array<{ input: DispatchInput; backend: unknown; permissionMode: unknown }> = []
  // What Settings holds for new threads on this machine: the shipped default until a test says otherwise.
  const settings = { permissionMode: "auto", childThreads: true }
  const audited: AuditRecord[] = []
  const tenants: Array<ReturnType<NonNullable<AppContext["activeTenants"]>>[number]> = []
  const ctx = {
    project, storage, board, tailer: idleTailer,
    transcriptChange: new Emitter<string[]>(),
    bus: new Bus(),
    dispatcher: {
      dispatch: async (input: DispatchInput, opts: { backend?: unknown; permissionMode?: unknown }) => {
        dispatched.push({ input, backend: opts.backend, permissionMode: opts.permissionMode })
        return { slug: `new-in-${name}`, sessionId: `sid-new-in-${name}` }
      },
    },
    audit: { append: (record: AuditRecord) => void audited.push(record) },
    activeTenants: () => tenants,
    getSettings: () => settings,
  } as unknown as AppContext
  const router = createRouter(ctx)
  const thread = (slug: string, title?: string, runs: Partial<Pick<SessionRow, "permission_mode" | "permission_pending" | "backend">> = {}) => {
    storage.upsertSession({ ...row(slug), ...runs })
    if (title) storage.setTitle(slug, title)
  }
  return { project, storage, ctx, router, dispatched, audited, tenants, thread, settings }
}

/** Open every tenant in every other's view, the way the server's tenant map lists them. */
function serve(...all: Array<ReturnType<typeof tenant>>) {
  for (const t of all) {
    t.tenants.push(...all.map((o) => ({ project: o.project, board: o.ctx.board, storage: o.storage, threadInbox: o.ctx.threadInbox, threadSpawner: o.ctx.threadSpawner })))
  }
  return () => { for (const t of all) t.storage.close() }
}

const ask = { model: "opus", effort: "high" as const, prompt: "Bump the SDK pin to 0.3.312.", title: "Bump the SDK" }

test("worker CLI and both native hooks consult the destination before any dispatch; manual dispatch is exempt", async (t) => {
  const home = homeSandbox(t)
  const sender = tenant(home, FRIZZ, "sender")
  const other = tenant(home, NUB, "other")
  t.after(serve(sender, other))
  sender.thread("parent", undefined, { backend: "claude" })
  sender.thread("codex")
  sender.storage.setBackend("codex", "codex")
  const walls = createLimitWallBook()
  const resetAt = new Date(Date.now() + 3600_000).toISOString()
  walls.report(NUB, [{ backend: "claude", slug: "peer", fault: { window: "model", model: "Opus", at: new Date().toISOString(), resetAt } }])
  let blocked = true
  other.ctx.spawnQuota = {
    walls,
    read: async (backend) => backend === "codex"
      ? { status: "ok", windows: [], codexRecovery: { observedAt: Date.now(), blocked } }
      : { status: "ok", readAt: Date.now(), windows: [{ key: "weekly-opus", label: "Opus", usedPercent: blocked ? 100 : 10 }] },
  }
  await assert.rejects(sender.router.spawnThread.handler({ input: { ...ask, from: "parent", project: "other" } }), /Claude opus quota exhausted/)
  assert.equal(other.dispatched.length, 0)
  sender.ctx.spawnQuota = other.ctx.spawnQuota
  const app = new Hono()
  mountRouter(app, `/_frizz/${FRIZZ}/rpc`, sender.router)
  const http = serveHttp({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 })
  t.after(() => { http.close() })
  await once(http, "listening")
  const address = http.address()
  assert.ok(address && typeof address !== "string")
  const serverLock = join(home, "server.lock")
  writeFileSync(serverLock, JSON.stringify({ port: address.port }))
  const plugin = fileURLToPath(new URL("../../../cc-worker/", import.meta.url))
  const target = { serverLock, projectId: FRIZZ, stateDir: sender.project.stateDir, slug: "codex" }
  const config = codexScratchpadHookConfig(join(plugin, "hooks/scratchpad.mjs"), "session", target) as any
  const pre = config.hooks.PreToolUse.find((entry: { matcher: string }) => new RegExp(entry.matcher).test("collaborationspawn_agent"))
  const arg = pre.hooks[0].command.split(" ").at(-1)
  async function run(args: string[], input?: object, codex = false) {
    const child = spawn(process.execPath, args, {
      env: { PATH: process.env.PATH, HOME: home, ...(!codex ? { FRIZZ_THREAD: "parent", FRIZZ_SERVER_LOCK: serverLock, FRIZZ_PROJECT_ID: FRIZZ } : {}) },
    })
    let stdout = "", stderr = ""
    child.stdout.on("data", (data) => { stdout += data })
    child.stderr.on("data", (data) => { stderr += data })
    child.stdin.end(input && JSON.stringify(input))
    const [code] = await once(child, "close")
    return { code, stdout, stderr }
  }
  const cli = (command: string) => run([join(plugin, "bin/frizzctl.mjs"), command, "--model", "opus", "--effort", "high", "--prompt", "test"])
  for (const command of ["spawn-child", "spawn-thread"]) {
    const result = await cli(command)
    assert.equal(result.code, 2, JSON.stringify(result))
    assert.ok(result.stdout.includes(resetAt), result.stdout)
  }
  async function hook(codex: boolean, model: string) {
    const args = [join(plugin, "hooks/agent-dispatch.mjs"), ...(codex ? [arg] : [])]
    const res = await run(args, { tool_input: { model, prompt: "test", run_in_background: true } }, codex)
    assert.equal(res.code, 0, res.stderr)
    return JSON.parse(res.stdout).hookSpecificOutput
  }
  const denied = await hook(false, "opus")
  assert.equal(denied.permissionDecision, "deny")
  assert.ok(denied.permissionDecisionReason.includes(resetAt))
  assert.equal((await hook(false, "sonnet")).permissionDecision, "allow")
  assert.equal((await hook(true, "gpt-example")).permissionDecision, "deny")
  assert.equal(sender.dispatched.length, 0)
  await sender.router.dispatch.handler({ input: ask })
  assert.equal(sender.dispatched.length, 1)
  const settings = sender.ctx.getSettings
  sender.ctx.getSettings = () => ({ ...settings(), launchPrefix: { claude: "custom-launcher" } })
  assert.equal((await hook(false, "opus")).permissionDecision, "allow", "a wrapper can supply its own account")
  sender.ctx.getSettings = settings
  blocked = false
  assert.equal(await hook(true, "gpt-example"), undefined)
  assert.equal((await hook(false, "opus")).permissionDecision, "allow")
  assert.equal((await cli("spawn-child")).code, 0)
  assert.equal((await cli("spawn-thread")).code, 0)
  assert.equal(sender.dispatched.length, 3)
})

test("a spawn naming another project is dispatched by THAT project's router, with a footer that steers back across", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  t.after(serve(frizz, nub))
  frizz.thread("audit-the-relay", "Audit the relay")

  const made = await frizz.router.spawnThread.handler({ input: { ...ask, backend: "claude", from: "audit-the-relay", project: "nub" } })

  assert.deepEqual(made, { slug: "new-in-nub", sessionId: "sid-new-in-nub", project: "nub" })
  assert.equal(frizz.dispatched.length, 0, "nothing starts on the spawner's own board")
  assert.equal(nub.dispatched.length, 1)
  const [{ input, backend, permissionMode }] = nub.dispatched
  assert.equal(backend, "claude")
  assert.equal(permissionMode, "auto", "a spawner with no recorded mode binds nothing: the Settings default")
  assert.deepEqual({ ...input, prompt: undefined }, { model: "opus", effort: "high", title: "Bump the SDK", backend: "claude", prompt: undefined })
  assert.equal(
    input.prompt,
    "Bump the SDK pin to 0.3.312.\n\n---\nSpawned by the Frizz thread `audit-the-relay`, on the `frizz` project's board. If this prompt " +
    "asks for results back, or you find something that thread must know, send it there with " +
    "`frizzctl steer audit-the-relay --project frizz --message-file <file|->`.",
  )

  // Each project's log says its own half: the request where it was made, the dispatch where it landed.
  const request = frizz.audited.find((r) => r.action === "spawnThread")
  assert.equal(request?.outcome, "ok")
  assert.equal(request?.thread, "audit-the-relay")
  assert.equal(request?.detail?.toProject, "nub")
  assert.equal(request?.detail?.spawnedIn, "nub")
  assert.equal(frizz.audited.some((r) => r.action === "dispatch"), false)
  const landed = nub.audited.find((r) => r.action === "dispatch")
  assert.equal(landed?.thread, "new-in-nub")
  assert.equal(landed?.project.id, NUB)
  assert.deepEqual(landed?.detail?.spawnedBy, { thread: "audit-the-relay", project: "frizz" })
})

test("a project named by registry id is the same project, and naming your own is an ordinary spawn here", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  t.after(serve(frizz, nub))
  frizz.thread("sender")

  const byId = await frizz.router.spawnThread.handler({ input: { ...ask, from: "sender", project: NUB } })
  assert.equal(byId.project, "nub")
  assert.equal(nub.dispatched.length, 1)

  const own = await frizz.router.spawnThread.handler({ input: { ...ask, from: "sender", project: "frizz" } })
  assert.deepEqual(own, { slug: "new-in-frizz", sessionId: "sid-new-in-frizz" }, "no project in the receipt: the thread is beside the spawner")
  assert.equal(frizz.dispatched.length, 1)
  assert.match(frizz.dispatched[0].input.prompt, /Spawned by the Frizz thread `sender`\. .*`frizzctl steer sender --message-file <file\|->`\.$/s,
    "a same-project footer names no project")

  // And so is naming none at all, which is what `frizzctl spawn-thread` sends without `--project`.
  const bare = await frizz.router.spawnThread.handler({ input: { ...ask, from: "sender" } })
  assert.deepEqual(bare, { slug: "new-in-frizz", sessionId: "sid-new-in-frizz" })
  assert.equal(frizz.dispatched.length, 2)
  assert.equal(frizz.dispatched[1].input.prompt, frizz.dispatched[0].input.prompt)
  const landed = frizz.audited.filter((r) => r.action === "dispatch").at(-1)
  assert.deepEqual(landed?.detail?.spawnedBy, { thread: "sender" }, "the board's own log names who asked")
})

// `frizzctl` is pre-approved in every permission mode, so a spawn is one command a worker runs unasked.
// Until 2026-11-10 the new thread took the Settings default whatever its spawner ran as: on a machine
// set to Bypass, a thread narrowed to `default` started a Bypass thread on a prompt it wrote itself.
test("a spawned thread starts no looser than the thread that asked for it, on its own harness", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  t.after(serve(frizz, nub))
  frizz.thread("narrowed", undefined, { permission_mode: "default" })
  frizz.thread("classified", undefined, { permission_mode: "auto" })
  frizz.thread("raised", undefined, { permission_mode: "bypassPermissions" })
  frizz.thread("narrowing", undefined, { permission_mode: "bypassPermissions", permission_pending: "acceptEdits" })
  const spawn = async (from: string, over: { backend?: "claude" | "codex"; project?: string } = {}, on = frizz) => {
    await frizz.router.spawnThread.handler({ input: { ...ask, from, ...over } })
    return on.dispatched.at(-1)!.permissionMode
  }

  // A machine whose Settings default is Bypass: the spawner's own mode is the tighter one.
  frizz.settings.permissionMode = "bypassPermissions"
  nub.settings.permissionMode = "bypassPermissions"
  assert.equal(await spawn("narrowed"), "default")
  assert.equal(await spawn("classified"), "auto")
  assert.equal(await spawn("raised"), "bypassPermissions")
  assert.equal(await spawn("narrowing"), "acceptEdits", "a change the operator made mid-turn already binds")
  assert.equal(await spawn("narrowed", { project: "nub" }, nub), "default", "and it binds on another project's board too")
  const landed = nub.audited.find((r) => r.action === "dispatch")
  assert.equal(landed?.detail?.permissionMode, "default", "the log says what the thread was started as")

  // The shipped default: a thread raised by hand does not pass that on.
  frizz.settings.permissionMode = "auto"
  assert.equal(await spawn("raised"), "auto")
  assert.equal(await spawn("narrowed"), "default")

  // The other harness takes its own dispatch default, as a child thread does: the modes do not map
  // across, and a Codex mode below Bypass is a sandbox that cannot reach `frizzctl`.
  assert.equal(await spawn("narrowed", { backend: "codex" }), "bypassPermissions")
})

test("a registered project nobody has opened yet is opened for the spawn, as a request to it would be", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const zod = tenant(home, ZOD, "zod")
  t.after(serve(frizz))
  t.after(() => zod.storage.close())
  frizz.thread("sender")
  const asked: string[] = []
  frizz.ctx.openProject = async (id) => {
    asked.push(id)
    frizz.tenants.push({ project: zod.project, board: zod.ctx.board, storage: zod.storage, threadInbox: zod.ctx.threadInbox, threadSpawner: zod.ctx.threadSpawner })
    return true
  }

  const made = await frizz.router.spawnThread.handler({ input: { ...ask, from: "sender", project: "zod" } })
  assert.deepEqual(asked, [ZOD])
  assert.equal(made.project, "zod")
  assert.equal(zod.dispatched.length, 1)

  // Open now, so a second spawn does not ask again; and one that will not open is still refused.
  await frizz.router.spawnThread.handler({ input: { ...ask, from: "sender", project: "zod" } })
  assert.deepEqual(asked, [ZOD])
  const nub = tenant(home, NUB, "nub")
  t.after(() => nub.storage.close())
  frizz.ctx.openProject = async () => false
  await assert.rejects(
    frizz.router.spawnThread.handler({ input: { ...ask, from: "sender", project: "nub" } }),
    /project `nub` is registered but not open in this Frizz/,
  )
  assert.equal(nub.dispatched.length, 0)
})

test("refusals name the fix and start nothing: an unknown caller, an unknown project, a closed one, one not ready", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  const zod = tenant(home, ZOD, "zod")
  // zod is registered but NOT open in this process: only frizz and nub are served.
  t.after(serve(frizz, nub))
  t.after(() => zod.storage.close())
  frizz.thread("sender")

  await assert.rejects(
    frizz.router.spawnThread.handler({ input: { ...ask, from: "not-a-thread", project: "nub" } }),
    /the calling thread not-a-thread is not registered in this project/,
  )
  await assert.rejects(
    frizz.router.spawnThread.handler({ input: { ...ask, from: "sender", project: "nope" } }),
    /no project `nope` on this machine.*the projects are .*`nub`/,
  )
  await assert.rejects(
    frizz.router.spawnThread.handler({ input: { ...ask, from: "sender", project: "zod" } }),
    /project `zod` is registered but not open in this Frizz.*so no thread can be started there from here/,
  )
  // Open, but its router has not bound a spawner yet (a tenant mid-activation).
  frizz.tenants.splice(frizz.tenants.findIndex((open) => open.project.id === NUB), 1, { project: nub.project, board: nub.ctx.board, storage: nub.storage })
  await assert.rejects(
    frizz.router.spawnThread.handler({ input: { ...ask, from: "sender", project: "nub" } }),
    /project `nub` is open in Frizz but not taking new threads yet; retry in a moment/,
  )

  assert.equal(frizz.dispatched.length + nub.dispatched.length + zod.dispatched.length, 0, "a refused spawn starts no thread")
  assert.deepEqual(frizz.audited.map((r) => [r.action, r.outcome]), Array(4).fill(["spawnThread", "refused"]))
})

test("a Claude thread can spawn an Antigravity Gemini thread with normalized model, bypass permissions, and catalogue validation", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  t.after(serve(frizz, nub))
  frizz.thread("opus-caller", "Opus caller", { backend: "claude", permission_mode: "default" })

  let catalogue = {
    available: true,
    version: "1.5.16",
    tier: "Google AI Pro",
    defaultModel: "gemini-4-neon",
    models: [
      { id: "gemini-4-neon", name: "Gemini 4 Neon", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high" },
      { id: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)", efforts: [] as string[] },
    ],
  }
  ;(frizz.ctx as { antigravityBridge?: unknown }).antigravityBridge = { models: async () => catalogue }

  // Unprefixed model id normalizes to `antigravity:<id>`, and starts in Bypass (Antigravity's dispatch floor)
  // even when the Claude spawner is narrowed to `default`.
  await frizz.router.spawnThread.handler({
    input: { prompt: "Audit with Gemini", backend: "antigravity", model: "gemini-4-neon", effort: "xhigh", from: "opus-caller" },
  })
  assert.equal(frizz.dispatched.length, 1)
  assert.equal(frizz.dispatched[0]!.backend, "antigravity")
  assert.equal(frizz.dispatched[0]!.input.model, "antigravity:gemini-4-neon")
  assert.equal(frizz.dispatched[0]!.input.effort, "xhigh")
  assert.equal(frizz.dispatched[0]!.permissionMode, "bypassPermissions")

  // Cross-project spawn with `antigravity:` prefix and omitted `backend` + omitted `effort` (orchestrator).
  const cross = await frizz.router.spawnThread.handler({
    input: { prompt: "Run orchestrator on nub", model: "antigravity:gemini-pro-orchestrator-neon", from: "opus-caller", project: "nub" },
  })
  assert.equal(cross.project, "nub")
  assert.equal(nub.dispatched.length, 1)
  assert.equal(nub.dispatched[0]!.backend, "antigravity")
  assert.equal(nub.dispatched[0]!.input.model, "antigravity:gemini-pro-orchestrator-neon")
  assert.equal(nub.dispatched[0]!.permissionMode, "bypassPermissions")

  // Contradictory backend/model, unknown model, unsupported effort (`max`), and missing `agy` are all refused cleanly.
  await assert.rejects(
    frizz.router.spawnThread.handler({ input: { prompt: "x", backend: "claude", model: "antigravity:gemini-4-neon", effort: "high", from: "opus-caller" } }),
    /is a `antigravity` model slug and cannot be used with backend `claude`/,
  )
  await assert.rejects(
    frizz.router.spawnThread.handler({ input: { prompt: "x", backend: "antigravity", model: "gemini-2.5-pro", effort: "high", from: "opus-caller" } }),
    /Antigravity does not offer model `gemini-2\.5-pro`.*`gemini-4-neon` \(low\/medium\/high\/xhigh\)/,
  )
  await assert.rejects(
    frizz.router.spawnThread.handler({ input: { prompt: "x", backend: "antigravity", model: "gemini-4-neon", effort: "max", from: "opus-caller" } }),
    /Antigravity model `gemini-4-neon` does not accept effort `max`\. Supported efforts: low, medium, high, xhigh \(default: high\)/,
  )
  catalogue = { available: false, version: "", tier: "", defaultModel: "", models: [], error: "Antigravity is not installed: `agy` is not on PATH." } as typeof catalogue
  await assert.rejects(
    frizz.router.spawnThread.handler({ input: { prompt: "x", backend: "antigravity", model: "gemini-4-neon", from: "opus-caller" } }),
    /Antigravity is not installed/,
  )
})

test("a Claude thread can spawn ACP and OpenCode threads with prefix inference, normalization, and live validation", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  t.after(serve(frizz, nub))
  frizz.thread("opus-caller", "Opus caller", { backend: "claude", permission_mode: "default" })

  // Register a real executable (`process.execPath`) as a custom ACP agent so resolveAcpAgent finds it.
  ;(frizz.settings as Record<string, unknown>).acpAgents = [
    { id: "custom-acp", label: "Custom ACP", command: process.execPath, args: [] },
    { id: "missing-acp", label: "Missing ACP", command: "definitely-not-an-installed-acp-cli-xyz", args: [] },
  ]
  ;(frizz.ctx as { acpBridge?: unknown }).acpBridge = {
    agentModels: async (agentId: string) => ({
      agentId,
      current: "alpha",
      models: [{ id: "alpha", name: "Alpha" }, { id: "beta", name: "Beta" }],
      probedAt: "2026-11-24T10:00:00.000Z",
    }),
  }
  ;(frizz.ctx as { opencodeBridge?: unknown }).opencodeBridge = {
    models: async () => ({
      available: true,
      version: "2.1.0",
      defaultModel: "opencode:anthropic/claude-opus-4",
      models: [{ providerID: "anthropic", id: "claude-opus-4", name: "Claude Opus 4", variants: ["low", "high"] }],
    }),
  }

  // ACP spawn: bare `<agent>@<model>` normalizes to `acp:<agent>@<model>`.
  await frizz.router.spawnThread.handler({
    input: { prompt: "Run custom ACP", backend: "acp", model: "custom-acp@beta", from: "opus-caller" },
  })
  assert.equal(frizz.dispatched.at(-1)!.backend, "acp")
  assert.equal(frizz.dispatched.at(-1)!.input.model, "acp:custom-acp@beta")
  assert.equal(frizz.dispatched.at(-1)!.permissionMode, "auto")

  // Cross-project ACP spawn with `acp:` prefix and omitted `backend`.
  const crossAcp = await frizz.router.spawnThread.handler({
    input: { prompt: "Run on nub", model: "acp:custom-acp", from: "opus-caller", project: "nub" },
  })
  assert.equal(crossAcp.project, "nub")
  assert.equal(nub.dispatched.at(-1)!.backend, "acp")
  assert.equal(nub.dispatched.at(-1)!.input.model, "acp:custom-acp")

  // ACP validation: unknown agent, uninstalled agent, unknown model advertised by the agent, and bare `acp:`.
  await assert.rejects(
    frizz.router.spawnThread.handler({ input: { prompt: "x", backend: "acp", model: "no-such-agent", from: "opus-caller" } }),
    /unknown ACP agent `no-such-agent`/,
  )
  await assert.rejects(
    frizz.router.spawnThread.handler({ input: { prompt: "x", backend: "acp", model: "missing-acp", from: "opus-caller" } }),
    /ACP agent "Missing ACP" is not installed/,
  )
  await assert.rejects(
    frizz.router.spawnThread.handler({ input: { prompt: "x", backend: "acp", model: "custom-acp@gamma", from: "opus-caller" } }),
    /ACP agent `custom-acp` does not advertise model `gamma`\. Available models: `alpha`, `beta`/,
  )
  await assert.rejects(
    frizz.router.spawnThread.handler({ input: { prompt: "x", backend: "acp", model: "acp:", from: "opus-caller" } }),
    /an ACP spawn needs an agent id/,
  )

  // OpenCode spawn: bare `<provider>/<id>` + `effort` folds into `opencode:<provider>/<id>#<variant>`.
  await frizz.router.spawnThread.handler({
    input: { prompt: "Run OpenCode", backend: "opencode", model: "anthropic/claude-opus-4", effort: "high", from: "opus-caller" },
  })
  assert.equal(frizz.dispatched.at(-1)!.backend, "opencode")
  assert.equal(frizz.dispatched.at(-1)!.input.model, "opencode:anthropic/claude-opus-4#high")

  // OpenCode validation: malformed model id, unknown model, unsupported variant.
  await assert.rejects(
    frizz.router.spawnThread.handler({ input: { prompt: "x", backend: "opencode", model: "bare-model", from: "opus-caller" } }),
    /must be `<provider>\/<id>`/,
  )
  await assert.rejects(
    frizz.router.spawnThread.handler({ input: { prompt: "x", backend: "opencode", model: "openai/nope", from: "opus-caller" } }),
    /OpenCode does not offer model `openai\/nope`/,
  )
  await assert.rejects(
    frizz.router.spawnThread.handler({ input: { prompt: "x", backend: "opencode", model: "anthropic/claude-opus-4#max", from: "opus-caller" } }),
    /does not accept variant `max`\. Supported variants: low, high/,
  )
})

test("spawnThread and dispatch with pin: true pin the new thread atomically (same project and cross-project)", async (t) => {
  const home = homeSandbox(t)
  const frizz = tenant(home, FRIZZ, "frizz")
  const nub = tenant(home, NUB, "nub")
  t.after(serve(frizz, nub))
  frizz.thread("sender")
  // Pre-seed the rows that the mock dispatchers return so `setPinnedAt` writes into real SQLite rows.
  frizz.thread("new-in-frizz")
  nub.thread("new-in-nub")

  // Omitting `pin` leaves the spawned thread unpinned.
  await frizz.router.spawnThread.handler({ input: { ...ask, from: "sender" } })
  assert.equal(frizz.storage.getSession("new-in-frizz")?.pinned_at, null)

  // Same-project `spawnThread({ pin: true })` pins immediately without leaking `pin` into dispatcher input.
  await frizz.router.spawnThread.handler({ input: { ...ask, from: "sender", pin: true } })
  assert.equal(typeof frizz.storage.getSession("new-in-frizz")?.pinned_at, "string")
  assert.equal("pin" in frizz.dispatched.at(-1)!.input, false)

  // Cross-project `spawnThread({ project: "nub", pin: true })` pins on the target project's board.
  await frizz.router.spawnThread.handler({ input: { ...ask, from: "sender", project: "nub", pin: true } })
  assert.equal(typeof nub.storage.getSession("new-in-nub")?.pinned_at, "string")
  assert.equal("pin" in nub.dispatched.at(-1)!.input, false)

  // Terminal `dispatch({ pin: true })` pins on the local board too.
  frizz.storage.setPinnedAt("new-in-frizz", null)
  await frizz.router.dispatch.handler({ input: { ...ask, pin: true } })
  assert.equal(typeof frizz.storage.getSession("new-in-frizz")?.pinned_at, "string")
  assert.equal("pin" in frizz.dispatched.at(-1)!.input, false)
})
