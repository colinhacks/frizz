import { test } from "node:test"
import assert from "node:assert/strict"
import { execFile, spawnSync } from "node:child_process"
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { evaluateBashBackgroundHook, hasEscapingBackgroundJob, isDirectHookExecution, mayStartBackgroundJob } from "../../../cc-worker/hooks/bash-background.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const hook = join(here, "../../../cc-worker/hooks/bash-background.mjs")

function decision(command: string, worker = true, extra: Record<string, unknown> = {}): Record<string, any> {
  const result = spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command, ...extra } }),
    encoding: "utf8",
    env: { ...process.env, FRIZZ_THREAD: worker ? "thread-under-test" : "" },
  })
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout || "{}")
}

function output(command: string): Record<string, any> {
  return decision(command).hookSpecificOutput ?? {}
}

test("Bash background hook denies escaping shell jobs that bypass Claude's native task lifecycle", () => {
  for (const command of [
    "cargo test > /tmp/test.log 2>&1 &",
    "(nub scripts/remote-build.ts --job test > /tmp/f3.log 2>&1) &\nsleep 2; echo build started",
    "nohup nub scripts/ci-watch.ts --pr 587 > /tmp/ci.log 2>&1 & echo watcher started",
    "first & second & echo both-started",
  ]) {
    const denied = output(command)
    assert.equal(denied.permissionDecision, "deny", command)
    assert.match(denied.permissionDecisionReason, /cannot report completion or wake this agent/, command)
  }
})

test("Bash background hook denies escaping variants and asynchronous kill without wait", () => {
  for (const command of [
    "server & disown",
    "server & exit 0",
    "server & exec echo done",
    "(server &)",
    "server & pid=$!; kill $pid",
  ]) assert.equal(output(command).permissionDecision, "deny", command)
})

// A local wrapper forks the job and exits, so its `&` escapes exactly as a bare one does. Quoted
// regions are blanked to exempt `ssh host '… &'`, which backgrounds on the REMOTE host — that
// blanking also hid `bash -c 'job &'`, one token away from every command the guard already denies.
test("Bash background hook denies an escaping job inside a local shell wrapper", () => {
  for (const command of [
    `bash -c "nub scripts/ci-watch.ts > /tmp/ci.log 2>&1 &"`,
    "sh -c 'server &'",
    "zsh -lc 'server & echo started'",
    "/bin/sh -c 'server &'",
    "cd /tmp && bash -c 'server &'",
    `bash -c "sh -c 'server &'"`,
  ]) assert.equal(output(command).permissionDecision, "deny", command)
})

// A wrapper in ARGUMENT position belongs to the program before it, which decides where the script
// runs — the same call the `ssh` exemption makes. `xargs sh -c 'job &'` is the local form this gives
// up; the corpus never shows it, and over-blocking every containerized build would cost far more.
test("Bash background hook leaves a shell wrapper handed to another program alone", () => {
  for (const command of [
    "docker run --rm -w /src rust:1-bookworm bash -c 'cargo build &'",
    "limactl shell landlock-vm bash -lc 'df -h / | tail -1 &'",
    "ssh host bash -lc 'remote-job &'",
  ]) assert.deepEqual(decision(command), {}, command)
})

test("Bash background hook preserves self-contained concurrency and non-job ampersands", () => {
  for (const command of [
    "a & b & wait",
    "server & pid=$!; curl localhost:3000; kill $pid; wait $pid",
    "server & pid=$!; trap 'kill $pid' EXIT; curl localhost:3000",
    "printf '%s\\n' '&'",
    'echo "&"',
    `echo "--- decode: $(python3 -c 'v=851968;print(f"{v>>16}.{(v>>8)&255}.{v&255}")')"`,
    "echo one && echo two",
    "tool 2>&1 | tail -1",
    "ssh host 'nohup remote-job > /tmp/job.log 2>&1 &'",
    "ssh host 'bash -c \"remote-job &\"'",
    "cat > probe.sh <<'EOF'\nserver &\necho $!\nEOF",
    "bash -c 'a & b & wait'",
    "bash -c 'cd /tmp && for s in $(cat specs); do npm pack \"$s\"; done; echo DONE'",
    "echo 'bash -c \"server &\"' > note.txt",
  ]) assert.deepEqual(output(command), {}, command)
})

test("Bash background hook is inert outside a Frizz worker", () => {
  assert.deepEqual(decision("cargo test &", false), {})
})

test("Bash denial tells the worker the tracked replacement", () => {
  // Claude Code sends the session's `model` with every hook, which must not read as Codex.
  const reason = evaluateBashBackgroundHook({ tool_input: { command: "cargo test & disown" }, model: "claude-opus" }, { FRIZZ_THREAD: "t" })
    .hookSpecificOutput?.permissionDecisionReason ?? ""
  assert.match(reason, /^Frizz blocked an untracked shell background job/)
  assert.match(reason, /run_in_background:true/)
  assert.match(reason, /Claude task ID/)
  assert.match(reason, /finish with `wait`/)
})

test("Codex Bash denial points at the managed yield_control lifecycle", () => {
  const result = spawnSync(process.execPath, [hook, "--frizz-thread"], {
    input: JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "cargo test > /tmp/test.log 2>&1 &" },
      model: "gpt-5.6-sol",
    }),
    encoding: "utf8",
    env: { ...process.env, FRIZZ_THREAD: "" },
  })
  assert.equal(result.status, 0, result.stderr)
  const reason = JSON.parse(result.stdout).hookSpecificOutput?.permissionDecisionReason ?? ""
  assert.match(reason, /yield_control\(\)/)
  assert.match(reason, /session_id.*foreground continuation/)
  assert.doesNotMatch(reason, /run_in_background/)
})

// bash-background.sh is what Codex runs before every command, so that Node starts only for one the rules could
// refuse. It must never answer for them: whatever it lets by without asking, the rules allow.
test("the shell front skips the rules only for a command they allow, and otherwise gives their answer", { skip: process.platform === "win32" && "Codex runs the rules directly there" }, async () => {
  const front = join(here, "../../../cc-worker/hooks/bash-background.sh")
  const payload = (command: string) => JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, model: "gpt-5.6-sol" })
  const run = (file: string, input: string) => new Promise<string>((resolve, reject) => {
    const child = execFile(...(file === front ? ["/bin/sh", [front, "--frizz-thread"]] : [process.execPath, [hook, "--frizz-thread"]]) as [string, string[]], { env: { ...process.env, FRIZZ_THREAD: "" } }, (error, stdout) => error ? reject(error) : resolve(stdout))
    child.stdin!.end(input)
  })
  const cases: [command: string, asksTheRules: boolean][] = [
    ["git status", false],
    ["a && b 2>&1 | c &> d <&3 >&4", false],
    ["server &", true],
    ["server&", true],
    ["& server", true],
    ["a && server & disown", true],
    ["nohup server > /tmp/log 2>&1 &\necho up", true],
    ["bash -c \"sh -c 'server &'\"", true],
    // Escapes that a nested script loses: an \`&\` read out of its quotes is a real one.
    ['bash -c "server \\& echo up"', true],
    ["cat > probe.sh <<'EOF'\nserver &\nEOF", true],
    ["curl 'https://example.com/?a=1&b=2'", true],
    ["a & b & wait", true],
  ]
  await Promise.all(cases.map(async ([command, asks]) => {
    assert.equal(mayStartBackgroundJob(command), asks, command)
    const rules = JSON.stringify(evaluateBashBackgroundHook(JSON.parse(payload(command)), { FRIZZ_THREAD: "t" }, { codex: true }))
    if (!asks) assert.equal(rules, "{}", `the rules refuse ${command}, so the front has to ask them`)
    assert.equal(await run(front, payload(command)), rules, command)
  }))
  // A writer that escapes the character, and a payload that never arrived, are the rules' to read.
  assert.match(await run(front, payload("server &").replace("&", "\\u0026")), /"deny"/)
  assert.equal(await run(front, ""), "{}")
})

test("bundling the detector into Frizz cannot turn the server entry into the hook executable", () => {
  const serverEntry = "/artifact/runtime/src/index.js"
  assert.equal(isDirectHookExecution(serverEntry, "file:///artifact/runtime/src/index.js"), false)
  assert.equal(isDirectHookExecution(hook, pathToFileURL(hook).href), true)
})

// Node realpaths the main entry, so `import.meta.url` is the resolved spelling while `argv[1]` is
// whatever CLAUDE_PLUGIN_ROOT spelled. Under an 8.3 short name or a junction the two differ, the
// URL comparison fails, and the hook silently allowed everything (Windows audit 2026-09-11,
// finding 15). A symlink is the same divergence this machine can produce.
test("an aliased plugin path (symlink, junction, 8.3 short name) still recognizes the hook as itself", () => {
  const alias = join(mkdtempSync(join(tmpdir(), "frizz-hook-alias-")), "hooks")
  symlinkSync(dirname(hook), alias, "dir")
  const viaAlias = join(alias, "bash-background.mjs")
  assert.notEqual(pathToFileURL(viaAlias).href, pathToFileURL(hook).href, "the control: the spellings really differ")
  assert.equal(isDirectHookExecution(viaAlias, pathToFileURL(hook).href), true)
  // A different file that merely shares the basename is still not this hook …
  const impostor = join(mkdtempSync(join(tmpdir(), "frizz-hook-impostor-")), "bash-background.mjs")
  writeFileSync(impostor, "")
  assert.equal(isDirectHookExecution(impostor, pathToFileURL(hook).href), false)
  // … and a path that does not exist cannot be it either.
  assert.equal(isDirectHookExecution(join(alias, "missing", "bash-background.mjs"), pathToFileURL(hook).href), false)
  // The whole hook, executed THROUGH the alias, still denies: the end-to-end proof of the self-check.
  const result = spawnSync(process.execPath, [viaAlias], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "cargo test > /tmp/t.log 2>&1 &" } }),
    encoding: "utf8",
    env: { ...process.env, FRIZZ_THREAD: "thread-under-test" },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout).hookSpecificOutput?.permissionDecision, "deny")
})

// Frizz's agent host runs these rules for every Claude thread on the machine, so one long command must not hold
// up the rest. Read forwards, the pattern for a `bash -c` wrapper was quadratic in a blanked heredoc: this one
// took over two seconds. CPU time, so a busy machine cannot fail it.
test("the rules stay linear in a long command", () => {
  const body = "<p>salt &amp; pepper</p>\n    <b>bash -c</b>\n".repeat(4_000)
  const long = [`cat > page.html <<'EOF'\n${body}\nEOF\necho ok`, `(job & wait)\n${"\n".repeat(150_000)}`, `(job & wait) ; job & wait ${"trap ".repeat(30_000)}`]
  for (const command of long) {
    const before = process.cpuUsage()
    assert.equal(hasEscapingBackgroundJob(command), false)
    const { user, system } = process.cpuUsage(before)
    assert.ok(user + system < 1_000_000, `${command.slice(0, 40)}… took ${(user + system) / 1000}ms of CPU`)
  }
})
