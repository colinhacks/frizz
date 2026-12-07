import { execFileSync } from "node:child_process"
import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { expandFolder, listFolder, readablePath, suggestFolders } from "./folder-browse.ts"

function sandbox() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "frizz-folders-")))
  const folder = (path: string, { repo = false, marker = ".git" } = {}) => {
    const dir = join(home, path)
    mkdirSync(repo ? join(dir, marker) : dir, { recursive: true })
    return dir
  }
  return { home, folder, done: () => rmSync(home, { recursive: true, force: true }) }
}

test("a listing holds a folder's subfolders by name, marks repos and projects, and leaves out what is never a project", async () => {
  const { home, folder, done } = sandbox()
  try {
    folder("code/zeta", { repo: true })
    folder("code/Alpha")
    folder("code/app10", { repo: true })
    folder("code/app9", { repo: true, marker: ".jj" })
    folder("code/.cache")
    folder("code/node_modules")
    writeFileSync(join(home, "code", "notes.txt"), "not a folder")
    symlinkSync(join(home, "code", "zeta"), join(home, "code", "zeta-link"))
    const listing = await listFolder("~/code", [{ path: join(home, "code", "app9"), slug: "app9" }], home)
    assert.equal(listing.path, join(home, "code"))
    assert.equal(listing.display, "~/code")
    assert.equal(listing.parent, home)
    assert.equal(listing.parentDisplay, "~")
    assert.deepEqual(listing.adds, { path: join(home, "code"), name: "code", project: null })
    assert.deepEqual(listing.rows.map((row) => row.name), ["Alpha", "app9", "app10", "zeta", "zeta-link"])
    assert.deepEqual(listing.rows.map((row) => row.repo), [false, true, true, true, true], "a jj checkout is a repository too")
    assert.deepEqual(listing.rows.map((row) => row.project), [null, "app9", null, null, null])
    assert.deepEqual(listing.rows.map((row) => row.display), ["~/code/Alpha", "~/code/app9", "~/code/app10", "~/code/zeta", "~/code/zeta-link"])
    assert.ok(listing.rows.every((row) => row.where === "~/code"))
    assert.equal(listing.truncated, false)
  } finally {
    done()
  }
})

// What the footer's add names is the folder on screen. One inside a folder that is a project only by a
// marker Git does not answer for (a `.git` Git cannot read, a manifest, jj) is asked about when it is added
// (router projectAdd), never swapped for the container here, where nothing would say why.
test("adding names the folder shown, inside a checkout too", async () => {
  const { home, folder, done } = sandbox()
  try {
    const app = folder("code/app", { repo: true })
    folder("code/app/packages/web")
    const packages = join(app, "packages")
    const listing = await listFolder("~/code/app/packages", [{ path: app, slug: "app" }], home)
    assert.deepEqual(listing.adds, { path: packages, name: "packages", project: null })
    assert.deepEqual((await listFolder("~/code/app", [{ path: app, slug: "app" }], home)).adds, { path: app, name: "app", project: "app" })
    assert.deepEqual((await listFolder("~", [], home)).adds, { path: home, name: "~", project: null })
  } finally {
    done()
  }
})

// Inside a real Git work tree a folder is never added on its own (containingProject `whole`), so the footer
// names the checkout the add will register, not a folder the ask cannot add. A folder registered there
// already is itself.
test("inside a Git work tree, adding names the checkout", async () => {
  const { home, done } = sandbox()
  try {
    const repo = join(home, "repo")
    const web = join(repo, "packages", "web")
    mkdirSync(web, { recursive: true })
    execFileSync("git", ["init", "-q", repo])
    assert.deepEqual((await listFolder("~/repo/packages/web", [], home)).adds, { path: repo, name: "repo", project: null })
    assert.deepEqual((await listFolder("~/repo/packages/web", [{ path: repo, slug: "repo" }], home)).adds, { path: repo, name: "repo", project: "repo" })
    assert.deepEqual((await listFolder("~/repo/packages/web", [{ path: web, slug: "web" }], home)).adds, { path: web, name: "web", project: "web" })
  } finally {
    done()
  }
})

test("a folder too big for one listing is narrowed on the server by the name typed", async () => {
  const { home, folder, done } = sandbox()
  try {
    for (let i = 0; i < 401; i++) folder(`many/f${i}`)
    const all = await listFolder("~/many", [], home)
    assert.equal(all.rows.length, 400)
    assert.equal(all.truncated, true)
    assert.equal(all.rows.some((row) => row.name === "f400"), false, "the last by name is past the cap")
    const narrowed = await listFolder("~/many", [], home, "F400")
    assert.deepEqual(narrowed.rows.map((row) => row.name), ["f400"])
    assert.equal(narrowed.truncated, false)
  } finally {
    done()
  }
})

test("a path in the wrong case lists the folder the disk spells, so its projects still match", async (t) => {
  const { home, folder, done } = sandbox()
  try {
    const app = folder("Code/app", { repo: true })
    if (!existsSync(join(home, "code"))) return t.skip("this disk is case-sensitive")
    const listing = await listFolder("~/code", [{ path: app, slug: "app" }], home)
    assert.equal(listing.display, "~/Code")
    assert.deepEqual(listing.rows.map((row) => [row.path, row.project]), [[app, "app"]])
  } finally {
    done()
  }
})

test("no path is home, and a missing folder, a file, an unreadable folder or a relative path says so in the dialog's words", async () => {
  const { home, folder, done } = sandbox()
  const locked = folder("locked")
  try {
    folder("one")
    writeFileSync(join(home, "file"), "")
    assert.equal((await listFolder(undefined, [], home)).path, home)
    assert.equal((await listFolder(undefined, [], home)).display, "~")
    await assert.rejects(listFolder("~/missing", [], home), { message: "No folder at ~/missing" })
    await assert.rejects(listFolder(join(home, "file"), [], home), { message: "That is a file, not a folder: ~/file" })
    await assert.rejects(listFolder("code/app", [], home), { message: "A path starts with / or ~/" })
    const root = await listFolder("/", [], home)
    assert.equal(root.parent, null)
    assert.equal(root.parentDisplay, null)
    if (process.getuid?.() !== 0) {
      chmodSync(locked, 0o000)
      await assert.rejects(listFolder("~/locked", [], home), { message: "Frizz can't read ~/locked" })
    }
  } finally {
    chmodSync(locked, 0o755)
    done()
  }
})

test("paths are read and written the way a person types them", () => {
  assert.equal(expandFolder("~", "/h"), "/h")
  assert.equal(expandFolder("  ~/a/b/ ", "/h"), "/h/a/b")
  assert.equal(expandFolder("/x/../y", "/h"), "/y")
  assert.throws(() => expandFolder("~foo", "/h"), /starts with/u)
  assert.equal(readablePath("/h", "/h"), "~")
  assert.equal(readablePath("/h/a", "/h"), "~/a")
  assert.equal(readablePath("/hh/a", "/h"), "/hh/a")
})

test("suggestions are the repos Claude Code and Codex ran in and the repos beside projects, newest first, minus projects and experiments", async () => {
  const { home, folder, done } = sandbox()
  try {
    const at = (path: string, seconds: number) => utimesSync(path, seconds, seconds)
    const claude = folder("code/claude-repo", { repo: true })
    folder("code/claude-repo/packages/web")
    const codex = folder("work/codex-repo", { repo: true })
    const quoted = folder('work/we"ird', { repo: true })
    const late = folder("work/late", { repo: true })
    const added = folder("code/added", { repo: true })
    const sibling = folder("code/sibling", { repo: true })
    const plain = folder("code/plain")
    const experiment = folder("scratch/experiment", { repo: true })
    const worktree = folder("code/added/.frizz/worktrees/wt", { repo: true })
    const gone = join(home, "code", "deleted")

    // Claude Code: one bucket per working directory, its sessions naming the directory as `cwd`. A session
    // in a package of a monorepo suggests the repository.
    const bucket = (name: string, cwd: string, seconds: number, padding = "") => {
      const dir = folder(`.claude/projects/${name}`)
      writeFileSync(join(dir, "s.jsonl"), `{"type":"summary"${padding}}\n{"cwd":${JSON.stringify(cwd)},"type":"user"}\n`)
      at(dir, seconds)
    }
    bucket("-web", join(claude, "packages", "web"), 3000)
    bucket("-wt", worktree, 2900)
    bucket("-gone", gone, 2800)
    bucket("-added", added, 2700)
    bucket("-home", home, 2600)
    // A plain folder an agent ran in holds projects more often than it is one, and a scratch repo is an
    // experiment: neither is offered.
    bucket("-plain", plain, 2500)
    bucket("-experiment", experiment, 2400)
    // A quote in a folder's name comes escaped in the session's JSON. A `cwd` past the head read is not
    // found, and costs nothing.
    bucket("-quoted", quoted, 2300)
    bucket("-late", late, 2200, `,"pad":"${"x".repeat(70 * 1024)}"`)
    // Codex: dated rollout files opening on their `cwd`.
    const day = folder(".codex/sessions/2026/11/30")
    writeFileSync(join(day, "rollout-1.jsonl"), `{"type":"session_meta","payload":{"cwd":${JSON.stringify(codex)}}}\n`)
    at(join(day, "rollout-1.jsonl"), 2000)
    at(join(sibling, ".git"), 1000)
    at(join(claude, ".git"), 500)

    const rows = await suggestFolders([{ path: added, slug: "added" }], home, {})
    assert.deepEqual(rows.map((row) => row.path), [claude, quoted, codex, sibling])
    assert.deepEqual(rows.map((row) => row.where), ["~/code", "~/work", "~/work", "~/code"])
    assert.deepEqual(rows.map((row) => row.display), ["~/code/claude-repo", '~/work/we"ird', "~/work/codex-repo", "~/code/sibling"])
    assert.ok(rows.every((row) => row.repo && row.project === null))

    // CLAUDE_CONFIG_DIR and CODEX_HOME move the histories, as they move the agents'. What is left is the
    // repos beside the project, by when each one's .git last changed.
    const moved = { CLAUDE_CONFIG_DIR: join(home, "nowhere"), CODEX_HOME: join(home, "nowhere") }
    assert.deepEqual((await suggestFolders([{ path: added, slug: "added" }], home, moved)).map((row) => row.path), [sibling, claude])
  } finally {
    done()
  }
})
