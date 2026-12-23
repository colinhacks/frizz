// What a disposable stack must not hand its workers, and what it must tell them (scripts/adhoc-stack.mjs).
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { pidsWithEnv } from "../test-guard/run-processes.mjs"

// The launching Claude Code session's own variables: what names it, and the socket and token that reach
// it. A stack booted from inside a session inherits them, and a live Codex worker wrote the messaging pair
// into its shell snapshot on disk (2026-12-22). A sign-in the operator set on purpose
// (CLAUDE_CODE_OAUTH_TOKEN, ANTHROPIC_*) is not the session's, and stays.
const LAUNCHING_SESSION = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_CODE_(MESSAGING|SESSION|CHILD)_\w+|CLAUDE_CODE_(ENTRYPOINT|EXECPATH))$/

export function dropLaunchingSession(env) {
  for (const name of Object.keys(env)) if (LAUNCHING_SESSION.test(name)) delete env[name]
}

// A sandbox HOME has none of the machine's own instructions. An OpenCode worker in one, asked only for a
// web page, photographed it with the installed Chrome 30 times, and macOS put up 17 "Keychain Not Found"
// dialogs (2026-12-22). Codex reads the operator's file through the `.codex` that --creds links.
const BROWSER_RULE = `# This is a disposable test home

- Never start the installed Google Chrome, and never open a browser profile that belongs to a person. This home has no keychain, so Chrome puts a dialog on the screen of whoever owns this machine at every launch.
- When a browser is needed, use a bundled headless one (Playwright's or Puppeteer's own Chromium) with \`--use-mock-keychain --password-store=basic\`. With none installed, skip the visual check and say so.
- Never run Xcode, \`xcrun\` or \`simctl\`: they can ask for an administrator password.
`

/** Writes the rule where each agent reads its machine-wide instructions. Never replaces a file. */
export function writeSandboxRules({ home, configHome }) {
  for (const file of [join(configHome, "opencode", "AGENTS.md"), join(home, ".gemini", "AGENTS.md")]) {
    mkdirSync(dirname(file), { recursive: true })
    try { writeFileSync(file, BROWSER_RULE, { flag: "wx" }) } catch (error) { if (error.code !== "EEXIST") throw error }
  }
}

/**
 * Stops every process started with `home` as its HOME, and answers with their ids. The daemons a dispatch starts
 * (Claude's broker, Codex's app server, OpenCode's service) outlive the server on purpose, and on 2026-12-22 two
 * of them ran on for an hour after their stacks had stopped. Only for a HOME this run made: nothing else has it.
 */
export function stopProcessesOf(home) {
  const stopped = []
  for (const pid of pidsWithEnv("HOME", home)) {
    if (pid === process.pid) continue
    try { process.kill(pid, "SIGTERM"); stopped.push(pid) } catch {}
  }
  return stopped
}
