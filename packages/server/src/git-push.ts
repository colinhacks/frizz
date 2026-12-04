import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import type { GitPushCommit, GitPushResult, GitPushState } from "@frizz/shared"
import { RpcRefusal } from "@frizz/rpc/server"
import { checkoutGitOut as gitOut } from "./checkout-git.ts"
import { endDaemonTree } from "./backend/daemon-tree.ts"
import { githubRemoteNameWithOwner } from "./github.ts"

// WHAT A CHECKOUT HAS NOT PUSHED, AND A BUTTON THAT PUSHES IT (colinhacks/frizz#218, 2026-12-03). A project
// whose instructions say "commit locally" leaves its threads' work on a local branch, and the only ways to
// push it were a terminal or a model turn spent on a command that needs no judgment. This reads the state the
// status row's chip and a registered worktree's rail line draw, and runs the one push they offer.
//
// FRIZZ PUSHES ONLY WHERE A PLAIN `git push` WOULD, AND ONLY AS A FAST-FORWARD. The destination is git's own
// push target for the checked-out branch (`%(push)`), never the upstream: a branch `local` tracking
// `origin/main` 69 commits ahead has no push target under `push.default=simple`, because the names differ, so
// it gets no button where a chip that read the upstream would have offered to push all 69 onto `main`.
// `%(push)` is the LOCAL tracking ref, which is what the commits are compared with; the branch it stands for on
// the remote is read off `push.default` and the upstream the way git reads them (`remoteRefFor`), because a
// fetch mapping such as `+refs/heads/*:refs/remotes/origin/cached/*` makes the two differ. A remote with push
// refspecs of its own, or a push URL other than its fetch URL (where the tracking refs describe some other
// repository), gets no button: the panel could not say truthfully what the push would send.
//
// NEVER A FORCE, A MERGE, A REBASE OR A PULL. A branch behind its destination cannot be pushed, and the web
// offers to hand it to a thread instead, which can read what is arriving and use judgment. The push sends
// exactly what the human was shown. It names the commit (`<sha>:<remote ref>`), so a commit that lands
// between the click and the push does not ride along. It is refused if the remote's address, or where this
// checkout last saw its branch, changed since (`remoteKey`). And it leases on that last-seen position
// (`--force-with-lease=<ref>:<sha>`): the remote takes the update only if its branch is still exactly there,
// and HEAD descends from it, so the update is a fast-forward of the commits listed and nothing else. Without
// the lease, a remote that is BEHIND the last fetch (a remote URL swapped for a mirror, a branch reset) would
// take more commits than the panel listed. A push refused that way fetches that one branch, so the panel
// then shows what is really there. It carries no tags (`push.followTags` would publish an annotated tag, which
// can start a release) and no submodule pushes.
//
// IT USES THE PERSON'S OWN GIT SIGN-IN (SSH agent, credential helper), never Frizz's GitHub credential, which
// stays read-only (github-credential.ts). It runs with no terminal, so a prompt for a password or a passphrase
// fails at once. AN SSH AGENT CAN STILL WAIT: one that asks for a fingerprint before it signs (Lowkey on the
// maintainer's Mac) holds the push until someone touches the sensor, and nobody will when the button was
// pressed on a phone. So the request answers within ANSWER_WITHIN_MS either way, under the relay's 30s
// (packages/relay board-socket.ts), the push keeps going on its own up to PUSH_TIMEOUT_MS, and the state
// read says it is running, then how it ended. A second push from the same checkout is refused meanwhile, and
// a push past its time is stopped with its whole process group: killing `git` alone left its `ssh` waiting.
//
// THE STATE IS POLLED, so a checkout with nothing to push costs three git reads (`resolveSummary`); what the
// panel lists, and the checks above, are read only while there is something to push.

const MAX_COMMITS = 50
/** Long enough for a slow network or a pre-push hook that runs a test suite; past it the push is stopped. */
const PUSH_TIMEOUT_MS = 10 * 60_000
/** The fetch after a refused push: one branch. */
const FETCH_TIMEOUT_MS = 2 * 60_000
/** How long the request waits for the push before answering that it is still running. */
const ANSWER_WITHIN_MS = 15_000
/** How long a failed push's message stays on the panel while the branch has not moved. */
const FAILURE_SHOWN_MS = 60 * 60_000
/** Git's output kept from a push: its tail, where the error is. A chatty pre-push hook can print megabytes. */
const OUTPUT_KEPT = 32_000

/**
 * Paths that run as code, or that a coding agent reads as instructions, once they are checked out. An
 * incoming commit that touches one deserves a human read before a thread merges it.
 */
const RUNS_AS_CODE = [
  /^\.github\//,
  /^\.claude\//,
  /^\.codex\//,
  /^\.agents\//,
  /^\.cursor\//,
  /^\.vscode\//,
  /^\.husky\//,
  /^\.mcp\.json$/,
  /^\.envrc$/,
  /^\.pre-commit-config\.ya?ml$/,
  /^\.?lefthook(-local)?\.ya?ml$/,
  /(^|\/)githooks?\//,
  /(^|\/)hooks\//,
  /(^|\/)(AGENTS|CLAUDE|FRIZZ)(\.local)?\.md$/,
]

export const runsAsCode = (path: string): boolean => RUNS_AS_CODE.some((re) => re.test(path))

/** `%H\x1f%s\x1f%an\x1f%ct` records, one per line; with `--name-only`, each opens with \x1e and its paths follow. */
export function parseLog(out: string, withPaths = false): GitPushCommit[] {
  const records = withPaths ? out.split("\x1e").slice(1) : out.split("\n")
  const commits: GitPushCommit[] = []
  for (const record of records) {
    const [head, ...rest] = record.split("\n")
    const [sha, subject, author, at] = (head ?? "").split("\x1f")
    if (!sha || subject === undefined || author === undefined || at === undefined) continue
    const sensitive = withPaths ? rest.map((p) => p.trim()).filter((p) => p && runsAsCode(p)) : []
    commits.push({ sha, subject, author, at: Number(at) * 1000, ...(sensitive.length ? { sensitive } : {}) })
  }
  return commits
}

const LOG_FORMAT = "--format=%H%x1f%s%x1f%an%x1f%ct"

type Refused = { ok: false; branch: string | null; head: string | null; reason: string }

/** The cheap half: where `git push` would go by its tracking ref, and how far apart the two are. */
type Summary = {
  ok: true
  branch: string
  head: string
  mode: string
  remote: string
  /** Its local tracking ref, `refs/remotes/origin/main`, which may not exist yet. */
  trackingRef: string
  /** `%(push:short)`: what the chip would name before the remote branch is worked out. */
  pushShort: string
  upstreamRemote: string
  /** The remote does not have the branch yet. */
  publish: boolean
  ahead: number
  behind: number
}

/**
 * A summary whose push was checked: the branch on the remote it updates, `origin/main` to name it, the
 * remote's URL, and `base`, the commit this checkout last saw that branch at ("" when the remote does not
 * have it), which the push leases on.
 */
type Target = Summary & { remoteRef: string; destination: string; url: string; base: string }

/**
 * What the panel names the remote by: its address and where this checkout last saw its branch. A push is
 * refused when either changed since the panel was shown, since `origin/main` alone would still match after
 * `git remote set-url` or a fetch. A digest, because a URL can carry a token and the state goes to every
 * device that reads the board.
 */
export const remoteKeyOf = (url: string, base: string): string => createHash("sha256").update(`${url}\0${base}`).digest("hex").slice(0, 16)

const REF_FIELDS = ["objectname", "push", "push:short", "push:remotename", "push:track", "upstream:short", "upstream:remotename"]

async function resolveSummary(root: string): Promise<Summary | Refused> {
  const [branchOut, modeOut] = await Promise.all([
    // The full name: `--short` gives `heads/main` where a tag is also called `main`.
    gitOut(["symbolic-ref", "--quiet", "HEAD"], root),
    gitOut(["config", "--get", "push.default"], root),
  ])
  const symbolic = branchOut?.trim() ?? ""
  const branch = symbolic.startsWith("refs/heads/") ? symbolic.slice("refs/heads/".length) : null
  if (!branch) {
    const head = (await gitOut(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], root))?.trim() || null
    return { ok: false, branch, head, reason: head ? "HEAD is detached, so there is no branch to push" : "This folder has no commits to push" }
  }
  const out = (await gitOut(["for-each-ref", `--format=${REF_FIELDS.map((f) => `%(${f})`).join("%00")}`, `refs/heads/${branch}`], root)) ?? ""
  const [head = "", trackingRef = "", pushShort = "", pushRemote = "", track = "", upstream = "", upstreamRemote = ""] = (out.split("\n")[0] ?? "").split("\0")
  if (!head) return { ok: false, branch, head: null, reason: "This checkout has no commits yet" }
  // `%(push:remotename)` is empty for a branch with no upstream even where `git push` would fall back to
  // `origin`, while `%(push)` still names the ref. So the remote is the configured one that ref sits under.
  let remote = pushRemote
  if (!remote && trackingRef) {
    const remotes = ((await gitOut(["remote"], root)) ?? "").split("\n").map((r) => r.trim()).filter(Boolean)
    remote = remotes.filter((r) => trackingRef.startsWith(`refs/remotes/${r}/`)).sort((a, b) => b.length - a.length)[0] ?? ""
  }
  const mode = modeOut?.trim() || "simple"
  if (!remote || !trackingRef.startsWith(`refs/remotes/${remote}/`)) {
    return { ok: false, branch, head, reason: noTargetReason(branch, mode, upstream, pushRemote, upstreamRemote) }
  }
  const publish = track === "[gone]"
  let ahead = Number(/ahead (\d+)/.exec(track)?.[1] ?? 0)
  const behind = Number(/behind (\d+)/.exec(track)?.[1] ?? 0)
  // A branch the remote does not have yet: what goes is every commit the remote has under no branch it is
  // known to hold.
  if (publish) ahead = Number((await gitOut(["rev-list", "--count", head, "--not", `--remotes=${remote}`], root))?.trim()) || 0
  return { ok: true, branch, head, mode, remote, trackingRef, pushShort, upstreamRemote, publish, ahead, behind }
}

/** Why git names no push target for the branch (`%(push)` is empty). */
function noTargetReason(branch: string, mode: string, upstream: string, pushRemote: string, upstreamRemote: string): string {
  if (mode === "nothing") return "push.default is nothing, so a plain git push sends nothing"
  if (upstreamRemote === ".") return `${branch} tracks the local branch ${upstream}, so a plain git push has nowhere to send it`
  // A fork workflow: pulls from one remote, pushes to another. `git push` would send it, but git reports no
  // push target for it, so Frizz can't tell what that remote already has.
  if (upstream && pushRemote && pushRemote !== upstreamRemote) return `${branch} pulls from ${upstreamRemote} and pushes to ${pushRemote}, which Frizz doesn't push`
  if (upstream && mode === "simple") return `${branch} tracks ${upstream}, but a plain git push refuses it because the branch names differ`
  if (!upstream) return `${branch} has no upstream, so a plain git push wouldn't know where to send it`
  return `A plain git push doesn't push ${branch} anywhere (push.default is ${mode})`
}

/**
 * The branch on the remote that a plain `git push` updates, as git decides it (git-config `push.default`), or
 * null where it would push nothing.
 */
export function remoteRefFor(mode: string, branch: string, f: { remote: string; publish: boolean; upstreamRemote: string; upstreamRef: string }): string | null {
  const own = `refs/heads/${branch}`
  switch (mode) {
    case "current":
      return own
    // Pushes only branches the remote already has, so it never publishes one.
    case "matching":
      return f.publish ? null : own
    case "upstream":
    case "tracking":
      return f.remote === f.upstreamRemote && f.upstreamRef ? f.upstreamRef : null
    // To its upstream, only when the names agree. (A branch that pushes to another remote than its
    // upstream's gets no push target from git, so it never gets here: noTargetReason.)
    case "simple":
      return f.remote === f.upstreamRemote && f.upstreamRef === own ? own : null
    default:
      return null
  }
}

/** The checks that need more than the summary, run only when there is something to push. */
async function confirmTarget(root: string, s: Summary): Promise<Target | Refused> {
  const refused = (reason: string): Refused => ({ ok: false, branch: s.branch, head: s.head, reason })
  const lines = (out: string | undefined) => (out ?? "").split("\n").map((l) => l.trim()).filter(Boolean)
  const [upstreamRefs, pushSpecs, mirror, url, pushUrls, base] = await Promise.all([
    gitOut(["config", "--get-all", `branch.${s.branch}.merge`], root).then(lines),
    gitOut(["config", "--get-all", `remote.${s.remote}.push`], root).then(lines),
    gitOut(["config", "--type=bool", "--get", `remote.${s.remote}.mirror`], root).then((v) => v?.trim() === "true"),
    gitOut(["remote", "get-url", s.remote], root).then((v) => v?.trim() ?? ""),
    // Every push URL: git sends to each one, so each must be the repository the tracking refs describe.
    gitOut(["remote", "get-url", "--push", "--all", s.remote], root).then(lines),
    s.publish ? "" : gitOut(["rev-parse", "--verify", "--quiet", s.trackingRef], root).then((v) => v?.trim() ?? ""),
  ])
  if (pushSpecs.length) return refused(`${s.remote} has push refspecs of its own, so Frizz can't say what a push would send`)
  if (mirror) return refused(`${s.remote} is a mirror, which git pushes every ref to`)
  if (pushUrls.length !== 1 || pushUrls[0] !== url) return refused(`${s.remote} pushes somewhere other than it fetches from, so Frizz can't tell what's already there`)
  // Git refuses a branch with several upstreams only where it reads the upstream to choose or check the
  // destination: `upstream`, and `simple` to the upstream's own remote. `current` and `matching` ignore it.
  const readsUpstream = s.mode === "upstream" || s.mode === "tracking" || (s.mode === "simple" && s.remote === s.upstreamRemote)
  if (readsUpstream && upstreamRefs.length > 1) return refused(`${s.branch} has ${upstreamRefs.length} upstream branches, so a plain git push refuses it`)
  const remoteRef = remoteRefFor(s.mode, s.branch, { remote: s.remote, publish: s.publish, upstreamRemote: s.upstreamRemote, upstreamRef: upstreamRefs[0] ?? "" })
  if (!s.publish && !base) return refused(`Git can't read where ${s.pushShort} is`)
  if (!remoteRef?.startsWith("refs/heads/")) {
    return refused(s.mode === "matching" && s.publish
      ? `push.default is matching, which skips a branch ${s.remote} doesn't have yet`
      : `A plain git push doesn't push ${s.branch} anywhere (push.default is ${s.mode})`)
  }
  return { ...s, remoteRef, destination: `${s.remote}/${remoteRef.slice("refs/heads/".length)}`, url, base }
}

async function resolveTarget(root: string): Promise<Target | Refused> {
  const summary = await resolveSummary(root)
  return summary.ok ? confirmTarget(root, summary) : summary
}

function emptyState(root: string, fields: Partial<GitPushState>): GitPushState {
  return { root, branch: null, head: null, destination: null, githubRepo: null, ahead: 0, behind: 0, outgoing: [], incoming: [], uncommitted: 0, ...fields }
}

/** What `root`'s checked-out branch has not pushed to where `git push` would send it. Never throws. */
export async function readPushState(root: string): Promise<GitPushState> {
  if (!existsSync(root)) return emptyState(root, { reason: "This checkout is no longer on disk" })
  const summary = await resolveSummary(root)
  const job = jobState(root, summary.head)
  if (!summary.ok) return emptyState(root, { branch: summary.branch, head: summary.head, reason: summary.reason, ...job })
  // Nothing to push: no chip is drawn, so nothing it would show, or check, is read.
  if (summary.ahead === 0) {
    const { branch, head, pushShort, behind, publish } = summary
    return { ...emptyState(root, { branch, head, destination: pushShort, behind }), ...(publish ? { publish } : {}), ...job }
  }
  const target = await confirmTarget(root, summary)
  if (!target.ok) return emptyState(root, { branch: target.branch, head: target.head, reason: target.reason, ...job })
  const { branch, head, remote, trackingRef, destination, publish, ahead, behind, url, base } = target
  const outgoingRange = publish ? [head, "--not", `--remotes=${remote}`] : [`${trackingRef}..${head}`]
  const incomingRange = `${head}..${trackingRef}`
  const [outgoing, status, incomingWithPaths, incomingPaths] = await Promise.all([
    gitOut(["log", LOG_FORMAT, `--max-count=${MAX_COMMITS}`, ...outgoingRange], root),
    gitOut(["status", "--porcelain"], root),
    behind > 0 ? gitOut(["log", "--format=%x1e%H%x1f%s%x1f%an%x1f%ct", "--name-only", `--max-count=${MAX_COMMITS}`, incomingRange], root) : "",
    // Every path the destination changed since the two parted, not only those of the commits listed.
    behind > 0 ? gitOut(["diff", "--name-only", "-z", "--no-renames", `${head}...${trackingRef}`], root) : "",
  ])
  // A partial clone without the incoming commits' trees cannot say which files they change, and the read
  // never fetches them (checkout-git.ts). The commits themselves are here, so they are still listed, and the
  // panel says their files went unchecked rather than implying none of them run as code.
  const incomingUnchecked = incomingWithPaths === undefined || incomingPaths === undefined
  const incoming = incomingWithPaths === undefined
    ? parseLog((await gitOut(["log", LOG_FORMAT, `--max-count=${MAX_COMMITS}`, incomingRange], root)) ?? "")
    : parseLog(incomingWithPaths, true)
  const incomingSensitive = (incomingPaths ?? "").split("\0").filter((p) => p && runsAsCode(p))
  return {
    root,
    branch,
    head,
    destination,
    remoteKey: remoteKeyOf(url, base),
    githubRepo: githubRemoteNameWithOwner(url),
    ...(publish ? { publish } : {}),
    ahead,
    behind,
    outgoing: parseLog(outgoing ?? ""),
    incoming,
    ...(incomingSensitive.length ? { incomingSensitive } : {}),
    ...(incomingUnchecked ? { incomingUnchecked } : {}),
    uncommitted: (status ?? "").split("\n").filter(Boolean).length,
    ...job,
  }
}

/** Why a failed push failed, in words a person can act on, with git's own output under them. */
export function pushFailure(output: string): string {
  const said = output.trim()
  const withSaid = (lead: string) => (said ? `${lead}\n\n${said}` : lead)
  if (/agent refused operation|signing failed/i.test(said)) return withSaid("SSH agent didn't approve the push.")
  if (/terminal prompts disabled|could not read (Username|Password)|Permission denied \(publickey|Host key verification failed|passphrase|Authentication failed/i.test(said)) {
    return withSaid("Git can't prompt for credentials here. Push once from a terminal to sign in.")
  }
  if (/\[(remote )?rejected\]|non-fast-forward|fetch first|protected branch|hook declined/i.test(said)) return withSaid("Remote refused the push.")
  return withSaid("git push failed.")
}

interface PushJob {
  head: string
  since: number
  /** Unset while the push runs. */
  ended?: { at: number; error?: string }
}

const jobs = new Map<string, PushJob>()

/**
 * What the state read says about a push from this checkout: running; or, once it ended, how (`lastPush`, for
 * the device waiting on it), and its failure while that still describes this HEAD (`pushError`, for the panel).
 */
function jobState(root: string, head: string | null): Pick<GitPushState, "pushingSince" | "pushError" | "lastPush"> {
  const job = jobs.get(root)
  if (!job) return {}
  if (!job.ended) return { pushingSince: job.since }
  const { error, at } = job.ended
  if (Date.now() - at > FAILURE_SHOWN_MS) return {}
  const lastPush = { since: job.since, ok: !error }
  return error && job.head === head ? { lastPush, pushError: error } : { lastPush }
}

/** How a push that outlived its request ended: what it pushed, or why it failed. */
export type LatePushEnd = { pushed: number; error?: undefined } | { error: string }

/**
 * Push `root`'s branch to where `git push` would, if it is still exactly what the human saw and a
 * fast-forward. `onLateEnd` hears how a push ended when the request had already answered that it was running.
 */
export async function pushCheckout(
  root: string,
  expect: { head: string; destination: string; remoteKey: string },
  { timeoutMs = PUSH_TIMEOUT_MS, answerWithinMs = ANSWER_WITHIN_MS, onLateEnd }: { timeoutMs?: number; answerWithinMs?: number; onLateEnd?: (end: LatePushEnd) => void } = {},
): Promise<GitPushResult> {
  const running = jobs.get(root)
  if (running && !running.ended) throw new RpcRefusal("A push is already running.")
  // Claimed before the first await, so a second click cannot pass the check above while this one resolves.
  const job: PushJob = { head: expect.head, since: Date.now() }
  jobs.set(root, job)
  let target: Target
  try {
    const resolved = await resolveTarget(root)
    if (!resolved.ok) throw new RpcRefusal(`${resolved.reason}.`)
    target = resolved
    if (target.head !== expect.head || target.destination !== expect.destination) {
      throw new RpcRefusal("The branch changed. Review the commits and push again.")
    }
    if (remoteKeyOf(target.url, target.base) !== expect.remoteKey) {
      throw new RpcRefusal(`${target.remote} changed since this was shown. Review the commits and push again.`)
    }
    if (target.behind > 0) {
      throw new RpcRefusal(`${target.destination} is ${target.behind} commit${target.behind === 1 ? "" : "s"} ahead. Merge them first.`)
    }
    if (target.ahead === 0) throw new RpcRefusal("Nothing to push.")
  } catch (err) {
    // Refused before anything ran: the panel goes back to what it showed.
    if (running) jobs.set(root, running)
    else jobs.delete(root)
    throw err
  }
  const pushed = runPush(root, target, timeoutMs).then(
    (output): GitPushResult => {
      job.ended = { at: Date.now() }
      return { pushed: target.ahead, destination: target.destination, output }
    },
    (err: Error) => {
      job.ended = { at: Date.now(), error: err.message }
      throw new RpcRefusal(err.message)
    },
  )
  // Settled here or by the state read; never an unhandled rejection once the request has answered.
  pushed.catch(() => {})
  let timer: ReturnType<typeof setTimeout> | undefined
  const stillRunning = new Promise<GitPushResult>((resolve) => {
    timer = setTimeout(() => resolve({ pushed: 0, destination: target.destination, output: "", running: true, since: job.since }), answerWithinMs)
  })
  let result: GitPushResult
  try {
    result = await Promise.race([pushed, stillRunning])
  } finally {
    clearTimeout(timer)
  }
  if (result.running && onLateEnd) pushed.then((done) => onLateEnd({ pushed: done.pushed }), (err: Error) => onLateEnd({ error: err.message }))
  return result
}

/** The push itself; a refusal because the remote moved fetches that branch, so the next read shows it. */
async function runPush(root: string, target: Target, timeoutMs: number): Promise<string> {
  const env = await remoteEnv(root)
  // The branch alone, as shown: leased on where the panel saw the remote branch (see the header), no tags
  // `push.followTags` would carry along, no submodule pushes.
  const pushed = await runRemote(root, [
    "push", `--force-with-lease=${target.remoteRef}:${target.base}`, "--no-follow-tags", "--recurse-submodules=no",
    target.remote, `${target.head}:${target.remoteRef}`,
  ], env, timeoutMs)
  if (pushed.ok) return pushed.output
  if (pushed.stopped) throw new Error(`Push timed out after ${durationLabel(timeoutMs)}.${pushed.output ? `\n\n${pushed.output}` : ""}`)
  // The remote branch is not where this checkout last saw it, so the panel was stale and would offer the same
  // push forever. Fetch that one branch, so the next read shows what is really there.
  if (/\((stale info|fetch first|non-fast-forward)\)/.test(pushed.output)) {
    const fetched = await runRemote(root, ["fetch", "--no-tags", "--no-recurse-submodules", target.remote, target.remoteRef], env, FETCH_TIMEOUT_MS)
    if (fetched.ok) throw new Error(`${target.destination} changed since the last fetch. It's fetched now, so this shows what's there.\n\n${pushed.output}`)
    // The branch was deleted on the remote (a merged PR's branch, say). Fetching it fails and leaves the old
    // tracking ref, so the panel would offer the same refused push forever. Only once the remote has said the
    // branch is not there, never on a network or sign-in failure, forget it, if it is still where the lease
    // saw it: the next read then offers to publish the branch, where git would. `--no-deref`: a tracking ref
    // that is a symbolic ref (to `refs/heads/main`, say) is dropped itself, never the branch it points at.
    if (target.base && /couldn't find remote ref/i.test(fetched.output)) {
      if ((await gitOut(["update-ref", "--no-deref", "-d", target.trackingRef, target.base], root)) !== undefined) {
        throw new Error(`${target.destination} was deleted on ${target.remote}. Review the commits and push again to publish it.\n\n${pushed.output}`)
      }
    }
  }
  throw new Error(pushFailure(pushed.output))
}

/** The environment a command that talks to a remote runs in: no prompt it could hang on. */
async function remoteEnv(root: string): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" }
  // ssh asks for a passphrase on the controlling terminal when there is one, which would hang the push. Keep
  // the person's own ssh command when they set one; otherwise forbid the prompt.
  if (!process.env.GIT_SSH_COMMAND && !process.env.GIT_SSH && !(await gitOut(["config", "core.sshCommand"], root))?.trim()) {
    env.GIT_SSH_COMMAND = "ssh -o BatchMode=yes"
  }
  return env
}

/**
 * A git command that talks to a remote, in its own process group, so one past its time is stopped with its
 * ssh. Settles once, and at the latest shortly after it is stopped: a process that will not die must not hold
 * the checkout's push slot (`jobs`) forever.
 */
function runRemote(root: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<{ ok: boolean; stopped: boolean; output: string }> {
  return new Promise((resolve) => {
    const child = spawn("git", ["-c", "core.fsmonitor=false", ...args], { cwd: root, env, detached: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] })
    let output = ""
    const take = (chunk: string) => {
      output += chunk
      if (output.length > 2 * OUTPUT_KEPT) output = output.slice(-OUTPUT_KEPT)
    }
    child.stdout.setEncoding("utf8").on("data", take)
    child.stderr.setEncoding("utf8").on("data", take)
    let stopped = false
    let settled = false
    const settle = (ok: boolean, said: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const trimmed = said.trim()
      resolve({ ok: ok && !stopped, stopped, output: trimmed.length > OUTPUT_KEPT ? `…${trimmed.slice(-OUTPUT_KEPT)}` : trimmed })
    }
    // POSIX: the whole group, `git` and the `ssh` it started. Windows has no process groups (a negative pid
    // throws), so `taskkill /T` ends the tree there, as it does for the agent daemons (daemon-tree.ts).
    const stopTree = (signal: NodeJS.Signals) => {
      if (!child.pid) return
      if (process.platform === "win32") return endDaemonTree(child.pid, signal)
      try {
        process.kill(-child.pid, signal)
      } catch {
        // Already gone.
      }
    }
    const timer = setTimeout(() => {
      stopped = true
      stopTree("SIGTERM")
      setTimeout(() => stopTree("SIGKILL"), 2_000).unref()
      setTimeout(() => settle(false, output), 5_000).unref()
    }, timeoutMs)
    child.on("error", (err) => settle(false, err.message))
    // `exit`, not `close`: an ssh that outlives git (a ControlPersist master) can hold the pipes open. The
    // short wait lets output already written drain first.
    // The deadline is cleared at exit, not after the drain: a push that ended just before it is not a timeout.
    child.on("exit", (code) => {
      clearTimeout(timer)
      setTimeout(() => settle(code === 0, output), 50)
    })
  })
}

/** `10m`, `90s`: the house duration grammar (web lib/durationLabels.ts). */
function durationLabel(ms: number): string {
  return ms >= 60_000 && ms % 60_000 === 0 ? `${ms / 60_000}m` : `${Math.round(ms / 1000)}s`
}
