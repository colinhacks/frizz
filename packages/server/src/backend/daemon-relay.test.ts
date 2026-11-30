// The relay every detached daemon hands its child's output through (daemon-relay.ts), over REAL unix
// sockets: what a runtime is owed when it lets go, what the next one is handed, and what the queue gives
// up when it is full. The daemons' own tests drive it end to end (acp-daemon.test.ts floods a real
// agent through clients that detach mid-sentence).
import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdtempSync } from "node:fs"
import { connect, createServer, type Server, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { createRelay, type Relay } from "./daemon-relay.ts"

const NO_UNIX_SOCKET = process.platform === "win32" && "the backlog these build needs a unix socket's small kernel buffer"

/** A server on a fresh unix socket whose every connection is handed to `onConnection`. */
async function serve(onConnection: (sock: Socket) => void): Promise<{ server: Server; path: string }> {
  const path = join(mkdtempSync(join(tmpdir(), "daemon-relay-")), "s.sock")
  const server = createServer(onConnection)
  await new Promise<void>((resolve) => server.listen(path, resolve))
  return { server, path }
}

/** A client that collects every line it reads, and settles `closed` when the socket closes. */
function client(path: string): { sock: Socket; lines: string[]; closed: Promise<void> } {
  const sock = connect(path)
  const lines: string[] = []
  let buf = ""
  sock.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8")
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      lines.push(buf.slice(0, i))
      buf = buf.slice(i + 1)
    }
  })
  const closed = new Promise<void>((resolve) => sock.on("close", () => resolve()))
  return { sock, lines, closed }
}

async function until(predicate: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return
    await delay(5)
  }
  assert.fail(`timed out waiting for ${what}`)
}

const relayFor = (overrides: Partial<Parameters<typeof createRelay>[0]> = {}): { relay: Relay; detaches: () => number } => {
  let detaches = 0
  const relay = createRelay({ maxLines: 20_000, maxBytes: 64 * 1024 * 1024, evict: "newest", onDetach: () => { detaches++ }, ...overrides })
  return { relay, detaches: () => detaches }
}

// A RUNTIME THAT HALF-CLOSES GETS EVERYTHING BUFFERED FOR IT, AND WHAT FOLLOWS GOES TO THE NEXT. The
// first runtime stops reading, so 2MB backs up in the daemon's socket, then ends its half the way the
// ACP bridge's close() does. A daemon that kept writing after the FIN had the socket destroyed under
// that backlog (node fails the write with EPIPE and discards the buffer): both halves are checked here.
test("daemon relay: a runtime that half-closes gets what was buffered for it, and the next runtime gets the rest, once and in order", { skip: NO_UNIX_SOCKET }, async () => {
  const { relay, detaches } = relayFor()
  const { server, path } = await serve((sock) => relay.attach(sock, ["hello"]))
  try {
    const first = client(path)
    await until(() => first.lines.length > 0, "the first hello")
    first.sock.pause()
    const pad = "x".repeat(1_000)
    let said = 0
    const say = (): ReturnType<Relay["send"]> => relay.send(`${++said} ${pad}`)
    while (said < 2_000) assert.equal(say(), "delivered")
    first.sock.end()
    // The agent talks on while the daemon reads that FIN, and a while after.
    for (let i = 0; i < 200 && relay.attached() !== null; i++) { say(); await delay(1) }
    const letGoAtFin = relay.attached() === null
    for (let i = 0; i < 100; i++) say()
    first.sock.resume()
    await first.closed

    const second = client(path)
    await until(() => second.lines.length > 0, "the second hello")
    for (let i = 0; i < 10; i++) say()
    await until(() => second.lines.at(-1)?.startsWith(`${said} `) === true, "the last line said")
    second.sock.destroy()

    assert.equal(first.lines[0], "hello")
    assert.equal(second.lines[0], "hello")
    const heard = [...first.lines.slice(1), ...second.lines.slice(1)].map((line) => Number(line.split(" ")[0]))
    const reached = new Set(heard)
    const missing = Array.from({ length: said }, (_, i) => i + 1).filter((n) => !reached.has(n))
    assert.deepEqual(missing.slice(0, 10), [], `${missing.length} of ${said} lines reached neither runtime`)
    assert.deepEqual(heard, Array.from({ length: said }, (_, i) => i + 1), "each line once, in the order said")
    assert.ok(letGoAtFin, "the first runtime was let go at its FIN, not at its close")
    assert.equal(detaches(), 1)
  } finally {
    server.close()
  }
})

// A RUNTIME THAT DIES MID-STREAM: whatever the kernel already took for it is gone (nothing on this side
// can know), but nothing written after the daemon learns it is gone may vanish with it.
test("daemon relay: lines said after a runtime vanishes are queued for the next one", { skip: NO_UNIX_SOCKET }, async () => {
  const { relay } = relayFor()
  const { server, path } = await serve((sock) => relay.attach(sock, ["hello"]))
  try {
    const first = client(path)
    await until(() => first.lines.length > 0, "the first hello")
    first.sock.destroy()
    await until(() => relay.attached() === null, "the vanished runtime to be let go")
    assert.equal(relay.send("after"), "queued")
    const second = client(path)
    await until(() => second.lines.length === 2, "the second hello and the queue")
    assert.deepEqual(second.lines, ["hello", "after"])
    second.sock.destroy()
  } finally {
    server.close()
  }
})

test("daemon relay: a runtime is handed what comes before the queue, the queue, then what comes after it", { skip: NO_UNIX_SOCKET }, async () => {
  const { relay } = relayFor()
  let seen: readonly string[] = []
  const { server, path } = await serve((sock) => relay.attach(sock, ["hello", "greeting"], (flushed) => { seen = flushed; return ["unanswered"] }))
  try {
    relay.send("one")
    relay.send("two")
    const c = client(path)
    await until(() => c.lines.length === 5, "everything owed on attach")
    assert.deepEqual(c.lines, ["hello", "greeting", "one", "two", "unanswered"])
    assert.deepEqual(seen, ["one", "two"])
    c.sock.destroy()
  } finally {
    server.close()
  }
})

test("daemon relay: a runtime replaced by a newer one is not let go when its own socket closes", { skip: NO_UNIX_SOCKET }, async () => {
  const { relay, detaches } = relayFor()
  const { server, path } = await serve((sock) => relay.attach(sock, ["hello"]))
  try {
    const older = client(path)
    await until(() => older.lines.length > 0, "the older hello")
    const newer = client(path)
    await until(() => newer.lines.length > 0, "the newer hello")
    older.sock.destroy()
    await older.closed
    await delay(20)
    assert.equal(detaches(), 0)
    assert.equal(relay.send("live"), "delivered")
    await until(() => newer.lines.length === 2, "the live line on the newer runtime")
    newer.sock.destroy()
  } finally {
    server.close()
  }
})

test("daemon relay: a full queue gives up the newest line or the oldest, and counts each one until the next attach", () => {
  const newest = relayFor({ maxLines: 3 }).relay
  assert.deepEqual(["1", "2", "3", "4", "5"].map((line) => newest.send(line)), ["queued", "queued", "queued", "dropped", "dropped"])
  assert.equal(newest.dropped(), 2)

  const oldest = relayFor({ maxLines: 3, evict: "oldest" }).relay
  assert.deepEqual(["1", "2", "3", "4", "5"].map((line) => oldest.send(line)), ["queued", "queued", "queued", "queued", "queued"])
  assert.equal(oldest.dropped(), 2)
  // A line bigger than the whole queue is given up rather than pushing everything else out.
  assert.equal(relayFor({ maxBytes: 4, evict: "oldest" }).relay.send("too long"), "dropped")
})

test("daemon relay: what only matters live is discarded while detached, and a lossy detach is counted", () => {
  const { relay, detaches } = relayFor()
  assert.equal(relay.sendIfAttached("stderr"), false)
  assert.equal(relay.detach(), null, "nothing attached: nothing to let go")
  assert.equal(detaches(), 0)
  relay.detach(1)
  assert.equal(relay.dropped(), 1)
})
