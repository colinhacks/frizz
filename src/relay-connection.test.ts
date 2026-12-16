import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { createServer } from "node:http";
import { generateClaimIdentity, importClaimPublicKey, importPostQuantumPublicKey, parseFrame, postQuantumFingerprint, RELAY_KEEPALIVE_PING, relayHandshakeInput, relayHybridHandshakeInput, serializeFrame, verifyEd25519, verifyPostQuantum } from "@frizz/shared";
import { connectRelay, defaultBackoff, RELAY_MAX_OPEN_REQUESTS, RELAY_MAX_OPEN_SOCKETS, signRelayHandshake, type RelaySocket } from "./relay-connection.ts";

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
    // Three timers are armed by now: the keepalive beat and the settle timer that `open` schedules
    // (the settle is what resets the backoff only once a connection has LASTED), then the retry.
    // The retry is the latest of the three.
    assert.equal(h.timers.length, 3, "the keepalive, the settle timer and the retry were not all scheduled");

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
  h.sockets[0]!.fire("close");
  assert.equal(h.timers.length, 0, "a stopped connection scheduled a retry");
  assert.equal(h.sockets[0]!.closed, true);
});

test("a socket that was already replaced cannot tear down the live one", async () => {
  const identity = await generateClaimIdentity();
  const h = harness();
  const conn = await h.start(identity);
  try {
    h.sockets[0]!.fire("close");
    h.timers[0]!();
    await h.socketAt(1);
    const retriesBefore = h.timers.length;
    h.sockets[0]!.fire("close"); // the stale socket, closing late
    assert.equal(h.timers.length, retriesBefore, "a stale close scheduled another retry");
  } finally { conn.stop(); }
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
    assert.match(h.status.filter((s) => s.startsWith("displaced"))[0]!, /another connection signed with this machine's identity took the name over/);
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
