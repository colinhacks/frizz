// What a test run has started, so run-tests.mjs can stop it before it removes the run's temp folder.
//
// A helper a test starts `detached` leaves the runner's process group, and once the file that started
// it has gone it leaves the run's process tree too: it is re-parented to init (launchd on macOS) and
// nothing links it to the run any more. Ctrl-C reaches the whole foreground group at once, so by the
// time run-tests.mjs hears the signal the test files may already be gone, and the helpers with them.
// So the tree is read while the run is going (every POLL_MS, and again when a signal arrives), every
// descendant seen is remembered by pid and start time, and whatever of it is still running when the
// run ends is stopped: SIGTERM, then SIGKILL after a grace. The start time keeps a pid the system has
// since given to another process from being taken for one of ours.
//
// POSIX only. Windows has no `ps`, and none of the suite's detached helpers run there.

import { execFile, execFileSync } from "node:child_process";

const POLL_MS = 500;
const TERM_GRACE_MS = 5_000;
const KILL_GRACE_MS = 2_000;
// One column per -o: BSD ps reads everything after `=` as the header, commas included.
const PS_ARGS = ["-A", "-o", "pid=", "-o", "ppid=", "-o", "stat=", "-o", "lstart="];
const PS_ENV = { ...process.env, LC_ALL: "C" };

/** `ps` output as pid -> { ppid, stat, start }. */
export function parsePs(out) {
  const procs = new Map();
  for (const line of out.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (match) procs.set(Number(match[1]), { ppid: Number(match[2]), stat: match[3], start: match[4] });
  }
  return procs;
}

const readSync = () => {
  try {
    return parsePs(execFileSync("ps", PS_ARGS, { encoding: "utf8", env: PS_ENV, stdio: ["ignore", "pipe", "ignore"] }));
  } catch {
    return null;
  }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function trackRunProcesses(rootPid, { pollMs = POLL_MS } = {}) {
  if (process.platform === "win32") return { record() {}, endAll: async () => 0 };

  /** pid -> start time, for every descendant of rootPid seen while it was running. */
  const seen = new Map();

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
    execFile("ps", PS_ARGS, { encoding: "utf8", env: PS_ENV }, (err, out) => {
      busy = false;
      if (!err) record(parsePs(out));
    });
  }, pollMs);
  timer.unref();

  const running = () => {
    const procs = readSync();
    if (!procs) return [];
    return [...seen].filter(([pid, start]) => {
      const proc = procs.get(pid);
      return proc && proc.start === start && !proc.stat.startsWith("Z");
    }).map(([pid]) => pid);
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

  const until = async (ms) => {
    const deadline = Date.now() + ms;
    let left = running();
    while (left.length > 0 && Date.now() < deadline) {
      await sleep(50);
      left = running();
    }
    return left;
  };

  return {
    /** Reads the tree now, synchronously: for a signal handler, before the signal is passed on. */
    record: () => record(),
    /** Stops whatever the run started that is still running, and resolves with how many there were. */
    async endAll() {
      clearInterval(timer);
      record();
      const left = running();
      if (left.length === 0) return 0;
      signalAll(left, "SIGTERM");
      const stubborn = await until(TERM_GRACE_MS);
      if (stubborn.length > 0) {
        signalAll(stubborn, "SIGKILL");
        await until(KILL_GRACE_MS);
      }
      return left.length;
    },
  };
}
