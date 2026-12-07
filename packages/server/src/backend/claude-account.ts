import { readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

// WHICH CLAUDE ACCOUNT IS SIGNED IN, from Claude Code's own account record. Read by the server
// (auth-status.ts, for the popover's "signed in as", and claude-quota.ts, which stamps cached usage
// readings with it) and by the broker daemon (claude-agent-broker.ts, which files a session's rate-limit
// reports under it). The daemon is bundled as its own entry, so this module imports nothing of Frizz's:
// reaching it through auth-status.ts would triple the daemon's module graph (24 modules to 73).
//
// Purely a read: every reader returns undefined rather than throwing.

// An email-shaped string, capped at the RFC-max 320 chars — the shared AccountEmails schema rejects
// anything longer, and a corrupt account record must not put arbitrary text into the popover.
export function asEmail(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const email = value.trim()
  return email.length <= 320 && /^[^\s@]+@[^\s@]+$/.test(email) ? email : undefined
}

// Claude Code's account record. NOTE this is `.claude.json` beside the config dir, NOT the
// `.credentials.json` INSIDE it: the credential file (and the Keychain item that replaces it on macOS)
// carries the token and no identity at all. With CLAUDE_CONFIG_DIR set, Claude Code moves this file
// into that dir, so it tracks the same override claudeConfigDir() honors. `env` and `home` are for the
// broker daemon, which asks about the environment its Claude Code was started with, not its own.
export function claudeAccountFile(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const override = env.CLAUDE_CONFIG_DIR
  return override && override.trim() ? join(override, ".claude.json") : join(home, ".claude.json")
}

// That file also holds Claude Code's entire per-project history — it is routinely a few hundred KB, and
// readAuthSnapshot is polled by every open tab. Memoize on the file's identity so the parse happens once
// per actual write instead of once per poll. The inode and ctime are in the key because an account helper
// may swap the file by rename: a same-size replacement inside one mtime tick is still a new inode.
let claudeAccountMemo: { path: string; ino: number; mtimeMs: number; ctimeMs: number; size: number; email: string | undefined } | undefined

/**
 * The email of the account Claude Code is signed in as. Also the account every cached usage reading is
 * keyed by (claude-quota.ts stamps a reading with it, claude-quota-observed.ts files session reports
 * under it), so an account switch never serves the previous account's numbers. Undefined when Claude
 * Code left no account record, which is the case for an environment token or a token broker.
 */
export function readClaudeAccountEmail(path = claudeAccountFile()): string | undefined {
  let stat: { ino: number; mtimeMs: number; ctimeMs: number; size: number }
  try {
    stat = statSync(path)
  } catch {
    return undefined
  }
  const memo = claudeAccountMemo
  if (memo && memo.path === path && memo.ino === stat.ino && memo.mtimeMs === stat.mtimeMs && memo.ctimeMs === stat.ctimeMs && memo.size === stat.size) return memo.email
  let email: string | undefined
  try {
    const doc = JSON.parse(readFileSync(path, "utf8")) as { oauthAccount?: { emailAddress?: unknown } }
    email = asEmail(doc?.oauthAccount?.emailAddress)
  } catch {
    email = undefined
  }
  claudeAccountMemo = { path, ino: stat.ino, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, size: stat.size, email }
  return email
}
