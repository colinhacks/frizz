import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { pushCheckout, pushFailure, readPushState, remoteKeyOf, remoteRefFor, runsAsCode } from "./git-push.ts"

// Real repositories and a real bare remote: the module's whole contract is "push where git would, only as a
// fast-forward", which only git itself can answer.
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
}

/** What the panel sends back with a push: the HEAD, destination and remote it showed. */
function seen(repo: string, head: string, destination = "origin/main") {
  const branch = destination.slice(destination.indexOf("/") + 1)
  let base = ""
  try {
    base = git(repo, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`)
  } catch {
    // Not on the remote yet: published.
  }
  return { head, destination, remoteKey: remoteKeyOf(git(repo, "remote", "get-url", "origin"), base) }
}

/** Running, as opposed to gone or a zombie nobody has reaped yet (a container with no init reaps late). */
function alive(pid: number): boolean {
  try {
    return !execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).trim().startsWith("Z")
  } catch {
    return false
  }
}

function commit(repo: string, file: string, subject: string): string {
  mkdirSync(join(repo, file, ".."), { recursive: true })
  writeFileSync(join(repo, file), `${subject}\n`)
  git(repo, "add", "-A")
  git(repo, "commit", "-qm", subject)
  return git(repo, "rev-parse", "HEAD")
}

function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "frizz-git-push-")))
  const remote = join(dir, "origin.git")
  git(dir, "init", "-q", "--bare", "-b", "main", remote)
  const clone = (name: string) => {
    const repo = join(dir, name)
    git(dir, "clone", "-q", remote, repo)
    for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"], ["push.default", "simple"]]) git(repo, "config", k, v)
    return repo
  }
  const seed = clone("seed")
  git(seed, "checkout", "-q", "-b", "main")
  commit(seed, "a.txt", "init")
  git(seed, "push", "-q", "origin", "main")
  return { dir, remote, repo: clone("repo"), other: clone("other"), done: () => rmSync(dir, { recursive: true, force: true }) }
}

test("lists what main has not pushed, and pushes exactly that as a fast-forward", async () => {
  const { remote, repo, done } = setup()
  try {
    commit(repo, "b.txt", "second")
    const head = commit(repo, "c.txt", "third")
    writeFileSync(join(repo, "loose.txt"), "uncommitted\n")
    const state = await readPushState(repo)
    assert.equal(state.branch, "main")
    assert.equal(state.destination, "origin/main")
    assert.equal(state.head, head)
    assert.deepEqual([state.ahead, state.behind], [2, 0])
    assert.deepEqual(state.outgoing.map((c) => c.subject), ["third", "second"])
    assert.equal(state.uncommitted, 1)
    assert.equal(state.publish, undefined)

    const result = await pushCheckout(repo, seen(repo, head))
    assert.deepEqual([result.pushed, result.destination], [2, "origin/main"])
    assert.equal(git(remote, "rev-parse", "refs/heads/main"), head)
    const after = await readPushState(repo)
    assert.equal(after.ahead, 0)
    assert.equal(after.lastPush?.ok, true)
  } finally {
    done()
  }
})

test("refuses a push when the branch moved after it was shown", async () => {
  const { remote, repo, done } = setup()
  try {
    const shown = commit(repo, "b.txt", "second")
    commit(repo, "c.txt", "landed after the panel opened")
    await assert.rejects(pushCheckout(repo, seen(repo, shown)), /branch changed/)
    assert.notEqual(git(remote, "rev-parse", "refs/heads/main"), shown)
  } finally {
    done()
  }
})

test("a branch behind its destination is never pushed, and incoming code-running paths are named", async () => {
  const { repo, other, done } = setup()
  try {
    commit(other, ".github/workflows/ci.yml", "ci change")
    git(other, "push", "-q", "origin", "main")
    const head = commit(repo, "b.txt", "local work")
    git(repo, "fetch", "-q")
    const state = await readPushState(repo)
    assert.deepEqual([state.ahead, state.behind], [1, 1])
    assert.deepEqual(state.incoming.map((c) => [c.subject, c.sensitive]), [["ci change", [".github/workflows/ci.yml"]]])
    await assert.rejects(pushCheckout(repo, seen(repo, head)), /Merge them first/)
  } finally {
    done()
  }
})

test("no button where a plain git push would refuse: a branch tracking a differently named one", async () => {
  const { repo, done } = setup()
  try {
    git(repo, "checkout", "-q", "-b", "local", "--track", "origin/main")
    const head = commit(repo, "b.txt", "integration")
    const state = await readPushState(repo)
    assert.equal(state.branch, "local")
    assert.equal(state.destination, null)
    assert.match(state.reason ?? "", /tracks origin\/main/)
    await assert.rejects(pushCheckout(repo, seen(repo, head)), /refuses it/)
  } finally {
    done()
  }
})

test("publishes a branch the remote does not have yet when git would push it there", async () => {
  const { remote, repo, done } = setup()
  try {
    git(repo, "config", "push.default", "current")
    git(repo, "checkout", "-q", "-b", "feat/x")
    const head = commit(repo, "b.txt", "feature")
    const state = await readPushState(repo)
    assert.equal(state.destination, "origin/feat/x")
    assert.equal(state.publish, true)
    assert.equal(state.ahead, 1)
    await pushCheckout(repo, seen(repo, head, "origin/feat/x"))
    assert.equal(git(remote, "rev-parse", "refs/heads/feat/x"), head)
    const after = await readPushState(repo)
    assert.deepEqual([after.publish, after.ahead], [undefined, 0])
  } finally {
    done()
  }
})

test("a push the remote refuses comes back in git's own words", async () => {
  const { remote, repo, done } = setup()
  try {
    const hook = join(remote, "hooks", "pre-receive")
    writeFileSync(hook, "#!/bin/sh\necho 'protected branch' >&2\nexit 1\n")
    chmodSync(hook, 0o755)
    const head = commit(repo, "b.txt", "second")
    await assert.rejects(pushCheckout(repo, seen(repo, head)), (err: Error) => {
      assert.match(err.message, /^Remote refused the push\./)
      assert.match(err.message, /pre-receive hook declined/)
      return true
    })
  } finally {
    done()
  }
})

test("a sign-in git cannot ask for, or an agent that would not sign, reads as one", () => {
  assert.match(pushFailure("fatal: could not read Username for 'https://github.com': terminal prompts disabled"), /^Git can't prompt for credentials/)
  assert.match(pushFailure("git@github.com: Permission denied (publickey)."), /^Git can't prompt for credentials/)
  // Lowkey on a locked Mac, or a Touch ID nobody gave: the agent refuses, and ssh then says publickey too.
  const refused = "sign_and_send_pubkey: signing failed for ED25519 \"lowkey\" from agent: agent refused operation\ngit@github.com: Permission denied (publickey)."
  assert.match(pushFailure(refused), /^SSH agent didn't approve the push\./)
  assert.match(pushFailure(""), /^git push failed/)
})

test("the incoming paths flagged are every kind that runs as code or steers an agent", () => {
  for (const path of [".github/workflows/ci.yml", ".claude/settings.json", ".codex/config.toml", ".agents/skills/x/SKILL.md", ".mcp.json", ".envrc",
    "cc-worker/hooks/stop.sh", "scripts/githooks/pre-commit", ".husky/pre-push", "lefthook.yml", ".pre-commit-config.yaml", "AGENTS.md", "packages/x/CLAUDE.md", "AGENTS.local.md", "FRIZZ.md"]) {
    assert.ok(runsAsCode(path), path)
  }
  for (const path of ["src/index.ts", "README.md", "docs/hooks.md", "package.json"]) assert.ok(!runsAsCode(path), path)
})

test("a fetch mapping that renames the tracking refs still pushes to the branch git would", async () => {
  const { remote, repo, done } = setup()
  try {
    git(repo, "config", "--replace-all", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/cached/*")
    git(repo, "fetch", "-q", "origin")
    git(repo, "branch", "-q", "-u", "origin/cached/main")
    const head = commit(repo, "b.txt", "second")
    const state = await readPushState(repo)
    assert.deepEqual([state.destination, state.ahead], ["origin/main", 1])
    await pushCheckout(repo, seen(repo, head))
    assert.equal(git(remote, "rev-parse", "refs/heads/main"), head)
    assert.equal(git(remote, "for-each-ref", "refs/heads/cached"), "")
  } finally {
    done()
  }
})

test("push.default=matching never offers to publish a branch the remote does not have", async () => {
  const { repo, done } = setup()
  try {
    git(repo, "config", "push.default", "matching")
    git(repo, "checkout", "-q", "-b", "feat/x")
    commit(repo, "b.txt", "feature")
    const state = await readPushState(repo)
    assert.equal(state.destination, null)
    assert.equal(state.ahead, 0)
  } finally {
    done()
  }
})

test("where git decides the remote branch, per push.default", () => {
  const f = { remote: "origin", publish: false, upstreamRemote: "origin", upstreamRef: "refs/heads/main" }
  assert.equal(remoteRefFor("simple", "main", f), "refs/heads/main")
  // simple refuses an upstream of another name; upstream follows it.
  assert.equal(remoteRefFor("simple", "local", f), null)
  assert.equal(remoteRefFor("upstream", "local", f), "refs/heads/main")
  assert.equal(remoteRefFor("current", "local", f), "refs/heads/local")
  assert.equal(remoteRefFor("nothing", "main", f), null)
  assert.equal(remoteRefFor("upstream", "feat", { ...f, upstreamRemote: "upstream" }), null)
  assert.equal(remoteRefFor("matching", "feat", { ...f, publish: true }), null)
})

test("push.followTags does not send a tag the panel never showed", async () => {
  const { remote, repo, done } = setup()
  try {
    git(repo, "config", "push.followTags", "true")
    const head = commit(repo, "b.txt", "release")
    git(repo, "-c", "tag.gpgSign=false", "tag", "-a", "v1.0.0", "-m", "v1.0.0")
    await pushCheckout(repo, seen(repo, head))
    assert.equal(git(remote, "rev-parse", "refs/heads/main"), head)
    assert.equal(git(remote, "tag", "--list"), "")
  } finally {
    done()
  }
})

test("a remote that moved after the last fetch is fetched on rejection, so the panel shows what's arriving", async () => {
  const { repo, other, done } = setup()
  try {
    commit(other, "x.txt", "landed elsewhere")
    git(other, "push", "-q", "origin", "main")
    const head = commit(repo, "b.txt", "local work")
    const before = await readPushState(repo)
    assert.deepEqual([before.ahead, before.behind], [1, 0])
    await assert.rejects(pushCheckout(repo, seen(repo, head)), (err: Error) => /^origin\/main changed since the last fetch\. It's fetched now/.test(err.message))
    const after = await readPushState(repo)
    assert.deepEqual([after.ahead, after.behind], [1, 1])
    assert.deepEqual(after.incoming.map((c) => c.subject), ["landed elsewhere"])
    assert.match(after.pushError ?? "", /stale info/)
    // A new commit is a new question: the old failure no longer describes it.
    commit(repo, "c.txt", "more")
    assert.equal((await readPushState(repo)).pushError, undefined)
  } finally {
    done()
  }
})

test("a branch deleted on the remote is forgotten once the remote says so, so the next push publishes it", async () => {
  const { remote, repo, done } = setup()
  try {
    git(repo, "checkout", "-q", "-b", "feat/x")
    commit(repo, "x.txt", "feature")
    git(repo, "push", "-q", "-u", "origin", "feat/x")
    // Merged and deleted upstream; this checkout still has `origin/feat/x`.
    git(remote, "update-ref", "-d", "refs/heads/feat/x")
    const head = commit(repo, "y.txt", "more")
    const before = await readPushState(repo)
    assert.deepEqual([before.destination, before.ahead, before.publish], ["origin/feat/x", 1, undefined])
    await assert.rejects(pushCheckout(repo, seen(repo, head, "origin/feat/x")), (err: Error) => /^origin\/feat\/x was deleted on origin\./.test(err.message))
    const after = await readPushState(repo)
    // Both commits: the remote has neither any more.
    assert.deepEqual([after.destination, after.publish, after.ahead], ["origin/feat/x", true, 2])
    await pushCheckout(repo, seen(repo, head, "origin/feat/x"))
    assert.equal(git(remote, "rev-parse", "refs/heads/feat/x"), head)
  } finally {
    done()
  }
})

test("a push stuck on its ssh answers that it is running, refuses a second, and is stopped with its ssh", async () => {
  const { dir, repo, done } = setup()
  try {
    // An SSH agent waiting on a fingerprint nobody gives: ssh simply never returns.
    const pidFile = join(dir, "ssh.pid")
    const fakeSsh = join(dir, "fake-ssh.sh")
    writeFileSync(fakeSsh, `#!/bin/sh\necho $$ > ${pidFile}\nexec sleep 600\n`)
    chmodSync(fakeSsh, 0o755)
    git(repo, "config", "core.sshCommand", fakeSsh)
    // Fetch and push both go there (a push URL of its own is refused); the tracking refs stay as fetched.
    git(repo, "remote", "set-url", "origin", "ssh://git@example.invalid/origin.git")
    const head = commit(repo, "b.txt", "second")

    const started = Date.now()
    const late: unknown[] = []
    const first = await pushCheckout(repo, seen(repo, head), { answerWithinMs: 300, timeoutMs: 2_000, onLateEnd: (end) => late.push(end) })
    assert.equal(first.running, true)
    assert.ok(Date.now() - started < 1_500, "the request answered without waiting out the push")
    const running = await readPushState(repo)
    assert.ok(running.pushingSince, "the state read says a push is running")
    await assert.rejects(pushCheckout(repo, seen(repo, head)), /already running/)

    const sshPid = Number(readFileSync(pidFile, "utf8").trim())
    let ended = await readPushState(repo)
    for (let i = 0; i < 100 && ended.pushingSince; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      ended = await readPushState(repo)
    }
    assert.match(ended.pushError ?? "", /^Push timed out after 2s\./)
    assert.deepEqual(ended.lastPush, { since: first.since, ok: false })
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(alive(sshPid), false, "the stuck ssh was stopped with git")
    // The request answered "running", so the audit hears how it ended.
    assert.equal(late.length, 1)
    assert.match((late[0] as { error?: string }).error ?? "", /^Push timed out after 2s\./)
    // A commit made meanwhile hides the failure from the panel, but the device that was told "running" still
    // learns the push failed, rather than reading the missing error as a success.
    commit(repo, "c.txt", "made while it ran")
    const moved = await readPushState(repo)
    assert.equal(moved.pushError, undefined)
    assert.deepEqual(moved.lastPush, { since: first.since, ok: false })
  } finally {
    done()
  }
})

test("no button when the remote pushes somewhere other than it fetches from", async () => {
  const { dir, repo, done } = setup()
  try {
    const elsewhere = join(dir, "elsewhere.git")
    git(dir, "init", "-q", "--bare", "-b", "main", elsewhere)
    git(repo, "remote", "set-url", "--push", "origin", elsewhere)
    commit(repo, "b.txt", "second")
    const state = await readPushState(repo)
    assert.equal(state.destination, null)
    assert.match(state.reason ?? "", /somewhere other than it fetches from/)
  } finally {
    done()
  }
})

test("no button when a remote has a second push URL, which would also receive the push", async () => {
  const { dir, remote, repo, done } = setup()
  try {
    const mirror = join(dir, "mirror.git")
    git(dir, "init", "-q", "--bare", "-b", "main", mirror)
    git(repo, "remote", "set-url", "--add", "--push", "origin", remote)
    git(repo, "remote", "set-url", "--add", "--push", "origin", mirror)
    commit(repo, "b.txt", "second")
    const state = await readPushState(repo)
    assert.equal(state.destination, null)
    assert.match(state.reason ?? "", /somewhere other than it fetches from/)
  } finally {
    done()
  }
})

test("a branch with several upstreams is refused, as git refuses it", async () => {
  const { repo, done } = setup()
  try {
    git(repo, "config", "push.default", "upstream")
    git(repo, "config", "--add", "branch.main.merge", "refs/heads/release")
    const head = commit(repo, "b.txt", "second")
    const state = await readPushState(repo)
    assert.equal(state.destination, null)
    assert.match(state.reason ?? "", /2 upstream branches/)
    await assert.rejects(pushCheckout(repo, seen(repo, head)), /2 upstream branches/)
  } finally {
    done()
  }
})

test("several upstreams do not matter where git ignores the upstream: push.default=current pushes", async () => {
  const { remote, repo, done } = setup()
  try {
    git(repo, "config", "push.default", "current")
    git(repo, "config", "--add", "branch.main.merge", "refs/heads/release")
    const head = commit(repo, "b.txt", "second")
    const state = await readPushState(repo)
    assert.equal(state.destination, "origin/main")
    await pushCheckout(repo, seen(repo, head))
    assert.equal(git(remote, "rev-parse", "refs/heads/main"), head)
  } finally {
    done()
  }
})

test("a push is refused when the remote's address changed after the panel showed it", async () => {
  const { dir, remote, repo, done } = setup()
  try {
    const head = commit(repo, "b.txt", "second")
    const shown = seen(repo, head)
    const elsewhere = join(dir, "elsewhere.git")
    git(dir, "clone", "-q", "--bare", remote, elsewhere)
    git(repo, "remote", "set-url", "origin", elsewhere)
    // Still `origin/main`, still this HEAD: only the address says it is another repository.
    assert.equal((await readPushState(repo)).destination, "origin/main")
    await assert.rejects(pushCheckout(repo, shown), /origin changed since this was shown/)
    assert.notEqual(git(elsewhere, "rev-parse", "refs/heads/main"), head)
  } finally {
    done()
  }
})

test("where git names no push target, the reason says why in that case", async () => {
  const { dir, remote, repo, done } = setup()
  try {
    commit(repo, "b.txt", "second")
    // A tag named like the branch must not hide the branch (`symbolic-ref --short` reads heads/main).
    git(repo, "tag", "main")
    assert.equal((await readPushState(repo)).destination, "origin/main")
    git(repo, "tag", "-d", "main")

    git(repo, "config", "push.default", "nothing")
    assert.match((await readPushState(repo)).reason ?? "", /^push\.default is nothing/)
    git(repo, "config", "push.default", "simple")

    // A fork workflow: git would push to the fork, but reports no push target, so there is no button.
    const fork = join(dir, "fork.git")
    git(dir, "clone", "-q", "--bare", remote, fork)
    git(repo, "remote", "add", "fork", fork)
    git(repo, "config", "remote.pushDefault", "fork")
    assert.match((await readPushState(repo)).reason ?? "", /^main pulls from origin and pushes to fork/)
    git(repo, "config", "--unset", "remote.pushDefault")

    git(repo, "checkout", "-q", "-b", "topic", "--track", "main")
    commit(repo, "t.txt", "topic work")
    assert.match((await readPushState(repo)).reason ?? "", /^topic tracks the local branch main/)
    git(repo, "checkout", "-q", "main")

    git(repo, "config", "remote.origin.mirror", "true")
    assert.match((await readPushState(repo)).reason ?? "", /^origin is a mirror/)
  } finally {
    done()
  }
})

test("a state read runs no signature program and fetches nothing, even in a partial clone", async () => {
  const { dir, remote, other, done } = setup()
  try {
    git(remote, "config", "uploadpack.allowFilter", "true")
    const partial = join(dir, "partial")
    git(dir, "clone", "-q", "--filter=tree:0", `file://${remote}`, partial)
    for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]]) git(partial, "config", k, v)
    // Incoming commits fetched without their trees: listing their paths would need the remote.
    commit(other, "x.txt", "landed elsewhere")
    git(other, "push", "-q", "origin", "main")
    git(partial, "fetch", "-q", "origin")
    // Off the commit: `rev-parse origin/main^{tree}` would fetch the tree to check it exists.
    const missingTree = git(partial, "log", "-1", "--format=%T", "origin/main")
    commit(partial, "b.txt", "local work")
    // A gpg that leaves a mark, which `log.showSignature` would run on a signed commit.
    const mark = join(dir, "gpg-ran")
    const fakeGpg = join(dir, "fake-gpg.sh")
    writeFileSync(fakeGpg, `#!/bin/sh\ntouch ${mark}\nexit 1\n`)
    chmodSync(fakeGpg, 0o755)
    const raw = git(partial, "cat-file", "commit", "HEAD")
    const signed = raw.replace(/\n\n/, "\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n AAAA\n -----END PGP SIGNATURE-----\n\n")
    const sha = execFileSync("git", ["hash-object", "-t", "commit", "-w", "--stdin"], { cwd: partial, input: `${signed}\n`, encoding: "utf8" }).trim()
    git(partial, "update-ref", "refs/heads/main", sha)
    git(partial, "config", "log.showSignature", "true")
    git(partial, "config", "gpg.program", fakeGpg)

    const state = await readPushState(partial)
    assert.deepEqual([state.ahead, state.behind], [1, 1])
    // The incoming commit is still listed; only its files went unread, and the state says so.
    assert.deepEqual(state.incoming.map((c) => c.subject), ["landed elsewhere"])
    assert.equal(state.incomingUnchecked, true)
    assert.equal(existsSync(mark), false, "no signature program ran")
    // Asked without fetching: a plain `cat-file -e` would itself fetch the tree it looks for.
    const local = { cwd: partial, env: { ...process.env, GIT_NO_LAZY_FETCH: "1" }, stdio: "ignore" as const }
    assert.throws(() => execFileSync("git", ["cat-file", "-e", missingTree], local), "the missing tree was not fetched")
  } finally {
    done()
  }
})

test("a remote behind the last fetch takes no more than the panel listed: the push is leased on what it showed", async () => {
  const { dir, remote, repo, done } = setup()
  try {
    // The remote's main moves to `b`, this checkout fetches it, then the remote is swapped for a mirror
    // still at `init`: its tracking ref says one commit is unpushed, the mirror lacks two.
    const init = git(repo, "rev-parse", "HEAD")
    commit(repo, "b.txt", "already pushed")
    git(repo, "push", "-q", "origin", "main")
    const mirror = join(dir, "mirror.git")
    git(dir, "clone", "-q", "--bare", remote, mirror)
    git(mirror, "update-ref", "refs/heads/main", init)
    git(repo, "remote", "set-url", "origin", mirror)
    const head = commit(repo, "c.txt", "the one commit shown")
    const shown = await readPushState(repo)
    assert.equal(shown.ahead, 1)

    await assert.rejects(pushCheckout(repo, seen(repo, head)), (err: Error) => /^origin\/main changed since the last fetch/.test(err.message))
    assert.equal(git(mirror, "rev-parse", "refs/heads/main"), init, "the mirror took nothing")
    // Fetched, so the panel now lists both commits the push would send.
    assert.deepEqual((await readPushState(repo)).outgoing.map((c) => c.subject), ["the one commit shown", "already pushed"])
  } finally {
    done()
  }
})

test("dropping a deleted branch's tracking ref never follows it into a local branch", async () => {
  const { remote, repo, done } = setup()
  try {
    const main = git(repo, "rev-parse", "refs/heads/main")
    git(repo, "checkout", "-q", "-b", "feat/x")
    commit(repo, "x.txt", "feature")
    git(repo, "push", "-q", "-u", "origin", "feat/x")
    git(remote, "update-ref", "-d", "refs/heads/feat/x")
    // The tracking ref is an alias of the local main.
    git(repo, "symbolic-ref", "refs/remotes/origin/feat/x", "refs/heads/main")
    const head = commit(repo, "y.txt", "more")
    await assert.rejects(pushCheckout(repo, seen(repo, head, "origin/feat/x")), /was deleted on origin/)
    assert.equal(git(repo, "rev-parse", "refs/heads/main"), main, "the local main is untouched")
  } finally {
    done()
  }
})
