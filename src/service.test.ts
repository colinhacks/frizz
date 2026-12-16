import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseCliArgs } from "./launcher.ts";
import {
  carriedEnvironment,
  findInstalledService,
  installService,
  launchAgentPlist,
  registryServiceLaunches,
  registryServiceProgram,
  sourceServiceProgram,
  waitForService,
  stableNodePath,
  stablePath,
  systemdUnit,
  uninstallService,
  windowsLauncherScript,
  taskAccount,
  windowsTaskName,
  windowsTaskXml,
  type ServiceDeps,
} from "./service.ts";

const spec = {
  program: ["/opt/node/bin/node", "/opt/node/lib/npx-cli.js", "--yes", "frizz"],
  env: { PATH: "/opt/node/bin:/usr/bin", LANG: "en_US.UTF-8" },
  logFile: "/Users/a/.frizz/logs/service.log",
  home: "/Users/a",
};

function fake(platform: NodeJS.Platform, options: { fail?: (file: string, args: string[]) => boolean; present?: string[]; whoami?: string } = {}) {
  const calls: string[] = [];
  const written = new Map<string, string>();
  const removed: string[] = [];
  const present = new Set(options.present ?? []);
  const deps: ServiceDeps = {
    platform,
    home: "/home/a",
    env: { PATH: "/usr/bin", USER: "a", APPDATA: "C:\\Users\\a\\AppData\\Roaming", USERDOMAIN: "BOX", USERNAME: "a" },
    uid: 501,
    stateDir: mkdtempSync(join(tmpdir(), "frizz-service-")),
    run: async (file, args) => {
      calls.push([file, ...args].join(" "));
      if (options.fail?.(file, args)) throw Object.assign(new Error("failed"), { stderr: "Access is denied." });
      return { stdout: file === "loginctl" ? "no\n" : file === "whoami" ? options.whoami ?? "" : "", stderr: "" };
    },
    write: (path, content) => { written.set(path, content); present.add(path); },
    remove: (path) => { removed.push(path); present.delete(path); },
    exists: (path) => present.has(path),
    read: (path) => (present.has(path) ? written.get(path) : undefined),
  };
  return { deps, calls, written, removed };
}

test("the commands parse, and refuse a sandbox or both at once", () => {
  assert.equal(parseCliArgs(["--install-service"]).service, "install");
  assert.equal(parseCliArgs(["--uninstall-service"]).service, "uninstall");
  assert.equal("service" in parseCliArgs([]), false);
  assert.throws(() => parseCliArgs(["--install-service", "--uninstall-service"]), /one command at a time/u);
  assert.throws(() => parseCliArgs(["--install-service", "--sandbox"]), /sandbox/u);
  // The service carries --port and nothing else, so any other flag is refused rather than dropped.
  assert.equal(parseCliArgs(["--install-service", "--port", "4000"]).port, 4000);
  assert.equal(parseCliArgs(["--install-service", "--port=4000", "--no-app"]).service, "install");
  for (const flag of ["--app", "--debug"]) {
    assert.throws(() => parseCliArgs(["--install-service", flag]), (error: Error) => error.message.includes(flag));
    assert.throws(() => parseCliArgs(["install-service", flag]), (error: Error) => error.message.includes(flag));
  }
  for (const other of ["--stop", "--status", "--link", "status"])
    assert.throws(() => parseCliArgs(["install-service", other]), /one command at a time/u);
});

test("the launchd agent restarts only a crash and leaves the agents' process groups alone", () => {
  const plist = launchAgentPlist(spec);
  assert.match(plist, /<key>SuccessfulExit<\/key>\s*<false\/>/u);
  assert.match(plist, /<key>AbandonProcessGroup<\/key>\s*<true\/>/u);
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/u);
  assert.match(plist, /<string>frizz<\/string>\s*<string>--no-app<\/string>/u);
  assert.match(plist, /<key>PATH<\/key>\s*<string>\/opt\/node\/bin:\/usr\/bin<\/string>/u);
  assert.match(launchAgentPlist({ ...spec, home: "/Users/a&b" }), /<string>\/Users\/a&amp;b<\/string>/u);
});

test("the launchd agent is a plist launchd can read", { skip: process.platform !== "darwin" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-plist-"));
  try {
    const path = join(dir, "agent.plist");
    writeFileSync(path, launchAgentPlist(spec));
    assert.equal(execFileSync("plutil", ["-lint", path], { encoding: "utf8" }).trim(), `${path}: OK`);
    const json = JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", path], { encoding: "utf8" }));
    assert.deepEqual(json.ProgramArguments, [...spec.program, "--no-app"]);
    assert.deepEqual(json.KeepAlive, { SuccessfulExit: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the systemd unit restarts only on failure, kills only the board on stop, and escapes its values", () => {
  const unit = systemdUnit({ ...spec, env: { PATH: "/usr/bin", LANG: 'odd"100%' } });
  assert.match(unit, /^Restart=on-failure$/mu);
  assert.match(unit, /^KillMode=process$/mu);
  assert.match(unit, /^WantedBy=default\.target$/mu);
  assert.match(unit, /^ExecStart="\/opt\/node\/bin\/node" "\/opt\/node\/lib\/npx-cli\.js" "--yes" "frizz" "--no-app"$/mu);
  assert.match(unit, /^Environment="LANG=odd\\"100%%"$/mu);
  // WorkingDirectory= takes no quotes: a quoted path is "not absolute" and the whole unit fails to load.
  assert.match(unit, /^WorkingDirectory=%h$/mu);
  assert.doesNotMatch(unit, /network-online/u);
});

test("the Windows launcher runs hidden and hands the exit code back to the task", () => {
  const script = windowsLauncherScript({ ...spec, program: ["C:\\Program Files\\nodejs\\node.exe", "C:\\npm\\npx-cli.js", "--yes", "frizz"] });
  assert.match(script, /^WScript\.Quit shell\.Run\("""C:\\Program Files\\nodejs\\node\.exe"" C:\\npm\\npx-cli\.js --yes frizz --no-app", 0, True\)\r$/mu);
  // The installing shell's PATH, set before the launcher runs: a task starts with the account's own.
  assert.match(script, /^env\("PATH"\) = "\/opt\/node\/bin:\/usr\/bin"\r$/mu);
  const tricky = windowsLauncherScript({ ...spec, program: ["C:\\a b\\", 'say "hi"', ""] });
  assert.match(tricky, /shell\.Run\("""C:\\a b\\\\"" ""say \\""hi\\"""" """" --no-app", 0, True\)/u);
  const task = windowsTaskXml("C:\\state\\frizz-service.vbs", "BOX\\a");
  assert.match(task, /<LogonTrigger>[\s\S]*<UserId>BOX\\a<\/UserId>/u);
  assert.match(task, /<RestartOnFailure>/u);
  assert.match(task, /<ExecutionTimeLimit>PT0S<\/ExecutionTimeLimit>/u);
  assert.match(task, /<DisallowStartIfOnBatteries>false<\/DisallowStartIfOnBatteries>/u);
});

test("the service starts its launcher where install was given, and in home otherwise", async () => {
  const project = "/Users/a/git/my 100% app";
  assert.match(launchAgentPlist(spec), /<key>WorkingDirectory<\/key>\s*<string>\/Users\/a<\/string>/u);
  assert.match(launchAgentPlist({ ...spec, workingDirectory: project }), /<key>WorkingDirectory<\/key>\s*<string>\/Users\/a\/git\/my 100% app<\/string>/u);
  assert.match(systemdUnit({ ...spec, workingDirectory: project }), /^WorkingDirectory=\/Users\/a\/git\/my 100%% app$/mu);
  assert.match(systemdUnit({ ...spec, workingDirectory: spec.home }), /^WorkingDirectory=%h$/mu);
  // systemd would trim the space or read the backslash as a continuation, so these are refused.
  for (const dir of ["/Users/a/app ", "/Users/a/app\\", "/Users/a/a\npp"]) assert.throws(() => systemdUnit({ ...spec, workingDirectory: dir }));
  assert.match(systemdUnit({ ...spec, workingDirectory: "/Users/a/app\u00a0" }), /^WorkingDirectory=\/Users\/a\/app\u00a0$/mu);
  assert.doesNotMatch(windowsLauncherScript(spec), /CurrentDirectory/u);
  const script = windowsLauncherScript({ ...spec, workingDirectory: "C:\\Users\\a\\my \"app\"" });
  // Set before the launcher runs, which inherits it.
  const cd = script.indexOf('shell.CurrentDirectory = "C:\\Users\\a\\my ""app"""');
  assert.ok(cd >= 0 && cd < script.indexOf("shell.Run("));
  // Through install, from what the source launcher passes.
  const { deps, written } = fake("darwin");
  await installService(spec.program, { ...deps, workingDirectory: project });
  assert.match([...written.values()][0]!, /<string>\/Users\/a\/git\/my 100% app<\/string>/u);
});

test("installing on macOS replaces a loaded agent rather than failing on it", async () => {
  const first = fake("darwin");
  await installService(spec.program, first.deps);
  const agent = join("/home/a", "Library", "LaunchAgents", "sh.frizz.board.plist");
  assert.deepEqual(first.calls, [`launchctl bootstrap gui/501 ${agent}`]);
  const again = fake("darwin", { present: [agent] });
  await installService(spec.program, again.deps);
  assert.deepEqual(again.calls, ["launchctl bootout gui/501/sh.frizz.board", `launchctl bootstrap gui/501 ${agent}`]);
  // launchd refuses the label while the board it replaces is still shutting down, and any other refusal stands.
  let leaving = 2;
  const draining = fake("darwin", { present: [agent], fail: (_file, args) => args[0] === "bootstrap" && leaving-- > 0 });
  await installService(spec.program, draining.deps);
  assert.equal(draining.calls.filter((call) => call.startsWith("launchctl bootstrap")).length, 3);
  const refused = fake("darwin", { fail: () => true });
  await assert.rejects(installService(spec.program, refused.deps));
  assert.equal(refused.calls.length, 1);
});

test("installing on Linux enables the unit and says how to start it before a login", async () => {
  const { deps, calls, written } = fake("linux");
  const report = await installService(spec.program, deps);
  assert.ok(written.has(join("/home/a", ".config", "systemd", "user", "frizz.service")));
  assert.deepEqual(calls.slice(0, 3), ["systemctl --user daemon-reload", "systemctl --user enable frizz.service", "systemctl --user restart frizz.service"]);
  assert.match(report.lines.at(-1)!, /^warning: .*sudo loginctl enable-linger a$/u);
  const refused = fake("linux", { fail: (file, args) => file === "systemctl" && args[1] === "restart" });
  await assert.rejects(installService(spec.program, refused.deps));
});

test("on Windows an account refused a scheduled task gets the Startup folder instead", async () => {
  const task = fake("win32");
  const ok = await installService(spec.program, task.deps);
  assert.match(ok.lines[0]!, /scheduled task "Frizz-BOX\+a"/u);
  assert.notEqual(windowsTaskName("SALES\\WEST-ALEX"), windowsTaskName("SALES-WEST\\ALEX"));
  // With a SID from whoami, the task is named by it, so a name read differently at uninstall finds it.
  assert.equal(windowsTaskName(taskAccount({ name: "BOX\\José", userId: "S-1-5-21-1-2-3-1001" })), "Frizz-S-1-5-21-1-2-3-1001");
  assert.equal(taskAccount({ name: "BOX\\a", userId: "BOX\\a" }), "BOX\\a");
  assert.equal(task.calls[1], `schtasks /Create /TN Frizz-BOX+a /XML ${join(task.deps.stateDir, "service", "frizz-task.xml")} /F`);
  // Over OpenSSH outside a domain USERDOMAIN names the workgroup, which schtasks cannot map to an
  // account, so the account and its SID come from whoami, and uninstall finds the same task.
  const ssh = fake("win32", { whoami: '"box\\a","S-1-5-21-1-2-3-1001"\r\n' });
  ssh.deps.env = { ...ssh.deps.env, USERDOMAIN: "WORKGROUP" };
  assert.match((await installService(spec.program, ssh.deps)).lines[0]!, /scheduled task "Frizz-S-1-5-21-1-2-3-1001"/u);
  const taskXml = ssh.written.get(join(ssh.deps.stateDir, "service", "frizz-task.xml"))!;
  assert.equal(taskXml.match(/<UserId>S-1-5-21-1-2-3-1001<\/UserId>/gu)?.length, 2);
  // whoami fails at uninstall: the name recorded at install still finds the task.
  ssh.deps.run = async (file, args) => {
    ssh.calls.push([file, ...args].join(" "));
    if (file === "whoami") throw new Error("whoami is not available");
    return { stdout: "", stderr: "" };
  };
  await uninstallService(ssh.deps);
  assert.ok(ssh.calls.includes("schtasks /Delete /TN Frizz-S-1-5-21-1-2-3-1001 /F"));
  assert.equal(ssh.deps.exists!(join(ssh.deps.stateDir, "service", "frizz-task-name.txt")), false);
  const refused = fake("win32", { fail: (file, args) => file === "schtasks" && args[0] === "/Create" });
  const launched: string[] = [];
  refused.deps.launch = (file, args) => { launched.push([file, ...args].join(" ")); };
  const fallback = await installService(spec.program, refused.deps);
  // Left running, never awaited: the script waits on the board for as long as it serves.
  assert.equal(launched.length, 1);
  assert.ok(!refused.calls.some((call) => call.startsWith("wscript")));
  assert.match(fallback.lines[0]!, /Access is denied\..*Startup folder/u);
  assert.ok([...refused.written.keys()].some((path) => path.endsWith(join("Startup", "Frizz.vbs"))));
});

test("on Windows a task that will not delete keeps its record for the next try, and a lost record never adds a second sign-in entry", async () => {
  const sid = '"box\\a","S-1-5-21-1-2-3-1001"\r\n';
  const name = (deps: ServiceDeps) => join(deps.stateDir, "service", "frizz-task-name.txt");
  // /Delete fails while the task is still there: uninstall throws and keeps the record.
  const busy = fake("win32", { whoami: sid, fail: (file, args) => file === "schtasks" && args[0] === "/Delete" });
  await installService(spec.program, busy.deps);
  await assert.rejects(uninstallService(busy.deps), /could not remove scheduled task "Frizz-S-1-5-21-1-2-3-1001"/u);
  assert.equal(busy.deps.exists!(name(busy.deps)), true);
  // /Delete fails because the task is already gone (/Query fails too): that is a clean uninstall.
  const gone = fake("win32", { whoami: sid, fail: (file, args) => file === "schtasks" && (args[0] === "/Delete" || args[0] === "/Query") });
  await installService(spec.program, gone.deps);
  await uninstallService(gone.deps);
  assert.equal(gone.deps.exists!(name(gone.deps)), false);
  // The task registers but its record cannot be written: no Startup-folder entry beside it.
  const lost = fake("win32", { whoami: sid });
  const write = lost.deps.write!;
  lost.deps.write = (path, content) => { if (path.endsWith("frizz-task-name.txt")) throw new Error("disk full"); write(path, content); };
  const report = await installService(spec.program, lost.deps);
  assert.match(report.lines[0]!, /installed scheduled task/u);
  assert.ok(![...lost.written.keys()].some((path) => path.endsWith("Frizz.vbs")));
});

test("uninstalling with nothing installed says so and runs nothing", async () => {
  for (const platform of ["darwin", "linux"] as const) {
    const { deps, calls } = fake(platform);
    assert.deepEqual((await uninstallService(deps)).lines, ["no Frizz service is installed"]);
    assert.deepEqual(calls, []);
  }
});

test("the service's PATH leaves out the directories only this run's npx or nub had", () => {
  assert.equal(
    stablePath([
      "/var/folders/T/nub-node-shim-25858-160b0e",
      "/Users/a/.npm/_npx/3f2a/node_modules/.bin",
      "/Users/a/project/node_modules/.bin",
      "/n/lib/node_modules/npm/node_modules/@npmcli/run-script/lib/node-gyp-bin",
      "/opt/homebrew/bin",
      "/usr/bin",
      "/opt/homebrew/bin",
    ].join(":"), ":"),
    "/opt/homebrew/bin:/usr/bin",
  );
  assert.equal(stablePath("C:\\npm\\_npx\\1\\node_modules\\.bin;C:\\Windows", ";"), "C:\\Windows");
});

test("the service carries PATH and Frizz's data locations, and nothing else", () => {
  assert.deepEqual(
    carriedEnvironment({ PATH: "/a", XDG_STATE_HOME: "/s", SECRET_TOKEN: "x", HOME: "/h", FRIZZ_KEEP_AWAKE: "0" }, ":"),
    { PATH: "/a", XDG_STATE_HOME: "/s", FRIZZ_KEEP_AWAKE: "0" },
  );
});

test("npx only resolves the release on macOS and Linux, so the launcher is the process a stop signals", () => {
  const npxCli = join("/n", "lib", "npx-cli.js");
  const base = { packageName: "frizz", bundle: "/b/frizz.js", globalInstall: false, printLauncherFlag: "--_frizz-print-launcher", execPath: "/n/node", env: { npm_execpath: join("/n", "lib", "npm-cli.js") }, exists: () => true };
  const [sh, dashC, script, name] = registryServiceProgram({ ...base, platform: "linux" });
  assert.deepEqual([sh, dashC, name], ["/bin/sh", "-c", "frizz"]);
  // Quoted when the host's path syntax gives it backslashes (a Windows host running the Linux case).
  const quotedCli = /^[\w@%+=:,./-]+$/u.test(npxCli) ? npxCli : `'${npxCli}'`;
  assert.equal(script, `launcher=$(/n/node ${quotedCli} --yes frizz --_frizz-print-launcher | tail -n 1) && [ -n "$launcher" ] || exit 1; exec /n/node "$launcher" "$@"`);
  assert.deepEqual(registryServiceProgram({ ...base, platform: "win32" }), ["/n/node", npxCli, "--yes", "frizz"]);
  assert.deepEqual(registryServiceProgram({ ...base, globalInstall: true }), ["/n/node", "/b/frizz.js"]);
});

test("the shell the service runs execs the launcher npx resolved, with the service's own arguments", { skip: process.platform === "win32" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-npx-"));
  try {
    // A stand-in npx that answers the launcher's path, and a stand-in node that prints what it was given.
    const npx = join(dir, "npx");
    writeFileSync(npx, `#!/bin/sh\necho "npm warn exec noise"\necho "${dir}/frizz launcher.js"\n`);
    const node = join(dir, "node");
    writeFileSync(node, `#!/bin/sh\nprintf '%s|' "$$" "$@"\n`);
    execFileSync("chmod", ["+x", npx, node]);
    const program = registryServiceProgram({ packageName: "frizz", bundle: "", globalInstall: false, printLauncherFlag: "--flag", platform: "linux", execPath: node, env: { PATH: dir } });
    const out = execFileSync(program[0]!, [...program.slice(1), "--no-app"], { encoding: "utf8" });
    assert.match(out, new RegExp(`^\\d+\\|${dir}/frizz launcher\\.js\\|--no-app\\|$`));
    const broken = join(dir, "npx");
    writeFileSync(broken, "#!/bin/sh\nexit 7\n");
    assert.throws(() => execFileSync(program[0]!, [...program.slice(1), "--no-app"], { stdio: "ignore" }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a source checkout's service on macOS is node running the shim, so macOS asks for folders in node's name", { skip: process.platform === "win32" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-service-shim-"));
  try {
    writeFileSync(join(dir, "frizz-dev"), "#!/bin/sh\n", { mode: 0o755 });
    // nub's own `node` shim comes first on PATH, as it does wherever nub is set up: run by name it would
    // stay the main process and keep the prompts nub's, so the service names the node this launcher runs.
    const shims = join(dir, "nub-node-shim"), links = join(dir, "bin"), real = join(dir, "Cellar", "node");
    for (const folder of [shims, links, real]) mkdirSync(folder, { recursive: true });
    writeFileSync(join(shims, "node"), "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(join(real, "node"), "", { mode: 0o755 });
    symlinkSync(join(real, "node"), join(links, "node"));
    const env = { PATH: [shims, links, dir].join(":") };
    const [node, host, shim, ...rest] = sourceServiceProgram(env, "darwin", join(real, "node"));
    assert.deepEqual([node, shim, rest], [join(links, "node"), join(dir, "frizz-dev"), []]);
    assert.equal(host, fileURLToPath(new URL("./service-host.mjs", import.meta.url)));
    // The prompts are macOS's alone: elsewhere the service runs the shim itself, with no process between.
    assert.deepEqual(sourceServiceProgram(env, "linux"), [join(dir, "frizz-dev")]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the service host stays the main process, passes a stop on to the launcher, and exits as the launcher did", { skip: process.platform === "win32" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-service-host-"));
  const host = fileURLToPath(new URL("./service-host.mjs", import.meta.url));
  const run = (script: string, signal?: NodeJS.Signals) => new Promise<{ code: number | null; signal: NodeJS.Signals | null; out: string }>((resolve) => {
    const launcher = join(dir, "launcher");
    writeFileSync(launcher, `#!/bin/sh\necho $$ >> "${join(dir, "pids")}"\n${script}\n`, { mode: 0o755 });
    const child = spawn(process.execPath, [host, launcher, "--no-app"], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk;
      if (signal && out.includes("ready")) child.kill(signal);
    });
    child.on("exit", (code, exitSignal) => resolve({ code, signal: exitSignal, out }));
  });
  try {
    // A stop reaches the launcher, which drains and exits 0: a clean stop launchd leaves alone.
    const stopped = await run(`trap 'echo drained; exit 0' TERM; echo "ready $1"; while :; do sleep 0.05; done`, "SIGTERM");
    assert.deepEqual(stopped, { code: 0, signal: null, out: "ready --no-app\ndrained\n" });
    // A crash keeps its code, and a launcher killed by a signal ends the host by that signal, so both restart.
    assert.equal((await run("exit 3")).code, 3);
    assert.equal((await run("kill -KILL $$")).signal, "SIGKILL");
    // Killed outright, the host runs no handler, and the launcher is still asked to stop rather than left behind.
    const left = join(dir, "left");
    const killed = await run(`trap 'echo drained > "${left}"; exit 0' TERM; echo ready; while :; do sleep 0.05; done`, "SIGKILL");
    assert.equal(killed.signal, "SIGKILL");
    for (let tries = 0; tries < 60 && !existsSync(left); tries++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(readFileSync(left, "utf8"), "drained\n");
  } finally {
    // A launcher the host failed to stop would hold the runner's stdout open, so the suite could never end.
    const pids = existsSync(join(dir, "pids")) ? readFileSync(join(dir, "pids"), "utf8").split("\n").filter(Boolean) : [];
    for (const pid of pids) try { process.kill(Number(pid), "SIGKILL"); } catch { /* already gone */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the service runs node through a PATH link to the same binary, which survives an upgrade of node", { skip: process.platform === "win32" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-service-node-"));
  try {
    // Homebrew's layout: the binary in a versioned Cellar folder, and bin/node a link to it.
    const cellar = join(dir, "Cellar", "node", "26.13.1_4", "bin");
    const bin = join(dir, "bin");
    const shim = join(dir, "shim");
    for (const folder of [cellar, bin, shim]) mkdirSync(folder, { recursive: true });
    writeFileSync(join(cellar, "node"), "#!/bin/sh\n", { mode: 0o755 });
    symlinkSync(join(cellar, "node"), join(bin, "node"));
    // A version manager's shim earlier on PATH is a different program, so it is passed over.
    writeFileSync(join(shim, "node"), "#!/bin/sh\n", { mode: 0o755 });
    const env = { PATH: `${shim}:${bin}` };
    assert.equal(stableNodePath(join(cellar, "node"), env), join(bin, "node"));
    assert.deepEqual(
      registryServiceProgram({ packageName: "frizz", bundle: "/g/frizz.js", globalInstall: true, printLauncherFlag: "--flag", execPath: join(cellar, "node"), env }),
      [join(bin, "node"), "/g/frizz.js"],
    );
    // A relative entry is resolved where install runs, so the service gets the link as an absolute path.
    assert.equal(stableNodePath(join(cellar, "node"), { PATH: relative(process.cwd(), bin) }), join(bin, "node"));
    // Nothing on PATH links to it: the binary itself, as before.
    assert.equal(stableNodePath(join(cellar, "node"), { PATH: shim }), join(cellar, "node"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a restart starts the installed service through its own manager, and only a service that runs this launcher", async () => {
  const shim = "/home/a/bin/frizz-dev";
  const install = async (platform: NodeJS.Platform, program: string[], options: Parameters<typeof fake>[1] = {}) => {
    const service = fake(platform, options);
    const launched: string[] = [];
    service.deps.launch = (file, args) => { launched.push([file, ...args].join(" ")); };
    assert.equal(findInstalledService([shim], service.deps), undefined, "nothing is installed yet");
    await installService(program, service.deps);
    service.calls.length = 0;
    launched.length = 0;
    return { ...service, launched };
  };

  const mac = await install("darwin", [shim]);
  const agent = findInstalledService([shim], mac.deps);
  assert.deepEqual(mac.calls, [], "finding it starts nothing");
  await agent?.start();
  assert.deepEqual(mac.calls, ["launchctl kickstart -k gui/501/sh.frizz.board"]);
  // Installed but not loaded: loading it runs it.
  const unloaded = await install("darwin", [shim], { fail: (_file, args) => args[0] === "kickstart" });
  await findInstalledService([shim], unloaded.deps)?.start();
  assert.match(unloaded.calls.at(-1) ?? "", /^launchctl bootstrap gui\/501 /u);

  // A restart asks each manager whether it can be reached before it stops the board, so the asking starts nothing.
  for (const platform of ["darwin", "linux", "win32"] as const) {
    let lost = false;
    const service = await install(platform, [shim], { fail: () => lost });
    const found = findInstalledService([shim], service.deps);
    await found?.reach();
    assert.doesNotMatch(service.calls.join("\n"), /kickstart|bootstrap|restart|\/Run/u, platform);
    lost = true;
    await assert.rejects(async () => found?.reach(), platform);
  }

  const linux = await install("linux", [shim]);
  await findInstalledService([shim], linux.deps)?.start();
  assert.deepEqual(linux.calls, ["systemctl --user restart frizz.service"]);

  const windows = await install("win32", [shim]);
  const task = findInstalledService([shim], windows.deps);
  await task?.start();
  assert.match(windows.calls.join("\n"), /^schtasks \/Run \/TN /mu);
  // Only Task Scheduler drops a start while the old launcher is still exiting. launchd's -k would end the
  // board it had just started.
  assert.ok(task?.again);
  assert.equal(agent?.again, undefined);
  const startup = await install("win32", [shim], { fail: (_file, args) => args[0] === "/Create" });
  await findInstalledService([shim], startup.deps)?.start();
  assert.equal(startup.launched.length, 1);

  for (const platform of ["darwin", "linux", "win32"] as const) {
    const other = await install(platform, ["/usr/bin/npx", "--yes", "frizz"]);
    assert.equal(findInstalledService([shim], other.deps), undefined, platform);
    assert.equal(findInstalledService([], other.deps), undefined, platform);
  }
});

test("a published launcher finds a service either kind of install wrote, and not a checkout's", async () => {
  const launches = registryServiceLaunches("frizz", "--print-launcher");
  for (const platform of ["darwin", "linux", "win32"] as const) {
    for (const globalInstall of [false, true]) {
      const program = registryServiceProgram({
        packageName: "frizz",
        bundle: join("/opt/node/lib/node_modules/frizz/dist/frizz.js"),
        globalInstall,
        printLauncherFlag: "--print-launcher",
        platform,
        execPath: "/opt/node/bin/node",
        env: { PATH: "/opt/node/bin", npm_execpath: "/opt/node/lib/npm-cli.js" },
        exists: () => true,
      });
      for (const port of [[], ["--port", "4000"]]) {
        const { deps } = fake(platform);
        await installService([...program, ...port], deps);
        assert.ok(findInstalledService(launches, deps), `${platform}, ${globalInstall ? "global" : "npx"} ${port.join(" ")}`);
      }
    }
    const { deps } = fake(platform);
    await installService(["/home/a/bin/frizz-dev"], deps);
    assert.equal(findInstalledService(launches, deps), undefined, platform);
  }
});

test("waiting for the service's board ends when it answers, and gives up at the limit", async () => {
  let now = 0;
  const clock = { now: () => now, sleep: async (ms: number) => { now += ms; } };
  assert.equal(await waitForService(() => (now >= 2_000 ? "up" : undefined), clock), "up");
  now = 0;
  await assert.rejects(waitForService(() => undefined, { ...clock, timeoutMs: 60_000 }));
  assert.equal(now, 60_000);
});

test("a start the service manager dropped is asked for again until the board answers", async () => {
  let now = 0;
  let asked = 0;
  const clock = { now: () => now, sleep: async (ms: number) => { now += ms; } };
  // The first ask fails too: a refusal while waiting is not the end of the wait.
  const again = async () => { if (++asked === 1) throw new Error("busy"); };
  assert.equal(await waitForService(() => (asked >= 2 ? "up" : undefined), { ...clock, again }), "up");
});
