import { createHash, randomBytes } from "node:crypto"
import { closeSync, fstatSync, openSync, readFileSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path"
import { HTML_FILE_EXT, PDF_FILE_EXT } from "@frizz/shared/local-file-kind"
import { writePrivateAtomic } from "./access-codes.ts"
import { frizzRoots } from "./frizz-paths.ts"
import { HTML_PAGE_CSP, isUnderRoot, localFileEtag, localFileHeaders, type ServedLocalFile } from "./local-file.ts"
import { normalizeLocalPath } from "./local-path.ts"
import { refusedSegment } from "./remote-reads.ts"

// ── SHARE LINKS: ONE LOCAL FILE, FOR ANYONE HOLDING THE LINK, UNTIL IT EXPIRES ───────────────────────
// `frizzctl share <path> --for 24h` asks the launcher on loopback for a link like
// `https://<name>.frizz.sh/s/<token>`, and anyone who opens it gets that one file with no sign-in: a
// worker's HTML prototype for someone who has no Frizz. The launcher answers `/s/<token>` before its
// session gate (restart-supervisor.ts), so this is the one route a visitor with no cookie can reach.
//
//   · THE TOKEN IS THE WHOLE CREDENTIAL. 32 random bytes; the file on disk keeps only its SHA-256, so a
//     copy of `shares.json` opens nothing. A link is never printed twice: lose it and mint another.
//   · ONE FILE, BY ITS REAL PATH. The record names the file as it really was when minted. A link to a file
//     that is gone, or whose path now leads somewhere else (a symlink swapped in), answers the same 404 as a
//     token nobody minted, so the route says nothing about what exists.
//   · NEVER A SECRET-LOOKING FILE. Only files under the home folder, never under Frizz's own state, and
//     never below a dot-folder or with a key-like name (remote-reads.ts), with one carve-out: a project's
//     `.frizz/threads/` and `.frizz/worktrees/`, where workers write their prototypes. Checked when the link
//     is minted and again on every open.
//   · ALWAYS EXPIRES. At most 30 days, the same bound as a signed-in device (access-codes.ts). Revoking
//     deletes the record; an expired one is dropped at the next write.
//   · MINTED ONLY ON THE MACHINE. The control path is machine-only, like minting a sign-in link: a session
//     through the relay must not be able to publish files from this disk.
//
// What a link shows is the file as it is NOW, so a worker that rewrites the page updates it for everyone
// holding the link. The HTML is served under the board's own `/local-file` sandbox, made stricter: see
// SHARE_PAGE_CSP.

/**
 * The board's sandbox for a local HTML page (local-file.ts HTML_PAGE_CSP), less its `https:` allowance.
 * On the board that allowance lets a mockup pull a font or a library from a CDN, and the page can reach
 * nothing of the board's. A shared page is different: a script it loaded from anywhere would run inside
 * it and could read the page and its own address, which IS the link. So a shared page loads nothing from
 * the network at all, only what it carries inline (`data:`, `blob:`, inline script and style), which is
 * how workers write prototypes anyway. Navigation is left as the board's policy has it: a link or a
 * popup the page opens still goes where it points.
 */
export const SHARE_PAGE_CSP = HTML_PAGE_CSP.split("; ")
  .map((directive) => directive.startsWith("default-src ") ? directive.split(" ").filter((source) => source !== "https:").join(" ") : directive)
  .join("; ")

export const SHARE_ROUTE = /^\/s\/([A-Za-z0-9_-]{43})$/
export const MAX_SHARE_TTL_MS = 30 * 24 * 60 * 60_000
export const DEFAULT_SHARE_TTL_MS = 24 * 60 * 60_000
const TOKEN_BYTES = 32
const SHARE_DIRECTORY_FILE = "shares.json"

export interface ShareRecord {
  id: string
  /** SHA-256 of the token, hex. The token itself is never stored. */
  tokenHash: string
  /** The file's real path when the link was minted. */
  path: string
  createdAt: number
  expiresAt: number
}

/** What `frizzctl shares` lists: everything but the hash. */
export type ShareView = Omit<ShareRecord, "tokenHash">

export interface MintedShare extends ShareView {
  token: string
}

export interface ShareDirectory {
  /** Throws when the link could not be saved: a link that would die at the next restart is not printed. */
  mint(path: string, ttlMs: number): MintedShare
  /** The live record a token opens, or undefined: unknown, expired and revoked all look the same. */
  resolve(token: string): ShareRecord | undefined
  list(): ShareView[]
  /** Throws when the revocation could not be saved, so a link is never reported dead while a restart would revive it. */
  revoke(id: string): boolean
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex")
}

const view = ({ tokenHash: _hash, ...rest }: ShareRecord): ShareView => rest

/** `save` is handed the whole next list and throws if it could not keep it; the change is applied only after. */
export function memoryShareDirectory(initial: readonly ShareRecord[] = [], now: () => number = Date.now, save?: (records: readonly ShareRecord[]) => void): ShareDirectory {
  let records = [...initial]
  const live = () => records.filter((r) => r.expiresAt > now())
  const commit = (next: ShareRecord[]) => {
    save?.(next)
    records = next
  }
  return {
    mint(path, ttlMs) {
      if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new RangeError("a share link needs a duration")
      if (ttlMs > MAX_SHARE_TTL_MS) throw new RangeError("a share link lasts at most 30 days")
      const token = randomBytes(TOKEN_BYTES).toString("base64url")
      const createdAt = now()
      const record: ShareRecord = {
        id: `shr_${randomBytes(6).toString("hex")}`,
        tokenHash: hashToken(token),
        path,
        createdAt,
        expiresAt: createdAt + ttlMs,
      }
      commit([...live(), record])
      return { ...view(record), token }
    },
    resolve(token) {
      if (!SHARE_ROUTE.test(`/s/${token}`)) return undefined
      const hash = hashToken(token)
      return live().find((r) => r.tokenHash === hash)
    },
    list: () => live().map(view),
    revoke(id) {
      if (!records.some((r) => r.id === id)) return false
      commit(live().filter((r) => r.id !== id))
      return true
    },
  }
}

/** `shares.json` at 0600 beside the launcher's `sessions.json`, so links survive a restart. */
export function fileShareDirectory(stateDir: string, now: () => number = Date.now): ShareDirectory {
  const path = join(stateDir, SHARE_DIRECTORY_FILE)
  let records: ShareRecord[] = []
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown
    // A hand-edited or truncated file means no links, which fails closed: every link 404s.
    if (Array.isArray(parsed)) {
      records = parsed.filter((r): r is ShareRecord =>
        !!r && typeof r.id === "string" && typeof r.tokenHash === "string" && typeof r.path === "string"
        && typeof r.createdAt === "number" && typeof r.expiresAt === "number")
    }
  } catch {
    // Missing on first run.
  }
  // Unlike sessions.json, a failed write is an error the caller sees: a revocation that never reached the
  // disk would bring the link back at the next start, while the person who revoked it was told it was gone.
  return memoryShareDirectory(records, now, (next) => writePrivateAtomic(path, JSON.stringify(next)))
}

function realOrNull(path: string): string | null {
  try {
    return (realpathSync.native ?? realpathSync)(path)
  } catch {
    return null
  }
}

/** Is any segment of `path` below `root` a dot-folder or key-like name, but for `.frizz/threads|worktrees`? */
function refusedUnder(root: string, path: string): boolean {
  const segments = relative(root, path).split(sep)
  return segments.some((segment, i) =>
    segment === ".frizz" && (segments[i + 1] === "threads" || segments[i + 1] === "worktrees") ? false : refusedSegment(segment))
}

/**
 * The real path of a file that may be shared, or why not. The reason is for the person at the machine
 * minting the link; a visitor only ever sees the 404.
 */
export function shareablePath(rawPath: string, home = homedir()): { path: string } | { error: string } {
  // Not trimmed: `report` and `report ` are two files, and the one asked for is the one shared.
  const asked = normalizeLocalPath(rawPath)
  if (!isAbsolute(asked)) return { error: "give the file's absolute path" }
  const real = realOrNull(asked)
  if (!real) return { error: `no file at ${asked}` }
  let isFile = false
  try { isFile = statSync(real).isFile() } catch {}
  if (!isFile) return { error: `${asked} is not a file` }
  const realHome = realOrNull(home) ?? resolve(home)
  if (!isUnderRoot(real, realHome)) return { error: "only files under the home folder can be shared" }
  const roots = frizzRoots()
  if ([roots.data, roots.state, roots.cache].some((root) => isUnderRoot(real, root))) {
    return { error: "Frizz's own state cannot be shared" }
  }
  // Judged on the path as asked AND where it leads, so a symlink named `.env` is refused as well as one
  // that points into `~/.ssh`.
  for (const [base, path] of [[realHome, real], [resolve(home), resolve(asked)]] as const) {
    if (isUnderRoot(path, base, false) && refusedUnder(base, path)) {
      return { error: "files in hidden folders, and key or credential files, cannot be shared" }
    }
  }
  return { path: real }
}

/**
 * The file a live record still opens, OPENED, or undefined when it is gone or now leads somewhere else.
 * The descriptor is what gets served, and it is checked to be the very file the path check passed, so a
 * file swapped in between the check and the open is never sent. The caller owns `fd` and must close it.
 */
export function openShare(record: ShareRecord, home = homedir()): { file: ServedLocalFile; fd: number } | undefined {
  const checked = shareablePath(record.path, home)
  if (!("path" in checked) || checked.path !== record.path) return undefined
  const fd = openSync(checked.path, "r")
  try {
    const opened = fstatSync(fd, { bigint: true })
    const now = statSync(checked.path, { bigint: true })
    const again = shareablePath(record.path, home)
    if (!opened.isFile() || opened.dev !== now.dev || opened.ino !== now.ino || !("path" in again) || again.path !== record.path) {
      closeSync(fd)
      return undefined
    }
    return {
      fd,
      file: {
        path: checked.path,
        size: Number(opened.size),
        name: basename(checked.path),
        etag: localFileEtag(opened),
        pdf: PDF_FILE_EXT.test(checked.path),
        html: HTML_FILE_EXT.test(checked.path),
      },
    }
  } catch (error) {
    closeSync(fd)
    throw error
  }
}

/** The answer's headers: the board's for a local file, with the stricter sandbox, and no Referer or index. */
export function shareHeaders(file: ServedLocalFile): Record<string, string> {
  return {
    ...localFileHeaders(file),
    ...(file.html ? { "content-security-policy": SHARE_PAGE_CSP } : {}),
    "referrer-policy": "no-referrer",
    "x-robots-tag": "noindex",
  }
}
