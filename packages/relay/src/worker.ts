import {
  ED25519_ONLY_CUTOFF_MS,
  importClaimPublicKey,
  importPostQuantumPublicKey,
  isNavigation,
  postQuantumFingerprint,
  RELAY_CLOSE_POST_QUANTUM_REQUIRED,
  relayHybridHandshakeInput,
  verifyEd25519,
  verifyPostQuantum,
  relayUnavailableHeaders,
  relayUnavailablePage,
  type RelayUnavailableKind,
  RELAY_KEEPALIVE_PING,
  RELAY_KEEPALIVE_PONG,
  RELAY_MAX_VISITOR_BODY,
  relayHandshakeInput,
  type RelayHandshake,
  RELAY_REPLACED_BY_PARAM,
  RELAY_BOARD_OFFLINE_TEXT,
  RELAY_OWNERSHIP_CHANGED_TEXT,
} from "@frizz/shared"
import { BoardSocket, closeReplaced, RelayFailure } from "./board-socket.ts"
import { CLAIMED_AT_HEADER, headersForBoard, headersForVisitor, ISSUED_HEADER, keyTagOf, OWNER_HEADER } from "./visitor-headers.ts"

/**
 * The relay: one wildcard hostname in front of every board.
 *
 * `*.frizz.sh` resolves here. A board dials in over a WebSocket and holds it open; a visitor's request
 * for that board's hostname is routed to the Durable Object holding that socket and framed down it.
 * No per-user DNS record and no per-user tunnel, which is what removes the 200-name ceiling the
 * tunnel design could never get past.
 *
 * WE ARE ON THE DATA PATH HERE, unlike the registrar. That is the trade this design makes deliberately:
 * unlimited names cost us the traffic. The visitor still meets Frizz's own single-use access gate on
 * the far side, but the credential that gate checks crosses this hop, so the relay is trusted with it.
 * Every byte passes through here in plaintext: the access code as it is redeemed, the session cookie on
 * every request after it, and everything the board shows that session. So whoever controls this Worker
 * can act as any device signed in behind it: between 2026-09-21 and 2026-10-08 a stolen Cloudflare token
 * was used to deploy a build of this file that copied all of that out and drove a board with a copied
 * cookie. Deploys go through CI only (packages/relay/README.md), and plans/blind-relay.md is the design
 * that takes the plaintext away from this hop.
 *
 * WHAT THAT ACTING REACHES IS THE BOARD'S CALL, not this file's. By default a session may do what a tab on
 * the machine can, and an owner can limit one to reading the board and picking listed options on question
 * cards (packages/server/src/remote-gate.ts). Only the machine can change that. The board's relay agent
 * dials a listener on which every request is public, so no frame can claim to be local.
 */

export interface RelayEnv {
  BOARD: DurableObjectNamespace
  /** The apex boards hang off, e.g. `frizz.sh`. A hostname outside it is not ours to serve. */
  FRIZZ_ZONE: string
  /** Registry written by the registrar: `claim:<name>` → the record naming the owning pubkey. */
  CLAIMS: { get(key: string): Promise<string | null> }
}

/** How long a handshake may sit before the relay stops believing it. Matches the claim protocol. */
const HANDSHAKE_MAX_AGE_MS = 5 * 60_000

/** The answer for a body past RELAY_MAX_VISITOR_BODY (@frizz/shared relay-protocol.ts, which has why). */
const tooLarge = () =>
  new Response("That request is larger than a Frizz board accepts.", {
    status: 413,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  })

/** The request body, or null once it passes `limit` bytes; the rest is never read. */
async function readAtMost(request: Request, limit: number): Promise<Uint8Array | null> {
  if (Number(request.headers.get("content-length") ?? "0") > limit) return null
  if (!request.body) return new Uint8Array(0)
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const next = await reader.read()
    if (next.done) break
    size += next.value.byteLength
    if (size > limit) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(next.value)
  }
  const joined = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    joined.set(chunk, at)
    at += chunk.byteLength
  }
  return joined
}

/** The label to the left of the zone, or null when the host is not one of ours. */
export function boardNameFor(hostname: string, zone: string): string | null {
  const suffix = `.${zone}`
  if (!hostname.endsWith(suffix)) return null
  const name = hostname.slice(0, -suffix.length)
  // One level only: Universal SSL covers `*.frizz.sh` and nothing deeper, so `a.b.frizz.sh` would
  // arrive with a certificate error anyway and must not be treated as a board.
  return name.length > 0 && !name.includes(".") ? name : null
}

/** The keys the registrar recorded for a name: Ed25519 always, and ML-DSA-65 once a hybrid claim bound it. */
export interface OwnerKeys {
  pubkey: string
  /** base64url of the raw ML-DSA-65 public key, once bound. */
  pq?: string
}

/**
 * Is this handshake signed by the keys that own the name?
 *
 * The relay holds no secret of its own — it reads the public keys the REGISTRAR recorded and checks the
 * signatures against them. So a board proves itself with the same identity that claimed the name, and a
 * relay compromise leaks no credential capable of taking anyone's hostname.
 *
 * A name with an ML-DSA key bound takes only a hybrid handshake: both `hybridSig` (Ed25519) and `pqSig`
 * (ML-DSA-65) over relayHybridHandshakeInput. One without takes Ed25519 alone (`sig`) until
 * ED25519_ONLY_CUTOFF_MS, and nothing after it. `sig` is checked either way: it costs one verify, and a
 * handshake that carries a bad one is not a board's.
 */
export async function handshakeAccepted(
  handshake: unknown,
  owner: OwnerKeys | null,
  now: number
): Promise<boolean> {
  if (typeof handshake !== "object" || handshake === null) return false
  const candidate = handshake as Partial<RelayHandshake>
  if (
    typeof candidate.name !== "string" ||
    typeof candidate.pubkey !== "string" ||
    typeof candidate.sig !== "string" ||
    typeof candidate.issuedAt !== "number"
  ) {
    return false
  }
  // The key must be the one on record. Without this any well-formed self-signed handshake would be
  // accepted, and a board could serve a name it never claimed.
  if (!owner || candidate.pubkey !== owner.pubkey) return false
  if (!Number.isFinite(candidate.issuedAt) || Math.abs(now - candidate.issuedAt) > HANDSHAKE_MAX_AGE_MS) return false
  if (!owner.pq && now >= ED25519_ONLY_CUTOFF_MS) return false

  const key = await importClaimPublicKey(candidate.pubkey)
  if (!key) return false
  if (!(await verifyEd25519(key, candidate.sig, relayHandshakeInput(candidate.name, candidate.pubkey, candidate.issuedAt)))) return false
  if (!owner.pq) return true

  if (typeof candidate.hybridSig !== "string" || typeof candidate.pqSig !== "string") return false
  const pqKey = await importPostQuantumPublicKey(owner.pq)
  if (!pqKey) return false
  const input = relayHybridHandshakeInput(candidate.name, candidate.pubkey, await postQuantumFingerprint(owner.pq), candidate.issuedAt)
  const [edOk, pqOk] = await Promise.all([verifyEd25519(key, candidate.hybridSig, input), verifyPostQuantum(pqKey, candidate.pqSig, input)])
  return edOk && pqOk
}

/**
 * The one string that names a name's owner inside the relay: the Ed25519 key, then `.` and the ML-DSA key's
 * fingerprint once one is bound (`.` is not base64url, so it cannot be part of either). The Durable Object
 * compares boards by it, so binding a key, or a GitHub take-back that binds another, makes every board
 * attached under the old string prove itself again.
 */
export async function relayOwnerId(owner: OwnerKeys): Promise<string> {
  return owner.pq ? `${owner.pubkey}.${await postQuantumFingerprint(owner.pq)}` : owner.pubkey
}

/** Did the board behind this owner id prove an ML-DSA key? */
export const provedPostQuantum = (ownerId: string): boolean => ownerId.includes(".")

/**
 * How the board's answer is handed to the visitor.
 *
 * THE BODY IS PASSED THROUGH AS THE BOARD ENCODED IT. Workers treat a `content-encoding` header on a
 * constructed Response as an instruction: in the default "automatic" mode the runtime compresses the
 * body to match it. The board already did — index.html and every asset arrive here brotli-encoded,
 * because Cloudflare advertises `accept-encoding: gzip, br` to the board whatever the phone asked for
 * — so the edge compressed them a second time, the browser undid one layer, and a phone that scanned
 * the access link rendered raw brotli as text (2026-09-20). "manual" says the body is already what the
 * header claims. It is set only when the board declared an encoding, so a plain body keeps the edge's
 * own compression for a client that accepts it.
 */
export function visitorResponseInit(status: number, headers: Array<[string, string]>): ResponseInit {
  const encoded = headers.some(([name, value]) => name.toLowerCase() === "content-encoding" && value.trim().toLowerCase() !== "identity")
  return encoded ? { status, headers, encodeBody: "manual" } : { status, headers }
}

/**
 * The relay's own answer when it cannot serve a request: for a page load, a page that says which and, unless
 * the name is unclaimed, loads the board again by itself (relayUnavailablePage); plain text for anything else,
 * which the app reads as a failed request.
 */
function unavailable(request: Request, status: number, text: string, kind: RelayUnavailableKind): Response {
  if (isNavigation(request.method, request.headers)) {
    return new Response(relayUnavailablePage(kind, new URL(request.url).hostname), { status, headers: relayUnavailableHeaders() })
  }
  return new Response(text, {
    status,
    headers: { "cache-control": "no-store", "x-content-type-options": "nosniff", "content-type": "text/plain; charset=utf-8" },
  })
}

/** Statuses the Fetch spec forbids a body on; `new Response(body, { status })` throws for them. */
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([101, 204, 205, 304])

/** The owning keys and claim epoch recorded for a name, or null if unclaimed. */
export async function ownerRecordFor(env: RelayEnv, name: string): Promise<(OwnerKeys & { claimedAt: number }) | null> {
  const raw = await env.CLAIMS.get(`claim:${name}`)
  if (!raw) return null
  try {
    const record = JSON.parse(raw) as { pubkey?: unknown; claimedAt?: unknown; pq?: unknown }
    if (typeof record.pubkey !== "string") return null
    const claimedAt = typeof record.claimedAt === "number" && Number.isFinite(record.claimedAt) ? record.claimedAt : 0
    // A `pq` that is there but not a string is not read as absent: that would let Ed25519 alone back in.
    if (record.pq !== undefined && typeof record.pq !== "string") return null
    return { pubkey: record.pubkey, claimedAt, ...(typeof record.pq === "string" ? { pq: record.pq } : {}) }
  } catch {
    return null
  }
}

/** The owning pubkey the registrar recorded for a name, or null if the name is unclaimed. */
export async function ownerPubkeyFor(env: RelayEnv, name: string): Promise<string | null> {
  return (await ownerRecordFor(env, name))?.pubkey ?? null
}

/** One board's Durable Object: it holds the socket and answers visitors from it. */
/** What a socket is, once the Durable Object has forgotten everything else about it. */
interface SocketRole {
  role: "board" | "visitor"
  /** The nested-session id, for a visitor. */
  id?: string
  /** The key a board proved itself with, so a woken object still knows whose board it holds. */
  pubkey?: string
  /** When the board's handshake was signed. Strictly increasing per key, so it says which socket is newest. */
  issuedAt?: number
  /** The board asked to be told which connection replaced it: see RELAY_REPLACED_BY_PARAM. */
  namesReplacer?: true
}

/** `WebSocket.readyState` for a socket that is open: neither connecting, nor closing, nor closed. */
const WEBSOCKET_OPEN = 1

/** Where the Durable Object keeps the newest handshake it accepted from a key (`Board.fetch`). */
const handshakeKey = (pubkey: string) => `handshake-issued:${pubkey}`
/** Monotonic owner epoch persisted in DO storage so a PoP with stale KV cache cannot kick the new owner. */
const OWNER_EPOCH_KEY = "owner-epoch"
/** Max queued TransformStream chunks before aborting a slow-reading visitor stream to bound DO memory. */
const MAX_QUEUED_STREAM_CHUNKS = 32
/** Close codes a Close frame may not carry: no status, an abnormal end, a failed TLS handshake. */
const RESERVED_CLOSE_CODES: ReadonlySet<number> = new Set([1004, 1005, 1006, 1015])

export class Board {
  private readonly relay = new BoardSocket({
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  })
  /**
   * One adapter per live socket, and never a second for the same one.
   *
   * BoardSocket compares adapters by IDENTITY, so a freshly built object with the same methods matches
   * nothing: detach would no-op and the board would read as connected forever after it had gone.
   */
  private readonly adapters = new WeakMap<WorkerWebSocket, { send: (data: string) => void; close: (code?: number, reason?: string) => void }>()
  private restored = false
  /**
   * The board socket attached now, and the key it proved itself with. A name can change keys while its
   * board stays connected (a lapse and a new claim, or an account taking its name back), and the relay
   * checks the key only when a board dials in, so every visitor request compares this with the owner the
   * Worker just read, and a board whose key no longer owns the name is closed before it is asked anything.
   * Until 2026-11-12 the old board kept answering, and was handed the next visitor's session cookie.
   */
  private board: { ws: WorkerWebSocket; pubkey: string | null } | null = null

  private readonly state: DurableObjectState
  /** The clock ED25519_ONLY_CUTOFF_MS is read against. A field so a test can stand on either side of it. */
  clock: () => number = () => Date.now()

  constructor(state: DurableObjectState) {
    this.state = state
    // The board's keep-alive is answered by the RUNTIME, not by this object: an exact-match
    // auto-response works while the object is hibernated and does not wake it. Answering in
    // webSocketMessage instead would bill a wake per beat — thousands a day per idle board.
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair(RELAY_KEEPALIVE_PING, RELAY_KEEPALIVE_PONG))
  }

  private adapterFor(ws: WorkerWebSocket) {
    const existing = this.adapters.get(ws)
    if (existing) return existing
    const adapter = {
      send: (data: string | Uint8Array<ArrayBuffer>) => ws.send(data),
      close: (code?: number, reason?: string) => ws.close(code, reason),
    }
    this.adapters.set(ws, adapter)
    return adapter
  }

  private roleOf(ws: WorkerWebSocket): SocketRole | null {
    try {
      return (ws.deserializeAttachment() as SocketRole | null) ?? null
    } catch {
      return null
    }
  }

  /**
   * Pick up the sockets that outlived a hibernation.
   *
   * A woken Durable Object is a FRESH instance: `relay`'s pending requests and nested sessions are
   * gone, even though the sockets themselves survived. So the board's socket is re-attached, and every
   * visitor socket is closed — its session existed only in the memory that was just discarded, and a
   * pane that looks live while typing into nothing is the worst of the available outcomes. Both ends
   * already reconnect on their own.
   */
  private restore(): void {
    if (this.restored) return
    this.restored = true
    // THE NEWEST OPEN BOARD SOCKET, AND ONLY IT. `getWebSockets` also lists a socket this object closed
    // whose far end never answered the close: it sits in CLOSING for as long as its connection lingers.
    // Every board reconnect leaves one, because the socket the relay closes as "replaced" is one the
    // board has already given up on. Attaching each board socket in the order listed made the LAST one
    // current and closed the others as "replaced by a newer connection", so when a stale socket came last
    // the wake closed the live board and sent the visitor's request into the corpse: "The board did not
    // answer", the first time a phone opened the board after a pause (2026-11-16, seen on the live relay
    // as a 504 and a board told it had been displaced, with no other connection anywhere).
    const boards: Array<{ ws: WorkerWebSocket; role: SocketRole }> = []
    const visitors: string[] = []
    for (const ws of this.state.getWebSockets()) {
      const role = this.roleOf(ws)
      if (role?.role !== "board") {
        if (role?.role === "visitor" && role.id) visitors.push(role.id)
        try {
          ws.close(1012, "the relay restarted")
        } catch {
          // Already gone.
        }
        continue
      }
      if (ws.readyState === WEBSOCKET_OPEN) boards.push({ ws, role })
    }
    // The handshake's issuedAt orders them: the relay takes only a strictly newer one from a key.
    boards.sort((a, b) => (a.role.issuedAt ?? 0) - (b.role.issuedAt ?? 0))
    const newest = boards.at(-1)
    if (newest) {
      this.relay.attach(this.adapterFor(newest.ws), newest.role.pubkey ?? null)
      this.board = { ws: newest.ws, pubkey: newest.role.pubkey ?? null }
      // The board still holds a terminal for each visitor just closed. Its visitor may never answer the
      // close, so the close event that would tell the board may never come.
      for (const id of visitors) this.relay.closeWebSocket(id)
    }
    // Each older one is told of the connection that followed IT, which need not be the newest.
    for (const [index, { ws, role }] of boards.slice(0, -1).entries()) {
      closeReplaced(this.adapterFor(ws), role.namesReplacer && boards[index + 1]!.role.issuedAt)
    }
  }

  /** A frame from a socket this instance may never have seen accepted. */
  webSocketMessage(ws: WorkerWebSocket, message: string | ArrayBuffer): void {
    this.restore()
    const role = this.roleOf(ws)
    // Heard only from the board attached now: see BoardSocket.handleFrame.
    if (role?.role === "board" && typeof message === "string") this.relay.handleFrame(message, this.adapterFor(ws))
    else if (role?.role === "visitor" && role.id) this.relay.sendWebSocketMessage(role.id, typeof message === "string" ? message : new Uint8Array(message))
  }

  async webSocketClose(ws: WorkerWebSocket, code?: number, reason?: string): Promise<void> {
    this.restore()
    // ANSWER THE CLOSE (2026-11-17). Cloudflare's docs say the runtime has replied to a Close frame itself
    // since compatibility date 2026-04-07, but on the live relay it did not, for a board's socket and with
    // any code: the far end sat in CLOSING until the edge cut the connection about 10s later (1006), and a
    // board that closed its own socket could not redial until then. Their docs call this reply safe either way.
    try {
      ws.close(code !== undefined && code >= 1000 && code < 5000 && !RESERVED_CLOSE_CODES.has(code) ? code : 1000, reason ?? "")
    } catch {
      // Already closed.
    }
    const role = this.roleOf(ws)
    if (role?.role === "board") {
      if (this.board?.ws === ws) {
        this.board = null
        this.relay.detach(this.adapterFor(ws))
        return
      }
      // CLOSED BEFORE THIS INSTANCE HELD IT: the close is what woke the object, and restore() skipped a socket
      // already closed. Cloudflare cuts a hibernated board's socket that way, and the board is back within
      // seconds, so a visitor in the gap waits for it rather than being told it is not running. Only the
      // board's latest socket counts: an older one closing late says nothing about the board.
      if (this.board || !role.pubkey || role.issuedAt === undefined) return
      const latest = await this.state.storage.get<number>(handshakeKey(role.pubkey))
      if (latest === role.issuedAt) this.relay.noteLost()
    }
    else if (role?.role === "visitor" && role.id) this.relay.closeWebSocket(role.id)
  }

  async webSocketError(ws: WorkerWebSocket): Promise<void> {
    await this.webSocketClose(ws)
  }

  /**
   * Close the attached board if its key is not the name's owner now. A board attached before 2026-11-12
   * carries no key and is closed too, once: it reconnects within a second and proves itself again.
   *
   * POST-QUANTUM (2026-12-04). The owner is a relayOwnerId, so a name whose ML-DSA key was bound since this
   * board attached with Ed25519 alone has a different owner now, and the board is closed: nothing here can
   * tell the real board from one that forged its Ed25519 signature. Past ED25519_ONLY_CUTOFF_MS a board
   * that proved Ed25519 alone is closed whatever the name. Either way it is told so with
   * RELAY_CLOSE_POST_QUANTUM_REQUIRED rather than 4003, which says the name moved to another key: a
   * current board reconnects with both signatures, and one from before learns at its next claim to update.
   */
  private dropBoardUnlessOwner(owner: string | null, now = this.clock()): void {
    const board = this.board
    if (!board) return
    const owned = owner !== null && board.pubkey === owner
    const edOnly = board.pubkey !== null && !provedPostQuantum(board.pubkey)
    if (owned && !(edOnly && now >= ED25519_ONLY_CUTOFF_MS)) return
    // The same Ed25519 key, now owning the name with an ML-DSA key it never proved: the board must prove both.
    const needsPostQuantum = edOnly && (owned || (owner !== null && owner.startsWith(`${board.pubkey}.`)))
    this.board = null
    this.relay.retire(this.adapterFor(board.ws), needsPostQuantum ? "the board must prove a post-quantum key" : "the board's key changed")
    try {
      if (needsPostQuantum) board.ws.close(RELAY_CLOSE_POST_QUANTUM_REQUIRED, "this name now needs a post-quantum signature; update Frizz")
      else board.ws.close(4003, "this name now belongs to another key")
    } catch {
      // Already gone.
    }
  }

  /** The newest claim epoch this object has seen, and the owner it named: see the guard in fetch. */
  private storedEpoch(): Promise<{ pubkey: string; claimedAt: number } | undefined> {
    return this.state.storage.get<{ pubkey: string; claimedAt: number }>(OWNER_EPOCH_KEY)
  }

  async fetch(request: Request): Promise<Response> {
    this.restore()
    const url = new URL(request.url)
    // Set by the Worker on every request it forwards, after reading the registry: never a visitor's.
    const owner = request.headers.get(OWNER_HEADER)
    const claimedAtRaw = request.headers.get(CLAIMED_AT_HEADER)
    const claimedAt = claimedAtRaw !== null && claimedAtRaw !== "" ? Number(claimedAtRaw) : undefined
    const isUpgrade = request.headers.get("upgrade")?.toLowerCase() === "websocket"

    // Guard against stale KV edge caches (up to 60s): once this DO has observed a strictly newer
    // `claimedAt` epoch, refuse any older epoch from another PoP so an evicted key can neither kick the
    // new owner (`4003`) nor re-attach and capture visitor traffic.
    const epoch = owner && claimedAt !== undefined && Number.isFinite(claimedAt) ? claimedAt : undefined
    if (owner && epoch !== undefined) {
      const stored = await this.storedEpoch()
      if (stored && epoch < stored.claimedAt) {
        if (url.pathname === "/_relay/connect" && isUpgrade) {
          return new Response("handshake rejected: stale claim", { status: 401, headers: { "x-content-type-options": "nosniff" } })
        }
        return unavailable(request, 503, RELAY_OWNERSHIP_CHANGED_TEXT, "not-answering")
      }
      if (!stored || epoch > stored.claimedAt || (epoch === stored.claimedAt && stored.pubkey !== owner)) {
        await this.state.storage.put(OWNER_EPOCH_KEY, { pubkey: owner, claimedAt: epoch })
      }
    }

    // The board dialling in. The Worker has checked its handshake against the owner already.
    if (url.pathname === "/_relay/connect" && isUpgrade) {
      if (!owner) return new Response("handshake rejected", { status: 401, headers: { "x-content-type-options": "nosniff" } })
      // A HANDSHAKE IS SPENT ON USE (2026-11-12). It rides in the connect URL and is good for five minutes, so
      // anyone who saw one URL (a TLS-inspecting proxy, a log of request URLs) could connect as the board as
      // often as they liked, each time replacing it, and answer its visitors: one captured URL answered 74 of
      // a signed-in phone's 75 requests on local workerd (security review 2, finding 4). Each connect signs a
      // fresh one (connectRelay), so only a strictly newer one than the last accepted from that key is taken.
      // Storage calls hold the object's input gate, so two connects with one handshake cannot both pass.
      const issuedAt = Number(request.headers.get(ISSUED_HEADER))
      if (!Number.isFinite(issuedAt)) return new Response("handshake rejected", { status: 401, headers: { "x-content-type-options": "nosniff" } })
      const last = (await this.state.storage.get<number>(handshakeKey(owner))) ?? 0
      if (issuedAt <= last) return new Response("handshake already used", { status: 401, headers: { "x-content-type-options": "nosniff" } })
      await this.state.storage.put(handshakeKey(owner), issuedAt)

      const pair = new WebSocketPair()
      const server = pair[1]!
      // HIBERNATION, not `accept()`. A socket accepted the ordinary way is bound to the request that
      // opened it, and production tears that context down: every connect threw "Network connection
      // lost" and the board reconnected about twice a second, forever. `wrangler dev` does not
      // reproduce it, which is why the whole local suite stayed green through it.
      this.state.acceptWebSocket(server, ["board"])
      const namesReplacer = url.searchParams.get(RELAY_REPLACED_BY_PARAM) === "1"
      server.serializeAttachment({ role: "board", pubkey: owner, issuedAt, ...(namesReplacer ? { namesReplacer } : {}) } satisfies SocketRole)
      // A board of ANOTHER key is told the name moved (4003), not that it was replaced: "replaced" tells its
      // operator their key may have been copied.
      this.dropBoardUnlessOwner(owner)
      const asked = this.board !== null && this.roleOf(this.board.ws)?.namesReplacer === true
      this.relay.attach(this.adapterFor(server), owner, asked ? issuedAt : undefined)
      this.board = { ws: server, pubkey: owner }
      return new Response(null, { status: 101, webSocket: pair[0]! })
    }

    this.dropBoardUnlessOwner(owner)
    // A board whose socket went a moment ago is nearly always back within a second or two, and a visitor
    // who arrived in that gap waits for it rather than being told it is not running (BOARD_RETURN_GRACE_MS).
    if (!this.relay.connected) {
      await this.relay.whenConnected()
      // THE EPOCH AGAIN, AFTER THE WAIT. The guard above weighed this request's claim before it waited, and
      // the board that dialled in during the wait can have proved a newer one, from a colo that has the
      // claim already while this request's still caches the one before. The request is the stale one
      // then, and judged by its owner below it would close the rightful board with 4003: the first launch
      // that bound a machine's ML-DSA key was closed that way on 2026-12-08 (colinhacks/frizz#259).
      if (epoch !== undefined) {
        const stored = await this.storedEpoch()
        if (stored && epoch < stored.claimedAt) return unavailable(request, 503, RELAY_OWNERSHIP_CHANGED_TEXT, "not-answering")
      }
    }
    // AND THE OWNER AGAIN, AFTER THE WAIT. The board that dialled in during it proved a key when it
    // connected, but KV is eventually consistent, so it can be the name's previous key, let back in by a colo
    // still caching the old claim. Sending this visitor's request to it hands it their session cookie.
    this.dropBoardUnlessOwner(owner)
    const boardHere = this.relay.connected
    const boardKey = this.board?.pubkey ?? null
    const keyTag = keyTagOf(boardKey ?? "")

    // A visitor's WebSocket — a terminal. The board opens its own end locally and the two are linked
    // frame by frame. Without this a relayed board renders and streams but cannot be worked in, which
    // is most of what Frizz is for.
    if (isUpgrade) {
      if (!boardHere) return new Response("This Frizz board is not running right now.", { status: 502, headers: { "x-content-type-options": "nosniff" } })
      const pair = new WebSocketPair()
      const visitor = pair[1]!
      this.state.acceptWebSocket(visitor, ["visitor"])
      const id = await this.relay.openWebSocket({ url: url.toString(), headers: headersForBoard([...request.headers], keyTag) }, this.adapterFor(visitor))
      if (!id) {
        // Refuse the upgrade outright rather than accepting a socket that will never carry anything.
        // A terminal pane that opens and stays silent is far harder to diagnose than one that fails.
        try {
          visitor.close(1011, "the board did not open a terminal")
        } catch {
          // Already gone.
        }
        return new Response("The board did not open a terminal.", { status: 502, headers: { "x-content-type-options": "nosniff" } })
      }
      // The id has to ride ON the socket: after a wake this instance has no map to look it up in.
      visitor.serializeAttachment({ role: "visitor", id } satisfies SocketRole)
      return new Response(null, { status: 101, webSocket: pair[0]! })
    }

    if (!boardHere) {
      // The name exists but nothing is serving it. Said plainly, because "this board is offline" is a
      // different problem from "no such board" and the visitor can act on one of them.
      return unavailable(request, 502, RELAY_BOARD_OFFLINE_TEXT, "offline")
    }

    const body = await readAtMost(request, RELAY_MAX_VISITOR_BODY)
    if (body === null) return tooLarge()
    // A stream, so an SSE response reaches the visitor as it is produced rather than when it ends —
    // which for the board's event feed is never.
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
    const writer = writable.getWriter()
    // A visitor that hangs up cancels the readable, and the write after that rejects. The chunk
    // AFTER that one then throws, which BoardSocket reads as "drop this request and tell the board
    // to abort" — the only signal there is, because a TransformStream reports a gone reader no
    // earlier than the next write. Also cap queued chunks so a slow reader cannot OOM the DO.
    let visitorGone = false
    let queuedChunks = 0

    try {
      const response = await this.relay.request(
        {
          method: request.method,
          url: url.toString(),
          headers: headersForBoard([...request.headers], keyTag),
          ...(body.byteLength > 0 ? { body } : {}),
        },
        {
          push: (chunk) => {
            if (visitorGone) throw new Error("the visitor hung up")
            if (queuedChunks >= MAX_QUEUED_STREAM_CHUNKS) {
              visitorGone = true
              throw new Error("the visitor fell too far behind")
            }
            queuedChunks += 1
            void writer.write(chunk).then(
              () => { queuedChunks -= 1 },
              () => {
                queuedChunks -= 1
                visitorGone = true
              },
            )
          },
          // A body cut short ERRORS the visitor's response, which a browser neither shows as whole nor
          // caches. Closing it would hand over a short body that reads as complete (RelayedStream).
          end: (cut) => void (cut === undefined ? writer.close() : writer.abort(new Error(cut))).catch(() => {}),
        },
        boardKey
      )
      const responseHeaders = headersForVisitor(response.headers, keyTag)
      // No body to stream, so answer with none. A null-body status MUST — the Response constructor
      // throws on one given any body, even an empty stream, so a browser revalidating a page it still
      // holds (the back button, above all) got its 304 turned into a 504. And a whole answer that
      // happens to be empty (an empty 200, a HEAD, a redirect) would otherwise leave the visitor's
      // stream open, and the request loading, forever.
      if (NULL_BODY_STATUSES.has(response.status) || (response.end && response.body === null)) {
        void writer.close().catch(() => {})
        return new Response(null, visitorResponseInit(response.status, responseHeaders))
      }
      // Unary response: return the body directly without TransformStream overhead or unhandled rejections.
      if (response.end) {
        void writer.close().catch(() => {})
        return new Response(response.body as unknown as BodyInit, visitorResponseInit(response.status, responseHeaders))
      }
      // Streamed response that also carried an initial body chunk: write without closing the writer.
      if (response.body !== null) {
        queuedChunks += 1
        void writer.write(response.body).then(
          () => { queuedChunks -= 1 },
          () => {
            queuedChunks -= 1
            visitorGone = true
          },
        )
      }
      return new Response(readable, visitorResponseInit(response.status, responseHeaders))
    } catch (error) {
      void writer.close().catch(() => {})
      // The reason goes to the app, which reads the text, and only when the relay wrote it (RelayFailure):
      // anything else thrown here, such as the runtime refusing a header the board sent, is not repeated
      // to whoever asked. The page leaves the reason out (relayUnavailablePage).
      const reason = error instanceof RelayFailure ? error.message : "it sent an answer the relay could not pass on"
      return unavailable(request, 504, `The board did not answer: ${reason}`, "not-answering")
    }
  }
}

export default {
  async fetch(request: Request, env: RelayEnv): Promise<Response> {
    const url = new URL(request.url)
    const name = boardNameFor(url.hostname, env.FRIZZ_ZONE)
    if (!name) {
      // Name the host it refused. A bare "Not found" here is indistinguishable from an unclaimed name
      // and from a routing mistake, which is exactly the confusion worth spending a line to avoid.
      return new Response(`${url.hostname} is not a board name under ${env.FRIZZ_ZONE}.`, {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" },
      })
    }

    // NO SERVICE WORKER, EVER. Frizz registers none, and one registered by whoever served a name before
    // would sit between the next holder's page and its board, and see its sign-in link first. A browser asks
    // for a worker's script with `Service-Worker: script` and `Sec-Fetch-Dest: serviceworker`, so refusing
    // both here keeps any board from installing one.
    if (request.headers.has("service-worker") || request.headers.get("sec-fetch-dest")?.toLowerCase() === "serviceworker") {
      return new Response("Frizz boards do not register service workers.", {
        status: 403,
        headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" },
      })
    }
    if (Number(request.headers.get("content-length") ?? "0") > RELAY_MAX_VISITOR_BODY) return tooLarge()

    const ownerRecord = await ownerRecordFor(env, name)
    if (!ownerRecord) return unavailable(request, 404, "No Frizz board has claimed this name.", "unclaimed")
    const { claimedAt } = ownerRecord
    const owner = await relayOwnerId(ownerRecord)
    // The owner and its claim epoch ride to the Durable Object on every request, so it can drop a board
    // whose key it no longer is (Board.board) without letting a stale KV PoP kick a newer owner.
    const forwarded = new Headers(request.headers)
    forwarded.delete(ISSUED_HEADER)
    forwarded.set(OWNER_HEADER, owner)
    forwarded.set(CLAIMED_AT_HEADER, String(claimedAt))

    // A board dialling in proves itself BEFORE reaching the Durable Object, so an unproven socket
    // never occupies a name's object at all.
    if (url.pathname === "/_relay/connect") {
      const raw = url.searchParams.get("h")
      let handshake: unknown = null
      try {
        handshake = raw ? JSON.parse(atob(raw.replace(/-/g, "+").replace(/_/g, "/"))) : null
      } catch {
        handshake = null
      }
      if (!(await handshakeAccepted(handshake, ownerRecord, Date.now()))) {
        return new Response("handshake rejected", { status: 401, headers: { "x-content-type-options": "nosniff" } })
      }
      if ((handshake as RelayHandshake).name !== name) {
        return new Response("handshake is for a different name", { status: 401, headers: { "x-content-type-options": "nosniff" } })
      }
      forwarded.set(ISSUED_HEADER, String((handshake as RelayHandshake).issuedAt))
      return env.BOARD.get(env.BOARD.idFromName(name)).fetch(new Request(request, { headers: forwarded }))
    }

    // Enforce the streaming body cap in the stateless Worker before waking/buffering inside the DO, so
    // chunked oversized POSTs from strangers cannot exhaust the board's Durable Object memory.
    const isUpgrade = request.headers.get("upgrade")?.toLowerCase() === "websocket"
    const hasBody = !isUpgrade && request.method !== "GET" && request.method !== "HEAD" && request.body !== null
    if (hasBody) {
      const buffered = await readAtMost(request, RELAY_MAX_VISITOR_BODY)
      if (buffered === null) return tooLarge()
      forwarded.set("content-length", String(buffered.byteLength))
      return env.BOARD.get(env.BOARD.idFromName(name)).fetch(new Request(request.url, { method: request.method, headers: forwarded, body: buffered as unknown as BodyInit }))
    }

    return env.BOARD.get(env.BOARD.idFromName(name)).fetch(new Request(request, { headers: forwarded }))
  },
}
