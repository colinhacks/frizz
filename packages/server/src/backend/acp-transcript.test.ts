import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AcpTranscriptWriter, acpOpenMessage, acpOpenToolCalls, acpTranscriptPath, acpTurnOpen, createAcpBackend, parseAcpLine, projectAcpTranscript, type AcpRecord } from "./acp-transcript.ts"
import { newTailState } from "../tailer.ts"

// One recorded turn, in the shape the bridge writes it (an opencode turn that wrote a file, ran a
// command, then answered), followed by a follow-up whose turn is still open.
const T = (s: number) => `2026-09-15T22:00:${String(s).padStart(2, "0")}.000Z`
const RECORDS: AcpRecord[] = [
  { kind: "acp-session", at: T(0), agent: { id: "opencode", name: "OpenCode", version: "1.18.29" }, acpSessionId: "ses_1", cwd: "/tmp/p", model: "opencode/big-pickle" },
  { kind: "user-message", at: T(1), text: "Create hello.txt and cat it.", synthetic: false },
  { kind: "turn-start", at: T(1) },
  { kind: "reasoning", at: T(2), text: "The user wants a file, then a cat." },
  { kind: "assistant-text", at: T(2), text: "I'll write the file first.", final: false, messageId: "m1" },
  { kind: "tool-call", at: T(3), id: "call_w", name: "write", input: { filePath: "/tmp/p/hello.txt", content: "hi" }, acp: { kind: "edit", title: "hello.txt", locations: ["/tmp/p/hello.txt"] } },
  { kind: "tool-result", at: T(4), id: "call_w", text: "Wrote file successfully." },
  { kind: "tool-call", at: T(4), id: "call_b", name: "bash", input: { command: "cat hello.txt", workdir: "/tmp/p" }, acp: { kind: "execute", title: "cat hello.txt" } },
  { kind: "tool-result", at: T(5), id: "call_b", text: "hi" },
  { kind: "assistant-text", at: T(6), text: "Done: the file", final: false, messageId: "m2" },
  { kind: "assistant-text", at: T(6), text: " contains `hi`.", final: true, messageId: "m2" },
  { kind: "context-usage", at: T(6), tokens: 14120, window: 200000 },
  { kind: "turn-end", at: T(6), finalText: "Done: the file contains `hi`.", successful: true },
  { kind: "user-message", at: T(9), text: "Now delete it.", synthetic: false },
  { kind: "turn-start", at: T(9) },
]
const RAW = RECORDS.map((r) => JSON.stringify(r)).join("\n") + "\n"

test("acp-transcript: parseAcpLine strips the transcript-only fields and skips the header", () => {
  assert.deepEqual(parseAcpLine(JSON.stringify(RECORDS[0])), [])
  assert.deepEqual(parseAcpLine(JSON.stringify(RECORDS[4])), [{ kind: "assistant-text", at: T(2), text: "I'll write the file first.", final: false }])
  assert.deepEqual(parseAcpLine(JSON.stringify(RECORDS[5])), [{ kind: "tool-call", at: T(3), id: "call_w", name: "write", input: { filePath: "/tmp/p/hello.txt", content: "hi" } }])
  assert.deepEqual(parseAcpLine("not json"), [])
  assert.deepEqual(parseAcpLine('{"kind":"something-new","at":"x"}'), [], "an unknown record kind is skipped, never thrown")
})

test("acp-transcript: the fold reaches idle with the final preview after the first turn, and in-flight after the follow-up", () => {
  const backend = createAcpBackend({ stateDir: "/tmp/state" })
  assert.equal(backend.transcriptPath("abc"), acpTranscriptPath("/tmp/state", "abc"))
  const s = newTailState("t", "s", "/x")
  const lines = RAW.split("\n")
  for (const line of lines.slice(0, 13)) backend.foldLine(s, line)
  assert.equal(s.model, "opencode/big-pickle", "the header pins the model the agent reported")
  assert.equal(s.turn, "idle")
  assert.equal(s.lastAssistant, "Done: the file contains `hi`.")
  assert.equal(s.lastAssistantAt, T(6))
  assert.equal(s.lastUserAt, T(1))
  assert.equal(s.firstUserText, "Create hello.txt and cat it.")
  for (const line of lines.slice(13)) backend.foldLine(s, line)
  assert.equal(s.turn, "in-flight")
  assert.equal(s.lastUserAt, T(9))
})

test("acp-transcript: the drawer projection — user bubble, reasoning, one assistant message with ordered parts, tool statuses", () => {
  const msgs = projectAcpTranscript(RAW, "acp:s")
  assert.deepEqual(msgs.map((m) => [m.role, m.kind ?? "message"]), [
    ["user", "message"], ["assistant", "reasoning"], ["assistant", "message"], ["user", "message"],
  ])
  assert.equal(msgs[0]!.text, "Create hello.txt and cat it.")
  assert.equal(msgs[0]!.sourceId, "acp:s:1")
  assert.equal(msgs[1]!.text, "The user wants a file, then a cat.")
  const a = msgs[2]!
  assert.deepEqual(a.parts.map((p) => p.kind), ["text", "tools", "text"])
  assert.equal(a.text, "I'll write the file first.\n\nDone: the file contains `hi`.", "two partial flushes of message m2 render as one text part")
  assert.deepEqual(a.tools.map((t) => [t.name, t.status, t.detail, t.output]), [
    ["write", "completed", "/tmp/p/hello.txt", "Wrote file successfully."],
    ["bash", "completed", "cat hello.txt", "hi"],
  ])
  assert.equal(a.tools[1]!.command, "cat hello.txt")
  assert.equal(a.tools[0]!.command, undefined)
  assert.match(a.tools[0]!.input ?? "", /hello\.txt/)
  assert.equal(msgs[3]!.text, "Now delete it.")
})

test("acp-transcript: a provider error closes the assistant message with the error attached; a synthetic user record is a wake", () => {
  const recs: AcpRecord[] = [
    { kind: "user-message", at: T(1), text: "go", synthetic: false },
    { kind: "turn-start", at: T(1) },
    { kind: "provider-error", at: T(2), error: { message: "Authentication required", code: "-32000" } },
    { kind: "turn-end", at: T(2), successful: false },
    { kind: "user-message", at: T(3), text: "Goal: keep going", synthetic: true },
  ]
  const msgs = projectAcpTranscript(recs.map((r) => JSON.stringify(r)).join("\n"))
  assert.equal(msgs.length, 3)
  assert.equal(msgs[1]!.providerError?.message, "Authentication required")
  assert.equal(msgs[2]!.wake, true)
})

test("acp-transcript: the writer creates the file under <stateDir>/acp on construction and appends one JSON line per record", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-transcript-"))
  const w = new AcpTranscriptWriter(acpTranscriptPath(stateDir, "sess-1"))
  assert.equal(readFileSync(w.path, "utf8"), "")
  w.append(RECORDS[0]!)
  w.append(RECORDS[1]!)
  const lines = readFileSync(w.path, "utf8").trim().split("\n")
  assert.equal(lines.length, 2)
  assert.equal(JSON.parse(lines[1]!).text, "Create hello.txt and cat it.")
})

test("acp-transcript: a tool-result carrying the target the call lacked names the file, not the tool", () => {
  // opencode's `tool_call` frame has neither rawInput nor locations; the completing tool_call_update
  // has both. Before this the drawer read "edited 1 file: write".
  const raw = [
    JSON.stringify({ kind: "user-message", at: T(0), text: "write it", synthetic: false }),
    JSON.stringify({ kind: "turn-start", at: T(0) }),
    JSON.stringify({ kind: "tool-call", at: T(1), id: "call_w", name: "write", input: {}, acp: { kind: "edit", title: "write", locations: [] } }),
    JSON.stringify({ kind: "tool-result", at: T(2), id: "call_w", text: "Wrote file successfully.", acp: { kind: "completed", locations: ["/repo/second.txt"], input: { filePath: "/repo/second.txt", content: "second" } } }),
    JSON.stringify({ kind: "turn-end", at: T(3), finalText: "done", successful: true }),
  ].join("\n") + "\n"
  const msgs = projectAcpTranscript(raw, "x")
  const call = msgs.find((m) => m.role === "assistant" && m.tools.length)!.tools[0]!
  assert.equal(call.name, "write")
  assert.equal(call.status, "completed")
  assert.equal(call.detail, "/repo/second.txt", "the path arrived with the result and replaced the tool's own name")
  // A call that already knew its target keeps it: a bash command is not overwritten by a location.
  const raw2 = [
    JSON.stringify({ kind: "tool-call", at: T(1), id: "call_b", name: "bash", input: { command: "cat x" }, acp: { kind: "execute", title: "bash", locations: [] } }),
    JSON.stringify({ kind: "tool-result", at: T(2), id: "call_b", text: "hi", acp: { kind: "completed", locations: ["/repo"] } }),
  ].join("\n") + "\n"
  assert.equal(projectAcpTranscript(raw2, "x")[0]!.tools[0]!.detail, "cat x")
})

test("acp-transcript: a provider error is its own message, so it stays drawn beside the turn's text", () => {
  const raw = ([
    { kind: "user-message", at: T(1), text: "go", synthetic: false },
    { kind: "turn-start", at: T(1) },
    { kind: "assistant-text", at: T(2), text: "Starting.", final: false, messageId: "m1" },
    { kind: "provider-error", at: T(3), error: { message: "agent connection closed" } },
    { kind: "turn-end", at: T(3), successful: false },
    { kind: "user-message", at: T(5), text: "again", synthetic: false },
  ] as AcpRecord[]).map((r) => JSON.stringify(r)).join("\n")
  const msgs = projectAcpTranscript(raw)
  assert.equal(msgs.length, 4)
  assert.equal(msgs[1]!.text, "Starting.")
  assert.equal(msgs[1]!.providerError, undefined)
  assert.equal(msgs[2]!.kind, "event", "the Codex projector's shape, which the web draws whatever the board says")
  assert.equal(msgs[2]!.text, "agent connection closed")
  assert.equal(msgs[2]!.providerError?.message, "agent connection closed")
})

test("acp-transcript: a later input replaces a path detail with the command, and an unknown call is ignored", () => {
  const raw = ([
    { kind: "tool-call", at: T(1), id: "c1", name: "shell", input: { cwd: "/tmp/p" }, acp: { kind: "execute", title: "shell", locations: ["/tmp/p"] } },
    { kind: "acp-tool-input", at: T(2), id: "gone", input: { command: "nope" } },
    { kind: "acp-tool-input", at: T(2), id: "c1", input: { command: "sleep 1", cwd: "/tmp/p" }, acp: { title: "sleep 1", locations: ["/tmp/p"] } },
    { kind: "tool-call", at: T(3), id: "c2", name: "subagent", input: {}, acp: { kind: "think", title: "subagent", locations: [] } },
    { kind: "acp-tool-input", at: T(4), id: "c2", input: { agent: "general", prompt: "read it" } },
  ] as AcpRecord[]).map((r) => JSON.stringify(r)).join("\n")
  const [msg] = projectAcpTranscript(raw)
  const [shell, sub] = msg!.tools
  assert.equal(shell!.detail, "sleep 1")
  assert.equal(shell!.command, "sleep 1")
  assert.equal(shell!.input, undefined)
  assert.equal(sub!.command, undefined)
  assert.match(sub!.input!, /read it/)
  assert.deepEqual(parseAcpLine(JSON.stringify({ kind: "acp-tool-input", at: T(2), id: "c1", input: {} })), [], "the fold never sees it")
})

// What a bridge asks of a transcript when it reattaches to a running agent, or finds its agent gone.

function file(lines: Array<Record<string, unknown> | string>): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "acp-transcript-"))
  const path = join(dir, "s1.jsonl")
  writeFileSync(path, lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n") + "\n")
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test("acp-transcript: a turn is open when the file's last turn marker is a start", () => {
  const open = file([{ kind: "turn-start", at: "t" }, { kind: "turn-end", at: "t", successful: true }, { kind: "user-message", at: "t", text: "go" }, { kind: "turn-start", at: "t" }, { kind: "assistant-text", at: "t", text: "working" }])
  const closed = file([{ kind: "turn-start", at: "t" }, { kind: "assistant-text", at: "t", text: 'the agent wrote "turn-start" in its answer' }, { kind: "turn-end", at: "t", successful: true }, { kind: "acp-note", at: "t", text: "after" }])
  const empty = file([])
  try {
    assert.equal(acpTurnOpen(open.path), true)
    assert.equal(acpTurnOpen(closed.path), false)
    assert.equal(acpTurnOpen(empty.path), false)
    assert.equal(acpTurnOpen(join(tmpdir(), "no-such-transcript.jsonl")), false)
  } finally { open.cleanup(); closed.cleanup(); empty.cleanup() }
})

test("acp-transcript: the last turn marker is found however far back it is, and across multi-byte text", () => {
  // The file is read from its end, 64KB at first. Here the marker is megabytes back, and the windows
  // open in the middle of lines made of three-byte characters.
  const filler = { kind: "assistant-text", at: "t", text: "世界".repeat(3_000) }
  const longTurn = file([{ kind: "turn-start", at: "t" }, { kind: "turn-end", at: "t", successful: true }, { kind: "turn-start", at: "t" }, ...Array.from({ length: 200 }, () => filler)])
  const longAfter = file([{ kind: "turn-start", at: "t" }, { kind: "turn-end", at: "t", successful: true }, ...Array.from({ length: 200 }, () => filler)])
  try {
    assert.equal(acpTurnOpen(longTurn.path), true)
    assert.equal(acpTurnOpen(longAfter.path), false)
  } finally { longTurn.cleanup(); longAfter.cleanup() }
})

test("acp-transcript: the calls a file leaves open are those with no result, with what the bridge knew of each", () => {
  const f = file([
    { kind: "turn-start", at: "t" },
    { kind: "tool-call", at: "t", id: "done-1", name: "bash", input: { command: "ls" }, acp: { kind: "execute", title: "ls" } },
    { kind: "tool-result", at: "t", id: "done-1", text: "a" },
    "not a record at all",
    { kind: "tool-call", at: "t", id: "open-1", name: "bash", input: { cwd: "/p" }, acp: { kind: "execute", title: "bash" } },
    { kind: "acp-tool-input", at: "t", id: "open-1", input: { command: "sleep 600", cwd: "/p" }, acp: { title: "sleep 600", locations: ["/p"] } },
    { kind: "tool-call", at: "t", id: "open-2", name: "tool", input: {} },
  ])
  try {
    assert.deepEqual(acpOpenToolCalls(f.path), [
      { id: "open-1", kind: "execute", title: "sleep 600", locations: ["/p"], input: { command: "sleep 600", cwd: "/p" } },
      { id: "open-2", input: {} },
    ])
    assert.deepEqual(acpOpenToolCalls(join(tmpdir(), "no-such-transcript.jsonl")), [])
  } finally { f.cleanup() }
})

test("acp-transcript: the message an open turn was in the middle of is its pieces since the last call or steer", () => {
  const piece = (text: string, messageId?: string) => ({ kind: "assistant-text", at: "t", text, final: false, ...(messageId ? { messageId } : {}) })
  const midAnswer = file([{ kind: "turn-start", at: "t" }, piece("before the call", "m1"), { kind: "tool-call", at: "t", id: "c1", name: "bash", input: {} }, { kind: "tool-result", at: "t", id: "c1", text: "" }, piece("```do", "m2"), piece("ne\n- it", "m2")])
  const newMessage = file([{ kind: "turn-start", at: "t" }, piece("first", "m1"), piece("second", "m2")])
  const noIds = file([{ kind: "turn-start", at: "t" }, piece("a"), piece("b")])
  const afterCall = file([{ kind: "turn-start", at: "t" }, piece("commentary", "m1"), { kind: "tool-call", at: "t", id: "c1", name: "bash", input: {} }])
  const afterSteer = file([{ kind: "turn-start", at: "t" }, piece("counting", "m1"), { kind: "user-message", at: "t", text: "stop", synthetic: false }])
  const closed = file([{ kind: "turn-start", at: "t" }, piece("done", "m1"), { kind: "turn-end", at: "t", successful: true, finalText: "done" }])
  try {
    assert.deepEqual(acpOpenMessage(midAnswer.path), { messageId: "m2", text: "```done\n- it" })
    assert.deepEqual(acpOpenMessage(newMessage.path), { messageId: "m2", text: "second" })
    assert.deepEqual(acpOpenMessage(noIds.path), { text: "ab" })
    assert.equal(acpOpenMessage(afterCall.path), undefined)
    assert.equal(acpOpenMessage(afterSteer.path), undefined)
    assert.equal(acpOpenMessage(closed.path), undefined)
    assert.equal(acpOpenMessage(join(tmpdir(), "no-such-transcript.jsonl")), undefined)
  } finally { for (const f of [midAnswer, newMessage, noIds, afterCall, afterSteer, closed]) f.cleanup() }
})

test("acp-transcript: reasoning steps within a turn coalesce into one block without splitting tool runs", () => {
  const raw = ([
    { kind: "user-message", at: T(1), text: "audit the docs", synthetic: false },
    { kind: "turn-start", at: T(1) },
    { kind: "reasoning", at: T(2), text: "First, inspect the directory." },
    { kind: "tool-call", at: T(2), id: "c1", name: "Read", input: { file_path: "/p/a.md" } },
    { kind: "tool-result", at: T(3), id: "c1", text: "ok" },
    // Blank reasoning must neither emit a row nor break the tool batch.
    { kind: "reasoning", at: T(3), text: "   \r\n  " },
    { kind: "reasoning", at: T(4), text: "Now check the second file.\r\n" },
    { kind: "tool-call", at: T(4), id: "c2", name: "Read", input: { file_path: "/p/b.md" } },
    { kind: "tool-result", at: T(5), id: "c2", text: "ok" },
    { kind: "reasoning", at: T(6), text: "Ready to summarize." },
    { kind: "assistant-text", at: T(6), text: "All good.", final: true, messageId: "m1" },
    { kind: "turn-end", at: T(6), finalText: "All good.", successful: true },
    // A new turn starts a fresh reasoning block.
    { kind: "user-message", at: T(8), text: "now check c.md", synthetic: false },
    { kind: "turn-start", at: T(8) },
    { kind: "reasoning", at: T(9), text: "Turn two thought." },
    { kind: "assistant-text", at: T(9), text: "Checked.", final: true, messageId: "m2" },
    { kind: "turn-end", at: T(9), finalText: "Checked.", successful: true },
  ] as AcpRecord[]).map((r) => JSON.stringify(r)).join("\n")

  const msgs = projectAcpTranscript(raw, "acp:s")
  assert.deepEqual(msgs.map((m) => [m.role, m.kind ?? "message"]), [
    ["user", "message"],
    ["assistant", "reasoning"],
    ["assistant", "message"],
    ["user", "message"],
    ["assistant", "reasoning"],
    ["assistant", "message"],
  ])
  assert.equal(msgs[1]!.text, "First, inspect the directory.\n\nNow check the second file.\n\nReady to summarize.")
  assert.equal(msgs[1]!.sourceId, "acp:s:2")
  assert.equal(msgs[2]!.tools.length, 2, "both tool calls stay in one message/tools part")
  assert.deepEqual(msgs[2]!.parts.map((p) => p.kind), ["tools", "text"])
  assert.equal(msgs[2]!.text, "All good.")
  assert.equal(msgs[4]!.text, "Turn two thought.", "the next turn opens a fresh reasoning block")
})

test("acp-transcript: a pre-reasoning tool call closes on the first thought, and a provider error or new message boundary resets cleanly", () => {
  const raw = ([
    { kind: "user-message", at: T(1), text: "go", synthetic: false },
    { kind: "turn-start", at: T(1) },
    { kind: "tool-call", at: T(2), id: "c0", name: "Bash", input: { command: "ls" } },
    { kind: "tool-result", at: T(2), id: "c0", text: "a" },
    { kind: "reasoning", at: T(3), text: "Thought one." },
    { kind: "tool-call", at: T(3), id: "c1", name: "Bash", input: { command: "pwd" } },
    { kind: "tool-result", at: T(4), id: "c1", text: "/p" },
    { kind: "reasoning", at: T(4), text: "Thought two." },
    { kind: "tool-call", at: T(5), id: "c2", name: "Bash", input: { command: "date" } },
    { kind: "tool-result", at: T(5), id: "c2", text: "now" },
    { kind: "assistant-text", at: T(6), text: "First note.", final: false, messageId: "m1" },
    { kind: "reasoning", at: T(6), text: "Thought three." },
    { kind: "assistant-text", at: T(7), text: "Second note.", final: true, messageId: "m2" },
    { kind: "provider-error", at: T(8), error: { message: "boom" } },
    { kind: "reasoning", at: T(9), text: "After error." },
    { kind: "assistant-text", at: T(9), text: "Recovered.", final: true, messageId: "m3" },
  ] as AcpRecord[]).map((r) => JSON.stringify(r)).join("\n")

  const msgs = projectAcpTranscript(raw, "acp:s")
  assert.deepEqual(msgs.map((m) => [m.role, m.kind ?? "message"]), [
    ["user", "message"],
    ["assistant", "message"], // c0 before first reasoning
    ["assistant", "reasoning"], // Thought one + two + three
    ["assistant", "message"], // c1 + c2 + First note + Second note
    ["assistant", "event"], // provider-error
    ["assistant", "reasoning"], // After error
    ["assistant", "message"], // Recovered
  ])
  assert.equal(msgs[1]!.tools.length, 1)
  assert.equal(msgs[2]!.text, "Thought one.\n\nThought two.\n\nThought three.")
  assert.equal(msgs[3]!.tools.length, 2, "tools after the first thought stay coalesced")
  assert.equal(msgs[3]!.text, "First note.\n\nSecond note.", "distinct messageIds separated by a coalesced thought keep a paragraph break")
  assert.equal(msgs[5]!.text, "After error.", "provider-error resets turnReasoning")

  // Id-less text records separated by an absorbed thought also get a paragraph break, while two
  // chunks sharing one messageId still concatenate raw.
  const idlessRaw = ([
    { kind: "user-message", at: T(1), text: "go", synthetic: false },
    { kind: "turn-start", at: T(1) },
    { kind: "reasoning", at: T(2), text: "Plan." },
    { kind: "assistant-text", at: T(2), text: "First note.", final: false },
    { kind: "reasoning", at: T(3), text: "Thinking." },
    { kind: "assistant-text", at: T(3), text: "Second note.", final: false },
    { kind: "reasoning", at: T(4), text: "Still streaming." },
    { kind: "assistant-text", at: T(4), text: "Part A", final: false, messageId: "same" },
    { kind: "reasoning", at: T(5), text: "Mid-stream thought." },
    { kind: "assistant-text", at: T(5), text: " + Part B", final: true, messageId: "same" },
  ] as AcpRecord[]).map((r) => JSON.stringify(r)).join("\n")
  const idlessMsgs = projectAcpTranscript(idlessRaw, "acp:idless")
  assert.equal(idlessMsgs[1]!.text, "Plan.\n\nThinking.\n\nStill streaming.\n\nMid-stream thought.")
  assert.equal(idlessMsgs[2]!.text, "First note.\n\nSecond note.\n\nPart A + Part B")
})

test("acp-transcript: acp-plan renders as a completed TodoBlock checklist and is ignored by the fold", () => {
  const planRec: AcpRecord = {
    kind: "acp-plan",
    at: T(2),
    entries: [
      { content: "Inspect diff", status: "completed", priority: "high" },
      { content: "Wire ACP plan", status: "in_progress" },
      { content: "Run tests", status: "pending" },
    ],
  }
  assert.deepEqual(parseAcpLine(JSON.stringify(planRec)), [], "the fold never sees acp-plan")

  const raw = ([
    { kind: "user-message", at: T(1), text: "ship it", synthetic: false },
    { kind: "turn-start", at: T(1) },
    { kind: "assistant-text", at: T(1), text: "Starting.", final: false, messageId: "m1" },
    planRec,
    { kind: "acp-plan", at: T(3), entries: [] },
    { kind: "assistant-text", at: T(4), text: "Finished.", final: true, messageId: "m2" },
    { kind: "turn-end", at: T(4), finalText: "Finished.", successful: true },
  ] as AcpRecord[]).map((r) => JSON.stringify(r)).join("\n")

  const msgs = projectAcpTranscript(raw, "acp:s")
  assert.equal(msgs.length, 2)
  const a = msgs[1]!
  assert.deepEqual(a.parts.map((p) => p.kind), ["text", "tools", "text"])
  assert.equal(a.text, "Starting.\n\nFinished.")
  assert.equal(a.tools.length, 2)
  assert.deepEqual(a.tools[0], {
    name: "Todos",
    status: "completed",
    todos: [
      { text: "Inspect diff", status: "completed" },
      { text: "Wire ACP plan", status: "in_progress" },
      { text: "Run tests", status: "pending" },
    ],
  })
  assert.deepEqual(a.tools[1], { name: "Todos", status: "completed", todos: [] })
})
