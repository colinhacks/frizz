import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { createServer } from "node:http";
import { createServer as createTcpServer, type AddressInfo, type Socket } from "node:net";
import { generateClaimIdentity, importClaimPublicKey, importPostQuantumPublicKey, parseFrame, postQuantumFingerprint, RELAY_KEEPALIVE_PING, RELAY_REPLACED_BY_PARAM, relayHandshakeInput, relayHybridHandshakeInput, relayReplacedReason, serializeFrame, verifyEd25519, verifyPostQuantum } from "@frizz/shared";
import { connectRelay, defaultBackoff, RELAY_CONNECT_TIMEOUT_MS, RELAY_MAX_OPEN_REQUESTS, RELAY_MAX_OPEN_SOCKETS, RELAY_NEWS, signRelayHandshake, type RelaySocket } from "./relay-connection.ts";
import { RelayDials } from "./relay-dials.ts";

/** A socket a test drives by hand: it records what was sent and fires events on demand. */
function fakeSocket() {
  const listeners: Record<string, Array<(e?: unknown) => void>> = {};
  const sent: string[] = [];
  let closed = false;
  const socket: RelaySocket = {
    send: (d) => void sent.push(d),
    close: () => { closed = true; },
    addEventListener: (type: string, listener: (e?: unknown) => void) => {
      (listeners[type] ??= []).push(listener);
    },
  } as RelaySocket;
  return {
    socket, sent,
    get closed() { return closed; },
    fire(type: string, event?: unknown) { for (const l of listeners[type] ?? []) l(event); },
  };
}

function harness(overrides: Partial<Parameters<typeof connectRelay>[0]> = {}) {
  const sockets: ReturnType<typeof fakeSocket>[] = [];
  const urls: string[] = [];
  const timers: Array<() => void> = [];
  const status: string[] = [];
  return {
    sockets, urls, timers, status,
    async start(identity: CryptoKeyPair) {
      const conn = connectRelay({
        name: "ada",
        identity,
        relayOrigin: "https://frizz.sh",
        boardOrigin: "http://127.0.0.1:1",
        publicOrigin: "https://ada.frizz.sh",
        socketFactory: (url) => { urls.push(url); const s = fakeSocket(); sockets.push(s); return s.socket; },
        onStatus: (s, d) => void status.push(d ? `${s}:${d}` : s),
        setTimer: (fn) => { timers.push(fn); return timers.length; },
        clearTimer: () => {},
        backoff: () => 1,
        ...overrides,
      });
      // connectRelay signs asynchronously before the socket exists. Ed25519 keygen and signing are
      // real work, so a fixed number of microtask ticks is not enough under a loaded runner — wait on
      // the condition against a clock instead, or the socket is simply missing and the test reads as a
      // bug in the connection loop.
      const deadline = Date.now() + 5_000;
      while (sockets.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 1));
      if (sockets.length === 0) throw new Error("connectRelay never opened a socket");
      return conn;
    },
    /**
     * The nth socket, waited for rather than assumed — the same rule as `start` above, and for the
     * same reason: a retry timer calls `open()`, which SIGNS before it builds a socket, so the new
     * socket is a signature away rather than a tick away.
     *
     * A bare `setTimeout(1)` between retries is what made the backoff test flaky (~1 run in 3). On a
     * loaded runner the next socket had not appeared yet, so the test fired open/close at the socket it
     * had ALREADY replaced: `dropped()` returns early for a stale socket, so nothing scheduled a retry,
     * and the following `timers.pop()` ran that iteration's SETTLE timer instead — which resets the
     * counter. It read as "the backoff never climbed: [0,1,0]", i.e. as a bug in the code under test.
     */
    async socketAt(index: number) {
      const deadline = Date.now() + 5_000;
      while (sockets.length <= index && Date.now() < deadline) await new Promise((r) => setTimeout(r, 1));
      const socket = sockets[index];
      if (!socket) throw new Error(`socket ${index} never opened`);
      return socket;
    },
  };
}

test("the board dials out carrying a signed handshake in the URL", async () => {
  // In the URL rather than a first message, so the relay can judge it BEFORE upgrading — an unproven
  // socket then never occupies the name's Durable Object.
  const identity = await generateClaimIdentity();
  const h = harness();
  const conn = await h.start(identity);
  try {
    assert.equal(h.urls.length, 1);
    const url = new URL(h.urls[0]!);
    assert.equal(url.protocol, "wss:");
    assert.equal(url.pathname, "/_relay/connect");
    const raw = url.searchParams.get("h")!;
    const decoded = JSON.parse(atob(raw.replace(/-/g, "+").replace(/_/g, "/"))) as { name: string; sig: string };
    assert.equal(decoded.name, "ada");
    assert.ok(decoded.sig.length > 0);
  } finally { conn.stop(); }
});

test("a relay origin is https, or plain http only to this machine", async () => {
  const identity = await generateClaimIdentity();
  const base = { name: "ada", identity, boardOrigin: "http://127.0.0.1:1", publicOrigin: "https://ada.frizz.sh", socketFactory: () => fakeSocket().socket, setTimer: () => 0, clearTimer: () => {} };
  for (const relayOrigin of ["https://frizz.sh", "http://127.0.0.1:8787", "http://[::1]:8787", "http://localhost:8787", "http://ada.localhost:47461"]) {
    connectRelay({ ...base, relayOrigin }).stop();
  }
  for (const relayOrigin of ["http://frizz.sh", "http://localhost.evil.example", "http://ada.localhost.evil.example", "https://u:p@frizz.sh", "https://frizz.sh/path", "https://frizz.sh/?q", "not a url"]) {
    assert.throws(() => connectRelay({ ...base, relayOrigin }), /invalid relay origin/, relayOrigin);
  }
});

test("a ping is answered, so a dead board is noticed rather than assumed live", async () => {
  const identity = await generateClaimIdentity();
  const h = harness();
  const conn = await h.start(identity);
  try {
    h.sockets[0]!.fire("open");
    h.sockets[0]!.fire("message", { data: serializeFrame({ t: "ping", id: "p1" }) });
    const reply = parseFrame(h.sockets[0]!.sent[0]!);
    assert.deepEqual(reply, { t: "pong", id: "p1" });
  } finally { conn.stop(); }
});

test("a dropped connection comes back by itself", async () => {
  // A laptop sleeps, changes network and loses Wi-Fi constantly. A relay connection that did not
  // return on its own would mean a board permanently unreachable after the first suspend.
  const identity = await generateClaimIdentity();
  const h = harness();
  const conn = await h.start(identity);
  try {
    h.sockets[0]!.fire("open");
    h.sockets[0]!.fire("close");
    assert.ok(h.status.some((s) => s.startsWith("disconnected")));
    assert.ok(h.status.some((s) => s.startsWith("retrying")));
    // Four timers are armed by now: the dial's deadline, the keepalive beat and the settle timer that
    // `open` schedules (the settle is what resets the backoff only once a connection has LASTED), then the
    // retry. The retry is the latest of the four.
    assert.equal(h.timers.length, 4, "the dial's deadline, the keepalive, the settle timer and the retry were not all scheduled");

    h.timers[h.timers.length - 1]!();
    await h.socketAt(1);
    assert.equal(h.sockets.length, 2, "it did not dial again");
  } finally { conn.stop(); }
});

test("stop() ends it for good — no reconnect after a deliberate shutdown", async () => {
  const identity = await generateClaimIdentity();
  const h = harness();
  const conn = await h.start(identity);
  conn.stop();
  const armed = h.timers.length;
  h.sockets[0]!.fire("close");
  h.timers[0]!(); // the dial's deadline
  assert.equal(h.timers.length, armed, "a stopped connection scheduled a retry");
  assert.equal(h.sockets[0]!.closed, true);
});

test("a socket that was already replaced cannot tear down the live one", async () => {
  const identity = await generateClaimIdentity();
  const h = harness();
  const conn = await h.start(identity);
  try {
    h.sockets[0]!.fire("close");
    h.timers.at(-1)!();
    await h.socketAt(1);
    const retriesBefore = h.timers.length;
    h.sockets[0]!.fire("close"); // the stale socket, closing late
    assert.equal(h.timers.length, retriesBefore, "a stale close scheduled another retry");
  } finally { conn.stop(); }
});

test("a dial the relay never answers is given up at its deadline and dialed again", async () => {
  // A network that changes over mid-handshake drops the answer without a word: no open, no error, no close.
  const identity = await generateClaimIdentity();
  const delays: number[] = [];
  const h = harness({ backoff: (attempt) => { delays.push(attempt); return 1; } });
  const conn = await h.start(identity);
  try {
    h.timers.at(-1)!(); // the first dial's deadline
    assert.match(h.status.at(-1)!, /^retrying:the Frizz relay did not answer within 10s/);
    assert.equal(h.sockets[0]!.closed, true, "the dial it gave up on was left open");
    h.timers.at(-1)!(); // the retry
    await h.socketAt(1);
    const secondDeadline = h.timers.at(-1)!;
    secondDeadline();
    h.timers.at(-1)!();
    const third = await h.socketAt(2);
    assert.deepEqual(delays, [0, 1], "a relay that never answers must be backed off from");

    const deadline = h.timers.at(-1)!;
    const armed = h.timers.length;
    h.sockets[0]!.fire("open"); // an answer nobody is waiting for any more
    assert.equal(h.timers.length, armed, "a dial already given up on armed timers for the live one");
    third.fire("open");
    assert.equal(h.status.at(-1), "connected");
    deadline(); // one that fires after its dial was answered
    assert.equal(h.status.at(-1), "connected", "an answered dial was dropped at its deadline");
    assert.equal(third.closed, false);
  } finally { conn.stop(); }
});

test("a handshake that is never signed is given up at the dial's deadline and signed again", async () => {
  // A frozen thread pool (thread-pool.ts) leaves the signature pending for good: no socket, no error, no retry.
  const identity = await generateClaimIdentity();
  const signatures: Array<(signature: Uint8Array) => void> = [];
  const pending = Object.assign({}, identity, {
    pq: { publicKey: "AAAA", sign: () => new Promise<Uint8Array>((resolve) => { signatures.push(resolve); }) },
  });
  const h = harness();
  const starting = h.start(pending as unknown as CryptoKeyPair);
  const signing = async (count: number) => {
    const deadline = Date.now() + 5_000;
    while (signatures.length < count && Date.now() < deadline) await new Promise((r) => setTimeout(r, 1));
    assert.equal(signatures.length, count);
  };
  await signing(1);
  h.timers.at(-1)!(); // the dial's deadline
  assert.match(h.status.at(-1)!, /^retrying:the relay handshake was not signed within 10s/);
  h.timers.at(-1)!(); // the retry
  await signing(2);
  signatures[0]!(new Uint8Array(3309)); // the first signature, long given up on
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(h.sockets.length, 0, "a signature past its deadline opened a socket beside the retry's");
  signatures[1]!(new Uint8Array(3309));
  const conn = await starting;
  assert.equal(h.sockets.length, 1);
  conn.stop();
});

test("a real socket left unanswered is closed at the deadline, and the next dial goes out", async () => {
  // Node's own WebSocket, against a server that takes the TCP connection and never says a word.
  const identity = await generateClaimIdentity();
  const accepted: Socket[] = [];
  /** Those a handshake arrived on. Some Node 22 and 24 releases open one more, empty, when a dial is given up. */
  const dialed: Socket[] = [];
  const server = createTcpServer((socket) => {
    accepted.push(socket);
    socket.on("error", () => {});
    socket.once("data", () => dialed.push(socket));
    socket.resume(); // unread input would hide the client hanging up
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const until = async (what: string, held: () => boolean) => {
    const deadline = Date.now() + 5_000;
    while (!held()) {
      if (Date.now() > deadline) throw new Error(`never happened: ${what}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const armed: Array<{ fn: () => void; ms: number }> = [];
  const conn = connectRelay({
    name: "ada",
    identity,
    relayOrigin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    boardOrigin: "http://127.0.0.1:1",
    publicOrigin: "https://ada.frizz.sh",
    setTimer: (fn, ms) => armed.push({ fn, ms }),
    clearTimer: () => {},
    backoff: () => 1,
  });
  try {
    await until("the first dial", () => dialed.length === 1);
    assert.deepEqual(armed.map(({ ms }) => ms), [RELAY_CONNECT_TIMEOUT_MS]);
    armed[0]!.fn();
    await until("the unanswered socket ending", () => dialed[0]!.destroyed);
    assert.equal(armed.length, 2, "one dropped dial schedules one retry");
    armed[1]!.fn();
    await until("the second dial", () => dialed.length === 2);
  } finally {
    conn.stop();
    for (const socket of accepted) socket.destroy();
    server.close();
  }
});

test("backoff climbs, stops climbing, and is jittered", () => {
  // Jitter matters more than the curve: a relay restart disconnects every board in the same instant,
  // and without it they would all come back in the same instant too.
  assert.ok(defaultBackoff(0, () => 0) < defaultBackoff(3, () => 0));
  assert.equal(defaultBackoff(6, () => 0), defaultBackoff(20, () => 0), "it must stop climbing");
  assert.ok(defaultBackoff(20, () => 0) <= 30_000);
  assert.notEqual(defaultBackoff(4, () => 0), defaultBackoff(4, () => 0.99), "no jitter applied");
});

test("the handshake is signed over name, key and time together", async () => {
  const identity = await generateClaimIdentity();
  const a = await signRelayHandshake("ada", identity, 1000);
  const b = await signRelayHandshake("ada", identity, 1001);
  const c = await signRelayHandshake("eve", identity, 1000);
  assert.notEqual(a.sig, b.sig, "the timestamp is not covered");
  assert.notEqual(a.sig, c.sig, "the name is not covered");
});

test("the handshake carries both halves of a hybrid identity, each verifying, in a URL a relay takes", async () => {
  const identity = await generateClaimIdentity();
  const handshake = await signRelayHandshake("ada", identity, 1000);
  const input = relayHybridHandshakeInput("ada", handshake.pubkey, await postQuantumFingerprint(identity.pq!.publicKey), 1000);
  const ed = await importClaimPublicKey(handshake.pubkey);
  const pq = await importPostQuantumPublicKey(identity.pq!.publicKey);
  assert.equal(await verifyEd25519(ed!, handshake.hybridSig!, input), true);
  assert.equal(await verifyPostQuantum(pq!, handshake.pqSig!, input), true);
  assert.equal(await verifyEd25519(ed!, handshake.sig, relayHandshakeInput("ada", handshake.pubkey, 1000)), true, "a relay from before reads this one");
  // It rides in the connect URL (`?h=`), base64 of its JSON; Cloudflare refuses a URL past 16 KB.
  const url = btoa(JSON.stringify(handshake));
  assert.ok(url.length < 8_000, `the connect URL carries ${url.length} characters`);
  // An identity with no ML-DSA half signs as a board from before.
  const legacy = await signRelayHandshake("ada", await generateClaimIdentity({ postQuantum: false }), 1000);
  assert.equal(legacy.pqSig, undefined);
  assert.equal(legacy.hybridSig, undefined);
});

test("a socket that opens and is dropped at once still backs off", async () => {
  // MEASURED AGAINST THE LIVE RELAY, 2026-08-26: the board reconnected roughly twice a second,
  // forever, because every attempt reached "open" before dying and the counter reset there. A board
  // that cannot STAY connected has to back off like one that cannot connect at all.
  const identity = await generateClaimIdentity();
  const delays: number[] = [];
  const h = harness({ backoff: (attempt) => { delays.push(attempt); return 1; } });
  const conn = await h.start(identity);
  try {
    for (let i = 0; i < 4; i++) {
      const socket = await h.socketAt(i);
      socket.fire("open");
      socket.fire("close");
      // Run the reconnect timer, but never the settle timer — the connection never lasted.
      h.timers.pop()?.();
    }
    assert.deepEqual(delays, [0, 1, 2, 3], `the backoff never climbed: ${JSON.stringify(delays)}`);
  } finally { conn.stop(); }
});

test("a connection that HOLDS resets the backoff, so a long-lived board starts fresh next time", async () => {
  const identity = await generateClaimIdentity();
  const delays: number[] = [];
  const h = harness({ backoff: (attempt) => { delays.push(attempt); return 1; } });
  const conn = await h.start(identity);
  try {
    const first = await h.socketAt(0);
    first.fire("open");
    first.fire("close");
    h.timers.pop()?.();

    // This one stays up: fire the settle timer before it drops.
    const second = await h.socketAt(1);
    second.fire("open");
    const settle = h.timers.pop();
    settle?.();
    second.fire("close");
    h.timers.pop()?.();
    assert.deepEqual(delays, [0, 0], `a connection that lasted did not reset the backoff: ${JSON.stringify(delays)}`);
  } finally { conn.stop(); }
});

test("the board beats a keepalive in the relay's exact auto-response bytes", async () => {
  const identity = await generateClaimIdentity();
  const h = harness();
  const conn = await h.start(identity);
  try {
    h.sockets[0]!.fire("open");
    // The keepalive is the FIRST timer `open` arms; the settle timer follows it.
    h.timers[h.timers.length - 2]!();
    assert.equal(h.sockets[0]!.sent[0], RELAY_KEEPALIVE_PING,
      "the ping must be the exact bytes the relay's auto-response matches, or every beat wakes the Durable Object");
  } finally { conn.stop(); }
});

test("a socket that stops answering pings is treated as dead, not believed forever", async () => {
  // A slept laptop or a changed network kills the TCP without a FIN. Nothing ever arrives to say so —
  // the beat going unanswered is the only signal there is, and before it existed a half-dead socket
  // lingered for hours while every visitor timed out.
  const identity = await generateClaimIdentity();
  const h = harness();
  const conn = await h.start(identity);
  try {
    h.sockets[0]!.fire("open");
    const beat = h.timers[h.timers.length - 2]!;
    beat(); // sends the ping, arms the next beat
    h.timers[h.timers.length - 1]!(); // no pong arrived in a whole interval
    assert.ok(h.status.some((s) => s.startsWith("disconnected")), "a silent socket was not dropped");
    assert.ok(h.status.some((s) => s.startsWith("retrying")), "no reconnect was scheduled");
    assert.equal(h.sockets[0]!.closed, true);
  } finally { conn.stop(); }
});

test("a pong keeps the connection alive: the next beat pings again instead of dropping", async () => {
  const identity = await generateClaimIdentity();
  const h = harness();
  const conn = await h.start(identity);
  try {
    h.sockets[0]!.fire("open");
    const first = h.timers[h.timers.length - 2]!;
    first();
    h.sockets[0]!.fire("message", { data: serializeFrame({ t: "pong", id: "keepalive" }) });
    h.timers[h.timers.length - 1]!(); // the next beat
    assert.ok(!h.status.some((s) => s.startsWith("disconnected")), "an answered ping was treated as a miss");
    assert.equal(h.sockets[0]!.sent.filter((m) => m === RELAY_KEEPALIVE_PING).length, 2);
  } finally { conn.stop(); }
});

test("a ping unanswered for the pong deadline drops the socket, without waiting out another beat", async () => {
  // 2026-11-16: Cloudflare cut a hibernated board socket without a word, and a visitor's request sent into
  // it waited for the board to notice. With a whole beat to answer each ping that took 52s, and the
  // relay gives a visitor 30s, so the phone got "The board did not answer" instead of the board.
  const identity = await generateClaimIdentity();
  const h = harness();
  const conn = await h.start(identity);
  try {
    h.sockets[0]!.fire("open");
    h.timers[h.timers.length - 2]!(); // the beat: pings, then arms the pong deadline and the next beat
    assert.equal(h.sockets[0]!.sent.at(-1), RELAY_KEEPALIVE_PING);
    h.timers[h.timers.length - 2]!(); // the pong deadline, with no pong
    assert.ok(h.status.some((s) => s.startsWith("disconnected")), "an unanswered ping was believed until the next beat");
    assert.equal(h.sockets[0]!.closed, true);
  } finally { conn.stop(); }
});

test("a pong inside the deadline keeps the socket", async () => {
  const identity = await generateClaimIdentity();
  const h = harness();
  const conn = await h.start(identity);
  try {
    h.sockets[0]!.fire("open");
    h.timers[h.timers.length - 2]!();
    h.sockets[0]!.fire("message", { data: serializeFrame({ t: "pong", id: "keepalive" }) });
    h.timers[h.timers.length - 2]!(); // a deadline that fires after its pong arrived
    assert.ok(!h.status.some((s) => s.startsWith("disconnected")), "an answered ping was treated as a miss");
    assert.equal(h.sockets[0]!.closed, false);
  } finally { conn.stop(); }
});

test("req-cancel aborts the request the relay named, and only that one", async () => {
  // Driven with a REAL local server: the request must actually die at the socket level, or the SSE
  // feed keeps producing chunks that ride up the relay socket and wake the Durable Object each time.
  const closes: string[] = [];
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${req.url}\n\n`);
    req.on("close", () => void closes.push(req.url ?? ""));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };

  const identity = await generateClaimIdentity();
  const h = harness({ boardOrigin: `http://127.0.0.1:${port}` });
  const conn = await h.start(identity);
  try {
    h.sockets[0]!.fire("open");
    h.sockets[0]!.fire("message", { data: serializeFrame({ t: "req", id: "keep", method: "GET", url: `http://127.0.0.1:${port}/keep`, headers: [] }) });
    h.sockets[0]!.fire("message", { data: serializeFrame({ t: "req", id: "drop", method: "GET", url: `http://127.0.0.1:${port}/drop`, headers: [] }) });
    const deadline = Date.now() + 5_000;
    while (h.sockets[0]!.sent.length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 1));

    h.sockets[0]!.fire("message", { data: serializeFrame({ t: "req-cancel", id: "drop" }) });
    while (closes.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 1));
    assert.deepEqual(closes, ["/drop"], "the cancelled request did not die (or the wrong one did)");
  } finally {
    conn.stop();
    server.close();
    await once(server, "close");
  }
});

test("a frame nothing can make sense of costs that one frame, and the next is served", async () => {
  const { port, close } = await new Promise<{ port: number; close: () => void }>((resolve) => {
    const server = createServer((_, res) => res.end("still here"));
    server.listen(0, "127.0.0.1", () => resolve({ port: (server.address() as { port: number }).port, close: () => { server.closeAllConnections(); server.close(); } }));
  });
  const rejections: unknown[] = [];
  const onRejection = (reason: unknown) => void rejections.push(reason);
  process.on("unhandledRejection", onRejection);
  const h = harness({ boardOrigin: `http://127.0.0.1:${port}` });
  const conn = await h.start(await generateClaimIdentity());
  const socket = h.sockets[0]!;
  socket.fire("open");
  try {
  const garbage: unknown[] = [
    "{",
    "[]",
    "null",
    JSON.stringify({ t: "req" }),
    { t: "req", id: "a", method: "GET" },
    { t: "req", id: "b", method: "GET", url: "::::", headers: [] },
    { t: "req", id: "c", method: "GET", url: "https://ada.frizz.sh/", headers: 7 },
    { t: "req", id: "d", method: "BAD METHOD", url: "https://ada.frizz.sh/", headers: [] },
    { t: "req", id: "e", method: "GET", url: "https://ada.frizz.sh/", headers: [], body: "%%%" },
    { t: "ws-open", id: "f" },
    { t: "ws-open", id: "g", url: "::::", headers: [] },
    { t: "ws-msg", id: "nobody", data: 7 },
    { t: "ws-close", id: "nobody" },
    { t: "req-cancel", id: "nobody" },
    { t: "made-up", id: "h" },
  ];
  for (const frame of garbage) socket.fire("message", { data: typeof frame === "string" ? frame : JSON.stringify(frame) });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(rejections, []);

  socket.fire("message", { data: serializeFrame({ t: "req", id: "good", method: "GET", url: "https://ada.frizz.sh/", headers: [] }) });
  const deadline = Date.now() + 5_000;
  const answer = () => socket.sent.map((d) => parseFrame(d)).find((f) => f?.t === "res" && f.id === "good");
  while (!answer() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 2));
  assert.equal((answer() as { status?: number } | undefined)?.status, 200);
  } finally {
    process.off("unhandledRejection", onRejection);
    conn.stop();
    close();
  }
});

test("one connection can only open so much, and past that each new one is refused cleanly", async () => {
  // A board that accepts and does not answer, so each request and terminal stays open until told.
  const heldTerminals: Array<import("node:http").ServerResponse> = [];
  let heldRequests = 0;
  const server = createServer((req, res) => { if (req.url === "/ws") heldTerminals.push(res); else heldRequests++; });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const h = harness({ boardOrigin: `http://127.0.0.1:${port}` });
  const conn = await h.start(await generateClaimIdentity());
  try {
    const socket = h.sockets[0]!;
    socket.fire("open");
    const frames = () => socket.sent.map((d) => parseFrame(d));
    const request = (id: string) => socket.fire("message", { data: serializeFrame({ t: "req", id, method: "GET", url: "https://ada.frizz.sh/", headers: [] }) });
    const terminal = (id: string) => socket.fire("message", { data: serializeFrame({ t: "ws-open", id, url: "https://ada.frizz.sh/ws", headers: [] }) });
    const answered = () => frames().filter((f) => f?.t === "res");
    const refusedTerminals = () => frames().filter((f) => f?.t === "ws-ack" && !(f as { ok: boolean }).ok).map((f) => f?.id);
    const eventually = async (ok: () => boolean, what: string) => {
      const deadline = Date.now() + 5_000;
      while (!ok() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
      assert.ok(ok(), what);
    };

    for (let i = 0; i <= RELAY_MAX_OPEN_REQUESTS; i++) request(`r${i}`);
    assert.deepEqual(answered().map((f) => [f?.id, (f as { status?: number }).status]), [[`r${RELAY_MAX_OPEN_REQUESTS}`, 503]]);

    // A reused id neither replaces the request it names nor gets a second one past the ceiling.
    request("r0");
    assert.equal(answered().length, 1);

    // Cancelling one makes room.
    socket.fire("message", { data: serializeFrame({ t: "req-cancel", id: "r0" }) });
    request("next");
    assert.equal(answered().length, 1, "room was made, and the new request is in flight");

    // Let the requests' connections land before the terminals dial. Every one above was dialed in the
    // same tick, and macOS 27 resets a burst past the listen backlog (kern.ipc.somaxconn, 128) where
    // earlier releases dropped the SYN for a retry, so 64 terminals dialed on top of 256 requests were
    // all refused at connect (2026-11-18). A request the board refused is answered with a 502 instead.
    await eventually(
      () => heldRequests + answered().filter((f) => (f as { status?: number }).status !== 503).length >= RELAY_MAX_OPEN_REQUESTS,
      "every request reached the board or was answered",
    );

    for (let i = 0; i <= RELAY_MAX_OPEN_SOCKETS; i++) terminal(`w${i}`);
    assert.deepEqual(refusedTerminals(), [`w${RELAY_MAX_OPEN_SOCKETS}`]);

    // Once they end, they stop counting.
    await eventually(() => heldTerminals.length === RELAY_MAX_OPEN_SOCKETS, "every terminal reached the board");
    for (const res of heldTerminals.splice(0)) { res.writeHead(400); res.end(); }
    await eventually(() => refusedTerminals().length === RELAY_MAX_OPEN_SOCKETS + 1, "the board's refusals came back");
    terminal("later");
    await eventually(() => heldTerminals.length === 1, "a terminal that ended still counted against the ceiling");
    assert.equal(refusedTerminals().includes("later"), false);
  } finally {
    conn.stop();
    server.closeAllConnections();
    server.close();
  }
});

test("the relay closing a current board for a reason is said once, 4003 halts retries, and an ordinary drop says nothing more", async () => {
  // Until 2026-11-12 a board whose name moved to another key, or whose identity was in use elsewhere, only
  // logged "the relay connection closed" and kept retrying (security review 2, findings 4 and 18).
  // A 4003 ownership loss is terminal and stops retrying instead of hammering the relay forever.
  const identity = await generateClaimIdentity();
  const h1 = harness();
  const conn1 = await h1.start(identity);
  try {
    h1.sockets[0]!.fire("open");
    // Even if `error` fires immediately before `close`, the 4003 displacement is still reported and retries halt.
    h1.sockets[0]!.fire("error");
    h1.sockets[0]!.fire("close", { code: 4003, reason: "this name now belongs to another key" });
    assert.deepEqual(h1.status.filter((s) => s.startsWith("displaced")), ["displaced:the Frizz relay closed this board's connection because its name now belongs to another key"]);
  } finally { conn1.stop(); }

  const h = harness();
  const conn = await h.start(identity);
  try {
    h.sockets[0]!.fire("open");
    h.sockets[0]!.fire("close", { code: 1000, reason: "replaced by a newer connection" });
    assert.equal(h.status.filter((s) => s.startsWith("displaced")).length, 1);
    assert.equal(h.status.find((s) => s.startsWith("displaced")), `displaced:${RELAY_NEWS.replacedByOther}`);
    h.timers[h.timers.length - 1]!();
    const second = await h.socketAt(1);
    second.fire("open");
    second.fire("close", { code: 1006 });
    second.fire("error");
    assert.equal(h.status.filter((s) => s.startsWith("displaced")).length, 1, "the control: a plain drop is not news");
  } finally { conn.stop(); }
});

test("only a connection that stopped dialing has given up, not one replaced while its retry is armed", async () => {
  const identity = await generateClaimIdentity();
  const replaced = harness();
  const retrying = await replaced.start(identity);
  try {
    replaced.sockets[0]!.fire("open");
    replaced.sockets[0]!.fire("error");
    replaced.sockets[0]!.fire("close", { code: 1000, reason: "replaced by a newer connection" });
    assert.match(replaced.status.at(-1)!, /^displaced:/, "the reason arrives after the retry was armed");
    assert.equal(retrying.gaveUp, false);
  } finally { retrying.stop(); }

  const lost = harness();
  const conn = await lost.start(identity);
  try {
    lost.sockets[0]!.fire("open");
    lost.sockets[0]!.fire("close", { code: 4003, reason: "this name now belongs to another key" });
    assert.equal(conn.gaveUp, true);
  } finally { conn.stop(); }
});

test("a 4003 the registrar contradicts reconnects; one it confirms stops for good", async () => {
  // 2026-12-08: the first launch that bound a machine's ML-DSA key was closed with 4003 twenty seconds after
  // connecting, and the board stayed off its name until the launcher was restarted by hand.
  const identity = await generateClaimIdentity();
  const close4003 = { code: 4003, reason: "this name now belongs to another key" };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  for (const errorFirst of [false, true]) {
    let asked = 0;
    const kept = harness({ stillOwned: async () => { asked++; return true; } });
    const conn = await kept.start(identity);
    try {
      kept.sockets[0]!.fire("open");
      if (errorFirst) kept.sockets[0]!.fire("error");
      kept.sockets[0]!.fire("close", close4003);
      await settle();
      assert.equal(asked, 1, "the registrar is asked once per 4003");
      assert.equal(kept.status.filter((s) => s.startsWith("displaced")).length, 0, "a name the registrar still holds is not reported lost");
      assert.match(kept.status.at(-1)!, /^retrying:.*registrar did not refuse it to this machine's key/);
      kept.timers.at(-1)!();
      (await kept.socketAt(1)).fire("open");
      assert.equal(conn.connected, true, "the board is back on its name");
    } finally { conn.stop(); }

    for (const refusal of [async () => false, async () => { throw new Error("name-taken"); }]) {
      const lost = harness({ stillOwned: refusal });
      const gone = await lost.start(identity);
      try {
        lost.sockets[0]!.fire("open");
        if (errorFirst) lost.sockets[0]!.fire("error");
        lost.sockets[0]!.fire("close", close4003);
        await settle();
        assert.deepEqual(lost.status.filter((s) => s.startsWith("displaced")), ["displaced:the Frizz relay closed this board's connection because its name now belongs to another key"]);
        for (const timer of lost.timers.splice(0)) timer();
        await settle();
        assert.equal(lost.sockets.length, 1, "a name the registrar refused is not dialled again");
      } finally { gone.stop(); }
    }
  }
});

test("a 4003 whose ownership check never answers reconnects at the deadline", async () => {
  const identity = await generateClaimIdentity();
  let signal: AbortSignal | undefined;
  const stalled = harness({ stillOwned: (given) => { signal = given; return new Promise<boolean>(() => {}); } });
  const timers = stalled.timers;
  const conn = await stalled.start(identity);
  try {
    stalled.sockets[0]!.fire("open");
    const before = timers.length;
    stalled.sockets[0]!.fire("close", { code: 4003, reason: "this name now belongs to another key" });
    assert.equal(timers.length, before + 1, "only the deadline is armed while the check is out");
    timers.at(-1)!();
    assert.match(stalled.status.at(-1)!, /^retrying:.*registrar did not answer in time/);
    assert.equal(signal?.aborted, true, "the renewal the deadline gave up on is cancelled, not left running");
    assert.equal(stalled.status.filter((s) => s.startsWith("displaced")).length, 0);
    timers.at(-1)!();
    (await stalled.socketAt(1)).fire("open");
    assert.equal(conn.connected, true);
  } finally { conn.stop(); }
});

test("a ping queued behind an upload still going out is not taken for a dead socket", async () => {
  // The ping shares the socket with the board's answers: behind a few megabytes on a slow uplink it waits
  // its turn for seconds, and a five-second deadline counted from the queue dropped a healthy socket in the
  // middle of the download.
  const identity = await generateClaimIdentity();
  const h = harness();
  const conn = await h.start(identity);
  try {
    let buffered = 4_000_000;
    Object.defineProperty(h.sockets[0]!.socket, "bufferedAmount", { get: () => buffered });
    h.sockets[0]!.fire("open");
    h.timers[h.timers.length - 2]!(); // the beat: pings behind 4MB, arms the deadline and the next beat
    buffered = 1_000_000; // 3MB went out
    h.timers[h.timers.length - 2]!(); // the deadline: still sending, so it starts over
    assert.ok(!h.status.some((s) => s.startsWith("disconnected")), "a socket still sending was dropped");
    buffered = 0; // the rest, and the ping, went out
    h.timers.at(-1)!(); // the deadline again: the ping has only just left, so one more round trip
    assert.ok(!h.status.some((s) => s.startsWith("disconnected")), "a ping that had just left was given no time");
    h.timers.at(-1)!(); // and no pong in that round trip either
    assert.ok(h.status.some((s) => s.startsWith("disconnected")), "a socket that answered nothing was believed");
  } finally { conn.stop(); }
});

test("a socket whose queue stops going out is dropped", async () => {
  const identity = await generateClaimIdentity();
  const h = harness();
  const conn = await h.start(identity);
  try {
    Object.defineProperty(h.sockets[0]!.socket, "bufferedAmount", { get: () => 4_000_000 });
    h.sockets[0]!.fire("open");
    h.timers[h.timers.length - 2]!();
    h.timers[h.timers.length - 2]!(); // nothing went out in the whole deadline
    assert.ok(h.status.some((s) => s.startsWith("disconnected")));
  } finally { conn.stop(); }
});

test("anything arriving from the relay answers the ping", async () => {
  // The relay's pong queues behind a visitor's upload coming down: what is arriving proves the socket.
  const identity = await generateClaimIdentity();
  const h = harness();
  const conn = await h.start(identity);
  try {
    h.sockets[0]!.fire("open");
    h.timers[h.timers.length - 2]!();
    h.sockets[0]!.fire("message", { data: serializeFrame({ t: "ws-msg", id: "wnone", data: "x" }) });
    h.timers[h.timers.length - 2]!(); // the deadline
    assert.ok(!h.status.some((s) => s.startsWith("disconnected")));
  } finally { conn.stop(); }
});

/** The handshake a dial went out with, which is what a relay names it by. */
const issuedAtOf = (url: string): number =>
  (JSON.parse(atob(new URL(url).searchParams.get("h")!.replace(/-/g, "+").replace(/_/g, "/"))) as { issuedAt: number }).issuedAt;
const replacedBy = (issuedAt?: number) => ({ code: 1000, reason: relayReplacedReason(issuedAt) });
const newsIn = (status: string[]) => status.filter((s) => s.startsWith("displaced") || s.startsWith("superseded"));
const OWN = `superseded:${RELAY_NEWS.replacedByOwn}`;
const ANOTHER = `displaced:${RELAY_NEWS.replacedByOther}`;
const UNCONFIRMED = `displaced:${RELAY_NEWS.replacedByUnsure}`;

/** A clock that moves by itself, so every dial's handshake has a time of its own whatever the machine's does. */
const ticking = () => { let at = 1_000; return () => (at += 10); };

/** A board that gave its first socket up (`how`) and redialed, before anything is heard on the first one again. */
async function redialed(how: "error" | "silence", overrides: Partial<Parameters<typeof connectRelay>[0]> = {}) {
  const h = harness({ dials: new RelayDials(), now: ticking(), ...overrides });
  const conn = await h.start(await generateClaimIdentity());
  h.sockets[0]!.fire("open");
  if (how === "error") h.sockets[0]!.fire("error");
  else {
    h.timers.at(-2)!(); // the beat: pings, then arms the pong's deadline and the next beat
    h.timers.at(-2)!(); // the deadline
  }
  h.timers.at(-1)!(); // the retry
  const second = await h.socketAt(1);
  return { h, conn, first: h.sockets[0]!, second, ours: issuedAtOf(h.urls[1]!) };
}

test("this board's own reconnect is not reported as a copied key, however its old socket went", async () => {
  // 2026-12-22: a laptop woke, the board gave its socket up and dialed again, and the relay's close of the
  // old one ("replaced by a newer connection") came in late and was shown as a key that may have been copied.
  for (const how of ["error", "silence"] as const) {
    const { h, conn, first, second, ours } = await redialed(how);
    try {
      assert.equal(new URL(h.urls[1]!).searchParams.get(RELAY_REPLACED_BY_PARAM), "1", "the relay was not asked which connection replaced this one");
      second.fire("open");
      first.fire("close", replacedBy(ours));
      assert.equal(newsIn(h.status).length, 1);
      assert.equal(newsIn(h.status)[0], OWN, how);
      assert.equal(conn.connected, true);
      first.fire("close", replacedBy(ours));
      assert.equal(newsIn(h.status).length, 1, "one replacement was told twice");
    } finally { conn.stop(); }
  }
});

test("another holder of the key is reported even when this board has reconnected since", async () => {
  // The close it causes is as late as one the board's own redial causes, on the same abandoned socket.
  for (const how of ["error", "silence"] as const) {
    const { h, conn, first, second, ours } = await redialed(how);
    try {
      second.fire("open");
      first.fire("close", replacedBy(ours - 5));
      assert.equal(newsIn(h.status).length, 1);
      assert.equal(newsIn(h.status)[0], ANOTHER, how);
    } finally { conn.stop(); }
  }
});

test("a takeover of a live board is reported from the relay's frame, without waiting for the close event", async () => {
  // The close event waits for the connection to end, and the relay's end of it lasts while anybody is viewing the
  // board: with a viewer there for 25s, the takeover was reported 39s after it happened (2026-12-22, on workerd).
  const h = harness({ dials: new RelayDials(), now: ticking() });
  const conn = await h.start(await generateClaimIdentity());
  try {
    h.sockets[0]!.fire("open");
    const taker = issuedAtOf(h.urls[0]!) + 5;
    h.sockets[0]!.fire("message", { data: serializeFrame({ t: "replaced", id: String(taker) }) });
    assert.equal(newsIn(h.status)[0], ANOTHER);
    h.sockets[0]!.fire("close", replacedBy(taker));
    assert.equal(newsIn(h.status).length, 1, "the close told the same takeover again");
    // A name the board cannot read is somebody's, and is reported.
    h.timers.at(-1)!();
    const second = await h.socketAt(1);
    second.fire("open");
    second.fire("message", { data: serializeFrame({ t: "replaced", id: "soon" }) });
    assert.equal(newsIn(h.status).length, 2);
    assert.equal(newsIn(h.status)[1], ANOTHER);
  } finally { conn.stop(); }
});

test("every takeover by another holder of the key is reported, not only the first", async () => {
  const h = harness({ dials: new RelayDials(), now: ticking() });
  const conn = await h.start(await generateClaimIdentity());
  try {
    for (let i = 0; i < 3; i++) {
      const socket = await h.socketAt(i);
      socket.fire("open");
      socket.fire("close", replacedBy(issuedAtOf(h.urls[i]!) + 5));
      h.timers.at(-1)!();
    }
    assert.equal(newsIn(h.status).length, 3);
    for (const news of newsIn(h.status)) assert.equal(news, ANOTHER);
  } finally { conn.stop(); }
});

test("a replacement by this board's own dial waits until that dial is let in, and is reported if it never is", async () => {
  // The relay sends the old socket's close and the new one's answer together, so either can come first. And a
  // handshake it took that never opened HERE may have been spent by someone who saw it on the way.
  const opened = await redialed("error");
  try {
    opened.first.fire("close", replacedBy(opened.ours));
    assert.deepEqual(newsIn(opened.h.status), [], "judged before the dial it names was answered");
    opened.second.fire("open");
    assert.equal(newsIn(opened.h.status)[0], OWN);
    opened.h.timers.at(-3)!(); // the deadline armed for the verdict, which has been given
    assert.equal(newsIn(opened.h.status).length, 1);
  } finally { opened.conn.stop(); }

  for (const end of ["refused", "unanswered"] as const) {
    const lost = await redialed("error");
    try {
      lost.first.fire("close", replacedBy(lost.ours));
      if (end === "refused") lost.second.fire("error");
      else lost.h.timers.at(-1)!();
      assert.equal(newsIn(lost.h.status).length, 1, end);
      assert.equal(newsIn(lost.h.status)[0], UNCONFIRMED, end);
    } finally { lost.conn.stop(); }
  }
});

test("a relay that names no connection leaves the doubt in the warning, and only where there is one", async () => {
  // A relay deployed before 2026-12-22 says only that a newer connection replaced this one. After a redial that
  // is this board's own or somebody's who came and went before it.
  const after = await redialed("silence");
  try {
    after.second.fire("open");
    after.first.fire("close", replacedBy());
    assert.equal(newsIn(after.h.status)[0], UNCONFIRMED);
  } finally { after.conn.stop(); }

  // Before one, it was not this board.
  const h = harness({ dials: new RelayDials(), now: ticking() });
  const live = await h.start(await generateClaimIdentity());
  try {
    h.sockets[0]!.fire("open");
    h.sockets[0]!.fire("close", replacedBy());
    assert.equal(newsIn(h.status)[0], ANOTHER);
  } finally { live.stop(); }

  // Nor when the relay's Close frame was here before the redial: a WebSocket turns CLOSING on the frame, but
  // its close event waits for the connection to end, about 10s on workerd, and a missed pong can come first.
  const closing = harness({ dials: new RelayDials(), now: ticking() });
  const conn = await closing.start(await generateClaimIdentity());
  try {
    closing.sockets[0]!.fire("open");
    Object.defineProperty(closing.sockets[0]!.socket, "readyState", { value: 2 });
    closing.timers.at(-2)!();
    closing.timers.at(-2)!();
    closing.timers.at(-1)!();
    (await closing.socketAt(1)).fire("open");
    closing.sockets[0]!.fire("close", replacedBy());
    assert.equal(newsIn(closing.status)[0], ANOTHER);
  } finally { conn.stop(); }
});

test("a setup applied again replaces its own stopped connection, and another process with the key does not pass for it", async () => {
  // The R menu stops one connection and starts another for the same name, in one process.
  const identity = await generateClaimIdentity();
  for (const sameProcess of [true, false]) {
    const dials = new RelayDials();
    const now = ticking();
    const before = harness({ dials, now });
    const stopped = await before.start(identity);
    before.sockets[0]!.fire("open");
    stopped.stop();
    const after = harness({ dials: sameProcess ? dials : new RelayDials(), now });
    const conn = await after.start(identity);
    try {
      after.sockets[0]!.fire("open");
      before.sockets[0]!.fire("close", replacedBy(issuedAtOf(after.urls[0]!)));
      assert.equal(newsIn(before.status)[0], sameProcess ? OWN : ANOTHER);
    } finally { conn.stop(); }
  }
});

test("a late 4003 the registrar contradicts does not redial a board that is already back, and one it confirms still stops it", async () => {
  // The dial it used to make replaced the board's own live connection.
  const close4003 = { code: 4003, reason: "this name now belongs to another key" };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  for (const owned of [true, false]) {
    const { h, conn, first, second } = await redialed("error", { stillOwned: async () => owned });
    try {
      second.fire("open");
      first.fire("close", close4003);
      const armed = h.timers.length;
      await settle();
      assert.equal(h.timers.length, armed, "another dial was scheduled");
      assert.equal(conn.connected, owned);
      assert.equal(conn.gaveUp, !owned);
      assert.equal(newsIn(h.status).length, owned ? 0 : 1);
    } finally { conn.stop(); }
  }
});
