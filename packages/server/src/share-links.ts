import { createHash, randomBytes } from "node:crypto"
import { closeSync, constants, createReadStream, fstatSync, lstatSync, openSync, readFileSync, realpathSync, statSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { basename, dirname, isAbsolute, join } from "node:path"
import { HTML_FILE_EXT, PDF_FILE_EXT } from "@frizz/shared"
import { writePrivateAtomic } from "./access-codes.ts"
import { CALLER_HEADER, recordAudit, requestOriginFrom, withRequestOrigin, type AuditLog } from "./audit.ts"
import { etagMatches } from "./compression.ts"
import { HTML_PAGE_CSP, localFileEtag, localFileHeaders, type ServedLocalFile } from "./local-file.ts"
import { DOCUMENT_ISOLATION_HEADERS } from "./local-origin.ts"
import { normalizeLocalPath } from "./local-path.ts"
import { remoteReadablePath } from "./remote-reads.ts"
import { LAUNCHER_SHARES_ENV, SHARE_ROUTE } from "./share-route.ts"
import { shareGonePage } from "./supervisor-pages.ts"

// ── SHARE LINKS: ONE LOCAL FILE, FOR ANYONE HOLDING THE LINK, UNTIL IT EXPIRES ───────────────────────
// `frizzctl share <path> --for 24h` asks the server (router.ts shareFile) for a link like
// `https://<name>.frizz.sh/s/<token>`, and anyone who opens it gets that one file with no sign-in: a
// worker's HTML prototype for someone who has no Frizz. The launcher lets `/s/<token>` past its session
// gate to this server (share-route.ts), so it is the one route a visitor with no cookie can reach.
//
//   · THE SERVER KEEPS ALL OF IT. The links, the rule for what may be shared, and the serving live here, so
//     they ship with `frizz-server` and change with an ordinary update. The launcher, which ships with the
//     `frizz` shell, knows only which path is a share link. A launcher older than share links sets no
//     LAUNCHER_SHARES_ENV, and this server then mints nothing, since a visitor could never reach it.
//   · THE TOKEN IS THE WHOLE CREDENTIAL. 32 random bytes; the file on disk keeps only its SHA-256, so a
//     copy of `shares.json` opens nothing. A link is never printed twice: lose it and mint another.
//   · ONE FILE, BY ITS REAL PATH. The record names the file as it really was when minted. A link to a file
//     that is gone, or whose path now leads somewhere else (a symlink swapped in), answers the same 404 as a
//     token nobody minted, so the route says nothing about what exists.
//   · NOTHING A REMOTE READER COULD NOT READ. What a link may publish is exactly what a read-and-answer
//     session may read (remote-reads.ts remoteReadablePath): a file in a registered project or a thread's
//     scratch, never below a dot-folder but a project's `.frizz/threads/` and `.frizz/worktrees/`, never
//     with a key-like name. One rule for what leaves this machine, so the public one can never be the wider
//     of the two: a first draft allowed anything under the home folder, which let `~/Library` through
//     (browser cookie stores, saved logins, app databases). Checked when the link is minted and on every open.
//   · ALWAYS EXPIRES. At most 30 days, the same bound as a signed-in device (access-codes.ts). Revoking
//     deletes the record; an expired one is dropped at the next write.
//   · MINTED ONLY ON THE MACHINE. Minting, listing and revoking are RPCs no remote session may call
//     (remote-gate.ts), like minting a sign-in link: a session through the relay must not be able to
//     publish files from this disk.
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

export const MAX_SHARE_TTL_MS = 30 * 24 * 60 * 60_000
export const DEFAULT_SHARE_TTL_MS = 24 * 60 * 60_000
const TOKEN_BYTES = 32

export interface ShareRecord {
  id: string
  /** SHA-256 of the token, hex. The token itself is never stored. */
  tokenHash: string
  /** The file's real path when the link was minted. */
  path: string
  createdAt: number
  expiresAt: number
}

/** What `frizzctl share list` lists: everything but the hash. */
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

/**
 * The links `load` reads, changed through `save`, which is handed the whole next list and throws if it
 * could not keep it. Every call loads afresh, so two readers of one file never disagree.
 */
function shareDirectory(load: () => ShareRecord[], save: (records: readonly ShareRecord[]) => void, now: () => number): ShareDirectory {
  const live = () => load().filter((r) => r.expiresAt > now())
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
      save([...live(), record])
      return { ...view(record), token }
    },
    resolve(token) {
      if (!SHARE_ROUTE.test(`/s/${token}`)) return undefined
      const hash = hashToken(token)
      return live().find((r) => r.tokenHash === hash)
    },
    list: () => live().map(view),
    revoke(id) {
      const records = live()
      if (!records.some((r) => r.id === id)) return false
      save(records.filter((r) => r.id !== id))
      return true
    },
  }
}

/** Links held in memory, for tests. `save` runs before a change is applied, and may throw to refuse it. */
export function memoryShareDirectory(initial: readonly ShareRecord[] = [], now: () => number = Date.now, save?: (records: readonly ShareRecord[]) => void): ShareDirectory {
  let records = [...initial]
  return shareDirectory(() => records, (next) => {
    save?.(next)
    records = [...next]
  }, now)
}

/**
 * `<data>/shares.json`, beside `server.lock`: one list for the whole machine, whichever project a request
 * was routed to, derived from a state dir the way serverAddressPathForStateDir is.
 */
export function sharesPathForStateDir(stateDir: string): string {
  return join(dirname(dirname(stateDir)), "shares.json")
}

/**
 * The links kept in `path` at 0600, read afresh on every call, so every project's router, and the server an
 * update starts beside this one, see one list.
 */
export function fileShareDirectory(path: string, now: () => number = Date.now): ShareDirectory {
  const load = (): ShareRecord[] => {
    let text: string
    try {
      text = readFileSync(path, "utf8")
    } catch (error) {
      // Missing until the first link. Any other failure is thrown, never read as "no links": a mint would
      // then save the new link alone and end every other one, and a revoke would miss a live link.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
      throw error
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = undefined
    }
    // A hand-edited or truncated file means no links, which fails closed: every link 404s.
    if (!Array.isArray(parsed)) return []
    return parsed.filter((r): r is ShareRecord =>
      !!r && typeof r.id === "string" && typeof r.tokenHash === "string" && typeof r.path === "string"
      && typeof r.createdAt === "number" && typeof r.expiresAt === "number")
  }
  // Unlike sessions.json, a failed write is an error the caller sees: a revocation that never reached the
  // disk would bring the link back at the next start, while the person who revoked it was told it was gone.
  return shareDirectory(load, (next) => writePrivateAtomic(path, JSON.stringify(next)), now)
}

/** RFC 1123, at least two labels: the shell's own test of a `cloud.json` hostname (src/cloud.ts isValidHostname). */
function validHostname(host: string): boolean {
  if (!host || host.length > 253 || !host.includes(".")) return false
  return host.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
}

/**
 * The board's public address, `https://<hostname>`, from the `cloud.json` beside `server.lock`, or
 * undefined when it has none. The launcher writes that file before it serves the name and deletes it when
 * remote access is turned off (src/remote-controller.ts), and the address it serves is always
 * `https://<hostname>`. Read here rather than asked of the launcher, so a server needs nothing new from a
 * shell to know it.
 */
export function boardPublicOrigin(stateDir: string): string | undefined {
  try {
    const config = JSON.parse(readFileSync(join(dirname(dirname(stateDir)), "cloud.json"), "utf8")) as Record<string, unknown> | null
    if (!config || typeof config.hostname !== "string" || !validHostname(config.hostname)) return undefined
    // The shell's reading (src/cloud.ts parseCloudConfig): a name with nothing serving it is no setup.
    const served = (typeof config.claim === "string" && config.claim !== "")
      || (typeof config.tunnel === "string" && config.tunnel !== "")
      || config.serve === "external"
    return served ? `https://${config.hostname.toLowerCase()}` : undefined
  } catch {
    return undefined
  }
}

/** Whether the launcher in front of this server passes `/s/<token>` through to it (share-route.ts). */
export function launcherForwardsShares(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[LAUNCHER_SHARES_ENV] === "1"
}

function realOrNull(path: string): string | null {
  try {
    return (realpathSync.native ?? realpathSync)(path)
  } catch {
    return null
  }
}

const REFUSED = "only a file in a project or a thread's scratch folder can be shared, never one in a hidden folder or with a key or credential name"

/**
 * The real path of a file that may be shared, or why not. `projectDirs` are the board's registered
 * projects (remote-reads.ts remoteProjectDirs). The reason is for the person at the machine minting the
 * link; a visitor only ever sees the 404.
 */
export function shareablePath(rawPath: string, projectDirs: readonly string[]): { path: string } | { error: string } {
  // Not trimmed: `report` and `report ` are two files, and the one asked for is the one shared.
  const asked = normalizeLocalPath(rawPath)
  if (!isAbsolute(asked)) return { error: "give the file's absolute path" }
  const real = realOrNull(asked)
  if (!real) return { error: `no file at ${asked}` }
  let isFile = false
  try { isFile = statSync(real).isFile() } catch {}
  if (!isFile) return { error: `${asked} is not a file` }
  return remoteReadablePath(asked, projectDirs) === real ? { path: real } : { error: REFUSED }
}

/**
 * The file a live record still opens, OPENED, or undefined when it is gone or now leads somewhere else.
 * The descriptor is what gets served, and it is checked to be the very file the path check passed, so a
 * file swapped in between the check and the open is never sent. The caller owns `fd` and must close it.
 *
 * The open refuses a symlink where the file was (O_NOFOLLOW), and the descriptor is compared with the
 * path's own entry (lstat), never with where a symlink leads: compared with `stat`, a path swapped to a
 * symlink at the open and back before the re-check served the key it pointed at, 3 times in 400 tries.
 * It does not wait on a FIFO swapped in at the open (O_NONBLOCK), which would hold the server for every
 * project; the `isFile` check then refuses it. A FOLDER above the file swapped to a symlink and back can
 * still slip past, about once in 20,000 opens, and only for a process that can write in the project, which
 * could as well copy any file it reads there and share the copy.
 */
export function openShare(record: ShareRecord, projectDirs: readonly string[]): { file: ServedLocalFile; fd: number } | undefined {
  const checked = shareablePath(record.path, projectDirs)
  if (!("path" in checked) || checked.path !== record.path) return undefined
  let fd: number
  try {
    fd = openSync(checked.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  } catch {
    return undefined
  }
  try {
    const opened = fstatSync(fd, { bigint: true })
    const now = lstatSync(checked.path, { bigint: true })
    const again = shareablePath(record.path, projectDirs)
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

/**
 * `GET`/`HEAD /s/<token>`: the shared file as it is now, or one 404 for every way a link can open nothing.
 * No session is asked for; the token is the credential. Only a `GET` that sends the file is audited.
 */
export function serveShare(
  req: IncomingMessage,
  res: ServerResponse,
  token: string,
  options: { shares: ShareDirectory; projectDirs: () => readonly string[]; audit: AuditLog | undefined },
): void {
  let record: ShareRecord | undefined
  let opened
  try {
    record = options.shares.resolve(token)
    opened = record && openShare(record, options.projectDirs())
  } catch {
    opened = undefined
  }
  if (!record || !opened) {
    res.writeHead(404, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex", ...DOCUMENT_ISOLATION_HEADERS })
    res.end(req.method === "HEAD" ? undefined : shareGonePage())
    return
  }
  const { file, fd } = opened
  const share = record.id
  const headers = shareHeaders(file)
  if (etagMatches(firstHeader(req.headers["if-none-match"]), file.etag)) {
    closeSync(fd)
    const { "content-length": _length, ...unchanged } = headers
    res.writeHead(304, unchanged)
    res.end()
    return
  }
  if (req.method === "GET") {
    const origin = requestOriginFrom({
      caller: firstHeader(req.headers[CALLER_HEADER]),
      userAgent: firstHeader(req.headers["user-agent"]),
      socketRemote: req.socket.remoteAddress,
    })
    withRequestOrigin(origin, () => recordAudit(options.audit, () => ({
      action: "shareOpen",
      outcome: "ok",
      project: { id: null, dir: null },
      detail: { share },
    })))
  }
  res.writeHead(200, headers)
  if (req.method === "HEAD" || file.size === 0) {
    closeSync(fd)
    res.end()
    return
  }
  // From the descriptor openShare checked, never the path again, and bounded at the size the headers
  // promised, so a file still being written cannot overrun its length. One cut short while it streams
  // drops the connection, so the visitor's browser fails at once rather than waiting on bytes that will
  // never come. The stream closes the descriptor.
  const body = createReadStream("", { fd, start: 0, end: file.size - 1 })
  body.pipe(res, { end: false })
  body.once("end", () => body.bytesRead < file.size ? res.destroy() : res.end())
  body.once("error", () => res.destroy())
  res.once("close", () => body.destroy())
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}
