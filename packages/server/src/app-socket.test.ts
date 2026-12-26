import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer, type Server } from "node:http"
import { once } from "node:events"
import type { AddressInfo } from "node:net"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { WebSocket, type ClientOptions } from "ws"
import type { BoardDelta, BoardSnapshot, JsonPatchOp, SocketServerMsg, ThreadView, TranscriptMessage } from "@frizz/shared"
import { applyJsonPatch, BoardDiffer, transcriptMessageDigest } from "@frizz/shared"
import { encodeCallerStamp } from "./audit.ts"
import { Bus, Emitter } from "./bus.ts"
import {
  APP_SOCKET_MAX_MESSAGE_BYTES,
  createAppSocketServer,
  SubscriptionRegistry,
  type AppSocketDeps,
} from "./app-socket.ts"

// ── SubscriptionRegistry (pure unit) ──────────────────────────────────────────────────────────────────

test("registry: subscribe/unsubscribe/subscribers/hasSubscribers", () => {
  const r = new SubscriptionRegistry<string>()
  assert.equal(r.subscribe("c1", "a"), true) // first subscriber for the slug
  assert.equal(r.subscribe("c2", "a"), false) // slug already had a subscriber
  assert.equal(r.subscribe("c1", "a"), false) // idempotent — same conn+slug
  assert.deepEqual(r.subscribers("a").sort(), ["c1", "c2"])
  assert.equal(r.hasSubscribers("a"), true)
  assert.equal(r.slugCount, 1)

  r.unsubscribe("c1", "a")
  assert.deepEqual(r.subscribers("a"), ["c2"])
  assert.equal(r.hasSubscribers("a"), true)
  r.unsubscribe("c2", "a")
  assert.equal(r.hasSubscribers("a"), false)
  assert.equal(r.slugCount, 0)
  assert.equal(r.connCount, 0)
})

test("registry: removeConn clears a connection from every slug (no leak)", () => {
  const r = new SubscriptionRegistry<string>()
  r.subscribe("c1", "a")
  r.subscribe("c1", "b")
  r.subscribe("c2", "a")
  assert.deepEqual(r.slugsFor("c1").sort(), ["a", "b"])

  r.removeConn("c1")
  assert.deepEqual(r.slugsFor("c1"), [])
  assert.deepEqual(r.subscribers("a"), ["c2"]) // c2's subscription survives
  assert.equal(r.hasSubscribers("b"), false) // b had only c1 → gone
  assert.equal(r.connCount, 1) // only c2 remains

  r.removeConn("c2")
  assert.equal(r.slugCount, 0)
  assert.equal(r.connCount, 0)
})

// ── in-process /ws protocol ─────────────────────────────────────────────────────────────────────────

const msg = (text: string): TranscriptMessage => ({ role: "assistant", text, tools: [], parts: [] })
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))

// Poll an OBSERVABLE server-side condition instead of guessing how long a socket frame takes to land.
// Slow under load is fine; the assertion that follows is the deterministic part.
async function waitFor(predicate: () => boolean, what: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) assert.fail(`timed out waiting for ${what}`)
    await delay(2)
  }
}

interface Harness {
  server: Server
  port: number
  bus: Bus
  transcriptChange: Emitter<string[]>
  transcripts: Map<string, TranscriptMessage[]>
  appSocket: ReturnType<typeof createAppSocketServer>
  // The board's delta stream as board.ts runs it: a real BoardDiffer over a board of the threads
  // published so far, its delta put on the bus, and a resume answered by the differ's catch-up. `seq()`
  // is the last one published; it starts at 7.
  publishDelta: (upserts?: ThreadView[], removed?: string[]) => BoardDelta
  seq: () => number
  close: () => Promise<void>
}

async function startHarness(overrides: Partial<AppSocketDeps> = {}, tombstoneMax?: number): Promise<Harness> {
  const bus = new Bus()
  const transcriptChange = new Emitter<string[]>()
  const transcripts = new Map<string, TranscriptMessage[]>()
  const differ = new BoardDiffer(Date.now, undefined, tombstoneMax)
  const threads = new Map<string, ThreadView>()
  const board = (name: string): BoardSnapshot => ({ projectDir: "/p", projectName: name, projectLabel: "p", threads: [...threads.values()], errors: [], warnings: [] }) as BoardSnapshot
  // Seven board-level changes, so the stream starts at seq 7 with no thread on it.
  for (let i = 1; i <= 7; i++) differ.diff(board(`p${i}`))
  const seq = () => differ.currentSeq()
  const publishDelta = (upserts: ThreadView[] = [], removed: string[] = []): BoardDelta => {
    for (const t of upserts) threads.set(t.id, t)
    for (const id of removed) threads.delete(id)
    const d = differ.diff(board("p7"))
    if (!d) return assert.fail("publishDelta changed nothing")
    const event: BoardDelta = { type: "board-delta", seq: d.seq, bootId: "boot-1", upserts: d.upserts, removed: d.removed }
    bus.publish(event)
    return event
  }
  const catchUp = (since: number): BoardDelta[] | null => {
    const d = differ.since(since)
    if (!d) return null
    if (!d.upserts.length && !d.removed.length) return []
    return [{ type: "board-delta", seq: d.seq, from: since, bootId: "boot-1", upserts: d.upserts, removed: d.removed }]
  }
  const appSocket = createAppSocketServer({
    bus,
    bootId: "boot-1",
    transcriptChange,
    currentSeq: seq,
    boardDeltasSince: catchUp,
    readTranscript: (slug) => ({ messages: transcripts.get(slug) ?? [] }),
    ...overrides,
  })
  const server = createServer()
  server.on("upgrade", (req, socket, head) => {
    if (!appSocket.handleUpgrade(req, socket, head)) socket.destroy()
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  const port = (server.address() as AddressInfo).port
  return {
    server,
    port,
    bus,
    transcriptChange,
    transcripts,
    appSocket,
    publishDelta,
    seq,
    close: () =>
      new Promise<void>((r) => {
        void appSocket.close().finally(() => server.close(() => r()))
      }),
  }
}

function collect(ws: WebSocket) {
  const q: SocketServerMsg[] = []
  const waiters: ((m: SocketServerMsg) => void)[] = []
  ws.on("message", (raw) => {
    const m = JSON.parse(raw.toString()) as SocketServerMsg
    const w = waiters.shift()
    if (w) w(m)
    else q.push(m)
  })
  return {
    q,
    next(timeoutMs = 1000): Promise<SocketServerMsg> {
      const m = q.shift()
      if (m) return Promise.resolve(m)
      return new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error("timeout waiting for /ws message")), timeoutMs)
        waiters.push((got) => {
          clearTimeout(t)
          res(got)
        })
      })
    },
    async expectNone(ms = 150): Promise<void> {
      await delay(ms)
      assert.equal(q.length, 0, `expected no message but got ${JSON.stringify(q)}`)
    },
  }
}

async function connectClient(port: number, path = "/_frizz/ws", options: ClientOptions = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, {
    origin: `http://127.0.0.1:${port}`,
    ...options,
  })
  const c = collect(ws)
  await once(ws, "open")
  return { ws, ...c }
}

async function rejectedClientDetails(
  port: number,
  options: ClientOptions = {},
): Promise<{ status: number; body: string }> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/_frizz/ws`, options)
  return await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("timed out waiting for /ws rejection")), 1_000)
    ws.once("unexpected-response", (_request, response) => {
      clearTimeout(timeout)
      const status = response.statusCode ?? 0
      const chunks: Buffer[] = []
      response.on("data", (chunk) => chunks.push(Buffer.from(chunk)))
      response.on("end", () => resolve({ status, body: Buffer.concat(chunks).toString("utf8") }))
      response.resume()
    })
    ws.once("open", () => {
      clearTimeout(timeout)
      ws.close()
      reject(new Error("hostile app websocket unexpectedly opened"))
    })
    ws.once("error", () => {})
  })
}

async function rejectedClient(port: number, options: ClientOptions = {}): Promise<number> {
  return (await rejectedClientDetails(port, options)).status
}

function view(id: string, over: Partial<ThreadView> = {}): ThreadView {
  return { id, title: id, status: "active", runtime: "turn-idle", dependsOn: [], ...over } as unknown as ThreadView
}
const resume = (ws: WebSocket, seq: number, bootId = "boot-1") => ws.send(JSON.stringify({ t: "board", bootId, seq }))
const deltaSeq = (m: SocketServerMsg): number => {
  assert.equal(m.t, "event", JSON.stringify(m))
  if (m.t !== "event" || m.event.type !== "board-delta") return assert.fail(`not a board delta: ${JSON.stringify(m)}`)
  return m.event.seq
}

// THE BOARD CHANNEL CARRIES DELTAS, NEVER A BOARD. A page reads the board over HTTP (`boardState`,
// which names its seq), then tells the socket which (boot, seq) it holds; the socket sends what changed
// after that seq as ONE catch-up delta (`from`, BoardDiffer.since) and then streams live ones. When no
// catch-up can be made it sends a small `board-resync` and the page reads the board over HTTP again.
// These pin the promise that matters: a client is never handed a board that misses a change.
const catchUpOf = (m: SocketServerMsg): BoardDelta => {
  if (m.t !== "event" || m.event.type !== "board-delta") return assert.fail(`not a board delta: ${JSON.stringify(m)}`)
  return m.event
}

test("board: connect says hello with the boot and seq, and sends no board", async () => {
  const h = await startHarness()
  try {
    const c = await connectClient(h.port)
    assert.deepEqual(await c.next(), { t: "hello", bootId: "boot-1", seq: 7, transcriptHeld: true, transcriptRecent: true, ping: true })
    await c.expectNone(50)
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("board: no delta reaches a client before it names its seq", async () => {
  const h = await startHarness()
  try {
    const c = await connectClient(h.port)
    await c.next() // hello
    h.publishDelta([view("a")])
    h.bus.publish({ type: "notify", slug: "foo", kind: "turn-done", title: "Foo" })
    const notify = await c.next()
    assert.ok(notify.t === "event" && notify.event.type === "notify", "the notify channel needs no seq")
    await c.expectNone(50)
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("board: resuming sends what changed as one catch-up, each thread as it stands now, then streams live ones", async () => {
  const h = await startHarness()
  try {
    const c = await connectClient(h.port)
    await c.next() // hello
    // The page read the board at seq 7; four deltas landed before it resumed, two of them on one thread.
    for (const id of ["a", "b", "c"]) h.publishDelta([view(id)])
    const latest = view("a", { title: "a, moved again" })
    h.publishDelta([latest])
    resume(c.ws, 7)
    const caught = catchUpOf(await c.next())
    assert.equal(caught.seq, 11)
    assert.equal(caught.from, 7, "a catch-up names the seq it applies to")
    assert.deepEqual(caught.upserts.map((t) => t.id).sort(), ["a", "b", "c"], "each thread once")
    assert.deepEqual(caught.upserts.find((t) => t.id === "a"), latest, "as it stands now")
    await c.expectNone(30)
    h.publishDelta([view("d")])
    assert.equal(deltaSeq(await c.next()), 12)
    await c.expectNone(50)
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("board: a delta published between the HTTP read and the socket connecting is replayed, not lost", async () => {
  const h = await startHarness()
  try {
    // The page's HTTP read saw seq 7. Before its socket even opened, a delta landed: it was on the bus
    // with nobody to receive it, so only the catch-up can deliver it.
    const read = h.seq()
    const missed = h.publishDelta([view("landed-in-the-gap", { title: "new" })])
    const c = await connectClient(h.port)
    assert.deepEqual(await c.next(), { t: "hello", bootId: "boot-1", seq: missed.seq, transcriptHeld: true, transcriptRecent: true, ping: true })
    resume(c.ws, read)
    const got = await c.next()
    assert.equal(deltaSeq(got), missed.seq)
    if (got.t === "event" && got.event.type === "board-delta") assert.deepEqual(got.event.upserts, missed.upserts)
    await c.expectNone(50)
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("board: a client already current gets nothing until the next delta, and never a delta twice", async () => {
  const h = await startHarness()
  try {
    const c = await connectClient(h.port)
    await c.next() // hello
    resume(c.ws, 7)
    await c.expectNone(50)
    h.publishDelta([view("a")])
    assert.equal(deltaSeq(await c.next()), 8)
    // A second resume from an older seq (a client that re-read the board) is caught up from there, and
    // the live stream picks up after it without repeating what the catch-up carried.
    h.publishDelta([view("b")])
    assert.equal(deltaSeq(await c.next()), 9)
    resume(c.ws, 8)
    assert.equal(deltaSeq(await c.next()), 9)
    h.publishDelta([view("c")])
    assert.equal(deltaSeq(await c.next()), 10)
    await c.expectNone(50)
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("board: a seq from another boot is answered with a resync, and no deltas", async () => {
  const h = await startHarness()
  try {
    const c = await connectClient(h.port)
    await c.next() // hello
    resume(c.ws, 7, "boot-0")
    assert.deepEqual(await c.next(), { t: "board-resync", reason: "boot" })
    h.publishDelta([view("a")])
    await c.expectNone(50)
    // Resuming with the right boot afterwards works on the same socket.
    resume(c.ws, 7)
    assert.equal(deltaSeq(await c.next()), 8)
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("board: a seq the server has not reached yet is answered with a resync", async () => {
  const h = await startHarness()
  try {
    const c = await connectClient(h.port)
    await c.next() // hello
    resume(c.ws, 99)
    assert.deepEqual(await c.next(), { t: "board-resync", reason: "ahead" })
    h.publishDelta([view("a")])
    await c.expectNone(50)
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("board: a reconnect after any gap is caught up with the threads that changed and the ones removed", async () => {
  const h = await startHarness()
  try {
    const first = await connectClient(h.port)
    await first.next() // hello
    resume(first.ws, 7)
    h.publishDelta([view("a"), view("gone")])
    assert.equal(deltaSeq(await first.next()), 8)
    const closed = once(first.ws, "close")
    first.ws.close()
    await closed

    // Away for 600 deltas: one thread churning, one removed, one added. The ring this replaced kept two
    // minutes of deltas, so this resume used to read the whole board.
    for (let i = 0; i < 600; i++) h.publishDelta([view("a", { title: `step ${i}` })])
    h.publishDelta([view("new")], ["gone"])
    const again = await connectClient(h.port)
    assert.deepEqual(await again.next(), { t: "hello", bootId: "boot-1", seq: 609, transcriptHeld: true, transcriptRecent: true, ping: true })
    resume(again.ws, 8)
    const caught = catchUpOf(await again.next())
    assert.equal(caught.from, 8)
    assert.equal(caught.seq, 609)
    assert.deepEqual(caught.upserts.map((t) => [t.id, t.title]).sort(), [["a", "step 599"], ["new", "new"]])
    assert.deepEqual(caught.removed, ["gone"])
    await again.expectNone(30)
    h.publishDelta([view("c")])
    assert.equal(deltaSeq(await again.next()), 610)
    again.ws.close()
  } finally {
    await h.close()
  }
})

test("board: a resume from before the oldest removal still remembered is answered with a resync", async () => {
  const h = await startHarness({}, 2)
  try {
    const c = await connectClient(h.port)
    await c.next() // hello
    for (const id of ["a", "b", "c"]) h.publishDelta([view(id)]) // 8, 9, 10
    for (const id of ["a", "b", "c"]) h.publishDelta([], [id]) // 11, 12, 13: the first tombstone is pruned
    // A board held at 10 never heard that "a" went, and the board no longer remembers it did.
    resume(c.ws, 10)
    assert.deepEqual(await c.next(), { t: "board-resync", reason: "expired" })
    // One held after that removal is caught up as usual.
    resume(c.ws, 11)
    const caught = catchUpOf(await c.next())
    assert.deepEqual(caught.removed, ["b", "c"])
    assert.deepEqual(caught.upserts, [])
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("board: a catch-up too big to send in one burst is answered with a resync, not a partial one", async () => {
  const h = await startHarness({ maxReplayBytes: 1_000 })
  try {
    const c = await connectClient(h.port)
    await c.next() // hello
    for (let i = 0; i < 8; i++) h.publishDelta([view(`t${i}`, { title: "y".repeat(200) })])
    resume(c.ws, 7)
    assert.deepEqual(await c.next(), { t: "board-resync", reason: "expired" })
    await c.expectNone(30)
    // A gap that fits is caught up as usual.
    resume(c.ws, 13)
    const caught = catchUpOf(await c.next())
    assert.equal(caught.seq, 15)
    assert.deepEqual(caught.upserts.map((t) => t.id), ["t6", "t7"])
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("board: a delta bigger than a frame becomes a resync, never a skipped seq", async () => {
  const h = await startHarness({ maxLogicalFrameBytes: 512 })
  try {
    const c = await connectClient(h.port)
    await c.next() // hello
    resume(c.ws, 7)
    h.publishDelta([view("huge", { title: "x".repeat(2_000) })])
    assert.deepEqual(await c.next(), { t: "board-resync", reason: "oversized" })
    assert.equal(c.ws.readyState, WebSocket.OPEN, "a big delta is not a reason to drop the socket")
    // Nothing after it streams until the client names a seq again: a delta past the gap would be a hole.
    h.publishDelta([view("small")])
    await c.expectNone(50)
    resume(c.ws, 9)
    h.publishDelta([view("next")])
    assert.equal(deltaSeq(await c.next()), 10)
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("board: a malformed board message is rejected like any other", async () => {
  const h = await startHarness()
  try {
    for (const bad of [{ t: "board", bootId: "boot-1", seq: -1 }, { t: "board", bootId: "", seq: 1 }, { t: "board", seq: 1 }, { t: "board", bootId: "boot-1", seq: 1.5 }]) {
      const c = await connectClient(h.port)
      await c.next() // hello
      const closed = once(c.ws, "close") as Promise<[number, Buffer]>
      c.ws.send(JSON.stringify(bad))
      assert.equal((await closed)[0], 1008, JSON.stringify(bad))
    }
  } finally {
    await h.close()
  }
})

test("resource control: process-wide connection capacity rejects before board work and recovers after a tab closes", async () => {
  let snapshots = 0
  const h = await startHarness({
    maxConnections: 2,
    currentSeq: () => {
      snapshots++
      return 7
    },
  })
  try {
    const a = await connectClient(h.port)
    const b = await connectClient(h.port)
    await Promise.all([a.next(), b.next()])
    assert.equal(h.appSocket.connectionCount, 2)
    assert.equal(snapshots, 2)

    const denied = await rejectedClientDetails(h.port, {
      origin: `http://127.0.0.1:${h.port}`,
    })
    assert.deepEqual(denied, { status: 503, body: "WebSocket capacity reached\n" })
    assert.equal(snapshots, 2, "a capacity rejection cannot reach board work")
    assert.equal(h.appSocket.connectionCount, 2)

    const aClosed = once(a.ws, "close")
    a.ws.close()
    await aClosed
    await delay(10)
    assert.equal(h.appSocket.connectionCount, 1)

    const recovery = await connectClient(h.port)
    assert.equal((await recovery.next()).t, "hello")
    assert.equal(h.appSocket.connectionCount, 2)
    assert.equal(snapshots, 3)
    b.ws.close()
    recovery.ws.close()
  } finally {
    await h.close()
  }
})

test("security: /ws rejects missing, hostile, prefix, port, Host, and forwarded origins before reading the board", async () => {
  let snapshots = 0
  const h = await startHarness({
    currentSeq: () => {
      snapshots++
      return 7
    },
  })
  const validOrigin = `http://127.0.0.1:${h.port}`
  try {
    assert.equal(await rejectedClient(h.port), 403)
    for (const origin of [
      "http://evil.example",
      `http://localhost.evil.example:${h.port}`,
      `http://127.0.0.1.evil.example:${h.port}`,
      `http://127.0.0.1:${h.port + 1}`,
      `http://localhost:${h.port}`,
      "null",
    ]) {
      assert.equal(await rejectedClient(h.port, { origin }), 403, origin)
    }
    assert.equal(await rejectedClient(h.port, {
      origin: validOrigin,
      headers: { host: `localhost.evil.example:${h.port}` },
    }), 403)
    assert.equal(await rejectedClient(h.port, {
      origin: validOrigin,
      headers: { "x-forwarded-proto": "http" },
    }), 403)
    assert.equal(snapshots, 0, "untrusted upgrades cannot reach the board")
    assert.equal(h.appSocket.registry.connCount, 0)

    const valid = await connectClient(h.port)
    assert.equal((await valid.next()).t, "hello")
    assert.equal(snapshots, 1)
    valid.ws.close()
  } finally {
    await h.close()
  }
})

test("security: /ws enforces strict bounded text frames and contains malformed or oversized clients", async () => {
  const h = await startHarness()
  try {
    for (const invalid of [
      "{",
      JSON.stringify({ t: "sub", topic: "transcript", slug: "foo", extra: true }),
      JSON.stringify({ t: "sub", topic: "transcript", slug: "../escape" }),
      JSON.stringify({ t: "sub", topic: "transcript", slug: "a".repeat(201) }),
    ]) {
      const client = await connectClient(h.port)
      await client.next()
      const closed = once(client.ws, "close") as Promise<[number, Buffer]>
      client.ws.send(invalid)
      assert.equal((await closed)[0], 1008, invalid.slice(0, 80))
    }

    const binary = await connectClient(h.port)
    await binary.next()
    const binaryClosed = once(binary.ws, "close") as Promise<[number, Buffer]>
    binary.ws.send(Buffer.from("binary"))
    assert.equal((await binaryClosed)[0], 1003)

    const huge = await connectClient(h.port)
    await huge.next()
    const hugeClosed = once(huge.ws, "close") as Promise<[number, Buffer]>
    huge.ws.send("x".repeat(APP_SOCKET_MAX_MESSAGE_BYTES + 1))
    assert.equal((await hugeClosed)[0], 1009)

    const recovery = await connectClient(h.port)
    assert.equal((await recovery.next()).t, "hello")
    recovery.ws.close()
  } finally {
    await h.close()
  }
})

test("security: dependency and serialization exceptions close one app socket without poisoning recovery", async () => {
  const circular: unknown[] = []
  circular.push(circular)
  const h = await startHarness({
    readTranscript: (slug) => {
      if (slug === "reader-fails") throw new Error("fixture read failure")
      if (slug === "circular") return { messages: circular as TranscriptMessage[] }
      return { messages: [msg("healthy")] }
    },
  })
  try {
    for (const slug of ["reader-fails", "circular"]) {
      const client = await connectClient(h.port)
      await client.next()
      const closed = once(client.ws, "close") as Promise<[number, Buffer]>
      client.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug }))
      assert.equal((await closed)[0], 1011)
    }

    const recovery = await connectClient(h.port)
    await recovery.next()
    recovery.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "healthy" }))
    const pushed = await recovery.next()
    assert.equal(pushed.t, "transcript")
    if (pushed.t === "transcript") assert.deepEqual(pushed.messages, [msg("healthy")])
    recovery.ws.close()
  } finally {
    await h.close()
  }
})

test("security: duplicate subscriptions are read-once, the per-connection cap is enforced, and cleanup is complete", async () => {
  let reads = 0
  const h = await startHarness({
    maxSubscriptionsPerConnection: 2,
    readTranscript: (slug) => {
      reads++
      return { messages: [msg(slug)] }
    },
  })
  try {
    const client = await connectClient(h.port)
    await client.next()
    const subscribe = (slug: string) => client.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug }))

    subscribe("one")
    assert.equal((await client.next()).t, "transcript")
    subscribe("one")
    await client.expectNone(50)
    assert.equal(reads, 1, "a duplicate cannot force another transcript read")
    assert.equal(h.appSocket.registry.slugCount, 1)

    subscribe("two")
    assert.equal((await client.next()).t, "transcript")
    const closed = once(client.ws, "close") as Promise<[number, Buffer]>
    subscribe("three")
    assert.equal((await closed)[0], 1008)
    await delay(20)
    assert.equal(h.appSocket.registry.connCount, 0)
    assert.equal(h.appSocket.registry.slugCount, 0)
    assert.equal(h.appSocket.lastSigSize, 0)
  } finally {
    await h.close()
  }
})

test("security: a valid-frame flood and a slow outbound consumer are shed without poisoning recovery", async () => {
  let simulateSlow = false
  let transcriptReads = 0
  // The batch is held until the close has landed. Under load the kernel can deliver the first three
  // frames in a poll iteration of their own, and a setImmediate batch then reads them before frame
  // four closes the socket, which is legitimate (they were within the rate) but not this test's claim.
  const armedBatches: (() => void)[] = []
  const h = await startHarness({
    scheduleSubscriptionFlush: (flush) => {
      armedBatches.push(flush)
    },
    maxMessagesPerWindow: 3,
    messageWindowMs: 60_000,
    maxOutputBufferBytes: 1_024,
    bufferedAmount: () => simulateSlow ? 1_024 : 0,
    readTranscript: () => {
      transcriptReads++
      return { messages: [] }
    },
  })
  try {
    const flood = await connectClient(h.port)
    await flood.next()
    const floodClosed = once(flood.ws, "close") as Promise<[number, Buffer]>
    for (let i = 0; i < 8; i++) {
      flood.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: `flood-${i}` }))
    }
    assert.equal((await floodClosed)[0], 1008)
    for (const flush of armedBatches.splice(0)) flush()
    assert.equal(
      transcriptReads,
      0,
      "the deferred subscription batch is cancelled when the rate close wins, so no queued read starts",
    )

    const slow = await connectClient(h.port)
    await slow.next()
    simulateSlow = true
    const slowClosed = once(slow.ws, "close") as Promise<[number, Buffer]>
    h.bus.publish({ type: "notify", slug: "foo", kind: "turn-done", title: "Foo" })
    assert.equal((await slowClosed)[0], 1013)

    simulateSlow = false
    const recovery = await connectClient(h.port)
    assert.equal((await recovery.next()).t, "hello")
    recovery.ws.close()
  } finally {
    await h.close()
  }
})

// A reader that returns the page envelope beside its window sees it ride the frame verbatim; a bare
// reader (every other test here) sends messages only, which is what a pre-envelope client still parses.
test("protocol: a transcript push carries the reader's page envelope when it has one", async () => {
  const page = { beforeCursor: "c-1", hasEarlier: true, reachedTurnBoundary: true, transcriptKey: "k-1" }
  const h = await startHarness({
    readTranscript: (slug) => (slug === "paged" ? { messages: [msg("tail")], page } : { messages: [msg("bare")] }),
  })
  try {
    const c = await connectClient(h.port)
    await c.next()
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "paged" }))
    assert.deepEqual(await c.next(), { t: "transcript", slug: "paged", messages: [msg("tail")], page })
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "bare" }))
    assert.deepEqual(await c.next(), { t: "transcript", slug: "bare", messages: [msg("bare")] })
    c.ws.close()
  } finally {
    await h.close()
  }
})

// The transcript channel carries IDEMPOTENT FULL SNAPSHOTS, so a momentarily backed-up peer must be shed
// by dropping the GENERATION, never the connection. Closing it is a self-sustaining flap: the client's
// recovery is to reconnect and replay every subscription in one tick — a strictly larger burst than the
// one that shed it — so the cap trips again, forever, and the indicator alternates connecting/connected
// without ever reaching a state a human can read as broken. (Diagnosed against the live nub board, whose
// 300-message windows render 1.0–1.4MB per push, well under the 4MB payload-too-large cap.)
test("resource control: transcript backpressure skips the generation instead of killing the connection", async () => {
  let simulateSlow = false
  const h = await startHarness({
    maxOutputBufferBytes: 1_024,
    bufferedAmount: () => (simulateSlow ? 1_024 : 0),
  })
  try {
    h.transcripts.set("t", [msg("first")])
    const c = await connectClient(h.port)
    await c.next() // hello
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "t" }))
    const first = await c.next()
    assert.equal(first.t, "transcript")

    // The peer stops draining, and the thread keeps advancing.
    simulateSlow = true
    h.transcripts.set("t", [msg("first"), msg("second")])
    h.transcriptChange.emit(["t"])
    await c.expectNone(300)
    assert.equal(c.ws.readyState, WebSocket.OPEN, "a backed-up transcript peer is NOT closed")

    // It advances again while still behind: the stale generation is dropped, not queued.
    h.transcripts.set("t", [msg("first"), msg("second"), msg("third")])
    h.transcriptChange.emit(["t"])
    await c.expectNone(300)
    assert.equal(c.ws.readyState, WebSocket.OPEN, "still open after a second skipped generation")

    // Once it drains, it receives the CURRENT snapshot — not the stale one it missed.
    simulateSlow = false
    const recovered = await c.next(2_000)
    assert.equal(recovered.t, "transcript")
    if (recovered.t === "transcript") {
      assert.deepEqual(
        recovered.messages.map((m) => m.text),
        ["first", "second", "third"],
        "redelivery carries the newest snapshot, so no skipped generation is lost",
      )
    }
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("protocol: bus board-delta + notify are forwarded as {t:'event'}", async () => {
  const h = await startHarness()
  try {
    const c = await connectClient(h.port)
    await c.next() // hello
    resume(c.ws, 7)

    h.publishDelta([view("a")])
    const delta = await c.next()
    assert.equal(delta.t, "event")
    if (delta.t === "event") assert.equal(delta.event.type, "board-delta")

    h.bus.publish({ type: "notify", slug: "foo", kind: "turn-done", title: "Foo" })
    const notify = await c.next()
    assert.equal(notify.t, "event")
    if (notify.t === "event") assert.equal(notify.event.type, "notify")

    c.ws.close()
  } finally {
    await h.close()
  }
})

test("protocol: sub pushes the current transcript immediately", async () => {
  const h = await startHarness()
  h.transcripts.set("foo", [msg("v1")])
  try {
    const c = await connectClient(h.port)
    await c.next() // hello

    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "foo" }))
    const push = await c.next()
    assert.equal(push.t, "transcript")
    if (push.t === "transcript") {
      assert.equal(push.slug, "foo")
      assert.deepEqual(push.messages, [msg("v1")])
    }
    c.ws.close()
  } finally {
    await h.close()
  }
})

// The BOUNDARY of a subscription batch is the check phase after the poll iteration that delivered the
// frames — so which of 8 tabs' sub frames share a batch is a property of the kernel and the machine's
// load, and no socket client can guarantee it. Under full-suite load these 8 frames really do straddle
// two poll iterations, and the server then reads twice BY DESIGN (a later batch invalidates retained
// cache first, so a late subscriber still sees disk truth). Asserting "one read" therefore has to fix
// the batch boundary rather than hope for it: the flush is driven manually here, closed only once all 8
// subscriptions are registered, which is exactly the arrangement the assertion is about.
test("resource control: concurrent tabs coalesce one slow transcript read and one serialization", async () => {
  let reads = 0
  const messages = [msg("shared snapshot")]
  const armedBatches: (() => void)[] = []
  const h = await startHarness({
    maxConnections: 16,
    scheduleSubscriptionFlush: (flush) => {
      armedBatches.push(flush)
    },
    readTranscript: () => {
      reads++
      const until = Date.now() + 20
      while (Date.now() < until) {
        // Deliberately synchronous like the real readFileSync + parse path.
      }
      return { messages }
    },
  })
  try {
    const clients = await Promise.all(Array.from({ length: 8 }, () => connectClient(h.port)))
    await Promise.all(clients.map((client) => client.next()))
    for (const client of clients) {
      client.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "shared" }))
    }
    await waitFor(
      () => h.appSocket.registry.subscribers("shared").length === 8,
      "all 8 tabs registered as subscribers",
    )
    assert.equal(reads, 0, "the batch defers the read — nothing is read while subscriptions accumulate")
    assert.equal(armedBatches.length, 1, "8 subscriptions arm ONE batch, not one batch each")
    armedBatches[0]!() // the batch boundary, made explicit
    const pushes = await Promise.all(clients.map((client) => client.next()))
    for (const push of pushes) {
      assert.equal(push.t, "transcript")
      if (push.t === "transcript") assert.deepEqual(push.messages, messages)
    }
    assert.equal(reads, 1, "all tabs in one subscription batch share the synchronous parse")
    assert.equal(h.appSocket.transcriptEncodes, 1, "all tabs share the exact encoded frame")
    assert.equal(h.appSocket.transcriptCacheEntries, 1)
    assert.ok(h.appSocket.transcriptCacheBytes > 0)

    for (const client of clients) {
      client.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "shared" }))
    }
    await Promise.all(clients.map((client) => client.expectNone(50)))
    assert.equal(reads, 1, "duplicate subscriptions remain true no-ops")
    assert.equal(h.appSocket.transcriptEncodes, 1)
    assert.equal(armedBatches.length, 1, "a duplicate subscription arms no second batch either")
    for (const client of clients) client.ws.close()
  } finally {
    await h.close()
  }
})

// The batch has TWO independent reasons to read once: the snapshot cache, and the batch-local memo of
// each slug's result. The cache normally answers first and hides the memo entirely — deleting the memo
// leaves the check above green — so pin the memo where the cache cannot help: with caching switched off,
// only the memo can still collapse 8 tabs onto one read. That is the configuration a too-large frame or
// an exhausted entry budget produces in production, i.e. exactly when a per-subscriber read hurts most.
test("resource control: one batch reads once even when the snapshot cache is disabled", async () => {
  let reads = 0
  const armedBatches: (() => void)[] = []
  const h = await startHarness({
    maxConnections: 16,
    maxTranscriptCacheEntries: 0,
    scheduleSubscriptionFlush: (flush) => {
      armedBatches.push(flush)
    },
    readTranscript: () => {
      reads++
      return { messages: [msg("uncached")] }
    },
  })
  try {
    const clients = await Promise.all(Array.from({ length: 8 }, () => connectClient(h.port)))
    await Promise.all(clients.map((client) => client.next()))
    for (const client of clients) {
      client.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "shared" }))
    }
    await waitFor(
      () => h.appSocket.registry.subscribers("shared").length === 8,
      "all 8 tabs registered as subscribers",
    )
    assert.equal(armedBatches.length, 1)
    armedBatches[0]!()
    const pushes = await Promise.all(clients.map((client) => client.next()))
    for (const push of pushes) assert.equal(push.t, "transcript")
    assert.equal(reads, 1, "the batch-local result memo carries the batch when nothing is cached")
    assert.equal(h.appSocket.transcriptCacheEntries, 0, "nothing was retained — the cache is off")
    for (const client of clients) client.ws.close()
  } finally {
    await h.close()
  }
})

// What churn collapsing actually means is BATCH-LOCAL: one batch's Map+Set folds however many sub/unsub
// frames it received onto one read and one surviving subscription. The batch BOUNDARY is not the
// client's to set. These 81 frames run ~4.4KB, past the socket's read boundary, so the kernel hands the
// server two chunks in two poll iterations often enough to matter — measured 2026-08-18: 6 runs in 100
// split on an idle machine, and full-suite runs on 08-14 and 08-18 read twice. Under a real setImmediate
// that is one batch per chunk, and each re-reads by DESIGN, because a later batch invalidates the
// retained snapshot so a late subscriber still sees disk truth. Force every frame into its own poll
// iteration and the pre-2026-08-18 shape of this test reads 16 times and ends UNSUBSCRIBED. So inject
// the boundary the way the two coalescing tests above do, and only fire it once every frame is provably
// inside the batch.
test("resource control: rapid alternating sub/unsub churn collapses to one surviving read", async () => {
  const readSlugs: string[] = []
  const armedBatches: (() => void)[] = []
  const h = await startHarness({
    maxMessagesPerWindow: 200,
    scheduleSubscriptionFlush: (flush) => {
      armedBatches.push(flush)
    },
    readTranscript: (slug) => {
      readSlugs.push(slug)
      return { messages: [msg("stable")] }
    },
  })
  try {
    const c = await connectClient(h.port)
    await c.next()
    const sub = JSON.stringify({ t: "sub", topic: "transcript", slug: "churn" })
    const unsub = JSON.stringify({ t: "unsub", topic: "transcript", slug: "churn" })
    for (let i = 0; i < 40; i++) {
      c.ws.send(sub)
      c.ws.send(unsub)
    }
    c.ws.send(sub)
    // Frames are handled in order, so this trailing marker registering proves every churn frame ahead of
    // it has been handled — whatever the kernel did with the chunk boundaries.
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "churn-tail" }))
    await waitFor(
      () => h.appSocket.registry.hasSubscribers("churn-tail"),
      "every churn frame to be handled",
    )
    assert.equal(armedBatches.length, 1, "the whole burst arms ONE batch, not one per socket read")
    assert.deepEqual(readSlugs, [], "the batch defers every read until its boundary")
    armedBatches[0]!()
    const pushed = await c.next()
    assert.equal(pushed.t, "transcript")
    assert.deepEqual(
      readSlugs.sort(),
      ["churn", "churn-tail"],
      "81 alternating frames collapse onto ONE read of the churned slug",
    )
    assert.equal(h.appSocket.registry.hasSubscribers("churn"), true)
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("resource control: per-origin and global sliding read budgets are fair, typed, and recover", async () => {
  let at = 0
  let reads = 0
  const h = await startHarness({
    now: () => at,
    maxTranscriptReadsPerOrigin: 2,
    maxTranscriptReadsOverall: 3,
    transcriptReadWindowMs: 1_000,
    readTranscript: (slug) => {
      reads++
      return { messages: [msg(slug)] }
    },
  })
  try {
    const originA = await connectClient(h.port)
    const originB = await connectClient(h.port, "/_frizz/ws", {
      origin: `http://localhost:${h.port}`,
      headers: { host: `localhost:${h.port}` },
    })
    await Promise.all([originA.next(), originB.next()])
    const sub = (client: typeof originA, slug: string) => {
      client.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug }))
    }
    const unsub = async (client: typeof originA, slug: string) => {
      client.ws.send(JSON.stringify({ t: "unsub", topic: "transcript", slug }))
      await delay(10)
    }

    sub(originA, "a-one")
    assert.equal((await originA.next()).t, "transcript")
    await unsub(originA, "a-one")
    sub(originA, "a-two")
    assert.equal((await originA.next()).t, "transcript")
    await unsub(originA, "a-two")
    sub(originA, "a-limited")
    assert.deepEqual(await originA.next(), {
      t: "resource-limited",
      resource: "transcript-read",
      scope: "origin",
      slug: "a-limited",
      retryAfterMs: 1_000,
    })
    assert.equal(h.appSocket.registry.hasSubscribers("a-limited"), false)
    assert.equal(reads, 2)

    // A's rejected request consumed no global token, so another trusted loopback origin gets its fair read.
    sub(originB, "b-one")
    assert.equal((await originB.next()).t, "transcript")
    await unsub(originB, "b-one")
    sub(originB, "b-global")
    assert.deepEqual(await originB.next(), {
      t: "resource-limited",
      resource: "transcript-read",
      scope: "global",
      slug: "b-global",
      retryAfterMs: 1_000,
    })
    assert.equal(reads, 3)

    at = 1_001
    sub(originA, "a-limited")
    const recovered = await originA.next()
    assert.equal(recovered.t, "transcript")
    if (recovered.t === "transcript") assert.deepEqual(recovered.messages, [msg("a-limited")])
    assert.equal(reads, 4)
    originA.ws.close()
    originB.ws.close()
  } finally {
    await h.close()
  }
})

test("resource control: a sliding window does not amplify bursts across a fixed-window boundary", async () => {
  let at = 999
  let reads = 0
  const h = await startHarness({
    now: () => at,
    maxTranscriptReadsPerOrigin: 2,
    maxTranscriptReadsOverall: 2,
    transcriptReadWindowMs: 1_000,
    readTranscript: (slug) => {
      reads++
      return { messages: [msg(slug)] }
    },
  })
  try {
    const c = await connectClient(h.port)
    await c.next()
    const readThenUnsub = async (slug: string) => {
      c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug }))
      assert.equal((await c.next()).t, "transcript")
      c.ws.send(JSON.stringify({ t: "unsub", topic: "transcript", slug }))
      await delay(10)
    }
    await readThenUnsub("edge-one")
    await readThenUnsub("edge-two")

    at = 1_001 // only 2ms later, despite crossing a conventional 1s bucket boundary
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "edge-denied" }))
    const denied = await c.next()
    assert.equal(denied.t, "resource-limited")
    if (denied.t === "resource-limited") assert.equal(denied.retryAfterMs, 998)
    assert.equal(reads, 2)

    at = 1_999
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "edge-recovered" }))
    assert.equal((await c.next()).t, "transcript")
    assert.equal(reads, 3)
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("protocol: a transcript frame exactly at the logical byte limit is delivered", async () => {
  const messages = [msg("x".repeat(2_048))]
  const frame: SocketServerMsg = { t: "transcript", slug: "boundary", messages }
  const exactBytes = Buffer.byteLength(JSON.stringify(frame), "utf8")
  const h = await startHarness({
    maxLogicalFrameBytes: exactBytes,
    readTranscript: () => ({ messages }),
  })
  try {
    const c = await connectClient(h.port)
    await c.next() // hello
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "boundary" }))
    assert.deepEqual(await c.next(), frame)
    assert.equal(c.ws.readyState, WebSocket.OPEN)
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("protocol: a one-byte-over Unicode transcript pauses only that slug and an explicit retry recovers after shrink", async () => {
  let current = [msg("🟣".repeat(1_024))]
  const oversizedFrame: SocketServerMsg = { t: "transcript", slug: "unicode", messages: current }
  const encoded = JSON.stringify(oversizedFrame)
  const actualBytes = Buffer.byteLength(encoded, "utf8")
  assert.ok(actualBytes > encoded.length, "fixture must distinguish UTF-8 bytes from JS code units")

  let reads = 0
  const h = await startHarness({
    maxLogicalFrameBytes: actualBytes - 1,
    readTranscript: () => {
      reads++
      return { messages: current }
    },
  })
  try {
    const c = await connectClient(h.port)
    await c.next() // hello
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "unicode" }))
    assert.deepEqual(await c.next(), {
      t: "payload-too-large",
      channel: "transcript",
      slug: "unicode",
      actualBytes,
      maxBytes: actualBytes - 1,
    })
    assert.equal(c.ws.readyState, WebSocket.OPEN, "the board socket remains healthy")
    assert.equal(h.appSocket.registry.hasSubscribers("unicode"), false)
    assert.equal(reads, 1)
    assert.equal(h.appSocket.transcriptEncodes, 1, "the failed frame is serialized exactly once")

    h.transcriptChange.emit(["unicode"])
    await c.expectNone(50)
    assert.equal(reads, 1, "a paused slug cannot create a read/serialize retry loop")
    assert.equal(h.appSocket.transcriptEncodes, 1)

    current = [msg("small again")]
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "unicode" }))
    const recovered = await c.next()
    assert.equal(recovered.t, "transcript")
    if (recovered.t === "transcript") assert.deepEqual(recovered.messages, current)
    assert.equal(reads, 2, "an explicit retry performs exactly one fresh read")
    assert.equal(h.appSocket.transcriptEncodes, 2)
    assert.equal(h.appSocket.registry.hasSubscribers("unicode"), true)
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("protocol: transcriptChange pushes to subscribers, dedups unchanged, respects unsub", async () => {
  const h = await startHarness()
  h.transcripts.set("foo", [msg("v1")])
  try {
    const c = await connectClient(h.port)
    await c.next() // hello
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "foo" }))
    await c.next() // immediate v1 push (also seeds the dedup signature)

    // Unchanged content → deduped, no push.
    h.transcriptChange.emit(["foo"])
    await c.expectNone()

    // Changed content → push v2.
    h.transcripts.set("foo", [msg("v1"), msg("v2")])
    h.transcriptChange.emit(["foo"])
    const push = await c.next()
    assert.equal(push.t, "transcript")
    if (push.t === "transcript") assert.deepEqual(push.messages, [msg("v1"), msg("v2")])

    // Re-emit same content → deduped.
    h.transcriptChange.emit(["foo"])
    await c.expectNone()

    // Unsub → no more pushes even on change.
    c.ws.send(JSON.stringify({ t: "unsub", topic: "transcript", slug: "foo" }))
    await delay(50) // let the unsub land server-side
    h.transcripts.set("foo", [msg("v3")])
    h.transcriptChange.emit(["foo"])
    await c.expectNone()

    c.ws.close()
  } finally {
    await h.close()
  }
})

test("resource control: duplicate invalidations coalesce and a budget-delayed refresh recovers once", async () => {
  let reads = 0
  let current = [msg("v1")]
  const h = await startHarness({
    maxTranscriptReadsPerOrigin: 8,
    maxTranscriptReadsOverall: 1,
    transcriptReadWindowMs: 25,
    readTranscript: () => {
      reads++
      return { messages: current }
    },
  })
  try {
    const c = await connectClient(h.port)
    await c.next()
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "coalesced" }))
    assert.equal((await c.next()).t, "transcript")
    assert.equal(reads, 1)

    current = [msg("v2")]
    h.transcriptChange.emit(["coalesced"])
    h.transcriptChange.emit(["coalesced", "coalesced"])
    const refreshed = await c.next(500)
    assert.equal(refreshed.t, "transcript")
    if (refreshed.t === "transcript") assert.deepEqual(refreshed.messages, current)
    assert.equal(reads, 2, "three same-turn invalidations become one eventual full read")
    assert.equal(h.appSocket.pendingTranscriptRefreshes, 0)
    assert.equal(h.appSocket.transcriptCacheEntries, 1)
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("resource control: snapshot cache is entry/byte bounded and last-unsubscribe cannot leak forgotten content", async () => {
  const snapshots = new Map<string, TranscriptMessage[]>([
    ["cache-a", [msg("a")]],
    ["cache-b", [msg("b")]],
    ["cache-c", [msg("c")]],
    ["forgotten", [msg("must disappear")]],
  ])
  const sampleText = JSON.stringify({ t: "transcript", slug: "cache-a", messages: snapshots.get("cache-a") })
  const oneEntryWeight = Math.max(Buffer.byteLength(sampleText, "utf8"), sampleText.length * 2)
  let reads = 0
  const h = await startHarness({
    maxConnections: 8,
    maxTranscriptCacheEntries: 2,
    maxTranscriptCacheBytes: oneEntryWeight * 2,
    readTranscript: (slug) => {
      reads++
      return { messages: snapshots.get(slug) ?? [] }
    },
  })
  try {
    const clients = await Promise.all(Array.from({ length: 4 }, () => connectClient(h.port)))
    await Promise.all(clients.map((client) => client.next()))
    for (let i = 0; i < 3; i++) {
      const slug = `cache-${String.fromCharCode(97 + i)}`
      clients[i].ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug }))
      assert.equal((await clients[i].next()).t, "transcript")
    }
    assert.equal(reads, 3)
    assert.equal(h.appSocket.transcriptCacheEntries, 2)
    assert.ok(h.appSocket.transcriptCacheBytes <= oneEntryWeight * 2)

    const forgotten = clients[3]
    forgotten.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "forgotten" }))
    assert.equal((await forgotten.next()).t, "transcript")
    assert.equal(reads, 4)
    forgotten.ws.send(JSON.stringify({ t: "unsub", topic: "transcript", slug: "forgotten" }))
    await delay(20)
    assert.equal(h.appSocket.registry.hasSubscribers("forgotten"), false)
    snapshots.set("forgotten", []) // registry/thread deletion can happen without a transcript tail edge

    forgotten.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "forgotten" }))
    const afterDelete = await forgotten.next()
    assert.equal(afterDelete.t, "transcript")
    if (afterDelete.t === "transcript") assert.deepEqual(afterDelete.messages, [])
    assert.equal(reads, 5, "last-unsubscribe evicts, so a forgotten transcript is read as empty")
    for (const client of clients) client.ws.close()
  } finally {
    await h.close()
  }
})

test("resource control: shutdown cancels a budget retry and drains cache/pending work without another read", async () => {
  let reads = 0
  let current = [msg("v1")]
  const h = await startHarness({
    maxTranscriptReadsPerOrigin: 1,
    maxTranscriptReadsOverall: 1,
    transcriptReadWindowMs: 1_000,
    readTranscript: () => {
      reads++
      return { messages: current }
    },
  })
  try {
    const c = await connectClient(h.port)
    await c.next()
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "shutdown" }))
    await c.next()
    assert.equal(reads, 1)

    current = [msg("v2")]
    h.transcriptChange.emit(["shutdown"])
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(h.appSocket.pendingTranscriptRefreshes, 1)
    const closing = h.appSocket.close()
    await closing
    await delay(30)
    assert.equal(reads, 1)
    assert.equal(h.appSocket.pendingTranscriptRefreshes, 0)
    assert.equal(h.appSocket.transcriptCacheEntries, 0)
    assert.equal(h.appSocket.transcriptCacheBytes, 0)
    assert.equal(h.appSocket.connectionCount, 0)
  } finally {
    await h.close()
  }
})

test("protocol: a late second subscriber does NOT starve the first of a pending change (M1)", async () => {
  // Regression for the shared-lastSig seeding bug: two clients on one slug; content changes AFTER A
  // subscribed but BEFORE the tailer tick; B subscribes in that gap. B's immediate push must not seed the
  // shared dedup signature such that the subsequent broadcast is suppressed for A.
  const h = await startHarness()
  h.transcripts.set("foo", [msg("v1")])
  try {
    const a = await connectClient(h.port)
    await a.next() // hello
    a.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "foo" }))
    const aFirst = await a.next()
    assert.equal(aFirst.t, "transcript")
    if (aFirst.t === "transcript") assert.deepEqual(aFirst.messages, [msg("v1")])

    // Content advances on disk (agent wrote a turn) before the tailer ticks.
    h.transcripts.set("foo", [msg("v1"), msg("v2")])

    // B subscribes in the gap → gets v2 immediately, but must NOT seed lastSig away from A's v1.
    const b = await connectClient(h.port)
    await b.next() // hello
    b.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "foo" }))
    const bFirst = await b.next()
    assert.equal(bFirst.t, "transcript")
    if (bFirst.t === "transcript") assert.deepEqual(bFirst.messages, [msg("v1"), msg("v2")])

    // Tailer tick → the change must broadcast to A (who is still on v1).
    h.transcriptChange.emit(["foo"])
    const aSecond = await a.next()
    assert.equal(aSecond.t, "transcript")
    if (aSecond.t === "transcript") assert.deepEqual(aSecond.messages, [msg("v1"), msg("v2")])

    a.ws.close()
    b.ws.close()
  } finally {
    await h.close()
  }
})

test("protocol: lastSig is reclaimed on last-unsub and on close (no leak)", async () => {
  const h = await startHarness()
  h.transcripts.set("foo", [msg("v1")])
  try {
    const c = await connectClient(h.port)
    await c.next() // hello
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "foo" }))
    await c.next() // push seeds lastSig[foo] (sole subscriber)
    assert.equal(h.appSocket.lastSigSize, 1)

    c.ws.send(JSON.stringify({ t: "unsub", topic: "transcript", slug: "foo" }))
    await delay(50)
    assert.equal(h.appSocket.lastSigSize, 0) // reclaimed on last-unsub

    // Re-sub then close without unsub → close reclaims it.
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "foo" }))
    await c.next()
    assert.equal(h.appSocket.lastSigSize, 1)
    c.ws.close()
    await once(c.ws, "close")
    await delay(50)
    assert.equal(h.appSocket.lastSigSize, 0)
  } finally {
    await h.close()
  }
})

test("protocol: a change for a slug nobody subscribes is ignored", async () => {
  const h = await startHarness()
  h.transcripts.set("bar", [msg("x")])
  try {
    const c = await connectClient(h.port)
    await c.next() // hello
    h.transcriptChange.emit(["bar"]) // no subscribers
    await c.expectNone()
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("protocol: closing the socket removes it from the registry (leak-guard)", async () => {
  const h = await startHarness()
  h.transcripts.set("foo", [msg("v1")])
  try {
    const c = await connectClient(h.port)
    await c.next() // hello
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "foo" }))
    await c.next() // push
    assert.equal(h.appSocket.registry.hasSubscribers("foo"), true)

    c.ws.close()
    await once(c.ws, "close")
    await delay(50) // let the server-side close handler run
    assert.equal(h.appSocket.registry.connCount, 0)
    assert.equal(h.appSocket.registry.slugCount, 0)
    assert.equal(h.appSocket.registry.hasSubscribers("foo"), false)
  } finally {
    await h.close()
  }
})

test("protocol: a non-/ws upgrade is rejected", async () => {
  const h = await startHarness()
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}/nope`)
    const [err] = (await Promise.race([
      once(ws, "error"),
      once(ws, "open").then(() => [null]),
    ])) as [Error | null]
    assert.ok(err, "expected the /nope upgrade to be rejected")
    try {
      ws.close()
    } catch {
      // already closed
    }
  } finally {
    await h.close()
  }
})

test("protocol: close rejects new upgrades and closes every open socket", async () => {
  const h = await startHarness()
  const client = await connectClient(h.port)
  await client.next() // hello
  const clientClosed = once(client.ws, "close")
  try {
    const firstClose = h.appSocket.close()
    assert.equal(h.appSocket.close(), firstClose, "close is one idempotent drain promise")
    assert.equal(await rejectedClient(h.port), 503, "new upgrades are rejected as soon as close begins")
    await firstClose
    await clientClosed
    assert.equal(h.appSocket.registry.connCount, 0)
  } finally {
    await h.close()
  }
})

// ── the FILE topic ──────────────────────────────────────────────────────────────────────────────────
// A reader subscribes to the file it shows; the server arms a watch through the injected seam and
// pushes `file-changed` with the path AS SUBSCRIBED. What these pin: the frame carries no bytes and
// the client's own key, an unsub releases the watch, a close releases every watch the connection
// held, a refused path arms nothing and closes nothing, and the per-connection cap holds.

function fakeWatcher() {
  const armed = new Map<string, () => void>()
  const released: string[] = []
  return {
    armed,
    released,
    watchFile(path: string, onChange: () => void): () => void {
      if (path.includes("refused")) throw new Error("Local file is outside Frizz's trusted roots")
      armed.set(path, onChange)
      return () => {
        armed.delete(path)
        released.push(path)
      }
    },
  }
}

test("file topic: a change on a subscribed file is pushed as file-changed with the subscribed path", async () => {
  const fake = fakeWatcher()
  const h = await startHarness({ watchFile: fake.watchFile })
  try {
    const c = await connectClient(h.port)
    await c.next() // hello
    c.ws.send(JSON.stringify({ t: "sub", topic: "file", path: "/repo/README.md" }))
    await waitFor(() => fake.armed.has("/repo/README.md"), "the watch to arm")
    assert.equal(h.appSocket.fileWatchCount, 1)
    fake.armed.get("/repo/README.md")!()
    assert.deepEqual(await c.next(), { t: "file-changed", path: "/repo/README.md" })

    // A duplicate subscription is a no-op: one watch, and one frame per change.
    c.ws.send(JSON.stringify({ t: "sub", topic: "file", path: "/repo/README.md" }))
    await delay(50)
    assert.equal(h.appSocket.fileWatchCount, 1)

    c.ws.send(JSON.stringify({ t: "unsub", topic: "file", path: "/repo/README.md" }))
    await waitFor(() => fake.released.length === 1, "the release")
    assert.equal(h.appSocket.fileWatchCount, 0)
    assert.equal(fake.armed.size, 0)
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("a remote socket reads the board, and watches only files a remote caller may read", async () => {
  const fake = fakeWatcher()
  const refusals: Array<Record<string, unknown>> = []
  const h = await startHarness({
    watchFile: fake.watchFile,
    mayReadRemotely: (path: string) => path === "/repo/README.md",
    refusedRemotely: (_request: unknown, detail: Record<string, unknown>) => void refusals.push(detail),
  })
  const stamp = (via: "public" | "network" | "loopback", access?: "full" | "read-and-answer") => ({
    headers: { "x-frizz-caller": encodeCallerStamp({ via, remote: "127.0.0.1", session: "Ab3dE9xY", ...(access ? { access } : {}) }) },
  })
  try {
    for (const options of [stamp("public", "read-and-answer"), stamp("network")]) {
      const remote = await connectClient(h.port, "/_frizz/ws", options)
      await remote.next() // hello
      remote.ws.send(JSON.stringify({ t: "sub", topic: "file", path: "/home/me/.ssh/id_rsa" }))
      remote.ws.send(JSON.stringify({ t: "sub", topic: "file", path: "/repo/README.md" }))
      await waitFor(() => fake.armed.has("/repo/README.md"), "the readable file's watch")
      assert.equal(fake.armed.has("/home/me/.ssh/id_rsa"), false)
      assert.deepEqual(refusals.pop(), { socket: "file" })
      remote.ws.close()
      await waitFor(() => !fake.armed.has("/repo/README.md"), "the release")
    }
    // The machine's own tab, stamped or not, is not asked, and a device with full control reads what it can.
    for (const options of [stamp("loopback"), {}, stamp("public", "full"), stamp("public")]) {
      const local = await connectClient(h.port, "/_frizz/ws", options)
      await local.next()
      local.ws.send(JSON.stringify({ t: "sub", topic: "file", path: "/home/me/.ssh/id_rsa" }))
      await waitFor(() => fake.armed.has("/home/me/.ssh/id_rsa"), "the local watch")
      local.ws.close()
      await waitFor(() => !fake.armed.has("/home/me/.ssh/id_rsa"), "the release")
    }
    assert.deepEqual(refusals, [])
  } finally {
    await h.close()
  }
})

// The header of a PNG of this size: all the server reads to size one.
function png(width: number, height: number): Buffer {
  const b = Buffer.alloc(33)
  b.writeUInt32BE(0x89504e47, 0)
  b.writeUInt32BE(0x0d0a1a0a, 4)
  b.writeUInt32BE(13, 8)
  b.write("IHDR", 12, "latin1")
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b
}

// A picture's size says its file exists, so a read-and-answer socket is sent only the sizes of files it may
// open, even when a local tab already holds the same window and the shared snapshot carries them all.
test("a remote socket that may only read and answer gets the sizes of the pictures it may open, and no others", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "frizz-socket-sizes-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, "repo"))
  mkdirSync(join(root, "home"))
  const shot = join(root, "repo", "shot.png")
  const secret = join(root, "home", "private.png")
  writeFileSync(shot, png(1440, 900))
  writeFileSync(secret, png(800, 600))
  const sized = (text: string): TranscriptMessage => ({ ...msg(text), imageSizes: { [shot]: [1440, 900], [secret]: [800, 600] } })
  // One look at the project roots per snapshot, never one per picture.
  let policies = 0
  const h = await startHarness({
    remoteReadPolicy: () => {
      policies += 1
      return (path: string) => (path.startsWith(join(root, "repo")) ? path : null)
    },
  })
  const stamp = { headers: { "x-frizz-caller": encodeCallerStamp({ via: "public", remote: "127.0.0.1", session: "Ab3dE9xY", access: "read-and-answer" }) } }
  try {
    const window = ["one", "two", "three", "four", "five", "six"].map(sized)
    h.transcripts.set("t", window)
    const local = await connectClient(h.port, "/_frizz/ws?patch=1")
    await local.next()
    local.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "t" }))
    const localFirst = await local.next()
    assert.ok(localFirst.t === "transcript")
    assert.deepEqual(localFirst.messages[0].imageSizes, { [shot]: [1440, 900], [secret]: [800, 600] })

    const remote = await connectClient(h.port, "/_frizz/ws?patch=1", stamp)
    await remote.next()
    remote.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "t" }))
    const remoteFirst = await remote.next()
    assert.ok(remoteFirst.t === "transcript")
    assert.deepEqual(remoteFirst.messages[0].imageSizes, { [shot]: [1440, 900] })

    // The next message reaches the remote socket as a tail of the window it holds, cut the same way.
    h.transcripts.set("t", [...window, sized("seven")])
    h.transcriptChange.emit(["t"])
    const remoteNext = await remote.next()
    assert.ok(remoteNext.t === "transcript-tail", `expected a tail, got ${remoteNext.t}`)
    assert.deepEqual(remoteNext.messages.map((m) => m.imageSizes), [{ [shot]: [1440, 900] }])
    assert.equal(policies, 2, "one policy per confined snapshot")
    const localNext = await local.next()
    assert.ok(localNext.t === "transcript-tail")
    assert.deepEqual(localNext.messages[0].imageSizes, { [shot]: [1440, 900], [secret]: [800, 600] })

    // A window with no picture in it never looks the roots up at all.
    h.transcripts.set("words", [msg("no pictures"), msg("still none")])
    remote.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "words" }))
    const words = await remote.next()
    assert.ok(words.t === "transcript" && words.slug === "words")
    assert.equal(policies, 2, "no policy for a window without pictures")
    local.ws.close()
    remote.ws.close()
  } finally {
    await h.close()
  }
})

test("file topic: a closed connection releases every watch it held", async () => {
  const fake = fakeWatcher()
  const h = await startHarness({ watchFile: fake.watchFile })
  try {
    const c = await connectClient(h.port)
    await c.next()
    c.ws.send(JSON.stringify({ t: "sub", topic: "file", path: "/repo/a.ts" }))
    c.ws.send(JSON.stringify({ t: "sub", topic: "file", path: "/repo/b.ts" }))
    await waitFor(() => fake.armed.size === 2, "both watches")
    assert.equal(h.appSocket.fileWatchCount, 2)
    c.ws.close()
    await waitFor(() => fake.released.length === 2, "both releases")
    assert.equal(h.appSocket.fileWatchCount, 0)
  } finally {
    await h.close()
  }
})

test("file topic: a refused path arms nothing and leaves the socket open; the cap closes it", async () => {
  const fake = fakeWatcher()
  const h = await startHarness({ watchFile: fake.watchFile, maxFileWatchesPerConnection: 2 })
  try {
    const c = await connectClient(h.port)
    await c.next()
    c.ws.send(JSON.stringify({ t: "sub", topic: "file", path: "/etc/refused.md" }))
    await delay(50)
    assert.equal(fake.armed.size, 0)
    assert.equal(c.ws.readyState, WebSocket.OPEN, "a refused watch is not a policy violation")

    c.ws.send(JSON.stringify({ t: "sub", topic: "file", path: "/repo/a.ts" }))
    c.ws.send(JSON.stringify({ t: "sub", topic: "file", path: "/repo/b.ts" }))
    await waitFor(() => fake.armed.size === 2, "two watches under the cap")
    c.ws.send(JSON.stringify({ t: "sub", topic: "file", path: "/repo/c.ts" }))
    const [code] = (await once(c.ws, "close")) as [number]
    assert.equal(code, 1008)
    await waitFor(() => h.appSocket.fileWatchCount === 0, "the close to release the watches")
  } finally {
    await h.close()
  }
})

test("file topic: a malformed file frame is rejected like any other", async () => {
  const h = await startHarness({ watchFile: fakeWatcher().watchFile })
  try {
    const c = await connectClient(h.port)
    await c.next()
    c.ws.send(JSON.stringify({ t: "sub", topic: "file", path: "" }))
    const [code] = (await once(c.ws, "close")) as [number]
    assert.equal(code, 1008)
  } finally {
    await h.close()
  }
})

test("a transcript too cold to read at once is caught up first: no read, no frame, then the push", async () => {
  let reads = 0
  let folding: Promise<void> | undefined
  const h = await startHarness({
    catchUpTranscript: () => folding,
    readTranscript: () => {
      reads++
      return { messages: [msg(`read-${reads}`)] }
    },
  })
  const deferred = () => {
    let settle!: () => void
    folding = new Promise<void>((r) => { settle = () => { folding = undefined; r() } })
    return settle
  }
  try {
    // A subscribe: the fold runs first, and the push follows it.
    let finish = deferred()
    const client = await connectClient(h.port)
    await client.next()
    client.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "cold" }))
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(reads, 0, "the read ran before the fold had caught up")
    finish()
    const first = await client.next()
    assert.equal(first.t, "transcript")
    assert.equal(reads, 1)

    // A change on a subscribed thread that has fallen far behind: the same, and changes meanwhile share one read.
    finish = deferred()
    h.transcriptChange.emit(["cold"])
    await new Promise((r) => setTimeout(r, 20))
    h.transcriptChange.emit(["cold"])
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(reads, 1, "a change read a transcript still folding")
    finish()
    const second = await client.next()
    assert.equal(second.t, "transcript")
    assert.equal(reads, 2)

    // Unsubscribed before the fold finished: nothing is read for nobody.
    finish = deferred()
    client.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "gone" }))
    await new Promise((r) => setTimeout(r, 20))
    client.ws.send(JSON.stringify({ t: "unsub", topic: "transcript", slug: "gone" }))
    await new Promise((r) => setTimeout(r, 20))
    finish()
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(reads, 2)
    client.ws.close()
  } finally {
    await h.close()
  }
})

// ── patches (`/ws?patch=1`) ─────────────────────────────────────────────────────────────────────────
// A connection that asks for patches is sent each change as the difference from what it holds; every
// other connection — an open tab from before the server learned patches — is sent whole values, as
// before. Both halves are pinned here, and the rebuild is checked against the server's own value.

test("patches: a transcript change reaches a patch client as a tail it rebuilds exactly, and a plain client whole", async () => {
  const h = await startHarness()
  const window = (from: number, to: number, last = "") =>
    Array.from({ length: to - from }, (_, i) => msg(`message ${from + i}${i === to - from - 1 ? last : ""}`))
  h.transcripts.set("long", window(0, 40))
  try {
    const patched = await connectClient(h.port, "/_frizz/ws?patch=1")
    const plain = await connectClient(h.port)
    await patched.next()
    await plain.next()
    for (const c of [patched, plain]) c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "long" }))
    const first = await patched.next()
    assert.equal(first.t, "transcript", "a subscription always starts whole")
    if (first.t !== "transcript") return
    assert.equal((await plain.next()).t, "transcript")
    let held = first.messages

    // The window slides by one and its last message changes in place: what an agent's turn does.
    for (const next of [window(1, 41), window(1, 41, " (edited)"), window(3, 43)]) {
      h.transcripts.set("long", next)
      h.transcriptChange.emit(["long"])
      const tail = await patched.next()
      assert.equal(tail.t, "transcript-tail", JSON.stringify(tail).slice(0, 120))
      if (tail.t !== "transcript-tail") return
      assert.equal(tail.from, held.length)
      assert.ok(tail.messages.length <= 3, `only the changed tail rides the frame (${tail.messages.length})`)
      held = held.slice(tail.drop, tail.drop + tail.keep).concat(tail.messages)
      assert.deepEqual(held, next, "the rebuilt window is the server's")
      const whole = await plain.next()
      assert.equal(whole.t, "transcript", "a client that did not ask for patches is sent the window whole")
      if (whole.t === "transcript") assert.deepEqual(whole.messages, next)
    }

    // The same window read again sends nothing to either.
    h.transcriptChange.emit(["long"])
    await patched.expectNone(50)
    await plain.expectNone(10)

    // A resubscription starts whole again, from nothing held.
    patched.ws.send(JSON.stringify({ t: "unsub", topic: "transcript", slug: "long" }))
    patched.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "long" }))
    const again = await patched.next()
    assert.equal(again.t, "transcript")
    if (again.t === "transcript") assert.deepEqual(again.messages, held)
    patched.ws.close()
    plain.ws.close()
  } finally {
    await h.close()
  }
})

test("patches: a window that shares nothing with the last one goes whole", async () => {
  const h = await startHarness()
  h.transcripts.set("swap", [msg("a"), msg("b")])
  try {
    const c = await connectClient(h.port, "/_frizz/ws?patch=1")
    await c.next()
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "swap" }))
    assert.equal((await c.next()).t, "transcript")
    h.transcripts.set("swap", [msg("c"), msg("d")])
    h.transcriptChange.emit(["swap"])
    const next = await c.next()
    assert.equal(next.t, "transcript")
    if (next.t === "transcript") assert.deepEqual(next.messages, [msg("c"), msg("d")])
    c.ws.close()
  } finally {
    await h.close()
  }
})

// A SUBSCRIPTION THAT NAMES THE WINDOW HELD (`sub` with `held`): the window an HTTP read delivered as
// the thread opened, or the one a dropped socket left behind. It is answered with only what the client
// lacks, against exactly what it named, and never trusted past a message that differs.
test("held: a sub naming the window held is answered with the tail it lacks, or an empty tail when it lacks nothing", async () => {
  const page = { beforeCursor: "c-1", hasEarlier: true, reachedTurnBoundary: true, transcriptKey: "k-1" }
  const window = (from: number, to: number, last = "") =>
    Array.from({ length: to - from }, (_, i) => msg(`message ${from + i}${i === to - from - 1 ? last : ""}`))
  let current = window(0, 40)
  const h = await startHarness({ readTranscript: () => ({ messages: current, page }) })
  const digests = (messages: TranscriptMessage[]) => messages.map((m) => transcriptMessageDigest(JSON.stringify(m)))
  const rebuild = (held: TranscriptMessage[], m: SocketServerMsg) => {
    if (m.t !== "transcript-tail") return assert.fail(`not a tail: ${JSON.stringify(m).slice(0, 120)}`)
    assert.equal(m.from, held.length)
    return held.slice(m.drop, m.drop + m.keep).concat(m.messages)
  }
  try {
    const c = await connectClient(h.port, "/_frizz/ws?patch=1")
    await c.next() // hello

    // Holding the window as it is: an empty tail with the page, a few hundred bytes for a 40-message window.
    const held = window(0, 40)
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "t", held: digests(held) }))
    const same = await c.next()
    assert.equal(same.t, "transcript-tail")
    if (same.t === "transcript-tail") {
      assert.deepEqual(same.messages, [])
      assert.deepEqual(same.page, page, "the page rides it, so the client's envelope is current too")
    }
    assert.deepEqual(rebuild(held, same), current)

    // Away while the thread moved on: the window slid by three and its last message changed in place.
    // The resumed subscription is sent those messages and nothing else, and the live stream patches on.
    c.ws.send(JSON.stringify({ t: "unsub", topic: "transcript", slug: "t" }))
    current = window(3, 43, " (edited)")
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "t", held: digests(held) }))
    const tail = await c.next()
    let now = rebuild(held, tail)
    assert.deepEqual(now, current)
    if (tail.t === "transcript-tail") assert.equal(tail.messages.length, 3)
    current = window(3, 44)
    h.transcriptChange.emit(["t"])
    now = rebuild(now, await c.next())
    assert.deepEqual(now, current, "a live tail follows the resumed one, against the window it rebuilt")

    // A window that shares nothing with what the client named (another session) goes whole.
    c.ws.send(JSON.stringify({ t: "unsub", topic: "transcript", slug: "t" }))
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "t", held: digests([msg("something else")]) }))
    const whole = await c.next()
    assert.equal(whole.t, "transcript")
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("held: a message the client holds in another shape ends the kept run; a plain connection ignores the claim", async () => {
  const current = [msg("a"), msg("b"), msg("c"), msg("d")]
  const h = await startHarness({ readTranscript: () => ({ messages: current }) })
  try {
    const patched = await connectClient(h.port, "/_frizz/ws?patch=1")
    await patched.next()
    // The client's "b" differs (a field it holds that the server's does not): kept only up to it.
    const held = [msg("a"), { ...msg("b"), extra: true } as TranscriptMessage, msg("c"), msg("d")]
    patched.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "t", held: held.map((m) => transcriptMessageDigest(JSON.stringify(m))) }))
    const tail = await patched.next()
    // A tail of the three messages after it (still smaller than the window), and the client ends exact.
    assert.equal(tail.t, "transcript-tail")
    if (tail.t !== "transcript-tail") throw new Error("expected a tail")
    assert.equal(tail.keep, 1)
    assert.deepEqual(held.slice(tail.drop, tail.drop + tail.keep).concat(tail.messages), current)

    // A connection that did not ask for patches cannot take a tail at all: whole, as before.
    const plain = await connectClient(h.port)
    await plain.next()
    plain.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "t", held: current.map((m) => transcriptMessageDigest(JSON.stringify(m))) }))
    const whole = await plain.next()
    assert.equal(whole.t, "transcript")
    patched.ws.close()
    plain.ws.close()
  } finally {
    await h.close()
  }
})

test("recent: a sub for the recent window is pushed that window, growing from its head, while another gets the whole one", async () => {
  const page = (from: number) => ({ beforeCursor: from > 0 ? `at-${from}` : null, hasEarlier: from > 0, reachedTurnBoundary: true, transcriptKey: "k-1" })
  let all = Array.from({ length: 40 }, (_, i) => msg(`message ${i}`))
  const h = await startHarness({
    readTranscript: () => {
      const read = all
      const from = (start: number) => ({ messages: read.slice(start), page: page(start) })
      return { ...from(0), recent: (recent) => from(typeof recent === "string" ? Number(recent.slice(3)) : read.length - 10) }
    },
  })
  const rebuild = (held: TranscriptMessage[], m: SocketServerMsg) => {
    if (m.t !== "transcript-tail") return assert.fail(`not a tail: ${JSON.stringify(m).slice(0, 120)}`)
    return held.slice(m.drop, m.drop + m.keep).concat(m.messages)
  }
  try {
    const phone = await connectClient(h.port, "/_frizz/ws?patch=1")
    const desktop = await connectClient(h.port, "/_frizz/ws?patch=1")
    const hello = await phone.next()
    assert.equal(hello.t === "hello" && hello.transcriptRecent, true)
    await desktop.next()
    phone.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "t", recent: true }))
    desktop.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "t" }))
    const first = await phone.next()
    const whole = await desktop.next()
    if (first.t !== "transcript" || whole.t !== "transcript") return assert.fail("a subscription starts whole")
    assert.deepEqual(first.messages, all.slice(-10))
    assert.equal(first.page?.beforeCursor, "at-30")
    assert.deepEqual(whole.messages, all)

    let held = first.messages
    for (let n = 0; n < 2; n++) {
      all = [...all, msg(`message ${all.length}`)]
      h.transcriptChange.emit(["t"])
      const tail = await phone.next()
      held = rebuild(held, tail)
      assert.deepEqual(held, all.slice(30), "nothing falls off the head it was opened at")
      if (tail.t === "transcript-tail") assert.equal(tail.messages.length, 1)
      await desktop.next()
    }

    // Back after a drop, naming what it holds: an older head it paged back to is kept, and only the tail is sent.
    phone.ws.send(JSON.stringify({ t: "unsub", topic: "transcript", slug: "t" }))
    held = all.slice(20)
    all = [...all, msg(`message ${all.length}`)]
    phone.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "t", recent: "at-20", held: held.map((m) => transcriptMessageDigest(JSON.stringify(m))) }))
    const resumed = await phone.next()
    if (resumed.t === "transcript-tail") assert.equal(resumed.messages.length, 1)
    assert.deepEqual(rebuild(held, resumed), all.slice(20))
    phone.ws.close()
    desktop.ws.close()
  } finally {
    await h.close()
  }
})

test("ping: answered at once with a heartbeat, and a remote caller may send it", async () => {
  const h = await startHarness()
  try {
    // A phone through the relay is a remote caller, and the one that sends it most.
    const remote = { headers: { "x-frizz-caller": encodeCallerStamp({ via: "public", remote: "127.0.0.1", session: "Ab3dE9xY", access: "read-and-answer" }) } }
    const c = await connectClient(h.port, "/_frizz/ws?patch=1", remote)
    await c.next() // hello
    c.ws.send(JSON.stringify({ t: "ping" }))
    assert.deepEqual(await c.next(200), { t: "hb" })
    assert.equal(c.ws.readyState, WebSocket.OPEN)
    c.ws.send(JSON.stringify({ t: "ping", extra: 1 }))
    const closed = once(c.ws, "close") as Promise<[number, Buffer]>
    assert.equal((await closed)[0], 1008, "a malformed ping is rejected like any other message")
  } finally {
    await h.close()
  }
})

test("patches: a live board delta reaches a patch client as edits to the view it holds, a replay and a plain client whole", async () => {
  const h = await startHarness()
  const big = (n: number) => Array.from({ length: 20 }, (_, i) => ({ label: `agent ${i}`, state: "running", lastActivityAt: `t${i === 3 ? n : 0}` }))
  try {
    const patched = await connectClient(h.port, "/_frizz/ws?patch=1")
    const plain = await connectClient(h.port)
    await patched.next()
    await plain.next()
    // Published before either resumes: caught up whole, and it is what the patches below are made against.
    const v1 = view("a", { title: "first", subAgents: big(1) } as Partial<ThreadView>)
    h.publishDelta([v1])
    for (const c of [patched, plain]) resume(c.ws, 7)
    const replayed = await patched.next()
    assert.ok(replayed.t === "event" && replayed.event.type === "board-delta")
    if (replayed.t !== "event" || replayed.event.type !== "board-delta") return
    assert.equal(replayed.event.patches, undefined, "a catch-up is never patched")
    assert.deepEqual(replayed.event.upserts, [v1])
    await plain.next()

    // One nested field moves, one field goes, one arrives; and a new thread appears.
    const v2 = { ...v1, subAgents: big(2), title: undefined, next: "the next step" } as unknown as ThreadView
    const fresh = view("b")
    h.publishDelta([v2, fresh])
    const live = await patched.next()
    assert.ok(live.t === "event" && live.event.type === "board-delta")
    if (live.t !== "event" || live.event.type !== "board-delta") return
    assert.deepEqual(live.event.upserts, [fresh], "a thread no delta carried before goes whole")
    assert.equal(live.event.patches?.length, 1)
    const patch = live.event.patches![0]!
    assert.equal(patch.id, "a")
    const rebuilt = applyJsonPatch(JSON.parse(JSON.stringify(v1)), patch.ops as JsonPatchOp[])
    assert.deepEqual(rebuilt, JSON.parse(JSON.stringify(v2)), "the edits rebuild the server's view exactly")
    assert.ok(JSON.stringify(patch).length < JSON.stringify(v2).length / 5, "and are a fraction of it")

    const whole = await plain.next()
    assert.ok(whole.t === "event" && whole.event.type === "board-delta")
    if (whole.t === "event" && whole.event.type === "board-delta") {
      assert.equal(whole.event.patches, undefined, "a client that did not ask is sent whole views")
      assert.equal(whole.event.upserts.length, 2)
    }
    patched.ws.close()
    plain.ws.close()
  } finally {
    await h.close()
  }
})

test("deflate: a frame of a patch's size goes out compressed, with an 8 KiB window, and a heartbeat-sized one raw", async () => {
  // A 1.5 KB transcript: the size a busy board's patch frames run at.
  const text = Array.from({ length: 30 }, (_, i) => `step ${i}: running the focused tests`).join(" ")
  const h = await startHarness({ readTranscript: () => ({ messages: [msg(text)] }) })
  try {
    const c = await connectClient(h.port, "/_frizz/ws?patch=1", { perMessageDeflate: true })
    assert.match(c.ws.extensions, /permessage-deflate/)
    const negotiated = (c.ws as unknown as { _extensions: Record<string, { params: Record<string, unknown> }> })._extensions["permessage-deflate"]!.params
    assert.equal(negotiated.server_max_window_bits, 13)
    let wire = 0
    ;(c.ws as unknown as { _socket: import("node:net").Socket })._socket.on("data", (chunk: Buffer) => {
      wire += chunk.length
    })
    await c.next() // hello: tiny, raw
    const helloWire = wire
    c.ws.send(JSON.stringify({ t: "sub", topic: "transcript", slug: "s" }))
    const pushed = await c.next()
    const payload = Buffer.byteLength(JSON.stringify(pushed))
    assert.ok(payload > 1_000 && payload < 8_192, `fixture size ${payload}`)
    assert.ok(wire - helloWire < payload / 2, `a ${payload}-byte frame crossed as ${wire - helloWire} bytes`)
    c.ws.close()
  } finally {
    await h.close()
  }
})

test("memo: a busy transcript's push serializes only the messages that changed, and the memo leaves with the last subscriber", async () => {
  // A live window as the fold hands it over: the SAME message objects read after read, one of them
  // mutated in place (a tool result back-filled), one appended.
  const window: TranscriptMessage[] = Array.from({ length: 300 }, (_, i) => ({
    sourceId: `claude:s:${i * 100}`,
    role: "assistant",
    text: `step ${i} ${"z".repeat(2000)}`, // a long reply: the kind of message the memo keeps across reads
    tools: [{ name: "Bash", status: "completed" }],
    parts: [],
  }) as TranscriptMessage)
  const h = await startHarness()
  h.transcripts.set("foo", window)
  const realStringify = JSON.stringify
  let messageEncodes = 0
  JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
    const v = args[0] as { sourceId?: unknown } | null
    if (v && typeof v === "object" && typeof v.sourceId === "string") messageEncodes++
    return realStringify(...args)
  }) as typeof JSON.stringify
  try {
    const c = await connectClient(h.port)
    await c.next() // hello
    c.ws.send(realStringify({ t: "sub", topic: "transcript", slug: "foo" }))
    await c.next()
    assert.equal(messageEncodes, 300, "the first push serializes the window once")

    window[150]!.tools[0]!.status = "failed" // in place, far behind the tail
    window.push({ sourceId: "claude:s:30000", role: "assistant", text: "new", tools: [], parts: [] } as TranscriptMessage)
    messageEncodes = 0
    h.transcriptChange.emit(["foo"])
    const push = await c.next()
    assert.equal(push.t, "transcript")
    if (push.t === "transcript") assert.equal(realStringify(push.messages), realStringify(window), "exactly the window as it is now")
    assert.equal(messageEncodes, 2, "only the mutated message and the new one were serialized")
    assert.equal(h.appSocket.transcriptJsonMemos, 1)

    c.ws.send(realStringify({ t: "unsub", topic: "transcript", slug: "foo" }))
    await waitFor(() => h.appSocket.transcriptJsonMemos === 0, "the memo to be dropped with the last subscriber")
    c.ws.close()
  } finally {
    JSON.stringify = realStringify
    await h.close()
  }
})
