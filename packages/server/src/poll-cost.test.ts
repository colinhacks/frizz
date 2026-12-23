// WHAT ONE THREAD COSTS THE POLL AND THE BOARD, counted rather than timed. The tailer looks at every
// thread once a second and the board derives every thread on every build, so one extra file read or one
// extra statement per thread is multiplied by the whole registry for as long as the server is up. Each
// one here was found in a CPU profile of a live server (2026-12-23): three stats of the same transcript
// per tick, a permission marker reopened and parsed every second, a scan of the session table for every
// archived thread that had ended on a usage limit.
import { afterEach, test } from "node:test"
import assert from "node:assert/strict"
import fs, { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { StatementSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createBoard } from "./board.ts"
import { Bus } from "./bus.ts"
import { permMarkerPath, type Project } from "./project.ts"
import { createStorage } from "./storage.ts"
import { createTailer } from "./tailer.ts"

const T0 = Date.now() - 60 * 60_000
const at = (second: number) => new Date(T0 + second * 1000).toISOString()
const prompt = (second: number) => JSON.stringify({ type: "user", timestamp: at(second), message: { role: "user", content: "go" } })
const reply = (second: number) => JSON.stringify({ type: "assistant", timestamp: at(second), message: { stop_reason: "end_turn", content: [{ type: "text", text: "All set." }] } })
const toolUse = (second: number) => JSON.stringify({ type: "assistant", timestamp: at(second), message: { stop_reason: "tool_use", content: [{ type: "tool_use", name: "Bash", id: `t${second}`, input: { command: "ls" } }] } })
const limitHit = (second: number) => JSON.stringify({ type: "assistant", isApiErrorMessage: true, error: "rate_limit", apiErrorStatus: 429, timestamp: at(second), message: { model: "<synthetic>", content: [{ type: "text", text: "You've hit your session limit" }] } })

const cleanups: Array<() => void> = []
afterEach(() => { while (cleanups.length) cleanups.pop()!() })

function fixture(over: Partial<Parameters<typeof createTailer>[0]> = {}) {
  const root = mkdtempSync(join(tmpdir(), "frizz-poll-cost-"))
  const dir = join(root, "project")
  const logDir = join(root, "-a-project")
  mkdirSync(join(dir, ".frizz"), { recursive: true })
  mkdirSync(logDir)
  mkdirSync(join(root, "perm-requests"))
  const project: Project = { dir, id: "p", name: "fixture", label: "fixture", stateDir: root, cwdSlug: "fixture" }
  const storage = createStorage(join(root, "ui.db"), "p")
  const tailer = createTailer({
    project, storage, bus: new Bus(), onChange: () => {}, sessionLogDir: logDir, codexHome: join(root, "codex"),
    brokerDaemonAlive: () => true, shellAlive: () => true, ...over,
  })
  cleanups.push(() => { tailer.stop(); storage.close(); rmSync(root, { recursive: true, force: true }) })
  const transcript = (slug: string) => join(logDir, `${slug}-sid.jsonl`)
  return {
    project, storage, tailer, transcript,
    thread(slug: string, lines: string[], { archived = false, backend = "claude" as "claude" | "codex" } = {}) {
      storage.upsertSession({ slug, session_id: `${slug}-sid`, thread_name: `frizz-${slug}`, spawned_at: at(0), last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 1, title: slug, state: null, meta: null, seen_at: null, transcript_id: null })
      storage.setBackend(slug, backend)
      if (backend === "claude") storage.setClaudeRuntime(slug, "broker")
      else storage.setCodexRuntime(slug, "app-server")
      if (archived) storage.setState(slug, "archived")
      writeFileSync(transcript(slug), lines.map((line) => line + "\n").join(""))
    },
    prime() {
      for (let i = 0; i < 200; i++) {
        tailer.tick()
        if (storage.allSessions().every((row) => tailer.get(row.slug))) return
      }
      throw new Error("the tailer never primed every row")
    },
  }
}

// Every path node:fs is asked about by `name` while `run` runs.
function filesAskedFor(name: "statSync" | "readFileSync" | "existsSync", run: () => void): string[] {
  const real = fs[name]
  const paths: string[] = []
  ;(fs as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
    paths.push(String(args[0]))
    return (real as unknown as (...a: unknown[]) => unknown)(...args)
  }
  syncBuiltinESMExports()
  try {
    run()
  } finally {
    ;(fs as unknown as Record<string, unknown>)[name] = real
    syncBuiltinESMExports()
  }
  return paths
}

// Every statement SQLite runs while `run` runs, by its text.
function statementsRun(run: () => void): string[] {
  const ran: string[] = []
  const proto = StatementSync.prototype as unknown as Record<string, (...args: unknown[]) => unknown>
  const real = { all: proto.all, get: proto.get, run: proto.run }
  for (const name of ["all", "get", "run"] as const) {
    proto[name] = function (this: StatementSync, ...args: unknown[]) {
      ran.push(this.sourceSQL.replace(/\s+/g, " ").trim())
      return real[name].apply(this, args)
    }
  }
  try {
    run()
  } finally {
    Object.assign(proto, real)
  }
  return ran
}

test("a tick looks at a transcript once, and still reads what was appended, replaced or removed", () => {
  const f = fixture()
  f.thread("working", [prompt(1), toolUse(2)])
  f.prime()
  const asked = (name: "statSync" | "existsSync") => filesAskedFor(name, () => f.tailer.tick()).filter((path) => path === f.transcript("working")).length
  const looks = () => asked("statSync")
  assert.equal(looks(), 1, "nothing new: one look")
  assert.equal(asked("existsSync"), 0, "…and no second question about whether it is there")

  appendFileSync(f.transcript("working"), reply(3) + "\n")
  assert.equal(looks(), 1, "one look, with something to read behind it")
  assert.equal(f.tailer.get("working")?.turn, "idle")
  assert.equal(f.tailer.get("working")?.lastAssistant, "All set.")

  // Another, shorter file under the same name starts over on a fresh state.
  writeFileSync(f.transcript("working"), prompt(4) + "\n")
  f.prime()
  assert.equal(f.tailer.get("working")?.turn, "in-flight")
  assert.equal(f.tailer.get("working")?.lastAssistant, undefined, "nothing of the old file is left")

  // Gone: the thread keeps what it had, and picks up again when the file is back.
  rmSync(f.transcript("working"))
  f.tailer.tick()
  assert.equal(f.tailer.get("working")?.turn, "in-flight")
  writeFileSync(f.transcript("working"), [prompt(4), reply(5)].join("\n") + "\n")
  f.tailer.tick()
  assert.equal(f.tailer.get("working")?.turn, "idle")
})

test("a permission marker is read when it changes, and never again while it does not", () => {
  const f = fixture()
  f.thread("asking", [prompt(1), toolUse(2)])
  f.thread("quiet", [prompt(1), toolUse(2)])
  f.prime()
  const path = permMarkerPath(f.project, "asking")
  // Each at a file time of its own: a coarse filesystem clock can give two writes this close the same one.
  let written = 0
  const marker = (decision: string, second = 30) => {
    writeFileSync(path, JSON.stringify({ slug: "asking", tool: "Bash", promptId: "p1", permissionMode: "default", at: at(second), decision }))
    utimesSync(path, ++written, written)
  }
  const reads = () => filesAskedFor("readFileSync", () => f.tailer.tick()).filter((p) => p.includes("perm-requests"))
  const blocked = () => f.tailer.get("asking")?.permPrompt

  assert.deepEqual(reads(), [], "no marker: nothing is opened")
  marker("defer")
  assert.deepEqual(reads(), [path], "a new marker is read once")
  assert.equal(blocked(), true)
  assert.deepEqual(reads(), [], "the same marker is not read again")
  assert.equal(blocked(), true, "…and still blocks")

  // Rewritten in place at the SAME size: "allow" and "defer" are both five letters.
  marker("allow")
  assert.deepEqual(reads(), [path])
  assert.equal(blocked(), false, "a policy decision is not a block")

  // Caught half written: no verdict yet, and the whole one is read on the next look.
  writeFileSync(path, '{"slug":"asking","at"')
  assert.deepEqual(reads(), [path])
  assert.equal(blocked(), false)
  marker("defer", 31)
  reads()
  assert.equal(blocked(), true)

  rmSync(path)
  assert.deepEqual(reads(), [])
  assert.equal(blocked(), false, "a marker that is gone blocks nothing")
})

test("only a Codex thread is asked for Codex's background commands", () => {
  const asked: string[] = []
  const f = fixture({ codexBackgroundExecs: (slug) => { asked.push(slug); return [] } })
  f.thread("claude-one", [prompt(1), toolUse(2)])
  f.thread("codex-one", [], { backend: "codex" })
  for (let i = 0; i < 3; i++) f.tailer.tick()
  f.tailer.get("claude-one")
  f.tailer.get("codex-one")
  assert.deepEqual([...new Set(asked)], ["codex-one"])
})

test("a board build runs no statement per finished thread, whatever it finished on", () => {
  const build = (each: number) => {
    const f = fixture()
    for (let i = 0; i < each; i++) {
      f.thread(`limited-${i}`, [prompt(1), limitHit(2)], { archived: true })
      f.thread(`done-${i}`, [prompt(1), reply(2)], { archived: true })
    }
    f.prime()
    const board = createBoard(f.project, f.storage, new Bus(), f.tailer, "boot", {
      claudeBrokerDaemonAlive: () => true,
      subscribe: (async () => ({ unsubscribe: async () => {} })) as never,
    })
    cleanups.push(() => void board.stop())
    assert.equal(board.refresh().threads.filter((t) => t.limitPause).length, each, "precondition: each limit is drawn")
    return statementsRun(() => { board.refresh() })
  }
  const few = build(2)
  const many = build(12)
  assert.ok(few.length > 0, "precondition: the build's statements are counted")
  assert.deepEqual(many.filter((sql) => !few.includes(sql)), [])
  assert.equal(many.length, few.length, `ten more finished threads of each kind ran ${many.length - few.length} more statements`)
})
