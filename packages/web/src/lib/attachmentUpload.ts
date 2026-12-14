import { ATTACHMENT_BINARY_TYPE, ATTACHMENT_PIECE_BYTES } from "@frizz/shared"

// SENDING ONE ATTACHMENT to the board's `/attach` routes (server attachment-intake.ts), and saying why it failed
// when it does. A file of one piece or less goes up whole, in one request. A larger one goes up in pieces:
// a phone on frizz.sh reaches the board through a relay that refuses any request past 700 KiB, so a full-screen
// screenshot sent whole was answered with a 413 the prompt box reported only as "Could not attach"
// (ATTACHMENT_PIECE_BYTES in @frizz/shared/attachments has the arithmetic).
//
// A request carries the file as its own bytes (ATTACHMENT_BINARY_TYPE) where the board says it takes them, and as
// base64 in JSON where it does not: a third more on the wire, which is what every upload cost until 2026-12-04.

/** The stored file's path, or a short reason a person can act on. */
export type AttachmentUploadResult = { path: string } | { error: string }

/** The reasons this module writes itself, after "Could not attach <name>: ". The board's own reasons pass through. */
export const UPLOAD_TOO_LARGE = "too large to send"
export const UPLOAD_UNREACHABLE = "board unreachable"
export const uploadStatusReason = (status: number) => `HTTP ${status}`

/** Pieces in flight at once: enough to hide the relay's round trip, few enough not to crowd out the board's feed. */
const PIECES_AT_ONCE = 3

/** What `fetch` is to this module, so a test can stand in for the board. */
export type AttachmentFetch = (url: string, init: { method: "POST"; headers: Record<string, string>; body: string | Blob }) => Promise<Response>

/**
 * The board's answers to a binary body it cannot read: a launcher from before them parses every upload as JSON.
 * Most bytes are not JSON ("invalid json"). A small file whose bytes ARE JSON, a `settings.json`, parses, has
 * no `name` in it, and is refused as a type: the page checked the name against the same allowlist before
 * sending, so for a binary body that refusal means the name in the query went unread.
 */
const NOT_READ = new Set(["invalid json", "unsupported file type"])

export async function uploadAttachment(
  file: Blob,
  name: string,
  base: string,
  send: AttachmentFetch = (url, init) => fetch(url, init),
  /** Send the bytes themselves rather than base64 JSON. Only for a board that says it takes them (takesBinaryUploads). */
  binary = false
): Promise<AttachmentUploadResult> {
  // `route` is relative to `base`, the project's API root the caller resolved through apiBase().
  const request = async (route: string, init: { headers: Record<string, string>; body: string | Blob }) => {
    try {
      return await send(`${base}/${route}`, { method: "POST", ...init })
    } catch {
      return null
    }
  }
  const post = (route: string, body: Record<string, unknown>) =>
    request(route, { headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  // The fields JSON carries beside the bytes ride in the query (attachment-intake.ts attachmentRequestBody).
  const put = async (route: string, fields: Record<string, string | number>, bytes: Blob, data: () => Promise<Record<string, unknown>>) =>
    binary
      ? request(`${route}?${new URLSearchParams(Object.entries(fields).map(([k, v]) => [k, String(v)]))}`, { headers: { "content-type": ATTACHMENT_BINARY_TYPE }, body: bytes })
      : post(route, { ...fields, ...(await data()) })
  // The board read the bytes as JSON (NOT_READ): it predates them, whatever its status said. Once more as JSON,
  // which it reads. The bytes already sent are lost, which only a launcher that misreported pays.
  const resendAsJson = (answer: AttachmentUploadResult) =>
    binary && "error" in answer && NOT_READ.has(answer.error) ? uploadAttachment(file, name, base, send, false) : answer

  const whole = async () => answerOf(await put("attach", { name }, file, async () => ({ data: await base64Of(file) })))
  if (file.size <= ATTACHMENT_PIECE_BYTES) return resendAsJson(await whole())

  const upload = uploadId()
  const parts = Math.ceil(file.size / ATTACHMENT_PIECE_BYTES)
  let next = 0
  let failure: AttachmentUploadResult | undefined
  let unknownRoute = false
  const worker = async () => {
    while (!failure && next < parts) {
      const part = next++
      const piece = file.slice(part * ATTACHMENT_PIECE_BYTES, (part + 1) * ATTACHMENT_PIECE_BYTES)
      const sendPiece = () => put("attach/piece", { upload, part }, piece, async () => ({ data: await base64Of(piece) }))
      // A piece that got no answer at all is sent once more: a phone's connection drops one request in many,
      // and a piece is safe to resend (the board overwrites it). A refusal is an answer, and fails at once.
      // The commit is not resent: one whose answer was lost has already removed the pieces it joined.
      const res = (await sendPiece()) ?? (await sendPiece())
      if (res?.ok) continue
      if (res?.status === 404 || res?.status === 405) unknownRoute = true
      failure ??= await answerOf(res)
    }
  }
  await Promise.all(Array.from({ length: Math.min(PIECES_AT_ONCE, parts) }, worker))
  // A server older than the piece routes: a tab kept open across an undone update, or a dev page ahead of its
  // server. It takes a whole file, as it always did, which fits anywhere but through the relay.
  if (unknownRoute) return resendAsJson(await whole())
  if (failure) return resendAsJson(failure)
  return answerOf(await post("attach/commit", { upload, parts, name }))
}

/**
 * Files in flight at once, when several are taken together. A phone's screenshot is one or two pieces, so a batch
 * sent one file at a time waited a relay round trip per request: twenty pictures were forty trips end to end.
 */
const FILES_AT_ONCE = 3
/** Requests in flight at once across those files, so three large files never put nine pieces on the relay. */
const REQUESTS_AT_ONCE = 4

/**
 * Upload several files, a few at a time, through one shared cap on requests. `onStart` and `onSettled` report each
 * file as it goes, by its index in `items`; the answers come back in that order too, whatever order they landed in.
 */
export async function uploadAttachments<T>(
  items: readonly T[],
  upload: (item: T, send: AttachmentFetch) => Promise<AttachmentUploadResult>,
  report: { onStart?: (index: number) => void; onSettled?: (index: number, result: AttachmentUploadResult) => void } = {},
  send: AttachmentFetch = (url, init) => fetch(url, init)
): Promise<AttachmentUploadResult[]> {
  const pooled = requestPool(send, REQUESTS_AT_ONCE)
  const results: AttachmentUploadResult[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      report.onStart?.(index)
      const result = await upload(items[index]!, pooled).catch((): AttachmentUploadResult => ({ error: UPLOAD_UNREACHABLE }))
      results[index] = result
      report.onSettled?.(index, result)
    }
  }
  await Promise.all(Array.from({ length: Math.min(FILES_AT_ONCE, items.length) }, worker))
  return results
}

/** `send`, with at most `max` requests in flight; the rest wait their turn in the order they asked. */
function requestPool(send: AttachmentFetch, max: number): AttachmentFetch {
  let active = 0
  const waiting: (() => void)[] = []
  return async (url, init) => {
    if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve))
    else active++
    try {
      return await send(url, init)
    } finally {
      // The slot passes straight to the next in line, so `active` counts it without a gap another caller could take.
      const handoff = waiting.shift()
      if (handoff) handoff()
      else active--
    }
  }
}

/**
 * May this page send an upload's bytes as they are? The launcher answers uploads itself (server
 * restart-supervisor.ts), and the shell it ships in is often several releases older than the board, so its status
 * says whether it reads them. `null` is no launcher at all (a page served by the board alone, which is the page's
 * own version) and yes; `undefined` is no answer yet, and JSON, which every board reads.
 */
export function takesBinaryUploads(status: { attachBinary?: boolean } | null | undefined): boolean {
  return status === null || status?.attachBinary === true
}

async function answerOf(res: Response | null): Promise<AttachmentUploadResult> {
  if (!res) return { error: UPLOAD_UNREACHABLE }
  const text = await res.text().catch(() => "")
  let json: { path?: unknown; error?: unknown } = {}
  try {
    json = JSON.parse(text) as typeof json
  } catch {
    // Not the board's own answer: a relay's refusal, or a proxy's page.
  }
  if (res.ok && typeof json.path === "string") return { path: json.path }
  if (typeof json.error === "string" && json.error) return { error: json.error }
  if (res.status === 413) return { error: UPLOAD_TOO_LARGE }
  // A status the board did not explain: often the relay's or a proxy's, not the board's own.
  return { error: uploadStatusReason(res.status) }
}

async function base64Of(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let bin = ""
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** 32 hex digits. `crypto.randomUUID` is missing from a page served over plain HTTP on the LAN; this is not. */
function uploadId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("")
}
