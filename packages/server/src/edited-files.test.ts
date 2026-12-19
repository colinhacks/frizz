import { test } from "node:test"
import assert from "node:assert/strict"
import { editedFilesOf } from "./edited-files.ts"

// Every candidate exists unless a test says otherwise, so existence is not silently doing the work.
const allPresent = () => true

const msg = (at: string, ...tools: { name: string; detail?: string; command?: string; status?: string; files?: string[]; edit?: { file: string; added?: number; removed?: number } }[]) => ({ at, tools } as never)

test("distinct files, newest edit first, counted per write call, diffstat summed", () => {
  const out = editedFilesOf([
    msg("2026-08-28T10:00:00Z", { name: "Edit", edit: { file: "/r/a.ts", added: 5, removed: 2 } }, { name: "Write", edit: { file: "/r/b.ts", added: 40, removed: 0 } }),
    msg("2026-08-28T10:05:00Z", { name: "Edit", edit: { file: "/r/a.ts", added: 1, removed: 1 } }, { name: "Read", detail: "/r/c.ts" }),
  ], undefined, allPresent)
  assert.deepEqual(out, [
    { path: "/r/a.ts", edits: 2, lastEditedAt: "2026-08-28T10:05:00Z", added: 6, removed: 3 },
    { path: "/r/b.ts", edits: 1, lastEditedAt: "2026-08-28T10:00:00Z", added: 40, removed: 0 },
  ])
})

test("an unreconstructed apply_patch counts by name + detail; a Bash SUMMARY never does", () => {
  // `detail` is the one-line summary of a Bash call, never a path it wrote — only `command` is parsed.
  const out = editedFilesOf([msg("t", { name: "apply_patch", detail: "/r/d.ts" }, { name: "Bash", detail: "rm /r/e.ts" })], undefined, allPresent)
  assert.deepEqual(out.map((f) => f.path), ["/r/d.ts"])
})

test("a multi-file apply_patch is a row per file it named, not only its first", () => {
  const out = editedFilesOf([msg("t", { name: "apply_patch", detail: "/r/a.ts", files: ["/r/a.ts", "/r/b.ts"] })], undefined, allPresent)
  assert.deepEqual(out.map((f) => f.path).sort(), ["/r/a.ts", "/r/b.ts"])
})

test("a failed or cancelled write is no row; a successful write to the same file still is", () => {
  const out = editedFilesOf([
    msg("t1", { name: "Edit", status: "failed", edit: { file: "/r/a.ts" } }, { name: "apply_patch", status: "cancelled", detail: "/r/b.ts" }),
    msg("t2", { name: "Edit", status: "failed", edit: { file: "/r/c.ts" } }, { name: "Edit", status: "completed", edit: { file: "/r/c.ts" } }),
  ], undefined, allPresent)
  assert.deepEqual(out.map((f) => [f.path, f.edits]), [["/r/c.ts", 1]])
})

test("a path still carrying a `${…}` placeholder is a codex script's variable, not a row", () => {
  // The projection fills `${const}` from the script's own bindings (transcript.ts); what it could not
  // fill — a loop variable, an expression — is not a file, and a row for it would open nothing.
  const out = editedFilesOf([
    msg("t", { name: "Edit", detail: "${dir}/a.ts", edit: { file: "${dir}/a.ts" } }, { name: "apply_patch", detail: "${p}" }, { name: "Edit", edit: { file: "/r/b.ts" } }),
  ], undefined, allPresent)
  assert.deepEqual(out.map((f) => f.path), ["/r/b.ts"])
})

// ---- Shell writes (see the header): the reading that makes a heredoc-authored file visible. ----

const bash = (command: string) => ({ name: "Bash", detail: command.split("\n")[0], command })
test("a file written by a shell redirect reaches the rail, resolved against the project", () => {
  const out = editedFilesOf(
    [msg("2026-09-04T13:13:00Z", bash("cd /p/nub; cat > .frizz/notes.md <<'MD'\n# hi\nMD"))],
    "/p/nub",
    allPresent,
  )
  assert.deepEqual(out, [{ path: "/p/nub/.frizz/notes.md", edits: 1, lastEditedAt: "2026-09-04T13:13:00Z" }])
})

test("the same file written relatively and absolutely is ONE row", () => {
  const out = editedFilesOf(
    [msg("t1", bash("echo a > notes.md")), msg("t2", bash("echo b >> /p/nub/notes.md"))],
    "/p/nub",
    allPresent,
  )
  assert.deepEqual(out, [{ path: "/p/nub/notes.md", edits: 2, lastEditedAt: "t2" }])
})

test("a shell write carries no diffstat, and an Edit to the same path keeps its own", () => {
  const out = editedFilesOf(
    [msg("t1", { name: "Edit", edit: { file: "/p/nub/a.ts", added: 3, removed: 1 } }), msg("t2", bash("sed -i 's/x/y/' /p/nub/a.ts"))],
    "/p/nub",
    allPresent,
  )
  assert.deepEqual(out, [{ path: "/p/nub/a.ts", edits: 2, lastEditedAt: "t2", added: 3, removed: 1 }])
})

test("scratch, HOME and anything outside the project are not the worker's edits", () => {
  const out = editedFilesOf(
    [msg("t", bash("build > /tmp/x.log 2>/dev/null; cd ~/.cache/nub/worktrees/wt && cat > a.rs; echo z > ../sibling/b.ts"))],
    "/p/nub",
    allPresent,
  )
  assert.deepEqual(out, [])
})

test("a target severed by the command cap is dropped rather than shown as half a name", () => {
  // capCommand's tail verbatim — the leading newline is what makes the severed token look whole.
  const truncated = "cat > .frizz/long-considered-fi\n… (truncated)"
  assert.deepEqual(editedFilesOf([msg("t", bash(truncated))], "/p/nub", allPresent), [])
  // The same text untruncated is a real write.
  assert.deepEqual(
    editedFilesOf([msg("t", bash("cat > .frizz/name.md"))], "/p/nub", allPresent).map((f) => f.path),
    ["/p/nub/.frizz/name.md"],
  )
})

test("a file no longer on disk is not a row, whether a shell write or an Edit named it", () => {
  const messages = [
    msg(
      "t",
      bash("echo x > gone.txt"),
      { name: "Write", edit: { file: "/Users/me/notes/removed.md", added: 13, removed: 0 } },
      { name: "apply_patch", detail: "src/removed.ts" },
      { name: "Edit", edit: { file: "/p/nub/kept.ts", added: 1, removed: 0 } },
    ),
  ]
  const present = new Set(["/p/nub/kept.ts"])
  const asked: string[] = []
  const onDisk = (p: string) => (asked.push(p), present.has(p))
  assert.deepEqual(editedFilesOf(messages, "/p/nub", onDisk).map((f) => f.path), ["/p/nub/kept.ts"])
  // A relative tool path is checked against the project, not the server's cwd.
  assert.ok(asked.includes("/p/nub/src/removed.ts"))
})

test("a note an agent keeps for later sessions is not a row, whichever agent's folder holds it", () => {
  const write = (file: string) => ({ name: "Write", edit: { file, added: 3, removed: 0 } })
  const rows = (...tools: Parameters<typeof msg>[1][]) => editedFilesOf([msg("t", ...tools)], "/Users/me", allPresent).map((f) => f.path)
  assert.deepEqual(
    rows(
      // Every way one is written: a tool call, a codex patch of one file or several, a shell command.
      write("/Users/me/.agents/memory/acme/first-release-is-1-0-0.md"),
      { name: "apply_patch", detail: ".agents/memory/acme/a.md" },
      { name: "Edit", detail: "/p/a.ts", files: ["/p/a.ts", "/Users/me/.agents/memory/global/b.md"] },
      bash("cat > /Users/me/.agents/memory/acme/c.md <<'MD'\nnote\nMD"),
      bash("cd .agents/memory/acme && cat > d.md"),
      // The agents' own folders.
      write("/Users/me/.claude/projects/-p-acme/memory/MEMORY.md"),
      write("/srv/claude-work/projects/-p-acme/memory/MEMORY.md"),
      write("/Users/me/.claude/agent-memory/reviewer/notes.md"),
      write("/p/acme/.claude/agent-memory-local/reviewer/notes.md"),
      write("/Users/me/.codex/memories/notes.md"),
      write("/Users/me/.config/acme-agent/memory/notes.md"),
    ),
    ["/p/a.ts"],
  )
  const work = [
    "/Users/me/.agents/AGENTS.md",
    "/Users/me/.agents/skills/memory/SKILL.md",
    "/Users/me/.agents/memory/../skills/deploy/SKILL.md",
    "/Users/me/.claude/projects/-p-acme/abc.jsonl",
    "/p/acme/.claude/settings.json",
    "/p/acme/docs/memory/notes.md",
    "/p/acme/projects/cache/memory/arena.ts",
    "/p/acme/.worktrees/memory/src/a.ts",
    "/p/acme/.frizz/worktrees/memory/src/a.ts",
  ]
  assert.deepEqual(rows(...work.map(write)), work.toReversed())
})

test("without a project dir the shell reading is off entirely", () => {
  assert.deepEqual(editedFilesOf([msg("t", bash("cat > a.md"))]), [])
})
