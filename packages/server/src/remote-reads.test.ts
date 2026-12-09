import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { resetFrizzRoots } from "./frizz-paths.ts"
import { remoteReadablePath } from "./remote-reads.ts"

// Every file below is fake, on a disposable HOME. This file runs in its own process, so the override is
// contained to it (see project-teardown.test.ts homeSandbox).
function sandbox(t: { after: (fn: () => void) => void }) {
  const home = mkdtempSync(join(tmpdir(), "frizz-remote-reads-"))
  const previous = process.env.HOME
  process.env.HOME = home
  resetFrizzRoots()
  t.after(() => {
    process.env.HOME = previous
    resetFrizzRoots()
    rmSync(home, { recursive: true, force: true })
  })
  const put = (path: string, text = "secret") => {
    const full = join(home, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, text)
    return full
  }
  return { home, put, project: join(home, "work", "repo") }
}

test("a remote caller reads a project's files, a thread's scratch and an attachment", (t) => {
  const { put, project } = sandbox(t)
  for (const path of [
    put("work/repo/src/index.ts"),
    put("work/repo/README.md"),
    put("work/repo/.frizz/threads/abc/notes.md"),
    put("work/repo/.frizz/worktrees/feature/src/a.ts"),
    put(".frizz/projects/p1/attachments/1730000000-ab/shot.png"),
  ]) {
    assert.ok(remoteReadablePath(path, [project]), path)
  }
})

test("a remote caller reads no secret: keys, dot-files, the state root, and whatever a symlink reaches", (t) => {
  const { home, put, project } = sandbox(t)
  const envFile = put("work/repo/.env")
  const publicFile = put("work/repo/public.txt", "public")
  const sshKey = put(".ssh/id_rsa")
  const refused: Record<string, string> = {
    "an ssh key": sshKey,
    "ssh config": put(".ssh/config"),
    "Frizz's claim key": put(".frizz/identity.key"),
    "a board's session key": put(".frizz/projects/p1/session-key"),
    "a board's device list": put(".frizz/projects/p1/sessions.json"),
    "a board's database": put(".frizz/frizz.db"),
    "Claude's credentials": put(".claude/.credentials.json"),
    "Codex's credentials": put(".codex/auth.json"),
    "a project's .env": envFile,
    "a project's git config": put("work/repo/.git/config"),
    "a nested dot-file": put("work/repo/packages/web/.npmrc"),
    "a key-named file": put("work/repo/deploy/server.pem"),
    "an ssh key name": put("work/repo/backup/id_ed25519"),
    "a credentials file": put("work/repo/config/credentials.json"),
    "an attachment named like a key": put(".frizz/projects/p1/attachments/1730000000-ab/session-key"),
    "another project": put("work/other/README.md"),
    "something beside the project": put("work/notes.txt"),
    "a system file": "/etc/hosts",
    "no such file": join(project, "missing.txt"),
    "a relative path": "README.md",
    "a path that climbs out": join(project, "..", "..", ".ssh", "id_rsa"),
  }
  const link = (name: string, target: string) => {
    const path = join(project, name)
    symlinkSync(target, path)
    return path
  }
  refused["a symlink out of the project"] = link("harmless.txt", sshKey)
  refused["a symlink to the project's .env"] = link("config.txt", envFile)
  refused["a symlink named .env"] = link(".env.local", publicFile)
  refused["a symlink out to a directory"] = join(link("home", home), ".ssh", "id_rsa")
  for (const [what, path] of Object.entries(refused)) {
    assert.equal(remoteReadablePath(path, [project]), null, `${what}: ${path}`)
  }
})

test("a project at the home folder still reads no secret", (t) => {
  const { home, put } = sandbox(t)
  assert.ok(remoteReadablePath(put("work/repo/a.ts"), [home]))
  for (const path of [put(".ssh/id_rsa"), put(".frizz/identity.key"), put(".frizz/projects/p1/session-key"), put(".claude/.credentials.json")]) {
    assert.equal(remoteReadablePath(path, [home]), null, path)
  }
})

test("expanded secret patterns, narrowed .frizz carve-out, and case-insensitive paths are refused", (t) => {
  const { put, project } = sandbox(t)
  for (const path of [
    put("work/repo/prod.env"),
    put("work/repo/app.env.local"),
    put("work/repo/infra/prod.tfvars"),
    put("work/repo/infra/terraform.tfstate.backup"),
    put("work/repo/config/gcp-credentials.json"),
    put("work/repo/config/client_secret_123.json"),
    put("work/repo/config/my-firebase-adminsdk-abc.json"),
    put("work/repo/keys/AuthKey.p8"),
    put("work/repo/vpn/corp.ovpn"),
    put("work/repo/kubeconfig"),
    put("work/repo/.frizz/server.lock"),
    put("work/repo/nested/.frizz/threads/x/notes.md"),
  ]) {
    assert.equal(remoteReadablePath(path, [project]), null, path)
  }
})

test("a remote caller reads a removed worktree's file at its checkout copy, judged as asked and as mapped", (t) => {
  const { put, project } = sandbox(t)
  const landed = realpathSync(put("work/repo/src/app.ts"))
  put("work/repo/.env")
  const removed = (rest: string) => join(project, ".frizz", "worktrees", "gone-branch", rest)

  assert.equal(remoteReadablePath(removed("src/app.ts"), [project]), landed)
  // The mapped file is a secret: refused, as it is asked for directly.
  assert.equal(remoteReadablePath(removed(".env"), [project]), null)
  // The path as asked is judged too: `.claude/` is a dot-segment the policy refuses, whatever it maps to.
  assert.equal(remoteReadablePath(join(project, ".claude", "worktrees", "gone", "src", "app.ts"), [project]), null)
  // Missing from the checkout too: nothing to read.
  assert.equal(remoteReadablePath(removed("src/missing.ts"), [project]), null)
})

test("a removed worktree's path is judged in its own project, whichever nested project holds the copy", (t) => {
  const { put, project } = sandbox(t)
  put("work/repo/child/src/app.ts")
  const child = join(project, "child")
  const asked = join(project, ".claude", "worktrees", "gone", "child", "src", "app.ts")
  // The copy sits in the child project, but `.claude/` is refused in the parent the path was asked in.
  assert.equal(remoteReadablePath(asked, [child, project]), null)
  assert.equal(remoteReadablePath(asked, [project, child]), null)
})
