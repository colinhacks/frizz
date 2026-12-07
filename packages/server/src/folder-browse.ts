import type { Dirent } from "node:fs"
import { open, readdir, realpath, stat } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path"
import type { FolderListing, FolderRow } from "@frizz/shared"
import { containingProject, REPO_MARKERS } from "./project-root.ts"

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
 *
 * ASYNC, every call. One server serves every board, and a synchronous `readdir` on a mount that has gone
 * away (a sleeping NAS, an autofs path) blocks until the mount answers, with every board frozen behind it.
 * Paths come back through `fs.promises.realpath`, which asks the OS and so returns the case the disk
 * spells: the synchronous JS `realpathSync` keeps whatever case was typed, and `~/documents/app` then
 * failed to match the project registered as `~/Documents/app`.
 */

/** Registered projects, as the registry lists them. */
export interface KnownProject {
  path: string
  slug: string
  stale?: boolean
}

/** Subfolders one listing carries. A folder holding more is narrowed on the server by the name typed. */
const MAX_ROWS = 400
/** Folders that are never a project and only bury the ones that are. */
const NEVER = new Set(["node_modules", "__pycache__"])

/** `~/code/app` for a folder under home, the absolute path otherwise. */
export function readablePath(path: string, home = homedir()): string {
  if (path === home) return "~"
  return path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path
}

/** `~` and `~/…` as a person types them, made absolute. A relative path names nothing a person can see. */
export function expandFolder(input: string | undefined, home = homedir()): string {
  const typed = input?.trim() ?? ""
  if (!typed || typed === "~") return home
  if (/^~[\\/]/u.test(typed)) return resolve(home, typed.slice(2))
  if (!isAbsolute(typed)) throw new Error("A path starts with / or ~/")
  return resolve(typed)
}

const exists = (path: string) => stat(path).then(() => true, () => false)

/** A checkout: the version-control markers project-root.ts adopts a folder for. */
async function isRepo(dir: string): Promise<boolean> {
  return (await Promise.all(REPO_MARKERS.map((marker) => exists(join(dir, marker))))).some(Boolean)
}

/** Home as paths read back from disk spell it: macOS's temp dirs live under `/private`. */
const realHome = (home: string) => realpath(home).catch(() => home)

async function projectAt(projects: KnownProject[]): Promise<(path: string) => string | null> {
  const byPath = new Map<string, string>()
  await Promise.all(projects.map(async (project) => {
    byPath.set(project.path, project.slug)
    // A project whose folder is gone matches nothing on disk anyway.
    const real = await realpath(project.path).catch(() => null)
    if (real) byPath.set(real, project.slug)
  }))
  return (path) => byPath.get(path) ?? null
}

async function isFolder(parent: string, entry: Dirent): Promise<boolean> {
  if (entry.isDirectory()) return true
  if (!entry.isSymbolicLink()) return false
  return stat(join(parent, entry.name)).then((info) => info.isDirectory(), () => false)
}

const missing = (error: unknown) => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException)?.code ?? "")

/**
 * One folder's subfolders, hidden ones left out, narrowed to names holding `match` when given. Throws a
 * sentence the dialog shows as it is.
 */
export async function listFolder(input: string | undefined, projects: KnownProject[], homeDir = homedir(), match?: string): Promise<FolderListing> {
  const home = await realHome(homeDir)
  const asked = expandFolder(input, home)
  const shown = readablePath(asked, home)
  let path: string
  try {
    path = await realpath(asked)
  } catch (error) {
    throw new Error(missing(error) ? `No folder at ${shown}` : `Frizz can't read ${shown}`)
  }
  const info = await stat(path).catch(() => null)
  if (!info) throw new Error(`No folder at ${shown}`)
  if (!info.isDirectory()) throw new Error(`That is a file, not a folder: ${shown}`)
  let entries: Dirent[]
  try {
    entries = await readdir(path, { withFileTypes: true })
  } catch {
    throw new Error(`Frizz can't read ${readablePath(path, home)}`)
  }
  const needle = match?.trim().toLowerCase()
  const candidates = entries.filter((entry) => !entry.name.startsWith(".") && !NEVER.has(entry.name) && (!needle || entry.name.toLowerCase().includes(needle)))
  const folders = (await Promise.all(candidates.map(async (entry) => ((await isFolder(path, entry)) ? entry.name : null))))
    .filter((name): name is string => name !== null)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }))
  const project = await projectAt(projects)
  const where = readablePath(path, home)
  const rows = await Promise.all(folders.slice(0, MAX_ROWS).map(async (name): Promise<FolderRow> => {
    const child = join(path, name)
    return { name, path: child, display: readablePath(child, home), where, repo: await isRepo(child), project: project(child) }
  }))
  const parent = dirname(path)
  return {
    path,
    display: where,
    parent: parent === path ? null : parent,
    parentDisplay: parent === path ? null : readablePath(parent, home),
    adds: addsFrom(path, home, project),
    rows,
    truncated: folders.length > MAX_ROWS,
  }
}

/**
 * What the footer's add registers, so its label names it. The folder itself, and one inside a manifest's folder
 * is asked about when added (router projectAdd). But a folder inside a Git work tree is never added on its
 * own (containingProject `whole`): its only answer is the checkout, so the footer names the checkout, as
 * "Add web" over an ask that can only add `repo` promised what it could not do. A folder that is a project
 * already is itself.
 */
function addsFrom(path: string, home: string, project: (path: string) => string | null): FolderListing["adds"] {
  const own = { path, name: path === home ? "~" : basename(path), project: project(path) }
  if (own.project) return own
  const inside = containingProject(path, home)
  return inside?.whole ? { path: inside.root, name: basename(inside.root), project: project(inside.root) } : own
}

// ---- Suggestions: the folders someone is likely here to add ----

/** Suggestions offered at most. The rest are a browse away. */
const MAX_SUGGESTIONS = 20
/** Sessions read per agent's history: the newest, which is what "recent" means. */
const HISTORY_SCAN = 60
const HEAD_BYTES = 64 * 1024

/** The first `"cwd":"…"` in a file's head: where that agent session ran. */
async function cwdIn(file: string): Promise<string | undefined> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(file, "r")
    const buffer = Buffer.allocUnsafe(HEAD_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0)
    const match = /"cwd":"((?:[^"\\]|\\.)*)"/u.exec(buffer.toString("utf8", 0, bytesRead))
    return match ? (JSON.parse(`"${match[1]}"`) as string) : undefined
  } catch {
    return undefined
  } finally {
    await handle?.close()
  }
}

const mtimeOf = (path: string) => stat(path).then((info) => info.mtimeMs, () => 0)
const entriesOf = (dir: string) => readdir(dir, { withFileTypes: true }).catch((): Dirent[] => [])

/**
 * Where Claude Code has run: one bucket per working directory under `<config>/projects`, each session's
 * file naming that directory as `cwd`. The bucket's name is the path with every non-alphanumeric replaced,
 * which cannot be read back, so the path comes from a session inside it. Any session will do: a bucket
 * holds one directory's.
 */
async function claudeHistory(home: string, env: NodeJS.ProcessEnv): Promise<{ path: string; at: number }[]> {
  const root = join(env.CLAUDE_CONFIG_DIR?.trim() || join(home, ".claude"), "projects")
  const buckets = await Promise.all((await entriesOf(root)).filter((entry) => entry.isDirectory()).map(async (entry) => ({ path: join(root, entry.name), at: await mtimeOf(join(root, entry.name)) })))
  const found = await Promise.all(buckets.sort((a, b) => b.at - a.at).slice(0, HISTORY_SCAN).map(async (bucket) => {
    const sessions = (await entriesOf(bucket.path)).filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl")).slice(0, 3)
    for (const session of sessions) {
      const cwd = await cwdIn(join(bucket.path, session.name))
      if (cwd) return { path: cwd, at: bucket.at }
    }
    return null
  }))
  return found.filter((item) => item !== null)
}

/**
 * Where Codex has run: `<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`, each opening on its
 * `cwd`. Every level sorts by name to newest first, so nothing is stat'ed until a file is chosen.
 */
async function codexHistory(home: string, env: NodeJS.ProcessEnv): Promise<{ path: string; at: number }[]> {
  const sessions = join(env.CODEX_HOME?.trim() || join(home, ".codex"), "sessions")
  const newestFirst = async (dir: string, files = false) =>
    (await entriesOf(dir))
      .filter((entry) => (files ? entry.isFile() && entry.name.endsWith(".jsonl") : entry.isDirectory() && /^\d+$/u.test(entry.name)))
      .map((entry) => entry.name)
      .sort()
      .reverse()
      .map((name) => join(dir, name))
  const files: string[] = []
  outer: for (const year of await newestFirst(sessions)) {
    for (const month of await newestFirst(year)) {
      for (const day of await newestFirst(month)) {
        files.push(...(await newestFirst(day, true)))
        if (files.length >= HISTORY_SCAN) break outer
      }
    }
  }
  const found = await Promise.all(files.slice(0, HISTORY_SCAN).map(async (file) => {
    const cwd = await cwdIn(file)
    return cwd ? { path: cwd, at: await mtimeOf(file) } : null
  }))
  return found.filter((item) => item !== null)
}

/** The repositories beside the projects already added: code tends to live together. */
async function besideProjects(projects: KnownProject[]): Promise<{ path: string; at: number }[]> {
  const parents = [...new Set(projects.filter((project) => !project.stale).map((project) => dirname(project.path)))].slice(0, 12)
  const found = await Promise.all(parents.map(async (parent) => {
    // Bounded before anything is stat'ed: a project can sit in a folder of thousands.
    const children = (await entriesOf(parent)).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).slice(0, 300)
    return Promise.all(children.map(async (entry) => {
      const child = join(parent, entry.name)
      return (await isRepo(child)) ? { path: child, at: await mtimeOf(join(child, ".git")) } : null
    }))
  }))
  return found.flat().filter((item) => item !== null)
}

/** The checkout a working directory sits in, or the directory itself when it is in none. */
async function repoRoot(dir: string, home: string): Promise<string> {
  for (let at = dir; ; at = dirname(at)) {
    if (await isRepo(at)) return at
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
export async function suggestFolders(projects: KnownProject[], homeDir = homedir(), env: NodeJS.ProcessEnv = process.env): Promise<FolderRow[]> {
  const home = await realHome(homeDir)
  const project = await projectAt(projects)
  const candidates = (await Promise.all([claudeHistory(home, env), codexHistory(home, env), besideProjects(projects)])).flat().sort((a, b) => b.at - a.at)
  // Each candidate's real path and the checkout it sits in, then the first of each, in order.
  const roots = await Promise.all(candidates.map(async (candidate) => {
    const real = await realpath(candidate.path).catch(() => null)
    if (!real || !(await stat(real).then((info) => info.isDirectory(), () => false))) return null
    return repoRoot(real, home)
  }))
  const seen = new Set<string>()
  const rows: FolderRow[] = []
  for (const path of roots) {
    if (path === null || seen.has(path)) continue
    seen.add(path)
    // Repositories only. An agent runs in plain folders too, mostly ones that hold projects (`~/code`),
    // and those are a browse away; on this Mac they were half the first twenty.
    if (unlikely(path, home) || project(path) || !(await isRepo(path))) continue
    rows.push({ name: basename(path), path, display: readablePath(path, home), where: readablePath(dirname(path), home), repo: true, project: null })
    if (rows.length === MAX_SUGGESTIONS) break
  }
  return rows
}
