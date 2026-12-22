import assert from "node:assert/strict"
import test from "node:test"
import {
  ED25519_ONLY_CUTOFF_MS,
  exportClaimPublicKey,
  generateClaimIdentity,
  postQuantumFingerprint,
  relayHandshakeInput,
  relayHybridHandshakeInput,
  RELAY_CLOSE_POST_QUANTUM_REQUIRED,
  toBase64Url,
  type ClaimIdentity,
  type RelayHandshake,
  parseFrame,
  serializeFrame,
  encodeBody,
  RELAY_REPLACED_BY_PARAM,
  relayReplacedReason,
} from "@frizz/shared"
import { Board, boardNameFor, handshakeAccepted, ownerPubkeyFor, ownerRecordFor, relayOwnerId, visitorResponseInit, type OwnerKeys, type RelayEnv } from "./worker.ts"
import { CLAIMED_AT_HEADER, ISSUED_HEADER, keyTagOf, OWNER_HEADER } from "./visitor-headers.ts"

/** After the cutoff, as every name will be soon: only a hybrid handshake counts. */
const NOW = 1_800_000_000_000
/** Inside the migration window, where a name not yet bound still takes Ed25519 alone. */
const BEFORE_CUTOFF = ED25519_ONLY_CUTOFF_MS - 60 * 60_000

/** A handshake as a board signs it: Ed25519 alone, and with the ML-DSA half too when the identity has one. */
async function signHandshake(name: string, identity: ClaimIdentity, issuedAt = NOW): Promise<RelayHandshake> {
  const pubkey = await exportClaimPublicKey(identity.publicKey)
  const sig = await crypto.subtle.sign({ name: "Ed25519" }, identity.privateKey, relayHandshakeInput(name, pubkey, issuedAt))
  const legacy = { v: 1, name, pubkey, issuedAt, sig: toBase64Url(sig) }
  if (!identity.pq) return legacy
  const input = relayHybridHandshakeInput(name, pubkey, await postQuantumFingerprint(identity.pq.publicKey), issuedAt)
  const hybridSig = await crypto.subtle.sign({ name: "Ed25519" }, identity.privateKey, input)
  return { ...legacy, hybridSig: toBase64Url(hybridSig), pqSig: toBase64Url(await identity.pq.sign(input)) }
}

/** The keys the registrar would have recorded for `identity`, bound or not. */
async function keysOf(identity: ClaimIdentity, bound = true): Promise<OwnerKeys> {
  const pubkey = await exportClaimPublicKey(identity.publicKey)
  return bound && identity.pq ? { pubkey, pq: identity.pq.publicKey } : { pubkey }
}

/** One base64url character changed, in the middle of a signature, where it can only be a forgery. */
const flip = (sig: string) => `${sig.slice(0, 40)}${sig[40] === "A" ? "B" : "A"}${sig.slice(41)}`

test("a hostname maps to a board name, one level only", () => {
  assert.equal(boardNameFor("ada.frizz.sh", "frizz.sh"), "ada")
  // Universal SSL covers `*.frizz.sh` and nothing deeper, so a two-level name would arrive with a
  // certificate error anyway and must not be treated as a board.
  assert.equal(boardNameFor("a.b.frizz.sh", "frizz.sh"), null)
  assert.equal(boardNameFor("frizz.sh", "frizz.sh"), null, "the apex is not a board")
  assert.equal(boardNameFor("ada.example.com", "frizz.sh"), null, "another zone is not ours to serve")
  assert.equal(boardNameFor("frizz.sh.evil.com", "frizz.sh"), null, "a suffix trick is not a match")
})

test("a handshake must be signed by the keys the REGISTRAR recorded", async () => {
  // Without the owner check any well-formed self-signed handshake would be accepted, and a board
  // could serve a name it never claimed.
  const owner = await generateClaimIdentity()
  const good = await signHandshake("ada", owner)
  assert.equal(await handshakeAccepted(good, await keysOf(owner), NOW), true)

  const stranger = await generateClaimIdentity()
  const forged = await signHandshake("ada", stranger)
  assert.equal(await handshakeAccepted(forged, await keysOf(owner), NOW), false, "a stranger's key was accepted")
  assert.equal(await handshakeAccepted(good, null, NOW), false, "an unclaimed name accepted a board")
})

test("a tampered or stale hybrid handshake is refused, whichever signature was touched", async () => {
  const owner = await generateClaimIdentity()
  const keys = await keysOf(owner)
  const good = await signHandshake("ada", owner)

  assert.equal(await handshakeAccepted({ ...good, name: "eve" }, keys, NOW), false)
  assert.equal(await handshakeAccepted({ ...good, issuedAt: NOW + 1 }, keys, NOW), false)
  assert.equal(await handshakeAccepted({ ...good, sig: flip(good.sig) }, keys, NOW), false, "a bad Ed25519-only signature")
  assert.equal(await handshakeAccepted({ ...good, hybridSig: flip(good.hybridSig!) }, keys, NOW), false, "a bad hybrid Ed25519 signature")
  assert.equal(await handshakeAccepted({ ...good, pqSig: flip(good.pqSig!) }, keys, NOW), false, "a bad ML-DSA signature")
  assert.equal(await handshakeAccepted({ ...good, pqSig: good.pqSig!.slice(0, -8) }, keys, NOW), false, "a short ML-DSA signature")
  // Replay window, both directions — a wrong clock must not mint a long-lived credential.
  assert.equal(await handshakeAccepted(good, keys, NOW + 6 * 60_000), false)
  assert.equal(await handshakeAccepted(good, keys, NOW - 6 * 60_000), false)
})

test("a name with an ML-DSA key bound takes no handshake without it, cutoff or not", async () => {
  // The whole threat: Ed25519 forged from the public key the registrar and relay hold. Once the name is bound,
  // the Ed25519 half alone, stripped out of a real handshake or forged, is worth nothing.
  const owner = await generateClaimIdentity()
  for (const at of [BEFORE_CUTOFF, NOW]) {
    const good = await signHandshake("ada", owner, at)
    const { hybridSig: _h, pqSig: _p, ...edOnly } = good
    assert.equal(await handshakeAccepted(good, await keysOf(owner), at), true)
    assert.equal(await handshakeAccepted(edOnly, await keysOf(owner), at), false, "Ed25519 alone opened a bound name")
    assert.equal(await handshakeAccepted({ ...edOnly, hybridSig: good.hybridSig }, await keysOf(owner), at), false, "no ML-DSA signature")
    // The same Ed25519 key with another ML-DSA key: what someone who forged Ed25519 would bring.
    const impostor = { ...(await generateClaimIdentity()), privateKey: owner.privateKey, publicKey: owner.publicKey }
    assert.equal(await handshakeAccepted(await signHandshake("ada", impostor, at), await keysOf(owner), at), false, "another ML-DSA key was taken")
  }
})

test("a name not yet bound takes Ed25519 alone until the cutoff, and nothing after it", async () => {
  const legacy = await generateClaimIdentity({ postQuantum: false })
  const keys = await keysOf(legacy, false)
  assert.equal(await handshakeAccepted(await signHandshake("ada", legacy, BEFORE_CUTOFF), keys, BEFORE_CUTOFF), true, "a board from before stopped working inside the window")
  assert.equal(await handshakeAccepted(await signHandshake("ada", legacy, ED25519_ONLY_CUTOFF_MS), keys, ED25519_ONLY_CUTOFF_MS), false, "Ed25519 alone still counted at the cutoff")
  // A current board on a name its registrar has not bound yet (it claimed through a registrar from before):
  // the relay has no ML-DSA key to check, so the handshake counts as Ed25519-only, window and all.
  const current = await generateClaimIdentity()
  assert.equal(await handshakeAccepted(await signHandshake("ada", current, BEFORE_CUTOFF), await keysOf(current, false), BEFORE_CUTOFF), true)
  assert.equal(await handshakeAccepted(await signHandshake("ada", current, NOW), await keysOf(current, false), NOW), false)
})

test("junk never reaches the signature check", async () => {
  const owner = await generateClaimIdentity()
  const keys = await keysOf(owner)
  for (const junk of [null, undefined, 42, "str", [], {}, { name: "ada" }, { name: "ada", pubkey: 1 }]) {
    assert.equal(await handshakeAccepted(junk, keys, NOW), false, JSON.stringify(junk))
  }
})

test("the owning keys are read from the registry, and a bad row reads as unclaimed", async () => {
  const rows: Record<string, string> = {
    "claim:ada": JSON.stringify({ pubkey: "KEY", tunnelId: "t", port: 1, claimedAt: 1, renewedAt: 1 }),
    "claim:bound": JSON.stringify({ pubkey: "KEY", pq: "PQ", tunnelId: "t", port: 1, claimedAt: 1, renewedAt: 1 }),
    "claim:badpq": JSON.stringify({ pubkey: "KEY", pq: 7, tunnelId: "t", port: 1, claimedAt: 1, renewedAt: 1 }),
    "claim:broken": "{{{",
    "claim:empty": JSON.stringify({ tunnelId: "t" }),
  }
  const env = { CLAIMS: { get: async (k: string) => rows[k] ?? null } } as unknown as RelayEnv
  assert.equal(await ownerPubkeyFor(env, "ada"), "KEY")
  assert.equal((await ownerRecordFor(env, "ada"))?.pq, undefined)
  assert.equal((await ownerRecordFor(env, "bound"))?.pq, "PQ")
  // A `pq` that is not a string must not read as absent, which would let Ed25519 alone back in.
  assert.equal(await ownerRecordFor(env, "badpq"), null)
  assert.equal(await ownerPubkeyFor(env, "broken"), null)
  assert.equal(await ownerPubkeyFor(env, "empty"), null)
  assert.equal(await ownerPubkeyFor(env, "nobody"), null)
})

test("the owner id names the ML-DSA key once bound, and so does every validator tag", async () => {
  const owner = await generateClaimIdentity()
  const unbound = await relayOwnerId(await keysOf(owner, false))
  const bound = await relayOwnerId(await keysOf(owner))
  assert.equal(unbound, await exportClaimPublicKey(owner.publicKey))
  assert.equal(bound, `${unbound}.${await postQuantumFingerprint(owner.pq!.publicKey)}`)
  // Another ML-DSA key under the same Ed25519 key (a GitHub take-back) is another owner, with its own tags.
  const other = await relayOwnerId({ pubkey: unbound, pq: (await generateClaimIdentity()).pq!.publicKey })
  assert.notEqual(other, bound)
  assert.notEqual(keyTagOf(other), keyTagOf(bound))
  assert.notEqual(keyTagOf(bound), keyTagOf(unbound))
})

test("a body the board already encoded is passed through, never encoded a second time", () => {
  // Workers compress a constructed Response to match its content-encoding header unless told the body
  // already is. The board brotli-encodes index.html, so without "manual" a phone got brotli twice.
  const brotli = visitorResponseInit(200, [["content-type", "text/html"], ["Content-Encoding", "br"]])
  assert.equal(brotli.encodeBody, "manual")
  assert.equal(brotli.status, 200)
  const gzip = visitorResponseInit(200, [["content-encoding", "gzip"]])
  assert.equal(gzip.encodeBody, "manual")
  // A plain body keeps the default so the edge can still compress it for a client that accepts it.
  const plain = visitorResponseInit(401, [["content-type", "text/html; charset=utf-8"]])
  assert.equal(plain.encodeBody, undefined)
  const identity = visitorResponseInit(200, [["content-encoding", "identity"]])
  assert.equal(identity.encodeBody, undefined)
})

test("the Worker's module exports nothing workerd cannot run as an entry point", async () => {
  // workerd reads every export of the main module as a handler or an entrypoint class, and refuses to start
  // the Worker when one is anything else: an exported size constant took the whole relay down in `wrangler
  // dev` on 2026-11-12 ("Incorrect type for map entry ... not of type 'function or ExportedHandler'").
  const exported = await import("./worker.ts")
  for (const [name, value] of Object.entries(exported)) {
    assert.ok(typeof value === "function" || (name === "default" && typeof value === "object" && value !== null), `${name} is a ${typeof value}`)
  }
})

/** A hibernatable socket as a woken Durable Object finds it: a state, an attachment, and what was sent on it. */
class ListedSocket {
  sent: string[] = []
  closed: { code?: number; reason?: string } | null = null
  onSend?: (data: string) => void
  readyState: number
  private attachment: unknown
  constructor(readyState: number, attachment: unknown) {
    this.readyState = readyState
    this.attachment = attachment
  }
  serializeAttachment(value: unknown) { this.attachment = value }
  deserializeAttachment() { return this.attachment }
  send(data: string) {
    if (this.readyState !== 1) throw new Error("Can't call WebSocket send() after close().")
    this.sent.push(data)
    this.onSend?.(data)
  }
  close(code?: number, reason?: string) {
    this.closed = { ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}) }
    this.readyState = 2
  }
  accept() {}
  addEventListener() {}
}

/** A Durable Object woken from hibernation with these sockets still listed, in this order. */
function wokenBoard(sockets: ListedSocket[]) {
  const globals = globalThis as unknown as { WebSocketRequestResponsePair?: unknown }
  globals.WebSocketRequestResponsePair ??= class {}
  const state = {
    id: { toString: () => "ada" },
    storage: { get: async () => undefined, put: async () => {} },
    acceptWebSocket: () => {},
    getWebSockets: () => sockets as unknown as WorkerWebSocket[],
    setWebSocketAutoResponse: () => {},
  }
  return new Board(state as unknown as DurableObjectState)
}

test("a woken relay serves the visitor through the newest OPEN board socket, and never closes it", async () => {
  // 2026-11-16, on the live relay: a phone's first request after a pause woke the object, which attached
  // every listed board socket in turn. The last one listed was a socket it had closed as "replaced" when
  // the board reconnected, still CLOSING because the board had abandoned it, so the live socket was closed
  // as "replaced by a newer connection" and the visitor got "The board did not answer: the board is not
  // connected". The board heard it had been displaced, with no other connection anywhere.
  const owner = "owner-key.pq"
  const live = new ListedSocket(1, { role: "board", pubkey: owner, issuedAt: 300 })
  const stale = new ListedSocket(2, { role: "board", pubkey: owner, issuedAt: 200 })
  const older = new ListedSocket(1, { role: "board", pubkey: owner, issuedAt: 100 })
  const board = wokenBoard([live, stale, older])
  live.onSend = (data) => {
    const frame = parseFrame(data) as { t: string; id: string }
    if (frame.t !== "req") return
    queueMicrotask(() => board.webSocketMessage(live as unknown as WorkerWebSocket, serializeFrame({
      t: "res", id: frame.id, status: 200, headers: [["content-type", "text/plain"]], body: encodeBody(new TextEncoder().encode("BOARD")), end: true,
    })))
  }

  const response = await board.fetch(new Request("https://ada.frizz.sh/", { headers: { [OWNER_HEADER]: owner } }))
  assert.equal(response.status, 200, await response.clone().text())
  assert.equal(await response.text(), "BOARD")
  assert.equal(live.closed, null, "the live board socket was closed")
  assert.equal(live.sent.length, 1)
  assert.deepEqual(stale.sent, [], "a request went down a socket the relay had already closed")
  assert.deepEqual(older.closed, { code: 1000, reason: "replaced by a newer connection" }, "an older open socket was kept")
})

test("a woken relay that finds only a closing board socket says the board is not running, rather than answering into it", async () => {
  const owner = "owner-key.pq"
  const stale = new ListedSocket(2, { role: "board", pubkey: owner, issuedAt: 200 })
  const board = wokenBoard([stale])
  const response = await board.fetch(new Request("https://ada.frizz.sh/", { headers: { [OWNER_HEADER]: owner } }))
  assert.equal(response.status, 502, "a closing socket was treated as a board")
  assert.deepEqual(stale.sent, [])
})

/**
 * A Durable Object that is awake, with real storage, that boards can dial into. Node's Response refuses a
 * 101, which workerd takes with a `webSocket`, so the connect path answers 200 here.
 */
function liveBoard(listed: ListedSocket[] = [], stored: Record<string, unknown> = {}) {
  const globals = globalThis as unknown as { WebSocketPair?: unknown; WebSocketRequestResponsePair?: unknown; Response: typeof Response }
  globals.WebSocketRequestResponsePair ??= class {}
  const accepted: ListedSocket[] = []
  globals.WebSocketPair = class {
    0 = new ListedSocket(1, null)
    1 = new ListedSocket(1, null)
    constructor() {
      accepted.push(this[1])
    }
  }
  const Native = globals.Response
  if (!(Native as unknown as { upgradeTolerant?: boolean }).upgradeTolerant) {
    globals.Response = class extends Native {
      static upgradeTolerant = true
      constructor(body?: BodyInit | null, init?: ResponseInit) {
        super(init?.status === 101 ? null : body, init?.status === 101 ? { ...init, status: 200 } : init)
      }
    } as typeof Response
  }
  const storage = new Map<string, unknown>(Object.entries(stored))
  const sockets = [...listed]
  const state = {
    id: { toString: () => "ada" },
    storage: { get: async (k: string) => storage.get(k), put: async (k: string, v: unknown) => void storage.set(k, v) },
    acceptWebSocket: (ws: ListedSocket) => void sockets.push(ws),
    getWebSockets: () => sockets as unknown as WorkerWebSocket[],
    setWebSocketAutoResponse: () => {},
  }
  const board = new Board(state as unknown as DurableObjectState)
  return {
    board,
    /** A board dialling in with `owner`'s key, read from a claim of epoch `claimedAt`: the relay's half of its socket. */
    async connect(owner: string, issuedAt: number, claimedAt?: number, query = ""): Promise<ListedSocket> {
      await board.fetch(new Request(`https://ada.frizz.sh/_relay/connect?h=x${query}`, {
        headers: {
          upgrade: "websocket",
          [OWNER_HEADER]: owner,
          [ISSUED_HEADER]: String(issuedAt),
          ...(claimedAt !== undefined ? { [CLAIMED_AT_HEADER]: String(claimedAt) } : {}),
        },
      }))
      return accepted.at(-1)!
    },
    /** Have `socket` answer every request sent down it with `body`. */
    answers(socket: ListedSocket, body: string) {
      const reply = (data: string) => {
        const frame = parseFrame(data) as { t: string; id: string }
        if (frame.t !== "req") return
        queueMicrotask(() => board.webSocketMessage(socket as unknown as WorkerWebSocket, serializeFrame({
          t: "res", id: frame.id, status: 200, headers: [], body: encodeBody(new TextEncoder().encode(body)), end: true,
        })))
      }
      socket.onSend = reply
      for (const data of socket.sent) reply(data)
    },
  }
}

const requestsOn = (socket: ListedSocket) => socket.sent.map((d) => parseFrame(d) as { t: string }).filter((f) => f.t === "req")
const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

test("a visitor of the name's new key is never served by the old key's board, even one let back in during the wait", async () => {
  // KV is eventually consistent, so the old key's board can be let back in by a colo still caching its claim,
  // while this visitor waited out the drop its own request caused. It would have had their session cookie.
  const { board, connect, answers } = liveBoard()
  const first = await connect("key-a.pq", 100)
  const pending = board.fetch(new Request("https://ada.frizz.sh/", { headers: { [OWNER_HEADER]: "key-b.pq", cookie: "frizz_session=secret" } }))
  await tick()
  assert.equal(first.closed?.code, 4003)
  const back = await connect("key-a.pq", 150)
  answers(back, "served by key-a.pq")
  const response = await pending
  assert.equal(response.status, 502)
  assert.deepEqual(requestsOn(back), [], "the new key's visitor reached the old key's board")
})

test("a board of another key dialling in tells the old one the name moved, and nothing the old one had goes to the new", async () => {
  const { board, connect, answers } = liveBoard()
  const old = await connect("key-a.pq", 100)
  const pending = board.fetch(new Request("https://ada.frizz.sh/assets/app.js", { headers: { [OWNER_HEADER]: "key-a.pq", "if-none-match": '"v1"' } }))
  await tick()
  const next = await connect("key-b.pq", 200)
  answers(next, "key-b's script")
  assert.equal((await pending).status, 504)
  assert.equal(old.closed?.code, 4003, "the old board was told it was replaced, which reads as a copied key")
  assert.deepEqual(requestsOn(next), [], "a request framed for one key went to another key's board")
})

test("a board that asks is told which handshake replaced it, awake or woken, and one that does not hears the words it knows", async () => {
  // A board from before 2026-12-22 compares the whole reason, so anything added to it would silence its warning.
  const owner = "key-a.pq"
  const asks = `&${RELAY_REPLACED_BY_PARAM}=1`
  const { connect } = liveBoard()
  const old = await connect(owner, 100)
  const asking = await connect(owner, 200, undefined, asks)
  const next = await connect(owner, 300)
  assert.deepEqual(old.closed, { code: 1000, reason: "replaced by a newer connection" })
  assert.deepEqual(asking.closed, { code: 1000, reason: relayReplacedReason(300) })
  assert.equal(next.closed, null)
  // In a frame too, ahead of the close: a board's close event waits for the connection under it to end.
  const heard = (socket: ListedSocket) => socket.sent.map((data) => parseFrame(data))
  assert.deepEqual([old, asking, next].map(heard), [[], [{ t: "replaced", id: "300" }], []])

  // A socket that takes no more frames is closed all the same.
  const stuck = await connect(owner, 400, undefined, asks)
  stuck.send = () => { throw new Error("Can't call WebSocket send() after close().") }
  await connect(owner, 500)
  assert.deepEqual(stuck.closed, { code: 1000, reason: relayReplacedReason(500) })

  // Each is told of the one that followed it: a connection between two of a board's own is what it must hear of.
  const sockets = [100, 300, 200].map((issuedAt) => new ListedSocket(1, { role: "board", pubkey: owner, issuedAt, namesReplacer: true }))
  const woken = wokenBoard(sockets)
  await woken.webSocketClose(new ListedSocket(3, null) as unknown as WorkerWebSocket)
  assert.deepEqual(sockets.map((socket) => socket.closed?.reason), [relayReplacedReason(200), undefined, relayReplacedReason(300)])
})

test("a board socket whose close woke the object is waited for, as it would be had the object been awake", async () => {
  // Cloudflare cuts a hibernated board's socket, and the close is what wakes the object: restore() finds it
  // closed and attaches nothing, and a visitor in the gap was told the board was not running.
  const cut = new ListedSocket(3, { role: "board", pubkey: "key-a.pq", issuedAt: 100 })
  const { board, connect, answers } = liveBoard([cut], { "handshake-issued:key-a.pq": 100 })
  await board.webSocketClose(cut as unknown as WorkerWebSocket)
  const pending = board.fetch(new Request("https://ada.frizz.sh/", { headers: { [OWNER_HEADER]: "key-a.pq" } }))
  await tick()
  answers(await connect("key-a.pq", 200), "BOARD")
  const response = await pending
  assert.equal(response.status, 200)
  assert.equal(await response.text(), "BOARD")
})

test("a socket's own close is answered, so its far end is not left waiting for the edge to cut it", async () => {
  // On the live relay nothing answered: a board that closed its socket sat in CLOSING for about 10s, until
  // the edge ended the connection with 1006, and could not redial in the meantime.
  const { board, connect } = liveBoard()
  const socket = await connect("key-a.pq", 100)
  await board.webSocketClose(socket as unknown as WorkerWebSocket, 4000, "going")
  assert.deepEqual(socket.closed, { code: 4000, reason: "going" })

  const live = new ListedSocket(1, { role: "board", pubkey: "key-a.pq", issuedAt: 100 })
  const visitor = new ListedSocket(2, { role: "visitor", id: "wabc-1" })
  const woken = wokenBoard([visitor, live])
  // A Close frame with no status reads as 1005, which a Close frame may not carry back.
  await woken.webSocketClose(visitor as unknown as WorkerWebSocket, 1005, "")
  assert.deepEqual(visitor.closed, { code: 1000, reason: "" })
  assert.deepEqual(parseFrame(live.sent.at(-1)!), { t: "ws-close", id: "wabc-1" }, "and the board still hears the terminal closed")
})

test("an old board socket closing late says nothing about the board, and a visitor is not held for it", async () => {
  const stale = new ListedSocket(3, { role: "board", pubkey: "key-a.pq", issuedAt: 100 })
  const { board } = liveBoard([stale], { "handshake-issued:key-a.pq": 300 })
  await board.webSocketClose(stale as unknown as WorkerWebSocket)
  const started = Date.now()
  const response = await board.fetch(new Request("https://ada.frizz.sh/", { headers: { [OWNER_HEADER]: "key-a.pq" } }))
  assert.equal(response.status, 502)
  assert.ok(Date.now() - started < 1000, "a visitor waited for a board that had not just gone")
})

test("a body cut short by a drop fails the visitor's response instead of ending it as though whole", async () => {
  const { board, connect } = liveBoard()
  const socket = await connect("key-a.pq", 100)
  const response = board.fetch(new Request("https://ada.frizz.sh/assets/app.js", { headers: { [OWNER_HEADER]: "key-a.pq" } }))
  await tick()
  const id = (requestsOn(socket)[0] as unknown as { id: string }).id
  board.webSocketMessage(socket as unknown as WorkerWebSocket, serializeFrame({ t: "res", id, status: 200, headers: [["etag", '"v1"']], end: false }))
  board.webSocketMessage(socket as unknown as WorkerWebSocket, serializeFrame({ t: "res-chunk", id, data: encodeBody(new TextEncoder().encode("first half;")) }))
  const visitor = await response
  socket.readyState = 3
  await board.webSocketClose(socket as unknown as WorkerWebSocket)
  await assert.rejects(visitor.text(), "a truncated body read as complete")
})

test("a board answer the relay cannot pass on is a 504 in the relay's own words, not the runtime's", async () => {
  // The runtime's message for a header it refuses quotes the header, which is whatever the board sent.
  const { board, connect } = liveBoard()
  const socket = await connect("key-a.pq", 100)
  const response = board.fetch(new Request("https://ada.frizz.sh/_frizz/rpc/boardState", { headers: { [OWNER_HEADER]: "key-a.pq", "sec-fetch-mode": "cors" } }))
  await tick()
  const id = (requestsOn(socket)[0] as unknown as { id: string }).id
  board.webSocketMessage(socket as unknown as WorkerWebSocket, serializeFrame({ t: "res", id, status: 200, headers: [["x-board", "a\u0000b"]], end: true }))
  const answer = await response
  assert.equal(answer.status, 504)
  assert.equal(await answer.text(), "The board did not answer: it sent an answer the relay could not pass on")
})

test("a page load the relay cannot serve gets a page that loads the board again by itself, and a fetch gets text", async () => {
  // A line of plain text ran nothing, and a board opened from the home screen has no reload button.
  const { board } = liveBoard()
  const page = await board.fetch(new Request("https://ada.frizz.sh/", { headers: { [OWNER_HEADER]: "key-a.pq", "sec-fetch-mode": "navigate" } }))
  assert.equal(page.status, 502)
  assert.match(page.headers.get("content-type") ?? "", /text\/html/)
  assert.equal(page.headers.get("cache-control"), "no-store")
  assert.match(page.headers.get("content-security-policy") ?? "", /default-src .none./)
  const html = await page.text()
  assert.match(html, /data-kind="offline"/)
  assert.match(html, /ada\.frizz\.sh/)
  assert.match(html, /location\.reload\(\)/)

  const read = await board.fetch(new Request("https://ada.frizz.sh/_frizz/rpc/boardState", { headers: { [OWNER_HEADER]: "key-a.pq", "sec-fetch-mode": "cors" } }))
  assert.equal(read.status, 502)
  assert.equal(await read.text(), "This Frizz board is not running right now.")
})

test("an unclaimed name gets a page saying so for a page load, and the same text as before for anything else", async () => {
  const workerDefault = (await import("./worker.ts")).default
  const env = {
    FRIZZ_ZONE: "frizz.sh",
    CLAIMS: { get: async () => null },
    BOARD: { idFromName: () => "id", get: () => assert.fail("an unclaimed name reached the Durable Object") },
  } as unknown as RelayEnv

  const page = await workerDefault.fetch(new Request("https://nobody.frizz.sh/", { headers: { "sec-fetch-mode": "navigate" } }), env)
  assert.equal(page.status, 404)
  assert.match(page.headers.get("content-type") ?? "", /text\/html/)
  assert.match(page.headers.get("content-security-policy") ?? "", /default-src .none./)
  const html = await page.text()
  assert.match(html, /data-kind="unclaimed"/)
  assert.match(html, /nobody\.frizz\.sh/)
  assert.doesNotMatch(html, /id="retry"/)

  const read = await workerDefault.fetch(new Request("https://nobody.frizz.sh/_frizz/rpc/boardState", { headers: { "sec-fetch-mode": "cors" } }), env)
  assert.equal(read.status, 404)
  assert.equal(await read.text(), "No Frizz board has claimed this name.")
})

test("a woken relay tells the board to close every terminal whose visitor it just closed", async () => {
  // The visitor may never answer the close, so its close event, which would tell the board, may never come,
  // and each board-side terminal left open holds one of its RELAY_MAX_OPEN_SOCKETS.
  const live = new ListedSocket(1, { role: "board", pubkey: "key-a.pq", issuedAt: 100 })
  const visitor = new ListedSocket(1, { role: "visitor", id: "wabc-1" })
  const board = wokenBoard([visitor, live])
  board.webSocketMessage(live as unknown as WorkerWebSocket, serializeFrame({ t: "pong", id: "keepalive" })) // the frame that woke it
  assert.equal(visitor.closed?.code, 1012)
  assert.deepEqual(parseFrame(live.sent[0]!), { t: "ws-close", id: "wabc-1" })
})

test("binding an ML-DSA key closes a board that proved Ed25519 alone, and no visitor reaches it", async () => {
  // It may be the real board from before the binding, or one that forged its Ed25519 signature: nothing here
  // can tell. Either way it must prove both keys before it hears another visitor.
  const { board, connect, answers } = liveBoard()
  const edOnly = await connect("ed-key", 100)
  answers(edOnly, "served by Ed25519 alone")
  const response = await board.fetch(new Request("https://ada.frizz.sh/", { headers: { [OWNER_HEADER]: "ed-key.pq-fp", cookie: "frizz_session=secret" } }))
  assert.equal(edOnly.closed?.code, RELAY_CLOSE_POST_QUANTUM_REQUIRED, "told the name moved, which a board that can sign both would not retry")
  assert.equal(response.status, 502)
  assert.deepEqual(requestsOn(edOnly), [], "a visitor's session cookie went to a board that proved Ed25519 alone")
})

test("past the cutoff an Ed25519-only board is closed on a name never bound, and a hybrid one is kept", async () => {
  const { board, connect, answers } = liveBoard()
  board.clock = () => ED25519_ONLY_CUTOFF_MS - 1
  const edOnly = await connect("ed-key", 100)
  answers(edOnly, "inside the window")
  assert.equal((await board.fetch(new Request("https://ada.frizz.sh/", { headers: { [OWNER_HEADER]: "ed-key" } }))).status, 200, "an unbound name stopped working inside the window")
  board.clock = () => ED25519_ONLY_CUTOFF_MS
  assert.equal((await board.fetch(new Request("https://ada.frizz.sh/", { headers: { [OWNER_HEADER]: "ed-key" } }))).status, 502)
  assert.equal(edOnly.closed?.code, RELAY_CLOSE_POST_QUANTUM_REQUIRED)

  const hybrid = await connect("ed-key.pq-fp", 200)
  answers(hybrid, "both keys")
  const response = await board.fetch(new Request("https://ada.frizz.sh/", { headers: { [OWNER_HEADER]: "ed-key.pq-fp" } }))
  assert.equal(await response.text(), "both keys")
  assert.equal(hybrid.closed, null)
})

test("a board whose ML-DSA key was replaced under the same Ed25519 key is told the name moved", async () => {
  // A GitHub take-back that binds another ML-DSA key: the old board is another owner now, not an old version.
  const { board, connect } = liveBoard()
  const old = await connect("ed-key.pq-one", 100)
  await board.fetch(new Request("https://ada.frizz.sh/", { headers: { [OWNER_HEADER]: "ed-key.pq-two" } }))
  assert.equal(old.closed?.code, 4003)
})

for (const method of ["GET", "HEAD"]) {
  test(`${method}: a sandboxed page's headers reach the visitor unchanged, and the visitor's Origin and Sec-Fetch-Site reach the board`, async () => {
    // The board refuses the page's own requests by their `Origin: null` and `Sec-Fetch-Site: cross-site`
    // (server app.ts, restart-supervisor.ts authorityAccepted), so the relay must carry both untouched,
    // and the page is only safe in the visitor's browser if its sandbox arrives as the board wrote it.
    const owner = "owner-key.pq"
    const live = new ListedSocket(1, { role: "board", pubkey: owner, issuedAt: 300 })
    const board = wokenBoard([live])
    const sent: Array<[string, string]> = [
      ["content-type", "text/html; charset=utf-8"],
      ["content-disposition", "inline; filename*=UTF-8''page.html"],
      ["x-content-type-options", "nosniff"],
      ["content-security-policy", "sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads; default-src https: data: blob: 'unsafe-inline' 'unsafe-eval'; connect-src 'none'; form-action 'none'; frame-ancestors 'none'"],
      ["referrer-policy", "no-referrer"],
      ["cross-origin-opener-policy", "same-origin"],
      ["cache-control", "private, no-store, no-transform"],
    ]
    let seen: Array<[string, string]> = []
    live.onSend = (data) => {
      const frame = parseFrame(data) as { t: string; id: string; headers: Array<[string, string]> }
      if (frame.t !== "req") return
      seen = frame.headers
      queueMicrotask(() => board.webSocketMessage(live as unknown as WorkerWebSocket, serializeFrame({
        t: "res", id: frame.id, status: 200, headers: sent,
        ...(method === "GET" ? { body: encodeBody(new TextEncoder().encode("<script>1</script>")) } : {}),
        end: true,
      })))
    }
    const response = await board.fetch(new Request("https://ada.frizz.sh/_frizz/p/local-file?path=%2Fx.html", {
      method,
      headers: { [OWNER_HEADER]: owner, origin: "null", "sec-fetch-site": "cross-site" },
    }))
    assert.equal(response.status, 200)
    for (const [name, value] of sent) {
      if (name === "cache-control") assert.match(response.headers.get(name) ?? "", /no-store/u)
      else assert.equal(response.headers.get(name), value, name)
    }
    const forwarded = new Map(seen.map(([n, v]) => [n.toLowerCase(), v]))
    assert.equal(forwarded.get("origin"), "null")
    assert.equal(forwarded.get("sec-fetch-site"), "cross-site")
  })
}

test("a stale KV claim epoch cannot kick a newer board (4003) or re-attach the old key", async () => {
  const { board, connect } = liveBoard()
  // New owner K_new connects at claimedAt = 2000.
  await board.fetch(new Request("https://ada.frizz.sh/_relay/connect?h=x", {
    headers: { upgrade: "WebSocket", [OWNER_HEADER]: "key-new.pq", [CLAIMED_AT_HEADER]: "2000", [ISSUED_HEADER]: "100" },
  }))
  // Stale PoP caching K_old (claimedAt = 1000) sends a visitor request — must get 503 and NOT kick key-new.
  const staleVisit = await board.fetch(new Request("https://ada.frizz.sh/", {
    headers: { [OWNER_HEADER]: "key-old.pq", [CLAIMED_AT_HEADER]: "1000" },
  }))
  assert.equal(staleVisit.status, 503)
  // Stale PoP lets K_old try to connect — must be refused 401.
  const staleConnect = await board.fetch(new Request("https://ada.frizz.sh/_relay/connect?h=x", {
    headers: { upgrade: "websocket", [OWNER_HEADER]: "key-old.pq", [CLAIMED_AT_HEADER]: "1000", [ISSUED_HEADER]: "200" },
  }))
  assert.equal(staleConnect.status, 401)
  // New owner is still connected and answers cleanly.
  assert.ok(connect)
})

test("a visitor held for the board on a stale claim never closes the board that comes back on a newer one", async () => {
  // colinhacks/frizz#259, 2026-12-08: the first launch that bound a machine's ML-DSA key was closed with 4003
  // ("this name now belongs to another key"), and the launcher stopped serving the name until a restart. A
  // phone's request read the name's owner from a colo still caching the claim from before the binding, came
  // in while the board was restarting, and waited for it. The board came back proving the newer claim, and
  // the request, judged against the epoch only before its wait, closed it for not being the stale owner.
  const { board, connect, answers } = liveBoard()
  const before = await connect("ed-key", 100, 1000)
  await board.webSocketClose(before as unknown as WorkerWebSocket, 1001, "the launcher restarted")
  const held = board.fetch(new Request("https://ada.frizz.sh/", {
    headers: { [OWNER_HEADER]: "ed-key", [CLAIMED_AT_HEADER]: "1000", cookie: "frizz_session=secret" },
  }))
  await tick()
  const back = await connect("ed-key.pq-fp", 200, 2000)
  answers(back, "served on the stale claim")
  const response = await held
  assert.equal(back.closed, null, "the board proving the newer claim was closed by a request read from the older one")
  assert.equal(response.status, 503)
  assert.deepEqual(requestsOn(back), [], "a request read from a stale claim was served")

  // A request read from the newer claim, held the same way, is served by the board that came back.
  await board.webSocketClose(back as unknown as WorkerWebSocket, 1001, "the launcher restarted")
  const fresh = board.fetch(new Request("https://ada.frizz.sh/", { headers: { [OWNER_HEADER]: "ed-key.pq-fp", [CLAIMED_AT_HEADER]: "2000" } }))
  await tick()
  const again = await connect("ed-key.pq-fp", 300, 2000)
  answers(again, "served")
  assert.equal(await (await fresh).text(), "served")
})

test("worker rejects Sec-Fetch-Dest: serviceworker and oversized chunked bodies before calling the DO", async () => {
  const workerDefault = (await import("./worker.ts")).default
  let doCalled = false
  const env = {
    FRIZZ_ZONE: "frizz.sh",
    CLAIMS: { get: async () => JSON.stringify({ pubkey: "KEY", claimedAt: 1000 }) },
    BOARD: {
      idFromName: () => "id",
      get: () => ({ fetch: async () => { doCalled = true; return new Response("ok") } }),
    },
  } as unknown as RelayEnv

  const swRes = await workerDefault.fetch(new Request("https://ada.frizz.sh/sw.js", {
    headers: { "sec-fetch-dest": "serviceworker" },
  }), env)
  assert.equal(swRes.status, 403)
  assert.equal(swRes.headers.get("x-content-type-options"), "nosniff")
  assert.equal(doCalled, false)

  // Chunked body exceeding 700 KiB without content-length must be refused 413 in the stateless Worker.
  const bigChunk = new Uint8Array(800 * 1024)
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(bigChunk)
      controller.close()
    },
  })
  const bigRes = await workerDefault.fetch(new Request("https://ada.frizz.sh/_frizz/rpc/dispatch", {
    method: "POST",
    body: stream,
    // @ts-expect-error duplex required by Node undici Request for ReadableStream body
    duplex: "half",
  }), env)
  assert.equal(bigRes.status, 413)
  assert.equal(bigRes.headers.get("x-content-type-options"), "nosniff")
  assert.equal(doCalled, false)
})


test("both Workers run with Web Crypto's ML-DSA, or no hybrid signature verifies", async () => {
  // Without it workerd has no ML-DSA-65, importPostQuantumPublicKey returns null, and every current board is
  // refused: the registrar answers that its key is unreadable, the relay that its handshake is bad. Node has
  // ML-DSA, so no unit test here would notice; verify-relay-e2e.mjs reads these lines and runs on workerd.
  const { readFileSync } = await import("node:fs")
  for (const worker of ["relay", "registrar"]) {
    const toml = readFileSync(new URL(`../../${worker}/wrangler.toml`, import.meta.url), "utf8")
    const date = /^compatibility_date\s*=\s*"([\d-]+)"/mu.exec(toml)?.[1] ?? ""
    const flagged = /^compatibility_flags\s*=.*"webcrypto_modern_algorithms"/mu.test(toml)
    assert.ok(flagged || date >= "2026-10-01", `${worker}/wrangler.toml neither names webcrypto_modern_algorithms nor dates past 2026-10-01`)
  }
})
