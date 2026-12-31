/**
 * The wire between a board and the relay that fronts it.
 *
 * A board dials OUT to the relay and keeps one WebSocket open. Every visitor request for that board's
 * hostname is then framed down that socket and answered back up it, so the board needs no inbound
 * port, no tunnel binary, and no DNS record of its own — which is the whole reason this exists. One
 * wildcard record serves every name instead of one record per user.
 *
 * DEPENDENCY-FREE, like claim.ts and for the same reason: the board runs this on Node and the relay
 * runs it on workerd.
 *
 * WHAT THIS HAS TO CARRY, and why a plain request/response relay would be useless for Frizz: the board
 * is mostly a live surface. Its event feed is SSE and its terminals are WebSockets. So the protocol
 * frames three things, not one — a unary request, a STREAMED response body, and a nested WebSocket.
 */

export const RELAY_PROTOCOL_VERSION = 1

// The page drawn when a page load cannot be served; its own module because it is mostly markup.
export { frizzAddressPage, RELAY_BOARD_OFFLINE_TEXT, RELAY_OWNERSHIP_CHANGED_TEXT, RELAY_UNSENT_TEXTS, relayUnavailableHeaders, relayUnavailablePage, type RelayUnavailableKind } from "./relay-unavailable-page.ts"

/** Frames the relay sends DOWN to the board. */
export type RelayDownFrame =
  /** A visitor request. `body` is base64; absent means no body. */
  | { t: "req"; id: string; method: string; url: string; headers: Array<[string, string]>; body?: string }
  /** A visitor wants a WebSocket (a terminal). The board dials its local one and links them. */
  | { t: "ws-open"; id: string; url: string; headers: Array<[string, string]> }
  /** A visitor's WebSocket message. `more` means a continuation follows — see chunkWsMessage. */
  | { t: "ws-msg"; id: string; data: string; binary?: boolean; more?: boolean }
  /** The visitor's side closed. */
  | { t: "ws-close"; id: string; code?: number }
  /** Keep-alive. The board answers with `pong` so a dead socket is noticed rather than assumed live. */
  | { t: "ping"; id: string }
  /**
   * The visitor gave up on a streamed response. The board aborts its local request, because otherwise
   * an SSE feed keeps producing chunks for a reader that no longer exists — and every chunk wakes the
   * relay's Durable Object, which is billed for the time it is awake.
   */
  | { t: "req-cancel"; id: string }
  /** The relay's answer to a board keep-alive; see RELAY_KEEPALIVE_PING. */
  | { t: "pong"; id: string }
  /**
   * Another connection of the same key took this board's place, and the close that says so follows. `id` is its
   * handshake's `issuedAt`; only a board that asked is sent this (RELAY_REPLACED_BY_PARAM). A frame as well as
   * the close reason, because the board's `close` event waits for the connection to end, and the relay's end of
   * it lasts for as long as the Durable Object is awake: somebody viewing the board held the news of a takeover
   * back until they left. A board that gave the socket up hears no more frames on it, only the reason.
   */
  | { t: "replaced"; id: string }

/** Frames the board sends UP to the relay. */
export type RelayUpFrame =
  /** Response head. `end` means there is no streamed body to follow. */
  | {
      t: "res"
      id: string
      status: number
      headers: Array<[string, string]>
      body?: string
      end: boolean
    }
  /** A chunk of a streamed body — how SSE reaches a visitor at all. */
  | { t: "res-chunk"; id: string; data: string }
  /**
   * The streamed body is finished. `aborted`: it broke off before its end (the board's own response failed),
   * so the visitor's copy is short and must fail, never end as though whole.
   */
  | { t: "res-end"; id: string; aborted?: boolean }
  /** The board accepted (or refused) the nested WebSocket. */
  | { t: "ws-ack"; id: string; ok: boolean; status?: number }
  | { t: "ws-msg"; id: string; data: string; binary?: boolean; more?: boolean }
  | { t: "ws-close"; id: string; code?: number }
  | { t: "pong"; id: string }
  /** The board's keep-alive; see RELAY_KEEPALIVE_PING. */
  | { t: "ping"; id: string }

export type RelayFrame = RelayDownFrame | RelayUpFrame

/**
 * Headers a relay must never forward verbatim.
 *
 * Hop-by-hop headers describe THIS connection, not the message, so replaying them onto a different
 * connection is wrong at best. `content-length` is dropped because a streamed body's length is not
 * known when the head is sent, and a stale one truncates the response.
 */
export const RELAY_STRIPPED_HEADERS: ReadonlySet<string> = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
])

export function stripHopByHop(headers: Array<[string, string]>): Array<[string, string]> {
  return headers.filter(([name]) => !RELAY_STRIPPED_HEADERS.has(name.toLowerCase()))
}

/** base64 for a body, so one JSON frame carries any bytes without a second channel. */
export function encodeBody(bytes: Uint8Array): string {
  // Slice in chunks rather than concatenating one character at a time: a 512 KiB body otherwise builds
  // 524k intermediate strings and risks blowing CPU/memory budgets in a Durable Object.
  const CHUNK = 0x8000
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)))
  }
  return btoa(parts.join(""))
}

export function decodeBody(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value)
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/**
 * The largest body carried in ONE frame.
 *
 * A Cloudflare WebSocket message caps at 1 MiB, and base64 costs a third on top, so the real ceiling
 * is well under that. Anything bigger is streamed as chunks instead — which is the same path SSE uses,
 * so there is one streaming implementation rather than two.
 */
export const RELAY_MAX_FRAME_BODY = 512 * 1024

/**
 * The largest request body a visitor may send a board through the relay; packages/relay/src/worker.ts answers a
 * larger one 413. A `req` frame carries the whole body base64-encoded (4/3 expansion plus JSON and headers), and
 * the stateless Worker enforces this before invoking the board's Durable Object, so a stranger who knows a
 * board's name cannot make it buffer a huge body before the board checks for a session (540b854ee).
 *
 * Here rather than in the relay because the board's own pages have to fit under it: a file the prompt box sends
 * goes up in pieces that do (ATTACHMENT_PIECE_BYTES in attachments.ts), and attachmentUpload.test.ts holds every
 * request it makes to this value.
 */
export const RELAY_MAX_VISITOR_BODY = 700 * 1024

/**
 * The largest slice of a nested WebSocket message carried in ONE frame, in UTF-16 code units.
 *
 * A board's own frames go up to 4 MiB (`APP_SOCKET_MAX_LOGICAL_FRAME_BYTES`) — four times what a
 * Cloudflare WebSocket message may be — so a long transcript window or a big board delta would be
 * DROPPED rather than delivered, and a visitor would see a thread that simply stops updating with
 * nothing to point at. (The whole thread list no longer rides the socket: since 2026-10-14 it is read
 * over HTTP, which the relay streams as chunked bodies, and the socket carries deltas from its seq.)
 *
 * Deliberately far below the 1 MiB ceiling, because the frame is JSON and the ratio is not 1:1. A code
 * unit costs up to 3 bytes in UTF-8, and JSON escaping turns a control character — which terminal
 * output is full of — into six. 64K units is therefore at most ~384 KiB on the wire in the worst case
 * either could produce, and typically a small fraction of that.
 */
export const RELAY_MAX_WS_CHUNK = 64 * 1024

/**
 * Split a WebSocket message into frames small enough to survive the hop.
 *
 * Splitting by code unit can cut a surrogate pair in half, which is fine here and nowhere else: the
 * halves survive a JSON round trip as lone surrogates and the receiver concatenates them back into the
 * original pair. Nothing between the two ends interprets the text.
 */
export function chunkWsMessage(data: string, limit = RELAY_MAX_WS_CHUNK): string[] {
  if (data.length <= limit) return [data]
  const parts: string[] = []
  for (let at = 0; at < data.length; at += limit) parts.push(data.slice(at, at + limit))
  return parts
}

/** One WebSocket message as the `ws-msg` fields that carry it. Bytes travel as base64, marked `binary`. */
export function splitWsMessage(message: string | Uint8Array): Array<{ data: string; binary?: true; more?: true }> {
  const binary = typeof message !== "string"
  const parts = chunkWsMessage(binary ? encodeBody(message) : message)
  return parts.map((data, index) => ({ data, ...(binary ? { binary } : {}), ...(index < parts.length - 1 ? { more: true } : {}) }))
}

/** The message a reassembled run stood for, or null when it says it is bytes and is not base64. */
export function joinedWsMessage(whole: string, binary?: boolean): string | Uint8Array<ArrayBuffer> | null {
  if (!binary) return whole
  try {
    return decodeBody(whole)
  } catch {
    return null
  }
}

/**
 * Reassembles chunked WebSocket messages, one buffer per session.
 *
 * BOUNDED ON PURPOSE. A peer that sends `more` forever would otherwise grow this without limit, so a
 * run past the ceiling drops the partial message and says so rather than holding it.
 */
export class WsMessageAssembler {
  private readonly parts = new Map<string, string[]>()
  private readonly sizes = new Map<string, number>()
  /**
   * Runs that overflowed and must be abandoned to their end.
   *
   * DROPPING THE BUFFER IS NOT ENOUGH, and the difference is the whole defence: the chunks that follow
   * would simply start a fresh run, so an oversized message would still be delivered — a few megabytes
   * lighter and corrupt. The run stays poisoned until the frame that terminates it.
   */
  private readonly poisoned = new Set<string>()
  private readonly maxBytes: number
  constructor(maxBytes = 8 * 1024 * 1024) {
    this.maxBytes = maxBytes
  }

  /** Returns the complete message, or null while more is still to come (or once the run overflowed). */
  push(id: string, data: string, more?: boolean): string | null {
    if (typeof data !== "string") {
      // A malformed non-string chunk would turn `size` into NaN (or negative) and disable maxBytes forever.
      this.parts.delete(id)
      this.sizes.delete(id)
      if (more) this.poisoned.add(id)
      return null
    }
    if (this.poisoned.has(id)) {
      if (!more) this.poisoned.delete(id)
      return null
    }
    const size = (this.sizes.get(id) ?? 0) + data.length
    if (size > this.maxBytes) {
      this.parts.delete(id)
      this.sizes.delete(id)
      if (more) this.poisoned.add(id)
      return null
    }
    if (!more) {
      const held = this.parts.get(id)
      if (!held) return data
      this.parts.delete(id)
      this.sizes.delete(id)
      held.push(data)
      return held.join("")
    }
    const held = this.parts.get(id) ?? []
    held.push(data)
    this.parts.set(id, held)
    this.sizes.set(id, size)
    return null
  }

  forget(id: string): void {
    this.parts.delete(id)
    this.sizes.delete(id)
    this.poisoned.delete(id)
  }
}

function isHeaderList(value: unknown): value is Array<[string, string]> {
  if (!Array.isArray(value)) return false
  for (const pair of value) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || typeof pair[1] !== "string") return false
  }
  return true
}

export function parseFrame(raw: string): RelayFrame | null {
  try {
    const value = JSON.parse(raw) as Record<string, unknown>
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null
    if (typeof value.t !== "string" || typeof value.id !== "string") return null
    switch (value.t) {
      case "req":
        if (typeof value.method !== "string" || typeof value.url !== "string" || !isHeaderList(value.headers)) return null
        if (value.body !== undefined && typeof value.body !== "string") return null
        return value as unknown as RelayFrame
      case "res":
        if (typeof value.status !== "number" || !Number.isInteger(value.status) || value.status < 100 || value.status > 599) return null
        if (!isHeaderList(value.headers) || typeof value.end !== "boolean") return null
        if (value.body !== undefined && typeof value.body !== "string") return null
        return value as unknown as RelayFrame
      case "res-chunk":
        if (typeof value.data !== "string") return null
        return value as unknown as RelayFrame
      case "res-end":
        if (value.aborted !== undefined && typeof value.aborted !== "boolean") return null
        return value as unknown as RelayFrame
      case "ws-open":
        if (typeof value.url !== "string" || !isHeaderList(value.headers)) return null
        return value as unknown as RelayFrame
      case "ws-ack":
        if (typeof value.ok !== "boolean") return null
        if (value.status !== undefined && (typeof value.status !== "number" || !Number.isInteger(value.status))) return null
        return value as unknown as RelayFrame
      case "ws-msg":
        if (typeof value.data !== "string") return null
        if (value.binary !== undefined && typeof value.binary !== "boolean") return null
        if (value.more !== undefined && typeof value.more !== "boolean") return null
        return value as unknown as RelayFrame
      case "ws-close":
        if (value.code !== undefined && (typeof value.code !== "number" || !Number.isInteger(value.code))) return null
        return value as unknown as RelayFrame
      case "ping":
      case "pong":
      case "req-cancel":
      case "replaced":
        return value as unknown as RelayFrame
      default:
        return null
    }
  } catch {
    return null
  }
}

export const serializeFrame = (frame: RelayFrame): string => JSON.stringify(frame)

/**
 * The board's keep-alive, byte-for-byte.
 *
 * These are CONSTANT STRINGS rather than frames built at the call site because the relay registers
 * them with workerd's WebSocket auto-response, which matches the request EXACTLY and answers without
 * waking the Durable Object. A ping serialized with different key order would wake the object on
 * every beat — the precise cost the auto-response exists to avoid — so both ends must send these
 * bytes, not their own serialization of an equivalent frame.
 */
export const RELAY_KEEPALIVE_PING = serializeFrame({ t: "ping", id: "keepalive" })
export const RELAY_KEEPALIVE_PONG = serializeFrame({ t: "pong", id: "keepalive" })

/**
 * The handshake a board presents when it dials in.
 *
 * Signed with the SAME identity that claimed the name, so the relay can prove the connection belongs to
 * whoever owns it without holding any secret of its own. `issuedAt` bounds a replay the way a claim does.
 *
 * HYBRID since 2026-12-04 (claim.ts says why): `sig` is Ed25519 alone over relayHandshakeInput, which a
 * relay from before reads, and `hybridSig` (Ed25519) and `pqSig` (ML-DSA-65) both sign
 * relayHybridHandshakeInput. The ML-DSA public key is not sent: the relay reads the one the registrar
 * bound to the name, and a name with one bound takes no handshake without both.
 */
export interface RelayHandshake {
  v: number
  name: string
  pubkey: string
  issuedAt: number
  sig: string
  hybridSig?: string
  pqSig?: string
}

/**
 * The close code the relay gives a board that proved only Ed25519 for a name that now needs the ML-DSA
 * half too: its name was bound by a hybrid claim, or ED25519_ONLY_CUTOFF_MS has passed. A board that can
 * sign hybrid simply reconnects; one from before cannot, and its next claim says to update.
 */
export const RELAY_CLOSE_POST_QUANTUM_REQUIRED = 4426

/**
 * What the relay says when it closes a board's socket because another connection of the SAME key took the
 * name over. A board from before 2026-12-22 compares the whole reason with these words, so they stay as they are.
 */
export const RELAY_REPLACED_REASON = "replaced by a newer connection"

/**
 * The query parameter (`=1`) by which a board dialing in asks to be told WHICH connection replaced it.
 *
 * The board that just redialed and the board whose copied key just dialed in from elsewhere are closed with
 * the same words, and the first is routine: a laptop wakes, the board gives up on its old socket and opens
 * another, and the old one then hears it was replaced. So the relay adds the replacing handshake's `issuedAt`
 * for a board that asks. It is proof, not a hint: the relay takes each `issuedAt` from a key once
 * (Board.fetch in packages/relay/src/worker.ts), so when this board's own dial with that value was let in,
 * no other connection can have had it.
 */
export const RELAY_REPLACED_BY_PARAM = "replaced-by"

/** The close reason, naming the handshake that replaced the socket when its board asked for that. */
export function relayReplacedReason(by?: number): string {
  return by === undefined ? RELAY_REPLACED_REASON : `${RELAY_REPLACED_REASON}: ${by}`
}

/** Reads relayReplacedReason, null for any other reason. A name it cannot read counts as none given. */
export function parseRelayReplacedReason(reason: unknown): { by?: number } | null {
  if (typeof reason !== "string" || !reason.startsWith(RELAY_REPLACED_REASON)) return null
  const named = /^: (.*)$/.exec(reason.slice(RELAY_REPLACED_REASON.length))
  return named ? parseRelayReplacer(named[1]!) : {}
}

/** Reads the `issuedAt` a `replaced` frame or a close reason names, leaving out one that is not a time. */
export function parseRelayReplacer(by: string): { by?: number } {
  return /^\d{1,16}$/.test(by) ? { by: Number(by) } : {}
}

/**
 * The exact bytes a handshake signs. Fixed order, and no field can contain the separator.
 *
 * Typed to a concrete ArrayBuffer because Web Crypto's `BufferSource` will not take the default
 * `Uint8Array<ArrayBufferLike>` — that also admits a SharedArrayBuffer, which these APIs reject.
 */
export function relayHandshakeInput(name: string, pubkey: string, issuedAt: number): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(
    ["frizz-relay", `v${RELAY_PROTOCOL_VERSION}`, name, pubkey, String(issuedAt)].join(":")
  )
}

/** The bytes BOTH keys sign on a hybrid handshake: the board's two keys and the moment, under a prefix of its own. */
export function relayHybridHandshakeInput(name: string, pubkey: string, pqFingerprint: string, issuedAt: number): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(["frizz-relay-hybrid", "v1", name, pubkey, pqFingerprint, String(issuedAt)].join(":"))
}

/**
 * What a device signed in through the Frizz relay may do, as the owner chose in the R pane: everything a
 * tab on the machine can do short of what stays the machine's (server remote-gate.ts), or read the board
 * and pick listed options on cards. Unset means full control.
 */
export type RelayAccess = "full" | "read-and-answer"

/**
 * Whether a relayed request is a page load (the browser navigating), from its method and headers. Every
 * browser Frizz supports sends `Sec-Fetch-Mode`; `Accept` covers one that does not.
 */
export function isNavigation(method: string, headers: Iterable<[string, string]>): boolean {
  if (method.toUpperCase() !== "GET") return false
  let accept = ""
  for (const [name, value] of headers) {
    const lower = name.toLowerCase()
    if (lower === "sec-fetch-mode") return value === "navigate"
    if (lower === "accept") accept = value
  }
  return accept.includes("text/html")
}
