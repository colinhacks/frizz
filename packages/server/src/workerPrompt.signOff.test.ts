import assert from "node:assert/strict"
import test from "node:test"
import { assembleQuestionFences, NOTHING_TO_ADD, questionFenceBlocks } from "@frizz/shared"
import { composePrompt } from "./dispatch.ts"
import { buildWorkerPrompt, type BackendKind } from "./workerPrompt.ts"
import { staleSignOffWords } from "./workerPromptSignOff.ts"

// The contract of a thread that keeps a `SIGNOFF.md` (plans/sign-off-file.md). It shares every section but two with the
// contract of every other thread, so a rule written into a shared section reaches both, in the wrong words for one.

const KINDS: readonly BackendKind[] = ["claude", "codex", "acp", "opencode", "antigravity"]
const EVERYTHING = { childThreads: true, transcriptSearch: true, interactivePages: true }
const contracts = (signOffFile: boolean) =>
  KINDS.flatMap((kind) => [false, true].map((commandWatches) => ({ name: `${kind}${commandWatches ? ", with monitors" : ""}`, text: buildWorkerPrompt(kind, { ...EVERYTHING, commandWatches, signOffFile }) })))

test("nothing in it signs off any other way", () => {
  assert.deepEqual(staleSignOffWords(contracts(false).map((c) => c.text)), [], "a shared section was reworded: say the same in workerPromptSignOff.ts")
  for (const { name, text } of contracts(true)) {
    // The one line that translates the older words for a worker that meets them somewhere else.
    const translation = /Everything else that names an older way of signing off means this one:[^]*?use the\nsign-off, `waiting` and `done`\.\n/
    assert.match(text, translation, name)
    // A question that came with a child is in no file yet, so it is the one thing withdrawn by a command of its own.
    const rest = text.replace(translation, "").replace("settle it (`frizzctl unask <id>`", "")
    for (const old of [/```(?:awaiting|done)\b/, /frizzctl (?:done|unask|todo (?:add|remove))/, /signal fence/, /your fence/, /final message/i, /frizz:sign-off/, /`steps:`/, /`(?:status|title|prs|shells|agents|threads|for):/, /needs_input/]) {
      const at = rest.search(old)
      assert.ok(at < 0, `${name}: ${old} — ${rest.slice(Math.max(0, at - 80), at + 80)}`)
    }
    assert.doesNotMatch(text, /\{\{FRIZZ_/, `${name}: every token is filled`)
  }
})

test("it teaches the command as its harness ends a turn, and every question it shows can be asked", () => {
  for (const { name, text } of contracts(true)) {
    // Only Claude Code's turn is stopped at the command, so only there does the command carry the reply.
    const stops = name.startsWith("claude")
    assert.equal(text.includes("**EVERY TURN ENDS ON `frizzctl signoff`"), stops, name)
    assert.equal(/`reply`/.test(text), stops, name)
    assert.equal(text.includes(NOTHING_TO_ADD), !stops, name)
    const asks = questionFenceBlocks(text).filter((b) => b.read.form === "ask")
    assert.ok(asks.length >= 1, name)
    assert.deepEqual(assembleQuestionFences(asks.map((b) => b.read)).faults, [], name)
  }
})

test("a thread that keeps no file is taught nothing about one", () => {
  for (const { name, text } of contracts(false)) assert.doesNotMatch(text, /SIGNOFF\.md|frizzctl signoff/, name)
})

test("it is much the shorter of the two", () => {
  const [plain, keeps] = [contracts(false), contracts(true)]
  for (const [i, { name, text }] of keeps.entries()) assert.ok(text.length < plain[i].text.length - 40_000, `${name}: ${text.length} against ${plain[i].text.length}`)
})

test("Codex's first prompt names no fence on such a thread", () => {
  assert.match(composePrompt("sid", "task", "codex"), /```question fence/)
  assert.doesNotMatch(composePrompt("sid", "task", "codex", undefined, undefined, true), /fence/)
})
