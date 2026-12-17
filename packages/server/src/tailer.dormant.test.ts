// Archived threads at rest are let go (tailer.ts dropDormant): each one's tail state goes to its durable
// copy and only the telemetry the board reads stays in memory. These pin that the state really is let
// go, so the tailer does not grow with the archive; that it comes back exactly as it went, for every
// reader; and that what changes while it is held again reaches the copy it next comes back from.
//
// Most cases compare against a REFERENCE tailer built with no durable cache, which can let nothing go:
// what it answers is what a thread kept for the life of the server answers.
import { test } from "node:test"
import assert from "node:assert/strict"
import v8 from "node:v8"
import vm from "node:vm"
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Bus } from "./bus.ts"
import type { Project } from "./project.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import { createTailer } from "./tailer.ts"

const at = (second: number) => `2026-07-01T00:00:${String(second).padStart(2, "0")}.000Z`
const line = (record: object) => JSON.stringify(record)
const prompt = (second: number, text = "go") => line({ type: "user", timestamp: at(second), message: { role: "user", content: text } })
const reply = (second: number, text: string) => line({ type: "assistant", timestamp: at(second), message: { stop_reason: "end_turn", content: [{ type: "text", text }] } })
const toolUse = (second: number, id: string, name: string, input: object) => line({ type: "assistant", timestamp: at(second), message: { stop_reason: "tool_use", content: [{ type: "tool_use", name, id, input }] } })
const toolResult = (second: number, id: string, text: string) => line({ type: "user", timestamp: at(second), message: { content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }] } })
const finished = (second: number, toolUseId: string, taskId: string) => line({
  type: "queue-operation",
  operation: "enqueue",
  timestamp: at(second),
  content: `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>completed</status>\n<summary>Finished</summary>\n</task-notification>`,
})

// A finished thread with something in every place a reader looks: a sub-agent and a background shell,
// both run to completion, and a reply.
const finishedWork = [
  prompt(0, "audit the parser"),
  toolUse(1, "toolu_ag", "Agent", { description: "Auditing the parser", run_in_background: true, subagent_type: "frizz:high" }),
  toolResult(2, "toolu_ag", "Async agent launched successfully.\nagentId: abc123\noutput_file: /tmp/tasks/abc123.output\nDo not read this file."),
  toolUse(3, "toolu_sh", "Bash", { command: "nub run test", description: "Running the tests", run_in_background: true }),
  toolResult(4, "toolu_sh", "Command running in background with ID: bTests. Output is being written to: /tmp/tasks/bTests.output. You will be notified when it completes."),
  finished(8, "toolu_ag", "abc123"),
  finished(9, "toolu_sh", "bTests"),
  reply(12, "all done"),
]

function row(slug: string, sessionId: string): SessionRow {
  return { slug, session_id: sessionId, thread_name: `frizz-${slug}`, spawned_at: at(0), last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0, title: null, state: null, meta: null, seen_at: null, transcript_id: null }
}

function fixture(over: Partial<Parameters<typeof createTailer>[0]> = {}) {
  // Nested one level, like `~/.claude/projects/<cwdSlug>/`: the tailer's cross-directory recovery sweeps
  // the PARENT, and rooted at tmpdir() that would be every other test's fixtures.
  const root = mkdtempSync(join(tmpdir(), "frizz-dormant-"))
  const logDir = join(root, "-a-project")
  mkdirSync(logDir)
  const storage = createStorage(join(root, "ui.db"), "p")
  const boot = () => createTailer({
    project: { cwdSlug: "x" } as Project,
    storage,
    bus: new Bus(),
    onChange: () => {},
    sessionLogDir: logDir,
    brokerDaemonAlive: () => true,
    shellAlive: () => true,
    // One fixed instant for every file, so two tailers read at different moments derive the same thing.
    mtimeMs: () => Date.parse(at(30)),
    ...over,
  })
  const f = {
    storage,
    tailer: boot(),
    /** A thread frizz dispatched, stopped and filed away: a broker row with a transcript. */
    filed(slug: string, lines: string[], state: "archived" | "open" = "archived") {
      const sessionId = `sid-${slug}`
      storage.upsertSession(row(slug, sessionId))
      storage.setBackend(slug, "claude")
      storage.setClaudeRuntime(slug, "broker")
      storage.setExited(slug, true)
      storage.setState(slug, state)
      writeFileSync(join(logDir, `${sessionId}.jsonl`), lines.map((text) => text + "\n").join(""))
    },
    appendFromATerminal(slug: string, text: string) {
      appendFileSync(join(logDir, `sid-${slug}.jsonl`), text + "\n")
    },
    /** Every tick a cold board needs to prime, and then one more. */
    settle() {
      for (let i = 0; i < 6; i++) f.tailer.tick()
    },
    /** A server restart: a new tailer over the same database and transcripts. */
    restart() {
      f.tailer.stop()
      f.tailer = boot()
    },
    close() {
      f.tailer.stop()
      storage.close()
      rmSync(root, { recursive: true, force: true })
    },
  }
  return f
}

// What every reader of a thread sees: the board's telemetry and each drawer lookup.
function readings(tailer: ReturnType<typeof createTailer>, slug: string) {
  return {
    telemetry: tailer.get(slug),
    agent: tailer.subAgent?.(slug, "toolu_ag"),
    agentByTask: tailer.subAgentByTaskId?.(slug, "abc123"),
    shell: tailer.backgroundShell?.(slug, "toolu_sh"),
  }
}

test("a thread let go at rest reads exactly as one kept, before and after a lookup brings it back", () => {
  const kept = fixture({ tailCache: null })
  const f = fixture()
  try {
    for (const g of [kept, f]) {
      g.filed("filed", finishedWork)
      g.settle()
    }
    const reference = readings(kept.tailer, "filed")
    assert.equal(reference.telemetry?.retiredSubAgents?.length, 1, "the fixture finished a sub-agent")
    assert.equal(reference.telemetry?.retiredShells?.length, 1, "and a background shell")
    assert.equal(reference.agent?.state, "done")
    assert.equal(reference.shell?.state, "done")

    const board = f.tailer.get("filed")
    assert.deepEqual(board, reference.telemetry)
    assert.equal(f.tailer.get("filed"), board, "the board keeps one object for a thread nothing has touched")
    assert.deepEqual(readings(f.tailer, "filed"), reference, "every lookup brings the state back as it went")
    assert.equal(f.tailer.get("filed"), board, "and coming back changes nothing the board holds")

    f.tailer.tick() // let go again
    assert.deepEqual(readings(f.tailer, "filed"), reference)
    f.restart() // and booted from the copy the drop wrote
    f.settle()
    assert.deepEqual(readings(f.tailer, "filed"), reference)
  } finally {
    kept.close()
    f.close()
  }
})

test("a thread let go is answered from its durable copy, and from its transcript once that copy is gone", () => {
  const kept = fixture({ tailCache: null })
  const f = fixture()
  try {
    for (const g of [kept, f]) {
      g.filed("filed", finishedWork)
      g.settle()
    }
    const reference = readings(kept.tailer, "filed")
    // Nothing in memory can answer a drawer for a state that was let go, so with its copy gone the
    // sub-agent is unknown until the next tick reads the thread from its transcript.
    f.storage.db.prepare("DELETE FROM tail_state").run()
    assert.equal(f.tailer.subAgent?.("filed", "toolu_ag"), undefined)
    f.settle()
    assert.deepEqual(readings(f.tailer, "filed"), reference)
  } finally {
    kept.close()
    f.close()
  }
})

test("a change made to a thread brought back reaches the copy it next comes back from", () => {
  const f = fixture()
  try {
    f.filed("filed", finishedWork)
    f.settle()
    // The mode is noted straight onto the state, with no transcript bytes behind it to fold again.
    f.tailer.notePermissionMode?.("filed", "plan")
    assert.equal(f.tailer.get("filed")?.permissionMode, "plan")
    f.tailer.tick() // let go again
    assert.equal(f.tailer.get("filed")?.permissionMode, "plan")
    assert.equal(f.tailer.subAgent?.("filed", "toolu_ag")?.state, "done", "brought back from its copy")
    assert.equal(f.tailer.get("filed")?.permissionMode, "plan")
  } finally {
    f.close()
  }
})

test("a thread let go is read again when its transcript grows, its row reopens or its runtime moves", () => {
  const kept = fixture({ tailCache: null })
  const f = fixture()
  try {
    for (const g of [kept, f]) {
      g.filed("resumed", finishedWork)
      g.filed("reopened", finishedWork)
      g.filed("respawned", finishedWork)
      g.settle()
      g.appendFromATerminal("resumed", reply(20, "resumed from a terminal"))
      g.storage.setState("reopened", "open")
      g.storage.upsertSession({ ...g.storage.getSession("respawned")!, spawned_at: at(25), exited: 0 })
      g.appendFromATerminal("respawned", prompt(26, "one more thing"))
      g.settle()
    }
    for (const slug of ["resumed", "reopened", "respawned"]) {
      assert.deepEqual(readings(f.tailer, slug), readings(kept.tailer, slug), slug)
    }
    assert.equal(f.tailer.get("resumed")?.lastAssistant, "resumed from a terminal")
    assert.equal(f.tailer.get("respawned")?.turn, "in-flight")
  } finally {
    kept.close()
    f.close()
  }
})

test("archived threads at rest hold no tail state, so the tailer does not grow with them", () => {
  v8.setFlagsFromString("--expose-gc")
  const gc = vm.runInNewContext("gc") as () => void
  const heapAfterGc = () => {
    gc()
    gc()
    return process.memoryUsage().heapUsed
  }
  // Each thread owns a few hundred tool calls, which a state keeps one id each of (ownedToolUseIds) and
  // its telemetry does not: the shape of a real thread, where that set is the largest field.
  const busy = (thread: number) => {
    const lines = [prompt(0, "build it")]
    for (let call = 0; call < 300; call++) {
      const id = `toolu_${String(thread).padStart(4, "0")}${String(call).padStart(23, "0")}`
      lines.push(toolUse(1, id, "Bash", { command: `step ${call}` }), toolResult(2, id, "ok"))
    }
    lines.push(reply(3, "all done"))
    return lines
  }
  const threads = 200
  // The heap a board of these holds once it has been read, beyond the heap before any tick.
  const held = (over: Partial<Parameters<typeof createTailer>[0]>) => {
    const f = fixture(over)
    try {
      for (let i = 0; i < threads; i++) f.filed(`t${i}`, busy(i))
      const before = heapAfterGc()
      for (let i = 0; i < 30; i++) f.tailer.tick()
      const board = f.storage.allSessions().map((r) => f.tailer.get(r.slug, r))
      assert.equal(board.filter((tele) => tele?.lastAssistant === "all done").length, threads)
      return heapAfterGc() - before
    } finally {
      f.close()
    }
  }
  const kept = held({ tailCache: null })
  const letGo = held({})
  const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`
  assert.ok(letGo < kept / 4, `${threads} archived threads held ${mb(letGo)} let go, against ${mb(kept)} kept`)
})
