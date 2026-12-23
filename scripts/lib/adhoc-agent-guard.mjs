// The block around a live agent on a disposable stack (scripts/adhoc-stack.mjs), where asking is not enough.
//
// On 2026-12-22 an OpenCode worker on one, asked only for a web page, started the installed Chrome 30 times to
// photograph it (17 keychain dialogs on the maintainer's screen), and another read its way up out of its
// throwaway repository and sent what it found to a hosted free model. OpenCode, Antigravity and the ACP agents
// are started from PATH with no sandbox of their own, so macOS's goes round each: a script stands in for the
// agent and runs the real one under a profile, which everything it starts inherits.
//
// Not Claude Code or Codex: neither is started from PATH, Codex sandboxes its own commands, and macOS refuses a
// sandbox inside another. Both read the operator's instructions and command guards instead.
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { findOnPath } from "../../packages/server/src/find-on-path.ts"

/** Programs that open a window, a dialog or somebody's own app. */
const BLOCKED_PROGRAMS = ["open", "osascript", "security", "xcrun", "xcodebuild", "xcode-select"].map((name) => `/usr/bin/${name}`)
/** Apps, by the name of their bundle, wherever it is. */
const BLOCKED_APPS = ["Google Chrome", "Google Chrome Beta", "Google Chrome Canary", "Chromium", "Brave Browser", "Microsoft Edge", "Arc", "Firefox", "Safari", "Simulator"]

const real = (path) => { try { return realpathSync(path) } catch { return path } }
const quoted = (path) => JSON.stringify(path)

/**
 * The macOS sandbox profile: no file under `home` can be read but those under `readable`, and no blocked program
 * or app starts. A file's name and size stay readable one at a time, because resolving a path asks for them of
 * every folder above it; a folder's listing does not. The last rule that matches wins, so exceptions come last.
 */
export function agentGuardProfile({ home, readable }) {
  return [
    "(version 1)",
    "(allow default)",
    ...BLOCKED_PROGRAMS.map((program) => `(deny process-exec (literal ${quoted(program)}))`),
    ...BLOCKED_APPS.map((app) => `(deny process-exec (regex #"/${app}\\.app/"))`),
    '(deny process-exec (regex #"/simctl$"))',
    `(deny file-read-data (subpath ${quoted(real(home))}))`,
    ...readable.map((path) => `(allow file-read-data (subpath ${quoted(real(path))}))`),
    "",
  ].join("\n")
}

/** Puts a guarded stand-in for each of `commands` that is on PATH into `dir`, and `dir` first on `env.PATH`. */
export function guardAgents({ dir, commands, home, readable, env }) {
  mkdirSync(dir, { recursive: true })
  const found = commands.flatMap((command) => { const bin = findOnPath(command, env); return bin ? [{ command, bin }] : [] })
  const profile = join(dir, "agent.sb")
  writeFileSync(profile, agentGuardProfile({ home, readable: [...readable, ...found.map(({ bin }) => bin)] }))
  for (const { command, bin } of found) {
    const standIn = join(dir, command)
    writeFileSync(standIn, `#!/bin/sh\nexec /usr/bin/sandbox-exec -f '${profile}' '${bin}' "$@"\n`)
    chmodSync(standIn, 0o755)
  }
  env.PATH = [dir, env.PATH].filter(Boolean).join(delimiter)
  return found.map(({ command }) => command)
}
