import assert from "node:assert/strict";
import { once } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { cloudConfigPath, type CloudConfig, readCloudConfig, tunnelExitReason, type TunnelRestartOptions, writeCloudConfig } from "./cloud.ts";
import type { RemoteLink } from "@frizz/server/restart-supervisor";
import { relayReplacedReason } from "@frizz/shared/relay-protocol";
import { RELAY_NEWS } from "./relay-connection.ts";
import { createRemoteController } from "./remote-controller.ts";

for (const name of ["XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) delete process.env[name];

// `.invalid` never resolves, so the relay's socket goes nowhere and nothing reaches a real registrar or relay.
const RELAY: CloudConfig = { hostname: "ada.invalid", claim: "ada", serve: "relay", relayAccess: "read-and-answer" };
const STOP_HERE = "stopped where the relay would start";

let registrar: Server;
/** What the fake registrar says: a renewal, or a name it had to create again. */
let answerRenewed = true;
/** The fake registrar has given the name to another key. */
let refuseClaims = false;
before(async () => {
  registrar = createServer((_req, res) => {
    res.writeHead(refuseClaims ? 409 : 200, { "content-type": "application/json" });
    res.end(JSON.stringify(refuseClaims ? { error: "name-taken" } : { hostname: RELAY.hostname, leaseExpiresAt: 0, renewed: answerRenewed }));
  }).listen(0, "127.0.0.1");
  await once(registrar, "listening");
  process.env.FRIZZ_REGISTRAR = `http://127.0.0.1:${(registrar.address() as { port: number }).port}`;
});
after(() => { registrar.close(); });

function controller({ stopAtRelay = true } = {}) {
  const home = mkdtempSync(join(tmpdir(), "frizz-remote-controller-"));
  const calls: string[] = [];
  const remote = createRemoteController({
    host: {
      setPublicOrigin: (origin) => { calls.push(`origin ${origin ?? "none"}`); },
      setRelayAccess: (access) => { calls.push(`access ${access ?? "unset"}`); },
      relayListener: async () => {
        calls.push("relay listener");
        if (stopAtRelay) throw new Error(STOP_HERE);
        return 1;
      },
      forgetSessionsFor: (hostname) => { calls.push(`forget ${hostname}`); return 0; },
    },
    port: 9393,
    log: { info: () => {}, warn: () => {}, error: () => {} },
    say: () => {},
    home,
  });
  return { remote, calls, home, [Symbol.dispose]: () => { remote.stop(); rmSync(home, { recursive: true, force: true }); } };
}

test("a saved answer is in force before the relay can carry a session: a limited board is never full for a moment", async () => {
  using saved = controller();
  writeCloudConfig(RELAY, saved.home);
  await assert.rejects(saved.remote.serveSaved(), new RegExp(STOP_HERE));
  assert.deepEqual(saved.calls, ["access read-and-answer", "relay listener"]);

  using applied = controller();
  await assert.rejects(applied.remote.apply(RELAY, { justClaimed: true }), new RegExp(STOP_HERE));
  assert.deepEqual(applied.calls, ["origin none", "access read-and-answer", "relay listener"]);
});

test("a change is saved, declared, and leaves the name and the transport alone", async () => {
  using board = controller({ stopAtRelay: false });
  await board.remote.apply(RELAY, { justClaimed: true });
  board.calls.length = 0;

  board.remote.setRelayAccess("full");
  assert.deepEqual(board.calls, ["access full"], "the relay listener and the origin are not touched");
  assert.deepEqual(readCloudConfig(board.home), { ...RELAY, relayAccess: "full" });
  assert.equal(board.remote.current()!.relayAccess, "full");
});

test("a board the relay does not serve has nothing to change, and nothing is written", async () => {
  using nothing = controller();
  assert.throws(() => nothing.remote.setRelayAccess("read-and-answer"), /not served through the Frizz relay/);
  assert.equal(existsSync(cloudConfigPath(nothing.home)), false);

  using tailscale = controller();
  const external: CloudConfig = { hostname: "mac.corgi-alpha.ts.net", serve: "external", provider: "tailscale" };
  await tailscale.remote.apply(external);
  assert.throws(() => tailscale.remote.setRelayAccess("read-and-answer"), /not served through the Frizz relay/);
  assert.deepEqual(readCloudConfig(tailscale.home), external);
});

test("a saved value this build does not know is the narrower answer, and a board with none is unset", () => {
  using board = controller();
  writeCloudConfig({ ...RELAY, relayAccess: "something-new" as "full" }, board.home);
  assert.equal(readCloudConfig(board.home)!.relayAccess, "read-and-answer");
  const { relayAccess: _dropped, ...before } = RELAY;
  writeCloudConfig(before, board.home);
  assert.equal("relayAccess" in readCloudConfig(board.home)!, false);
});

test("only the launcher writes the setting: nothing a request can reach calls it, or saves the setup", () => {
  const repo = dirname(dirname(fileURLToPath(import.meta.url)));
  const sources = [
    ...readdirSync(join(repo, "src"), { recursive: true, encoding: "utf8" }).map((path) => join("src", path)),
    ...readdirSync(join(repo, "packages/server/src"), { recursive: true, encoding: "utf8" }).map((path) => join("packages/server/src", path)),
  ].filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path));
  const callers = sources.filter((path) => /\b(?:setRelayAccess|writeCloudConfig)\(/.test(readFileSync(join(repo, path), "utf8"))).sort();
  assert.deepEqual(callers, [
    "packages/server/src/dev-supervisor.ts", // forwards to the proxy, for the launcher
    // The server's R menu, which only ASKS the launcher (remote-setup/route.ts). Its route takes the owner
    // token alone and no caller from away (remote-gate.ts; app.test.ts), and the launcher runs what it asks
    // only for the menu open in its own terminal.
    "packages/server/src/remote-setup/pane.ts",
    "packages/server/src/restart-supervisor.ts", // the proxy's own method, and it writes no file
    "src/cloud.ts", // defines writeCloudConfig
    "src/remote-controller.ts", // the launcher's controller
    "src/remote-menu.ts", // hands both R menus the controller, for both launchers
    "src/remote-pane.ts", // the launcher's own R pane
    "src/remote-setup-client.ts", // runs what the server's R menu asks, for the menu this terminal opened
  ]);
});

const quiet = { info() {}, warn() {}, error() {} };

/** A controller serving a relay name, against a local registrar that answers with `status`. */
async function serving(t: TestContext, status: number) {
  const home = mkdtempSync(join(tmpdir(), "frizz-lease-"));
  const claims: string[] = [];
  const said: string[] = [];
  const registrar = createServer((req, res) => {
    claims.push(req.url ?? "");
    req.resume();
    res.statusCode = status;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(status === 200 ? { hostname: "maple.invalid", leaseExpiresAt: Date.now(), renewed: true } : { error: "name-taken" }));
  });
  registrar.listen(0, "127.0.0.1");
  await once(registrar, "listening");
  const saved = process.env.FRIZZ_REGISTRAR;
  process.env.FRIZZ_REGISTRAR = `http://127.0.0.1:${(registrar.address() as { port: number }).port}`;
  const controller = createRemoteController({
    host: { setPublicOrigin() {}, setRelayAccess() {}, relayListener: async () => 1 },
    port: 1,
    log: quiet,
    say: (message) => said.push(message),
    home,
    leaseRenewalMs: 10,
  });
  t.after(() => {
    controller.stop();
    registrar.close();
    if (saved === undefined) delete process.env.FRIZZ_REGISTRAR;
    else process.env.FRIZZ_REGISTRAR = saved;
    rmSync(home, { recursive: true, force: true });
  });
  await controller.apply({ hostname: "maple.invalid", claim: "maple", serve: "relay" }, { justClaimed: true });
  return { controller, claims, said };
}

async function until(condition: () => boolean, what = "timed out") {
  for (const deadline = Date.now() + 30_000; !condition() && Date.now() < deadline; ) await delay(10);
  assert.ok(condition(), what);
}

test("a served name renews its lease while the board runs, and stops when it stops serving", async (t) => {
  const { controller, claims } = await serving(t, 200);
  assert.equal(claims.length, 0, "a fresh claim needs no renewal yet");
  await until(() => claims.length >= 2);
  assert.ok(claims.every((url) => url === "/claim"));
  controller.stop();
  // Renewals already on the wire still arrive, one per 10ms the board served, and on a busy machine
  // they take their time: 50ms was allowed for them, and a fourth arrived after it (`4 !== 3`, a Mac
  // at load 94). So wait for the registrar to hear nothing for fifty renewal periods on end. A timer
  // that outlived the stop never leaves that long a silence, and this times out.
  let heard = claims.length;
  let quietSince = Date.now();
  await until(() => {
    if (claims.length !== heard) [heard, quietSince] = [claims.length, Date.now()];
    return Date.now() - quietSince >= 500;
  }, "renewals kept arriving after the stop");
});

test("a refused renewal tells the operator, because the name lapses if it goes on", async (t) => {
  const { said } = await serving(t, 409);
  await until(() => said.length > 0);
  assert.match(said[0]!, /could not renew maple\.invalid.*now belongs to another machine: a sign-in to the GitHub account maple claimed it there/);
});

test("a saved name the registrar had to create again signs out what was signed in under it, and a renewal does not", async () => {
  // Someone else may have served the name while it was gone, and collected the cookies phones sent it.
  using renewed = controller();
  writeCloudConfig(RELAY, renewed.home);
  await assert.rejects(renewed.remote.serveSaved(), new RegExp(STOP_HERE));
  assert.equal(renewed.calls.some((call) => call.startsWith("forget")), false);

  answerRenewed = false;
  try {
    using recreated = controller();
    writeCloudConfig(RELAY, recreated.home);
    await assert.rejects(recreated.remote.serveSaved(), new RegExp(STOP_HERE));
    assert.deepEqual(recreated.calls, ["access read-and-answer", `forget ${RELAY.hostname}`, "relay listener"], "before the relay can carry a session")
  } finally {
    answerRenewed = true;
  }
});

/**
 * A real program on PATH named `cloudflared`, standing in for it: each run notes itself, writes `say` to
 * stderr, waits `hold` seconds and exits with `code`. Nothing about spawning is faked.
 */
function fakeCloudflared(t: TestContext, { say = "", hold = "0", code = 1 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "frizz-fake-cloudflared-"));
  const script = join(dir, "cloudflared");
  writeFileSync(script, `#!/bin/sh\necho run >> "${join(dir, "runs")}"\nprintf '%s\\n' "$(cat "${join(dir, "say")}")" >&2\nsleep ${hold}\nexit ${code}\n`);
  chmodSync(script, 0o755);
  writeFileSync(join(dir, "say"), say);
  const path = process.env.PATH;
  process.env.PATH = `${dir}${delimiter}${path}`;
  t.after(() => {
    process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  });
  return { runs: () => (existsSync(join(dir, "runs")) ? readFileSync(join(dir, "runs"), "utf8").split("\n").filter(Boolean).length : 0) };
}

function tunnelController(t: TestContext, restart: TunnelRestartOptions) {
  const home = mkdtempSync(join(tmpdir(), "frizz-tunnel-"));
  const said: string[] = [];
  const logged: string[] = [];
  const controller = createRemoteController({
    host: { setPublicOrigin() {}, setRelayAccess() {}, relayListener: async () => 1 },
    port: 1,
    log: { info() {}, warn: (_scope, message) => logged.push(message), error: (_scope, message) => logged.push(message) },
    say: (message) => said.push(message),
    home,
    tunnelRestart: restart,
  });
  t.after(() => {
    controller.stop();
    rmSync(home, { recursive: true, force: true });
  });
  return { controller, said, logged };
}

const HAND_MADE: CloudConfig = { hostname: "board.invalid", tunnel: "board" };
const unixOnly = { skip: process.platform === "win32" ? "the stand-in cloudflared is a shell script" : false };

test("a tunnel that exits on its own is run again, with backoff, until it is stopped", unixOnly, async (t) => {
  const tunnel = fakeCloudflared(t, { say: "ERR failed to dial to edge with quic: timeout" });
  const attempts: number[] = [];
  const { controller, said, logged } = tunnelController(t, { backoff: (attempt) => { attempts.push(attempt); return 20; } });
  await controller.apply(HAND_MADE);
  await until(() => tunnel.runs() >= 3, "cloudflared was not run again");
  assert.deepEqual(attempts.slice(0, 2), [0, 1], "the backoff climbs while no run holds a connection");
  assert.ok(logged.length >= 2, "each restart is logged");
  assert.equal(said.length, 1, "the operator hears the first failure, and the log gets the rest");
  assert.ok(said[0]!.includes("ERR failed to dial to edge with quic: timeout"), "in cloudflared's own words");

  controller.stop();
  // A restart already waiting, or a run already starting, would land within a few backoff periods.
  const stoppedAt = tunnel.runs();
  await delay(300);
  assert.ok(tunnel.runs() <= stoppedAt + 1, "cloudflared kept being run after the stop");
  const settledAt = tunnel.runs();
  await delay(300);
  assert.equal(tunnel.runs(), settledAt, "cloudflared kept being run after the stop");
});

test("a run that held a connection to the edge starts the backoff over", unixOnly, async (t) => {
  const tunnel = fakeCloudflared(t, { say: "INF Registered tunnel connection connIndex=0", hold: "0.3" });
  const attempts: number[] = [];
  const { controller } = tunnelController(t, { backoff: (attempt) => { attempts.push(attempt); return 20; }, settledMs: 50 });
  await controller.apply(HAND_MADE);
  await until(() => tunnel.runs() >= 3);
  controller.stop();
  assert.ok(attempts.length >= 2);
  assert.ok(attempts.every((attempt) => attempt === 0), `every exit followed a settled run, so none should back off further: ${attempts}`);
});

test("a tunnel that shut down gracefully on a signal is not run again", unixOnly, async (t) => {
  // cloudflared exits 0 only after a signal, and ctrl-c in the launcher's terminal reaches it first.
  const tunnel = fakeCloudflared(t, { say: "INF Initiating graceful shutdown due to signal interrupt ...", code: 0 });
  const { controller, said, logged } = tunnelController(t, { backoff: () => 20 });
  await controller.apply(HAND_MADE);
  await until(() => tunnel.runs() >= 1);
  await delay(300);
  assert.equal(tunnel.runs(), 1);
  assert.deepEqual(said, []);
  assert.deepEqual(logged, []);
});

test("the reason an exit is reported with is the error cloudflared exited on", () => {
  assert.equal(tunnelExitReason(""), null);
  assert.equal(tunnelExitReason("INF Starting tunnel\nProvided Tunnel token is not valid.\nSee 'cloudflared tunnel run --help'.\n"), "Provided Tunnel token is not valid.");
  // A YAML error that runs over lines: the file, then each field cloudflared could not read.
  assert.equal(
    tunnelExitReason("error parsing YAML in config file at /home/me/frizz.yml: yaml: unmarshal errors:\n  line 2: cannot unmarshal !!str `example`\n"),
    "error parsing YAML in config file at /home/me/frizz.yml: yaml: unmarshal errors: line 2: cannot unmarshal !!str `example`",
  );
});

test("a takeover of the name reaches the terminal, and the board's own reconnect only the log, with the link still up", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "frizz-remote-replaced-"));
  const sockets: Array<EventTarget & { issuedAt: number }> = [];
  t.mock.method(globalThis, "WebSocket", class extends EventTarget {
    issuedAt: number;
    constructor(url: string) {
      super();
      this.issuedAt = JSON.parse(Buffer.from(new URL(url).searchParams.get("h")!, "base64url").toString()).issuedAt;
      sockets.push(this);
    }
    send() {}
    close() {}
  } as unknown as () => WebSocket);
  let now = 1_000;
  t.mock.method(Date, "now", () => (now += 10));
  let read: (() => RemoteLink | undefined) | undefined;
  const said: string[] = [];
  const logged: string[] = [];
  const remote = createRemoteController({
    host: { setPublicOrigin: () => {}, setRelayAccess: () => {}, relayListener: async () => 1, describeRemote: (reader) => { read = reader; } },
    port: 9393,
    log: { info: (_scope, message) => { logged.push(message); }, warn: () => {}, error: () => {} },
    say: (message) => { said.push(message); },
    home,
  });
  const nextSocket = async (count: number) => { while (sockets.length < count) await delay(5); return sockets[count - 1]!; };
  const replaced = (by: number) => Object.assign(new Event("close"), { code: 1000, reason: relayReplacedReason(by) });
  try {
    await remote.apply(RELAY, { justClaimed: true });
    const first = await nextSocket(1);
    first.dispatchEvent(new Event("open"));
    first.dispatchEvent(new Event("error"));
    const second = await nextSocket(2);
    second.dispatchEvent(new Event("open"));
    first.dispatchEvent(replaced(second.issuedAt));
    assert.deepEqual(said, []);
    assert.equal(logged.at(-1), `relay: ${RELAY_NEWS.replacedByOwn}`);
    assert.equal(read?.()?.connected, true, "news of the old connection read as the new one going down");

    second.dispatchEvent(replaced(second.issuedAt + 1));
    assert.deepEqual(said, [`${RELAY.hostname}: ${RELAY_NEWS.replacedByOther}`]);
  } finally {
    remote.stop();
    rmSync(home, { recursive: true, force: true });
  }
});

test("the board can say whether the relay connection is up, and an outage keeps the time it started", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "frizz-remote-link-"));
  const sockets: Array<EventTarget> = [];
  t.mock.method(globalThis, "WebSocket", class extends EventTarget {
    constructor() { super(); sockets.push(this); }
    send() {}
    close() {}
  } as unknown as () => WebSocket);
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  let read: (() => RemoteLink | undefined) | undefined;
  const remote = createRemoteController({
    host: { setPublicOrigin: () => {}, setRelayAccess: () => {}, relayListener: async () => 1, describeRemote: (reader) => { read = reader; } },
    port: 9393,
    log: { info: () => {}, warn: () => {}, error: () => {} },
    say: () => {},
    home,
  });
  const nextSocket = async (count: number) => { while (sockets.length < count) await delay(5); return sockets[count - 1]!; };
  try {
    assert.equal(read?.(), undefined);
    await remote.apply(RELAY, { justClaimed: true });
    const first = await nextSocket(1);
    now = 2_000;
    first.dispatchEvent(new Event("open"));
    assert.deepEqual(read?.(), { hostname: RELAY.hostname, connected: true, since: 2_000 });
    now = 3_000;
    first.dispatchEvent(new Event("close"));
    const second = await nextSocket(2);
    now = 4_000;
    second.dispatchEvent(new Event("error"));
    assert.deepEqual(read?.(), { hostname: RELAY.hostname, connected: false, since: 3_000 });
    // The relay gives the name to another key, and the registrar agrees: nothing retries after that.
    refuseClaims = true;
    const third = await nextSocket(3);
    third.dispatchEvent(Object.assign(new Event("close"), { code: 4003 }));
    while (!read?.()?.gaveUp) await delay(5);
    assert.deepEqual(read?.(), { hostname: RELAY.hostname, connected: false, since: 3_000, gaveUp: true });
    await remote.apply(null);
    assert.equal(read?.(), undefined);
  } finally {
    refuseClaims = false;
    remote.stop();
    rmSync(home, { recursive: true, force: true });
  }
});
