import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { test } from "node:test"
import { dropLaunchingSession, dropWorkerBins, stopProcessesOf, writeSandboxRules } from "./lib/adhoc-worker-env.mjs"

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

test("a stack's workers never reach the installed Frizz's frizzctl, whatever folder it is linked under", () => {
  const root = mkdtempSync(join(tmpdir(), "adhoc-bins-"))
  try {
    const bins = ["cc-worker", "worker", "tools"].map((name) => join(root, name, "bin"))
    for (const bin of bins) mkdirSync(bin, { recursive: true })
    for (const bin of bins.slice(0, 2)) writeFileSync(join(bin, "frizzctl.mjs"), "")
    assert.equal(dropWorkerBins([...bins, "/nowhere/bin"].join(delimiter)), [bins[2], "/nowhere/bin"].join(delimiter))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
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

test("stopping a stack stops the daemons it left, and nobody else's", async () => {
  const home = mkdtempSync(join(tmpdir(), "adhoc-stop-"))
  // The other one names this home in its arguments, as a shell looking for it does.
  const daemon = (HOME) => spawn(process.execPath, ["-e", "console.log('up'); setInterval(() => {}, 1000)", ` HOME=${home} `], { detached: true, stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, HOME } })
  const [mine, other] = [daemon(home), daemon(`${home}-other`)]
  try {
    await Promise.all([once(mine.stdout, "data"), once(other.stdout, "data")])
    const gone = once(mine, "exit")
    assert.deepEqual(stopProcessesOf(home), [mine.pid])
    assert.deepEqual(await gone, [null, "SIGTERM"])
    assert.equal(other.exitCode ?? other.signalCode, null)
  } finally {
    mine.kill("SIGKILL")
    other.kill("SIGKILL")
    rmSync(home, { recursive: true, force: true })
  }
})
