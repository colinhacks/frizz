#!/usr/bin/env node
// The project test suite — `nub run test`. Runs node's test runner exactly as before, then proves
// the run was COMPLETE before it lets the run be green.
//
// The problem it exists for: a per-file child that calls process.exit() discards whatever is still
// queued on the async pipe carrying its verdicts to the parent. The parent counts only what arrived
// and still prints `fail 0` / `cancelled 0` and exits 0. Measured 2026-08-16, when the suite ran
// under `--test-force-exit` and every child exited that way: one run in four dropped the last 31 of
// delivery-ledger.test.ts's 70 tests, with nothing on screen to say so. Upstream: nodejs/node#64833.
//
// THE FLAG IS NO LONGER PASSED (2026-11-10). It was here for one file,
// packages/server/src/backend/claude-agent-broker.test.ts, which "leaks a handle and hangs forever
// without it". That leak was a product bug (a six-hour idle timer re-armed after shutdown, fixed in
// b89f6146c on 2026-10-01), and for the six weeks after the fix the flag did only harm: it hid a file
// that never exits, and it ended each child before the errors its tests left behind could be raised.
// scripts/test-guard/preload.mjs now does the flag's one useful job without the rest: a file that is
// still running ten seconds after its last `after` hook is failed, with a list of what holds it open.
//
// The reconciliation stays. A child still exits early when a test calls process.exit(), and when the
// preload ends a file that will not end by itself, so the preload still stops the truncation at its
// source and this script still compares what each child EMITTED with what the parent RECEIVED. Any
// shortfall is a hard failure with the offending files named.
//
//   nub run test                       the whole suite
//   nub run test packages/x/y.test.ts  just these files, same guard

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { discoverProjectRoot, projectIdPath, projectMarkerIn } from "../packages/server/src/project-root.ts";
import { reconcile } from "./test-guard/reconcile.mjs";
import { trackRunProcesses } from "./test-guard/run-processes.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);

const GLOBS = [
  "board/*.test.mjs",
  "scripts/**/*.test.mjs",
  "src/**/*.test.ts",
  "packages/shared/src/**/*.test.ts",
  "packages/rpc/src/**/*.test.ts",
  "packages/server/src/**/*.test.ts",
  "packages/registrar/src/**/*.test.ts",
  "packages/relay/src/**/*.test.ts",
  "packages/web/src/**/*.test.ts",
];

const forwarded = process.argv.slice(2);
const usingDefaults = !forwarded.some((arg) => !arg.startsWith("-"));
const targets = usingDefaults ? [...forwarded, ...GLOBS] : forwarded;

// node's runner ignores a glob that matches nothing and still exits 0, so a renamed directory would
// quietly drop a whole tree from a green run — the same "green does not prove it ran" defect this
// script exists for, arriving by a different route. Every configured glob must match something.
if (usingDefaults) {
  const empty = GLOBS.filter((glob) => fs.globSync(glob, { cwd: root }).length === 0);
  if (empty.length > 0) {
    console.error("✖ these test globs in scripts/run-tests.mjs match no files, so a whole tree would go unrun:");
    for (const glob of empty) console.error(`  ${glob}`);
    process.exit(1);
  }
}

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "frizz-test-guard-"));
// The run's own temp folder, handed to every process it starts as TMPDIR and removed when it ends.
// Tests make their throwaway folders under os.tmpdir() and most never remove them, and the code they
// boot leaves its sockets and logs there too: about 1,550 entries and 260 MB a run on macOS
// (measured 2026-12-07), so a checkout whose agents run the suite all day collected ~129,000 of
// them (24 GB) in three days. One folder per run catches all of it, whoever made it, at once.
// It goes in /tmp, whatever TMPDIR says. A socket path is capped at 104 bytes on macOS and 108 on
// Linux, and the code under test puts sockets straight in TMPDIR (backend/ipc-path.ts): one level
// down the per-user /var/folders/…/T/, or down a 58-byte TMPDIR on Linux, pushed
// stale-socket-sweep.test.ts's socket past the cap. From /tmp the paths are shorter than before.
// A nested run (scripts/test-guard.test.mjs starts several) makes its folder inside the outer run's
// instead, so the outer run removes it however the nested one ends, SIGKILLed by the outer run's own
// cleanup included. FRIZZ_TEST_RUN_TMP is how a run knows it is nested: the outer run sets it beside
// TMPDIR, and it counts only while TMPDIR still names that folder.
const runTmp = makeRunTmp();
// A folder under a project belongs to that project, so one stray `.frizz/.id`, `.git` or `package.json` in
// /tmp claims every throwaway folder the tests make: until a reboot cleared it, a `/tmp/.frizz` failed 18
// tests in three files, each with an unfamiliar project's id and nothing to say where it came from
// (2026-12-30). Asked of the product's own walk-up, so this refuses exactly what the tests would trip on.
const claimedBy = discoverProjectRoot(runTmp);
if (claimedBy !== path.resolve(runTmp)) {
  const idFile = projectIdPath(claimedBy);
  const marker = fs.existsSync(idFile) ? idFile : path.join(claimedBy, projectMarkerIn(claimedBy) ?? "");
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.rmSync(runTmp, { recursive: true, force: true });
  console.error(`✖ ${marker} makes ${claimedBy} a project, and the tests make their throwaway folders inside it.`);
  console.error("  Each of those would resolve to that project and fail for no fault of its own, so nothing was run.");
  console.error("  Find out what left it there, move it away, and run again.");
  process.exit(1);
}
const ledgerPath = path.join(scratch, "emitted.jsonl");
const receivedPath = path.join(scratch, "received.json");
fs.writeFileSync(ledgerPath, "");
/** Files the preload ended because they would not end by themselves, with what held each. */
const heldOpen = [];

const runner = spawn(
  "nub",
  [
    "--import",
    pathToFileURL(path.join(here, "test-guard", "preload.mjs")).href,
    "--test",
    // Pinned explicitly because naming any reporter drops node's defaults. `spec` is what node
    // already chose here, to a terminal and through a pipe alike, so the output is unchanged.
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
    `--test-reporter=${pathToFileURL(path.join(here, "test-guard", "reporter.mjs")).href}`,
    `--test-reporter-destination=${receivedPath}`,
    ...targets,
  ],
  {
    cwd: root,
    stdio: "inherit",
    // A suite must never provision a runtime: that is half a gigabyte per pin into whatever HOME the
    // test sandboxed. Every server a test boots runs the machine's PATH `claude`/`codex` unless the
    // test names a stand-in, exactly as before 2026-09-04; runtimes.test.ts covers the provisioner
    // itself against a local registry. Set FRIZZ_RUNTIMES yourself to override.
    // Tests make throwaway repos and commit in them, so the developer's own git config (a global
    // commit.gpgsign above all) must not reach them: CI has none, and a signer that cannot sign
    // unattended failed every such test on a contributor's Mac (colinhacks/frizz#148).
    // TMP and TEMP are where os.tmpdir() looks on Windows, and after TMPDIR elsewhere.
    env: {
      FRIZZ_RUNTIMES: "path",
      ...process.env,
      GIT_CONFIG_GLOBAL: os.devNull,
      GIT_CONFIG_NOSYSTEM: "1",
      FRIZZ_TEST_LEDGER: ledgerPath,
      FRIZZ_TEST_RUN_TMP: runTmp,
      TMPDIR: runTmp,
      TMP: runTmp,
      TEMP: runTmp,
    },
  },
);

// Everything the run starts, detached helpers included, so it can be stopped before its files go.
// The run's TMPDIR, which every one of them inherits, is how a helper is found after whatever started
// it has gone (see run-processes.mjs).
const processes = trackRunProcesses(process.pid, { marker: runTmp });

// A run stopped part way (Ctrl-C, or a command timeout killing it) would otherwise end here at once and
// leave both folders behind. Pass the signal on instead: the runner stops its files and exits, and
// the exit handler below cleans up as it does for a finished run, then exits as the first signal
// would have (130 for Ctrl-C), so whatever stopped the run still reads it as stopped.
//
// Every signal after the first is ignored, and the handlers stay installed so that a repeat cannot
// end the process by default either. One press can arrive more than once, at any delay: the terminal
// signals the whole foreground group, and a launcher in it that passes signals on to its child (nub
// does, and so does an outer run for a nested one) delivers the same press again whenever it gets to
// it. Node does not say who sent a signal, so no rule can tell that copy from a second press, and
// honoring a second press would leave the folders behind. Nothing here can hang instead: the runner
// is SIGKILLed if it has not exited RUNNER_STOP_GRACE_MS after the signal, and cleanup has a
// wall-clock deadline. SIGKILL stays the way to end a run at once.
const RUNNER_STOP_GRACE_MS = 10_000;
let stoppedBy = null;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    if (stoppedBy) return;
    stoppedBy = signal;
    processes.record();
    runner.kill(signal);
    setTimeout(() => runner.kill("SIGKILL"), RUNNER_STOP_GRACE_MS).unref();
  });
}

// One way out for a finished run, a stopped one and one whose runner never started: stop what the
// run started that is still running, then remove both folders. Their files are in use until then.
// Stopping has a wall-clock deadline, CLEANUP_CEILING_MS from the moment cleanup starts: endAll()
// gives every `ps` it runs only the time left before it, and stops waiting when it passes. A timer
// raced against it could not do that, since a sync `ps` blocks the timer too.
const CLEANUP_CEILING_MS = 30_000;
let cleaning = null;
const cleanUp = () =>
  (cleaning ??= (async () => {
    const deadline = Date.now() + CLEANUP_CEILING_MS;
    try {
      await processes.endAll({ deadline });
    } catch {
      // Stopping what it can is best effort; the folders go regardless.
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
      fs.rmSync(runTmp, { recursive: true, force: true });
    }
  })());

// How the run ends once cleanup has run: by letting the event loop empty, never by process.exit().
// process.exit() joins node's worker threads without tearing the V8 heap down first, so a background
// compile job that is waiting for a garbage collection at that moment waits forever, and the process
// with it. A nested run hung that way for 15 minutes (2026-12-07, node 26.12.1: the main thread in
// uv_thread_join under Environment::Exit, a V8 worker in CollectionBarrier::AwaitCollectionBackground),
// and ignored SIGTERM, because the handler that would have taken it is JavaScript. A natural exit
// tears the heap down first, which releases such a job. The timer is the ceiling if something keeps
// the loop alive all the same; it fires only then.
function finish(code) {
  process.exitCode = code;
  setTimeout(() => process.exit(code), 10_000).unref();
}

runner.on("error", async (err) => {
  console.error(`test runner failed to start: ${err.message}`);
  await cleanUp();
  finish(1);
});

runner.on("exit", async (code, signal) => {
  let problems;
  try {
    problems = checkRun(code === 0);
  } finally {
    await cleanUp();
  }
  if (stoppedBy) return finish(128 + os.constants.signals[stoppedBy]);

  // Each of these already failed its file and said why where the file's output is. Said once more
  // at the end, because that is where a run of six hundred files is read.
  if (heldOpen.length > 0) {
    console.error("");
    console.error(`✖ ${heldOpen.length} test file${heldOpen.length === 1 ? "" : "s"} did not exit after the tests in ${heldOpen.length === 1 ? "it" : "them"} finished:`);
    for (const { file, held } of heldOpen) {
      console.error(`  ${rel(file)}`);
      for (const line of held) console.error(`    ${line}`);
    }
    console.error("");
    console.error("  Re-run one with FRIZZ_TEST_EXIT_TRACE=1 to see where each of those was created.");
  }

  if (problems.length > 0) {
    console.error("");
    console.error("✖ INCOMPLETE TEST RUN — results were lost, so this run proves nothing.");
    for (const problem of problems) console.error(`  ${problem}`);
    console.error("");
    console.error("  Each test file tallies the verdicts it emits and writes that tally");
    console.error("  synchronously at exit; the reporter counts what the parent received. A");
    console.error("  shortfall means a child exited with part of its report still in the pipe");
    console.error("  (nodejs/node#64833). Re-run; if it persists, see scripts/test-guard/preload.mjs.");
    return finish(1);
  }

  if (signal) {
    console.error(`test runner terminated by ${signal}`);
    return finish(1);
  }
  return finish(code ?? 1);
});

// /tmp keeps socket paths short (see above); os.tmpdir() is the fallback where there is no /tmp,
// and the only choice on Windows, which has no socket paths to keep short.
function makeRunTmp() {
  const outer = process.env.FRIZZ_TEST_RUN_TMP;
  if (outer && process.env.TMPDIR === outer) {
    try {
      return fs.mkdtempSync(path.join(outer, "frizz-tmp-"));
    } catch {
      // The outer run's folder is gone; make one as a run of its own would.
    }
  }
  if (process.platform !== "win32") {
    try {
      return fs.mkdtempSync("/tmp/frizz-tmp-");
    } catch {
      // No writable /tmp.
    }
  }
  return fs.mkdtempSync(path.join(os.tmpdir(), "frizz-tmp-"));
}

// Reads both tallies off disk and hands them to the shared checker.
function checkRun(runnerSaidGreen) {
  const problems = [];

  const emitted = [];
  for (const line of fs.readFileSync(ledgerPath, "utf8").split("\n")) {
    if (!line) continue;
    try {
      const entry = JSON.parse(line);
      emitted.push({ ...entry, file: canonical(entry.file) });
      if (Array.isArray(entry.held)) heldOpen.push({ file: canonical(entry.file), held: entry.held });
    } catch {
      problems.push(`unreadable ledger line: ${line.slice(0, 120)}`);
    }
  }

  let received;
  try {
    const parsed = JSON.parse(fs.readFileSync(receivedPath, "utf8"));
    received = Object.entries(parsed.perFile).map(([file, count]) => [canonical(file), count]);
  } catch (err) {
    if (runnerSaidGreen) problems.push(`could not read the reporter's counts, so nothing about this run is verified: ${err.message}`);
    return problems;
  }

  return [...problems, ...reconcile({ emitted, received, runnerSaidGreen, describe: rel })];
}

// The child names its file as node resolved it while the reporter names it as the runner found it,
// and on macOS those spellings differ either side of a symlink (/tmp vs /private/tmp). Compare the
// resolved paths so the same file is never mistaken for two.
function canonical(file) {
  if (!file) return "<unknown file>";
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
}

function rel(file) {
  return file === "<unknown file>" ? file : path.relative(root, file);
}
