import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { findOnPath } from "@frizz/server/find-on-path";
import { frizzPaths } from "@frizz/server/frizz-paths";
import {
  launchAgentPath,
  type Run,
  SERVICE_LABEL,
  SYSTEMD_UNIT,
  systemdUnitPath,
  taskAccount,
  windowsAccount,
  windowsStartupPath,
  windowsTaskName,
  windowsTaskNamePath,
} from "@frizz/server/service-identity";

export {
  launchAgentPath,
  type Run,
  SERVICE_LABEL,
  systemdUnitPath,
  taskAccount,
  windowsAccount,
  windowsStartupPath,
  windowsTaskName,
  windowsTaskNamePath,
};

// `--install-service`: register Frizz with the operating system's own service manager, so the board
// comes back after a reboot without anyone typing `npx frizz` again.
//
// Each platform gets the per-USER mechanism, never a system one: Frizz runs as the person who installed
// it, with their home, their agent sign-ins (Claude's lives in their login keychain on macOS) and their
// PATH, and needs no administrator. So it starts at LOGIN, which after a reboot is the first moment that
// person's credentials exist at all:
//
//   · macOS   a LaunchAgent in ~/Library/LaunchAgents, loaded into the gui/<uid> domain.
//   · Linux   a systemd user unit; with lingering on (`loginctl enable-linger`) it starts at boot
//             without a login and survives a logout, which is the one step that needs root, so it is
//             printed, not run.
//   · Windows a Task Scheduler task with a logon trigger, falling back to the Startup folder when the
//             account may not create one.
//
// The service runs the same launcher the person ran, with `--no-app`. Two rules hold on every platform:
//
//   1. RESTART ONLY ON FAILURE. A launch that finds a board already running joins it and exits 0, and
//      `frizz --stop` ends the board with 0; restarting on either would start a second launch every few
//      seconds, or undo the stop. A crash is non-zero and is restarted.
//   2. NEVER TAKE THE AGENTS DOWN WITH THE BOARD. Agents run in detached daemons that outlive the board
//      by design (a restart is safe because of it). launchd kills the job's process group and systemd its
//      whole cgroup when the job stops, so both are told to leave the other processes alone.

const execFileAsync = promisify(execFile);


/** The variables a service manager would not otherwise give the board: what finds the agents' CLIs, and where Frizz keeps its data. */
const CARRIED_ENV = ["PATH", "LANG", "LC_ALL", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "FRIZZ_KEEP_AWAKE"] as const;

export interface ServiceSpec {
  /** The launcher to run, as argv: absolute program first. `--no-app` is added here, not by the caller. */
  program: string[];
  /** Environment the service starts with, from the shell that installed it. */
  env: Record<string, string>;
  /** Where launchd writes the launcher's own stdout and stderr (systemd keeps them in the journal). */
  logFile: string;
  home: string;
  /**
   * Where the launcher starts; `home` when unset. The published launcher hosts its board on Frizz's own
   * folder wherever it starts, but a source launcher hosts it on the folder it runs in, and remote
   * sign-ins are kept per hosted project: a service started anywhere else signs every phone out.
   */
  workingDirectory?: string;
}

/**
 * What the service runs for `npx frizz`: the same thing again, so each start resolves the release npm
 * serves, exactly as typing it would. A global install (`npm i -g frizz`) has a stable bin, so it runs
 * that. npx is found beside the npm that ran this launcher, else on PATH.
 *
 * On macOS and Linux npx only RESOLVES the release: the service manager signals its main process to stop
 * the board, and npm does not pass a SIGTERM on to the bin it runs, so a board under `npx` survived its
 * own uninstall and a reinstall joined it and exited. A shell asks npx for the path of the launcher it
 * resolved (the flag an older launcher uses to hand over to a newer one, production.ts) and execs node on
 * it, so the launcher IS the main process. Windows has no signal to lose and runs npx as is.
 */
export function registryServiceProgram(options: {
  packageName: string;
  bundle: string;
  globalInstall: boolean;
  printLauncherFlag: string;
  platform?: NodeJS.Platform;
  execPath?: string;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
}): string[] {
  const env = options.env ?? process.env;
  const execPath = stableNodePath(options.execPath ?? process.execPath, env);
  const exists = options.exists ?? existsSync;
  if (options.globalInstall) return [execPath, options.bundle];
  const besideNpm = env.npm_execpath ? join(dirname(env.npm_execpath), "npx-cli.js") : undefined;
  const npxFound = findOnPath("npx", env);
  const npx = besideNpm && exists(besideNpm) ? [execPath, besideNpm] : npxFound ? [npxFound] : undefined;
  if (!npx) throw new Error("could not find npx to run Frizz from; install Frizz with npm i -g frizz and run frizz install-service");
  if ((options.platform ?? process.platform) === "win32") return [...npx, "--yes", options.packageName];
  const resolve = [...npx, "--yes", options.packageName, options.printLauncherFlag].map(shellQuote).join(" ");
  const script = `launcher=$(${resolve} | tail -n 1) && [ -n "$launcher" ] || exit 1; exec ${shellQuote(execPath)} "$launcher" "$@"`;
  // "$0" is the name the shell reports itself as; the service's own arguments (`--no-app`) follow it.
  return ["/bin/sh", "-c", script, options.packageName];
}

/**
 * What tells a service registryServiceProgram wrote from any other, for findInstalledService: through npx
 * (each platform's spelling), or a global install's bin. All are the published Frizz, so `npx frizz restart`
 * starts a service that `frizz install-service` installed, and the other way round, as the next login would.
 */
export function registryServiceLaunches(packageName: string, printLauncherFlag: string): string[] {
  return [printLauncherFlag, `--yes ${packageName} `, join("node_modules", packageName, "dist", "frizz.js")];
}

/**
 * The node a service can still find after node is upgraded. `process.execPath` is the binary itself, and
 * Homebrew and the version managers keep it in a folder named for its version
 * (`/opt/homebrew/Cellar/node/26.13.1_4/bin/node`), which the next `brew upgrade node` deletes: every
 * login after it would fail to start the board. A `node` on the service's PATH that links to this very
 * binary (`/opt/homebrew/bin/node`) follows the upgrade, so it is used when there is one. A shim that finds
 * node only when it runs (nub's, volta's) is not this binary and is passed over: the service execs node as
 * its main process, and a shim that spawned it would be the process a stop signals instead.
 */
export function stableNodePath(execPath: string, env: NodeJS.ProcessEnv = process.env): string {
  const real = (path: string): string | undefined => {
    try { return realpathSync(path); } catch { return undefined; }
  };
  const target = real(execPath);
  if (!target) return execPath;
  const name = basename(execPath);
  for (const dir of stablePath(env.PATH ?? env.Path ?? "").split(delimiter)) {
    // A relative entry is read against the folder install runs in, as the installing shell reads it: the
    // service starts elsewhere, and systemd refuses a relative ExecStart outright.
    const candidate = join(resolve(dir), name);
    if (real(candidate) === target) return candidate;
  }
  return execPath;
}

function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/u.test(value) ? value : `'${value.replace(/'/gu, `'\\''`)}'`;
}

/**
 * What the service runs for a source checkout: the `frizz-dev` shim that started this launcher. On macOS
 * node runs it, through `service-host.mjs`, so the folder prompts an agent causes name node rather than
 * nub (the file says why). It is the node running this launcher, found as the registry service finds it
 * (stableNodePath): never `env node`, since the first `node` on PATH is often nub's own node shim, which
 * would stay the main process and keep the prompts nub's.
 */
export function sourceServiceProgram(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, execPath = process.execPath): string[] {
  const command = env.FRIZZ_SOURCE_COMMAND ?? "frizz-dev";
  const shim = findOnPath(command, env);
  if (!shim) throw new Error(`could not find ${command} on PATH to run as a service`);
  if (platform !== "darwin") return [shim];
  return [stableNodePath(execPath, env), fileURLToPath(new URL("./service-host.mjs", import.meta.url)), shim];
}

/** The same for sourceServiceProgram. A checkout run without a shim on PATH has no service of its own. */
export function sourceServiceLaunches(env: NodeJS.ProcessEnv = process.env): string[] {
  const shim = findOnPath(env.FRIZZ_SOURCE_COMMAND ?? "frizz-dev", env);
  return shim ? [shim] : [];
}

/** Run `--install-service` or `--uninstall-service` and print what happened. Never returns. A `--port`
 *  given with it goes into the service, which starts its board on that port at every login. A
 *  `workingDirectory` is where the service starts it (ServiceSpec.workingDirectory). */
export async function runServiceCommand(action: "install" | "uninstall", program: () => string[], port?: number, workingDirectory?: string): Promise<never> {
  try {
    const deps = { stateDir: frizzPaths().state, workingDirectory };
    const report = action === "install"
      ? await installService([...program(), ...(port ? ["--port", String(port)] : [])], deps)
      : await uninstallService(deps);
    for (const line of report.lines) console.log(line);
    process.exit(0);
  } catch (error) {
    console.error(`frizz: ${errorText(error)}`);
    process.exit(1);
  }
}

/**
 * The installing shell's PATH, less what only lived for this one run: the runner that started the
 * launcher puts its own throwaway directories first (npx its `_npx/<hash>/node_modules/.bin` and
 * node-gyp's bin, nub a `nub-node-shim-<pid>` folder in the temp dir), and a service reading those at
 * the next login finds them gone, or worse, finds a stale package's bin first.
 */
export function stablePath(path: string, separator = delimiter): string {
  const transient = /(?:^|[\\/])(?:_npx|node-gyp-bin|nub-node-shim-[^\\/]*)(?:[\\/]|$)|[\\/]node_modules[\\/]\.bin$/u;
  return [...new Set(path.split(separator).filter((dir) => dir && !transient.test(dir)))].join(separator);
}

export function carriedEnvironment(env: NodeJS.ProcessEnv = process.env, separator = delimiter): Record<string, string> {
  const carried: Record<string, string> = {};
  for (const key of CARRIED_ENV) {
    const value = key === "PATH" ? env.PATH ?? env.Path : env[key];
    if (value) carried[key] = key === "PATH" ? stablePath(value, separator) : value;
  }
  return carried;
}

function serviceArgv(spec: ServiceSpec): string[] {
  return [...spec.program, "--no-app"];
}

function xml(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;");
}

export function launchAgentPlist(spec: ServiceSpec): string {
  const args = serviceArgv(spec).map((arg) => `    <string>${xml(arg)}</string>`).join("\n");
  const env = Object.entries(spec.env)
    .map(([key, value]) => `    <key>${xml(key)}</key>\n    <string>${xml(value)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${SERVICE_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${env}
  </dict>
  <key>WorkingDirectory</key>
  <string>${xml(spec.workingDirectory ?? spec.home)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>AbandonProcessGroup</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>StandardOutPath</key>
  <string>${xml(spec.logFile)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(spec.logFile)}</string>
</dict>
</plist>
`;
}

/** systemd's own quoting: double quotes, with backslash, quote and `%` (a specifier) escaped. */
function systemdQuote(value: string): string {
  return `"${value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"').replace(/%/gu, "%%")}"`;
}

/**
 * systemd reads `WorkingDirectory=` verbatim, with no quoting: it trims trailing ASCII whitespace and takes a
 * trailing backslash as a line continuation. A folder it cannot hold exactly is refused rather than
 * written, since a unit that starts somewhere else hosts a different project.
 */
function systemdWorkingDirectory(spec: ServiceSpec): string {
  const dir = spec.workingDirectory;
  if (!dir || dir === spec.home) return "%h";
  if (/[ \t\\]$|[\r\n]/u.test(dir)) throw new Error(`systemd cannot start a service in ${JSON.stringify(dir)}; install it from another folder`);
  return dir.replace(/%/gu, "%%");
}

export function systemdUnit(spec: ServiceSpec): string {
  const env = Object.entries(spec.env).map(([key, value]) => `Environment=${systemdQuote(`${key}=${value}`)}`).join("\n");
  return `[Unit]
Description=Frizz, the local console for coding agents

[Service]
Type=simple
ExecStart=${serviceArgv(spec).map(systemdQuote).join(" ")}
WorkingDirectory=${systemdWorkingDirectory(spec)}
${env}
Restart=on-failure
RestartSec=10
KillMode=process

[Install]
WantedBy=default.target
`;
}

/**
 * One argument as the C runtime splits a command line (CommandLineToArgvW): quotes around a value with a
 * space or a quote, a quote inside escaped, and the backslashes before a quote, or before the closing one,
 * doubled so they stay backslashes. `WshShell.Run` also expands `%VAR%`, which a path Frizz writes here
 * (node, npx, a bin) does not carry.
 */
function windowsQuote(value: string): string {
  if (value && !/[\s"]/u.test(value)) return value;
  return `"${value.replace(/(\\*)"/gu, '$1$1\\"').replace(/(\\+)$/u, "$1$1")}"`;
}

/**
 * The launcher is a console program, and Task Scheduler opens a console window for one on the desktop of
 * whoever is signed in. `WScript.Shell.Run` with window style 0 starts it with no window, and waiting on
 * it keeps the task running for as long as the board does, with the board's exit code as its result.
 * The task's RestartOnFailure is set, but Task Scheduler is documented to retry an action that fails to
 * START, not one that exits non-zero, so nothing here promises a crashed board comes back on Windows.
 */
export function windowsLauncherScript(spec: ServiceSpec): string {
  const vbs = (value: string) => `"${value.replace(/"/gu, '""')}"`;
  const line = serviceArgv(spec).map(windowsQuote).join(" ");
  // A task or a Startup-folder entry starts with the account's stored environment, not the installing
  // shell's, so the PATH that found node, npx or nub is set here before the launcher runs.
  const env = Object.entries(spec.env).map(([key, value]) => `env(${vbs(key)}) = ${vbs(value)}`);
  return [
    "' Starts Frizz with no console window. Written by `frizz install-service`.",
    'Set shell = CreateObject("WScript.Shell")',
    'Set env = shell.Environment("Process")',
    ...env,
    ...(spec.workingDirectory ? [`shell.CurrentDirectory = ${vbs(spec.workingDirectory)}`] : []),
    `WScript.Quit shell.Run(${vbs(line)}, 0, True)`,
    "",
  ].join("\r\n");
}

export function windowsTaskXml(scriptPath: string, userId: string): string {
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Frizz, the local console for coding agents</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${xml(userId)}</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${xml(userId)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>10</Count>
    </RestartOnFailure>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>wscript.exe</Command>
      <Arguments>//B //Nologo "${xml(scriptPath)}"</Arguments>
    </Exec>
  </Actions>
</Task>
`;
}

function readText(path: string): string | undefined {
  // What writeFile wrote: UTF-16LE with a byte-order mark for Windows' own formats, UTF-8 for the rest.
  try { return readFileSync(path, /\.(?:vbs|xml)$/u.test(path) ? "utf16le" : "utf8"); } catch { return undefined; }
}

/** Start a program and leave it running, for the first launch of a Startup-folder entry. */
export type Launch = (file: string, args: string[]) => void;

const launch: Launch = (file, args) => {
  spawn(file, args, { detached: true, stdio: "ignore", windowsHide: true }).unref();
};

const run: Run = async (file, args) => {
  const { stdout, stderr } = await execFileAsync(file, args, { windowsHide: true, encoding: "utf8" });
  return { stdout, stderr };
};

export interface ServiceDeps {
  platform?: NodeJS.Platform;
  home?: string;
  env?: NodeJS.ProcessEnv;
  uid?: number;
  /** Where Frizz keeps state; the Windows launcher script and the launchd log live here. */
  stateDir: string;
  /** Where the service starts its launcher (ServiceSpec.workingDirectory). */
  workingDirectory?: string;
  run?: Run;
  launch?: Launch;
  write?: (path: string, content: string) => void;
  remove?: (path: string) => void;
  exists?: (path: string) => boolean;
  read?: (path: string) => string | undefined;
}

function writeFile(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  // schtasks reads a task definition as the UTF-16 its declaration names, with a byte-order mark, and
  // Windows Script Host reads a script without one in the system's ANSI code page, which turns a PATH entry
  // like C:\\Users\\José\\bin into JosÃ©. Both get UTF-16LE with a BOM.
  const unicode = path.endsWith(".xml") || path.endsWith(".vbs");
  writeFileSync(path, unicode ? Buffer.from(`\ufeff${content}`, "utf16le") : content);
}

export function errorText(error: unknown): string {
  if (error && typeof error === "object" && "stderr" in error && typeof error.stderr === "string" && error.stderr.trim())
    return error.stderr.trim();
  return error instanceof Error ? error.message : String(error);
}

/** Lines for the person who ran the command, in the order they should read them. */
export interface ServiceReport {
  lines: string[];
}

/** launchd kills a job that has not exited 20s after it was asked to (ExitTimeOut, which the agent leaves alone). */
const LAUNCHD_UNLOAD_MS = 25_000;

export async function installService(
  program: string[],
  deps: ServiceDeps,
): Promise<ServiceReport> {
  const platform = deps.platform ?? process.platform;
  const home = deps.home ?? homedir();
  const env = deps.env ?? process.env;
  const exec = deps.run ?? run;
  const write = deps.write ?? writeFile;
  const exists = deps.exists ?? existsSync;
  const spec: ServiceSpec = { program, env: carriedEnvironment(env), logFile: join(deps.stateDir, "logs", "service.log"), home, workingDirectory: deps.workingDirectory };

  if (platform === "darwin") {
    const uid = deps.uid ?? userInfo().uid;
    const path = launchAgentPath(home);
    const domain = `gui/${uid}`;
    // A reinstall replaces the job: unload the old one first, or bootstrap refuses a label already loaded.
    const replacing = exists(path) && await exec("launchctl", ["bootout", `${domain}/${SERVICE_LABEL}`]).then(() => true, () => false);
    write(path, launchAgentPlist(spec));
    mkdirSync(dirname(spec.logFile), { recursive: true });
    // bootout answers while the old board is still shutting down, and launchd refuses the label until it is gone.
    const deadline = Date.now() + (replacing ? LAUNCHD_UNLOAD_MS : 0);
    for (;;) {
      try {
        await exec("launchctl", ["bootstrap", domain, path]);
        break;
      } catch (error) {
        if (Date.now() >= deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    return {
      lines: [
        `installed launchd agent ${SERVICE_LABEL} (starts Frizz at login; restarts on crash)`,
        `agent: ${path}`,
        `output: ${spec.logFile}`,
      ],
    };
  }

  if (platform === "linux") {
    const path = systemdUnitPath(home, env);
    write(path, systemdUnit(spec));
    await exec("systemctl", ["--user", "daemon-reload"]);
    // Not `enable --now`: it exits 0 on a unit systemd refuses to start, and leaves a unit that is already
    // running on its old ExecStart after a reinstall. A restart starts it either way, and fails loudly.
    await exec("systemctl", ["--user", "enable", SYSTEMD_UNIT]);
    await exec("systemctl", ["--user", "restart", SYSTEMD_UNIT]);
    const lines = [
      `installed systemd user unit ${SYSTEMD_UNIT} (starts with your user session; restarts on crash)`,
      `unit: ${path}`,
      `output: journalctl --user -u ${SYSTEMD_UNIT}`,
    ];
    const user = env.USER ?? userInfo().username;
    const linger = await exec("loginctl", ["show-user", user, "--property=Linger", "--value"]).catch(() => undefined);
    // Without lingering, systemd ends the user manager at logout, and every process in it with it: the
    // board AND the agents' daemons, which KillMode=process does not protect from that.
    if (linger?.stdout.trim() !== "yes")
      lines.push(`warning: without lingering, logging out stops Frizz and its agents and it won't start at boot. Run once to fix: sudo loginctl enable-linger ${user}`);
    return { lines };
  }

  if (platform === "win32") {
    const script = join(deps.stateDir, "service", "frizz-service.vbs");
    write(script, windowsLauncherScript(spec));
    const account = await windowsAccount(exec, env);
    const xmlPath = join(deps.stateDir, "service", "frizz-task.xml");
    write(xmlPath, windowsTaskXml(script, account.userId));
    const task = windowsTaskName(taskAccount(account));
    try {
      await exec("schtasks", ["/Create", "/TN", task, "/XML", xmlPath, "/F"]);
    } catch (error) {
      return startupFallback(error);
    }
    // Kept for uninstall, which deletes the task by this name rather than looking the account up again:
    // a lookup that answers differently then (whoami failing, a name in another code page) would miss it.
    // Outside the fallback: the task IS registered, and a second entry in the Startup folder would start
    // two boards at sign-in. Without the record, uninstall falls back to the lookup.
    try { write(windowsTaskNamePath(deps.stateDir), task); } catch { /* uninstall looks the account up */ }
    await exec("schtasks", ["/Run", "/TN", task]).catch(() => undefined);
    return {
      lines: [
        `installed scheduled task "${task}" (starts Frizz at sign-in)`,
        `launcher: ${script}`,
      ],
    };
    function startupFallback(error: unknown): ServiceReport {
      // Some accounts may not create a task with a logon trigger. The Startup folder needs no permission
      // at all; what it cannot do is restart a crashed board, so say that.
      const startup = windowsStartupPath(env, home);
      write(startup, windowsLauncherScript(spec));
      // Started and left running: the script waits on the board for as long as it serves.
      try { (deps.launch ?? launch)("wscript.exe", ["//B", "//Nologo", startup]); } catch { /* it starts at the next sign-in */ }
      return {
        lines: [
          `could not create scheduled task (${errorText(error)}); added to Startup folder instead (starts Frizz at sign-in)`,
          `launcher: ${startup}`,
        ],
      };
    }
  }

  throw new Error(`install-service does not support ${platform}; it knows launchd (macOS), systemd (Linux) and Task Scheduler (Windows)`);
}

/** The login service installed on this machine, as `restart` starts it. */
export interface InstalledService {
  /** What runs the board, as the service manager names it. */
  name: string;
  /** Ask the manager something that changes nothing. It rejects when this shell cannot reach the manager. */
  reach: () => Promise<void>;
  /** Start its board, which must be stopped already: a start beside a live one joins it and exits. */
  start: () => Promise<void>;
  /** Ask once more, harmlessly, for a manager that can drop a start without saying so. */
  again?: () => Promise<void>;
}

/**
 * The installed service, when it runs this launcher (`launches`: registryServiceLaunches,
 * sourceServiceLaunches). Undefined when none is installed or it runs a different Frizz. `restart` needs
 * it because every service manager leaves a board that was stopped on purpose down until the next login.
 */
export function findInstalledService(launches: readonly string[], deps: ServiceDeps): InstalledService | undefined {
  const platform = deps.platform ?? process.platform;
  const home = deps.home ?? homedir();
  const env = deps.env ?? process.env;
  const exec = deps.run ?? run;
  const exists = deps.exists ?? existsSync;
  const read = deps.read ?? readText;
  const ours = (path: string): boolean => {
    const definition = exists(path) ? read(path) ?? "" : "";
    return launches.some((launch) => definition.includes(platform === "darwin" ? xml(launch) : launch));
  };

  if (platform === "darwin") {
    const path = launchAgentPath(home);
    if (!ours(path)) return undefined;
    const domain = `gui/${deps.uid ?? userInfo().uid}`;
    return {
      name: `launchd agent ${SERVICE_LABEL}`,
      // The session itself, not the agent: one that is installed and not loaded can still be started.
      reach: async () => { await exec("launchctl", ["print-disabled", domain]); },
      // -k because the old launcher may still be on its way out, and a plain kickstart leaves a job that is
      // still running alone. A job that was never loaded (installed, then booted out) is loaded, which runs it.
      start: async () => {
        await exec("launchctl", ["kickstart", "-k", `${domain}/${SERVICE_LABEL}`])
          .catch(() => exec("launchctl", ["bootstrap", domain, path]));
      },
    };
  }
  if (platform === "linux") {
    if (!ours(systemdUnitPath(home, env))) return undefined;
    return {
      name: `systemd user unit ${SYSTEMD_UNIT}`,
      reach: async () => { await exec("systemctl", ["--user", "show", "--property=LoadState", SYSTEMD_UNIT]); },
      start: async () => { await exec("systemctl", ["--user", "restart", SYSTEMD_UNIT]); },
    };
  }
  if (platform === "win32") {
    const task = ours(join(deps.stateDir, "service", "frizz-service.vbs")) ? read(windowsTaskNamePath(deps.stateDir))?.trim() : undefined;
    if (task) {
      // The task runs until the old launcher's process is gone, a moment after its board is, and a /Run
      // before then is dropped with a success (MultipleInstancesPolicy IgnoreNew). The same policy makes
      // asking again safe once the new board is starting.
      const start = async (): Promise<void> => { await exec("schtasks", ["/Run", "/TN", task]); };
      return {
        name: `scheduled task "${task}"`,
        reach: async () => { await exec("schtasks", ["/Query", "/TN", task]); },
        start,
        again: start,
      };
    }
    const startup = windowsStartupPath(env, home);
    if (!ours(startup)) return undefined;
    return {
      name: "Startup folder entry",
      reach: async () => {},
      start: async () => (deps.launch ?? launch)("wscript.exe", ["//B", "//Nologo", startup]),
    };
  }
  return undefined;
}

/** A cold start may download a server first (npx) or build one, and each keeps its own shorter limits. */
const SERVICE_START_TIMEOUT_MS = 5 * 60_000;
const SERVICE_ASK_AGAIN_MS = 2_000;

export interface ServiceWait {
  /** InstalledService.again. */
  again?: () => Promise<void>;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * Wait for the board the login service was just told to start. A manager reports a start it made, not one
 * that worked: systemd answers 0 for a program that is gone, and launchd retries a crash for ever.
 */
export async function waitForService<T>(find: () => Promise<T | undefined> | T | undefined, options: ServiceWait = {}): Promise<T> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const timeoutMs = options.timeoutMs ?? SERVICE_START_TIMEOUT_MS;
  const deadline = now() + timeoutMs;
  let asked = now();
  for (;;) {
    const found = await find();
    if (found !== undefined) return found;
    if (now() >= deadline) throw new Error(`no answer within ${Math.round(timeoutMs / 60_000)}m`);
    if (options.again && now() - asked >= SERVICE_ASK_AGAIN_MS) {
      asked = now();
      await options.again().catch(() => undefined);
    }
    await sleep(500);
  }
}

export async function uninstallService(deps: ServiceDeps): Promise<ServiceReport> {
  const platform = deps.platform ?? process.platform;
  const home = deps.home ?? homedir();
  const env = deps.env ?? process.env;
  const exec = deps.run ?? run;
  const remove = deps.remove ?? ((path: string) => rmSync(path, { force: true }));
  const exists = deps.exists ?? existsSync;

  if (platform === "darwin") {
    const uid = deps.uid ?? userInfo().uid;
    const path = launchAgentPath(home);
    if (!exists(path)) return { lines: ["no Frizz service is installed"] };
    // bootout stops the job as well as unloading it: the board gets SIGTERM and drains like a ctrl-c.
    await exec("launchctl", ["bootout", `gui/${uid}/${SERVICE_LABEL}`]).catch(() => undefined);
    remove(path);
    return { lines: [`removed launchd agent ${SERVICE_LABEL} (board stopped; running agents keep going)`] };
  }

  if (platform === "linux") {
    const path = systemdUnitPath(home, env);
    if (!exists(path)) return { lines: ["no Frizz service is installed"] };
    await exec("systemctl", ["--user", "disable", "--now", SYSTEMD_UNIT]).catch(() => undefined);
    remove(path);
    await exec("systemctl", ["--user", "daemon-reload"]).catch(() => undefined);
    return { lines: [`removed systemd user unit ${SYSTEMD_UNIT} (board stopped; running agents keep going)`] };
  }

  if (platform === "win32") {
    const startup = windowsStartupPath(env, home);
    const recorded = (deps.read ?? readText)(windowsTaskNamePath(deps.stateDir))?.trim();
    const name = recorded || windowsTaskName(taskAccount(await windowsAccount(exec, env)));
    const deleted = await exec("schtasks", ["/Delete", "/TN", name, "/F"]).then(() => undefined, (error: unknown) => error ?? new Error("schtasks /Delete failed"));
    // A delete that failed on a task that is still there (Task Scheduler busy, access refused) keeps every
    // file, the recorded name above all, so the next uninstall can find the task again.
    if (deleted && (await exec("schtasks", ["/Query", "/TN", name]).then(() => true, () => false)))
      throw new Error(`could not remove scheduled task "${name}": ${errorText(deleted)}`);
    const task = !deleted;
    const hadStartup = exists(startup);
    if (hadStartup) remove(startup);
    remove(join(deps.stateDir, "service", "frizz-service.vbs"));
    remove(join(deps.stateDir, "service", "frizz-task.xml"));
    remove(windowsTaskNamePath(deps.stateDir));
    if (!task && !hadStartup) return { lines: ["no Frizz service is installed"] };
    // Deleting a task does not end the process it started; `frizz --stop` does.
    return { lines: ["removed Frizz service; it will no longer start at sign-in (run frizz stop to stop a running board)"] };
  }

  throw new Error(`uninstall-service does not support ${platform}`);
}
