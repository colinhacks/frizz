import assert from "node:assert/strict"
import test from "node:test"
import type { FolderListing, FolderRow } from "@frizz/shared"
import { addsAProject, folderSubmit, insideReason, isPathQuery, mayAddAProject, splitPathQuery } from "./folderBrowse.ts"

const row = (name: string, repo = false): FolderRow => ({ name, path: `/h/code/${name}`, display: `~/code/${name}`, where: "~/code", repo, project: null })
const code: FolderListing = {
  path: "/h/code",
  display: "~/code",
  parent: "/h",
  parentDisplay: "~",
  adds: { path: "/h/code", name: "code", project: null },
  rows: [row("app", true), row("apps"), row("frizz", true)],
  truncated: false,
}

test("the field reads a path as a path and anything else as a search", () => {
  for (const query of ["~", "~/", "~/code", "/", "/Users/me", "C:\\code", "c:/code", "\\\\server\\share", "~\\code"]) {
    assert.equal(isPathQuery(query), true, query)
  }
  for (const query of ["", "app", "~foo", "code/app", "C:"]) assert.equal(isPathQuery(query), false, query)
})

test("a typed path lists the folder up to its last separator and narrows by what follows", () => {
  assert.deepEqual(splitPathQuery("~"), { folder: "~", name: "" })
  assert.deepEqual(splitPathQuery("~/"), { folder: "~/", name: "" })
  assert.deepEqual(splitPathQuery("~/code/ap"), { folder: "~/code/", name: "ap" })
  assert.deepEqual(splitPathQuery("/"), { folder: "/", name: "" })
  assert.deepEqual(splitPathQuery("C:\\code\\ap"), { folder: "C:\\code\\", name: "ap" })
  assert.deepEqual(splitPathQuery("~\\code/ap"), { folder: "~\\code/", name: "ap" })
})

test("Enter takes the one row a search leaves, as a tap would", () => {
  assert.deepEqual(folderSubmit({ query: "fri", rows: [row("frizz", true)], shown: code, placeholder: false }), { kind: "choose", row: row("frizz", true) })
  assert.deepEqual(folderSubmit({ query: "~/code/fri", rows: [row("frizz", true)], shown: code, placeholder: false }), { kind: "choose", row: row("frizz", true) })
})

test("a search that leaves none or several rows adds nothing, never the folder being searched", () => {
  assert.equal(folderSubmit({ query: "app", rows: [row("app", true), row("apps")], shown: code, placeholder: false }), null)
  assert.equal(folderSubmit({ query: "zzz", rows: [], shown: code, placeholder: false }), null)
  assert.equal(folderSubmit({ query: "zzz", rows: [], shown: null, placeholder: false }), null)
})

test("a typed path is added as typed, never the folder still drawn while it loads", () => {
  assert.deepEqual(folderSubmit({ query: "~/code/app/", rows: code.rows, shown: code, placeholder: true }), { kind: "add", path: "~/code/app/" })
  assert.deepEqual(folderSubmit({ query: "~/code/app", rows: [row("app", true), row("apps")], shown: code, placeholder: false }), { kind: "add", path: "~/code/app" })
})

test("with the field empty, Enter is the footer's Add, and only on the folder's own listing", () => {
  assert.deepEqual(folderSubmit({ query: "", rows: code.rows, shown: code, placeholder: false }), { kind: "add", path: "/h/code" })
  assert.equal(folderSubmit({ query: "", rows: code.rows, shown: code, placeholder: true }), null)
  assert.equal(folderSubmit({ query: "", rows: [], shown: null, placeholder: false }), null, "the suggestions have no folder to add")
})

test("home and the root are not offered as a project to add, and Enter adds neither", () => {
  const home: FolderListing = { ...code, path: "/h", display: "~", parent: "/", parentDisplay: "/", adds: { path: "/h", name: "~", project: "home" } }
  const root: FolderListing = { ...code, path: "/", display: "/", parent: null, parentDisplay: null, adds: { path: "/", name: "", project: null } }
  assert.equal(addsAProject(code), true)
  assert.equal(addsAProject(home), false, "home is a built-in project already")
  assert.equal(addsAProject(root), false)
  assert.equal(folderSubmit({ query: "", rows: home.rows, shown: home, placeholder: false }), null)
  assert.equal(folderSubmit({ query: "", rows: root.rows, shown: root, placeholder: false }), null)
  for (const display of ["~", "~/", "/", "C:\\", "c:/"]) assert.equal(mayAddAProject(display), false, display)
  for (const display of ["~/code", "~/code/", "/Users", "C:\\code\\"]) assert.equal(mayAddAProject(display), true, display)
})

test("the ask names what makes the container a project: its version control, or the manifest it holds", () => {
  assert.deepEqual(insideReason(".git"), { text: "is a Git repository", file: null })
  assert.deepEqual(insideReason(".jj"), { text: "is a Jujutsu repository", file: null })
  assert.deepEqual(insideReason(".hg"), { text: "is a Mercurial repository", file: null })
  assert.deepEqual(insideReason(".svn"), { text: "is a Subversion checkout", file: null })
  assert.deepEqual(insideReason("package.json"), { text: "has a", file: "package.json" })
  assert.deepEqual(insideReason("Makefile"), { text: "has a", file: "Makefile" })
})
