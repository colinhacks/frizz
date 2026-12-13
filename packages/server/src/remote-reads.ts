import { realpathSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { frizzRoots, launchHostDir } from "./frizz-paths.ts"
import { isUnderRoot, removedWorktreeCounterpart } from "./local-file.ts"
import { normalizeLocalPath } from "./local-path.ts"
import { listProjects } from "./project-registry.ts"
import { homeProjectFrizzDir, isHomeDirectory } from "./project-root.ts"

const nativeRealpath = (path: string): string => (realpathSync.native ?? realpathSync)(path)

// ── WHAT A READ-AND-ANSWER SESSION MAY READ OFF THE DISK ────────────────────────────────────────────
// A file route is a session's whole way to `~/.ssh`: the readers' roots include all of home, on the reasoning
// that anyone holding a session could dispatch a worker anyway. A session with full control can, and reads what
// a local tab reads. One the owner limited to read and answer cannot, so this is its boundary, and it is
// narrower than the local one on purpose:
//
//   · registered project directories, which covers each thread's scratch under `.frizz/threads/` —
//     except the home directory, whose threads' scratch is read through the state root instead;
//   · the state root's attachment folders and the host and home folders' thread scratch, and nothing
//     else under any state root (`session-key`,
//     `identity.key`, `identity-pq.key` and `sessions.json` live there);
//   · below any of those, no dot-segment but `.frizz`, and no name that looks like a key.
//
// Judged on the path as asked AND where it really leads, so neither a symlink inside a project pointing
// out of it, nor a symlink named `.env`, gets through. The machine's own tab keeps the readers' roots.

const SECRET_NAME = new RegExp(
  "^(?:" + [
    "id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?",
    "(?:.*[._-])?(?:credentials?|secrets?|tokens?|priv(?:ate)?[_-]?key|kubeconfig|firebase-adminsdk|service-account|htpasswd|netrc|npmrc|pgpass|pypirc)(?:[._-].*)?",
    "session-key",
    "sessions\\.json",
    "shares\\.json",
    "identity\\.key",
    "auth\\.json",
    "server\\.lock",
    "frizz\\.db(?:-wal|-shm)?",
    "cloud\\.json",
    "github-token",
    "registry\\.json",
    "audit\\.jsonl",
    "project-launch\\.owner",
    "fresh-claims\\.json",
    "tunnel-token",
    ".*\\.(?:pem|key|p8|p12|pfx|keystore|jks|jceks|bks|ppk|kdbx|tfstate|tfstate\\.backup|tfvars|tfvars\\.json|asc|gpg|token|ovpn|der|pkcs8|pkcs12|kubeconfig|env|env\\.[^.]+)",
  ].join("|") + ")$",
  "i",
)

export function refusedSegment(segment: string): boolean {
  if (segment === "") return false
  return segment.startsWith(".") || SECRET_NAME.test(segment)
}

function refusedBelow(root: string, path: string): boolean {
  const segments = relative(root, path).split(sep)
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!
    // `.frizz` is only carved out at a project root's `threads/` or `worktrees/` subdirectories.
    if (i === 0 && segment === ".frizz" && (segments[1] === "threads" || segments[1] === "worktrees")) {
      continue
    }
    if (refusedSegment(segment)) return true
  }
  return false
}

function realOrNull(path: string): string | null {
  try {
    return nativeRealpath(path)
  } catch {
    return null
  }
}

/** Where a state root's readable parts are: each project's attachments, and the host folder's thread scratch. */
function readableUnderStateRoots(real: string): string | undefined {
  const data = realOrNull(frizzRoots().data)
  if (!data) return undefined
  const projects = join(data, "projects")
  if (isUnderRoot(real, projects)) {
    const [id, kept] = relative(projects, real).split(sep)
    return id && kept === "attachments" ? join(projects, id, "attachments") : undefined
  }
  for (const threads of [join(launchHostDir(), ".frizz", "threads"), join(homeProjectFrizzDir(), "threads")]) {
    const scratch = realOrNull(threads)
    if (scratch && isUnderRoot(real, scratch)) return scratch
  }
  return undefined
}

/**
 * The directories a board's remote readers may reach: every registered project, and the one it serves.
 *
 * NEVER THE HOME PROJECT'S — nor any ancestor of `$HOME` or Frizz's state roots (`/` or `/Users` or
 * `~/Library`). Their subtrees hold documents, downloads, and Frizz's own state files, which a
 * read-and-answer session was never meant to reach.
 */
export function remoteProjectDirs(current: string): string[] {
  const home = realOrNull(homedir()) ?? resolve(homedir())
  const roots = frizzRoots()
  const protectedDirs = [home, roots.data, roots.state, roots.cache].map((d) => realOrNull(d) ?? resolve(d))
  return [current, ...listProjects().map((project) => project.path)].filter((dir) => {
    if (isHomeDirectory(dir)) return false
    const realDir = realOrNull(dir)
    if (!realDir) return false
    return !protectedDirs.some((p) => isUnderRoot(p, realDir))
  })
}

const CASE_INSENSITIVE_FS = process.platform === "darwin" || process.platform === "win32"

function samePrefixPath(candidate: string, base: string): boolean {
  if (!CASE_INSENSITIVE_FS) return isUnderRoot(candidate, base, false)
  const a = candidate.toLowerCase()
  const b = base.toLowerCase()
  return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep)
}

/**
 * The real path of a file a remote caller may read, or null. `projectDirs` are the registered project
 * directories. One null for every refusal, so the answer says nothing about what exists.
 */
export function remoteReadablePath(rawPath: string, projectDirs: readonly string[]): string | null {
  const raw = normalizeLocalPath(rawPath)
  if (!isAbsolute(raw)) return null
  // A removed worktree's file reads at its checkout copy, as on the machine's own tab (local-file.ts
  // removedWorktreeCounterpart). Both the path as asked and the one it maps to must pass below.
  const target = realOrNull(raw) ? raw : removedWorktreeCounterpart(raw)
  const real = target && realOrNull(target)
  if (!target || !real) return null
  const roots = frizzRoots()
  const underStateRoot = [roots.data, roots.state, roots.cache].some((root) => isUnderRoot(real, root))
  const root = underStateRoot ? readableUnderStateRoots(real) : projectDirs.find((dir) => isUnderRoot(real, dir))
  if (!root) return null
  const realRoot = realOrNull(root)
  if (!realRoot || refusedBelow(realRoot, real)) return null
  // The path as asked: a symlink's own name counts, whatever it points at. On case-insensitive filesystems
  // (macOS/Windows), compare prefixes case-insensitively so differing casing cannot skip this check.
  for (const asked of new Set([resolve(raw), resolve(target)])) {
    for (const base of [root, realRoot]) {
      if (samePrefixPath(asked, base) && refusedBelow(base, asked)) return null
    }
  }
  // A mapped path is judged under every project it was asked in, not only the one holding its copy: with
  // nested projects the copy can sit in a child the asked path never passed through.
  if (target !== raw) {
    const asked = resolve(raw)
    for (const dir of projectDirs) {
      for (const base of new Set([dir, realOrNull(dir) ?? dir])) {
        if (samePrefixPath(asked, base) && refusedBelow(base, asked)) return null
      }
    }
  }
  return real
}
