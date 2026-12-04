import { existsSync } from "node:fs"
import type { GitPushCommit, GitPushResult, GitPushState } from "@frizz/shared"
import { RpcRefusal } from "@frizz/rpc/server"
import { githubRemoteNameWithOwner } from "./github.ts"
import { execFileOffThread, type OffThreadExecError } from "./off-thread-exec.ts"

// WHAT A CHECKOUT HAS NOT PUSHED, AND A BUTTON THAT PUSHES IT (2026-12-04). A project whose instructions say
// "commit locally" leaves its threads' work on a local branch, and the only ways to push it were a terminal
// or a model turn spent on a command that needs no judgment. This reads the state the status row's chip and
// a registered worktree's rail foot draw, and runs the one push they offer.
//
// FRIZZ PUSHES ONLY WHERE A PLAIN `git push` WOULD, AND ONLY AS A FAST-FORWARD. The destination is git's
// own `@{push}` for the checked-out branch, never the upstream: in the checkout this was written in,
// `local` tracks `origin/main` 69 commits ahead, and `git push` refuses it under `push.default=simple`
// because the names differ. A chip that read the upstream would have offered to push all 69 onto
// someone else's `main`. Where `@{push}` does not resolve, there is no button and `reason` says why.
//
// NEVER A FORCE, A MERGE, A REBASE OR A PULL. A branch that is behind its destination cannot be pushed, and
// the web offers to hand it to a thread instead, which can read what is arriving and use judgment. The
// push names the exact commit the human was shown (`<sha>:refs/heads/<branch>`), so a commit that lands
// between the click and the push does not ride along.
//
// IT USES THE PERSON'S OWN GIT SIGN-IN (SSH agent, credential helper), never Frizz's GitHub credential,
// which stays read-only (github-credential.ts). It runs with no terminal, so a prompt for a password or a
// passphrase fails at once instead of hanging the request. A read-and-answer remote session cannot push
// (remote-gate.ts has `gitPush` as `full`, like `dispatch`, which could start a thread that pushes anyway).

const MAX_COMMITS = 50

/** Paths that run as code once checked out. A commit arriving with one of these deserves a human read. */
const SENSITIVE = [/^\.github\//, /^\.claude\//, /^\.codex\//, /^\.cursor\//, /^\.vscode\//, /^\.husky\//, /^\.mcp\.json$/, /(^|\/)githooks?\//, /(^|\/)hooks\//]

const READ_ENV = { LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" }

function git(args: string[], cwd: string, env: Record<string, string> = READ_ENV, timeout?: number) {
  return execFileOffThread("git", ["-c", "core.fsmonitor=false", ...args], {
    cwd,
    env: { ...process.env, ...env },
    maxBuffer: 16 << 20,
    ...(timeout ? { timeout } : {}),
  })
}

async function gitOut(args: string[], cwd: string): Promise<string | undefined> {
  try {
    return (await git(args, cwd)).stdout
  } catch {
    return undefined
  }
}

/** `%H\x1f%s\x1f%an\x1f%ct` records, one per line; with `--name-only`, each opens with \x1e and its paths follow. */
export function parseLog(out: string, withPaths = false): GitPushCommit[] {
  const records = withPaths ? out.split("\x1e").slice(1) : out.split("\n")
  const commits: GitPushCommit[] = []
  for (const record of records) {
    const [head, ...rest] = record.split("\n")
    const [sha, subject, author, at] = (head ?? "").split("\x1f")
    if (!sha || subject === undefined || author === undefined || at === undefined) continue
    const sensitive = withPaths ? rest.map((p) => p.trim()).filter((p) => p && SENSITIVE.some((re) => re.test(p))) : []
    commits.push({ sha, subject, author, at: Number(at) * 1000, ...(sensitive.length ? { sensitive } : {}) })
  }
  return commits
}

const LOG_FORMAT = "--format=%H%x1f%s%x1f%an%x1f%ct"

function emptyState(root: string, fields: Partial<GitPushState>): GitPushState {
  return { root, branch: null, head: null, destination: null, githubRepo: null, ahead: 0, behind: 0, outgoing: [], incoming: [], uncommitted: 0, ...fields }
}

/** What `root`'s checked-out branch has not pushed to where `git push` would send it. Never throws. */
export async function readPushState(root: string): Promise<GitPushState> {
  if (!existsSync(root)) return emptyState(root, { reason: "This checkout is no longer on disk" })
  const [headOut, branchOut, statusOut] = await Promise.all([
    gitOut(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], root),
    gitOut(["symbolic-ref", "--quiet", "--short", "HEAD"], root),
    gitOut(["status", "--porcelain"], root),
  ])
  const head = headOut?.trim() || null
  const branch = branchOut?.trim() || null
  const uncommitted = (statusOut ?? "").split("\n").filter(Boolean).length
  if (!head) return emptyState(root, { branch, uncommitted, reason: "This checkout has no commits yet" })
  if (!branch) return emptyState(root, { head, uncommitted, reason: "HEAD is detached, so there is no branch to push" })

  const target = await pushTarget(root, branch)
  if (!target.destination || !target.remote || !target.trackingRef) {
    const reason = target.upstream
      ? `\`${branch}\` tracks \`${target.upstream}\`, but a plain \`git push\` refuses it because the branch names differ`
      : `\`${branch}\` has no upstream, so a plain \`git push\` wouldn't know where to send it`
    return emptyState(root, { branch, head, uncommitted, reason })
  }
  const { destination, remote, trackingRef } = target
  const githubRepo = githubRemoteNameWithOwner((await gitOut(["remote", "get-url", "--push", remote], root)) ?? "")
  const tracking = (await gitOut(["rev-parse", "--verify", "--quiet", `${trackingRef}^{commit}`], root))?.trim()
  if (!tracking) {
    // A branch the remote does not have yet: pushing it publishes it, which overwrites nothing. What goes is
    // every commit the remote has under no branch it is known to hold.
    const [count, outgoing] = await Promise.all([
      gitOut(["rev-list", "--count", head, "--not", `--remotes=${remote}`], root),
      gitOut(["log", LOG_FORMAT, `--max-count=${MAX_COMMITS}`, head, "--not", `--remotes=${remote}`], root),
    ])
    return {
      root, branch, head, destination, githubRepo, publish: true,
      ahead: Number(count?.trim()) || 0, behind: 0, outgoing: parseLog(outgoing ?? ""), incoming: [], uncommitted,
    }
  }
  const [counts, outgoing, incoming] = await Promise.all([
    gitOut(["rev-list", "--left-right", "--count", `${tracking}...${head}`], root),
    gitOut(["log", LOG_FORMAT, `--max-count=${MAX_COMMITS}`, `${tracking}..${head}`], root),
    gitOut(["log", `--format=%x1e%H%x1f%s%x1f%an%x1f%ct`, "--name-only", `--max-count=${MAX_COMMITS}`, `${head}..${tracking}`], root),
  ])
  const [behind = 0, ahead = 0] = (counts ?? "").trim().split(/\s+/).map(Number)
  return {
    root,
    branch,
    head,
    destination,
    githubRepo,
    ahead: ahead || 0,
    behind: behind || 0,
    outgoing: parseLog(outgoing ?? ""),
    incoming: parseLog(incoming ?? "", true),
    uncommitted,
  }
}

/**
 * Where `git push` sends `branch`: `%(push)` is the remote-tracking ref it would update
 * (`refs/remotes/origin/main`), named even when that ref does not exist yet, and empty when git refuses to
 * choose. `rev-parse @{push}` is not used: it fails for a branch the remote does not have yet.
 */
async function pushTarget(root: string, branch: string) {
  const out = (await gitOut(["for-each-ref", "--format=%(push:short)%00%(push:remotename)%00%(push)%00%(upstream:short)", `refs/heads/${branch}`], root))?.trim() ?? ""
  const [destination = "", named = "", trackingRef = "", upstream = ""] = out.split("\0")
  // `%(push:remotename)` is empty for a branch with no upstream even where `git push` would fall back to
  // `origin`, while `%(push)` still names the ref. So the remote is the configured one that ref sits under.
  let remote = named
  if (!remote && trackingRef) {
    const remotes = ((await gitOut(["remote"], root)) ?? "").split("\n").map((r) => r.trim()).filter(Boolean)
    remote = remotes.filter((r) => trackingRef.startsWith(`refs/remotes/${r}/`)).sort((a, b) => b.length - a.length)[0] ?? ""
  }
  const prefix = `refs/remotes/${remote}/`
  return {
    destination: destination || null,
    remote: remote || null,
    trackingRef: trackingRef.startsWith(prefix) ? trackingRef : null,
    remoteBranch: trackingRef.startsWith(prefix) ? trackingRef.slice(prefix.length) : null,
    upstream: upstream || null,
  }
}

/** Why a failed push failed, in words a person can act on, with git's own output under it. */
export function pushFailure(stderr: string): string {
  const said = stderr.trim()
  const lead = /terminal prompts disabled|could not read (Username|Password)|Permission denied \(publickey|Host key verification failed|passphrase|Authentication failed/i.test(said)
    ? "Git needs a sign-in it can't ask for here. Push once from a terminal so your credential helper or SSH agent keeps it."
    : /\[(remote )?rejected\]|non-fast-forward|fetch first|protected branch/i.test(said)
      ? "The remote refused the push. Nothing went out."
      : "git push failed. Nothing went out."
  return said ? `${lead}\n\n${said}` : lead
}

const pushing = new Set<string>()

/** Push `root`'s branch to its `@{push}`, if it is still exactly what the human saw and a fast-forward. */
export async function pushCheckout(root: string, expect: { head: string; destination: string }): Promise<GitPushResult> {
  if (pushing.has(root)) throw new RpcRefusal("A push from this checkout is already running.")
  pushing.add(root)
  try {
    const state = await readPushState(root)
    if (!state.destination || !state.branch || !state.head) throw new RpcRefusal(state.reason ?? "This branch has nowhere to push.")
    if (state.head !== expect.head || state.destination !== expect.destination) {
      throw new RpcRefusal("The branch moved since this was opened. Look again before pushing.")
    }
    if (state.behind > 0) {
      throw new RpcRefusal(`\`${state.destination}\` has ${state.behind} commit${state.behind === 1 ? "" : "s"} this checkout doesn't. Merge them first.`)
    }
    if (state.ahead === 0) throw new RpcRefusal("Nothing to push.")
    const { remote, remoteBranch } = await pushTarget(root, state.branch)
    if (!remote || !remoteBranch) throw new RpcRefusal("This branch has nowhere to push.")
    const env: Record<string, string> = { LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" }
    // ssh asks for a passphrase on the controlling terminal when there is one, which hangs the request. Keep
    // the person's own ssh command when they set one; otherwise forbid the prompt.
    if (!process.env.GIT_SSH_COMMAND && !process.env.GIT_SSH && !(await gitOut(["config", "core.sshCommand"], root))?.trim()) {
      env.GIT_SSH_COMMAND = "ssh -o BatchMode=yes"
    }
    try {
      const { stdout, stderr } = await git(["push", remote, `${state.head}:refs/heads/${remoteBranch}`], root, env, 180_000)
      return { pushed: state.ahead, destination: state.destination, output: `${stderr}${stdout}`.trim() }
    } catch (err) {
      const e = err as OffThreadExecError
      throw new RpcRefusal(pushFailure(e.killed ? "The push took longer than 3m and was stopped." : `${e.stderr ?? ""}${e.stdout ?? ""}` || e.message))
    }
  } finally {
    pushing.delete(root)
  }
}
