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
import { createRelay, createRelayBudget, type Relay } from "./daemon-relay.ts"

const NO_UNIX_SOCKET = process.platform === "win32" && "the backlog these build needs a unix socket's small kernel buffer"

/** A server on a fresh unix socket whose every connection is handed to `onConnection`. */
async function serve(onConnection: (sock: Socket) => void, highWaterMark?: number): Promise<{ server: Server; path: string }> {
  const path = join(mkdtempSync(join(tmpdir(), "daemon-relay-")), "s.sock")
  const server = createServer(highWaterMark ? { highWaterMark } : {}, onConnection)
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
// first runtime stops reading, so 2MB backs up in the daemon's socket, then ends its half the way the ACP
// bridge's close() does. A daemon that kept writing after the FIN had the socket destroyed under that
// backlog (node fails the write with EPIPE and discards it): both halves are checked here. The socket's
// high-water mark is raised past the backlog so the relay keeps writing into it, as it does into any
// socket with room, rather than queueing once it is full (the test after next).
test("daemon relay: a runtime that half-closes gets what was buffered for it, and the next runtime gets the rest, once and in order", { skip: NO_UNIX_SOCKET }, async () => {
  const { relay, detaches } = relayFor()
  const { server, path } = await serve((sock) => relay.attach(sock, ["hello"]), 4 * 1024 * 1024)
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

// A RUNTIME THAT STOPS READING AND DIES TAKES AT MOST A SOCKET BUFFER WITH IT. Once the socket's buffer is
// full the relay queues rather than writes, and what it queued reaches the next runtime even though the
// first never read another byte. Before the relay looked at `write()`'s answer, a runtime that fell behind
// had the rest of the agent's output buffered for it, and took all of it when it went.
test("daemon relay: what waits behind a full socket goes to the next runtime when the first dies without reading", { skip: NO_UNIX_SOCKET }, async () => {
  const { relay } = relayFor()
  const { server, path } = await serve((sock) => relay.attach(sock, ["hello"]))
  try {
    const first = client(path)
    await until(() => first.lines.length > 0, "the first hello")
    first.sock.pause()
    const pad = "x".repeat(1_000)
    const queued: number[] = []
    let delivered = 0
    for (let n = 1; n <= 2_000; n++) {
      const outcome = relay.send(`${n} ${pad}`)
      if (outcome === "queued") { queued.push(n); continue }
      assert.equal(outcome, "delivered")
      assert.equal(queued.length, 0, "nothing goes into the socket past a line that waits")
      delivered++
    }
    // The kernel's buffers and the socket's 64KB: about 80 lines of 1KB on macOS, under 300 on Linux.
    assert.ok(delivered < 1_000, `${delivered} lines went into a socket nobody was reading`)
    first.sock.destroy()
    await until(() => relay.attached() === null, "the dead runtime to be let go")
    const second = client(path)
    await until(() => second.lines.at(-1)?.startsWith("2000 ") === true, "the queue")
    assert.deepEqual(second.lines.slice(1).map((line) => Number(line.split(" ")[0])), queued)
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

// WHAT ONLY THE ATTACHED RUNTIME IS OWED WAITS ITS TURN, AND DOES NOT OUTLIVE IT. A permission request or a
// line of stderr sent while the socket is full goes out in the order it was sent, behind what the runtime
// was already owed; if that runtime goes first, the next one is not handed it.
test("daemon relay: a line for the attached runtime alone keeps its place behind a full socket, and is not handed to the next", { skip: NO_UNIX_SOCKET }, async () => {
  const { relay } = relayFor()
  const { server, path } = await serve((sock) => relay.attach(sock, ["hello"]))
  try {
    const pad = "x".repeat(1_000)
    const fill = (): void => { for (let n = 0; relay.send(`fill ${pad}`) === "delivered"; n++) assert.ok(n < 10_000) }

    const reader = client(path)
    await until(() => reader.lines.length > 0, "the first hello")
    fill()
    relay.send("before")
    assert.equal(relay.sendIfAttached("live"), true)
    relay.send("after")
    await until(() => reader.lines.at(-1) === "after", "the reader to catch up")
    assert.deepEqual(reader.lines.filter((line) => !line.startsWith("fill ")), ["hello", "before", "live", "after"])
    reader.sock.destroy()
    await until(() => relay.attached() === null, "the first runtime to be let go")

    const dying = client(path)
    await until(() => dying.lines.length > 0, "the second hello")
    dying.sock.pause()
    fill()
    assert.equal(relay.sendIfAttached("only for the dying runtime"), true)
    relay.send("for whoever is next")
    dying.sock.destroy()
    await until(() => relay.attached() === null, "the dying runtime to be let go")
    const next = client(path)
    await until(() => next.lines.at(-1) === "for whoever is next", "the queue")
    assert.ok(!next.lines.includes("only for the dying runtime"))
    next.sock.destroy()
  } finally {
    server.close()
  }
})

// A RUNTIME THAT IS ONLY SLOW LOSES NOTHING TO THE CAPS, as it lost nothing when every line went into its
// socket; the caps are for the restart window, and hold from the moment it detaches.
test("daemon relay: the queue is not capped while a runtime is attached, and is held to its caps once it detaches", { skip: NO_UNIX_SOCKET }, async () => {
  const { relay } = relayFor({ maxLines: 10 })
  const { server, path } = await serve((sock) => relay.attach(sock, ["hello"]))
  try {
    const first = client(path)
    await until(() => first.lines.length > 0, "the first hello")
    const pad = "x".repeat(1_000)
    let n = 0
    while (relay.send(`${++n} ${pad}`) === "delivered") assert.ok(n < 10_000)
    const firstQueued = n
    for (let i = 0; i < 20; i++) assert.equal(relay.send(`${++n} ${pad}`), "queued")
    assert.equal(relay.dropped(), 0)
    first.sock.destroy()
    await until(() => relay.attached() === null, "the runtime to be let go")
    assert.equal(relay.dropped(), 11, "21 lines waited, and the caps keep 10")
    const second = client(path)
    await until(() => second.lines.length === 11, "the second hello and the queue")
    assert.deepEqual(second.lines.slice(1).map((line) => Number(line.split(" ")[0])), Array.from({ length: 10 }, (_, i) => firstQueued + i))
    second.sock.destroy()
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

test("daemon relay: past what a process may hold, the loudest thread gives lines up, not the one that spoke last", () => {
  for (const evict of ["newest", "oldest"] as const) {
    const budget = createRelayBudget(1_000)
    const loud = relayFor({ budget, evict }).relay, quiet = relayFor({ budget, evict }).relay
    for (let i = 0; i < 50; i++) loud.send("x".repeat(99))
    assert.equal(loud.dropped(), 40, evict)
    for (let i = 0; i < 3; i++) assert.equal(quiet.send("y".repeat(99)), "queued")
    assert.deepEqual([quiet.dropped(), loud.dropped()], [0, 43], evict)
    assert.equal(budget.held, 1_000)
    loud.close()
    assert.equal(budget.held, 300, "a session that ended holds nothing")
  }
})

test("daemon relay: what only matters live is discarded while detached, and a lossy detach is counted", () => {
  const { relay, detaches } = relayFor()
  assert.equal(relay.sendIfAttached("stderr"), false)
  assert.equal(relay.detach(), null, "nothing attached: nothing to let go")
  assert.equal(detaches(), 0)
  relay.detach(1)
  assert.equal(relay.dropped(), 1)
})
