import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import zlib from "node:zlib"
import { test } from "node:test"
import { DISPATCH_TASK_BANNER_MARKER, formatThreadMessage, spawnedThreadFooter, type TranscriptMessage } from "@frizz/shared"
import { readSearchableRows, searchableRows } from "./transcript-search-read.ts"

const message = (m: Partial<TranscriptMessage> & Pick<TranscriptMessage, "role" | "text">): TranscriptMessage => ({ tools: [], parts: [], ...m })

test("only what a person or an agent wrote is searchable, as the board shows it", () => {
  const rows = searchableRows([
    message({ role: "user", text: "Your scratch directory is …\n\nFix the resolver cache", displayText: "Fix the resolver cache", sourceId: "claude:a:1", at: "2026-12-17T00:00:00.000Z" }),
    message({ role: "assistant", text: "Reading the resolver.", sourceId: "claude:a:2" }),
    message({ role: "assistant", text: "", tools: [{ id: "t1", name: "Bash", input: {}, status: "done" } as never] }),
    message({ role: "assistant", text: "thinking about caches", kind: "reasoning" }),
    message({ role: "assistant", text: "", kind: "event", boundary: "wake" }),
    message({ role: "user", text: "The shell you started finished.", wake: true }),
    message({ role: "user", text: "not delivered yet", queued: true }),
    message({ role: "user", text: "   " }),
  ])
  assert.deepEqual(rows, [
    { sourceId: "claude:a:1", role: "human", at: "2026-12-17T00:00:00.000Z", text: "Fix the resolver cache" },
    { sourceId: "claude:a:2", role: "agent", text: "Reading the resolver." },
  ])
})

test("what another agent sent in is an agent's words, not the human's", () => {
  const from = { slug: "orchestrator", title: "Orchestrator" }
  const prompt = `Fix the resolver cache${spawnedThreadFooter(from)}`
  const rows = searchableRows([
    message({ role: "user", text: `Your scratch directory is …\n${DISPATCH_TASK_BANNER_MARKER}${prompt}`, displayText: prompt }),
    message({ role: "user", text: formatThreadMessage(from, "Use the normalized id."), displayText: "Use the normalized id.", sessionPeer: { name: "Orchestrator" } }),
    message({ role: "user", text: "Skip the docs." }),
  ])
  assert.deepEqual(rows.map((r) => r.role), ["agent", "agent", "human"])
})

test("a Claude transcript is read through its fold: the prompt and the prose, not the tool calls or their output", async () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-search-read-"))
  try {
    const path = join(dir, "session.jsonl")
    const lines = [
      { type: "user", timestamp: "2026-12-17T00:00:00.000Z", message: { role: "user", content: "Why does the keychain dialog appear?" } },
      { type: "assistant", timestamp: "2026-12-17T00:00:01.000Z", message: { id: "m1", content: [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "log show --predicate secret-needle" } }] } },
      { type: "user", timestamp: "2026-12-17T00:00:02.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu1", content: "secret-needle output" }] } },
      { type: "assistant", timestamp: "2026-12-17T00:00:03.000Z", message: { id: "m2", content: [{ type: "text", text: "Chrome started without the mock keychain." }] } },
    ]
    writeFileSync(path, lines.map((l) => JSON.stringify(l)).join("\n") + "\n")
    let pauses = 0
    const { rows, file } = await readSearchableRows({ backend: "claude", path, prefix: "claude:session" }, async () => { pauses++ })
    assert.deepEqual(rows.map((r) => [r.role, r.text]), [
      ["human", "Why does the keychain dialog appear?"],
      ["agent", "Chrome started without the mock keychain."],
    ])
    assert.ok(rows.every((r) => r.sourceId?.startsWith("claude:session:")), "each row carries the id its page anchors the message by")
    assert.ok(!JSON.stringify(rows).includes("secret-needle"), "tool input and output are never indexed")
    assert.equal(file.size, readFileSync(path).length)
    assert.equal(pauses, 0, "a file inside one window is read without pausing")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a Codex rollout is read live or compressed, as its page reads it", async (t) => {
  const fixture = readFileSync(join(import.meta.dirname, "backend", "codex.fixtures", "tui-single-turn.jsonl"))
  const dir = mkdtempSync(join(tmpdir(), "frizz-search-read-"))
  try {
    const live = join(dir, "rollout-live.jsonl")
    writeFileSync(live, fixture)
    const { rows } = await readSearchableRows({ backend: "codex", path: live, prefix: "codex:live" })
    assert.equal(rows[0]?.role, "human")
    assert.match(rows[0]!.text, /Read hello\.txt with cat/)
    assert.ok(rows.some((r) => r.role === "agent"))

    if (typeof zlib.zstdCompressSync !== "function") return t.skip("this Node has no zstd")
    const cold = join(dir, "rollout-cold.jsonl.zst")
    writeFileSync(cold, zlib.zstdCompressSync(fixture))
    const compressed = await readSearchableRows({ backend: "codex", path: cold, prefix: "codex:live" })
    assert.deepEqual(compressed.rows, rows)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
