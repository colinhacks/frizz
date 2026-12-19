import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { antigravityToolCalls, cleanAntigravityReasoning, projectAntigravityTranscript } from "./antigravity-transcript.ts"
import { opencodeToolCards } from "../transcript.ts"

// What the bridge asks of a transcript when it reattaches to a running agent.

function file(lines: Array<Record<string, unknown> | string>): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "agy-transcript-"))
  const path = join(dir, "s1.jsonl")
  writeFileSync(path, lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n") + "\n")
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test("antigravity-transcript: the calls a file holds are those with a result and those still running", () => {
  const f = file([
    { kind: "turn-start", at: "t" },
    { kind: "tool-call", at: "t", id: "done-1", name: "Bash", input: { command: "ls" } },
    { kind: "tool-result", at: "t", id: "done-1", text: "a" },
    { kind: "tool-call", at: "t", id: "daemon-1", name: "Bash", input: { command: "sleep 600", run_in_background: true } },
    { kind: "tool-call", at: "t", id: "abandoned-1", name: "Bash", input: { command: "never settled" } },
    { kind: "turn-end", at: "t", successful: true },
    "not a record at all",
    { kind: "turn-start", at: "t" },
    { kind: "tool-call", at: "t", id: "running-1", name: "Read", input: { file_path: "/p/a.ts" } },
  ])
  try {
    assert.deepEqual(antigravityToolCalls(f.path), {
      settled: ["done-1"],
      open: [
        { id: "daemon-1", name: "Bash", background: true, at: "t", command: "sleep 600", inOpenTurn: false },
        { id: "abandoned-1", name: "Bash", background: false, at: "t", command: "never settled", inOpenTurn: false },
        { id: "running-1", name: "Read", background: false, at: "t", inOpenTurn: true },
      ],
      scheduled: false,
      unreportedSubAgentAt: null,
    })
    assert.deepEqual(antigravityToolCalls(join(tmpdir(), "no-such-transcript.jsonl")), { settled: [], open: [], scheduled: false, unreportedSubAgentAt: null })
  } finally { f.cleanup() }
})

test("antigravity-transcript: one-shot schedules expire or settle on wake, failed schedules do not latch, and killed crons clear", () => {
  const t0 = Date.parse("2026-12-19T10:00:00.000Z")
  const iso = (ms: number) => new Date(ms).toISOString()

  // One-shot timer: active before DurationSeconds + grace, expired after, and cleared early by a synthetic wake.
  const oneShot = file([
    { kind: "acp-session", acpSessionId: "s1" },
    { kind: "tool-call", id: "sch-1", name: "schedule", at: iso(t0), input: { DurationSeconds: 120, Prompt: "check" } },
    { kind: "tool-result", id: "sch-1", at: iso(t0 + 100), text: "scheduled" },
  ])
  const wokenShot = file([
    { kind: "acp-session", acpSessionId: "s1" },
    { kind: "tool-call", id: "sch-1", name: "schedule", at: iso(t0), input: { DurationSeconds: 600, Prompt: "check" } },
    { kind: "tool-result", id: "sch-1", at: iso(t0 + 100), text: "scheduled" },
    { kind: "user-message", at: iso(t0 + 60_000), text: "Antigravity carried on by itself", synthetic: true },
    { kind: "turn-start", at: iso(t0 + 60_000) },
    { kind: "turn-end", at: iso(t0 + 61_000), successful: true },
  ])
  const failed = file([
    { kind: "acp-session", acpSessionId: "s1" },
    { kind: "tool-call", id: "sch-bad", name: "schedule", at: iso(t0), input: { CronExpression: "*/5 * * * *" } },
    { kind: "tool-result", id: "sch-bad", at: iso(t0 + 100), failed: true, text: "denied" },
  ])
  const killedCron = file([
    { kind: "acp-session", acpSessionId: "s1" },
    { kind: "tool-call", id: "cron-1", name: "schedule", at: iso(t0), input: { CronExpression: "*/5 * * * *" } },
    { kind: "tool-result", id: "cron-1", at: iso(t0 + 100), text: "task_id: sch_abc123" },
    { kind: "user-message", at: iso(t0 + 300_000), text: "Antigravity carried on by itself", synthetic: true },
    { kind: "turn-start", at: iso(t0 + 300_000) },
    { kind: "turn-end", at: iso(t0 + 301_000), successful: true },
  ])
  const killedCronDone = file([
    { kind: "acp-session", acpSessionId: "s1" },
    { kind: "tool-call", id: "cron-1", name: "schedule", at: iso(t0), input: { CronExpression: "*/5 * * * *" } },
    { kind: "tool-result", id: "cron-1", at: iso(t0 + 100), text: "task_id: sch_abc123" },
    { kind: "tool-call", id: "kill-1", name: "manage_task", at: iso(t0 + 400_000), input: { Action: "kill", TaskId: "sch_abc123" } },
    { kind: "tool-result", id: "kill-1", at: iso(t0 + 400_100), text: "killed" },
  ])
  try {
    assert.equal(antigravityToolCalls(oneShot.path, t0 + 60_000).scheduled, true)
    assert.equal(antigravityToolCalls(oneShot.path, t0 + 181_000).scheduled, false)
    assert.equal(antigravityToolCalls(wokenShot.path, t0 + 70_000).scheduled, false)
    assert.equal(antigravityToolCalls(failed.path, t0 + 1_000).scheduled, false)
    assert.equal(antigravityToolCalls(killedCron.path, t0 + 500_000).scheduled, true, "recurring cron survives a synthetic wake")
    assert.equal(antigravityToolCalls(killedCronDone.path, t0 + 500_000).scheduled, false, "killing the cron clears it")
  } finally {
    oneShot.cleanup(); wokenShot.cleanup(); failed.cleanup(); killedCron.cleanup(); killedCronDone.cleanup()
  }
})

test("antigravity-transcript: an old agent's holds survive a header update but not a new native session", () => {
  const header = { kind: "acp-session", acpSessionId: "first" }
  const history = [
    header,
    { kind: "tool-call", id: "a", name: "schedule" },
    { kind: "tool-result", id: "a" },
    { kind: "tool-call", id: "b", name: "Agent", at: "2026-01-01T00:00:00Z" },
    { ...header, accountDir: "example" },
  ]
  const same = file(history)
  const fresh = file([...history, { ...header, acpSessionId: "next" }, { kind: "tool-call", name: "Read", id: "a" }])
  try {
    const held = antigravityToolCalls(same.path)
    assert.ok(held.scheduled && held.unreportedSubAgentAt && held.open.length === 1)
    assert.deepEqual(antigravityToolCalls(fresh.path), {
      scheduled: false, unreportedSubAgentAt: null, settled: [],
      open: [{ id: "a", name: "Read", background: false, inOpenTurn: false }],
    })
  } finally { same.cleanup(); fresh.cleanup() }
})

test("antigravity-transcript: strips the thinking placeholder and keeps tool runs merged across filler", () => {
  assert.equal(cleanAntigravityReasoning("I'm thinking through how to approach this.\n\n\n"), "")
  assert.equal(cleanAntigravityReasoning("I’m thinking through how to approach this."), "")
  assert.equal(
    cleanAntigravityReasoning("I'm thinking through how to approach this.\n\n\nInspecting `src/router.ts` first.\n\n\nNext: check tests."),
    "Inspecting `src/router.ts` first.\n\nNext: check tests.",
  )

  const raw = [
    { kind: "user-message", at: "t0", text: "Fix it", synthetic: false },
    { kind: "turn-start", at: "t0" },
    { kind: "reasoning", at: "t1", text: "I'm thinking through how to approach this.\n\n\n" },
    { kind: "tool-call", at: "t2", id: "c1", name: "Read", input: { file_path: "/a.ts" } },
    { kind: "tool-result", at: "t3", id: "c1", text: "ok" },
    // Solo filler between two tool calls drops out without closing the assistant message.
    { kind: "reasoning", at: "t4", text: "I'm thinking through how to approach this." },
    { kind: "tool-call", at: "t5", id: "c2", name: "Edit", input: { file_path: "/a.ts" } },
    { kind: "tool-result", at: "t6", id: "c2", text: "edited" },
    // Leading filler is stripped; the surviving summary opens the turn's reasoning block.
    { kind: "reasoning", at: "t7", text: "I'm thinking through how to approach this.\n\n\nRunning the test suite to verify the fix." },
    { kind: "tool-call", at: "t8", id: "c3", name: "Bash", input: { command: "npm test" } },
    { kind: "tool-result", at: "t9", id: "c3", text: "pass" },
    // A later summary joins the same block, and the run it interrupts stays one run.
    { kind: "reasoning", at: "t9", text: "Tests pass." },
    { kind: "assistant-text", at: "t10", text: "Fixed.", final: true, messageId: "m1" },
    { kind: "turn-end", at: "t10", finalText: "Fixed.", successful: true },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n"

  const msgs = projectAntigravityTranscript(raw, "antigravity:s1", (b) => [{ name: b.name }])
  assert.deepEqual(
    msgs.map((m) => [m.role, m.kind ?? "message", m.tools.length, m.text]),
    [
      ["user", "message", 0, "Fix it"],
      ["assistant", "message", 2, ""],
      ["assistant", "reasoning", 0, "Running the test suite to verify the fix.\n\nTests pass."],
      ["assistant", "message", 1, "Fixed."],
    ],
  )
})

test("antigravity-transcript: shaped TodoWrite and legacy raw update_steps both project onto TodoBlock rows", () => {
  const raw = [
    { kind: "user-message", at: "t0", text: "Plan and execute", synthetic: false },
    { kind: "turn-start", at: "t0" },
    { kind: "tool-call", at: "t1", id: "c1", name: "TodoWrite", input: { todos: [{ content: "Read config", status: "completed" }, { content: "Patch bridge", status: "in_progress" }] } },
    { kind: "tool-result", at: "t1", id: "c1", text: "" },
    // Recorded before antigravityToolShape mapped update_steps onto TodoWrite.
    { kind: "tool-call", at: "t2", id: "c2", name: "update_steps", input: { steps: [{ title: "Read config", status: "done" }, { title: "Patch bridge", status: "done" }, { title: "Verify", status: "pending" }] } },
    { kind: "tool-result", at: "t2", id: "c2", text: "" },
    { kind: "turn-end", at: "t3", successful: true },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n"

  const tools = projectAntigravityTranscript(raw, "antigravity:s1", opencodeToolCards).flatMap((m) => m.tools)
  assert.equal(tools.length, 2)
  assert.deepEqual(tools[0]!.todos, [
    { text: "Read config", status: "completed" },
    { text: "Patch bridge", status: "in_progress" },
  ])
  assert.equal(tools[0]!.status, "completed")
  assert.deepEqual(tools[1]!.todos, [
    { text: "Read config", status: "completed" },
    { text: "Patch bridge", status: "completed" },
    { text: "Verify", status: "pending" },
  ])
  assert.equal(tools[1]!.status, "completed")
})
