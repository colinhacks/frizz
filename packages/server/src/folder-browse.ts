import { closeSync, existsSync, openSync, readdirSync, readSync, realpathSync, statSync, type Dirent } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, join, resolve, sep } from "node:path"
import type { FolderListing, FolderRow } from "@frizz/shared"

/**
 * BROWSING TO A PROJECT FROM A DEVICE WITH NO FOLDER PICKER. A phone, or a page on another computer, cannot
 * open this machine's native panel (router `pickerOnAnotherScreen`), and typing a full path on a phone's
 * keyboard was the only way in until 2026-11-30 (maintainer: "typing out a full path is not a good
 * experience"). So the add dialog lists folders instead: the ones someone has recently worked in, and any
 * folder's subfolders, to tap down through.
 *
 * Names and paths only, never a file's contents. Both procedures are full control (remote-gate.ts), the
 * same authority `projectAdd` already has, which takes any path at all; a read-and-answer session and an
 * exposed bind are refused, as they are refused the add.
 */

/** Registered projects, as the registry lists them. */
export interface KnownProject {
  path: string
  slug: string
  stale?: boolean
}

/** Subfolders one listing carries. A folder holding more is narrowed by typing its name. */
const MAX_ROWS = 400
/** Folders that are never a project and only bury the ones that are. */
const NEVER = new Set(["node_modules", "__pycache__"])

/** `~/code/app` for a folder under home, the absolute path otherwise. */
export function readablePath(path: string, home = homedir()): string {
  if (path === home) return "~"
  return path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path
}

/** `~` and `~/…` as a person types them, made absolute. */
export function expandFolder(input: string | undefined, home = homedir()): string {
  const typed = input?.trim() ?? ""
  if (!typed || typed === "~") return home
  return resolve(typed.startsWith("~/") ? join(home, typed.slice(2)) : typed)
}

const isRepo = (dir: string) => existsSync(join(dir, ".git"))

/** Home as the paths read back from disk spell it: macOS's temp dirs live under `/private`. */
function realHome(home: string): string {
  try {
    return realpathSync(home)
  } catch {
    return home
  }
}

function projectAt(projects: KnownProject[]): (path: string) => string | null {
  const byPath = new Map<string, string>()
  for (const project of projects) {
    byPath.set(project.path, project.slug)
    try {
      byPath.set(realpathSync(project.path), project.slug)
    } catch {
      // A project whose folder is gone matches nothing on disk anyway.
    }
  }
  return (path) => byPath.get(path) ?? null
}

function isFolder(parent: string, entry: Dirent): boolean {
  if (entry.isDirectory()) return true
  if (!entry.isSymbolicLink()) return false
  try {
    return statSync(join(parent, entry.name)).isDirectory()
  } catch {
    return false
  }
}

/** One folder's subfolders, hidden ones left out. Throws a sentence the dialog shows as it is. */
export function listFolder(input: string | undefined, projects: KnownProject[], homeDir = homedir()): FolderListing {
  const home = realHome(homeDir)
  const asked = expandFolder(input, home)
  let path: string
  try {
    path = realpathSync(asked)
  } catch {
    throw new Error(`No folder at ${readablePath(asked, home)}`)
  }
  if (!statSync(path).isDirectory()) throw new Error(`That is a file, not a folder: ${readablePath(path, home)}`)
  let entries: Dirent[]
  try {
    entries = readdirSync(path, { withFileTypes: true })
  } catch {
    throw new Error(`Frizz can't read ${readablePath(path, home)}`)
  }
  const project = projectAt(projects)
  const where = readablePath(path, home)
  const names = entries
    .filter((entry) => !entry.name.startsWith(".") && !NEVER.has(entry.name) && isFolder(path, entry))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }))
  const rows = names.slice(0, MAX_ROWS).map((name): FolderRow => {
    const child = join(path, name)
    return { name, path: child, where, repo: isRepo(child), project: project(child) }
  })
  const parent = dirname(path)
  return {
    path,
    display: where,
    parent: parent === path ? null : parent,
    repo: isRepo(path),
    project: project(path),
    rows,
    truncated: names.length > MAX_ROWS,
  }
}

// ---- Suggestions: the folders someone is likely here to add ----

/** Suggestions offered at most. The rest are a browse away. */
const MAX_SUGGESTIONS = 20
/** Session buckets and files read per agent's history: the newest, which is what "recent" means. */
const HISTORY_SCAN = 60
const HEAD_BYTES = 64 * 1024

/** The first `"cwd":"…"` in a file's head: where that agent session ran. */
function cwdIn(file: string): string | undefined {
  let fd: number | undefined
  try {
    fd = openSync(file, "r")
    const buffer = Buffer.allocUnsafe(HEAD_BYTES)
    const head = buffer.toString("utf8", 0, readSync(fd, buffer, 0, HEAD_BYTES, 0))
    const match = /"cwd":"((?:[^"\\]|\\.)*)"/u.exec(head)
    return match ? (JSON.parse(`"${match[1]}"`) as string) : undefined
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function mtimeOf(path: string): number {
  try {
    return statSync(path).mtimeMs
  } catch {
    return 0
  }
}

function childrenByAge(dir: string, keep: (entry: Dirent) => boolean): { path: string; at: number }[] {
  let entries: Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter(keep)
    .map((entry) => ({ path: join(dir, entry.name), at: mtimeOf(join(dir, entry.name)) }))
    .sort((a, b) => b.at - a.at)
}

/**
 * Where Claude Code has run: one bucket per working directory under `<config>/projects`, each session's
 * file naming that directory as `cwd`. The bucket's name is the path with every non-alphanumeric replaced,
 * which cannot be read back, so the path comes from a session inside it.
 */
function claudeHistory(home: string, env: NodeJS.ProcessEnv): { path: string; at: number }[] {
  const config = env.CLAUDE_CONFIG_DIR?.trim() || join(home, ".claude")
  const found: { path: string; at: number }[] = []
  for (const bucket of childrenByAge(join(config, "projects"), (entry) => entry.isDirectory()).slice(0, HISTORY_SCAN)) {
    const sessions = childrenByAge(bucket.path, (entry) => entry.isFile() && entry.name.endsWith(".jsonl")).slice(0, 3)
    for (const session of sessions) {
      const cwd = cwdIn(session.path)
      if (cwd) {
        found.push({ path: cwd, at: bucket.at })
        break
      }
    }
  }
  return found
}

/** Where Codex has run: `<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*.jsonl`, each opening on its `cwd`. */
function codexHistory(home: string, env: NodeJS.ProcessEnv): { path: string; at: number }[] {
  const sessions = join(env.CODEX_HOME?.trim() || join(home, ".codex"), "sessions")
  const files: { path: string; at: number }[] = []
  const newestFirst = (dir: string) => {
    try {
      return readdirSync(dir).filter((name) => /^\d+$/u.test(name)).sort().reverse().map((name) => join(dir, name))
    } catch {
      return []
    }
  }
  outer: for (const year of newestFirst(sessions)) {
    for (const month of newestFirst(year)) {
      for (const day of newestFirst(month)) {
        files.push(...childrenByAge(day, (entry) => entry.isFile() && entry.name.endsWith(".jsonl")))
        if (files.length >= HISTORY_SCAN) break outer
      }
    }
  }
  return files.slice(0, HISTORY_SCAN).flatMap((file) => {
    const cwd = cwdIn(file.path)
    return cwd ? [{ path: cwd, at: file.at }] : []
  })
}

/** The repositories beside the projects already added: code tends to live together. */
function besideProjects(projects: KnownProject[], home: string): { path: string; at: number }[] {
  const parents = [...new Set(projects.filter((project) => !project.stale).map((project) => dirname(project.path)))]
  return parents.slice(0, 12).flatMap((parent) =>
    childrenByAge(parent, (entry) => !entry.name.startsWith(".") && isFolder(parent, entry))
      .slice(0, 300)
      .filter((child) => isRepo(child.path))
      .map((child) => ({ path: child.path, at: mtimeOf(join(child.path, ".git")) })),
  ).filter((child) => child.path !== home)
}

/** The checkout a working directory sits in, or the directory itself when it is in none. */
function repoRoot(dir: string, home: string): string {
  for (let at = dir; ; at = dirname(at)) {
    if (isRepo(at)) return at
    if (at === home || dirname(at) === at) return dir
  }
}

/** Folder names that hold experiments, not projects: an agent's history is full of runs in them. */
const THROWAWAY = new Set(["scratch", "tmp", "temp"])

/**
 * A folder nobody adds as a project: home or the root, a temp dir, anything under a hidden folder (a
 * worktree in `.frizz/` or `.claude/`), and anything under a scratch folder. Only the part below home is
 * read for those names, so a home that is itself a temp dir, as a test's is, still has suggestions.
 */
function unlikely(path: string, home: string): boolean {
  if (path === home || dirname(path) === path) return true
  const below = path.startsWith(home + sep) ? path.slice(home.length + 1) : path
  if (below === path) {
    const temp = [tmpdir(), "/tmp", "/private/tmp", "/var/folders", "/private/var/folders"]
    if (temp.some((root) => path === root || path.startsWith(root + sep))) return true
  }
  return below.split(sep).some((segment) => (segment.startsWith(".") && segment.length > 1) || THROWAWAY.has(segment.toLowerCase()))
}

/**
 * The folders worth offering first: the repositories Claude Code and Codex have recently worked in, and the
 * ones beside the projects already added, newest first, minus the projects already added.
 */
export function suggestFolders(projects: KnownProject[], homeDir = homedir(), env: NodeJS.ProcessEnv = process.env): FolderRow[] {
  const home = realHome(homeDir)
  const project = projectAt(projects)
  const seen = new Set<string>()
  const candidates = [...claudeHistory(home, env), ...codexHistory(home, env), ...besideProjects(projects, home)].sort((a, b) => b.at - a.at)
  const rows: FolderRow[] = []
  for (const candidate of candidates) {
    let path: string
    try {
      path = realpathSync(candidate.path)
      if (!statSync(path).isDirectory()) continue
    } catch {
      continue
    }
    path = repoRoot(path, home)
    if (seen.has(path)) continue
    seen.add(path)
    // Repositories only. An agent runs in plain folders too, mostly ones that hold projects (`~/code`),
    // and those are a browse away; on this Mac they were half the first twenty.
    if (!isRepo(path) || unlikely(path, home) || project(path)) continue
    rows.push({ name: basename(path), path, where: readablePath(dirname(path), home), repo: true, project: null })
    if (rows.length === MAX_SUGGESTIONS) break
  }
  return rows
}
