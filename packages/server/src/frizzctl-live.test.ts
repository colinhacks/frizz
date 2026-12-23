import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { serve as serveHttp } from "@hono/node-server"
import { Hono } from "hono"
import { mountRouter } from "@frizz/rpc/server"
import type { DispatchInput, Settings, ThreadReading } from "@frizz/shared"
import { createBoard } from "./board.ts"
import { Bus, Emitter } from "./bus.ts"
import type { AppContext } from "./context.ts"
import { composePrompt, type DispatchOptions } from "./dispatch.ts"
import type { Project } from "./project.ts"
import { registerProject } from "./project-registry.ts"
import { createRouter } from "./router.ts"
import { createStorage } from "./storage.ts"
import { createTailer } from "./tailer.ts"

// WHAT `frizzctl` PRINTS FROM WHAT THE SERVER REALLY SENDS (2026-12-22). Two readouts were wrong while every
// suite was green, each because the two halves were only ever tested against a stand-in for the other:
// `frizzctl projects` printed fields the server has never sent, and its fake server answered with the same
// made-up fields; `frizzctl thread` quoted the prompt one agent gave another as the human's last message.
// Here the REAL command runs over HTTP into the REAL router, board, tailer and storage. Only the worker is
// simulated: a dispatch writes the transcript Claude Code would, with the prompt the dispatcher composes.

const APP = "0b1f3a52-58c4-4c6e-9d0e-7f8a2b3c4d5e"
const OTHER = "5d6e7f80-1a2b-4c3d-8e9f-0a1b2c3d4e5f"
const GONE = "9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d"
const FRIZZCTL = join(fileURLToPath(new URL("../../../cc-worker/bin", import.meta.url)), "frizzctl.mjs")

const T0 = Date.now() - 60 * 60_000
const at = (minute: number) => new Date(T0 + minute * 60_000).toISOString()

/** A sandbox `$HOME`: the project registry and Claude's transcripts are both read under it. */
function homeSandbox(t: { after: (fn: () => void) => void }): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "frizzctl-live-")))
  const previous = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }
  process.env.HOME = home
  process.env.USERPROFILE = home
  delete process.env.CLAUDE_CONFIG_DIR
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(home, { recursive: true, force: true })
  })
  return home
}

/** One project as index.ts wires it, with a dispatcher that writes the new thread's transcript. */
function tenant(home: string, id: string, name: string) {
  const dir = join(home, "code", name)
  mkdirSync(join(dir, ".frizz"), { recursive: true })
  registerProject({ dir, id }, home)
  const project: Project = { dir, id, name, label: name, stateDir: dir, cwdSlug: `-code-${name}` }
  const logDir = join(home, ".claude", "projects", project.cwdSlug)
  mkdirSync(logDir, { recursive: true })
  const storage = createStorage(join(dir, "ui.db"), id)
  const bus = new Bus()
  const tailer = createTailer({ project, storage, bus, onChange: () => {}, sessionLogDir: logDir, brokerDaemonAlive: () => true, shellAlive: () => true })
  const board = createBoard(project, storage, bus, tailer, "live", { claudeBrokerDaemonAlive: () => true, subscribe: (async () => ({ unsubscribe: async () => {} })) as never })
  const pathOf = (sessionId: string) => join(logDir, `${sessionId}.jsonl`)
  const write = (sessionId: string, record: object) => writeFileSync(pathOf(sessionId), `${JSON.stringify(record)}\n`, { flag: "a" })
  const user = (sessionId: string, minute: number, text: string) =>
    write(sessionId, { type: "user", uuid: randomUUID(), timestamp: at(minute), message: { role: "user", content: text } })
  const say = (sessionId: string, minute: number, text: string) =>
    write(sessionId, { type: "assistant", uuid: randomUUID(), timestamp: at(minute), message: { id: randomUUID(), role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text }] } })
  const thread = (slug: string, sessionId: string) => {
    storage.upsertSession({
      slug, session_id: sessionId, thread_name: `frizz-${slug}`, spawned_at: at(0), last_read_at: null, unread: 0, exited: 0,
      archived: 0, rested_at: null, title_auto: 0, title: slug, state: "open", meta: null, seen_at: null, transcript_id: null,
      permission_mode: "bypassPermissions",
    })
    storage.setBackend(slug, "claude")
    storage.setClaudeRuntime(slug, "broker")
  }
  let started = 0
  const dispatcher = {
    dispatch: async (input: DispatchInput, opts?: DispatchOptions) => {
      const slug = `started-${++started}`
      const sessionId = randomUUID()
      // A fork's session opens as a copy of the original's, with its own prompt after it.
      if (opts?.fork) writeFileSync(pathOf(sessionId), readFileSync(pathOf(opts.fork.fromSessionId), "utf8"))
      thread(slug, sessionId)
      if (opts?.parentSlug) storage.setParentSlug(slug, opts.parentSlug)
      user(sessionId, 10, composePrompt(sessionId, input.prompt, "claude", dir, opts?.fork?.orientation))
      say(sessionId, 11, "**Fixed** — done.\n\n```done\n- **Fixed** it.\n```")
      return { slug, sessionId }
    },
  }
  const tenants: Array<ReturnType<NonNullable<AppContext["activeTenants"]>>[number]> = []
  const ctx = {
    project, storage, board, tailer, bus, dispatcher,
    interactions: storage.interactions,
    transcriptChange: new Emitter<string[]>(),
    endWithContext: () => {},
    getSettings: () => ({ permissionMode: "bypassPermissions", childThreads: true }) as unknown as Settings,
    scheduler: { kick: () => {} },
    audit: { append: () => {} },
    activeTenants: () => tenants,
  } as unknown as AppContext
  const router = createRouter(ctx)
  /** Fold everything written so far, and rebuild the board on it. */
  const settle = async () => {
    for (let i = 0; i < 200 && storage.allSessions().some((r) => !tailer.get(r.slug)); i++) tailer.tick()
    tailer.tick()
    return await board.rebuild()
  }
  return { id, project, storage, ctx, router, board, tailer, tenants, thread, user, say, settle }
}
type Tenant = ReturnType<typeof tenant>

/** Every tenant in every other's view behind one HTTP server, and one `frizzctl` run as a thread of `on`. */
async function serve(t: { after: (fn: () => void | Promise<void>) => void }, all: Tenant[]) {
  const app = new Hono()
  for (const a of all) {
    a.tenants.push(...all.map((o) => ({
      project: o.project, board: o.ctx.board, storage: o.storage, threadSpawner: o.ctx.threadSpawner,
      threadReader: o.ctx.threadReader, threadController: o.ctx.threadController,
    })))
    mountRouter(app, `/_frizz/${a.id}/rpc`, a.router)
  }
  const http = serveHttp({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 })
  await once(http, "listening")
  const address = http.address()
  assert.ok(address && typeof address !== "string")
  const root = mkdtempSync(join(tmpdir(), "frizzctl-live-root-"))
  writeFileSync(join(root, "server.lock"), JSON.stringify({ port: address.port, pid: process.pid }))
  t.after(async () => {
    http.close()
    for (const a of all) {
      await a.board.stop()
      a.tailer.stop()
      a.storage.close()
    }
    rmSync(root, { recursive: true, force: true })
  })
  return async (on: Tenant, caller: string, ...argv: string[]): Promise<string> => {
    const stateDir = join(root, "projects", on.id)
    mkdirSync(stateDir, { recursive: true })
    const child = spawn(process.execPath, [FRIZZCTL, ...argv], {
      cwd: root,
      env: { ...process.env, FRIZZ_THREAD: caller, FRIZZ_THREAD_SLUG: "", FRIZZ_STATE_DIR: stateDir, FRIZZ_PERM_DIR: "", FRIZZ_SERVER_LOCK: "", FRIZZ_PROJECT_ID: on.id },
      stdio: ["ignore", "pipe", "pipe"],
    })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (c) => (stdout += c))
    child.stderr.on("data", (c) => (stderr += c))
    const [code] = await once(child, "close")
    assert.equal(code, 0, `${argv.join(" ")}: ${stdout}${stderr}`)
    return stdout
  }
}

test("`frizzctl projects` prints each project's folder and the counts `frizzctl threads` gives for it", async (t) => {
  const home = homeSandbox(t)
  const app = tenant(home, APP, "widgets")
  const other = tenant(home, OTHER, "other")
  // Registered with no board open on this server, and its folder gone.
  registerProject({ dir: join(home, "code", "gone"), id: GONE }, home)
  const frizzctl = await serve(t, [app, other])
  for (const slug of ["one", "two", "three"]) {
    app.thread(slug, `sid-${slug}`)
    app.user(`sid-${slug}`, 1, "Fix the flaky upload.")
    if (slug !== "three") app.say(`sid-${slug}`, 2, "**Fixed** — done.\n\n```done\n- **Fixed** it.\n```")
  }
  await app.settle()
  await other.settle()

  const printed = await frizzctl(app, "one", "projects")
  assert.doesNotMatch(printed, /undefined|null|NaN/)
  const lines = printed.split("\n")
  const block = (slug: string) => {
    const i = lines.findIndex((l) => l.startsWith(`  ${slug}  `))
    assert.ok(i >= 0, printed)
    return { head: lines[i]!, path: lines[i + 1]!.trim() }
  }
  assert.equal(block("widgets").path, app.project.dir)
  assert.equal(block("other").path, other.project.dir)
  assert.equal(block("gone").path, join(home, "code", "gone"))
  assert.doesNotMatch(block("gone").head, /\d+ rested/, "a project with no board open here has no counts to give")

  // The two commands count one board, so they agree on it.
  const { counts } = JSON.parse(await frizzctl(app, "one", "threads", "--json"))
  assert.equal(counts.rested, 2)
  assert.equal(counts.active, 1)
  assert.match(block("widgets").head, new RegExp(`${counts.rested} rested, ${counts.active} active`))
  assert.match(block("other").head, /0 rested, 0 active/)
})

test("a prompt another thread wrote is never the human's, whichever command started the thread", async (t) => {
  const home = homeSandbox(t)
  const app = tenant(home, APP, "widgets")
  const other = tenant(home, OTHER, "other")
  const frizzctl = await serve(t, [app, other])
  app.thread("orchestrator", "sid-orchestrator")
  app.user("sid-orchestrator", 1, "Keep the board moving.")
  app.say("sid-orchestrator", 2, "On it.")
  await app.settle()

  const PROMPT = "Fix the flaky upload, and land it."
  const model = ["--model", "opus"]
  const starts: { name: string; on: Tenant; argv: string[]; project?: string }[] = [
    { name: "spawn-thread", on: app, argv: ["spawn-thread", "--prompt", PROMPT, ...model] },
    { name: "spawn-thread --project", on: other, argv: ["spawn-thread", "--prompt", PROMPT, "--project", "other", ...model], project: "widgets" },
    { name: "spawn-child", on: app, argv: ["spawn-child", "--prompt", PROMPT, ...model] },
    // The fork's transcript carries what the human typed to the ORIGINAL, which is not typing to the fork.
    { name: "manage fork", on: app, argv: ["manage", "fork", "orchestrator", "--prompt", PROMPT] },
  ]
  for (const { name, on, argv, project } of starts) {
    const before = new Set(on.storage.allSessions().map((r) => r.slug))
    await frizzctl(app, "orchestrator", ...argv)
    const row = on.storage.allSessions().find((r) => !before.has(r.slug))
    assert.ok(row, `${name} started a thread`)
    const read = async () => {
      const view = (await on.settle()).threads.find((v) => v.id === row.slug)
      const where = ["thread", row.slug, ...(on === app ? [] : ["--project", "other"])]
      return { view, reading: JSON.parse(await frizzctl(app, "orchestrator", ...where, "--json")) as ThreadReading, text: await frizzctl(app, "orchestrator", ...where) }
    }

    const { view, reading, text } = await read()
    assert.equal(reading.lastHuman, undefined, `${name}: nobody has typed to it`)
    assert.equal(view?.lastHumanAt, undefined, `${name}: nor does the board say so, which wakes a \`human\` watch`)
    assert.deepEqual(reading.openedBy, { slug: "orchestrator", ...(project ? { project } : {}), at: at(10), text: PROMPT }, name)
    assert.equal(reading.signOffs.length, 1, `${name}: its sign-offs count from the prompt it opened on`)
    assert.doesNotMatch(text, /The human last typed/, name)
    assert.ok(text.includes(`  > ${PROMPT}`), `${name}: the prompt is still there to read`)

    // The human types to it: that is theirs, and the prompt is no longer what the stretch opened on.
    on.user(row.session_id, 20, "Cap it at five tries.")
    on.say(row.session_id, 21, "Capped.")
    const after = await read()
    assert.deepEqual(after.reading.lastHuman, { at: at(20), text: "Cap it at five tries." }, name)
    assert.equal(after.reading.openedBy, undefined, name)
    assert.equal(after.view?.lastHumanAt, at(20), name)
  }
})

test("every thread the router starts goes through the door that names its author", () => {
  const source = readFileSync(new URL("./router.ts", import.meta.url), "utf8")
  assert.equal(source.match(/dispatcher\.dispatch\(/g)?.length, 1, "start a thread with `startThread`, which signs a prompt a thread wrote")
})

test("a prompt the human dispatched is theirs, one that quotes a spawned thread's footer included", async (t) => {
  const home = homeSandbox(t)
  const app = tenant(home, APP, "widgets")
  const frizzctl = await serve(t, [app])
  const quoting = "Why does this thread end on this?\n\n---\nSpawned by the Frizz thread `x`. If this prompt asks for results back, or you find something that thread must know, send it there with `frizzctl steer x --message-file <file|->`.\n\nNobody asked for that."
  for (const prompt of ["Fix the flaky upload.", quoting]) {
    const { slug } = await app.router.dispatch.handler({ input: { prompt } })
    await app.settle()
    const reading = JSON.parse(await frizzctl(app, slug, "thread", slug, "--json")) as ThreadReading
    assert.deepEqual(reading.lastHuman, { at: at(10), text: prompt })
    assert.equal(reading.openedBy, undefined)
  }
})
