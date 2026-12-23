// THE HANDOFF DIGEST (handoff-digest.ts) over real projections of each harness's transcript: Claude JSONL
// as Claude Code writes it, a recorded Codex rollout, and an OpenCode session folded from recorded events.
// What each pins is a promise the takeover's reply makes to the new worker.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { DISPATCH_TASK_BANNER_MARKER, spawnedThreadFooter, wakeDeliveryToken, type TranscriptMessage } from "@frizz/shared"
import { buildHandoffDigest, readClaudeCompactionSummary } from "./handoff-digest.ts"
import { acpUserRecordProjector, opencodeToolCards, projectClaudeTranscript, projectCodexTranscript } from "./transcript.ts"
import { OpencodeSessionStream } from "./backend/opencode-bridge.ts"
import { projectOpencodeTranscript } from "./backend/opencode-transcript.ts"
import { parseOpencodeEvent } from "./backend/opencode-types.ts"

const source = { slug: "fix-the-resolver", title: "Fix the resolver", backend: "claude", transcriptPath: "/logs/x.jsonl" }
const rec = (r: Record<string, unknown>) => JSON.stringify(r)
const user = (at: string, content: unknown, extra: Record<string, unknown> = {}) => rec({ type: "user", timestamp: at, message: { role: "user", content }, ...extra })
const assistant = (at: string, id: string, content: unknown[]) => rec({ type: "assistant", timestamp: at, message: { id, role: "assistant", content } })
const toolUse = (id: string, name: string, input: Record<string, unknown>) => ({ type: "tool_use", id, name, input })
const toolResult = (at: string, id: string, content: string) => user(at, [{ type: "tool_result", tool_use_id: id, content }])

/** A Claude thread: a task, an earlier turn with a big tool result, a Frizz wake, and a last turn cut short. */
function claudeThread(): string {
  return [
    user("2026-12-06T10:00:00.000Z", "Fix the resolver cache so it keys on the normalized id."),
    assistant("2026-12-06T10:00:05.000Z", "a1", [{ type: "text", text: "Reading the resolver first." }, toolUse("t1", "Read", { file_path: "/repo/src/resolver.ts" })]),
    toolResult("2026-12-06T10:00:06.000Z", "t1", "EARLIER-RESULT ".repeat(400)),
    assistant("2026-12-06T10:00:10.000Z", "a2", [toolUse("t2", "Bash", { command: "npm test -- resolver\nsecond line" })]),
    toolResult("2026-12-06T10:00:20.000Z", "t2", "1 failing"),
    assistant("2026-12-06T10:00:30.000Z", "a3", [{ type: "text", text: "The key drops the scope; fixing it." }]),
    user("2026-12-06T10:05:00.000Z", `The PR you watch went green.\n\n${wakeDeliveryToken("a".repeat(64))}`),
    user("2026-12-06T10:06:00.000Z", "Also add a regression test."),
    assistant("2026-12-06T10:06:05.000Z", "a4", [toolUse("t3", "Bash", { command: "npm test" })]),
    toolResult("2026-12-06T10:06:30.000Z", "t3", `LAST-RESULT ${"x".repeat(5000)}`),
  ].join("\n")
}

test("Claude: prose verbatim, each tool call one line, output only for the last turn, wakes dropped", () => {
  const digest = buildHandoffDigest({ source, messages: projectClaudeTranscript(claudeThread()) }).text
  assert.match(digest, /^# Handoff from «Fix the resolver»/)
  assert.match(digest, /ran on Claude Code\./)
  assert.match(digest, /\*\*Human\*\* \(2026-12-06 10:00Z\):\nFix the resolver cache so it keys on the normalized id\./)
  assert.match(digest, /Reading the resolver first\.\n- Read: \/repo\/src\/resolver\.ts/)
  // A multi-line command is one line in the digest.
  assert.match(digest, /- Bash: npm test -- resolver[^\n]*\n\n\*\*Agent\*\*/)
  assert.doesNotMatch(digest, /^second line/m)
  assert.match(digest, /The key drops the scope; fixing it\./)
  // An earlier turn's tool output is left out; the last turn's is kept, cut to about 2k characters.
  assert.doesNotMatch(digest, /EARLIER-RESULT/)
  assert.doesNotMatch(digest, /1 failing/)
  assert.match(digest, /LAST-RESULT x{100}/)
  assert.match(digest, /… \(3012 more characters\)/)
  // Frizz's own wake is not the work.
  assert.doesNotMatch(digest, /went green/)
  assert.doesNotMatch(digest, /frizz-wake/)
  assert.match(digest, /Full transcript: `\/logs\/x\.jsonl`\. Grep it/)
})

test("the cap trims the oldest entries first and keeps the task", () => {
  const filler = Array.from({ length: 60 }, (_, i) => assistant(`2026-12-06T11:${String(i).padStart(2, "0")}:00.000Z`, `f${i}`, [{ type: "text", text: `step ${i} ${"words ".repeat(80)}` }]))
  const raw = [user("2026-12-06T10:59:00.000Z", "THE ORIGINAL TASK"), ...filler].join("\n")
  const { text, omitted } = buildHandoffDigest({ source, messages: projectClaudeTranscript(raw), maxChars: 8_000 })
  assert.ok(text.length <= 8_000 + 600, `the digest stays near its cap: ${text.length}`)
  assert.ok(omitted > 0)
  assert.match(text, /THE ORIGINAL TASK/, "the task survives the trim")
  assert.match(text, /step 59 /, "the newest step is kept")
  assert.doesNotMatch(text, /step 0 /, "the oldest step is the first to go")
  assert.match(text, new RegExp(`_\\(${omitted} earlier entries left out`))
})

test("a task another thread wrote is named as that thread's, and still survives the trim", () => {
  const prompt = `Fix the resolver cache.${spawnedThreadFooter({ slug: "orchestrator", title: "Orchestrator" })}`
  const messages = projectClaudeTranscript([
    user("2026-12-06T10:00:00.000Z", `Your scratch directory is …\n${DISPATCH_TASK_BANNER_MARKER}${prompt}`),
    ...Array.from({ length: 40 }, (_, i) => assistant("2026-12-06T10:01:00.000Z", `a${i}`, [{ type: "text", text: `Step ${i}. ${"x".repeat(400)}` }])),
    user("2026-12-06T10:05:00.000Z", "Skip the docs."),
  ].join("\n"))
  const { text, omitted } = buildHandoffDigest({ source, messages, maxChars: 6000 })
  assert.ok(omitted > 0)
  assert.match(text, /\*\*Task from thread `orchestrator`\*\*[^\n]*\nFix the resolver cache\./)
  assert.equal(text.match(/\*\*Human\*\*/g)?.length, 1)
  assert.match(text, /\*\*Human\*\*[^\n]*\nSkip the docs\./)
})

test("Claude: the newest compaction summary is read off the raw record, and the digest starts after it", () => {
  const raw = [
    user("2026-12-06T09:00:00.000Z", "BEFORE THE FIRST COMPACTION"),
    rec({ type: "system", subtype: "compact_boundary", content: "Conversation compacted", timestamp: "2026-12-06T09:30:00.000Z" }),
    user("2026-12-06T09:30:01.000Z", [{ type: "text", text: "Summary: OLD SUMMARY" }], { isCompactSummary: true }),
    user("2026-12-06T09:40:00.000Z", "BETWEEN THE COMPACTIONS"),
    rec({ type: "system", subtype: "compact_boundary", content: "Conversation compacted", timestamp: "2026-12-06T10:30:00.000Z" }),
    user("2026-12-06T10:30:01.000Z", "Summary: NEW SUMMARY", { isCompactSummary: true }),
    // A sub-agent's own summary never stands in for the thread's.
    user("2026-12-06T10:31:00.000Z", "Summary: SIDECHAIN", { isCompactSummary: true, isSidechain: true }),
    assistant("2026-12-06T10:32:00.000Z", "a9", [{ type: "text", text: "AFTER THE NEWEST COMPACTION" }]),
  ].join("\n")
  const dir = mkdtempSync(join(tmpdir(), "handoff-digest-"))
  const path = join(dir, "t.jsonl")
  writeFileSync(path, `${raw}\n`)
  assert.equal(readClaudeCompactionSummary(path), "Summary: NEW SUMMARY")
  const digest = buildHandoffDigest({ source, messages: projectClaudeTranscript(raw), compactionSummary: readClaudeCompactionSummary(path) }).text
  assert.match(digest, /## Summary from its last compaction\n\nSummary: NEW SUMMARY/)
  assert.match(digest, /AFTER THE NEWEST COMPACTION/)
  assert.doesNotMatch(digest, /BETWEEN THE COMPACTIONS|BEFORE THE FIRST COMPACTION|OLD SUMMARY/)

  // A summary found across the scan's chunk boundary: pad the file past one chunk after the record.
  const padded = join(dir, "padded.jsonl")
  const pad = Array.from({ length: 1200 }, (_, i) => assistant("2026-12-06T11:00:00.000Z", `p${i}`, [{ type: "text", text: "p".repeat(4000) }])).join("\n")
  writeFileSync(padded, `${raw}\n${pad}\n`)
  assert.equal(readClaudeCompactionSummary(padded), "Summary: NEW SUMMARY")
  writeFileSync(join(dir, "none.jsonl"), `${user("2026-12-06T09:00:00.000Z", "no compaction")}\n`)
  assert.equal(readClaudeCompactionSummary(join(dir, "none.jsonl")), undefined)
  assert.equal(readClaudeCompactionSummary(join(dir, "missing.jsonl")), undefined)
})

test("Codex: a recorded rollout digests through the same projection", () => {
  const raw = readFileSync(fileURLToPath(new URL("./backend/codex.fixtures/exec-two-turn.jsonl", import.meta.url)), "utf8")
  const messages = projectCodexTranscript(raw, "codex:x")
  const digest = buildHandoffDigest({ source: { ...source, backend: "codex", model: "gpt-5.6-sol" }, messages }).text
  assert.match(digest, /ran on Codex \(gpt-5\.6-sol\)\./)
  const human = messages.filter((m) => m.role === "user" && !m.wake && !m.kind)
  const agent = messages.filter((m) => m.role === "assistant" && !m.kind && m.text.trim())
  assert.ok(human.length > 0 && agent.length > 0, "the fixture has both sides")
  for (const m of human) assert.ok(digest.includes((m.displayText ?? m.text).trim()), "every human message is in it verbatim")
  for (const m of agent) assert.ok(digest.includes(m.text.trim()), "every agent message is in it verbatim")
  // Codex reasoning summaries are the model thinking aloud, not what it said: left out.
  for (const m of messages.filter((m) => m.kind === "reasoning")) assert.ok(!digest.includes(m.text.trim()))
})

test("OpenCode: a session folded from recorded events digests its tool calls and answer", () => {
  const here = fileURLToPath(new URL("./backend/opencode.fixtures/recorded-2.2.5.jsonl", import.meta.url))
  const events = readFileSync(here, "utf8").split("\n").filter(Boolean).map((l) => parseOpencodeEvent(JSON.parse(l))!)
  const path = join(mkdtempSync(join(tmpdir(), "handoff-opencode-")), "s.jsonl")
  const stream = new OpencodeSessionStream("s7G4lURd", path, () => "2026-11-06T00:00:00.000Z", 10_000)
  for (const ev of events) if ((ev.data.sessionID as string | undefined)?.endsWith("s7G4lURd")) stream.ingest(ev, () => 200_000)
  const messages: TranscriptMessage[] = projectOpencodeTranscript(readFileSync(path, "utf8"), "opencode:x", opencodeToolCards, acpUserRecordProjector)
  const digest = buildHandoffDigest({ source: { ...source, backend: "opencode" }, messages }).text
  assert.match(digest, /ran on OpenCode\./)
  assert.match(digest, /sleep 12; echo LONGDONE/, "the human's message")
  assert.match(digest, /WOMBAT/, "the steer and the answer")
  assert.match(digest, /^- Bash: /m, "each shell call as one line")
})
