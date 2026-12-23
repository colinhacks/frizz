import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { dropLaunchingSession, writeSandboxRules } from "./lib/adhoc-worker-env.mjs"

test("a stack's workers never inherit the session that launched it", () => {
  const env = {
    CLAUDECODE: "1", CLAUDE_PID: "1", CLAUDE_CODE_ENTRYPOINT: "sdk-ts", CLAUDE_CODE_EXECPATH: "/bin/claude",
    CLAUDE_CODE_MESSAGING_SOCKET: "/tmp/made-up.sock", CLAUDE_CODE_MESSAGING_TOKEN: "made-up",
    CLAUDE_CODE_SESSION_ID: "made-up", CLAUDE_CODE_CHILD_SESSION: "1",
    // The operator's own sign-in and settings, which a real worker needs.
    PATH: "/bin", ANTHROPIC_API_KEY: "made-up", CLAUDE_CODE_OAUTH_TOKEN: "made-up", CLAUDE_CODE_USE_BEDROCK: "1",
  }
  dropLaunchingSession(env)
  assert.deepEqual(Object.keys(env).sort(), ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "PATH"])
})

test("a sandbox home carries the browser rule, and a file already there is left alone", () => {
  const home = mkdtempSync(join(tmpdir(), "adhoc-rules-"))
  try {
    const configHome = join(home, ".config")
    mkdirSync(join(home, ".gemini"))
    writeFileSync(join(home, ".gemini", "AGENTS.md"), "mine")
    writeSandboxRules({ home, configHome })
    writeSandboxRules({ home, configHome })
    assert.match(readFileSync(join(configHome, "opencode", "AGENTS.md"), "utf8"), /--use-mock-keychain/)
    assert.equal(readFileSync(join(home, ".gemini", "AGENTS.md"), "utf8"), "mine")
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
