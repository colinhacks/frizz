#!/usr/bin/env nub
/**
 * WHO REPLACED THIS BOARD'S SOCKET, on REAL workerd: this board reconnecting, or a copy of its key?
 *
 * A laptop sleeps, its board gives the socket up and dials another, and the relay's close of the old one
 * arrives once the network is back. Until 2026-12-22 that was shown as a key that may have been copied.
 * Somebody else's connection with the key closes the socket in the same words, so the relay names the
 * handshake that did it and only this board's own is let pass (src/relay-dials.ts). What the unit tests cannot
 * show is what a real socket hears and when. A close event waits for the connection under it to end, and
 * workerd keeps its end while the Durable Object is awake: about 10s with nobody there, by which time the
 * board has redialed whoever replaced it, and for as long as a viewer stays with one.
 *
 * The board's link is a TCP proxy that goes quiet with no FIN, as a sleeping machine's does, and gives up
 * what it held when it wakes. Each case has a name of its own, so a Durable Object of its own, and they run
 * at once. The Worker runs under `wrangler dev` as in verify-relay-e2e.mjs, whose header has the caveats.
 *
 * RELAY_ROOT=<checkout> runs that checkout's Worker instead: one from before the relay named anyone is what a
 * board meets until the relay is deployed, and the first two cases then both have to be reported with a doubt.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { exportClaimPublicKey, generateClaimIdentity } from "@frizz/shared";
import { connectRelay, RELAY_NEWS, signRelayHandshake } from "../src/relay-connection.ts";

const relayRoot = process.env.RELAY_ROOT ?? dirname(dirname(fileURLToPath(import.meta.url)));
const { relayDevConfig } = await import(join(relayRoot, "scripts/lib/relay-dev-config.mjs"));
const relayNames = readFileSync(join(relayRoot, "packages/relay/src/worker.ts"), "utf8").includes("RELAY_REPLACED_BY_PARAM");
const PORT = Number(process.env.RELAY_PORT ?? 47491);

const checks = [];
const check = (name, ok, detail = "") => {
  checks.push(ok);
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? `\n         ${detail}` : ""}`);
};
const wait = async (label, fn, ms = 60_000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${label}`);
};

const state = mkdtempSync(join(tmpdir(), "frizz-relay-replacement-"));
const identity = await generateClaimIdentity();
const claim = JSON.stringify({ pubkey: await exportClaimPublicKey(identity.publicKey), pq: identity.pq.publicKey, tunnelId: "", port: 1, claimedAt: Date.now(), renewedAt: Date.now() });
const cleanups = [];

/** The Worker, with every name in `names` claimed by the one key. Seeded before it starts: see verify-relay-e2e.mjs. */
async function startRelay(names) {
  const config = join(state, "wrangler.dev.toml");
  const seeds = join(state, "claims.json");
  writeFileSync(config, relayDevConfig());
  writeFileSync(seeds, JSON.stringify(names.map((name) => ({ key: `claim:${name}`, value: claim }))));
  const cwd = join(relayRoot, "packages/relay");
  const [code] = await once(spawn("nubx", ["-y", "wrangler", "kv", "bulk", "put", seeds, "-c", config, "--binding", "CLAIMS", "--local", "--persist-to", state], { cwd, stdio: ["ignore", "ignore", "pipe"] }), "exit");
  if (code !== 0) throw new Error(`seeding the claims failed with exit ${code}`);
  const dev = spawn(
    "nubx",
    ["-y", process.env.RELAY_E2E_WRANGLER ?? "wrangler@4.162.0", "dev", "-c", config, "--port", String(PORT), "--inspector-port", String(PORT + 1), "--ip", "127.0.0.1", "--persist-to", state],
    { cwd, stdio: ["ignore", "pipe", "pipe"], detached: true }, // its own group, so cleanup reaches wrangler and workerd
  );
  let out = "";
  dev.stdout.on("data", (d) => (out += d));
  dev.stderr.on("data", (d) => (out += d));
  cleanups.push(async () => {
    const signal = (name) => { try { process.kill(-dev.pid, name); } catch { /* already gone */ } };
    signal("SIGINT");
    if (dev.exitCode === null) await Promise.race([once(dev, "exit"), new Promise((r) => setTimeout(r, 5_000))]);
    signal("SIGKILL");
  });
  await wait("wrangler dev to listen", () => fetch(`http://nobody.localhost:${PORT}/`).then(() => true, () => false)).catch((error) => {
    throw new Error(`${error.message}\n${out.slice(-2_000)}`);
  });
}

/** A TCP link to the relay for one board, that can go quiet with nothing sent to say so. */
async function quietLink() {
  const connections = [];
  const server = createServer((near) => {
    const far = createConnection(PORT, "127.0.0.1");
    const pipe = () => { near.pipe(far); far.pipe(near); };
    near.on("error", () => far.destroy());
    far.on("error", () => near.destroy());
    pipe();
    connections.push({
      sleep() { near.unpipe(far); far.unpipe(near); near.pause(); far.pause(); },
      wake: pipe,
    });
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(() => server.close());
  return { port: server.address().port, first: () => connections[0] };
}

/** The page behind every board: a feed that never ends, as the board's own does while somebody is viewing it. */
const feed = createHttpServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const beat = setInterval(() => res.write("data: tick\n\n"), 500);
  res.on("close", () => clearInterval(beat));
}).listen(0, "127.0.0.1");
await once(feed, "listening");
cleanups.push(() => { feed.closeAllConnections(); feed.close(); });

/** Somebody viewing the board, who opens it again whenever its connection drops. */
function viewer(name) {
  const gone = new AbortController();
  void (async () => {
    while (!gone.signal.aborted) {
      try {
        for await (const _ of (await fetch(`http://${name}.localhost:${PORT}/`, { signal: gone.signal })).body);
      } catch {
        // Dropped with the board's socket, or left.
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  })();
  cleanups.push(() => gone.abort());
}

/** A board of the key, its beats, deadlines and retries ten times as fast. */
async function board(name) {
  const link = await quietLink();
  const said = [];
  let firstClose = null;
  let sockets = 0;
  const origin = `http://${name}.localhost:${link.port}`;
  const connection = connectRelay({
    name,
    identity,
    relayOrigin: origin,
    boardOrigin: `http://127.0.0.1:${feed.address().port}`,
    publicOrigin: origin,
    setTimer: (fn, ms) => setTimeout(fn, ms / 10),
    socketFactory: (url) => {
      const ws = new WebSocket(url);
      if (sockets++ === 0) ws.addEventListener("close", (event) => { firstClose = `${event.code} ${event.reason}`; });
      return ws;
    },
    onStatus: (status, detail) => said.push({ status, detail }),
  });
  cleanups.push(() => connection.stop());
  const connected = (times) => wait(`${name} to connect (${times})`, () => said.filter((s) => s.status === "connected").length >= times);
  await connected(1);
  return {
    sleep: () => link.first().sleep(),
    wake: () => link.first().wake(),
    reconnected: () => connected(2),
    /** What it said of its first socket, once that has closed or, with `early`, at the first word of it. */
    async verdict({ early = false } = {}) {
      const heard = () => said.filter((s) => s.status === "displaced" || s.status === "superseded");
      await wait(`${name}'s first socket to close`, () => firstClose || (early && heard().length > 0));
      const closed = firstClose;
      await new Promise((r) => setTimeout(r, 100));
      return { closed, news: heard(), text: `closed ${JSON.stringify(closed)}; said ${heard().map((s) => `${s.status}: ${s.detail}`).join(" | ") || "nothing"}` };
    },
  };
}

/** Somebody else's connection with a copy of the key, which nothing on the board's side knows of. */
async function copiedKey(name) {
  const handshake = Buffer.from(JSON.stringify(await signRelayHandshake(name, identity, Date.now()))).toString("base64url");
  const ws = new WebSocket(`ws://${name}.localhost:${PORT}/_relay/connect?h=${handshake}`);
  await once(ws, "open");
  cleanups.push(() => ws.close());
}

const { replacedByOwn: OWN, replacedByOther: ALERT, replacedByUnsure: DOUBT } = RELAY_NEWS;
const only = ({ news }, detail) => news.length === 1 && news[0].detail === detail;

const cases = [
  async function slept() {
    const ours = await board("slept");
    ours.sleep();
    await ours.reconnected();
    ours.wake();
    const verdict = await ours.verdict();
    if (relayNames) check("a board that reconnects after its link went quiet is not told its key may be copied", only(verdict, OWN), verdict.text);
    else check("a board that reconnects is warned with the doubt a relay that names nobody leaves", only(verdict, DOUBT), verdict.text);
  },
  async function robbed() {
    const ours = await board("robbed");
    ours.sleep();
    await copiedKey("robbed");
    await ours.reconnected();
    ours.wake();
    const verdict = await ours.verdict();
    check("a copied key used while the link was quiet is reported, though the board has reconnected since", only(verdict, relayNames ? ALERT : DOUBT), verdict.text);
  },
  async function taken() {
    const ours = await board("taken");
    await copiedKey("taken");
    const verdict = await ours.verdict();
    check("a copied key that takes over a live board is reported", only(verdict, ALERT), verdict.text);
  },
  async function viewed() {
    if (!relayNames) return; // its viewer holds the close back, and the news with it
    const ours = await board("viewed");
    viewer("viewed");
    await copiedKey("viewed");
    const verdict = await ours.verdict({ early: true });
    check("and at once, while somebody viewing the board holds its close event back", verdict.closed === null && only(verdict, ALERT), verdict.text);
  },
];

try {
  await startRelay(cases.map((run) => run.name));
  await Promise.all(cases.map((run) => run().catch((error) => check(run.name, false, error.message))));
} catch (error) {
  check("harness completed", false, error instanceof Error ? error.message : String(error));
} finally {
  for (const cleanup of cleanups.reverse()) await cleanup();
  rmSync(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
const failed = checks.filter((ok) => !ok).length;
console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);
