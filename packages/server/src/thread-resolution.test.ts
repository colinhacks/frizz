import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { createServer, type Server } from "node:http"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Hono } from "hono"
import { mountRouter } from "@frizz/rpc/server"
import type { Settings } from "@frizz/shared"
// @ts-expect-error — the worker plugin is plain .mjs shipped loose beside the server; it has no types.
import { CLI } from "../../../cc-worker/lib/frizz-tools.mjs"
import { createBoard } from "./board.ts"
import { createAntigravityBridge } from "./backend/antigravity-bridge.ts"
import { spawnAcpChild } from "./backend/acp-rpc.ts"
import { Bus, Emitter } from "./bus.ts"
import type { AppContext } from "./context.ts"
import type { Project } from "./project.ts"
import { registerProject } from "./project-registry.ts"
import { createRouter } from "./router.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import type { SessionTelemetry, Tailer } from "./tailer.ts"

// EVERY COMMAND THAT TAKES A THREAD RESOLVES IT ONE WAY (2026-12-17). A thread started two child threads
// with `frizzctl spawn-child`, and `frizzctl thread` and `threads --find` could not find either by the
// slug the spawn had printed, while `manage stop` stopped one by that same slug. The commands found their
// thread four ways: storage for steer, ask-thread, watch-thread, takeover and the controls, and the
// sidebar's band predicate (which draws no row for a child) for the read and the search. They now share
// one parser on the command line (frizz-tools.mjs threadRef) and one resolver on the server (router.ts
// locateThread).
//
// So this is pinned where it broke: the REAL frizzctl, over HTTP, into REAL routers over real SQLite and a
// real board, which is what decides that a child is drawn under its parent. Every command in the CLI
// registry is classified below, so a new command that takes a thread fails here until it is walked too.

const PARENT = "1a7e3c90-5d2b-4f68-9e1c-7b3a5d9f0e12"
const CHILD = "4c1d0a52-6f3e-4b7a-9d21-8e5f0c3b7a19"
const CHILD_SESSION = "b7e2f9c4-1a3d-4e6b-8c5f-2d9a0e7b3c61"
const CHILD_TITLE = "Sketch the logo concepts"
const STRANGER = "6e9b1d3f-2a4c-4e8b-9f07-3c5d7e9a1b24"

const FRIZZCTL = join(fileURLToPath(new URL("../../../cc-worker/bin", import.meta.url)), "frizzctl.mjs")

/** A sandbox `$HOME`, because project slugs resolve through the registry under it. */
function homeSandbox(t: { after: (fn: () => void) => void }): string {
  const home = mkdtempSync(join(tmpdir(), "frizz-thread-resolution-"))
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

function row(slug: string, over: Partial<SessionRow> = {}): SessionRow {
  return {
    slug, session_id: `sid-${slug}`, thread_name: `frizz-${slug}`, spawned_at: "2026-12-17T09:00:00.000Z",
    last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: "2026-12-17T09:30:00.000Z",
    title_auto: 0, title: slug, state: "open", meta: null, seen_at: null, transcript_id: null,
    permission_mode: "bypassPermissions", ...over,
  }
}

/** One project: real storage, a real board over it, and a real router, as index.ts wires a tenant. */
function tenant(home: string, id: string, name: string) {
  const dir = join(home, "code", name)
  mkdirSync(dir, { recursive: true })
  registerProject({ dir, id }, home)
  const project: Project = { dir, id, name, label: name, stateDir: dir, cwdSlug: name }
  const storage = createStorage(join(dir, "ui.db"), id)
  const tele = new Map<string, SessionTelemetry>()
  const tailer = {
    get: (slug: string) => tele.get(slug), foreignIds: () => [], subAgent: () => undefined,
    forget: () => {}, start: () => {}, stop: () => {}, tick: () => {},
  } as unknown as Tailer
  const bus = new Bus()
  const board = createBoard(project, storage, bus, tailer, "boot")
  const delivered: { slug: string; sessionId: string }[] = []
  const tenants: Array<ReturnType<NonNullable<AppContext["activeTenants"]>>[number]> = []
  const enders: (() => void)[] = []
  const ctx = {
    project, storage, board, tailer, bus,
    interactions: storage.interactions,
    transcriptChange: new Emitter<string[]>(),
    endWithContext: (fn: () => void) => void enders.push(fn),
    getSettings: () => ({ permissionMode: "bypassPermissions", childThreads: true, threadLabels: true }) as unknown as Settings,
    scheduler: { kick: () => {} },
    audit: { append: () => {} },
    codexAppServer: {
      binding: () => ({ state: "active", currentTurnId: null }),
      turnLiveness: () => undefined,
      resumeOwnedSession: async () => {},
      followUp: async (input: { threadSlug: string; sessionId: string }) => void delivered.push({ slug: input.threadSlug, sessionId: input.sessionId }),
      interrupt: async () => {},
      compactThread: async () => {},
    },
    activeTenants: () => tenants,
  } as unknown as AppContext
  const router = createRouter(ctx)
  const thread = (slug: string, over: Partial<SessionRow> = {}, parent?: string) => {
    storage.upsertSession(row(slug, over))
    storage.setBackend(slug, "codex")
    storage.setCodexRuntime(slug, "app-server")
    if (parent) storage.setParentSlug(slug, parent)
    tele.set(slug, { turn: "idle", permPrompt: false, subAgents: [], bgShells: [], pendingQuestion: false, lastAssistantAt: "2026-12-17T09:30:00.000Z" })
  }
  return { id, project, storage, ctx, router, board, delivered, tenants, thread, close: () => { for (const end of enders) end(); storage.close() } }
}

type Tenant = ReturnType<typeof tenant>

/** Every tenant in every other's view, and one HTTP server routing `/_frizz/<project id>/rpc/<procedure>`
 *  to that tenant's router, as the real app mounts them. */
async function serve(t: { after: (fn: () => void) => void }, all: Tenant[]) {
  for (const a of all) {
    a.tenants.push(...all.map((o) => ({
      project: o.project, board: o.ctx.board, storage: o.storage,
      threadInbox: o.ctx.threadInbox, threadReader: o.ctx.threadReader, threadController: o.ctx.threadController,
    })))
  }
  const app = new Hono()
  for (const a of all) mountRouter(app, `/_frizz/${a.id}/rpc`, a.router)
  const http: Server = createServer((req, res) => {
    let body = ""
    req.on("data", (c) => (body += c))
    req.on("end", async () => {
      const response = await app.request(`http://127.0.0.1${req.url}`, {
        method: req.method, headers: { "content-type": "application/json" }, ...(req.method === "POST" ? { body } : {}),
      })
      res.writeHead(response.status, { "content-type": "application/json" })
      res.end(await response.text())
    })
  })
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve))
  const port = (http.address() as { port: number }).port
  const root = mkdtempSync(join(tmpdir(), "frizzctl-root-"))
  writeFileSync(join(root, "server.lock"), JSON.stringify({ port, pid: process.pid }))
  t.after(() => {
    http.close()
    http.closeAllConnections()
    rmSync(root, { recursive: true, force: true })
    for (const a of all) a.close()
  })
  /** One `frizzctl` run as `caller`, a thread of `on`. */
  return (on: Tenant, caller: string, argv: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> => {
    const stateDir = join(root, "projects", on.id)
    mkdirSync(stateDir, { recursive: true })
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [FRIZZCTL, ...argv], {
        cwd: root,
        env: { ...process.env, FRIZZ_THREAD: caller, FRIZZ_THREAD_SLUG: "", FRIZZ_STATE_DIR: stateDir, FRIZZ_PERM_DIR: "", FRIZZ_SERVER_LOCK: "", FRIZZ_PROJECT_ID: on.id },
        stdio: ["ignore", "pipe", "pipe"],
      })
      let stdout = ""
      let stderr = ""
      child.stdout.on("data", (c) => (stdout += c))
      child.stderr.on("data", (c) => (stderr += c))
      child.on("error", reject)
      child.on("close", (code) => resolve({ code, stdout, stderr }))
    })
  }
}

/** What every not-found refusal says (router.ts locateThread). */
const NOT_FOUND = /no thread `|no thread has the slug|not registered in this project|is not a thread the/

/** Every way a worker holds a child thread: the slug, its session id, the link `spawn-child` prints, and
 *  the board URL the human copies, which names the project too. */
const SPELLINGS = (project: string) => [
  CHILD,
  CHILD_SESSION,
  `[${CHILD}](/thread/${CHILD})`,
  `http://localhost:9393/project/${project}/thread/${CHILD}`,
]

/** Each command that takes a thread, as argv around one spelling of it. Run in this order, every spelling
 *  through each, so a command that changes the child (archive, pin, rename) has its undo after it. */
const THREAD_COMMANDS: Record<string, (ref: string) => string[][]> = {
  thread: (ref) => [["thread", ref, "--json"]],
  steer: (ref) => [["steer", ref, "--message", "The audit is in."]],
  ask_thread: (ref) => [["ask-thread", ref, "--question", "Which logo did the human pick?"]],
  watch_thread: (ref) => [["watch-thread", "add", ref, "--for", "1h"], ["watch-thread", "drop", ref]],
  label: (ref) => [["label", "add", "design", "--thread", ref], ["label", "list", "--thread", ref]],
  goal: (ref) => [["goal", "start", "--thread", ref, "--prompt", "Keep going until the concepts are drawn"], ["goal", "get", "--thread", ref]],
  archive: (ref) => [["archive", ref, "--force"], ["archive", ref, "--reopen"]],
  pin: (ref) => [["pin", ref]],
  rename: (ref) => [["rename", ref, CHILD_TITLE]],
  snooze: (ref) => [["snooze", ref, "--for", "1h"]],
  answer: (ref) => [["answer", ref, "--question", "logo-pick", "--dismiss"]],
  manage: (ref) => [
    ["manage", "permission", ref, "bypassPermissions"],
    ["manage", "profile", ref, "--model", "gpt-5.6-sol", "--effort", "high"],
    ["manage", "stop", ref],
    ["manage", "stop-op", ref, "cmw_nope"],
    ["manage", "reopen", ref],
  ],
  // Last (ENDINGS), because each ends the child: a takeover moves its work onto the caller, and forget
  // deletes it. `threads --find` takes a name, not a thread: the first test finds the child by it.
  takeover: () => [],
  threads: () => [],
  // Its own parent again: refused by name. Promoting it and taking it back is the pair that changes it.
  adopt: (ref) => [["adopt", ref]],
  promote: (ref) => [["promote", ref], ["adopt", ref, "--human-asked"]],
}
const ENDINGS = (ref: string) => [["takeover", ref], ["manage", "forget", ref]]

/** Commands that take no thread: their own registrations, a project, an ask id, or nothing. */
const NO_THREAD = new Set([
  "ask", "unask", "secret", "done", "signoff", "activity", "watch", "unwatch", "watch_pr", "watch_issue", "watch_run",
  "watch_board", "monitor", "watch_command", "timer", "title", "link", "unlink", "todo", "share", "worktree", "mcp",
  "decisions", "search", "reply", "inbox", "spawn_thread", "spawn_child", "models", "projects",
])

test("every command in the CLI registry is either walked here with a child thread, or takes no thread", () => {
  const unclassified = Object.keys(CLI).filter((name) => !(name in THREAD_COMMANDS) && !NO_THREAD.has(name))
  assert.deepEqual(unclassified, [], "classify each new command: does it take a thread?")
  const stale = [...Object.keys(THREAD_COMMANDS), ...NO_THREAD].filter((name) => !(name in CLI))
  assert.deepEqual(stale, [])
})

/** A parent and its child on one board, and a thread on another, behind a real frizzctl. `n` keeps each
 *  test's projects apart in the one registry this process has. */
async function world(t: { after: (fn: () => void) => void }, home: string, n: number) {
  const acme = tenant(home, randomUUID(), `acme${n}`)
  const zeta = tenant(home, randomUUID(), `zeta${n}`)
  const run = await serve(t, [acme, zeta])
  acme.thread(PARENT, { title: "Rebrand the docs" })
  acme.thread(CHILD, { session_id: CHILD_SESSION, title: CHILD_TITLE }, PARENT)
  zeta.thread(STRANGER, { title: "Audit the release" })
  return { acme, zeta, run }
}

/** A child thread's slug or title in what a command printed: it acted on the child, or refused to with
 *  the child's own name. */
const namesChild = (said: string) => said.includes(CHILD) || said.includes(CHILD_TITLE)

test("frizzctl thread reports the owning project's live Antigravity switch veto without probing the account", async (t) => {
  const { acme, zeta, run } = await world(t, homeSandbox(t), 80)
  acme.storage.setBackend(CHILD, "antigravity")
  const fake = fileURLToPath(new URL("./backend/antigravity.fixtures/fake-agy.mjs", import.meta.url))
  let probes = 0
  const bridge = createAntigravityBridge({
    projectId: acme.id, stateDir: acme.project.stateDir,
    bin: () => "/fake/bin/agy",
    spawn: (o) => spawnAcpChild({ ...o, command: process.execPath, args: [fake, ...o.args] }),
    accountDir: async () => { probes++; return null },
  })
  acme.ctx.antigravityBridge = bridge
  try {
    await bridge.spawnDispatch({ threadSlug: CHILD, sessionId: CHILD_SESSION, cwd: acme.project.dir, prompt: "SLOW", userText: "SLOW" })
    const before = probes
    await acme.board.rebuild()
    const args = ["thread", CHILD, "--project", acme.project.name]
    const read = await run(zeta, STRANGER, [...args, "--json"])
    assert.equal(read.code, 0, read.stderr)
    assert.deepEqual(JSON.parse(read.stdout).antigravitySwitchHold, { reason: "turn-in-flight" })
    assert.match((await run(zeta, STRANGER, args)).stdout, /turn-in-flight/)
    assert.equal(probes, before)
  } finally { await bridge.shutdown() }
})

test("a child thread is read whole and found by its name, though the board draws it only under its parent", async (t) => {
  const { acme, zeta, run } = await world(t, homeSandbox(t), 0)
  const view = (await acme.board.rebuild()).threads.find((v) => v.id === CHILD)!
  assert.equal(view.parentSlug, PARENT)
  const listed = await run(acme, PARENT, ["threads", "--json"])
  assert.equal(listed.code, 0, listed.stderr)
  const listing = JSON.parse(listed.stdout)
  assert.deepEqual(listing.threads.map((r: { slug: string }) => r.slug), [PARENT], "the board lists the parent only")
  assert.deepEqual(listing.threads[0].children.map((c: { slug: string }) => c.slug), [CHILD], "and the parent's row names its child")

  const read = await run(acme, PARENT, ["thread", CHILD, "--json"])
  assert.equal(read.code, 0, read.stdout + read.stderr)
  const reading = JSON.parse(read.stdout)
  assert.equal(reading.thread.slug, CHILD)
  assert.equal(reading.thread.band, "active")
  assert.deepEqual(reading.thread.parent, { slug: PARENT, title: "Rebrand the docs" })
  assert.match((await run(acme, PARENT, ["thread", CHILD])).stdout, new RegExp(`child thread of «Rebrand the docs» \\(\`${PARENT}\`\\)`))

  for (const [on, caller] of [[acme, PARENT], [zeta, STRANGER]] as const) {
    const found = await run(on, caller, ["threads", "--find", CHILD_TITLE, "--json"])
    assert.equal(found.code, 0, found.stderr)
    assert.deepEqual(JSON.parse(found.stdout).matches.map((m: { slug: string }) => m.slug), [CHILD])
  }
})

test("every command that takes a thread finds a child by its slug, its session id and its links, from its parent and from another project", async (t) => {
  const { acme, zeta, run } = await world(t, homeSandbox(t), 1)
  const spellings = SPELLINGS(acme.project.name)
  // Each command in order, each run handed the next spelling, so every command and every spelling is
  // walked without paying a process for every pair (the parser and the resolver are one each anyway).
  let turn = 0
  const next = () => spellings[turn++ % spellings.length]!
  const walk = async (on: Tenant, caller: string, argv: string[], label: string) => {
    const ran = await run(on, caller, argv)
    const said = ran.stdout + ran.stderr
    assert.doesNotMatch(said, NOT_FOUND, `\`frizzctl ${argv.join(" ")}\` (${label}) did not find the child`)
    assert.ok(ran.code === 0 || ran.code === 2, `\`frizzctl ${argv.join(" ")}\` failed: ${said}`)
    // `manage forget` refuses a live worker in words that name no thread, after it has found the child.
    if (argv[1] !== "forget") assert.ok(namesChild(said), `\`frizzctl ${argv.join(" ")}\` answered about something else: ${said}`)
    return ran
  }
  for (const ref of spellings) assert.equal((await walk(acme, PARENT, ["thread", ref], "thread")).code, 0)
  for (const [name, argvs] of Object.entries(THREAD_COMMANDS)) {
    if (name === "thread") continue
    const ref = next()
    for (const argv of argvs(ref)) await walk(acme, PARENT, argv, name)
  }
  // The steer, the question, and the news of its promotion and of its adoption reached the child's own session.
  assert.deepEqual(acme.delivered, Array(4).fill({ slug: CHILD, sessionId: CHILD_SESSION }))
  assert.equal(acme.storage.getSession(CHILD)?.title, CHILD_TITLE)

  // From a thread on another board: a link names the child's project, and a bare slug or session id is
  // looked for on every open board.
  for (const argv of [["thread", next(), "--json"], ["steer", next(), "--message", "Ship the wordmark."], ["watch-thread", "add", next(), "--for", "1h"], ["pin", next()]]) {
    assert.equal((await walk(zeta, STRANGER, argv, "from another project")).code, 0)
  }
  for (const argv of ENDINGS(next())) await walk(acme, PARENT, argv, argv[0]!)
})

test("a slug no project holds is refused the same way by every command, naming any thread whose name it matches", async (t) => {
  const { acme, run } = await world(t, homeSandbox(t), 0)
  for (const [name, argvs] of Object.entries(THREAD_COMMANDS)) {
    // One run per command; `watch-thread drop` matches the caller's own watches, not a thread.
    for (const argv of [...argvs("no-such-thread"), ...ENDINGS("no-such-thread")].filter((a, i, all) => a[1] !== "drop" && all.findIndex((b) => b[0] === a[0]) === i)) {
      const ran = await run(acme, PARENT, argv)
      assert.equal(ran.code, 2, `\`frizzctl ${argv.join(" ")}\` (${name}): ${ran.stdout}${ran.stderr}`)
      assert.match(ran.stdout, /no thread `no-such-thread` in this project or any other open one/, `\`frizzctl ${argv.join(" ")}\` (${name})`)
    }
  }
  // A child's NAME where its slug goes names the child, and acts on nothing.
  const named = await run(acme, PARENT, ["steer", "logo concepts", "--message", "hello"])
  assert.equal(named.code, 2)
  assert.match(named.stdout, new RegExp(`no thread has the slug \`logo concepts\`, so nothing was sent\\. Threads whose name matches it: \`${CHILD}\` «${CHILD_TITLE}» \\(this project, active, under «Rebrand the docs»\\)`))
  assert.equal(acme.delivered.length, 0)
})
