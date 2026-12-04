import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { pushCheckout, pushFailure, readPushState, remoteRefFor, runsAsCode } from "./git-push.ts"

// Real repositories and a real bare remote: the module's whole contract is "push where git would, only as a
// fast-forward", which only git itself can answer.
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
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

    const result = await pushCheckout(repo, { head, destination: "origin/main" })
    assert.deepEqual([result.pushed, result.destination], [2, "origin/main"])
    assert.equal(git(remote, "rev-parse", "refs/heads/main"), head)
    assert.equal((await readPushState(repo)).ahead, 0)
  } finally {
    done()
  }
})

test("refuses a push when the branch moved after it was shown", async () => {
  const { remote, repo, done } = setup()
  try {
    const shown = commit(repo, "b.txt", "second")
    commit(repo, "c.txt", "landed after the panel opened")
    await assert.rejects(pushCheckout(repo, { head: shown, destination: "origin/main" }), /branch changed/)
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
    await assert.rejects(pushCheckout(repo, { head, destination: "origin/main" }), /Merge them first/)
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
    await assert.rejects(pushCheckout(repo, { head, destination: "origin/main" }), /refuses it/)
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
    await pushCheckout(repo, { head, destination: "origin/feat/x" })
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
    await assert.rejects(pushCheckout(repo, { head, destination: "origin/main" }), (err: Error) => {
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
    await pushCheckout(repo, { head, destination: "origin/main" })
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
  // Pushing somewhere other than the upstream's remote (a fork): simple pushes the same name.
  assert.equal(remoteRefFor("simple", "feat", { ...f, upstreamRemote: "upstream" }), "refs/heads/feat")
  assert.equal(remoteRefFor("upstream", "feat", { ...f, upstreamRemote: "upstream" }), null)
  assert.equal(remoteRefFor("matching", "feat", { ...f, publish: true }), null)
})

test("push.followTags does not send a tag the panel never showed", async () => {
  const { remote, repo, done } = setup()
  try {
    git(repo, "config", "push.followTags", "true")
    const head = commit(repo, "b.txt", "release")
    git(repo, "-c", "tag.gpgSign=false", "tag", "-a", "v1.0.0", "-m", "v1.0.0")
    await pushCheckout(repo, { head, destination: "origin/main" })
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
    await assert.rejects(pushCheckout(repo, { head, destination: "origin/main" }), (err: Error) => /^origin\/main has new commits\. They're fetched now/.test(err.message))
    const after = await readPushState(repo)
    assert.deepEqual([after.ahead, after.behind], [1, 1])
    assert.deepEqual(after.incoming.map((c) => c.subject), ["landed elsewhere"])
    assert.match(after.pushError ?? "", /fetch first/)
    // A new commit is a new question: the old failure no longer describes it.
    commit(repo, "c.txt", "more")
    assert.equal((await readPushState(repo)).pushError, undefined)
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
    const first = await pushCheckout(repo, { head, destination: "origin/main" }, { answerWithinMs: 300, timeoutMs: 2_000 })
    assert.equal(first.running, true)
    assert.ok(Date.now() - started < 1_500, "the request answered without waiting out the push")
    const running = await readPushState(repo)
    assert.ok(running.pushingSince, "the state read says a push is running")
    await assert.rejects(pushCheckout(repo, { head, destination: "origin/main" }), /already running/)

    const sshPid = Number(readFileSync(pidFile, "utf8").trim())
    let ended = await readPushState(repo)
    for (let i = 0; i < 100 && ended.pushingSince; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      ended = await readPushState(repo)
    }
    assert.match(ended.pushError ?? "", /^Push timed out after 2s\./)
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.throws(() => process.kill(sshPid, 0), "the stuck ssh was stopped with git")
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
    await assert.rejects(pushCheckout(repo, { head, destination: "origin/main" }), /2 upstream branches/)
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
    await pushCheckout(repo, { head, destination: "origin/main" })
    assert.equal(git(remote, "rev-parse", "refs/heads/main"), head)
  } finally {
    done()
  }
})
