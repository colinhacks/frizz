import { spawn, type SpawnOptions } from "node:child_process"
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path"
import { HTML_FILE_EXT, MARKDOWN_FILE_EXT, PDF_FILE_EXT, type LocalFileOpener } from "@frizz/shared"
import { normalizeLocalPath } from "./local-path.ts"
import { listLocalFileApps, type LocalFileApps, type RunAppScript } from "./local-file-apps.ts"
import { pageEtag, pageLength } from "./page-sandbox.ts"

// `revealed`: the file was shown in the file manager and NOT opened, because the system opener would
// have run it (`runsWhenOpened`). Still `opened`, so a dashboard loaded before this field existed reads
// the answer it has always read.
export type LocalFileOpenResult = { action: "opened"; path: string; revealed?: true } | { action: "copy"; path: string }

/** The slice of a ChildProcess the opener needs: the two events that settle a spawn, and unref. */
export interface SpawnedOpener {
  unref(): void
  once(event: "spawn", listener: () => void): unknown
  once(event: "error", listener: (error: Error) => void): unknown
}

export type LocalFileSpawn = (command: string, args: readonly string[], options: SpawnOptions) => SpawnedOpener

/**
 * Is `path` this root, or below it? `real` says `path` is already canonical and the root should be too.
 * With it off, nothing is resolved: the question is about the path as written.
 */
export function isUnderRoot(path: string, root: string, real = true): boolean {
  if (!real) return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)
  return isUnder(path, root)
}

function nativeRealpath(path: string): string {
  return (realpathSync.native ?? realpathSync)(path)
}

function isUnder(real: string, root: string): boolean {
  let rootReal: string
  try { rootReal = nativeRealpath(root) } catch { return false }
  if (process.platform !== "win32") {
    return real === rootReal || real.startsWith(rootReal.endsWith(sep) ? rootReal : rootReal + sep)
  }
  // Windows realpath can retain the caller's casing. Compare directory identities instead:
  // folding names would also admit distinct siblings in a case-sensitive NTFS directory.
  try {
    const trusted = statSync(rootReal, { bigint: true })
    if (!trusted.isDirectory() || trusted.ino === 0n) return false
    for (let ancestor = real; ;) {
      const actual = statSync(ancestor, { bigint: true })
      if (actual.dev === trusted.dev && actual.ino === trusted.ino) return true
      const parent = dirname(ancestor)
      if (parent === ancestor) return false
      ancestor = parent
    }
  } catch { return false }
}

/**
 * Where a local file may be: a directory it sits under, or a check that admits a canonical path no
 * directory holds. Tried in order, so a check that reads the disk goes after the directories.
 */
export type LocalFileRoot = string | ((real: string) => boolean)

// A worker edits in a worktree inside the project (`.frizz/worktrees/<slug>/`, or the harness's
// `.claude/worktrees/<slug>/`), lands the branch and removes the checkout, so every file its transcript
// names is gone while the same file sits at the same path in the project checkout. Only a worktree whose
// directory no longer exists maps there: a file deleted inside a live worktree stays not found. The
// mapped path goes through the same realpath and root gate as any other.
const WORKTREE_PATH = /^(.+?)[\\/](\.(?:frizz|claude)[\\/]worktrees[\\/][^\\/]+)[\\/](.+)$/

export function removedWorktreeCounterpart(path: string): string | null {
  const match = WORKTREE_PATH.exec(path)
  if (!match) return null
  const [, checkout, worktree, rest] = match
  if (existsSync(join(checkout, worktree))) return null
  return join(checkout, rest)
}

// Canonicalize before containment so a symlink below a trusted root cannot smuggle a path outside.
// Files only; readers, watchers and openers share the caller's trusted roots.
// The image proxy has its own, deliberately path-unconfined resolver.
export function resolveLocalFile(rawPath: string, roots: readonly LocalFileRoot[]): string {
  rawPath = normalizeLocalPath(rawPath)
  if (!isAbsolute(rawPath)) throw new Error("Local path must be absolute")
  let real: string
  try { real = nativeRealpath(rawPath) } catch {
    const landed = removedWorktreeCounterpart(rawPath)
    if (!landed) throw new Error("Local file was not found")
    try { real = nativeRealpath(landed) } catch { throw new Error("Local file was not found") }
  }
  if (!roots.some((root) => typeof root === "string" ? isUnder(real, root) : root(real))) throw new Error("Local file is outside Frizz's trusted roots")
  try {
    if (!statSync(real).isFile()) throw new Error("Local path is not a regular file")
  } catch (error) {
    if (error instanceof Error && error.message === "Local path is not a regular file") throw error
    throw new Error("Local file was not found")
  }
  return real
}

// Resolve a human-written path REFERENCE (as it might appear in inline code) to a canonical openable
// file under `roots`, or null when it doesn't resolve to a real file there. Absolute paths are taken
// as-is; a leading `~`/`~/` expands to the home dir; anything else is resolved relative to the project
// dir (so a repo-relative `packages/web/App.tsx` works). A trailing `:line[:col]` (editor cursor
// suffix) is dropped. Returns null rather than throwing so a batch resolver can score many candidates
// cheaply; the same realpath + containment + is-file gate as resolveLocalFile keeps it confined.
export function resolveOpenableFile(
  raw: string,
  projectDir: string,
  roots: readonly LocalFileRoot[],
  home: string = homedir(),
): string | null {
  const trimmed = raw.trim().replace(/:\d+(?::\d+)?$/, "")
  if (!trimmed) return null
  const abs = trimmed === "~" ? home
    // Either separator after the tilde: a Windows worker writes `~\.claude\CLAUDE.md` (2026-09-11).
    : /^~[\/\\]/.test(trimmed) ? join(home, trimmed.slice(2))
      : isAbsolute(trimmed) ? trimmed
        : resolve(projectDir, trimmed)
  try {
    return resolveLocalFile(abs, roots)
  } catch {
    return null
  }
}

// A local Markdown file is the ONE local-file kind Frizz renders itself instead of handing to the
// desktop opener, so its bytes are the only ones this gate lets into the page. Both the requested path
// and its canonical real path must carry the extension: a normal `.md` symlink (a skill file linked out
// of `.agents/`) still reads, while a symlink whose target is some other file cannot ride a `.md` href
// into the reader. The extension rules, this one included, live in @frizz/shared (local-file-kind.ts),
// the copy the web's link routing reads too.
export { HTML_FILE_EXT, MARKDOWN_FILE_EXT, PDF_FILE_EXT }

// Ceiling on one click's read. A rendered document is prose a person is about to read, not a data
// channel — past a megabyte the renderer is the wrong tool and the browser pays for the whole string.
// Over the cap the reader still opens, truncated at a line boundary, and says so.
export const MARKDOWN_READ_LIMIT = 1024 * 1024

export type LocalMarkdownRead = { path: string; markdown: string; truncated: boolean }

/**
 * `binary` is the reader's answer to "can Frizz show this as text?", given as DATA rather than thrown:
 * the web routes every file click on it (lib/local-file-links.ts), and a binary file goes to the
 * system opener instead of opening a reader that can only say it cannot read it (maintainer
 * 2026-10-13, of a PDF). A binary read carries no
 * text. `modifiedAt` is the file's mtime in ms, the revision the PDF view reloads on.
 */
export type LocalTextRead = { path: string; text: string; truncated: boolean; binary: boolean; modifiedAt: number }

// A PDF is the one BINARY document Frizz shows itself — in the browser's own PDF viewer, fed by the
// `/local-file` route (resolveServedLocalFile) — so the text reader never sends one's bytes as source,
// even a PDF whose first 8 KiB happen to hold no NUL (PDF_FILE_EXT).
//
// An HTML page is text, but the browser is its viewer: a worker links a mockup or a report for the
// human to open, never to edit. So `/local-file` serves one as a sandboxed page, and an editor
// preference hands one to the system opener, as it does a binary file (openLocalFile) (HTML_FILE_EXT).

// The binary sniff: a NUL in the first 8 KiB, git's own tell. Compressed and media formats carry one
// within a few bytes; UTF-8 text never does.
const SNIFF_BYTES = 8192

// Up to `max` bytes from the start of an open file, stopping early at EOF. Bounded on purpose: the
// reader shows at most a megabyte, and the sniff needs 8 KiB, so neither reads a 2 GB recording whole.
function readHead(fd: number, max: number): Buffer {
  const buffer = Buffer.alloc(max)
  let filled = 0
  while (filled < max) {
    const read = readSync(fd, buffer, filled, max - filled, filled)
    if (read === 0) break
    filled += read
  }
  return buffer.subarray(0, filled)
}

/** True for a file Frizz cannot show as text: a PDF by name, anything else by a NUL in its head. */
export function isBinaryLocalFile(path: string): boolean {
  if (PDF_FILE_EXT.test(path)) return true
  let fd: number | undefined
  try {
    fd = openSync(path, "r")
    return readHead(fd, SNIFF_BYTES).includes(0)
  } catch {
    return false
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/**
 * A file's source, for the fullscreen page's file viewer (the "edited files" rail, 2026-08-28).
 *
 * The SAME openable roots as the Markdown reader, deliberately: this gate was the project directory
 * alone until 2026-09-03, on the premise that "the files it exists for are the ones a worker just
 * edited in the checkout, so nothing under `~` needs to be readable here". That premise is false —
 * a worker's checkout is very often NOT the project directory. Over two weeks of this machine's
 * transcripts, 41% of every file a worker wrote sat outside every registered project dir: git
 * worktrees at `~/.cache/<tool>/worktrees/<slug>/`, sibling clones, `/tmp` scratch, the project's own
 * `attachments` state dir. Every one of those rail rows answered a click with "Local file is outside
 * Frizz's trusted roots" — while a `.md` in the SAME directory opened fine through the reader, which
 * had home-and-below all along (maintainer 2026-09-03).
 *
 * The narrower gate also bought no security it was the last line of. In exposed mode (`--host` /
 * `--public-origin`) every request needs a board session, and anyone holding one can already dispatch a
 * worker that reads any file on the machine and prints it into a transcript — and `openLocalFile`
 * already spawns the desktop opener on anything under home. The origin check and the session are the
 * boundary; this is defense in depth behind them, and it stays exactly as wide as the reader's.
 *
 * A binary file is REPORTED, never rendered as noise and never refused: `binary: true`, no text (see
 * LocalTextRead). It was a thrown "Local file is not a text file" until 2026-10-13, which the viewer
 * printed as its whole body. Same 1 MiB line-boundary truncation as the Markdown reader, and the read
 * stops there too rather than pulling the whole file into memory first.
 */
export function readLocalTextFile(rawPath: string, roots: readonly LocalFileRoot[]): LocalTextRead {
  const path = resolveLocalFile(rawPath, roots)
  const fd = openSync(path, "r")
  try {
    const modifiedAt = Math.trunc(fstatSync(fd).mtimeMs)
    const binary = { path, text: "", truncated: false, binary: true, modifiedAt }
    if (PDF_FILE_EXT.test(rawPath.trim()) || PDF_FILE_EXT.test(path)) return binary
    // One byte past the cap says whether the cut is needed.
    const bytes = readHead(fd, MARKDOWN_READ_LIMIT + 1)
    if (bytes.subarray(0, SNIFF_BYTES).includes(0)) return binary
    if (bytes.length <= MARKDOWN_READ_LIMIT) return { path, text: bytes.toString("utf8"), truncated: false, binary: false, modifiedAt }
    const head = bytes.subarray(0, MARKDOWN_READ_LIMIT)
    const lastBreak = head.lastIndexOf(0x0a)
    return { path, text: head.subarray(0, lastBreak > 0 ? lastBreak : head.length).toString("utf8"), truncated: true, binary: false, modifiedAt }
  } finally {
    closeSync(fd)
  }
}

/**
 * `size` and `etag` are the file's own. What is SENT for an HTML page is longer and tagged apart: see localFileHeaders.
 * `image`: the type to show a picture as, in the browser. Only a share link sets it (share-links.ts openShare). The
 * board shows a picture in its own viewer, through `/local-image`, so one asked for here is being downloaded.
 */
export type ServedLocalFile = { path: string; size: number; name: string; pdf: boolean; html: boolean; image?: string; etag: string }

/**
 * A local file's BYTES, for the `/local-file` route: behind the same openable roots as the readers,
 * which already hand any text file under them to the page. Three shapes, and only three:
 *
 *   · a PDF — the requested AND the canonical path both `.pdf`, as the Markdown gate pairs them — is
 *     served inline as `application/pdf`, for the reader's PDF view and a phone's own viewer;
 *   · an HTML page — paired the same way — is served inline as a SANDBOXED document, so a link to a
 *     worker's mockup opens as a tab of the browser already showing Frizz (see localFileHeaders);
 *   · anything else is a DOWNLOAD (`application/octet-stream`, `attachment`, sandboxed), a phone's
 *     fall-through for a file Frizz cannot show, since the desktop opener there is the wrong machine.
 */
export function resolveServedLocalFile(rawPath: string, roots: readonly LocalFileRoot[]): ServedLocalFile {
  const path = resolveLocalFile(rawPath, roots)
  const requested = rawPath.trim()
  const stat = statSync(path, { bigint: true })
  return {
    path, size: Number(stat.size), name: basename(path), etag: localFileEtag(stat),
    pdf: PDF_FILE_EXT.test(requested) && PDF_FILE_EXT.test(path),
    html: HTML_FILE_EXT.test(requested) && HTML_FILE_EXT.test(path),
  }
}

// The sandbox an HTML page is served in. Scripts run — a worker's options page is often interactive —
// but WITHOUT `allow-same-origin`, so the document gets an opaque origin: it cannot read Frizz's
// cookies or storage, it cannot reach into the board's window, and every request it makes carries
// `Origin: null` and `Sec-Fetch-Site: cross-site`, which the origin gate refuses (app.ts), exactly as
// it refuses any other site. It is the same page the desktop opener used to hand a browser as
// `file://`, with no more authority than it had there. `frame-ancestors 'none'`: nothing frames it, except
// Frizz's own page for commenting on it (HTML_FEEDBACK_CSP).
//
// And it sends nothing back to Frizz at all, refused or not. A page is self-contained (the worker
// prompt asks for one file carrying everything it shows), so it needs no network, and what the board
// serves next to it can be judged without it: anything the page loads comes from `data:`, `blob:` or an
// `https:` CDN, which a loopback or LAN board on plain `http:` never is; `fetch`, XHR, sockets and event
// streams reach nowhere; and a form's submit event still runs its script while the submission itself
// goes nowhere. Over the relay the board IS `https:`, and there the page's subresource carries no
// session (the cookie is SameSite=Lax), so the launcher answers 401 before any route sees it.
// Navigation is the one way out CSP cannot close, and the gate refuses it on every `/_frizz` route.
//
// An opaque origin also takes things from the page that `file://` gives it, and storage above all by throwing. Every
// page is sent with a script that runs first and stands in for those (page-sandbox.ts), wherever this policy is.
export const HTML_PAGE_CSP = [
  "sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads",
  "default-src https: data: blob: 'unsafe-inline' 'unsafe-eval'",
  "connect-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ")

/**
 * The same sandbox for a page Frizz itself frames, to take comments on it (`&feedback=1`, with page-bridge.ts
 * appended): this origin may frame it, and nothing else is loosened. The page still reaches no part of the
 * board. What it can do that it could not is post messages to the frame around it, which keeps them as a draft.
 */
export const HTML_FEEDBACK_CSP = HTML_PAGE_CSP.replace("frame-ancestors 'none'", "frame-ancestors 'self'")

/** The largest HTML page `/local-file` compresses (app.ts): read whole into memory to do it, 8 MB of text. */
export const LOCAL_FILE_COMPRESS_MAX_BYTES = 8 * 1024 * 1024

/**
 * The served file's validator: its size, its modification time to the nanosecond and its inode, so a worker
 * that rewrites the page in place, or replaces it by a rename, is a new tag. Weak, because one tag stands for
 * the bytes whether they go out whole or compressed (app.ts).
 */
export function localFileEtag(stat: { size: bigint; mtimeNs: bigint; ino: bigint }): string {
  return `W/"${stat.size.toString(36)}-${stat.mtimeNs.toString(36)}-${stat.ino.toString(36)}"`
}

export function localFileHeaders(file: ServedLocalFile, feedback = false): Record<string, string> {
  // RFC 6266 / 5987: the name percent-encoded, plus the characters encodeURIComponent leaves alone.
  const name = encodeURIComponent(file.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  const inline = file.pdf || file.html || file.image !== undefined
  return {
    "content-type": file.pdf ? "application/pdf" : file.html ? "text/html; charset=utf-8" : file.image ?? "application/octet-stream",
    // An HTML page goes out with page-sandbox.ts's script in it, so it is that much longer and an entity of its own.
    "content-length": String(file.html ? pageLength(file.size) : file.size),
    "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${name}`,
    "x-content-type-options": "nosniff",
    // Kept, and asked about every time it opens: a worker rewrites the same path, so it must never be served
    // from cache unchecked, but an unchanged page or PDF is a bodiless 304 instead of the whole file again.
    // It was `no-store` until 2026-12-04 with no reason written down; `private` already keeps it out of any
    // shared cache, and /local-image keeps a worker's screenshots in the browser's cache the same way.
    "cache-control": "private, no-cache",
    etag: file.html ? pageEtag(file.etag) : file.etag,
    // A CSP sandbox stops Chrome's PDF viewer from loading at all, so only the page and the download
    // carry one. The board's own reader frames a PDF, and nobody else may.
    ...(file.pdf
      ? { "x-frame-options": "SAMEORIGIN" }
      : file.html
        // The path is in this URL; a link out of the page must not hand it to the site it links to.
        ? { "content-security-policy": feedback ? HTML_FEEDBACK_CSP : HTML_PAGE_CSP, "referrer-policy": "no-referrer" }
        // A browser shows a picture in a page of its own, centered by inline styles that `default-src` alone refuses.
        : { "content-security-policy": file.image ? "default-src 'none'; style-src 'unsafe-inline'; sandbox" : "default-src 'none'; sandbox" }),
  }
}

export function readLocalMarkdown(rawPath: string, roots: readonly LocalFileRoot[]): LocalMarkdownRead {
  if (!MARKDOWN_FILE_EXT.test(rawPath.trim())) throw new Error("Local file is not a Markdown file")
  const path = resolveLocalFile(rawPath, roots)
  if (!MARKDOWN_FILE_EXT.test(path)) throw new Error("Local file is not a Markdown file")
  const bytes = readFileSync(path)
  if (bytes.length <= MARKDOWN_READ_LIMIT) return { path, markdown: bytes.toString("utf8"), truncated: false }
  // Cut on the last newline inside the cap so the tail is a whole line rather than a split multi-byte
  // character or half a fenced block; fall back to the raw cap if the prefix holds no newline at all.
  const head = bytes.subarray(0, MARKDOWN_READ_LIMIT)
  const lastBreak = head.lastIndexOf(0x0a)
  return { path, markdown: head.subarray(0, lastBreak > 0 ? lastBreak : head.length).toString("utf8"), truncated: true }
}

/**
 * The path a LIVE WATCH of a file may attach to — exactly the gate its read passed, or nothing. Both
 * readers now share one set of roots, so the containment is one call; the only asymmetry left is the
 * Markdown one, where the CANONICAL path must be Markdown too. A watch reveals only "this changed",
 * but a file the reader is not allowed to read is not one it may be told about either — so a `.md`
 * href whose target is some other file arms nothing, exactly as it reads nothing.
 */
export function resolveWatchableLocalFile(rawPath: string, roots: readonly LocalFileRoot[]): string {
  const path = resolveLocalFile(rawPath, roots)
  if (MARKDOWN_FILE_EXT.test(rawPath.trim()) && !MARKDOWN_FILE_EXT.test(path)) {
    throw new Error("Local file is not a Markdown file")
  }
  return path
}

function defaultSpawn(command: string, args: readonly string[], options: SpawnOptions): SpawnedOpener {
  return spawn(command, [...args], options)
}

/**
 * Wait for a detached opener to either start or fail to start, and turn the failure into an error the
 * RPC can carry. A `spawn` failure (ENOENT above all) arrives as an asynchronous `error` EVENT on the
 * ChildProcess, and an `error` event nobody listens for THROWS — out of the event loop, into the
 * control-plane child's `uncaughtException` handler, which exits the process. That is how one click
 * on a file link took the whole board down on Windows, where `xdg-open` does not exist and `cursor` /
 * `code` are `.cmd` shims libuv cannot find (Windows audit 2026-09-11, finding 1). `src/cloud.ts`
 * attaches the same listener to cloudflared for the same reason.
 */
export async function awaitOpenerStart(child: SpawnedOpener, command: string): Promise<void> {
  child.unref()
  await new Promise<void>((resolve, reject) => {
    child.once("error", (error: NodeJS.ErrnoException) => reject(new Error(
      error.code === "ENOENT"
        ? `${command} is not installed or not on PATH`
        : `could not start ${command}: ${error.message}`,
    )))
    child.once("spawn", resolve)
  })
}

export interface OpenerCommand {
  command: string
  args: readonly string[]
  /** Hand `args` to the process VERBATIM (the `cmd.exe /c` shape, whose one argument is already quoted). */
  verbatim?: boolean
}

export interface OpenerCommandOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  /** Probe for an editor's real executable (tests point it at a fixture). */
  exists?: (path: string) => boolean
}

// Where the two editors' user-scope installers put the real executable on Windows. The `cursor` /
// `code` names on PATH there are `.cmd` shims beside them, and node has refused to spawn a `.cmd`
// without a shell since CVE-2024-27980 — so the exe is what to run when it is where it usually is.
const WINDOWS_EDITOR_EXE: Record<"cursor" | "vscode", { exe: readonly string[]; shim: string }> = {
  cursor: { exe: ["Programs", "cursor", "Cursor.exe"], shim: "cursor" },
  vscode: { exe: ["Programs", "Microsoft VS Code", "Code.exe"], shim: "code" },
}

/**
 * The fixed command plus argv that opens `path` with the selected app on `platform`. Pure over its
 * inputs so the Windows shapes are testable from a Mac.
 *
 * Windows: the system opener is `explorer.exe <path>` (the shell's own "open with the registered
 * handler"), reveal is `explorer.exe /select,<path>`. An editor runs its real executable when the
 * user-scope installer put it under `%LOCALAPPDATA%\Programs`; otherwise the `.cmd` shim on PATH is
 * run THROUGH `cmd.exe`, with the path quoted inside the one verbatim argument — never `shell: true`
 * with a bare string, which would let a path's `&` or `^` become syntax. A Windows path cannot contain
 * `"`, so quoting it is complete; `%` is refused because cmd.exe expands `%name%` even inside quotes.
 */
export function localFileOpenCommand(path: string, selected: Exclude<LocalFileOpener, "copy">, options: OpenerCommandOptions = {}): OpenerCommand {
  const platform = options.platform ?? process.platform
  if (platform === "darwin") {
    return selected === "cursor" ? { command: "open", args: ["-a", "Cursor", path] }
      : selected === "vscode" ? { command: "open", args: ["-a", "Visual Studio Code", path] }
        : selected === "finder" ? { command: "open", args: ["-R", path] }
          : { command: "open", args: [path] }
  }
  if (platform === "win32") {
    if (selected === "system") return { command: "explorer.exe", args: [path] }
    if (selected === "finder") return { command: "explorer.exe", args: [`/select,${path}`] }
    const editor = WINDOWS_EDITOR_EXE[selected]
    const env = options.env ?? process.env
    const exists = options.exists ?? existsSync
    const localAppData = env.LOCALAPPDATA
    if (localAppData) {
      const exe = join(localAppData, ...editor.exe)
      if (exists(exe)) return { command: exe, args: [path] }
    }
    if (/["%\r\n]/u.test(path)) throw new Error(`cannot hand ${path} to the ${editor.shim} shim through cmd.exe`)
    return { command: "cmd.exe", args: ["/d", "/s", "/c", `"${editor.shim} "${path}""`], verbatim: true }
  }
  return selected === "cursor" ? { command: "cursor", args: [path] }
    : selected === "vscode" ? { command: "code", args: [path] }
      // No freedesktop command selects a file in the file manager, so reveal opens the folder it is in.
      // It handed the file itself to `xdg-open` until 2026-11-09, which opened it: the one thing
      // reveal must not do (see `runsWhenOpened`).
      : selected === "finder" ? { command: "xdg-open", args: [dirname(path)] }
        : { command: "xdg-open", args: [path] }
}

// What the desktop shell LAUNCHES rather than shows, by extension, on each platform. `open`,
// `explorer.exe` and `xdg-open` do what a double-click does, and for these a double-click runs
// something: a `.command` opens Terminal and executes, a `.terminal` settings file carries a command
// string, an internet-location file opens whatever URL it names, a Windows script goes to its
// interpreter. The Windows list is long because association decides there, and it names every script
// type an installed interpreter claims (Python, Ruby, Git's sh) as well as the shell's own.
const LAUNCHED_EXT: Partial<Record<NodeJS.Platform, RegExp>> = {
  darwin: /\.(?:command|tool|terminal|(?:web|inet|file|afp|ftp|vnc|mail)loc|url|mobileconfig|jnlp)$/i,
  win32: new RegExp(`\\.(?:${[
    "bat", "cmd", "com", "exe", "scr", "pif", "lnk", "msi", "msp", "msc", "cpl", "jar", "reg", "inf", "scf", "url", "website",
    "ps1", "psm1", "psd1", "ps1xml", "vbs", "vbe", "js", "jse", "wsf", "wsh", "wsc", "sct", "hta", "chm", "jnlp",
    "application", "appref-ms", "settingcontent-ms", "library-ms", "search-ms", "searchconnector-ms", "diagcab", "gadget",
    "py", "pyw", "pyz", "rb", "pl", "php", "sh", "bash", "ahk", "au3",
  ].join("|")})$`, "i"),
  linux: /\.(?:desktop|appimage|run)$/i,
}

// The binary files the system opener may still have: ones whose app SHOWS them. Pictures, PDFs, sound
// and video, office documents, and archives (whose app unpacks beside the archive and runs nothing).
// A binary file outside this list is an installer, a disk image, a compiled program or something
// nobody has thought about, and all four are revealed.
const SHOWN_BINARY_EXT = new RegExp(`\\.(?:${[
  "png", "jpe?g", "gif", "webp", "bmp", "tiff?", "heic", "heif", "avif", "ico", "icns", "psd", "pdf",
  "mp3", "m4a", "aac", "wav", "flac", "ogg", "opus", "mp4", "m4v", "mov", "webm", "mkv", "avi",
  "docx?", "xlsx?", "pptx?", "pages", "numbers", "key", "odt", "ods", "odp", "epub",
  "zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar",
].join("|")})$`, "i")

/**
 * Would handing `path` to the system opener RUN it, or might it? Then a click must not: the path in a
 * rendered link is chosen by whoever wrote the text (an agent that read a hostile page, a Markdown
 * file in a cloned repository), and a click on prose is consent to look at a file, not to execute it.
 * The opener only ever gets a file that passes all three tests:
 *
 * - no execute bit. macOS runs an executable with no claimed type in Terminal, and git keeps the bit
 *   through a clone, which carries no quarantine attribute for Gatekeeper to ask about. Windows has no
 *   such bit (node reports none there), so the extension list carries that platform alone.
 * - not an extension the platform launches (`LAUNCHED_EXT`).
 * - text, or a binary file of a kind an app shows (`SHOWN_BINARY_EXT`).
 */
export function runsWhenOpened(path: string, platform: NodeJS.Platform = process.platform): boolean {
  if (LAUNCHED_EXT[platform]?.test(path)) return true
  if (platform !== "win32") {
    try {
      if ((statSync(path).mode & 0o111) !== 0) return true
    } catch {
      return true
    }
  }
  return isBinaryLocalFile(path) && !SHOWN_BINARY_EXT.test(path)
}

/** The apps the OS offers for a file, for the reader's Open menu. Gated like every other file call. */
export async function localFileApps(
  rawPath: string,
  roots: readonly LocalFileRoot[],
  options: { platform?: NodeJS.Platform; run?: RunAppScript } = {},
): Promise<LocalFileApps> {
  const path = resolveLocalFile(rawPath, roots)
  return listLocalFileApps(path, { ...options, runs: runsWhenOpened(path, options.platform) })
}

// Open only a previously canonicalized, allowlisted local path. No shell is ever involved; each
// platform integration gets a fixed command plus an argv array. `copy` deliberately performs no OS
// action: the trusted same-origin client writes the returned canonical path to its clipboard.
// Resolves once the opener has STARTED, and rejects — as the RPC's error — when it cannot.
//
// The reader's Open menu names its pick, which overrides the preference: `reveal` shows the file in the
// file manager, and `app` opens it in that app, which must be one `localFileApps` offers for this file
// (asked again here, so the page can name no app the OS did not).
export async function openLocalFile(
  rawPath: string,
  opener: LocalFileOpener,
  roots: readonly LocalFileRoot[],
  options: { forceSystem?: boolean; reveal?: boolean; app?: string; spawn?: LocalFileSpawn; listApps?: RunAppScript } & OpenerCommandOptions = {},
): Promise<LocalFileOpenResult> {
  const path = resolveLocalFile(rawPath, roots)
  if (options.app !== undefined) {
    const offered = await listLocalFileApps(path, { runs: runsWhenOpened(path, options.platform), platform: options.platform, run: options.listApps })
    if (!offered.apps.some((app) => app.path === options.app)) throw new Error(`${basename(options.app)} is not an app this file opens with`)
    await spawnOpener({ command: "open", args: ["-a", options.app, path] }, options.spawn)
    return { action: "opened", path }
  }
  if (options.reveal) {
    await spawnOpener(localFileOpenCommand(path, "finder", options), options.spawn)
    return { action: "opened", path }
  }
  const chosen = options.forceSystem ? "system" : opener
  if (chosen === "copy") return { action: "copy", path }
  // An editor is the opener for TEXT. Cursor handed a PDF or a zip shows a binary-file warning, so a
  // file the reader would call binary goes where a double-click would send it: the system's own app.
  // An HTML page goes there too — the browser — since nobody clicks a linked page to edit its source.
  const editor = chosen === "cursor" || chosen === "vscode"
  const routed = editor && (HTML_FILE_EXT.test(path) || isBinaryLocalFile(path)) ? "system" : chosen
  // The system opener shows a file or runs it, and which is the file's to decide. One that would run
  // is revealed in the file manager instead, where running it is a second, deliberate act. An editor
  // only ever displays what it is given, so the rule is the system opener's alone.
  const revealed = routed === "system" && runsWhenOpened(path, options.platform)
  const selected = revealed ? "finder" : routed

  await spawnOpener(localFileOpenCommand(path, selected, options), options.spawn)
  return revealed ? { action: "opened", path, revealed: true } : { action: "opened", path }
}

async function spawnOpener(spec: OpenerCommand, spawn: LocalFileSpawn = defaultSpawn): Promise<void> {
  const child = spawn(spec.command, spec.args, {
    detached: true, stdio: "ignore", shell: false, windowsHide: true,
    ...(spec.verbatim ? { windowsVerbatimArguments: true } : {}),
  })
  await awaitOpenerStart(child, spec.command)
}
