import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { pushCheckout, pushFailure, readPushState } from "./git-push.ts"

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
    await assert.rejects(pushCheckout(repo, { head: shown, destination: "origin/main" }), /moved since/)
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
    assert.match(state.reason ?? "", /tracks `origin\/main`/)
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
      assert.match(err.message, /^The remote refused the push\. Nothing went out\./)
      assert.match(err.message, /pre-receive hook declined/)
      return true
    })
  } finally {
    done()
  }
})

test("a sign-in git cannot ask for reads as one", () => {
  assert.match(pushFailure("fatal: could not read Username for 'https://github.com': terminal prompts disabled"), /^Git needs a sign-in/)
  assert.match(pushFailure("git@github.com: Permission denied (publickey)."), /^Git needs a sign-in/)
  assert.match(pushFailure(""), /^git push failed/)
})
