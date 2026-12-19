import { test } from "node:test"
import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import {
  antigravityHomeForProfile,
  antigravityNativeTranscriptPath,
  createAntigravitySubAgentTracker,
  formatAntigravitySubAgentCell,
  parseNativeSystemMessage,
  parseNativeToolArgs,
  projectAntigravityNativeTranscript,
  stripAntigravityModelEffort,
  type AntigravityRetireStatus,
  type AntigravitySubAgentProgress,
} from "./antigravity-subagents.ts"
import { createAntigravityBackend, antigravityTranscriptPath } from "./backend/antigravity-transcript.ts"
import { createTailer } from "./tailer.ts"
import { Bus } from "./bus.ts"
import { createStorage } from "./storage.ts"
import { readSubAgentContextUsage } from "./subagent-facts.ts"
import { opencodeToolCards, projectTranscriptAgentLifecycles, readAntigravityChildTranscript } from "./transcript.ts"

function withTmp(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "frizz-agy-subagents-"))
  try {
    fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function writeJsonl(path: string, records: unknown[]): void {
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, records.map((r) => JSON.stringify(r)).join("\n") + "\n")
}

function appendJsonl(path: string, records: unknown[]): void {
  appendFileSync(path, records.map((r) => JSON.stringify(r)).join("\n") + "\n")
}

function sysEnvelope(sender: string, timestamp: string, body: string): string {
  return [
    "The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.",
    "",
    "<SYSTEM_MESSAGE>",
    `[Message] timestamp=${timestamp} sender=${sender} priority=MESSAGE_PRIORITY_HIGH content=${body}`,
    "</SYSTEM_MESSAGE>",
  ].join("\n")
}

function createdSubAgentContent(cid: string, outputFile: string): string {
  return [
    "Created At: 2026-12-10T21:24:49-08:00",
    "Completed At: 2026-12-10T21:24:54-08:00",
    "Created the following subagent:",
    JSON.stringify({ conversationId: cid, logAbsoluteUri: pathToFileURL(outputFile).href }, null, 2),
    "The subagent will send you a message when it has completed its task.",
  ].join("\n")
}

test("antigravity-subagents: profile formatting strips raw self/inherit and parses model + effort", () => {
  assert.equal(formatAntigravitySubAgentCell({ typeName: "self", model: "inherit" }), undefined)
  assert.equal(formatAntigravitySubAgentCell({ typeName: "self", parentModel: "gemini-4-neon" }), "gemini-4-neon")
  assert.equal(formatAntigravitySubAgentCell({ typeName: "self", parentModel: "gemini-4-neon", observedModel: "gemini-4-neon-high" }), "gemini-4-neon/high")
  assert.equal(formatAntigravitySubAgentCell({ typeName: "research", model: "inherit", observedModel: "gemini-3.8-flash-low" }), "research gemini-3.8-flash/low")
  assert.equal(formatAntigravitySubAgentCell({ typeName: "self", observedModel: "claude-opus-5-5-xhigh" }), "claude-opus-5-5/xhigh")
  assert.equal(formatAntigravitySubAgentCell({ typeName: "self", observedModel: "gemini-pro-orchestrator-neon" }), "gemini-pro-orchestrator-neon")
  assert.equal(stripAntigravityModelEffort("gemini-4-neon-high"), "gemini-4-neon")
  assert.equal(stripAntigravityModelEffort("gemini-pro-orchestrator-neon"), "gemini-pro-orchestrator-neon")
})

test("antigravity-subagents: parses native tool args (including truncated JSON strings) and system envelopes", () => {
  assert.deepEqual(
    parseNativeToolArgs({
      CommandLine: '"git status"',
      WaitMsBeforeAsync: "10000",
      IsDaemon: "true",
      Edits: '[{"Target":"a","Replacement":"b"}]',
      Truncated: '"line1\\nline2\\n\\"quoted\\"\\n<truncated 120 bytes>',
    }),
    {
      CommandLine: "git status",
      WaitMsBeforeAsync: 10000,
      IsDaemon: true,
      Edits: [{ Target: "a", Replacement: "b" }],
      Truncated: 'line1\nline2\n"quoted"\n<truncated 120 bytes>',
    },
  )

  const parsed = parseNativeSystemMessage(sysEnvelope("child-123", "2026-12-11T05:38:24Z", "Completed overhaul.\nAll checks pass."))
  assert.deepEqual(parsed, {
    sender: "child-123",
    timestamp: "2026-12-11T05:38:24Z",
    body: "Completed overhaul.\nAll checks pass.",
  })
})

test("antigravity-subagents: tracks parallel spawns out of order, live progress, background tasks, completion, and resurrection", () => {
  withTmp((dir) => {
    const agyHome = join(dir, "agy-home")
    const parentCid = "parent-uuid-1"
    const childA = "child-uuid-a"
    const childB = "child-uuid-b"
    const parentNative = antigravityNativeTranscriptPath(agyHome, parentCid)
    const childAPath = antigravityNativeTranscriptPath(agyHome, childA)
    const childBPath = antigravityNativeTranscriptPath(agyHome, childB)

    const live = new Map<string, { label: string; startedAt: string; subagentType?: string; outputFile?: string; taskId?: string; progress?: AntigravitySubAgentProgress }>()
    const retired = new Map<string, { status: AntigravityRetireStatus; finishedAt?: string; subagentType?: string; outputFile?: string; taskId?: string }>()
    const tracker = createAntigravitySubAgentTracker({
      antigravityHome: agyHome,
      sink: {
        setLive(id, entry) {
          retired.delete(id)
          live.set(id, entry)
        },
        retire(id, finishedAt, status, extra) {
          live.delete(id)
          retired.set(id, { status, finishedAt, ...extra })
        },
      },
    })

    // Parent session starts and dispatches TWO parallel subagents (A then B) with legacy `self`.
    tracker.onLine(JSON.stringify({ kind: "acp-session", at: "2026-12-11T05:24:00Z", agent: { id: "antigravity" }, acpSessionId: parentCid, cwd: dir, model: "gemini-4-neon" }))
    tracker.onLine(JSON.stringify({ kind: "tool-call", at: "2026-12-11T05:24:54Z", id: "call_a", name: "Agent", input: { description: "Builder A", prompt: "Build feature Alpha in detail", subagent_type: "self" } }))
    tracker.onLine(JSON.stringify({ kind: "tool-call", at: "2026-12-11T05:24:54Z", id: "call_b", name: "Agent", input: { description: "Researcher B", prompt: "Research Beta benchmarks thoroughly", subagent_type: "research", model: "inherit" } }))
    tracker.onLine(JSON.stringify({ kind: "tool-result", at: "2026-12-11T05:24:54Z", id: "call_a", text: "" }))
    tracker.onLine(JSON.stringify({ kind: "tool-result", at: "2026-12-11T05:24:54Z", id: "call_b", text: "" }))

    assert.equal(live.size, 2)
    assert.equal(live.get("call_a")?.subagentType, "gemini-4-neon")
    assert.equal(live.get("call_b")?.subagentType, "research gemini-4-neon")

    // Child B's native spawn result arrives FIRST in parent native transcript (out of order!).
    writeJsonl(childBPath, [
      { step_index: 0, type: "SYSTEM_MESSAGE", status: "DONE", created_at: "2026-12-11T05:24:55Z", content: sysEnvelope(parentCid, "2026-12-11T05:24:55Z", "Research Beta benchmarks thoroughly") },
      { step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", created_at: "2026-12-11T05:24:56Z", model: "gemini-3.8-flash-low", tool_calls: [{ name: "read_file", args: { Path: '"/repo/bench.ts"' } }] },
    ])
    writeJsonl(childAPath, [
      { step_index: 0, type: "SYSTEM_MESSAGE", status: "DONE", created_at: "2026-12-11T05:24:55Z", content: sysEnvelope(parentCid, "2026-12-11T05:24:55Z", "Build feature Alpha in detail") },
      { step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", created_at: "2026-12-11T05:24:56Z", model: "gemini-4-neon-high", tool_calls: [{ name: "run_command", args: { CommandLine: '"npm run build"', toolSummary: '"Building site"' } }] },
      // Background task running inside child A — child rests waiting for it and must STAY live.
      { step_index: 2, type: "GENERIC", status: "RUNNING", created_at: "2026-12-11T05:25:01Z", content: `Created At: 2026-12-10T21:25:01-08:00\nTool is running as a background task with task id: ${childA}/task-2` },
      { step_index: 3, type: "PLANNER_RESPONSE", status: "DONE", created_at: "2026-12-11T05:25:02Z", model: "gemini-4-neon-high", content: "Waiting for build to complete." },
    ])
    writeJsonl(parentNative, [
      { step_index: 1, type: "GENERIC", status: "DONE", created_at: "2026-12-11T05:24:55Z", content: createdSubAgentContent(childB, childBPath) },
      { step_index: 2, type: "GENERIC", status: "DONE", created_at: "2026-12-11T05:24:55Z", content: createdSubAgentContent(childA, childAPath) },
    ])

    tracker.poll(Date.parse("2026-12-11T05:25:10Z"))

    // Prompt matching correlated each call to the exact right conversationId despite swapped order.
    assert.equal(live.get("call_a")?.taskId, childA)
    assert.equal(live.get("call_a")?.outputFile, childAPath)
    assert.equal(live.get("call_a")?.subagentType, "gemini-4-neon/high")
    assert.equal(live.get("call_a")?.progress?.toolUses, 1)
    assert.equal(live.get("call_a")?.progress?.activityDetail, "Building site")

    assert.equal(live.get("call_b")?.taskId, childB)
    assert.equal(live.get("call_b")?.outputFile, childBPath)
    assert.equal(live.get("call_b")?.subagentType, "research gemini-3.8-flash/low")

    // Child A's background task completes and child A reports back to parent.
    appendJsonl(childAPath, [
      { step_index: 4, type: "SYSTEM_MESSAGE", status: "DONE", created_at: "2026-12-11T05:28:00Z", content: sysEnvelope(`${childA}/task-2`, "2026-12-11T05:28:00Z", "Task finished") },
      { step_index: 5, type: "PLANNER_RESPONSE", status: "DONE", created_at: "2026-12-11T05:28:05Z", model: "gemini-4-neon-high", tool_calls: [{ name: "send_message", args: { Recipient: JSON.stringify(parentCid), Message: '"Done"' } }] },
      { step_index: 6, type: "GENERIC", status: "DONE", created_at: "2026-12-11T05:28:05Z", content: `Message sent to "${parentCid}".` },
      { step_index: 7, type: "PLANNER_RESPONSE", status: "DONE", created_at: "2026-12-11T05:28:06Z", model: "gemini-4-neon-high", content: "Reported." },
    ])
    appendJsonl(parentNative, [
      { step_index: 3, type: "SYSTEM_MESSAGE", status: "DONE", created_at: "2026-12-11T05:28:05Z", content: sysEnvelope(childA, "2026-12-11T05:28:05Z", "Done") },
    ])

    tracker.poll(Date.parse("2026-12-11T05:28:10Z"))
    assert.equal(live.has("call_a"), false)
    assert.equal(retired.get("call_a")?.status, "completed")
    assert.equal(retired.get("call_a")?.subagentType, "gemini-4-neon/high")
    assert.equal(live.has("call_b"), true)

    // Parent revives child A via send_message -> child A goes live again and ignores step 7's old DONE.
    tracker.onLine(JSON.stringify({ kind: "tool-call", at: "2026-12-11T05:29:00Z", id: "call_sm", name: "SendMessage", input: { to: childA, message: "One more tweak" } }))
    tracker.poll(Date.parse("2026-12-11T05:29:05Z"))
    assert.equal(live.has("call_a"), true)

    // Server restart kills all remaining live children.
    appendJsonl(parentNative, [
      { step_index: 4, type: "SYSTEM_MESSAGE", status: "DONE", created_at: "2026-12-11T05:30:00Z", content: sysEnvelope("system", "2026-12-11T05:30:00Z", "[Notice] All your subagents and background tasks have been stopped due to server restart.") },
    ])
    tracker.poll(Date.parse("2026-12-11T05:30:05Z"))
    assert.equal(live.size, 0)
    assert.equal(retired.get("call_a")?.status, "killed")
    assert.equal(retired.get("call_b")?.status, "killed")
  })
})

test("antigravity-subagents: projects native child transcript into clean Frizz messages, diffs, reports, and settled bg tasks", () => {
  const parentCid = "parent-uuid-9"
  const childCid = "child-uuid-9"
  const raw = [
    { step_index: 0, type: "SYSTEM_MESSAGE", status: "DONE", created_at: "2026-12-11T05:24:54Z", content: sysEnvelope(parentCid, "2026-12-11T05:24:54Z", "Overhaul the page.") },
    {
      step_index: 1,
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-11T05:24:55Z",
      model: "gemini-4-neon-high",
      input_tokens: 40000,
      cache_read_tokens: 12000,
      thinking: "I'm thinking through how to approach this.\n\nEditing the styles first.",
      tool_calls: [
        { name: "edit_file", args: { Path: '"/repo/a.css"', Edits: JSON.stringify([{ Target: "red", Replacement: "blue" }, { Target: "1px", Replacement: "2px" }]) } },
        { name: "run_command", args: { CommandLine: '"npm run build"', toolSummary: '"Building"' } },
      ],
    },
    { step_index: 2, type: "GENERIC", status: "DONE", created_at: "2026-12-11T05:24:56Z", content: "Created At: t\nCompleted At: t\nApplied 2 edits." },
    { step_index: 3, type: "GENERIC", status: "RUNNING", created_at: "2026-12-11T05:24:56Z", content: `Created At: t\nTool is running as a background task with task id: ${childCid}/task-3` },
    { step_index: 4, type: "SYSTEM_MESSAGE", status: "DONE", created_at: "2026-12-11T05:25:10Z", content: sysEnvelope(`${childCid}/task-3`, "2026-12-11T05:25:10Z", "Task finished\nCommand exited with code 0.") },
    {
      step_index: 5,
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-11T05:25:12Z",
      model: "gemini-4-neon-high",
      tool_calls: [{ name: "send_message", args: { Recipient: JSON.stringify(parentCid), Message: '"All done!"' } }],
    },
    { step_index: 6, type: "GENERIC", status: "DONE", created_at: "2026-12-11T05:25:12Z", content: `Message sent to "${parentCid}".` },
    { step_index: 7, type: "PLANNER_RESPONSE", status: "DONE", created_at: "2026-12-11T05:25:13Z", model: "gemini-4-neon-high", content: "Reported completion." },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n"

  const msgs = projectAntigravityNativeTranscript(raw, "antigravity-child:test", opencodeToolCards)
  assert.equal(msgs[0]?.role, "user")
  assert.equal(msgs[0]?.text, "Overhaul the page.")
  assert.equal(msgs[1]?.kind, "reasoning")
  assert.equal(msgs[1]?.text, "Editing the styles first.")
  // MultiEdit fanned out to 2 Edit cards + 1 Bash card that settled to completed when task-3 finished!
  const step1Tools = msgs[2]?.tools ?? []
  assert.equal(step1Tools.filter((t) => t.name === "MultiEdit" || t.edit).length, 2)
  const bash = step1Tools.find((t) => t.name === "Bash")
  assert.equal(bash?.status, "completed")
  assert.equal(bash?.exitCode, 0)
  // Background task wake
  assert.equal(msgs[3]?.wake, true)
  // send_message to parent normalized to `sendTo: "main"` so SubAgentSheet renders "Reported"
  const reportMsg = msgs[4]
  assert.equal(reportMsg?.tools[0]?.sendTo, "main")
  assert.equal(reportMsg?.tools[0]?.sendBody, "All done!")
  assert.equal(reportMsg?.text, "Reported completion.")
})

test("antigravity-subagents: tailer integration surfaces live sub-agent, context window, child transcript, and lifecycle overlay", () => {
  withTmp((dir) => {
    const stateDir = join(dir, "state")
    const agyHome = join(dir, "agy-home")
    const sessionId = "agy-sess-1"
    const parentCid = "parent-cid-1"
    const childCid = "child-cid-1"
    const frizzTranscript = antigravityTranscriptPath(stateDir, sessionId)
    const parentNative = antigravityNativeTranscriptPath(agyHome, parentCid)
    const childNative = antigravityNativeTranscriptPath(agyHome, childCid)

    writeJsonl(frizzTranscript, [
      { kind: "acp-session", at: "2026-12-11T05:24:00Z", agent: { id: "antigravity" }, acpSessionId: parentCid, cwd: dir, model: "gemini-4-neon" },
      { kind: "user-message", at: "2026-12-11T05:24:01Z", text: "Do the overhaul", synthetic: false },
      { kind: "turn-start", at: "2026-12-11T05:24:01Z" },
      { kind: "context-usage", at: "2026-12-11T05:24:50Z", tokens: 100000, window: 1048576 },
      { kind: "tool-call", at: "2026-12-11T05:24:54Z", id: "call_builder", name: "Agent", input: { description: "Swiss Press Builder", prompt: "Overhaul /deslop", subagent_type: "self" } },
      { kind: "tool-result", at: "2026-12-11T05:24:54Z", id: "call_builder", text: "" },
      { kind: "turn-end", at: "2026-12-11T05:24:55Z", finalText: "Working on it.", successful: true },
    ])
    writeJsonl(childNative, [
      { step_index: 0, type: "SYSTEM_MESSAGE", status: "DONE", created_at: "2026-12-11T05:24:55Z", content: sysEnvelope(parentCid, "2026-12-11T05:24:55Z", "Overhaul /deslop") },
      { step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", created_at: "2026-12-11T05:25:00Z", model: "gemini-4-neon-high", input_tokens: 5000, cache_read_tokens: 200000, tool_calls: [{ name: "read_file", args: { Path: '"/repo/page.tsx"' } }] },
    ])
    writeJsonl(parentNative, [
      { step_index: 1, type: "GENERIC", status: "DONE", created_at: "2026-12-11T05:24:55Z", content: createdSubAgentContent(childCid, childNative) },
    ])

    const storage = createStorage(join(dir, "db.sqlite"), "p1")
    try {
      storage.upsertSession({
        slug: "marketing",
        session_id: sessionId,
        thread_name: "frizz-marketing",
        backend: "antigravity",
        model: "antigravity:gemini-4-neon",
        effort: "high",
        spawned_at: "2026-12-11T05:24:00Z",
        last_read_at: null,
        unread: 0,
        exited: 0,
        archived: 0,
        rested_at: null,
        title_auto: 0,
        title: "Marketing",
        state: null,
        meta: null,
        seen_at: null,
        transcript_id: null,
      })
      storage.setBackend("marketing", "antigravity")
      const backend = createAntigravityBackend({ stateDir })
      const nowMs = Date.parse("2026-12-11T05:26:00Z")
      const tailer = createTailer({
        project: { id: "p1", name: "demo", dir, stateDir, runtimeDir: stateDir, dbPath: join(dir, "db.sqlite") } as never,
        storage,
        bus: new Bus(),
        backendFor: () => backend,
        sessionLogDir: join(dir, "logs"),
        antigravityHome: agyHome,
        now: () => nowMs,
        onChange: () => {},
      })
      tailer.tick()

      // Live in board telemetry (artifact bar + sidebar + ops strip)
      const tele = tailer.get("marketing")
      assert.equal(tele?.subAgents.length, 1)
      assert.equal(tele?.subAgents[0]?.id, "call_builder")
      assert.equal(tele?.subAgents[0]?.label, "Swiss Press Builder")
      assert.equal(tele?.subAgents[0]?.state, "running")
      assert.equal(tele?.subAgents[0]?.subagentType, "gemini-4-neon/high")
      assert.equal(tele?.subAgents[0]?.taskId, childCid)

      // Lookup & child transcript & context window all work while running
      const info = tailer.subAgent("marketing", "call_builder")
      assert.equal(info?.state, "running")
      assert.equal(info?.outputFormat, "antigravity")
      assert.equal(info?.outputFile, childNative)
      const usage = readSubAgentContextUsage(info!.outputFile!, info!.outputFormat)
      assert.deepEqual(usage, { tokens: 205000, model: "gemini-4-neon-high" })
      assert.equal(tailer.subAgentContextWindow?.("marketing", usage!.model!), 1048576)
      assert.equal(readAntigravityChildTranscript(info!.outputFile!).length, 2)

      // Complete the child and verify retirement + AgentBlock lifecycle overlay
      appendJsonl(parentNative, [
        { step_index: 2, type: "SYSTEM_MESSAGE", status: "DONE", created_at: "2026-12-11T05:38:54Z", content: sysEnvelope(childCid, "2026-12-11T05:38:54Z", "Finished!") },
      ])
      tailer.tick()
      assert.equal(tailer.get("marketing")?.subAgents.length, 0)
      const doneInfo = tailer.subAgent("marketing", "call_builder")
      assert.equal(doneInfo?.state, "done")
      assert.equal(doneInfo?.outcome, "completed")
      assert.equal(doneInfo?.subagentType, "gemini-4-neon/high")

      // Lifecycle projection replaces empty profile / missing elapsed on the Agent card
      const [projected] = projectTranscriptAgentLifecycles(
        [{
          role: "assistant",
          text: "",
          tools: [{ name: "Agent", detail: "Swiss Press Builder", prompt: "Overhaul /deslop", agentId: "call_builder", status: "completed" }],
          parts: [{ kind: "tools", tools: [{ name: "Agent", detail: "Swiss Press Builder", prompt: "Overhaul /deslop", agentId: "call_builder", status: "completed" }] }],
        }],
        (id) => tailer.subAgent("marketing", id),
      )
      assert.equal(projected?.tools[0]?.subagentType, "gemini-4-neon/high")
      assert.equal(projected?.tools[0]?.agentStatus, "completed")
      assert.equal(projected?.tools[0]?.agentElapsedMs, 14 * 60_000)
    } finally {
      storage.close()
    }
  })
})

test("antigravity-subagents: resolves native brain paths under named accountDir profiles", () => {
  assert.equal(
    antigravityHomeForProfile("took-11111111-2222-3333-4444-555555555555", "/Users/me"),
    "/Users/me/.gemini/took-11111111-2222-3333-4444-555555555555",
  )
  assert.equal(
    antigravityHomeForProfile("../escape", "/Users/me"),
    antigravityHomeForProfile(undefined, "/Users/me"),
  )
  const watchedPaths: string[] = []
  const tracker = createAntigravitySubAgentTracker({
    sink: { setLive: () => {}, retire: () => {} },
    readAppended: (p) => { watchedPaths.push(p); return undefined },
  })
  tracker.onLine(JSON.stringify({
    kind: "acp-session",
    at: "2026-12-19T12:00:00Z",
    agent: { id: "antigravity" },
    acpSessionId: "cid-profile-1",
    cwd: "/repo",
    accountDir: "took-11111111-2222-3333-4444-555555555555",
  }))
  tracker.poll(Date.now())
  assert.equal(watchedPaths.length, 1)
  assert.match(watchedPaths[0]!, /\.gemini\/took-11111111-2222-3333-4444-555555555555\/brain\/cid-profile-1\/\.system_generated\/logs\/transcript\.jsonl$/)
})
