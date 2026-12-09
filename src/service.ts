import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import { findOnPath } from "@frizz/server/find-on-path";
import { frizzPaths } from "@frizz/server/frizz-paths";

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

/** The launchd label. frizz.sh is the product's own domain. */
export const SERVICE_LABEL = "sh.frizz.board";
/** Task Scheduler's names are one namespace for the whole machine, so each account's task carries its name. */
export function windowsTaskName(env: NodeJS.ProcessEnv = process.env): string {
  // The domain too: `PC\\alex` and `DOMAIN\\alex` are two accounts with one user name. Joined by `+`,
  // which a Windows user name cannot contain, so the split is unambiguous whatever the domain holds:
  // `SALES\\WEST-ALEX` and `SALES-WEST\\ALEX` stay two names.
  const user = env.USERNAME ?? userInfo().username;
  const account = env.USERDOMAIN ? `${env.USERDOMAIN}+${user}` : user;
  return `Frizz-${account.replace(/[\\/:*?"<>|]/gu, "_")}`;
}
const SYSTEMD_UNIT = "frizz.service";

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
  const execPath = options.execPath ?? process.execPath;
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  if (options.globalInstall) return [execPath, options.bundle];
  const besideNpm = env.npm_execpath ? join(dirname(env.npm_execpath), "npx-cli.js") : undefined;
  const npxFound = findOnPath("npx", env);
  const npx = besideNpm && exists(besideNpm) ? [execPath, besideNpm] : npxFound ? [npxFound] : undefined;
  if (!npx) throw new Error("could not find npx to run Frizz from; install Frizz with npm i -g frizz and run frizz --install-service");
  if ((options.platform ?? process.platform) === "win32") return [...npx, "--yes", options.packageName];
  const resolve = [...npx, "--yes", options.packageName, options.printLauncherFlag].map(shellQuote).join(" ");
  const script = `launcher=$(${resolve} | tail -n 1) && [ -n "$launcher" ] || exit 1; exec ${shellQuote(execPath)} "$launcher" "$@"`;
  // "$0" is the name the shell reports itself as; the service's own arguments (`--no-app`) follow it.
  return ["/bin/sh", "-c", script, options.packageName];
}

function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/u.test(value) ? value : `'${value.replace(/'/gu, `'\\''`)}'`;
}

/** What the service runs for a source checkout: the `frizz-dev` shim that started this launcher. */
export function sourceServiceProgram(env: NodeJS.ProcessEnv = process.env): string[] {
  const command = env.FRIZZ_SOURCE_COMMAND ?? "frizz-dev";
  const shim = findOnPath(command, env);
  if (!shim) throw new Error(`could not find ${command} on PATH to run as a service`);
  return [shim];
}

/** Run `--install-service` or `--uninstall-service` and print what happened. Never returns. */
export async function runServiceCommand(action: "install" | "uninstall", program: () => string[]): Promise<never> {
  try {
    const deps = { stateDir: frizzPaths().state };
    const report = action === "install" ? await installService(program(), deps) : await uninstallService(deps);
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

export function launchAgentPath(home: string): string {
  return join(home, "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`);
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
  <string>${xml(spec.home)}</string>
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

export function systemdUnitPath(home: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_CONFIG_HOME || join(home, ".config"), "systemd", "user", SYSTEMD_UNIT);
}

/** systemd's own quoting: double quotes, with backslash, quote and `%` (a specifier) escaped. */
function systemdQuote(value: string): string {
  return `"${value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"').replace(/%/gu, "%%")}"`;
}

export function systemdUnit(spec: ServiceSpec): string {
  const env = Object.entries(spec.env).map(([key, value]) => `Environment=${systemdQuote(`${key}=${value}`)}`).join("\n");
  return `[Unit]
Description=Frizz, the local console for coding agents

[Service]
Type=simple
ExecStart=${serviceArgv(spec).map(systemdQuote).join(" ")}
WorkingDirectory=%h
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
    "' Starts Frizz with no console window. Written by `frizz --install-service`.",
    'Set shell = CreateObject("WScript.Shell")',
    'Set env = shell.Environment("Process")',
    ...env,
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

export function windowsStartupPath(env: NodeJS.ProcessEnv, home: string): string {
  const appData = env.APPDATA ?? join(home, "AppData", "Roaming");
  return join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "Frizz.vbs");
}

export type Run = (file: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;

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
  run?: Run;
  launch?: Launch;
  write?: (path: string, content: string) => void;
  remove?: (path: string) => void;
  exists?: (path: string) => boolean;
}

function writeFile(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  // schtasks reads a task definition as the UTF-16 its declaration names, with a byte-order mark, and
  // Windows Script Host reads a script without one in the system's ANSI code page, which turns a PATH entry
  // like C:\\Users\\José\\bin into JosÃ©. Both get UTF-16LE with a BOM.
  const unicode = path.endsWith(".xml") || path.endsWith(".vbs");
  writeFileSync(path, unicode ? Buffer.from(`\ufeff${content}`, "utf16le") : content);
}

function errorText(error: unknown): string {
  if (error && typeof error === "object" && "stderr" in error && typeof error.stderr === "string" && error.stderr.trim())
    return error.stderr.trim();
  return error instanceof Error ? error.message : String(error);
}

/** Lines for the person who ran the command, in the order they should read them. */
export interface ServiceReport {
  lines: string[];
}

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
  const spec: ServiceSpec = { program, env: carriedEnvironment(env), logFile: join(deps.stateDir, "logs", "service.log"), home };

  if (platform === "darwin") {
    const uid = deps.uid ?? userInfo().uid;
    const path = launchAgentPath(home);
    const domain = `gui/${uid}`;
    // A reinstall replaces the job: unload the old one first, or bootstrap refuses a label already loaded.
    if (exists(path)) await exec("launchctl", ["bootout", `${domain}/${SERVICE_LABEL}`]).catch(() => undefined);
    write(path, launchAgentPlist(spec));
    mkdirSync(dirname(spec.logFile), { recursive: true });
    await exec("launchctl", ["bootstrap", domain, path]);
    return {
      lines: [
        `installed the launchd agent ${SERVICE_LABEL}: Frizz starts at every login and restarts if it crashes`,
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
      `installed the systemd user unit ${SYSTEMD_UNIT}: Frizz starts with your user session and restarts if it crashes`,
      `unit: ${path}`,
      `output: journalctl --user -u ${SYSTEMD_UNIT}`,
    ];
    const user = env.USER ?? userInfo().username;
    const linger = await exec("loginctl", ["show-user", user, "--property=Linger", "--value"]).catch(() => undefined);
    // Without lingering, systemd ends the user manager at logout, and every process in it with it: the
    // board AND the agents' daemons, which KillMode=process does not protect from that.
    if (linger?.stdout.trim() !== "yes")
      lines.push(`warning: logging out stops Frizz and its running agents, and it starts only at login. To keep it running and start it at boot, run once: sudo loginctl enable-linger ${user}`);
    return { lines };
  }

  if (platform === "win32") {
    const script = join(deps.stateDir, "service", "frizz-service.vbs");
    write(script, windowsLauncherScript(spec));
    const user = env.USERDOMAIN && env.USERNAME ? `${env.USERDOMAIN}\\${env.USERNAME}` : userInfo().username;
    const xmlPath = join(deps.stateDir, "service", "frizz-task.xml");
    write(xmlPath, windowsTaskXml(script, user));
    const task = windowsTaskName(env);
    try {
      await exec("schtasks", ["/Create", "/TN", task, "/XML", xmlPath, "/F"]);
      await exec("schtasks", ["/Run", "/TN", task]).catch(() => undefined);
      return {
        lines: [
          `installed the scheduled task "${task}": Frizz starts at every sign-in`,
          `launcher: ${script}`,
        ],
      };
    } catch (error) {
      // Some accounts may not create a task with a logon trigger. The Startup folder needs no permission
      // at all; what it cannot do is restart a crashed board, so say that.
      const startup = windowsStartupPath(env, home);
      write(startup, windowsLauncherScript(spec));
      // Started and left running: the script waits on the board for as long as it serves.
      try { (deps.launch ?? launch)("wscript.exe", ["//B", "//Nologo", startup]); } catch { /* it starts at the next sign-in */ }
      return {
        lines: [
          `the scheduled task could not be created (${errorText(error)}), so Frizz starts from the Startup folder instead, at every sign-in`,
          `launcher: ${startup}`,
        ],
      };
    }
  }

  throw new Error(`--install-service does not support ${platform}; it knows launchd (macOS), systemd (Linux) and Task Scheduler (Windows)`);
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
    return { lines: [`removed the launchd agent ${SERVICE_LABEL}; the board it ran is stopped, and running agents keep going`] };
  }

  if (platform === "linux") {
    const path = systemdUnitPath(home, env);
    if (!exists(path)) return { lines: ["no Frizz service is installed"] };
    await exec("systemctl", ["--user", "disable", "--now", SYSTEMD_UNIT]).catch(() => undefined);
    remove(path);
    await exec("systemctl", ["--user", "daemon-reload"]).catch(() => undefined);
    return { lines: [`removed the systemd user unit ${SYSTEMD_UNIT}; the board it ran is stopped, and running agents keep going`] };
  }

  if (platform === "win32") {
    const startup = windowsStartupPath(env, home);
    const task = await exec("schtasks", ["/Delete", "/TN", windowsTaskName(env), "/F"]).then(() => true, () => false);
    const hadStartup = exists(startup);
    if (hadStartup) remove(startup);
    remove(join(deps.stateDir, "service", "frizz-service.vbs"));
    remove(join(deps.stateDir, "service", "frizz-task.xml"));
    if (!task && !hadStartup) return { lines: ["no Frizz service is installed"] };
    // Deleting a task does not end the process it started; `frizz --stop` does.
    return { lines: ["removed the Frizz service; it no longer starts at sign-in. A board it started keeps running until `frizz --stop`"] };
  }

  throw new Error(`--uninstall-service does not support ${platform}`);
}
