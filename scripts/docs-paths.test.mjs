// The documents an agent is told to read name files, and a file that was renamed or deleted stays
// named: ARCHITECTURE.md sent readers to `sessions.ts` for the SQLite registry months after it
// became `storage.ts`. So every file named in backticks has to be in the tree, and the reading
// table at the top of ARCHITECTURE.md has to name sections that exist.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const DOCS = ["AGENTS.md", "FRIZZ.md", "ARCHITECTURE.md", "README.md"]

// The maintainer's machine-only rules and private notes. It holds what a public repository must not
// carry, such as who a contributor is, so it stays gitignored (AGENTS.md § Fixtures and comments use
// placeholders, never real details), and the docs above name it without a link.
const LOCAL_ONLY = "AGENTS.local.md"

// Named in a document and not in the tree, each on purpose. An entry that no document names any
// more, or whose file now exists, fails: the list cannot outlive its reasons.
const NOT_IN_THE_TREE = new Map([
  ["packages/server/src/tmux.ts", "deleted on 2026-08-02, which is what the documents say about it"],
  ["dist/frizz.js", "built: the published shell's one file"],
  ["dist/dev-child.js", "built: the published server's entry"],
  ["config.json", "a file in Frizz's own state folder"],
  ["SIGNOFF.md", "a thread's own sign-off, in its folder under `.frizz/threads/`"],
  ["auth.json", "the Codex CLI's credential file"],
  ["opencode.json", "OpenCode's own configuration file"],
  ["tool/plugin/subagent.ts", "a file in OpenCode's repository"],
  ["core/src/permission.ts", "a file in OpenCode's repository"],
  ["core/src/session/environment.ts", "a file in OpenCode's repository"],
  ["session/execution/restart.ts", "a file in OpenCode's repository"],
  [LOCAL_ONLY, "gitignored: the maintainer's machine-only rules and private notes"],
])

const FILE = /^[\w@.\-/]+\.(?:ts|tsx|mts|mjs|cjs|js|json|md|yml|yaml|sh|css|html|toml)$/u

/** The files a document names in backticks: `a/b.ts`, `b.ts`, `a/b.ts:120`, `./a/b.ts`. */
export function namedFiles(markdown) {
  const named = new Set()
  for (const [, token] of markdown.matchAll(/`([^`\s]+)`/gu)) {
    const path = token.replace(/:\d+(?:-\d+)?$/u, "").replace(/^\.\//u, "")
    if (FILE.test(path)) named.add(path)
  }
  return named
}

/** Skill names a prompt instructs an agent to load (`Load the \`x\` skill`, `Load \`x\``, `the \`x\` skill`). */
export function namedSkills(markdown) {
  const skills = new Set()
  for (const re of [
    /\bload\s+(?:the\s+)?`([a-z0-9][a-z0-9:-]*)`(?:\s+skill\b)?/giu,
    /`([a-z0-9][a-z0-9:-]*)`\s+skill\b/giu,
  ]) {
    for (const [, name] of markdown.matchAll(re)) skills.add(name)
  }
  return skills
}

/** The skill names shipped in this repo (`.agents/skills/<name>/SKILL.md` and `cc-worker/skills/<name>/SKILL.md`). */
export function repoSkills(files) {
  const skills = new Set()
  for (const file of files) {
    const local = file.match(/^\.agents\/skills\/([^/]+)\/SKILL\.md$/u)
    if (local) skills.add(local[1])
    const bundled = file.match(/^cc-worker\/skills\/([^/]+)\/SKILL\.md$/u)
    if (bundled) {
      skills.add(bundled[1])
      skills.add(`frizz:${bundled[1]}`)
    }
  }
  return skills
}

/** A name is in the tree when a file has it as its path, or as the end of its path at a `/`. */
export function inTree(files) {
  const suffixes = new Set()
  for (const file of files) {
    const parts = file.split("/")
    for (let index = 0; index < parts.length; index++) suffixes.add(parts.slice(index).join("/"))
  }
  return (name) => suffixes.has(name)
}

/** The sections ARCHITECTURE.md's reading table sends a reader to. */
export function tableSections(markdown) {
  const start = markdown.indexOf("| Touching | Read |")
  if (start < 0) return []
  const rows = markdown.slice(start).split("\n\n")[0].split("\n").slice(2)
  return rows.flatMap((row) => [...(row.split("|")[2] ?? "").matchAll(/§ ([^,|]+)/gu)].map(([, name]) => name.trim()))
}

let tracked
try {
  // What a clone holds, so a local build's output cannot make a name resolve here and nowhere else.
  tracked = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n").filter(Boolean)
} catch {
  tracked = undefined
}

test("every file a document names in backticks is in the tree", { skip: tracked ? false : "not a git checkout" }, () => {
  const exists = inTree(tracked)
  const missing = []
  const excused = new Set()
  for (const doc of DOCS) {
    for (const name of namedFiles(readFileSync(join(root, doc), "utf8"))) {
      if (exists(name)) continue
      if (NOT_IN_THE_TREE.has(name)) excused.add(name)
      else missing.push(`${doc}: ${name}`)
    }
  }
  assert.deepEqual(missing, [], "a document names a file that is not in the tree: fix the name, or say why in NOT_IN_THE_TREE")
  const stale = [...NOT_IN_THE_TREE.keys()].filter((name) => !excused.has(name))
  assert.deepEqual(stale, [], "NOT_IN_THE_TREE excuses a name that no document uses any more, or that now exists")
})

test("AGENTS.local.md is never committed", { skip: tracked ? false : "not a git checkout" }, () => {
  // `tracked` holds what is committed or would be added: a force-added copy and a dropped .gitignore
  // line both put the file back in it.
  assert.ok(!tracked.includes(LOCAL_ONLY), `${LOCAL_ONLY} is in the tree: it holds private notes, so keep it gitignored and git rm --cached it`)
})

test("the reading table in ARCHITECTURE.md names sections that exist", () => {
  const markdown = readFileSync(join(root, "ARCHITECTURE.md"), "utf8")
  const headings = [...markdown.matchAll(/^#{2,3} (.+)$/gmu)].map(([, heading]) => heading)
  const sections = tableSections(markdown)
  assert.ok(sections.length >= 10, "the table is there, and read")
  const unknown = sections.filter((section) => !headings.some((heading) => heading === section || heading.startsWith(`${section} `) || heading.startsWith(`${section},`)))
  assert.deepEqual(unknown, [])
})

test("every skill a repo prompt tells agents to load exists in the repo", { skip: tracked ? false : "not a git checkout" }, () => {
  const shipped = repoSkills(tracked)
  const promptDocs = [
    "AGENTS.md",
    "FRIZZ.md",
    ...tracked.filter((file) => /^(?:\.agents|cc-worker)\/skills\/[^/]+\/SKILL\.md$/u.test(file)),
  ]
  const missing = []
  for (const doc of promptDocs) {
    for (const skill of namedSkills(readFileSync(join(root, doc), "utf8"))) {
      if (!shipped.has(skill)) missing.push(`${doc}: ${skill}`)
    }
  }
  assert.deepEqual(
    missing,
    [],
    "a repo prompt tells agents to load a skill that is not shipped in .agents/skills/ or cc-worker/skills/ — global skills belong in ~/.agents/AGENTS.md, not in the repo",
  )
})

test("a name is read out of backticks with its line number and leading ./ removed, and prose is not a name", () => {
  const named = namedFiles("See `src/a.ts`, `b.tsx:120`, `./scripts/c.mjs`, `packages/x/y.test.ts:10-12`, `nub run test`, `--flag`, `<cache>/x.json`, `v1.2.3` and `*.md`.")
  assert.deepEqual([...named].sort(), ["b.tsx", "packages/x/y.test.ts", "scripts/c.mjs", "src/a.ts"])
  const exists = inTree(["packages/server/src/storage.ts", "README.md"])
  assert.deepEqual(["storage.ts", "src/storage.ts", "packages/server/src/storage.ts", "README.md", "sessions.ts", "rver/src/storage.ts"].map(exists), [true, true, true, true, false, false])
  assert.deepEqual(tableSections("x\n\n| Touching | Read |\n| --- | --- |\n| Anything | § Invariants, § Conventions |\n| Web | § The Console |\n\nafter § Nothing"), ["Invariants", "Conventions", "The Console"])
  assert.deepEqual(
    [...namedSkills("Load the `visual-review` skill, load `optical-spacing`, see the `copywriting` skill, and skip `frizz:*` skill names.")].sort(),
    ["copywriting", "optical-spacing", "visual-review"],
  )
  assert.deepEqual(
    [...repoSkills([".agents/skills/visual-review/SKILL.md", "cc-worker/skills/gh/SKILL.md"])].sort(),
    ["frizz:gh", "gh", "visual-review"],
  )
})
