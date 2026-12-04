import { execFileOffThread, type OffThreadExecResult } from "./off-thread-exec.ts"

// GIT READS OF A CHECKOUT THE SERVER DID NOT MAKE: the project's own, or one a thread registered as its own.
// The rail's Changes group (worktree-changes.ts) and the push button's state (git-push.ts) both read one,
// and each carried its own copy of these options until 2026-12-03, so a third reader could forget one. They
// live here so every read takes them all:
//
// - `core.fsmonitor=false`: a checkout's config can name an fsmonitor hook, which git would run.
// - `log.showSignature=false`: with it on, `git log` runs `gpg.program` on every signed commit it lists.
// - `GIT_OPTIONAL_LOCKS=0`: a read must not refresh the index, which takes `index.lock` out from under the
//   worker's own git commands in that checkout.
// - `GIT_TERMINAL_PROMPT=0`: nothing here may wait on a prompt nobody can answer.
// - `GIT_NO_LAZY_FETCH=1`: in a partial clone, a read that needs a missing tree would fetch it from the
//   remote, over ssh, from a poll: network traffic, and an SSH agent that asks for a fingerprint.
// - `LC_ALL=C`: output is parsed, so it must not be translated.
// - READ_TIMEOUT_MS: a read that hangs (a stale NFS mount, a lock) gives up rather than holding its poll.
//
// A diff that reads file contents adds `--no-ext-diff` / `--no-textconv` itself (worktree-changes.ts).

const SAFE_CONFIG = ["-c", "core.fsmonitor=false", "-c", "log.showSignature=false"]
const READ_TIMEOUT_MS = 60_000

export function checkoutGit(args: readonly string[], cwd: string): Promise<OffThreadExecResult> {
  return execFileOffThread("git", [...SAFE_CONFIG, ...args], {
    cwd,
    env: { ...process.env, LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" },
    maxBuffer: 16 << 20,
    timeout: READ_TIMEOUT_MS,
  })
}

/** A read's stdout, or undefined when git failed: a missing ref, a folder that is no longer a checkout. */
export async function checkoutGitOut(args: readonly string[], cwd: string): Promise<string | undefined> {
  try {
    return (await checkoutGit(args, cwd)).stdout
  } catch {
    return undefined
  }
}
