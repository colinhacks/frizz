// THE FILES ONE TOOL CALL WROTE, and which of them are an agent's own notes: one reading for every
// surface that lists or counts what a thread changed. The rail's "Edited files" (server/edited-files.ts),
// a checkout's "Changes" (server/worktree-changes.ts), a run's `Ran N tool calls, edited M files` digest
// and a turn's `Edited N files` row (web lib/toolActivity.ts, lib/turnChanges.ts) all read it here.
//
// Until 2026-12-18 the server and the browser each kept a copy of the per-call rules, held in step by
// hand, and the rule about notes was only in the server's: the rail left Claude Code's memory files out
// while the digest and the turn's row counted them.

/** A call as much of it as this reads. The web's collapsed shape merges consecutive edits to one file, so
 *  `edits` is the plural of `edit`; `files` is every path a multi-file codex apply_patch named. */
export interface FileWritingTool {
  name: string
  detail?: string
  edit?: { file: string }
  edits?: readonly { file: string }[]
  files?: readonly string[]
  status?: string
}

const FILE_WRITING_TOOL_NAMES = new Set(["edit", "multiedit", "write", "apply patch"])

/** A tool whose whole job is to write a file. */
export function isFileWritingTool(name: string): boolean {
  return FILE_WRITING_TOOL_NAMES.has((name.split("__").pop() || name).replace(/[_-]+/g, " ").trim().toLowerCase())
}

// A `${…}` left in a path is a codex exec-wrapper placeholder the projection could not fill (a loop
// variable, an expression), not a file the worker wrote (server transcript.ts, fillTemplatePlaceholders).
// It stays on the call's card, which shows what the script said.
const UNRESOLVED_PLACEHOLDER = /\$\{/

/**
 * The files one call wrote, each once, as the call spelled them, an agent's own notes left out.
 *
 * The path comes from the structured `edit` payload where there is one. A codex apply_patch the server
 * could not rebuild as one file's diff (a `Delete File`, several files) still arrives named Edit, with its
 * paths in `files` and the first of them in `detail`. A FAILED or CANCELLED call wrote nothing; a pending
 * one, or one with no status (an older transcript), counts. A shell command's writes are not read here:
 * they need the project folder and the filesystem, which only the server has (shell-writes.ts).
 */
export function editedFilesOfCall(tool: FileWritingTool): string[] {
  if (tool.status === "failed" || tool.status === "cancelled") return []
  const edits = tool.edits ?? (tool.edit ? [tool.edit] : [])
  const named = edits.length ? edits.map((edit) => edit.file)
    : !isFileWritingTool(tool.name) ? []
    : tool.files?.length ? tool.files
    : [tool.detail ?? ""]
  const files = named.map((file) => file.trim()).filter((file) => file && !UNRESOLVED_PLACEHOLDER.test(file) && !isAgentMemoryPath(file))
  return [...new Set(files)]
}

const MEMORY_FOLDERS = new Set(["memory", "memories", "agent-memory", "agent-memory-local"])
// Hidden like an agent's config folder, but it holds checkouts: `.worktrees/memory/` is a branch's real work.
const CHECKOUTS_FOLDER = /^\.(?:wt|(?:work)?trees?)$/i
// Claude Code names a project by its absolute path with the separators dashed: `-Users-me-app`, `C--app`.
const CLAUDE_PROJECT_KEY = /^(?:-|[a-z]--)/i

/**
 * Is this a note an agent keeps for its later sessions? It is the agent's bookkeeping about the maintainer
 * and the project, written with the same tools as the work, and not something the effort made (maintainer
 * 2026-11-20), so no list of changed files shows it.
 *
 * MATCHED BY SHAPE, NOT BY A LIST OF AGENTS: a folder named for memory, at the top of any config folder.
 * That is `~/.agents/memory/`, the store every harness here shares, `~/.claude/agent-memory/` and a
 * repository's own `.claude/agent-memory/`, `~/.codex/memories/`, and `~/.config/<agent>/memory/`. Until
 * 2026-12-18 it named Claude Code's folders alone, and the first note kept anywhere else was listed as work.
 * Only the TOP of the config folder counts, so a skill about memory (`~/.agents/skills/memory/`) is still
 * listed, as is everything else under `~/.agents/`.
 *
 * Claude Code's per-project memory sits deeper, at `<config>/projects/<key>/memory/`. The key is telling
 * enough that the config folder needs no check, so one CLAUDE_CONFIG_DIR moved is covered too. Any other
 * memory folder a setting moves out of a hidden folder is not followed.
 */
export function isAgentMemoryPath(file: string): boolean {
  const parts: string[] = []
  for (const part of file.split(/[\\/]+/)) {
    if (part === "..") parts.pop()
    else if (part !== ".") parts.push(part)
  }
  // The memory folder itself is not a file in it.
  const holdsFile = (at: number) => at < parts.length - 1
  return parts.some((part, i) => {
    if (part === "projects" && CLAUDE_PROJECT_KEY.test(parts[i + 1] ?? "")) return parts[i + 2] === "memory" && holdsFile(i + 2)
    if (!part.startsWith(".") || CHECKOUTS_FOLDER.test(part)) return false
    const top = part === ".config" ? i + 2 : i + 1
    return MEMORY_FOLDERS.has(parts[top] ?? "") && holdsFile(top)
  })
}
