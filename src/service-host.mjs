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
const child = spawn(command, args, { stdio: "inherit" });

// launchd signals only this process (the agent abandons its process group), so a stop reaches the launcher
// through here.
const forwarded = ["SIGTERM", "SIGINT", "SIGHUP"];
for (const signal of forwarded) process.on(signal, () => child.kill(signal));

child.on("error", (error) => {
  console.error(`frizz: could not start ${command}: ${error.message}`);
  process.exit(1);
});

// Exit as the launcher did, so launchd restarts a crash and leaves a clean stop (0) alone.
child.on("exit", (code, signal) => {
  if (code !== null) process.exit(code);
  for (const name of forwarded) process.removeAllListeners(name);
  process.kill(process.pid, signal ?? "SIGTERM");
});
