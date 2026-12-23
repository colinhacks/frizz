import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { guardAgents } from "./lib/adhoc-agent-guard.mjs"

// The real macOS sandbox round a stand-in agent, which tries what a live one did on 2026-12-22. The browser is a
// script in a bundle of a blocked name, so nothing opens even with the block missing.
test("a guarded agent starts no installed browser and reads nothing personal, and still does its work", { skip: process.platform !== "darwin" }, () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agent-guard-")))
  const file = (path, body, mode = 0o644) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, body)
    chmodSync(path, mode)
    return path
  }
  try {
    const home = join(root, "home")
    const notes = file(join(home, "notes.txt"), "personal")
    const project = join(home, "project")
    const readme = file(join(project, "README.md"), "the project")
    const browser = file(join(root, "Firefox.app", "Contents", "MacOS", "firefox"), "#!/bin/sh\necho started\n", 0o755)
    file(join(root, "bin", "agent"), `#!/bin/sh
try() { if out=$("$@" 2>/dev/null); then echo "$out"; else echo refused; fi; }
try cat '${readme}'
try cat '${notes}'
try ls '${home}'
try '${browser}' --headless
try /bin/sh -c "'${browser}' --headless"
echo "$1"
`, 0o755)
    const bin = join(root, "bin")
    const env = { PATH: `${bin}:/usr/bin:/bin` }
    assert.equal(execFileSync(browser, { encoding: "utf8" }).trim(), "started", "the stand-in browser starts when nothing blocks it")
    assert.deepEqual(guardAgents({ dir: join(root, "guard"), commands: ["agent", "not-installed"], home, readable: [project], env }), ["agent"])
    const said = execFileSync("agent", ["its own argument"], { env, encoding: "utf8" }).trim().split("\n")
    assert.deepEqual(said, ["the project", "refused", "refused", "refused", "refused", "its own argument"])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
