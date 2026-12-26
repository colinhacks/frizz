import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { signedOffOutput } from "@frizz/shared"
import type { HookInput } from "@frizz/claude-agent-sdk-runtime"
import { claudeWorkerHooks } from "./backend/claude-worker-hooks.ts"
import { codexScratchpadHookConfig } from "./dispatch.ts"

// The three things a hook does for a thread that keeps its sign-off in a file (plans/sign-off-file.md): the turn ends
// where `frizzctl signoff` returns, nobody but the thread runs it, and a compaction hands the file back.

const here = dirname(fileURLToPath(import.meta.url))
const HOOKS = join(here, "../../../cc-worker/hooks")
const SID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
const PRINTED = signedOffOutput({ rev: 3, saved: true, note: "Merged the fix", reply: "", fence: "```awaiting\nstatus: needs_input\ntitle: The export fix\n```" })

async function ask(event: "PreToolUse" | "PostToolUse", command: string, more: Record<string, unknown> = {}, stdout = ""): Promise<Record<string, any>> {
  const hooks = claudeWorkerHooks({ env: { FRIZZ_THREAD: "t" }, projectDir: here, onFailure: (at, error) => assert.fail(`${at}: ${String(error)}`) })
  const { run_in_background, ...input } = more
  const said = await Promise.all(
    hooks[event].filter((entry) => !entry.matcher || entry.matcher === "Bash").flatMap((entry) => entry.hooks).map((hook) =>
      hook(
        { hook_event_name: event, tool_name: "Bash", tool_input: { command, ...(run_in_background === undefined ? {} : { run_in_background }) }, tool_response: { stdout, stderr: "", interrupted: false }, session_id: SID, transcript_path: "", cwd: here, ...input } as unknown as HookInput,
        "toolu_1",
        { signal: new AbortController().signal },
      )),
  )
  return Object.assign({}, ...said) as Record<string, any>
}

const SAVE = `frizzctl signoff <<'EOF'\n{ "note": "Merged the fix", "edits": [{ "text": "It is on \`main\`." }] }\nEOF`

test("the turn ends where `frizzctl signoff` returns, and nowhere else", async () => {
  const ended = await ask("PostToolUse", SAVE, {}, PRINTED)
  assert.equal(ended.continue, false)
  assert.ok(ended.stopReason)
  assert.equal((await ask("PostToolUse", `git commit -m x && ${SAVE}`, {}, `[main abc] x\n${PRINTED}`)).continue, false, "after another command")
  assert.equal((await ask("PostToolUse", `${SAVE}\ncat SIGNOFF.md`, {}, `${PRINTED}\nIt is on main.`)).continue, false, "before another one")
  // A refusal goes back to the worker, who fixes it.
  assert.equal((await ask("PostToolUse", SAVE, {}, "")).continue, undefined)
  // A worker reading a transcript that holds one has not signed off.
  assert.equal((await ask("PostToolUse", "tail -3 rollout.jsonl", {}, PRINTED)).continue, undefined)
  assert.equal((await ask("PostToolUse", "cat <<'EOF'\nfrizzctl signoff\nEOF", {}, PRINTED)).continue, undefined, "only named in a heredoc")
  // A sub-agent's turn is its own.
  assert.equal((await ask("PostToolUse", SAVE, { agent_id: "a1" }, PRINTED)).continue, undefined)
})

test("only the thread runs it, and only in the foreground", async () => {
  const decided = async (command: string, more: Record<string, unknown> = {}) => (await ask("PreToolUse", command, more)).hookSpecificOutput?.permissionDecision
  assert.equal(await decided(SAVE), undefined)
  assert.equal(await decided(SAVE, { agent_id: "a1" }), "deny")
  assert.equal(await decided(SAVE, { run_in_background: true }), "deny")
  assert.equal(await decided("cat <<'EOF' > notes.md\nThe thread runs frizzctl signoff last.\nEOF", { agent_id: "a1" }), undefined, "writing about it")
})

function sessionStart(signOff: string | undefined, options: { stamped?: boolean; source?: string; flag?: boolean; notes?: boolean } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "sign-off-hook-"))
  const folder = join(dir, ".frizz", "threads", SID)
  mkdirSync(folder, { recursive: true })
  if (signOff !== undefined) writeFileSync(join(folder, "SIGNOFF.md"), signOff)
  if (options.notes) writeFileSync(join(folder, "notes.md"), "mine\n")
  const out = execFileSync("node", [join(HOOKS, "scratchpad.mjs"), "--mode=session-start", ...(options.flag ? [`--session=${SID}`, "--sign-off-file"] : [])], {
    input: JSON.stringify({ session_id: SID, source: options.source ?? "compact" }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir, FRIZZ_THREAD: "", FRIZZ_SCRATCHPAD_HOOK: "", FRIZZ_SIGN_OFF_FILE: options.stamped === false || options.flag ? "" : "1" },
  })
  return out ? (JSON.parse(out).hookSpecificOutput.additionalContext as string) : ""
}

test("a compaction hands the sign-off back, word for word, and a start does not", () => {
  const text = "The export fix is on `main`.\n\n- [ ] Approve the release"
  assert.ok(sessionStart(text).includes(text))
  assert.ok(sessionStart(text, { flag: true }).includes(text), "Codex's hook is told by a flag")
  assert.ok(!sessionStart(text, { source: "startup" }).includes(text))
  // A thread on the old contract may have a file of that name; it is a scratch file like any other.
  const plain = sessionStart(text, { stamped: false })
  assert.ok(!plain.includes("Approve the release"))
  assert.match(plain, /SIGNOFF\.md/)
  // Beside other files, it is not listed a second time.
  const both = sessionStart(text, { notes: true })
  assert.match(both, /notes\.md/)
  assert.equal(both.split("SIGNOFF.md").length, 2)
  // With nothing written yet the worker is told what every worker is.
  assert.match(sessionStart(undefined), /is EMPTY/)
  assert.ok(sessionStart("x ".repeat(4_000)).length < 3_000, "a long one is named, not printed")
})

test("Codex's hooks carry the flag on a thread that keeps one", () => {
  const hooks = (signOffFile: boolean) => (codexScratchpadHookConfig("/p/scratchpad.mjs", SID, undefined, signOffFile) as { hooks: Record<string, unknown> }).hooks
  for (const event of ["SessionStart", "SubagentStart"]) {
    assert.match(JSON.stringify(hooks(true)[event]), /--sign-off-file/)
    assert.doesNotMatch(JSON.stringify(hooks(false)[event]), /--sign-off-file/)
  }
})
