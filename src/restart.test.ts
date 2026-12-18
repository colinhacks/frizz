import assert from "node:assert/strict";
import test from "node:test";
import { restartFrizz, type RestartOptions } from "./restart.ts";
import { installService, type ServiceDeps } from "./service.ts";

const SHIM = "/home/a/bin/frizz-dev";

/** A machine whose login service, when installed, runs SHIM, recording what restart does in order. */
async function machine(options: { installed: boolean; refuses?: boolean; unreachable?: boolean }) {
  const did: string[] = [];
  const files = new Map<string, string>();
  let installing = true;
  const service: ServiceDeps = {
    platform: "linux",
    home: "/home/a",
    env: { PATH: "/usr/bin", USER: "a" },
    stateDir: "/home/a/state",
    run: async (file, args) => {
      if (!installing) {
        const start = args.includes("restart");
        if (start) did.push([file, ...args].join(" "));
        if (start ? options.refuses : options.unreachable) throw Object.assign(new Error("failed"), { stderr: "Failed to connect to bus" });
      }
      return { stdout: "", stderr: "" };
    },
    write: (path, content) => { files.set(path, content); },
    exists: (path) => files.has(path),
    read: (path) => files.get(path),
  };
  if (options.installed) await installService([SHIM], service);
  installing = false;
  const restart = (overrides: Partial<RestartOptions<string>> = {}) =>
    restartFrizz<string>({
      here: false,
      foreground: false,
      launches: [SHIM],
      service,
      command: "frizz-dev",
      terminal: true,
      stop: async (next) => { did.push(`stop for ${next}`); },
      find: async () => "board",
      ...overrides,
    });
  return { did, restart };
}

const START = "systemctl --user restart frizz.service";

test("restart stops the board and starts it from the login service, or leaves it to this terminal", async () => {
  const served = await machine({ installed: true });
  assert.deepEqual(await served.restart({ terminal: false }), { by: "service", service: "systemd user unit frizz.service", board: "board" });
  assert.deepEqual(served.did, ["stop for service", START]);

  const here = await machine({ installed: true });
  assert.deepEqual(await here.restart({ here: true }), { by: "terminal" });
  assert.deepEqual(here.did, ["stop for terminal"]);

  const bare = await machine({ installed: false });
  assert.deepEqual(await bare.restart(), { by: "terminal" });
  assert.deepEqual(bare.did, ["stop for terminal"]);
});

test("a restart that would move the board into a shell with no terminal is refused while the board still runs", async () => {
  const agent = await machine({ installed: false });
  await assert.rejects(agent.restart({ terminal: false }));
  // `--port` and `--debug` keep it in this shell as well, without saying the shell is meant to hold it.
  await assert.rejects(agent.restart({ terminal: false, here: true }));
  assert.deepEqual(agent.did, []);
  assert.deepEqual(await agent.restart({ terminal: false, here: true, foreground: true }), { by: "terminal" });
});

test("a login service this shell cannot reach is found out while the board still runs, where nothing else could run it", async () => {
  const agent = await machine({ installed: true, unreachable: true });
  await assert.rejects(agent.restart({ terminal: false }), /Failed to connect to bus/u);
  assert.deepEqual(agent.did, []);
});

test("a service that will not start leaves the board to this terminal, with the reason", async () => {
  const refused = await machine({ installed: true, refuses: true });
  const restarted = await refused.restart({ find: async () => assert.fail("nothing to wait for") });
  assert.deepEqual(refused.did, ["stop for service", START]);
  assert.equal(restarted.by, "terminal");
  assert.match((restarted.by === "terminal" && restarted.warning) || "", /Failed to connect to bus/u);
});

test("a service that starts and never answers leaves the board to this terminal too", async () => {
  const dead = await machine({ installed: true });
  let now = 0;
  const wait = { now: () => now, sleep: async (ms: number) => { now += ms; } };
  const restarted = await dead.restart({ find: async () => undefined, wait });
  assert.deepEqual(dead.did, ["stop for service", START]);
  assert.ok(restarted.by === "terminal" && restarted.warning);
});

test("a stop that fails starts nothing", async () => {
  const stuck = await machine({ installed: true });
  await assert.rejects(stuck.restart({ stop: async () => { throw new Error("did not build"); } }), /did not build/u);
  assert.deepEqual(stuck.did, []);
});
