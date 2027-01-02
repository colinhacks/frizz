// The suite's own completeness guard — scripts/run-tests.mjs and friends. It is the thing that makes
// a green run mean something, so it gets tested at both levels: the reconciliation rules on their
// own, and one real end-to-end run proving a file's own tally and the parent's reporter agree.

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { reconcile } from "./test-guard/reconcile.mjs";
import { pidsWithEnv, trackRunProcesses } from "./test-guard/run-processes.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);

const file = (name, pass, extra = {}) => ({ file: name, pass, fail: 0, capable: true, ...extra });

test("a run whose tallies agree raises nothing", () => {
  const problems = reconcile({
    emitted: [file("a.test.ts", 12), file("b.test.ts", 30)],
    received: [
      ["a.test.ts", 12],
      ["b.test.ts", 30],
    ],
    runnerSaidGreen: true,
  });
  assert.deepEqual(problems, []);
});

test("a file whose verdicts did not all reach the reporter is named, with the shortfall", () => {
  const problems = reconcile({
    emitted: [file("a.test.ts", 12), file("delivery-ledger.test.ts", 70)],
    received: [
      ["a.test.ts", 12],
      ["delivery-ledger.test.ts", 39],
    ],
    runnerSaidGreen: true,
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /delivery-ledger\.test\.ts: ran 70 tests but only 39 reached the reporter — 31 lost/);
});

test("a file that reported results without recording its own tally is caught", () => {
  const problems = reconcile({
    emitted: [file("a.test.ts", 12)],
    received: [
      ["a.test.ts", 12],
      ["b.test.ts", 4],
    ],
    runnerSaidGreen: true,
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /b\.test\.ts: reported results but never recorded its own tally/);
});

test("losing the whole ledger fails the run rather than passing it quietly", () => {
  const problems = reconcile({ emitted: [], received: [["a.test.ts", 12]], runnerSaidGreen: true });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /did not load, so nothing about this run is verified/);
});

test("a child that cannot make its report pipe blocking says so", () => {
  const problems = reconcile({
    emitted: [file("a.test.ts", 12, { capable: false })],
    received: [["a.test.ts", 12]],
    runnerSaidGreen: true,
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /cannot put the report pipe in blocking mode/);
});

test("an already-red run is not also accused of being unverifiable", () => {
  // The runner's own failure is the headline; a second complaint about bookkeeping would bury it.
  const problems = reconcile({ emitted: [], received: [["a.test.ts", 12]], runnerSaidGreen: false });
  assert.deepEqual(problems, ["a.test.ts: reported results but never recorded its own tally"]);
});

test("the same file under two path spellings is one file, not two", () => {
  const problems = reconcile({
    emitted: [file("/private/tmp/a.test.mjs", 3)],
    received: [["/private/tmp/a.test.mjs", 3]],
    runnerSaidGreen: true,
  });
  assert.deepEqual(problems, []);
});

test("a file ended because it would not exit is one failure, not also a miscount", () => {
  // The preload ends it with exit 1 after every test passed, and the parent fails the file for that:
  // one verdict more than the file emitted, which is the verdict wanted.
  const held = ["a server still listening"];
  assert.deepEqual(reconcile({ emitted: [file("leaky.test.ts", 3, { held })], received: [["leaky.test.ts", 4]], runnerSaidGreen: false }), []);
  // The allowance is that one verdict and nothing wider.
  assert.match(reconcile({ emitted: [file("leaky.test.ts", 3, { held })], received: [["leaky.test.ts", 5]], runnerSaidGreen: false })[0], /reporter counted 5 tests but the file only emitted 3/);
  assert.match(reconcile({ emitted: [file("leaky.test.ts", 3, { held })], received: [["leaky.test.ts", 2]], runnerSaidGreen: false })[0], /ran 3 tests but only 2 reached the reporter/);
  assert.match(reconcile({ emitted: [file("fine.test.ts", 3)], received: [["fine.test.ts", 4]], runnerSaidGreen: false })[0], /reporter counted 4 tests but the file only emitted 3/);
});

// The suite ran under `--test-force-exit` until 2026-11-10, which ended every file the moment its
// tests were done and so never showed one that could not end. These two runs are the preload doing
// that job by name instead: a real runner, a real file, a real server left listening.
const guardedRun = (source, extraEnv = {}) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "frizz-test-guard-exit-"));
  try {
    const fixture = path.join(scratch, "fixture.test.mjs");
    fs.writeFileSync(fixture, source.join("\n"));
    const env = { ...process.env, FRIZZ_TEST_EXIT_GRACE_MS: "1500", ...extraEnv };
    delete env.NODE_TEST_CONTEXT;
    delete env.FRIZZ_TEST_LEDGER;
    delete env.FRIZZ_TEST_GUARD_NO_BLOCKING;
    const startedAt = Date.now();
    const result = spawnSync(process.execPath, [path.join(here, "run-tests.mjs"), fixture], { cwd: root, encoding: "utf8", env, timeout: 120_000 });
    return { ...result, ms: Date.now() - startedAt, output: `${result.stdout}\n${result.stderr}` };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
};

const LEAKY = [
  'import test from "node:test";',
  'import { createServer } from "node:http";',
  'test("leaves a server listening and a timer armed", async () => {',
  "  const server = createServer(() => {});",
  '  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));',
  "  setInterval(function leftRunning() {}, 1000);",
  "});",
];

test("a file still running after its tests is failed, and told what holds it open", () => {
  const run = guardedRun(LEAKY);
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /fixture\.test\.mjs did not exit\. Its tests finished [12]s ago and its process is still running, held open by:/);
  assert.match(run.output, /a server still listening: \{"address":"127\.0\.0\.1"/);
  assert.match(run.output, /1 timer still armed/);
  assert.match(run.output, /FRIZZ_TEST_EXIT_TRACE=1 nub run test /);
  assert.match(run.output, /✖ 1 test file did not exit after the tests in it finished:/, "and the run says so again at its end");
  assert.doesNotMatch(run.output, /INCOMPLETE TEST RUN/, "the file's one failure is not also reported as lost results");
  assert.match(run.output, /ℹ pass 1\b/, "its own test still counts as passed");
});

test("asked for a trace, it names the line that armed the timer", () => {
  const run = guardedRun(LEAKY, { FRIZZ_TEST_EXIT_TRACE: "1" });
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /Timeout \(1000ms, repeating\) created at .*fixture\.test\.mjs:6/);
  // The server's handle is made inside node, after a lookup, with none of the file's frames on the
  // stack. It is still named, by its address.
  assert.match(run.output, /a server still listening: \{"address":"127\.0\.0\.1"/);
});

test("a file that cleans up in a slow `after` hook is not mistaken for one that will not exit", () => {
  // The hook outlasts the grace. The grace runs from the file's last `after` hook, not from the end
  // of its tests, so the file ends by itself and nothing is said.
  const run = guardedRun([
    'import test, { after } from "node:test";',
    'import { createServer } from "node:http";',
    "let server;",
    'test("opens a server", async () => {',
    "  server = createServer(() => {});",
    '  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));',
    "  setTimeout(() => {}, 60_000).unref();",
    "});",
    "after(async () => {",
    "  await new Promise((resolve) => setTimeout(resolve, 2500));",
    "  await new Promise((resolve) => server.close(resolve));",
    "});",
  ]);
  assert.equal(run.status, 0, run.output);
  assert.doesNotMatch(run.output, /did not exit/);
  assert.ok(run.ms < 30_000, `it ended by itself: ${run.ms}ms`);
});

test("an `after` hook that never returns is ended too, and named as that", () => {
  const run = guardedRun(
    ['import test, { after } from "node:test";', 'test("passes", () => {});', "after(() => new Promise(() => { setInterval(() => {}, 1000); }));"],
    { FRIZZ_TEST_HOOK_GRACE_MS: "2000" },
  );
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /fixture\.test\.mjs did not finish\. Its tests ended 2s ago and its `after` hooks have still not all returned\./);
});

test("a file that starts more tests after its hooks have run is left to finish them", () => {
  // Node runs a file's `after` hooks as soon as nothing is running, and a top-level await between two
  // tests is such a moment. The second test here outlasts the grace twice over, with a timer held
  // through it, and the file must not be ended under it.
  const run = guardedRun([
    'import test, { after } from "node:test";',
    "after(() => {});",
    'test("first", () => {});',
    "await new Promise((resolve) => setTimeout(resolve, 300));",
    'test("second, long after the hooks ran", async () => { await new Promise((resolve) => setTimeout(resolve, 3500)); });',
  ]);
  assert.equal(run.status, 0, run.output);
  assert.doesNotMatch(run.output, /did not exit|did not finish/);
  assert.match(run.output, /ℹ pass 2\b/);
});

// Tests make throwaway folders in the temp folder and most never remove them; the code they boot
// leaves sockets and logs there too. The runner gives each run a temp folder of its own and removes
// it at the end, so none of that outlives the run, finished or stopped part way.
const TEMP_LITTERING = [
  'import test from "node:test";',
  'import fs from "node:fs";',
  'import os from "node:os";',
  'import path from "node:path";',
  'test("leaves a folder and a file in the temp folder", () => {',
  '  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "frizz-litter-"));',
  '  fs.writeFileSync(path.join(os.tmpdir(), "frizz-litter.sock"), "");',
  "  fs.writeFileSync(process.env.FIXTURE_SAW, dir);",
  "});",
];

test("whatever a run's files leave in the temp folder is gone when the run ends", () => {
  const saw = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "frizz-test-guard-saw-")), "dir");
  try {
    const run = guardedRun(TEMP_LITTERING, { FIXTURE_SAW: saw });
    assert.equal(run.status, 0, run.output);
    const dir = fs.readFileSync(saw, "utf8");
    const runTmp = path.dirname(dir);
    assert.match(path.basename(runTmp), /^frizz-tmp-/, `the file saw the run's own temp folder, not the machine's: ${dir}`);
    assert.equal(fs.existsSync(runTmp), false, `${runTmp} was removed with everything in it`);
  } finally {
    fs.rmSync(path.dirname(saw), { recursive: true, force: true });
  }
});

test("a run whose temp folder sits inside a project is refused, and told which file makes it one", () => {
  // Real path, because the runner prints the folder it was handed and macOS spells /tmp two ways.
  const outer = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "frizz-test-guard-claimed-")));
  const within = { FRIZZ_TEST_RUN_TMP: outer, TMPDIR: outer, TMP: outer, TEMP: outer };
  const passes = ['import test from "node:test";', 'test("plain", () => {});'];
  const strays = {
    [path.join(".frizz", ".id")]: "11111111-1111-4111-8111-111111111111\n",
    "package.json": "{}\n",
  };
  try {
    assert.equal(guardedRun(passes, within).status, 0, "the same folder with no project in it runs");
    for (const [stray, body] of Object.entries(strays)) {
      const at = path.join(outer, stray);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, body);
      const run = guardedRun(passes, within);
      assert.equal(run.status, 1, run.output);
      assert.ok(run.stderr.includes(`${at} makes ${outer} a project`), run.output);
      assert.doesNotMatch(run.stdout, /ℹ tests/, "nothing ran");
      fs.rmSync(path.join(outer, stray.split(path.sep)[0]), { recursive: true });
      assert.deepEqual(fs.readdirSync(outer), [], "the refused run left nothing behind");
    }
  } finally {
    fs.rmSync(outer, { recursive: true, force: true });
  }
});

// A detached helper, in a process group of its own, as monitor.test.ts and tailer.test.ts start. It
// must be stopped while its files are still there, so it says, when told to stop, whether they were.
// With FIXTURE_STUBBORN it ignores SIGTERM, and only SIGKILL ends it.
const HELPER = [
  'const fs = require("node:fs");',
  'process.on("SIGTERM", () => {',
  '  fs.writeFileSync(`${process.env.FIXTURE_HELPER}.stopped`, fs.existsSync(process.env.FIXTURE_DIR) ? "its folder was there" : "its folder was gone");',
  "  if (!process.env.FIXTURE_STUBBORN) process.exit(0);",
  "});",
  "fs.writeFileSync(process.env.FIXTURE_HELPER, String(process.pid));",
  "setInterval(() => {}, 1000);",
];
// Starts the helper and exits at once, as a shell running `helper &` does: the helper is re-parented
// before anything could have seen the two together.
const LAUNCHER = [
  'const { spawn } = require("node:child_process");',
  'spawn(process.execPath, [process.env.FIXTURE_HELPER_SCRIPT], { detached: true, stdio: "ignore" }).unref();',
];
const STARTS_A_HELPER = [
  'import test from "node:test";',
  'import { spawn, spawnSync } from "node:child_process";',
  'import fs from "node:fs";',
  'import os from "node:os";',
  'import path from "node:path";',
  'test("starts a detached helper", async () => {',
  '  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "frizz-helper-"));',
  '  if (process.env.FIXTURE_LAUNCH === "launcher") {',
  '    spawnSync(process.execPath, [process.env.FIXTURE_LAUNCHER], { env: { ...process.env, FIXTURE_DIR: dir }, stdio: "ignore" });',
  "  } else {",
  "    // Started by the file itself, with an environment that leaves TMPDIR out.",
  "    const env = { FIXTURE_DIR: dir, FIXTURE_HELPER: process.env.FIXTURE_HELPER };",
  '    spawn(process.execPath, [process.env.FIXTURE_HELPER_SCRIPT], { env, detached: true, stdio: "ignore" }).unref();',
  "  }",
  "  while (!fs.existsSync(process.env.FIXTURE_HELPER)) await new Promise((resolve) => setTimeout(resolve, 20));",
  '  fs.writeFileSync(process.env.FIXTURE_SAW + ".tmp", dir);',
  '  fs.renameSync(process.env.FIXTURE_SAW + ".tmp", process.env.FIXTURE_SAW);',
  "  if (process.env.FIXTURE_HANG) await new Promise((resolve) => setTimeout(resolve, 60_000));",
  "});",
];

/** Running, as `ps` sees it: a pid that is gone or a zombie has stopped. */
const running = (pid) => {
  try {
    const stat = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return stat !== "" && !stat.startsWith("Z");
  } catch {
    return false;
  }
};

// Ctrl-C signals the whole foreground group, so the test file is gone by the time the runner hears
// it; a command timeout may signal the runner alone, with the file still running. A helper whose
// launcher has already exited is found by the run's TMPDIR, which it inherited; one started without
// TMPDIR is found by having been seen in the run's process tree. Not on Windows, where a signal ends
// a process outright and no handler runs, and where nothing tracks the run's processes.
const HELPER_CASES = [
  { name: "a run that finishes stops a helper whose launcher exited at once, before it removes the helper's files", launch: "launcher" },
  { name: "a run stopped by Ctrl-C to its process group stops a helper whose launcher exited at once, before it removes the helper's files", launch: "launcher", stop: "group" },
  { name: "a run stopped by a signal to the runner alone stops a helper started without TMPDIR, before it removes the helper's files", launch: "direct", stop: "runner" },
];
/** Starts a guarded run of STARTS_A_HELPER, and waits until its helper is running. */
// A file that runs a nested guarded run, as this one does, of the file FIXTURE_INNER names.
const NESTS_A_RUN = [
  'import test from "node:test";',
  'import { spawnSync } from "node:child_process";',
  'import fs from "node:fs";',
  'import os from "node:os";',
  'test("runs a nested run", () => {',
  "  fs.writeFileSync(process.env.FIXTURE_OUTER_SAW, os.tmpdir());",
  "  const env = { ...process.env };",
  "  delete env.NODE_TEST_CONTEXT;",
  "  delete env.FRIZZ_TEST_LEDGER;",
  '  spawnSync(process.execPath, [process.env.FIXTURE_RUN_TESTS, process.env.FIXTURE_INNER], { env, stdio: "ignore" });',
  "});",
];

/**
 * Starts a guarded run of STARTS_A_HELPER, and waits until its helper is running. `nested` puts that
 * run inside another one, as this file's own guarded runs are inside the suite's.
 */
async function startHelperRun(scratch, { launch, hang = false, stubborn = false, nested = false }) {
  const saw = path.join(scratch, "dir");
  const outerSaw = path.join(scratch, "outer");
  const helperFile = path.join(scratch, "helper");
  const fixture = path.join(scratch, "fixture.test.mjs");
  fs.writeFileSync(fixture, STARTS_A_HELPER.join("\n"));
  fs.writeFileSync(path.join(scratch, "outer.test.mjs"), NESTS_A_RUN.join("\n"));
  fs.writeFileSync(path.join(scratch, "helper.cjs"), HELPER.join("\n"));
  fs.writeFileSync(path.join(scratch, "launcher.cjs"), LAUNCHER.join("\n"));
  const env = {
    ...process.env,
    // Keep every child run under the folder this test owns. Never recursively remove a path
    // read from a fixture: an empty readiness file passed through dirname names the checkout.
    TMPDIR: scratch,
    FRIZZ_TEST_RUN_TMP: scratch,
    FIXTURE_SAW: saw,
    FIXTURE_HELPER: helperFile,
    FIXTURE_HELPER_SCRIPT: path.join(scratch, "helper.cjs"),
    FIXTURE_LAUNCHER: path.join(scratch, "launcher.cjs"),
    FIXTURE_LAUNCH: launch,
    FIXTURE_OUTER_SAW: outerSaw,
    FIXTURE_RUN_TESTS: path.join(here, "run-tests.mjs"),
    FIXTURE_INNER: fixture,
    ...(hang ? { FIXTURE_HANG: "1" } : {}),
    ...(stubborn ? { FIXTURE_STUBBORN: "1" } : {}),
  };
  delete env.NODE_TEST_CONTEXT;
  delete env.FRIZZ_TEST_LEDGER;
  delete env.FRIZZ_TEST_GUARD_NO_BLOCKING;
  // Detached, so the run has a process group of its own to signal, as a terminal's would be.
  const first = nested ? path.join(scratch, "outer.test.mjs") : fixture;
  const child = spawn(process.execPath, [path.join(here, "run-tests.mjs"), first], { cwd: root, env, stdio: "ignore", detached: true });
  const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal, at: Date.now() })));
  const deadline = Date.now() + 60_000;
  while (!fs.existsSync(saw) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(fs.existsSync(saw), "the fixture started its helper and made its folder");
  return {
    child,
    exited,
    runTmp: path.dirname(fs.readFileSync(saw, "utf8")),
    outerTmp: nested ? fs.readFileSync(outerSaw, "utf8") : null,
    helper: Number(fs.readFileSync(helperFile, "utf8")),
    stopped: () => (fs.existsSync(`${helperFile}.stopped`) ? fs.readFileSync(`${helperFile}.stopped`, "utf8") : "it was never told to stop"),
  };
}

for (const { name, launch, stop } of HELPER_CASES) {
  test(name, { skip: process.platform === "win32" }, async () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "frizz-test-guard-helper-"));
    let helper = 0;
    try {
      const run = await startHelperRun(scratch, { launch, hang: Boolean(stop) });
      helper = run.helper;
      if (stop) process.kill(stop === "runner" ? run.child.pid : -run.child.pid, "SIGINT");
      const { code } = await run.exited;
      assert.equal(code, stop ? 130 : 0, stop ? "the run exits as Ctrl-C would have ended it" : "the run passes");
      assert.equal(running(helper), false, "the helper was stopped before the run ended");
      assert.equal(run.stopped(), "its folder was there");
      assert.equal(fs.existsSync(run.runTmp), false, `${run.runTmp} was removed`);
    } finally {
      if (helper && running(helper)) process.kill(helper, "SIGKILL");
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });
}

// Every wait in cleanup has an end. A helper that ignores SIGTERM is killed after the grace.
test("a helper that ignores SIGTERM is killed after the grace, and the run still ends", { skip: process.platform === "win32" }, async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "frizz-test-guard-stubborn-"));
  let helper = 0;
  try {
    const run = await startHelperRun(scratch, { launch: "launcher", stubborn: true });
    helper = run.helper;
    const { code } = await run.exited;
    assert.equal(code, 0, "the run passes");
    assert.equal(run.stopped(), "its folder was there", "it was asked first");
    assert.equal(running(helper), false, "then killed");
    assert.equal(fs.existsSync(run.runTmp), false, `${run.runTmp} was removed`);
  } finally {
    if (helper && running(helper)) process.kill(helper, "SIGKILL");
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

// A nested run gets the same Ctrl-C as the run around it. The outer run's cleanup reaches the nested
// runner as one of its own processes and can kill it before the nested run has removed its folder,
// while it still waits on a helper that ignores SIGTERM. Both folders must go all the same.
test("one Ctrl-C to a run with a nested run inside it removes both runs' folders", { skip: process.platform === "win32" }, async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "frizz-test-guard-nested-"));
  let helper = 0;
  try {
    const run = await startHelperRun(scratch, { launch: "launcher", hang: true, stubborn: true, nested: true });
    helper = run.helper;
    assert.equal(path.dirname(run.outerTmp), scratch);
    assert.equal(path.dirname(run.runTmp), run.outerTmp, "the nested run has a folder of its own inside the outer run");
    process.kill(-run.child.pid, "SIGINT");
    const { code, signal } = await run.exited;
    assert.deepEqual({ code, signal }, { code: 130, signal: null }, "the outer run exits as Ctrl-C ends it");
    assert.equal(running(helper), false, "the nested run's helper was stopped");
    assert.equal(fs.existsSync(run.outerTmp), false, `the outer run's folder ${run.outerTmp} was removed`);
    assert.equal(fs.existsSync(run.runTmp), false, `the nested run's folder ${run.runTmp} was removed`);
  } finally {
    if (helper && running(helper)) process.kill(helper, "SIGKILL");
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

// One Ctrl-C reaches a run twice when a launcher in the same process group passes signals on to its
// child, as nub does, and as an outer run does for a nested one: once from the terminal, once from
// the launcher a moment later. The run still cleans up.
const FORWARDER = [
  'const { spawn } = require("node:child_process");',
  'const fs = require("node:fs");',
  'const child = spawn(process.execPath, process.argv.slice(2), { stdio: "ignore" });',
  'process.on("SIGINT", () => child.kill("SIGINT"));',
  'child.on("exit", (code, signal) => fs.writeFileSync(process.env.FIXTURE_EXIT, JSON.stringify({ code, signal })));',
];
const WAITS = [
  'import test from "node:test";',
  'import fs from "node:fs";',
  'import os from "node:os";',
  'test("waits", async () => {',
  '  fs.writeFileSync(process.env.FIXTURE_SAW + ".tmp", os.tmpdir());',
  '  fs.renameSync(process.env.FIXTURE_SAW + ".tmp", process.env.FIXTURE_SAW);',
  "  await new Promise((resolve) => setTimeout(resolve, 60_000));",
  "});",
];

test("one Ctrl-C that reaches the run twice, through a launcher in its group, still cleans up", { skip: process.platform === "win32" }, async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "frizz-test-guard-forwarded-"));
  const saw = path.join(scratch, "saw");
  const exitFile = path.join(scratch, "exit");
  try {
    fs.writeFileSync(path.join(scratch, "forwarder.cjs"), FORWARDER.join("\n"));
    fs.writeFileSync(path.join(scratch, "fixture.test.mjs"), WAITS.join("\n"));
    const env = { ...process.env, TMPDIR: scratch, FRIZZ_TEST_RUN_TMP: scratch, FIXTURE_SAW: saw, FIXTURE_EXIT: exitFile };
    delete env.NODE_TEST_CONTEXT;
    delete env.FRIZZ_TEST_LEDGER;
    delete env.FRIZZ_TEST_GUARD_NO_BLOCKING;
    const launcher = spawn(process.execPath, [path.join(scratch, "forwarder.cjs"), path.join(here, "run-tests.mjs"), path.join(scratch, "fixture.test.mjs")], {
      cwd: root,
      env,
      stdio: "ignore",
      detached: true,
    });
    const exited = new Promise((resolve) => launcher.on("exit", resolve));
    const deadline = Date.now() + 60_000;
    while (!fs.existsSync(saw) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    const runTmp = fs.readFileSync(saw, "utf8");
    assert.equal(path.dirname(runTmp), scratch);

    process.kill(-launcher.pid, "SIGINT");
    await exited;
    assert.deepEqual(JSON.parse(fs.readFileSync(exitFile, "utf8")), { code: 130, signal: null }, "the run exits as one Ctrl-C ends it, not forced out");
    assert.equal(fs.existsSync(runTmp), false, `${runTmp} was removed`);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

// Every signal after the first is ignored, whether it is a copy of the same press or a new one, at
// whatever delay: cleanup has a deadline of its own, and giving way to a repeat would leave the folder.
test("signals that repeat while cleanup runs, at once or later, do not stop it", { skip: process.platform === "win32" }, async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "frizz-test-guard-repeat-"));
  let helper = 0;
  try {
    const run = await startHelperRun(scratch, { launch: "launcher", hang: true, stubborn: true });
    helper = run.helper;
    const runTmp = run.runTmp;
    process.kill(-run.child.pid, "SIGINT");
    process.kill(run.child.pid, "SIGINT");
    // Cleanup is now waiting out the SIGTERM grace on a helper that will not go.
    const deadline = Date.now() + 10_000;
    while (run.stopped() === "it was never told to stop" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(run.stopped(), "its folder was there", "cleanup had started on the helper");
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    process.kill(run.child.pid, "SIGINT");
    process.kill(run.child.pid, "SIGTERM");
    const { code, signal } = await run.exited;
    assert.deepEqual({ code, signal }, { code: 130, signal: null }, "it exits as the first signal, a SIGINT, would have");
    assert.equal(running(helper), false, "the helper was killed after its grace");
    assert.equal(fs.existsSync(runTmp), false, `${runTmp} was removed`);
  } finally {
    if (helper && running(helper)) process.kill(helper, "SIGKILL");
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test("a process is the run's by its environment, not by an argument that spells the same thing", { skip: process.platform === "win32" }, async () => {
  // Non-ASCII on purpose: where /tmp cannot be written, the run's folder is under os.tmpdir(), which
  // can be any path, and it must still be recognized. The second process only names the same
  // TMPDIR as an argument, as a log filter could, and must not be taken for the run's.
  const value = path.join(os.tmpdir(), `frizz-env-café-${process.pid}`);
  const idle = ["-e", "setInterval(() => {}, 1000)"];
  const viaEnv = spawn(process.execPath, idle, { env: { ...process.env, TMPDIR: value }, stdio: "ignore" });
  // `ps` escapes non-ASCII bytes under LC_ALL=C, so readiness is read off an ASCII token of its own.
  const ready = `frizz-env-ready-${process.pid}`;
  const viaArg = spawn(process.execPath, [...idle, `TMPDIR=${value}`, ready], { stdio: "ignore" });
  try {
    const shows = (pid, text) => {
      try {
        return execFileSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" }).includes(text);
      } catch {
        return false;
      }
    };
    const deadline = Date.now() + 10_000;
    let pids = [];
    while (Date.now() < deadline) {
      pids = pidsWithEnv("TMPDIR", value);
      if (pids.includes(viaEnv.pid) && shows(viaArg.pid, ready)) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(pids.includes(viaEnv.pid), "the process whose environment holds it is found");
    assert.ok(shows(viaArg.pid, ready), "the other one is running with the argument");
    assert.ok(!pidsWithEnv("TMPDIR", value).includes(viaArg.pid), "an argument is not an environment");
    // A nested run's processes carry a folder inside the outer run's, and count as its too.
    const parent = path.dirname(value);
    assert.ok(pidsWithEnv("TMPDIR", parent, { orBelow: true }).includes(viaEnv.pid), "a folder below the value counts with orBelow");
    assert.ok(!pidsWithEnv("TMPDIR", parent).includes(viaEnv.pid), "and only with it");
    assert.ok(!pidsWithEnv("TMPDIR", value.slice(0, -2), { orBelow: true }).includes(viaEnv.pid), "a value that merely starts the same does not");
    // Where /tmp cannot be written, the run's folder is under os.tmpdir(), which can hold a space.
    const spaced = path.join(os.tmpdir(), `frizz env space ${process.pid}`);
    const viaSpaced = spawn(process.execPath, idle, { env: { ...process.env, TMPDIR: path.join(spaced, "nested run") }, stdio: "ignore" });
    try {
      let found = false;
      const until = Date.now() + 10_000;
      while (!found && Date.now() < until) {
        found = pidsWithEnv("TMPDIR", path.join(spaced, "nested run")).includes(viaSpaced.pid);
        if (!found) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.ok(found, "a value with spaces in it is found exactly");
      assert.ok(pidsWithEnv("TMPDIR", spaced, { orBelow: true }).includes(viaSpaced.pid), "and below one with spaces in it");
      assert.ok(!pidsWithEnv("TMPDIR", spaced).includes(viaSpaced.pid), "but a folder below is still not an exact match");
    } finally {
      viaSpaced.kill("SIGKILL");
    }
  } finally {
    viaEnv.kill("SIGKILL");
    viaArg.kill("SIGKILL");
  }
});

test("a process older than the run is never stopped, even carrying the run's TMPDIR", { skip: process.platform === "win32" }, async () => {
  // The run's TMPDIR in an environment is the strongest claim either source can make, so an older
  // process holding it stands in for anything misread as the run's (the Frizz server, an agent).
  const marker = fs.mkdtempSync(path.join(os.tmpdir(), "frizz-test-guard-older-"));
  const idle = "setInterval(() => {}, 1000)";
  const older = spawn(process.execPath, ["-e", idle], { env: { ...process.env, TMPDIR: marker }, stdio: "ignore" });
  try {
    // `lstart` counts whole seconds, so the run must start in a later one.
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    const run = [
      `import { spawn } from "node:child_process";`,
      `import { trackRunProcesses } from ${JSON.stringify(pathToFileURL(path.join(here, "test-guard", "run-processes.mjs")).href)};`,
      `const own = spawn(process.execPath, ["-e", ${JSON.stringify(idle)}], { detached: true, stdio: "ignore" });`,
      `own.unref();`,
      `await new Promise((resolve) => setTimeout(resolve, 300));`,
      `const ended = await trackRunProcesses(process.pid, { marker: process.env.TMPDIR }).endAll({ deadline: Date.now() + 8000 });`,
      `console.log(JSON.stringify({ ended, own: own.pid }));`,
    ].join("\n");
    const env = { ...process.env, TMPDIR: marker };
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", run], { encoding: "utf8", env, timeout: 30_000 });
    assert.equal(result.status, 0, result.stderr);
    const { ended, own } = JSON.parse(result.stdout);
    assert.equal(ended, 1, "the run's own helper was stopped");
    assert.equal(running(own), false);
    assert.equal(running(older.pid), true, "the older process was left alone");
  } finally {
    older.kill("SIGKILL");
    fs.rmSync(marker, { recursive: true, force: true });
  }
});

test("stopping keeps to its deadline, and still kills what ignored SIGTERM", { skip: process.platform === "win32" }, async () => {
  // A child of this file that ignores SIGTERM. Without a deadline, endAll() would wait out the
  // five-second grace before the SIGKILL.
  const stubborn = spawn(process.execPath, ["-e", 'process.on("SIGTERM", () => {}); process.send("ready"); setInterval(() => {}, 1000)'], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  try {
    await new Promise((resolve) => stubborn.once("message", resolve));
    const tracker = trackRunProcesses(process.pid);
    tracker.record();
    const started = Date.now();
    await tracker.endAll({ deadline: started + 800 });
    const took = Date.now() - started;
    assert.ok(took < 2_500, `it stopped waiting at the deadline: ${took}ms`);
    const deadline = Date.now() + 5_000;
    while (running(stubborn.pid) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(running(stubborn.pid), false, "and the SIGKILL still went out");
  } finally {
    stubborn.kill("SIGKILL");
  }
});

test("a runner that never starts still removes the run's folders", () => {
  // No nub on PATH: the spawn fails, and the folders made before it must go all the same.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "frizz-test-guard-nostart-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "frizz-test-guard-nobin-"));
  try {
    const env = { ...process.env, PATH: bin, TMPDIR: tmp, TMP: tmp, TEMP: tmp };
    delete env.NODE_TEST_CONTEXT;
    delete env.FRIZZ_TEST_LEDGER;
    const result = spawnSync(process.execPath, [path.join(here, "run-tests.mjs"), path.join(here, "test-guard.test.mjs")], { cwd: root, encoding: "utf8", env, timeout: 60_000 });
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stderr, /test runner failed to start: spawn nub ENOENT/);
    assert.deepEqual(fs.readdirSync(tmp), [], "the run's scratch folder was removed");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test("end to end, a real run's own tally matches what the parent received", () => {
  // The unit tests above pin the rules; this pins the two INSTRUMENTS that feed them — the preload's
  // count of verdicts a child emits, and the reporter's count of what arrived. A test name holding
  // the literal event type is in there on purpose: the preload matches the serializer's
  // length-prefixed form, so the name must not inflate the count.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "frizz-test-guard-selftest-"));
  try {
    const fixture = path.join(scratch, "fixture.test.mjs");
    fs.writeFileSync(
      fixture,
      [
        'import test from "node:test";',
        'test("plain", () => {});',
        'test("a name that says test:pass in it", () => {});',
        'test("with a subtest", async (t) => { await t.test("nested", () => {}); });',
      ].join("\n"),
    );

    // NODE_TEST_CONTEXT and FRIZZ_TEST_LEDGER are set on us because we are ourselves a test-runner
    // child; leaving them set would make the inner runner think it too was a child and emit
    // serialized frames instead of the spec output this asserts on.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    delete env.FRIZZ_TEST_LEDGER;
    delete env.FRIZZ_TEST_GUARD_NO_BLOCKING;

    const result = spawnSync(process.execPath, [path.join(here, "run-tests.mjs"), fixture], {
      cwd: root,
      encoding: "utf8",
      env,
    });

    assert.equal(result.status, 0, `guarded run should pass:\n${result.stdout}\n${result.stderr}`);
    assert.doesNotMatch(result.stderr, /INCOMPLETE TEST RUN/);
    // 3 top-level + 1 nested, all of which must reach the parent.
    assert.match(result.stdout, /ℹ tests 4\b/);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
