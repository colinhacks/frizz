import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { takeThreadPoolReload, threadPoolReloadEnv, watchThreadPool, type ThreadPoolWatchOptions } from "./thread-pool.ts";

const EVERY = 5_000;

function watched(t: { after(fn: () => void): void }, options: Partial<ThreadPoolWatchOptions> = {}) {
  mock.timers.enable({ apis: ["setInterval"] });
  t.after(() => mock.timers.reset());
  let up = 0;
  let answer: (() => void) | undefined;
  const reloads: string[] = [];
  const warnings: string[] = [];
  const watch = watchThreadPool({
    everyMs: EVERY,
    uptimeMs: () => up,
    probe: (answered) => { answer = answered; },
    reload: async (reason) => { reloads.push(reason); return false; },
    warn: (message) => { warnings.push(message); },
    reloaded: false,
    ...options,
  });
  t.after(() => watch.stop());
  return {
    reloads, warnings,
    answer: () => answer!(),
    async pass(ms: number) {
      for (let left = ms; left > 0; left -= EVERY) {
        up += EVERY;
        mock.timers.tick(EVERY);
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    },
  };
}

test("a pool that answers late is left alone, and one that never does reloads the launcher", async (t) => {
  const pool = watched(t);
  await pool.pass(60_000 - EVERY);
  pool.answer();
  await pool.pass(3 * EVERY);
  assert.deepEqual(pool.reloads, [], "two missed ticks are a busy pool, not a frozen one");
  await pool.pass(EVERY);
  assert.equal(pool.reloads.length, 1);
  await pool.pass(EVERY);
  assert.equal(pool.reloads.length, 2, "a reload that was turned down is asked for again");
  pool.answer();
  await pool.pass(3 * EVERY);
  assert.equal(pool.reloads.length, 2, "a pool that came back needs no reload");
});

test("a launcher is not reloaded in its first minute, nor within ten of a reload that did not help", async (t) => {
  const fresh = watched(t);
  await fresh.pass(55_000);
  assert.deepEqual(fresh.reloads, []);
  assert.equal(fresh.warnings.length, 1, "the freeze is logged once, before anything is done about it");
  await fresh.pass(EVERY);
  assert.equal(fresh.reloads.length, 1);
  mock.timers.reset();

  const again = watched(t, { reloaded: true });
  await again.pass(595_000);
  assert.deepEqual(again.reloads, []);
  await again.pass(EVERY);
  assert.equal(again.reloads.length, 1);
});

test("the mark a frozen launcher leaves for its successor is read once", () => {
  const env: NodeJS.ProcessEnv = { ...threadPoolReloadEnv };
  assert.equal(takeThreadPoolReload(env), true);
  assert.deepEqual(env, {});
  assert.equal(takeThreadPoolReload(env), false);
});

/** A process with every pool thread stuck opening a pipe nobody writes to, running `body` once they all are. */
async function withFrozenPool(body: string): Promise<{ code: number | null; signal: NodeJS.Signals | null; output: string }> {
  const dir = mkdtempSync(join(tmpdir(), "frizz-frozen-pool-"));
  try {
    const pipe = join(dir, "pipe");
    execFileSync("mkfifo", [pipe]);
    const entry = join(dir, "frozen.mjs");
    writeFileSync(entry, `
      import { open } from "node:fs";
      import { exitLauncher, watchThreadPool } from ${JSON.stringify(new URL("./thread-pool.ts", import.meta.url).href)};
      if (process.env.SUCCESSOR) { open(${JSON.stringify(entry)}, "r", () => { console.log("successor " + process.pid); process.exit(0); }); }
      else {
        for (let i = 0; i < 2; i++) open(${JSON.stringify(pipe)}, "r", () => {});
        ${body}
      }
    `);
    const child = spawn(process.execPath, [entry], { env: { ...process.env, UV_THREADPOOL_SIZE: "2" }, stdio: ["ignore", "pipe", "inherit"] });
    let output = `spawned ${child.pid}\n`;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
    const limit = setTimeout(() => child.kill("SIGKILL"), 20_000);
    const ended = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
      child.once("close", (code, signal) => resolve({ code, signal })));
    clearTimeout(limit);
    return { ...ended, output };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const posix = { skip: process.platform === "win32" ? "no execve and no mkfifo" : false, timeout: 30_000 };

test("a launcher whose pool is really frozen still stops, with its own exit code and its exit hooks run", posix, async () => {
  const { code, signal, output } = await withFrozenPool(`
    process.on("exit", (code) => console.log("exit hook " + code));
    exitLauncher(7);
  `);
  assert.deepEqual({ code, signal }, { code: 7, signal: null });
  assert.match(output, /^exit hook 7$/m);
});

test("a really frozen pool is noticed, and the process that replaces it has one that answers", posix, async () => {
  const { code, output } = await withFrozenPool(`
    watchThreadPool({
      everyMs: 50, uptimeMs: () => Date.now() * 1000, reloaded: false, warn: () => {},
      reload: async () => process.execve(process.execPath, [process.execPath, ${"process.argv[1]"}], { ...process.env, SUCCESSOR: "1" }),
    });
    setInterval(() => {}, 1000);
  `);
  assert.equal(code, 0);
  assert.equal(/^successor (\d+)$/m.exec(output)?.[1], /^spawned (\d+)$/m.exec(output)?.[1], "the replacement has another pid");
});
