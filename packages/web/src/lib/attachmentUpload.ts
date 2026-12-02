import { ATTACHMENT_PIECE_BYTES } from "@frizz/shared"

// SENDING ONE ATTACHMENT to the board's `/attach` routes (server attachment-intake.ts), and saying why it failed
// when it does. A file of one piece or less goes up whole, in one request. A larger one goes up in pieces:
// a phone on frizz.sh reaches the board through a relay that refuses any request past 700 KiB, so a full-screen
// screenshot sent whole was answered with a 413 the prompt box reported only as "Could not attach"
// (ATTACHMENT_PIECE_BYTES in @frizz/shared/attachments has the arithmetic).

/** The stored file's path, or a short reason a person can act on. */
export type AttachmentUploadResult = { path: string } | { error: string }

/** The reasons this module writes itself, after "Could not attach <name>: ". The board's own reasons pass through. */
export const UPLOAD_TOO_LARGE = "too large to send"
export const UPLOAD_UNREACHABLE = "board unreachable"
export const uploadStatusReason = (status: number) => `HTTP ${status}`

/** Pieces in flight at once: enough to hide the relay's round trip, few enough not to crowd out the board's feed. */
const PIECES_AT_ONCE = 3

/** What `fetch` is to this module, so a test can stand in for the board. */
export type AttachmentFetch = (url: string, init: { method: "POST"; headers: Record<string, string>; body: string }) => Promise<Response>

export async function uploadAttachment(
  file: Blob,
  name: string,
  base: string,
  send: AttachmentFetch = (url, init) => fetch(url, init)
): Promise<AttachmentUploadResult> {
  // `route` is relative to `base`, the project's API root the caller resolved through apiBase().
  const post = async (route: string, body: Record<string, unknown>) => {
    try {
      return await send(`${base}/${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    } catch {
      return null
    }
  }

  const whole = async () => answerOf(await post("attach", { name, data: await base64Of(file) }))
  if (file.size <= ATTACHMENT_PIECE_BYTES) return whole()

  const upload = uploadId()
  const parts = Math.ceil(file.size / ATTACHMENT_PIECE_BYTES)
  let next = 0
  let failure: AttachmentUploadResult | undefined
  let unknownRoute = false
  const worker = async () => {
    while (!failure && next < parts) {
      const part = next++
      const piece = file.slice(part * ATTACHMENT_PIECE_BYTES, (part + 1) * ATTACHMENT_PIECE_BYTES)
      const body = { upload, part, data: await base64Of(piece) }
      // A piece that got no answer at all is sent once more: a phone's connection drops one request in many,
      // and a piece is safe to resend (the board overwrites it). A refusal is an answer, and fails at once.
      // The commit is not resent: one whose answer was lost has already removed the pieces it joined.
      const res = (await post("attach/piece", body)) ?? (await post("attach/piece", body))
      if (res?.ok) continue
      if (res?.status === 404 || res?.status === 405) unknownRoute = true
      failure ??= await answerOf(res)
    }
  }
  await Promise.all(Array.from({ length: Math.min(PIECES_AT_ONCE, parts) }, worker))
  // A server older than the piece routes: a tab kept open across an undone update, or a dev page ahead of its
  // server. It takes a whole file, as it always did, which fits anywhere but through the relay.
  if (unknownRoute) return whole()
  if (failure) return failure
  return answerOf(await post("attach/commit", { upload, parts, name }))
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
