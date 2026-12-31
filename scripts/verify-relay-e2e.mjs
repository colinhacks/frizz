#!/usr/bin/env nub
/**
 * The relay, end to end, on REAL workerd.
 *
 * Every piece of this is unit-tested against fakes, which proves each one and nothing about the seams
 * between them — and there are three seams here, all of which have to hold at once: the board's socket
 * to the Durable Object, the Durable Object to the visitor's request, and the frame protocol between
 * the two runtimes that implement it. So this runs the actual Worker under `wrangler dev`, a real
 * board on loopback, and a real agent connecting them.
 *
 * The zone is `localhost` rather than `frizz.sh`, so `ada.localhost` is a valid board name and
 * resolves to loopback without touching DNS or needing the wildcard route. That is the only
 * difference from production, and it exercises the same hostname-parsing code.
 *
 * `wrangler dev` here is not the relay's pinned wrangler (which only uploads; a deployed Worker runs on
 * Cloudflare's runtime). 4.147's local entry worker ends a response body that errors as though it had
 * finished, dropping what was queued, so a body cut short reads as whole there while a deployed Worker cuts
 * the connection. 4.162 passes the error on (measured 2026-11-16). `RELAY_E2E_WRANGLER=wrangler@<version>`
 * picks another.
 */
import { spawn } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { brotliCompressSync } from "node:zlib";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket as WsClient, WebSocketServer } from "ws";
import { exportClaimPublicKey, generateClaimIdentity } from "@frizz/shared";
import { connectRelay, signRelayHandshake } from "../src/relay-connection.ts";
import { launchHeadless } from "./lib/headless-browser.mjs";
import { relayDevConfig } from "./lib/relay-dev-config.mjs";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const DEV_PORT = Number(process.env.RELAY_PORT ?? 47461);
const BOARD_PORT = DEV_PORT + 1;

/**
 * A REAL hostname, not a spoofed header.
 *
 * `fetch` silently drops a `Host` header — it is a forbidden header name in undici — so setting one
 * does nothing and every request arrives as 127.0.0.1. That reads as "the relay 404s everything",
 * which is a bug in the test rather than the Worker. `*.localhost` resolves to loopback, so the URL
 * carries the hostname honestly.
 */
const at = (host, path = "/") => `http://${host}.localhost:${DEV_PORT}${path}`;

const checks = [];
const check = (name, ok, detail = "") => {
  checks.push(ok);
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
};

const wait = async (label, fn, ms = 90_000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${label}`);
};

let dev = null;
let boardServer = null;
let connection = null;
let browser = null;
let slowHits = 0;
const state = mkdtempSync(join(tmpdir(), "frizz-relay-e2e-"));

try {
  const identity = await generateClaimIdentity();
  const pubkey = await exportClaimPublicKey(identity.publicKey);

  // A dev config of its own, WITHOUT the production `[[routes]]`.
  //
  // `wrangler dev` synthesizes the request URL from the route pattern, so with `*.frizz.sh` in the
  // config every request arrives at the Worker as `frizz.sh` no matter what was actually requested —
  // and the relay refuses it, correctly, for not being a board name. That reads as a broken relay and
  // is entirely an artefact of the config. Write it before seeding KV so `kv key put` writes into the
  // same synthetic CLAIMS namespace id that `wrangler dev` reads.
  const devConfig = join(state, "wrangler.dev.toml");
  writeFileSync(devConfig, relayDevConfig());

  // The registry row the relay reads to learn who owns `ada`, seeded into wrangler's LOCAL kv so the
  // run touches no real Cloudflare state. BEFORE `wrangler dev` starts: the dev process holds that
  // store open, and a write from a second process afterwards is not seen by the running Worker.
  const seed = spawn(
    "nubx",
    ["-y", "wrangler", "kv", "key", "put", "claim:ada",
     // Bound to the identity's ML-DSA key, as every name is once its board has updated: the relay then takes
     // only a hybrid handshake, checked by workerd's own ML-DSA (the compatibility flag in wrangler.toml).
     JSON.stringify({ pubkey, pq: identity.pq.publicKey, tunnelId: "", port: BOARD_PORT, claimedAt: Date.now(), renewedAt: Date.now() }),
     "-c", devConfig, "--binding", "CLAIMS", "--local", "--persist-to", state],
    { cwd: join(repo, "packages/relay"), stdio: ["ignore", "ignore", "pipe"] },
  );
  const [seedCode] = await once(seed, "exit");
  if (seedCode !== 0) throw new Error(`seeding the claim failed with exit ${seedCode}`);

  dev = spawn(
    "nubx",
    ["-y", process.env.RELAY_E2E_WRANGLER ?? "wrangler@4.162.0", "dev", "-c", devConfig, "--port", String(DEV_PORT), "--ip", "127.0.0.1", "--persist-to", state],
    // Its OWN process group, so cleanup reaches the whole tree: a signal to `nubx` alone left `wrangler`
    // and its `workerd` serving the port after the run, and the next run timed out waiting to listen.
    { cwd: join(repo, "packages/relay"), stdio: ["ignore", "pipe", "pipe"], detached: true },
  );
  let devOut = "";
  dev.stdout.on("data", (d) => (devOut += d));
  dev.stderr.on("data", (d) => (devOut += d));

  await wait("wrangler dev to listen", async () => {
    try {
      const res = await fetch(at("nobody"));
      return res.status > 0;
    } catch {
      return false;
    }
  });
  check("the relay Worker is running on workerd", true, `127.0.0.1:${DEV_PORT}`);

  // An unclaimed name must be refused before anything else happens.
  const unclaimed = await fetch(at("nobody"));
  check("an unclaimed name is refused", unclaimed.status === 404, `HTTP ${unclaimed.status}`);

  // A claimed name with no board behind it is a DIFFERENT answer, and a visitor can act on it.
  const offline = await fetch(at("ada"));
  check("a claimed name with no board says so", offline.status === 502, `HTTP ${offline.status}`);
  // A PAGE LOAD that meets it gets a page that loads the board again by itself: a line of plain text ran
  // nothing, and a board opened from a phone's home screen has no reload button.
  // node:http, not fetch: fetch adds its own `sec-fetch-mode: cors`, so no fetch reads as a page load.
  const offlinePage = await new Promise((resolve, reject) => {
    const req = httpRequest(at("ada"), { headers: { "sec-fetch-mode": "navigate", accept: "text/html" } }, (res) => {
      let html = "";
      res.on("data", (d) => (html += d));
      res.on("end", () => resolve({ status: res.statusCode, type: res.headers["content-type"] ?? "", html }));
    });
    req.on("error", reject);
    req.end();
  });
  check("a page load with no board gets a page that tries again by itself",
    offlinePage.status === 502 && offlinePage.type.startsWith("text/html") && offlinePage.html.includes("location.reload()"),
    `HTTP ${offlinePage.status} ${offlinePage.type}`);

  // THE SAME PAGE IN A REAL BROWSER, which is the only thing that enforces its Content-Security-Policy: a
  // hash that no longer matches leaves it unstyled and never checking, and every assertion above still
  // passes. It stays open while the board connects below, and must open the board by itself.
  // RELAY_E2E_SHOTS=<dir> saves what it showed, in both color schemes.
  browser = await launchHeadless();
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 760, deviceScaleFactor: 2 });
  const blocked = [];
  page.on("console", (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) blocked.push(m.text()); });
  page.on("pageerror", (e) => blocked.push(String(e)));
  const offlineNav = await page.goto(at("ada"), { waitUntil: "load" });
  await page.waitForFunction(() => /Checking again in \d+s/.test(document.body.innerText), { timeout: 10_000 }).catch(() => {});
  const shown = await page.evaluate(() => ({
    kind: document.body.dataset.kind,
    host: document.querySelector(".host")?.textContent,
    background: getComputedStyle(document.body).backgroundColor,
    logo: document.querySelector("img.mark")?.naturalWidth ?? 0,
    tick: document.getElementById("tick-text")?.textContent,
  }));
  check("the offline page renders in a browser with its policy enforced",
    offlineNav?.status() === 502 && shown.kind === "offline" && shown.host === "ada.localhost" &&
      shown.background === "rgb(13, 14, 16)" && shown.logo > 0 && blocked.length === 0,
    JSON.stringify({ ...shown, blocked }));
  check("it counts down to its next check", /^Checking again in \d+s$/.test(shown.tick ?? ""), String(shown.tick));

  // Opened from a sign-in link, with a retry count this origin left unreadable. The checks never carry the
  // link's code: a board on frizz-server 0.15.67 or older redeems one on a HEAD, which spent it before the
  // reload could. And the count starts over: read as it was, one that is not a number made every wait NaN,
  // which setTimeout runs at once, and the page checked in a tight loop.
  const poisoned = await browser.newPage();
  const heads = [];
  poisoned.on("request", (r) => { if (r.method() === "HEAD") heads.push(r.url()); });
  await poisoned.evaluateOnNewDocument(() => sessionStorage.setItem("frizz-relay-retry", JSON.stringify({ n: "x", at: Date.now() })));
  await poisoned.goto(at("ada", "/?frizz_code=e2e-probe"), { waitUntil: "load" });
  await new Promise((r) => setTimeout(r, 3_000));
  await poisoned.close();
  check("its checks never carry a sign-in link's code", heads.length > 0 && heads.every((u) => !u.includes("frizz_code")), heads.join(" "));
  check("a retry count it cannot read starts the checks over, not a tight loop", heads.length <= 3, `${heads.length} checks in 3s`);
  if (process.env.RELAY_E2E_SHOTS) {
    await page.screenshot({ path: join(process.env.RELAY_E2E_SHOTS, "offline-dark.png") });
    const light = await browser.newPage();
    await light.setViewport({ width: 390, height: 760, deviceScaleFactor: 2 });
    await light.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
    await light.goto(at("ada"), { waitUntil: "load" });
    await light.evaluate(() => document.querySelector("details")?.setAttribute("open", ""));
    await light.screenshot({ path: join(process.env.RELAY_E2E_SHOTS, "offline-light.png") });
    await light.close();
    const nobody = await browser.newPage();
    await nobody.setViewport({ width: 390, height: 760, deviceScaleFactor: 2 });
    await nobody.goto(at("nobody"), { waitUntil: "load" });
    await nobody.screenshot({ path: join(process.env.RELAY_E2E_SHOTS, "unclaimed-dark.png") });
    await nobody.close();
  }

  // A real board on loopback.
  boardServer = createServer((req, res) => {
    if (req.url?.startsWith("/events")) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: one\n\n");
      setTimeout(() => res.write("data: two\n\n"), 50);
      setTimeout(() => res.end(), 150);
      return;
    }
    if (req.url?.startsWith("/compressed")) {
      // What the real board does with index.html and every asset: brotli, declared in the header.
      const body = brotliCompressSync(Buffer.from("BOARD-COMPRESSED"));
      res.writeHead(200, { "content-type": "text/plain", "content-encoding": "br", "content-length": String(body.byteLength) });
      res.end(body);
      return;
    }
    if (req.url?.startsWith("/cached")) {
      // A revalidation, which is what a browser's back button sends for a page it still holds.
      if (req.headers["if-none-match"] === '"v1"') { res.writeHead(304, { etag: '"v1"' }); res.end(); return; }
      res.writeHead(200, { "content-type": "text/plain", etag: '"v1"', "content-length": "6" });
      res.end("CACHED");
      return;
    }
    if (req.url?.startsWith("/nothing")) {
      // An ordinary empty body: a 200 that says so with content-length 0, or a redirect with none.
      res.writeHead(200, { "content-type": "text/plain", "content-length": "0" });
      res.end();
      return;
    }
    if (req.url?.startsWith("/moved")) {
      res.writeHead(302, { location: "/", "content-length": "0" });
      res.end();
      return;
    }
    if (req.url?.startsWith("/cookies")) {
      res.writeHead(200, { "content-type": "text/plain", "content-length": "2", "set-cookie": ["a=1; Path=/", "b=2; Path=/"] });
      res.end("OK");
      return;
    }
    if (req.url?.startsWith("/ranged")) {
      res.writeHead(206, { "content-type": "text/plain", "content-range": "bytes 0-3/13", "content-length": "4" });
      res.end("BOAR");
      return;
    }
    if (req.url?.startsWith("/empty")) {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url?.startsWith("/halfway")) {
      // A body the board's own server breaks off part-way, with no content-length to give it away.
      res.writeHead(200, { "content-type": "text/plain", etag: '"half"' });
      res.write("first half;");
      setTimeout(() => res.destroy(), 200);
      return;
    }
    if (req.url?.startsWith("/slow")) {
      // A page the board takes a moment over, so its socket can drop while the visitor waits on it.
      slowHits += 1;
      setTimeout(() => {
        res.writeHead(200, { "content-type": "text/plain", "content-length": "9" });
        res.end("SLOW-DONE");
      }, 1_500);
      return;
    }
    res.writeHead(200, { "content-type": "text/plain", "content-length": "13", "x-board": "yes" });
    res.end("BOARD-REACHED");
  });
  // A REAL terminal on the board, because a relayed board you cannot type into is not Frizz. This is
  // the seam nothing else exercises: the visitor's socket lives in workerd, this one is on loopback,
  // and every keystroke is a frame carried between two different runtimes.
  const wss = new WebSocketServer({ noServer: true });
  let handshake = {};
  boardServer.on("upgrade", (req, socket, head) => {
    if (!req.url?.startsWith("/terminal")) { socket.destroy(); return; }
    handshake = req.headers;
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on("message", (raw, isBinary) => {
        if (isBinary) { ws.send(raw); return; }
        const text = String(raw);
        // A board's own frames go to 4 MiB, four times what one relay message may carry. Answering a
        // request for one is how this harness proves a big snapshot is chunked rather than dropped.
        if (text.startsWith("big:")) { ws.send("B".repeat(Number(text.slice(4)))); return; }
        ws.send(`pty:${text}`);
      });
    });
  });
  boardServer.listen(BOARD_PORT, "127.0.0.1");
  await once(boardServer, "listening");

  const dial = () => connectRelay({
    name: "ada",
    identity,
    relayOrigin: `http://ada.localhost:${DEV_PORT}`,
    boardOrigin: `http://127.0.0.1:${BOARD_PORT}`,
    publicOrigin: `http://ada.localhost:${DEV_PORT}`,
  });
  connection = dial();

  const served = await wait("the board to be served through the relay", async () => {
    const res = await fetch(at("ada"));
    return res.status === 200 ? res : null;
  });
  check("a visitor reaches the board THROUGH the relay", true, `HTTP ${served.status}`);
  check("the body is the board's own", (await served.text()) === "BOARD-REACHED");
  check("the board's headers survive the hop", served.headers.get("x-board") === "yes");

  // POST-QUANTUM, on workerd's own ML-DSA. The board above got in with both signatures; the same key's
  // Ed25519 signature alone, which is what someone who forged it would hold, must not. Each is refused by
  // the Worker before it reaches the Durable Object, so none of them disturbs the board's connection.
  const connectStatus = (handshake) => new Promise((resolve) => {
    const encoded = Buffer.from(JSON.stringify(handshake)).toString("base64url");
    const ws = new WsClient(`ws://ada.localhost:${DEV_PORT}/_relay/connect?h=${encoded}`);
    ws.on("unexpected-response", (_req, res) => { resolve(res.statusCode); ws.terminate(); });
    ws.on("open", () => { resolve(101); ws.close(); });
    ws.on("error", () => resolve(-1));
  });
  const full = await signRelayHandshake("ada", identity, Date.now());
  const { hybridSig: _h, pqSig: _p, ...edOnly } = full;
  check("an Ed25519-only handshake is refused for a name bound to an ML-DSA key", (await connectStatus(edOnly)) === 401);
  const altered = `${full.pqSig.slice(0, 40)}${full.pqSig[40] === "A" ? "B" : "A"}${full.pqSig.slice(41)}`;
  check("a handshake whose ML-DSA signature was altered is refused", (await connectStatus({ ...full, pqSig: altered })) === 401);
  const impostor = { ...(await generateClaimIdentity()), privateKey: identity.privateKey, publicKey: identity.publicKey };
  check("the same Ed25519 key with another ML-DSA key is refused", (await connectStatus(await signRelayHandshake("ada", impostor, Date.now()))) === 401);
  check("the board's own connection survived all three", connection.connected && (await fetch(at("ada"))).status === 200);
  // The page left open above checks in the background, and reloads into the board once it answers.
  const opened = await page.waitForFunction(() => document.body.innerText.includes("BOARD-REACHED"), { timeout: 60_000 })
    .then(() => true, () => false);
  check("the offline page opens the board by itself once it connects", opened, await page.evaluate(() => document.body.innerText.slice(0, 60)));

  // THE AGENT'S PAGE, through the same relay: the board's machine is connected and Frizz on it is down (a
  // restart), so its relay agent answers the page load itself. The policy has to survive the relay's pass
  // over the agent's headers, the page must not name the machine, and it must open the board once Frizz is back.
  await new Promise((resolve) => { boardServer.close(resolve); boardServer.closeAllConnections(); });
  const down = await browser.newPage();
  await down.setViewport({ width: 390, height: 760, deviceScaleFactor: 2 });
  const downBlocked = [];
  down.on("console", (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) downBlocked.push(m.text()); });
  down.on("pageerror", (e) => downBlocked.push(String(e)));
  const downNav = await down.goto(at("ada"), { waitUntil: "load" });
  await down.waitForFunction(() => /Checking again in \d+s/.test(document.body.innerText), { timeout: 10_000 }).catch(() => {});
  const downShown = await down.evaluate(() => ({
    kind: document.body.dataset.kind,
    background: getComputedStyle(document.body).backgroundColor,
    text: document.body.innerText,
  }));
  check("a page load while Frizz is down on the board's machine gets the agent's page, its policy enforced through the relay",
    downNav?.status() === 502 && (downNav.headers()["content-security-policy"] ?? "").includes("default-src 'none'") &&
      downShown.kind === "not-answering" && downShown.background === "rgb(13, 14, 16)" && downBlocked.length === 0 &&
      !/127\.0\.0\.1|ECONNREFUSED/.test(downShown.text),
    JSON.stringify({ status: downNav?.status(), kind: downShown.kind, blocked: downBlocked }));
  boardServer.listen(BOARD_PORT, "127.0.0.1");
  await once(boardServer, "listening");
  const reopened = await down.waitForFunction(() => document.body.innerText.includes("BOARD-REACHED"), { timeout: 60_000 })
    .then(() => true, () => false);
  check("and it opens the board by itself once Frizz is back", reopened, await down.evaluate(() => document.body.innerText.slice(0, 60)));
  await browser.close();
  browser = null;

  // A body the board ALREADY ENCODED. Workers compress a constructed Response to match its
  // content-encoding header unless told the body already is, so a brotli page went out brotli twice
  // and a phone rendered the inner layer as text. `fetch` undoes exactly one layer, which is what a
  // browser does, so a doubly-encoded body fails this check rather than passing by accident.
  const compressed = await fetch(at("ada", "/compressed"), { headers: { "accept-encoding": "br" } });
  const inflated = await compressed.text().catch((error) => `<${error.message}>`);
  check("a brotli body the board encoded arrives encoded ONCE", inflated === "BOARD-COMPRESSED", JSON.stringify(inflated.slice(0, 40)));

  // A NULL-BODY status. The Response constructor throws for 101/204/205/304 given any body, even an
  // empty stream, so a revalidated page came back as a 504 that read "The board did not answer" — on
  // a phone, every time the back button reused a cached page (2026-09-30).
  const fresh = await fetch(at("ada", "/cached"));
  // The relay tags a validator with the serving board's key (packages/relay/src/visitor-headers.ts), so a
  // copy cached while someone else held the name is never revalidated against this board.
  const tag = fresh.headers.get("etag") ?? "";
  check("a cacheable page arrives with its etag, tagged by the board's key", fresh.status === 200 && /^"[A-Za-z0-9_-]{16}\.v1"$/.test(tag), `HTTP ${fresh.status} etag=${tag}`);
  await fresh.arrayBuffer();
  const revalidated = await fetch(at("ada", "/cached"), { headers: { "if-none-match": tag } });
  check("a revalidation the board answers 304 reaches the visitor AS 304", revalidated.status === 304, `HTTP ${revalidated.status} ${revalidated.status === 304 ? "" : await revalidated.text()}`);
  const untagged = await fetch(at("ada", "/cached"), { headers: { "if-none-match": '"v1"' } });
  check("a validator the relay did not hand out is answered in full", untagged.status === 200 && (await untagged.text()) === "CACHED", `HTTP ${untagged.status}`);
  const empty = await fetch(at("ada", "/empty"), { method: "POST" });
  check("a 204 from the board reaches the visitor as 204", empty.status === 204, `HTTP ${empty.status} ${empty.status === 204 ? "" : await empty.text()}`);

  // EMPTY BODIES THAT ARE NOT NULL-BODY STATUSES. The board sends these as one frame with no body, and
  // the visitor's stream has to END — a stream left open is a request that never finishes loading.
  // Every fetch is on a deadline so a hang fails this check instead of hanging the harness.
  const settled = async (label, promise) => {
    try {
      const res = await promise;
      return { res, text: await res.text() };
    } catch (error) {
      return { res: null, text: `<${label}: ${error.name}>` };
    }
  };
  const nothing = await settled("empty 200", fetch(at("ada", "/nothing"), { signal: AbortSignal.timeout(10_000) }));
  check("an empty 200 from the board finishes loading", nothing.res?.status === 200 && nothing.text === "", nothing.res ? `HTTP ${nothing.res.status}` : nothing.text);
  const head = await settled("HEAD", fetch(at("ada"), { method: "HEAD", signal: AbortSignal.timeout(10_000) }));
  check("a HEAD request finishes, with the board's headers", head.res?.status === 200 && head.res.headers.get("x-board") === "yes", head.res ? `HTTP ${head.res.status}` : head.text);
  const moved = await settled("redirect", fetch(at("ada", "/moved"), { redirect: "manual", signal: AbortSignal.timeout(10_000) }));
  check("a redirect reaches the visitor with its location", moved.res?.status === 302 && moved.res.headers.get("location") === "/", moved.res ? `HTTP ${moved.res.status} location=${moved.res.headers.get("location")}` : moved.text);
  const cookies = await settled("cookies", fetch(at("ada", "/cookies"), { signal: AbortSignal.timeout(10_000) }));
  const setCookies = cookies.res?.headers.getSetCookie() ?? [];
  check("every set-cookie survives the hop, not only the first", setCookies.length === 2, JSON.stringify(setCookies));
  const ranged = await settled("206", fetch(at("ada", "/ranged"), { headers: { range: "bytes=0-3" }, signal: AbortSignal.timeout(10_000) }));
  check("a 206 partial body arrives as 206", ranged.res?.status === 206 && ranged.text === "BOAR", ranged.res ? `HTTP ${ranged.res.status} ${JSON.stringify(ranged.text)}` : ranged.text);

  // A BODY BROKEN OFF PART-WAY must fail the visitor's read. Ended cleanly, a short body reads as whole and a
  // browser caches it with its ETag: a script cut that way came back as a 304 on every later load.
  const halfway = await fetch(at("ada", "/halfway"), { signal: AbortSignal.timeout(20_000) }).then(
    async (res) => {
      try {
        return { status: res.status, text: await res.text() };
      } catch (error) {
        return { status: res.status, failed: String(error?.cause?.message ?? error?.message ?? error) };
      }
    },
    (error) => ({ status: 0, text: `<no answer: ${error.name}>` }),
  );
  check("a body the board breaks off part-way fails the visitor's read, not ends short",
    halfway.status === 200 && halfway.failed !== undefined,
    halfway.failed ? `read failed: ${halfway.failed}` : `HTTP ${halfway.status}, read ${JSON.stringify(halfway.text)} as whole`);

  // The seam that a request/response relay would fail: an SSE body has to arrive as it is produced.
  const stream = await fetch(at("ada", "/events"));
  check("an SSE response opens", stream.status === 200, stream.headers.get("content-type") ?? "");
  const body = await stream.text();
  check("both events arrived over the relay", /data: one[\s\S]*data: two/.test(body), JSON.stringify(body.slice(0, 40)));

  // A TERMINAL, end to end: visitor → workerd → Durable Object → the board's socket → a real ws server.
  const typed = await new Promise((resolve) => {
    // `ws` rather than the global, so the visitor can carry the identity a browser would. This is the
    // link nothing else covers: whether workerd puts Origin and Cookie into the frame at all. If it
    // drops them, the board's access gate never sees a visitor and a real terminal is refused.
    const visitor = new WsClient(`ws://ada.localhost:${DEV_PORT}/terminal?id=abc`, {
      headers: { origin: `http://ada.localhost:${DEV_PORT}`, cookie: "__Host-frizz_session=probe-value" },
    });
    const timer = setTimeout(() => resolve({ error: "the terminal never answered" }), 20_000);
    visitor.on("open", () => visitor.send("ls -la"));
    visitor.on("message", (raw) => {
      clearTimeout(timer);
      resolve({ data: String(raw), close: () => visitor.close() });
    });
    visitor.on("error", () => {
      clearTimeout(timer);
      resolve({ error: "the upgrade was refused" });
    });
  });
  check("a terminal opens THROUGH the relay and echoes what was typed", typed.data === "pty:ls -la", typed.error ?? JSON.stringify(typed.data));
  check(
    "the visitor's Origin and session cookie survive workerd and reach the board",
    handshake.origin === `http://ada.localhost:${DEV_PORT}` && handshake.cookie === "__Host-frizz_session=probe-value",
    `origin=${handshake.origin} cookie=${handshake.cookie}`,
  );
  const sent = Buffer.from(Uint8Array.from({ length: 300_000 }, (_, at) => (at * 7) % 256));
  const bytes = await new Promise((resolve) => {
    const visitor = new WsClient(`ws://ada.localhost:${DEV_PORT}/terminal?id=bytes`, { headers: { origin: `http://ada.localhost:${DEV_PORT}` } });
    const timer = setTimeout(() => { visitor.terminate(); resolve({ error: "no answer" }); }, 10_000);
    const done = (answer) => { clearTimeout(timer); visitor.close(); resolve(answer); };
    visitor.on("open", () => visitor.send(sent));
    visitor.on("message", (raw, isBinary) => done({ raw, isBinary }));
    visitor.on("error", () => done({ error: "the upgrade was refused" }));
  });
  check("bytes cross the relay both ways as bytes", bytes.isBinary === true && sent.equals(bytes.raw), bytes.error ?? `binary=${bytes.isBinary}, ${bytes.raw.length} of ${sent.length}`);
  check("and the board is addressed by its PUBLIC host, which is what arms the access gate", handshake.host === `ada.localhost:${DEV_PORT}`, `host=${handshake.host}`);
  typed.close?.();

  // A SINGLE MESSAGE LARGER THAN CLOUDFLARE CARRIES, reassembled from chunks.
  //
  // WHAT THIS DOES NOT PROVE, measured rather than assumed: `wrangler dev` does NOT enforce the 1 MiB
  // WebSocket message cap, so an UNCHUNKED build passes this check too. It covers the reassembly and
  // nothing else. The assertion that the chunks are actually small enough for the real edge is a unit
  // test — `a message too large for one relay frame is split below the wire limit`.
  const BIG = 2 * 1024 * 1024;
  const big = await new Promise((resolve) => {
    const visitor = new WsClient(`ws://ada.localhost:${DEV_PORT}/terminal`);
    const timer = setTimeout(() => resolve({ error: "the big message never arrived" }), 60_000);
    visitor.on("open", () => visitor.send(`big:${BIG}`));
    visitor.on("message", (raw) => {
      clearTimeout(timer);
      resolve({ length: String(raw).length, close: () => visitor.close() });
    });
    visitor.on("error", () => { clearTimeout(timer); resolve({ error: "the upgrade was refused" }); });
  });
  check("a 2 MiB board frame is reassembled whole from its chunks", big.length === BIG, big.error ?? `${big.length} of ${BIG} chars`);
  big.close?.();

  // A path the board has no terminal on must FAIL the upgrade rather than accept a silent socket.
  const refused = await new Promise((resolve) => {
    const visitor = new WebSocket(`ws://ada.localhost:${DEV_PORT}/nope`);
    const timer = setTimeout(() => resolve("hung"), 20_000);
    visitor.addEventListener("open", () => { clearTimeout(timer); resolve("accepted"); visitor.close(); });
    visitor.addEventListener("error", () => { clearTimeout(timer); resolve("refused"); });
  });
  check("a terminal the board cannot open is refused, not silently accepted", refused === "refused", refused);

  // A BOARD WHOSE SOCKET DROPS AND COMES BACK, which on the live relay happens many times a day: Cloudflare
  // cuts a board's socket and the board is back within a second or two. Before 2026-11-16 every visitor
  // request that met one was answered 504 "The board did not answer", the first page a phone loaded
  // after a pause, until a reload (packages/relay/src/board-socket.ts BOARD_RETURN_GRACE_MS).
  const timed = async (label, promise) => {
    const started = Date.now();
    const result = await settled(label, promise);
    return { ...result, ms: Date.now() - started };
  };
  connection.stop();
  await new Promise((r) => setTimeout(r, 300));
  const whileAway = timed("visitor while the board is away", fetch(at("ada"), { signal: AbortSignal.timeout(20_000) }));
  await new Promise((r) => setTimeout(r, 1_000));
  connection = dial();
  const away = await whileAway;
  check("a page asked for while the board is away is answered once it dials back in", away.res?.status === 200 && away.text === "BOARD-REACHED", `${away.res ? `HTTP ${away.res.status} ${JSON.stringify(away.text.slice(0, 80))}` : away.text} in ${away.ms}ms`);

  const hitsBefore = slowHits;
  const inFlight = timed("a page in flight across a drop", fetch(at("ada", "/slow"), { signal: AbortSignal.timeout(20_000) }));
  await new Promise((r) => setTimeout(r, 400));
  connection.stop();
  await new Promise((r) => setTimeout(r, 800));
  connection = dial();
  const flight = await inFlight;
  check("a page in flight when the board's socket drops is sent again and answered", flight.res?.status === 200 && flight.text === "SLOW-DONE", `${flight.res ? `HTTP ${flight.res.status} ${JSON.stringify(flight.text.slice(0, 80))}` : flight.text} in ${flight.ms}ms`);
  check("and the board was asked twice, once on each socket", slowHits - hitsBefore === 2, `${slowHits - hitsBefore} requests reached the board`);

  // The negative half: a mutation is never sent twice, so one caught by the drop still fails.
  await wait("the board to be back", async () => (await fetch(at("ada"))).status === 200);
  const posted = timed("a POST in flight across a drop", fetch(at("ada", "/slow"), { method: "POST", signal: AbortSignal.timeout(20_000) }));
  await new Promise((r) => setTimeout(r, 400));
  connection.stop();
  await new Promise((r) => setTimeout(r, 800));
  connection = dial();
  const post = await posted;
  check("a POST caught by the drop fails rather than being sent twice", post.res?.status === 504, `${post.res ? `HTTP ${post.res.status} ${JSON.stringify(post.text.slice(0, 80))}` : post.text} in ${post.ms}ms`);
  await wait("the board to be back", async () => (await fetch(at("ada"))).status === 200);

  // A board that goes away must stop being served, rather than hanging visitors.
  connection.stop();
  boardServer.closeAllConnections?.();
  boardServer.close();
  boardServer = null;
  const gone = await wait("the relay to notice the board left", async () => {
    const res = await fetch(at("ada"));
    return res.status !== 200 ? res : null;
  }, 30_000);
  check("a departed board stops being served", gone.status === 502, `HTTP ${gone.status}`);
} catch (error) {
  check("harness completed", false, error instanceof Error ? error.message : String(error));
} finally {
  await browser?.close().catch(() => {});
  connection?.stop();
  boardServer?.close();
  if (dev) {
    const signalTree = (signal) => {
      try {
        process.kill(-dev.pid, signal);
      } catch {
        // The group is already gone.
      }
    };
    signalTree("SIGINT");
    await Promise.race([once(dev, "exit"), new Promise((r) => setTimeout(r, 10_000))]);
    signalTree("SIGKILL");
  }
  rmSync(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

const failed = checks.filter((ok) => !ok).length;
console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);
