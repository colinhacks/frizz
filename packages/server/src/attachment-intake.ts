import { randomUUID } from "node:crypto"
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import {
  ATTACHMENT_BINARY_TYPE,
  ATTACHMENT_MAX_BASE64_CHARS,
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_MAX_PIECES,
  ATTACHMENT_PIECE_BYTES,
  ATTACHMENT_PIECE_MAX_BASE64_CHARS,
  isAllowedAttachmentName,
} from "@frizz/shared/attachments"

// ATTACHMENT INTAKE: a dropped, pasted or picked file (images AND every document, office, data and archive
// format in @frizz/shared ATTACHMENT_EXTENSIONS) lands on DISK, outside the repo, under the project's state
// dir, and the client inserts the returned absolute path into the message text. Workers open it with their
// Read/file tool; the chat renders images via /local-image and non-image files as an openable chip (both
// roots include the attachments dir). A file arrives as its own bytes (ATTACHMENT_BINARY_TYPE, its name in the
// query) or as base64 in JSON, the only form until 2026-12-04 and still what an older page sends. The extension
// allowlist + the size cap are the only trust gates; the file keeps the name it was uploaded under, in a folder
// of its own.
//
// Two callers, one intake. The launcher answers a browser's upload itself (restart-supervisor.ts), so it never
// waits on the child's thread, which stalls for seconds at a time under load; the child's own /attach route
// (app.ts) still answers what the launcher passes on, and every upload from a launcher older than this file.

/** What may arrive on the wire around the base64 itself: the JSON's keys and the file name, every byte escaped. */
const ATTACHMENT_ENVELOPE_BYTES = 64 * 1024
/** The largest request body that can hold an acceptable attachment. Anything past it is refused unparsed. */
export const ATTACHMENT_MAX_BODY_BYTES = ATTACHMENT_MAX_BASE64_CHARS + ATTACHMENT_ENVELOPE_BYTES

export const ATTACHMENT_BAD_PAYLOAD = "bad payload"
export const ATTACHMENT_INVALID_JSON = "invalid json"

export const ATTACHMENT_UNSUPPORTED = "unsupported file type"
export const ATTACHMENT_MISSING_PIECE = "missing piece"

export type AttachmentIntake =
  | { status: 200; path: string }
  | { status: 200; piece: number }
  | { status: 400; error: string }

/**
 * The three requests an upload is made of, by the last segment of its route: `/attach` carries a whole file,
 * `/attach/piece` one piece of a large one, and `/attach/commit` joins an upload's pieces into its file.
 */
export type AttachmentRoute = "whole" | "piece" | "commit"

/** The JSON a route answers with: the stored file's path, the piece it took, or why it refused. */
export function attachmentAnswer(result: AttachmentIntake): Record<string, unknown> {
  if (result.status !== 200) return { error: result.error }
  return "path" in result ? { path: result.path } : { piece: result.piece }
}

/**
 * One upload request's body as intakeAttachment reads it. A binary body (ATTACHMENT_BINARY_TYPE) is the file's
 * bytes, with the fields JSON would have carried beside them read from the query; anything else is JSON.
 */
export function attachmentRequestBody(contentType: string | undefined, query: URLSearchParams, raw: Buffer): { body: unknown } | { error: string } {
  if (contentType?.split(";")[0]?.trim().toLowerCase() === ATTACHMENT_BINARY_TYPE) {
    const part = query.get("part")
    return {
      body: {
        name: query.get("name") ?? undefined,
        upload: query.get("upload") ?? undefined,
        part: part !== null && /^\d{1,6}$/.test(part) ? Number(part) : undefined,
        bytes: raw,
      },
    }
  }
  try {
    return { body: JSON.parse(raw.toString("utf8")) as unknown }
  } catch {
    return { error: ATTACHMENT_INVALID_JSON }
  }
}

/** A body's file bytes: `bytes` from a binary request, or `data` decoded from JSON's base64. Undefined past the cap. */
function fileBytes(fields: { data?: unknown; bytes?: unknown }, maxBytes: number, maxBase64Chars: number): Buffer | undefined {
  if (Buffer.isBuffer(fields.bytes)) return fields.bytes.byteLength <= maxBytes ? fields.bytes : undefined
  if (typeof fields.data === "string" && fields.data.length <= maxBase64Chars) return Buffer.from(fields.data, "base64")
  return undefined
}

/** Judge one parsed upload body for `route` and act on it under `stateDir`. See storeAttachment. */
export function intakeAttachment(stateDir: string, route: AttachmentRoute, body: unknown): Promise<AttachmentIntake> {
  if (route === "piece") return storeAttachmentPiece(stateDir, body)
  if (route === "commit") return commitAttachmentPieces(stateDir, body)
  return storeAttachment(stateDir, body)
}

// The name an attachment is stored under: the one it was uploaded with, so the prompt box's chip, the
// transcript's bubble and the path a worker opens all read the same as the file that was dropped. Only
// what a path, or the line the path rides on in the message, cannot carry is changed:
// - every kind of whitespace becomes a plain space. The transcript's path grammar (web lib/imagePaths)
//   takes a plain space and no other, and macOS puts a NARROW NO-BREAK space before "AM" in every
//   screenshot it names, which would otherwise leave the path as dead text instead of a picture;
// - a control character or a backtick becomes `-`: the first can break the line, and the grammar ends
//   a path at the second;
// - on Windows, the characters its filesystem refuses (`<>:"|?*`) become `-` too;
// - only the last path segment is kept, so a hand-written request cannot name a file outside its folder;
// - the name is cut to 255 bytes, the per-name limit of APFS and ext4, keeping its extension.
function attachmentFileName(name: string): string {
  let clean = (name.split(/[\\/]/).pop() ?? "")
    .replace(/\s/g, " ")
    .replace(/[\u0000-\u001f\u007f`]/g, "-")
    .trim()
  if (process.platform === "win32") clean = clean.replace(/[<>:"|?*]/g, "-")
  const dot = clean.lastIndexOf(".")
  const ext = clean.slice(dot) // the allowlist below admitted the extension, so there is always a dot
  const stem = [...clean.slice(0, dot)]
  while (stem.length > 0 && Buffer.byteLength(stem.join("") + ext) > 255) stem.pop()
  return `${stem.join("") || "file"}${ext}`
}

/**
 * Judge one parsed upload body and write it under `stateDir`. A refusal is an answer; a filesystem failure
 * throws, and the caller answers 500. The disk calls are the async ones on purpose: on either caller's thread,
 * a synchronous write holds up every other request for as long as the disk takes.
 */
export async function storeAttachment(stateDir: string, body: unknown): Promise<AttachmentIntake> {
  const fields = (body && typeof body === "object" ? body : {}) as { name?: unknown; data?: unknown; bytes?: unknown }
  const { name } = fields
  if (typeof name !== "string" || !isAllowedAttachmentName(name)) return { status: 400, error: ATTACHMENT_UNSUPPORTED }
  const bytes = fileBytes(fields, ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_BASE64_CHARS)
  if (!bytes) return { status: 400, error: ATTACHMENT_BAD_PAYLOAD }
  return { status: 200, path: await writeAttachment(stateDir, name, bytes) }
}

async function writeAttachment(stateDir: string, name: string, buf: Buffer): Promise<string> {
  // The FOLDER is unique, so the file inside it need not be: two same-named files dropped in the same
  // millisecond still land at two paths (the second would otherwise overwrite the first, and the
  // message would carry a duplicate path). The uniqueness used to be a `<ms>-<hex>-` prefix on the
  // file itself, so the chip and the transcript showed a name nobody had uploaded (maintainer
  // 2026-10-15: "I would like it if the file names remained consistent").
  const dir = join(stateDir, "attachments", `${Date.now()}-${randomUUID().slice(0, 8)}`)
  await mkdir(dir, { recursive: true })
  const path = join(dir, attachmentFileName(name))
  await writeFile(path, buf)
  return path
}

// PIECES (ATTACHMENT_PIECE_BYTES in @frizz/shared/attachments has why a file is split at all). The browser
// names an upload with a random id, sends its pieces in any order and several at once, each to `/attach/piece`
// as `{ upload, part, data }` (or as its bytes, `?upload=&part=`), and once every one is taken, sends `{ upload, parts, name }` to `/attach/commit`.
// The commit joins them into the file a whole upload would have written and answers with its path. A piece
// waits in the state dir's `attachment-pieces/<upload>/`, outside `attachments/`, so nothing half-sent is ever
// a path /local-image or a worker could be handed. The same gates hold as for a whole file: only a caller who
// may attach reaches either route, and the commit applies the type allowlist and the size cap to the result.

const UPLOAD_ID = /^[0-9a-f]{32}$/
const PIECES_DIR = "attachment-pieces"
/** How long an upload's pieces may wait for their commit: a tab closed mid-upload leaves them behind. */
const ABANDONED_PIECES_MS = 60 * 60_000
/** How often a piece may look for abandoned uploads to delete. */
const SWEEP_EVERY_MS = 10 * 60_000
const lastSweep = new Map<string, number>()

function piecesOf(stateDir: string, upload: string): string {
  return join(stateDir, PIECES_DIR, upload)
}

function isPart(value: unknown, below: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < below
}

async function storeAttachmentPiece(stateDir: string, body: unknown): Promise<AttachmentIntake> {
  const fields = (body && typeof body === "object" ? body : {}) as { upload?: unknown; part?: unknown; data?: unknown; bytes?: unknown }
  const { upload, part } = fields
  if (typeof upload !== "string" || !UPLOAD_ID.test(upload) || !isPart(part, ATTACHMENT_MAX_PIECES)) {
    return { status: 400, error: ATTACHMENT_BAD_PAYLOAD }
  }
  const bytes = fileBytes(fields, ATTACHMENT_PIECE_BYTES, ATTACHMENT_PIECE_MAX_BASE64_CHARS)
  if (!bytes || bytes.byteLength === 0) return { status: 400, error: ATTACHMENT_BAD_PAYLOAD }
  await sweepAbandonedPieces(stateDir)
  const dir = piecesOf(stateDir, upload)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, String(part)), bytes)
  return { status: 200, piece: part }
}

async function commitAttachmentPieces(stateDir: string, body: unknown): Promise<AttachmentIntake> {
  const { upload, parts, name } = (body && typeof body === "object" ? body : {}) as { upload?: unknown; parts?: unknown; name?: unknown }
  if (typeof name !== "string" || !isAllowedAttachmentName(name)) return { status: 400, error: ATTACHMENT_UNSUPPORTED }
  if (typeof upload !== "string" || !UPLOAD_ID.test(upload) || !isPart(parts, ATTACHMENT_MAX_PIECES + 1) || parts === 0) {
    return { status: 400, error: ATTACHMENT_BAD_PAYLOAD }
  }
  const dir = piecesOf(stateDir, upload)
  const held = new Set(await readdir(dir).catch(() => [] as string[]))
  const buffers: Buffer[] = []
  let size = 0
  for (let part = 0; part < parts; part++) {
    if (!held.has(String(part))) return { status: 400, error: ATTACHMENT_MISSING_PIECE }
    const piece = await readFile(join(dir, String(part)))
    size += piece.byteLength
    if (size > ATTACHMENT_MAX_BYTES) {
      await rm(dir, { recursive: true, force: true })
      return { status: 400, error: ATTACHMENT_BAD_PAYLOAD }
    }
    buffers.push(piece)
  }
  // A piece numbered past `parts` means the browser and this commit disagree about the file.
  if (held.size !== parts) {
    await rm(dir, { recursive: true, force: true })
    return { status: 400, error: ATTACHMENT_BAD_PAYLOAD }
  }
  const path = await writeAttachment(stateDir, name, Buffer.concat(buffers, size))
  await rm(dir, { recursive: true, force: true })
  return { status: 200, path }
}

/** Delete the pieces of uploads nobody committed, at most once per SWEEP_EVERY_MS per state dir. */
async function sweepAbandonedPieces(stateDir: string): Promise<void> {
  const now = Date.now()
  if (now - (lastSweep.get(stateDir) ?? 0) < SWEEP_EVERY_MS) return
  lastSweep.set(stateDir, now)
  const root = join(stateDir, PIECES_DIR)
  for (const upload of await readdir(root).catch(() => [] as string[])) {
    const dir = join(root, upload)
    const info = await stat(dir).catch(() => undefined)
    if (info && now - info.mtimeMs > ABANDONED_PIECES_MS) await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}
