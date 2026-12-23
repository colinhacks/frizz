import { test } from "node:test"
import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

// Every process the server starts DETACHED, and what ends it.
//
// A detached process is in its own process group so that it outlives the server, which is the point for
// a worker and the trap for everything else: nothing ends it by default. The project's Codex app-server
// was one, and until 2026-12-17 it ran from the first time anything in a project asked Codex a question
// until the Mac restarted, 23 of them on the maintainer's Mac, 9 in projects that had never run a Codex
// thread. So a new detached spawn fails this test until it is listed here with the thing that ends it.
const DETACHED: Record<string, string> = {
  "backend/agent-host.ts": "the one process that runs the Frizz side of every Claude, Antigravity and ACP thread: exits by itself ten minutes after its last thread ends. A thread's own agent hibernates once it rests with nothing running (thread-hibernation.ts) and ends when the thread stops",
  "backend/codex-app-server-native.ts": "the project's Codex app-server: started only for a thread's work, stopped after the idle hour (CodexAppServerBridge.retireIfIdle) and with the project",
  "backend/codex-app-server-host.ts": "the same app-server on Windows, behind Frizz's daemon",
  "backend/opencode-service.ts": "the person's own OpenCode service, one per machine and shared with their other OpenCode clients; never Frizz's to stop",
  "command-watch.ts": "a monitor's check or script, grouped so the whole group can be killed; ended by its own exit, its watch's expiry or an unwatch",
  "local-file.ts": "the system opener for a file, which exits once it has handed the file over",
  "open-external.ts": "the system opener for a link, likewise",
}

// …and none is started as some thread's own (worker-env.ts daemonEnvironment has the story).
test("no detached process inherits the server's environment whole", () => {
  for (const file of Object.keys(DETACHED)) {
    assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), "utf8"), /env: \{ \.\.\.process\.env\b/u, `${file}: start it from daemonEnvironment()`)
  }
})

test("every detached spawn in the server says what ends it", () => {
  const root = fileURLToPath(new URL(".", import.meta.url))
  const found = globSync("**/*.ts", { cwd: root })
    .filter((file) => !/\.test\.ts$|(^|\/)_(live|stress)_/u.test(file))
    .filter((file) => readFileSync(`${root}/${file}`, "utf8").split("\n").some((line) => {
      const code = line.trimStart()
      return !code.startsWith("//") && !code.startsWith("*") && /\bdetached:\s*true\b/u.test(code)
    }))
  assert.deepEqual(found.sort(), Object.keys(DETACHED).sort())
})
