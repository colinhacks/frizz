import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { expandFolder, listFolder, readablePath, suggestFolders } from "./folder-browse.ts"

function sandbox() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "frizz-folders-")))
  const folder = (path: string, { repo = false } = {}) => {
    const dir = join(home, path)
    mkdirSync(repo ? join(dir, ".git") : dir, { recursive: true })
    return dir
  }
  return { home, folder, done: () => rmSync(home, { recursive: true, force: true }) }
}

test("a listing holds a folder's subfolders by name, marks repos and projects, and leaves out what is never a project", () => {
  const { home, folder, done } = sandbox()
  try {
    folder("code/zeta", { repo: true })
    folder("code/Alpha")
    folder("code/app10", { repo: true })
    folder("code/app9", { repo: true })
    folder("code/.cache")
    folder("code/node_modules")
    writeFileSync(join(home, "code", "notes.txt"), "not a folder")
    symlinkSync(join(home, "code", "zeta"), join(home, "code", "zeta-link"))
    const listing = listFolder("~/code", [{ path: join(home, "code", "app9"), slug: "app9" }], home)
    assert.equal(listing.path, join(home, "code"))
    assert.equal(listing.display, "~/code")
    assert.equal(listing.parent, home)
    assert.deepEqual(listing.rows.map((row) => row.name), ["Alpha", "app9", "app10", "zeta", "zeta-link"])
    assert.deepEqual(listing.rows.map((row) => row.repo), [false, true, true, true, true])
    assert.deepEqual(listing.rows.map((row) => row.project), [null, "app9", null, null, null])
    assert.ok(listing.rows.every((row) => row.where === "~/code"))
    assert.equal(listing.truncated, false)
  } finally {
    done()
  }
})

test("no path is home, and a missing folder or a file says so in the dialog's words", () => {
  const { home, folder, done } = sandbox()
  try {
    folder("one")
    writeFileSync(join(home, "file"), "")
    assert.equal(listFolder(undefined, [], home).path, home)
    assert.equal(listFolder(undefined, [], home).display, "~")
    assert.throws(() => listFolder("~/missing", [], home), /^Error: No folder at ~\/missing$/u)
    assert.throws(() => listFolder(join(home, "file"), [], home), /^Error: That is a file, not a folder: ~\/file$/u)
    assert.equal(listFolder("/", [], home).parent, null)
  } finally {
    done()
  }
})

test("paths are read and written the way a person types them", () => {
  assert.equal(expandFolder("~", "/h"), "/h")
  assert.equal(expandFolder("  ~/a/b/ ", "/h"), "/h/a/b")
  assert.equal(expandFolder("/x/../y", "/h"), "/y")
  assert.equal(readablePath("/h", "/h"), "~")
  assert.equal(readablePath("/h/a", "/h"), "~/a")
  assert.equal(readablePath("/hh/a", "/h"), "/hh/a")
})

test("suggestions are the repos Claude Code and Codex ran in and the repos beside projects, newest first, minus projects and experiments", () => {
  const { home, folder, done } = sandbox()
  try {
    const at = (path: string, seconds: number) => utimesSync(path, seconds, seconds)
    const claude = folder("code/claude-repo", { repo: true })
    folder("code/claude-repo/packages/web")
    const codex = folder("work/codex-repo", { repo: true })
    const added = folder("code/added", { repo: true })
    const sibling = folder("code/sibling", { repo: true })
    const plain = folder("code/plain")
    const experiment = folder("scratch/experiment", { repo: true })
    const worktree = folder("code/added/.frizz/worktrees/wt", { repo: true })
    const gone = join(home, "code", "deleted")

    // Claude Code: one bucket per working directory, its sessions naming the directory as `cwd`. A session
    // in a package of a monorepo suggests the repository.
    const bucket = (name: string, cwd: string, seconds: number) => {
      const dir = folder(`.claude/projects/${name}`)
      writeFileSync(join(dir, "s.jsonl"), `{"type":"summary"}\n{"cwd":${JSON.stringify(cwd)},"type":"user"}\n`)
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
    // Codex: dated rollout files opening on their `cwd`.
    const day = folder(".codex/sessions/2026/11/30")
    writeFileSync(join(day, "rollout-1.jsonl"), `{"type":"session_meta","payload":{"cwd":${JSON.stringify(codex)}}}\n`)
    at(join(day, "rollout-1.jsonl"), 2000)
    at(join(sibling, ".git"), 1000)
    at(join(claude, ".git"), 500)

    const rows = suggestFolders([{ path: added, slug: "added" }], home, {})
    assert.deepEqual(rows.map((row) => row.path), [claude, codex, sibling])
    assert.deepEqual(rows.map((row) => row.where), ["~/code", "~/work", "~/code"])
    assert.ok(rows.every((row) => row.repo && row.project === null))

    // CLAUDE_CONFIG_DIR and CODEX_HOME move the histories, as they move the agents'. What is left is the
    // repos beside the project, by when each one's .git last changed.
    assert.deepEqual(suggestFolders([{ path: added, slug: "added" }], home, { CLAUDE_CONFIG_DIR: join(home, "nowhere"), CODEX_HOME: join(home, "nowhere") }).map((row) => row.path), [sibling, claude])
  } finally {
    done()
  }
})
