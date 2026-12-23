// NOTHING FRIZZ RUNS AROUND EVERY COMMAND OF AN AGENT MAY START NODE.
//
// Starting Node costs 120-160 ms of CPU whatever the script does, and until 2026-12-23 it was paid two or
// three times per command by every worker: half to a whole core of a busy machine, and 158 ms of delay
// before the median command. Claude's per-call checks are answered by the worker's own daemon now
// (backend/claude-worker-hooks.ts), and Codex's by a shell script that starts the rules only for a command
// they could refuse. This runs each registration as the harness would, with a `node` that leaves a mark, so
// it fails however the cost comes back: a new hook in a manifest, or a script that starts Node inside.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { codexScratchpadHookConfig } from "./dispatch.ts"

const repo = fileURLToPath(new URL("../../../", import.meta.url))
type Entry = { matcher?: string; hooks: { command: string }[] }
type Manifest = { hooks: Record<string, Entry[]> }
const manifest = (path: string): Manifest => JSON.parse(readFileSync(join(repo, path), "utf8")) as Manifest

/** Events that fire once in a long while. One this list does not name is taken to fire around every
 *  command, so a hook on a new event has to be thought about. A PermissionRequest is among them because
 *  Claude Code raises one only for a call its permission mode leaves undecided. */
const RARE = new Set(["SessionStart", "SessionEnd", "PreCompact", "PostCompact", "SubagentStart", "SubagentStop", "Stop", "PermissionRequest"])
const TOOL_EVENTS = new Set(["PreToolUse", "PostToolUse", "PostToolUseFailure"])
/** What an agent calls all day, as opposed to launching a sub-agent or asking a question. */
const EVERYDAY_TOOLS = ["Bash", "Read", "Edit", "Write", "Grep", "Glob", "WebFetch"]

function aroundEveryCommand({ hooks }: Manifest): { event: string; command: string }[] {
  return Object.entries(hooks).filter(([event]) => !RARE.has(event)).flatMap(([event, entries]) => entries
    .filter(({ matcher }) => !TOOL_EVENTS.has(event) || !matcher || matcher === "*" || EVERYDAY_TOOLS.some((tool) => new RegExp(`^(?:${matcher})$`).test(tool)))
    .flatMap((entry) => entry.hooks.map(({ command }) => ({ event, command }))))
}

const ORDINARY = ["git status", "nub run test 2>&1 | tail -20 && echo ok", "cat > notes.md <<'EOF'\nit's fine\nEOF", "tool &> /tmp/log; tail /tmp/log"]

const bin = mkdtempSync(join(tmpdir(), "frizz-hook-cost-"))
const mark = join(bin, "node-started")
writeFileSync(join(bin, "node"), `#!/bin/sh\n: > ${JSON.stringify(mark)}\ncat > /dev/null\n`)
chmodSync(join(bin, "node"), 0o755)
process.on("exit", () => rmSync(bin, { recursive: true, force: true }))

/** Run a registered hook around `command`, in a worker, and say whether it started Node. */
function startsNode(hook: string, event: string, command: string): boolean {
  rmSync(mark, { force: true })
  const run = spawnSync("/bin/sh", ["-c", hook], {
    input: JSON.stringify({ hook_event_name: event, tool_name: "Bash", tool_input: { command } }),
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, FRIZZ_THREAD: "t", CLAUDE_PROJECT_DIR: repo, CLAUDE_PLUGIN_ROOT: join(repo, "cc-worker") },
  })
  assert.equal(run.status, 0, `${hook}: ${run.stderr}`)
  return existsSync(mark)
}

const skip = process.platform === "win32" && "Codex runs the rules directly there, and the rest are POSIX shell commands"

test("a Claude worker's plugin starts no process at all around an everyday call: its daemon answers", () => {
  assert.deepEqual(aroundEveryCommand(manifest("cc-worker/hooks/hooks.json")), [])
})

test("this repo's own hooks start no Node in a Frizz worker", { skip }, () => {
  for (const path of [".claude/settings.json", ".codex/hooks.json"]) {
    for (const { event, command } of aroundEveryCommand(manifest(path))) assert.equal(startsNode(command, event, "git status"), false, `${path} ${event}: ${command}`)
  }
})

test("a Codex worker's hooks start Node only for a command the rules could refuse", { skip }, () => {
  const config = codexScratchpadHookConfig(join(repo, "cc-worker/hooks/scratchpad.mjs"), "sid", { slug: "t", stateDir: "/s" } as Parameters<typeof codexScratchpadHookConfig>[2])
  const hooks = aroundEveryCommand(config as unknown as Manifest)
  assert.deepEqual(hooks.map(({ event }) => event), ["PreToolUse"])
  for (const ordinary of ORDINARY) assert.equal(startsNode(hooks[0]!.command, "PreToolUse", ordinary), false, ordinary)
  // The control: the stub is what this hook reaches when it does start the rules.
  assert.equal(startsNode(hooks[0]!.command, "PreToolUse", "server &"), true)
})
