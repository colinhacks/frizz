// The process a source checkout's login service starts on macOS: node, running the `frizz-dev` shim as its
// child and passing the service manager's signals on to it.
//
// macOS asks for a protected folder (Downloads, Documents, Desktop, another app's data) in the name of the
// program launchd started, and remembers the answer by that program's signature. The shim execs nub, whose
// binary is only ad-hoc signed, so every folder an agent reached was asked about as "nub", and again after
// each nub upgrade, since a new build is a new program. Under this host the prompts name node instead. A
// node from nodejs.org (or nvm, fnm, volta) is signed by its publisher, so an answer outlasts an upgrade;
// Homebrew's is ad-hoc signed like nub, so `brew upgrade node` asks again, but nub upgrades no longer do.
// node has to STAY the main process: one that execs nub hands the prompts back to nub, which is what the
// shim does today.
//
// Plain JavaScript, so node runs it without nub.

import { spawn } from "node:child_process";

const [command, ...args] = process.argv.slice(2);
// The launcher is held at a `read` until the guard below exists, so it never runs unguarded. A host killed
// before letting it go closes the pipe, and the held shell exits instead of starting it.
const child = spawn("/bin/sh", ["-c", 'read -r _ || exit 0; exec "$@"', "frizz-service-host", command, ...args], {
  stdio: ["pipe", "inherit", "inherit"],
});
child.stdin.on("error", () => undefined);

// launchd signals only this process (the agent abandons its process group), so a stop reaches the launcher
// through here.
const forwarded = ["SIGTERM", "SIGINT", "SIGHUP"];
for (const signal of forwarded) process.on(signal, () => child.kill(signal));

// A SIGKILL runs none of this: launchd sends one when a stop outlasts its ExitTimeOut, and the agent leaves
// the process group alone, so the launcher would outlive the job and a later start would join it, with
// nothing left to restart its crash. nub stops its child when it is killed outright, and this keeps that:
// a shell that outlives this process and asks the launcher to stop once it is gone. It waits on a pipe only
// this process holds open, which the kernel closes however this process ends, so it never polls.
const guard = child.pid === undefined ? undefined : spawn(
  "/bin/sh",
  ["-c", 'trap "" HUP INT TERM; read -r _; kill -TERM "$0" 2>/dev/null', String(child.pid)],
  { stdio: ["pipe", "ignore", "ignore"] },
);
child.stdin.end("\n");

child.on("error", (error) => {
  console.error(`frizz: could not start ${command}: ${error.message}`);
  guard?.kill("SIGKILL");
  process.exit(1);
});

// Exit as the launcher did, so launchd restarts a crash and leaves a clean stop (0) alone.
child.on("exit", (code, signal) => {
  guard?.kill("SIGKILL");
  if (code !== null) process.exit(code);
  for (const name of forwarded) process.removeAllListeners(name);
  process.kill(process.pid, signal ?? "SIGTERM");
});
