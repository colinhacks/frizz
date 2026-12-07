// What a test run has started, so run-tests.mjs can stop it before it removes the run's temp folder.
//
// A helper a test starts `detached` leaves the runner's process group, and once whatever started it
// has gone it leaves the run's process tree too: it is re-parented to init (launchd on macOS) and its
// parentage no longer links it to the run. A launcher can be gone within milliseconds (a shell that
// runs `cmd &` and exits), so no sampling of the tree is sure to see the two together.
//
// What links it instead is its environment. Every process the run starts inherits TMPDIR set to the
// run's own temp folder, a path no other process on the machine carries, so at cleanup every process
// whose environment holds that exact TMPDIR is the run's. It is read from /proc/<pid>/environ on
// Linux, and from `ps -E` on macOS, which shows the environment of the user's own processes.
//
// The tree stays as a second source, for what the environment cannot show: a process started with an
// environment that leaves TMPDIR out, and, on macOS, Apple's own binaries (/bin/sh, sleep), whose
// environment `ps -E` does not print. So it is read while the run is going (every POLL_MS, and again
// when a signal arrives), and every descendant seen is remembered by pid and start time. Either way, a
// process of the run that is still running when the run ends is stopped: SIGTERM, then SIGKILL after
// a grace. The start time keeps a pid the system has since given to another process from being taken
// for one of ours.
//
// POSIX only. Windows has no `ps`, and none of the suite's detached helpers run there.

import { execFile, execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";

const POLL_MS = 500;
const TERM_GRACE_MS = 5_000;
const KILL_GRACE_MS = 2_000;
const DEFAULT_DEADLINE_MS = 30_000;
// No `ps` may hold cleanup up for long: a sync call blocks the loop, and with it every timer.
const PS_TIMEOUT_MS = 5_000;
// One column per -o: BSD ps reads everything after `=` as the header, commas included.
const PS_ARGS = ["-A", "-o", "pid=", "-o", "ppid=", "-o", "stat=", "-o", "lstart="];
// Start times in UTC: in local time a daylight-saving rollback would date a helper started after it
// earlier than the run, and the start-time floor below would leave it running.
const PS_ENV = { ...process.env, LC_ALL: "C", TZ: "UTC" };

/** `ps` output as pid -> { ppid, stat, start }. */
export function parsePs(out) {
  const procs = new Map();
  for (const line of out.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (match) procs.set(Number(match[1]), { ppid: Number(match[2]), stat: match[3], start: match[4] });
  }
  return procs;
}

// Without the `ps` that took the snapshot, which is a child of this process and would otherwise be
// taken for one of the run's.
const withoutSelf = (procs, pid) => {
  procs.delete(pid);
  return procs;
};

const readSync = (timeout = PS_TIMEOUT_MS) => {
  const result = spawnSync("ps", PS_ARGS, { encoding: "utf8", env: PS_ENV, stdio: ["ignore", "pipe", "ignore"], timeout });
  return result.status === 0 ? withoutSelf(parsePs(result.stdout), result.pid) : null;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Pids whose environment holds exactly `NAME=value` (with `orBelow`, or a path below `value`), among
 * the processes this user can read, looked for for at most `timeoutMs`.
 */
export function pidsWithEnv(name, value, { timeoutMs = PS_TIMEOUT_MS, orBelow = false } = {}) {
  const until = Date.now() + timeoutMs;
  const pids = [];
  // What may follow the value is the end of the entry, or with `orBelow` a path separator, so that
  // `value/anything` counts and `value-other` does not.
  if (process.platform === "linux") {
    // Compared as bytes, NUL to NUL: node writes a child's environment as UTF-8, so decoding it any
    // other way would miss a path with a non-ASCII character in it.
    const entries = [Buffer.from(`\0${name}=${value}\0`), ...(orBelow ? [Buffer.from(`\0${name}=${value}/`)] : [])];
    let names = [];
    try {
      names = fs.readdirSync("/proc").filter((dir) => /^\d+$/.test(dir));
    } catch {
      return pids;
    }
    for (const dir of names) {
      if (Date.now() >= until) break;
      try {
        const environ = Buffer.concat([Buffer.from("\0"), fs.readFileSync(`/proc/${dir}/environ`), Buffer.from("\0")]);
        if (entries.some((entry) => environ.includes(entry))) pids.push(Number(dir));
      } catch {
        // Another user's process, or gone.
      }
    }
    return pids;
  }
  // macOS: `ps -E` prints each process's arguments and then its environment, in one column. The same
  // listing without -E gives the arguments alone, so what follows them is the environment, and an
  // argument that merely spells out `NAME=value` is not taken for it. A UTF-8 locale, because under C
  // ps escapes every non-ASCII byte.
  const list = (args) =>
    execFileSync("ps", ["-A", "-ww", ...args, "-o", "pid=", "-o", "command="], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "en_US.UTF-8" },
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: Math.max(1, until - Date.now()),
    });
  const byPid = (out) => {
    const lines = new Map();
    for (const line of out.split("\n")) {
      const match = /^\s*(\d+) (.*)$/.exec(line);
      if (match) lines.set(Number(match[1]), match[2]);
    }
    return lines;
  };
  let argsOnly;
  let withEnv;
  try {
    argsOnly = byPid(list([]));
    withEnv = byPid(list(["-E"]));
  } catch {
    return pids;
  }
  // Variables are separated by spaces, but a value can hold spaces too, so the line is not split.
  // The whole entry is looked for instead, starting a variable, and must be followed by the end of
  // the line or a space (the next variable), or with `orBelow` a `/`.
  const entry = ` ${name}=${value}`;
  const follows = orBelow ? [" ", "/"] : [" "];
  for (const [pid, line] of withEnv) {
    const args = argsOnly.get(pid);
    // A process that changed between the two listings is left to the next look.
    if (args === undefined || !line.startsWith(args)) continue;
    const env = `${line.slice(args.length)} `;
    for (let at = env.indexOf(entry); at !== -1; at = env.indexOf(entry, at + 1)) {
      if (follows.includes(env[at + entry.length])) {
        pids.push(pid);
        break;
      }
    }
  }
  return pids;
}

/**
 * Follows what a run started. `marker` is the TMPDIR every process of the run inherits; without one,
 * only the tree is followed.
 */
export function trackRunProcesses(rootPid, { pollMs = POLL_MS, marker } = {}) {
  if (process.platform === "win32") return { record() {}, endAll: async () => 0 };

  /** pid -> start time, for every descendant of rootPid seen while it was running. */
  const seen = new Map();
  /** When endAll() must be done by. Every `ps` from then on gets only the time left before it. */
  let deadline = Infinity;
  const budget = () => Math.min(PS_TIMEOUT_MS, Math.floor(deadline - Date.now()));

  const record = (procs = readSync()) => {
    if (!procs) return;
    for (const [pid, start] of seen) {
      if (procs.get(pid)?.start !== start) seen.delete(pid);
    }
    const children = new Map();
    for (const [pid, { ppid }] of procs) {
      if (!children.has(ppid)) children.set(ppid, []);
      children.get(ppid).push(pid);
    }
    // From the run itself, and from everything already seen: a detached helper's own children are
    // ours too, after it has been re-parented.
    const stack = [rootPid, ...seen.keys()];
    while (stack.length > 0) {
      for (const child of children.get(stack.pop()) ?? []) {
        if (seen.has(child)) continue;
        seen.set(child, procs.get(child).start);
        stack.push(child);
      }
    }
  };

  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    const ps = execFile("ps", PS_ARGS, { encoding: "utf8", env: PS_ENV, timeout: PS_TIMEOUT_MS }, (err, out) => {
      busy = false;
      if (!err) record(withoutSelf(parsePs(out), ps.pid));
    });
  }, pollMs);
  timer.unref();

  // Adds every process carrying the run's TMPDIR, or a folder inside it (a nested run's), whoever its
  // parent is now.
  const recordMarked = (procs) => {
    if (!marker || budget() <= 0) return;
    for (const pid of pidsWithEnv("TMPDIR", marker, { timeoutMs: budget(), orBelow: true })) {
      const proc = procs.get(pid);
      if (pid !== process.pid && proc && !seen.has(pid)) seen.set(pid, proc.start);
    }
  };

  // Nothing that started before the run can be the run's: not the Frizz server, an agent, or another
  // run. On macOS `ps -E` joins a process's environment into one line with spaces, so a variable whose
  // value merely spells out ` TMPDIR=<the run's folder>` reads as that entry. This floor keeps such a
  // misreading off every process older than the run, whatever either source says. `lstart` counts
  // whole seconds, so the run's own second counts as the run's. A time that does not parse counts as
  // too old: the failure is a helper left running, never a process stopped that was not ours.
  let rootStartMs = NaN;
  const utc = (start) => (start ? Date.parse(`${start} UTC`) : NaN);
  const startedWithRun = (procs, start) => {
    if (Number.isNaN(rootStartMs)) rootStartMs = utc(procs.get(rootPid)?.start);
    const at = utc(start);
    return !Number.isNaN(rootStartMs) && !Number.isNaN(at) && at >= rootStartMs;
  };

  // What of the run is still running, in a `ps` snapshot. Every pid endAll() signals comes from here.
  const liveIn = (procs) => {
    recordMarked(procs);
    return [...seen].filter(([pid, start]) => {
      const proc = procs.get(pid);
      return proc && proc.start === start && !proc.stat.startsWith("Z") && startedWithRun(procs, start);
    }).map(([pid]) => pid);
  };

  // null once the deadline has passed, or when `ps` cannot answer in the time left.
  const running = () => {
    if (budget() <= 0) return null;
    const procs = readSync(budget());
    return procs ? liveIn(procs) : null;
  };

  const signalAll = (pids, signal) => {
    for (const pid of pids) {
      try {
        process.kill(pid, signal);
      } catch {
        // Gone already.
      }
    }
  };

  // Waits up to `ms` for `pids` to stop, and returns those still running, as last seen.
  const until = async (pids, ms) => {
    const end = Math.min(Date.now() + ms, deadline);
    let left = pids;
    while (left.length > 0 && Date.now() < end) {
      await sleep(100);
      const now = running();
      if (now === null) break;
      left = now;
    }
    return left;
  };

  return {
    /** Reads the tree now, synchronously: for a signal handler, before the signal is passed on. */
    record: () => record(),
    /**
     * Stops whatever the run started that is still running, by `deadline` at the latest, and resolves
     * with how many there were.
     */
    async endAll({ deadline: by = Date.now() + DEFAULT_DEADLINE_MS } = {}) {
      clearInterval(timer);
      deadline = by;
      // One snapshot both completes the tree and says what is still running, so a process already
      // known is stopped even if a later `ps` runs out of time. liveIn() adds the marked processes
      // too, and so does every check below, so a helper one of them starts while it is being stopped
      // is stopped as well.
      const procs = budget() > 0 ? readSync(budget()) : null;
      if (procs) record(procs);
      const left = (procs ? liveIn(procs) : running()) ?? [];
      if (left.length === 0) return 0;
      signalAll(left, "SIGTERM");
      const stubborn = await until(left, TERM_GRACE_MS);
      if (stubborn.length > 0) {
        // Sent even past the deadline: a signal costs nothing, and only the waiting is cut short.
        signalAll(stubborn, "SIGKILL");
        await until(stubborn, KILL_GRACE_MS);
      }
      return left.length;
    },
  };
}
