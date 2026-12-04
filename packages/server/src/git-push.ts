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
// push names the exact commit the human was shown (`<sha>:<remote ref>`), so a commit that lands between
// the click and the push does not ride along, and it carries no tags (`push.followTags` would publish any
// annotated tag on those commits, which can start a release) and no submodule pushes.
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
  return (await readState(root)).state
}

/** The state, with the push target it was read against, so a push sends to exactly what was compared. */
async function readState(root: string): Promise<{ state: GitPushState; target?: ResolvedTarget }> {
  if (!existsSync(root)) return { state: emptyState(root, { reason: "This checkout is no longer on disk" }) }
  const [headOut, branchOut, statusOut] = await Promise.all([
    gitOut(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], root),
    gitOut(["symbolic-ref", "--quiet", "--short", "HEAD"], root),
    gitOut(["status", "--porcelain"], root),
  ])
  const head = headOut?.trim() || null
  const branch = branchOut?.trim() || null
  const uncommitted = (statusOut ?? "").split("\n").filter(Boolean).length
  if (!head) return { state: emptyState(root, { branch, uncommitted, reason: "This checkout has no commits yet" }) }
  if (!branch) return { state: emptyState(root, { head, uncommitted, reason: "HEAD is detached, so there is no branch to push" }) }

  const target = await pushTarget(root, branch)
  if ("reason" in target) return { state: emptyState(root, { branch, head, uncommitted, reason: target.reason }) }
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
      target,
      state: {
        root, branch, head, destination, githubRepo, publish: true,
        ahead: Number(count?.trim()) || 0, behind: 0, outgoing: parseLog(outgoing ?? ""), incoming: [], uncommitted,
      },
    }
  }
  const [counts, outgoing, incoming] = await Promise.all([
    gitOut(["rev-list", "--left-right", "--count", `${tracking}...${head}`], root),
    gitOut(["log", LOG_FORMAT, `--max-count=${MAX_COMMITS}`, `${tracking}..${head}`], root),
    gitOut(["log", `--format=%x1e%H%x1f%s%x1f%an%x1f%ct`, "--name-only", `--max-count=${MAX_COMMITS}`, `${head}..${tracking}`], root),
  ])
  const [behind = 0, ahead = 0] = (counts ?? "").trim().split(/\s+/).map(Number)
  return {
    target,
    state: {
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
    },
  }
}

type ResolvedTarget = { destination: string; remote: string; remoteRef: string; trackingRef: string }
type PushTarget = ResolvedTarget | { reason: string }

/**
 * Where a plain `git push` sends `branch`, worked out the way git does, or why it would not push it.
 *
 * `%(push)` is the remote-tracking ref git would update (`refs/remotes/origin/main`), named even when that
 * ref does not exist yet and empty when git refuses to choose; it is what the commits are COMPARED with.
 * The ref the REMOTE is sent is not in it: a fetch mapping like `refs/heads/*:refs/remotes/origin/cached/*`
 * puts a namespace there that is no part of the branch's name on the remote. So the remote ref is read
 * off `push.default` and the branch's upstream, as `git push` reads them. A remote with push refspecs of
 * its own, or a push URL that differs from its fetch URL (where the tracking refs describe some other
 * repository), is declined: the panel could not say truthfully what the push would send.
 */
async function pushTarget(root: string, branch: string): Promise<PushTarget> {
  const out = (await gitOut(["for-each-ref", "--format=%(push:remotename)%00%(push)%00%(upstream:short)", `refs/heads/${branch}`], root))?.trim() ?? ""
  const [named = "", trackingRef = "", upstream = ""] = out.split("\0")
  // `%(push:remotename)` is empty for a branch with no upstream even where `git push` would fall back to
  // `origin`, while `%(push)` still names the ref. So the remote is the configured one that ref sits under.
  let remote = named
  if (!remote && trackingRef) {
    const remotes = ((await gitOut(["remote"], root)) ?? "").split("\n").map((r) => r.trim()).filter(Boolean)
    remote = remotes.filter((r) => trackingRef.startsWith(`refs/remotes/${r}/`)).sort((a, b) => b.length - a.length)[0] ?? ""
  }
  if (!remote || !trackingRef.startsWith(`refs/remotes/${remote}/`)) {
    return {
      reason: upstream
        ? `\`${branch}\` tracks \`${upstream}\`, but a plain \`git push\` refuses it because the branch names differ`
        : `\`${branch}\` has no upstream, so a plain \`git push\` wouldn't know where to send it`,
    }
  }
  const config = (key: string) => gitOut(["config", "--get", key], root).then((v) => v?.trim() ?? "")
  const lines = (out: string | undefined) => (out ?? "").split("\n").map((l) => l.trim()).filter(Boolean)
  const [mode, upstreamRemote, upstreamRefs, pushSpecs, url, pushUrls] = await Promise.all([
    config("push.default"),
    config(`branch.${branch}.remote`),
    gitOut(["config", "--get-all", `branch.${branch}.merge`], root).then(lines),
    gitOut(["config", "--get-all", `remote.${remote}.push`], root).then(lines),
    gitOut(["remote", "get-url", remote], root).then((v) => v?.trim() ?? ""),
    // Every push URL: git sends to each one, so each must be the repository the tracking refs describe.
    gitOut(["remote", "get-url", "--push", "--all", remote], root).then(lines),
  ])
  if (pushSpecs.length) return { reason: `\`${remote}\` has push refspecs of its own, so Frizz can't say what a push would send` }
  if (pushUrls.length !== 1 || pushUrls[0] !== url) return { reason: `\`${remote}\` pushes somewhere other than it fetches from, so Frizz can't tell what's already there` }
  // Git refuses a branch with several upstreams only where it reads the upstream to choose or check the
  // destination: `upstream`, and `simple` to the upstream's own remote. `current` and `matching` ignore it.
  const effectiveMode = mode || "simple"
  const readsUpstream = effectiveMode === "upstream" || effectiveMode === "tracking" || (effectiveMode === "simple" && remote === upstreamRemote)
  if (readsUpstream && upstreamRefs.length > 1) {
    return { reason: `\`${branch}\` has ${upstreamRefs.length} upstream branches, so a plain \`git push\` refuses it` }
  }
  const upstreamRef = upstreamRefs[0] ?? ""
  const own = `refs/heads/${branch}`
  const tracked = (await gitOut(["rev-parse", "--verify", "--quiet", `${trackingRef}^{commit}`], root)) !== undefined
  let remoteRef: string | null
  switch (mode || "simple") {
    case "current":
      remoteRef = own
      break
    case "upstream":
    case "tracking":
      remoteRef = remote === upstreamRemote && upstreamRef ? upstreamRef : null
      break
    case "matching":
      // Matching pushes only branches the remote already has.
      if (!tracked) return { reason: `\`push.default\` is \`matching\`, which skips a branch \`${remote}\` doesn't have yet` }
      remoteRef = own
      break
    case "simple":
      // To its upstream only when the names agree; to another remote (a triangular setup), as `current`.
      remoteRef = remote === upstreamRemote ? (upstreamRef === own ? own : null) : own
      break
    default:
      remoteRef = null
  }
  if (!remoteRef?.startsWith("refs/heads/")) {
    return { reason: `A plain \`git push\` doesn't push \`${branch}\` anywhere (\`push.default\` is \`${mode || "simple"}\`)` }
  }
  return { destination: `${remote}/${remoteRef.slice("refs/heads/".length)}`, remote, remoteRef, trackingRef }
}

/** The environment a command that talks to a remote runs in: no prompt it could hang on. */
async function remoteEnv(root: string): Promise<Record<string, string>> {
  const env: Record<string, string> = { LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" }
  // ssh asks for a passphrase on the controlling terminal when there is one, which hangs the request. Keep
  // the person's own ssh command when they set one; otherwise forbid the prompt.
  if (!process.env.GIT_SSH_COMMAND && !process.env.GIT_SSH && !(await gitOut(["config", "core.sshCommand"], root))?.trim()) {
    env.GIT_SSH_COMMAND = "ssh -o BatchMode=yes"
  }
  return env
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
    const { state, target } = await readState(root)
    if (!state.destination || !state.branch || !state.head) throw new RpcRefusal(state.reason ?? "This branch has nowhere to push.")
    if (state.head !== expect.head || state.destination !== expect.destination) {
      throw new RpcRefusal("The branch moved since this was opened. Look again before pushing.")
    }
    if (state.behind > 0) {
      throw new RpcRefusal(`\`${state.destination}\` has ${state.behind} commit${state.behind === 1 ? "" : "s"} this checkout doesn't. Merge them first.`)
    }
    if (state.ahead === 0) throw new RpcRefusal("Nothing to push.")
    if (!target) throw new RpcRefusal(state.reason ?? "This branch has nowhere to push.")
    const env = await remoteEnv(root)
    try {
      // The branch alone, as shown: no tags `push.followTags` would carry along, no submodule pushes.
      const { stdout, stderr } = await git(
        ["push", "--no-follow-tags", "--recurse-submodules=no", target.remote, `${state.head}:${target.remoteRef}`],
        root, env, 180_000,
      )
      return { pushed: state.ahead, destination: state.destination, output: `${stderr}${stdout}`.trim() }
    } catch (err) {
      const e = err as OffThreadExecError
      const said = e.killed ? "The push took longer than 3m and was stopped." : `${e.stderr ?? ""}${e.stdout ?? ""}` || e.message
      // The remote moved since this checkout last fetched, so the panel's "nothing to merge" was stale and
      // would offer the same push forever. Fetch that one branch, so the next read shows what is arriving.
      if (/\((fetch first|non-fast-forward)\)/.test(said)) {
        const fetched = await git(["fetch", "--no-tags", "--no-recurse-submodules", target.remote, target.remoteRef], root, env, 120_000).then(() => true, () => false)
        if (fetched) throw new RpcRefusal(`\`${state.destination}\` has commits this checkout didn't know about. Nothing went out. They're fetched now, so the panel shows them.\n\n${said.trim()}`)
      }
      throw new RpcRefusal(pushFailure(said))
    }
  } finally {
    pushing.delete(root)
  }
}
