import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { findOnPath } from "@frizz/server/find-on-path";
import { frizzPaths } from "@frizz/server/frizz-paths";
import { CLAUDE_CREDENTIAL_ENV, CODEX_CREDENTIAL_ENV } from "@frizz/server/provider-credential-env";
import { SUPERVISOR_STATUS_PATH } from "@frizz/server/restart-supervisor";
import { DEFAULT_DEV_PORT, DEFAULT_PORT, fallbackPort } from "@frizz/shared/routes";
import {
  awayExitCode,
  awayJson,
  evaluateAway,
  renderAway,
  type AwayProbes,
  type BoardProbe,
  type ClaudeProbe,
  type CodexProbe,
  type LinuxPowerProbe,
  type MacPowerProbe,
  type MacRestartProbe,
  type RemoteProbe,
  type ServiceProbe,
  type UpdatesProbe,
  type VpnProbe,
} from "./away-check.ts";
import { describeCloudConfig, readCloudConfig } from "./cloud.ts";
import { readFrizzHealth } from "./launcher.ts";
import { readStableServerOwner } from "./server-owner.ts";
import {
  launchAgentPath,
  SERVICE_LABEL,
  systemdUnitPath,
  taskAccount,
  windowsAccount,
  windowsStartupPath,
  windowsTaskName,
  windowsTaskNamePath,
} from "./service.ts";

// What `--away-check` reads, for away-check.ts to judge. Every probe here is READ-ONLY and unprivileged:
// no sudo, nothing written, nothing started or stopped, and each command has a short timeout so a wedged
// tool costs seconds, not the whole check. A probe that fails hands over `undefined` (could not tell),
// never a guess.
//
// Secrets: the Claude and Codex credential stores are parsed for their DATES and shape only, inside this
// process, and nothing from them but a timestamp and a plan name leaves the function that read them.
// Environment variables are reported by NAME. The keychain is READ with `security find-generic-password`,
// the same read the server's auth gate makes; a read never raises the "Keychain Not Found" dialog
// CLAUDE.md warns about (that is a write), and Claude Code's item is one `security` itself saved.

interface Ran {
  ok: boolean;
  code?: number | string;
  stdout: string;
  stderr: string;
}

const PROBE_TIMEOUT_MS = 4_000;

function run(file: string, args: string[], timeout = PROBE_TIMEOUT_MS): Promise<Ran> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout, windowsHide: true, encoding: "utf8", maxBuffer: 4 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" } },
      (error, stdout, stderr) => {
        resolve({ ok: !error, code: (error as NodeJS.ErrnoException | null)?.code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      },
    );
  });
}

function readText(path: string): string | undefined {
  try { return readFileSync(path, "utf8"); } catch { return undefined; }
}

// ---- Service -------------------------------------------------------------------------------------------

/** The job's own lines in `launchctl print`: indented once, so a nested section's `state = active` is not read. */
export function parseLaunchctlPrint(out: string): { running: boolean; pid?: number; lastExitCode?: number } {
  const field = (name: string) => new RegExp(`^\\t${name} = (.+)$`, "mu").exec(out)?.[1]?.trim();
  const pid = Number(field("pid"));
  const last = Number(field("last exit code"));
  return {
    running: field("state") === "running",
    ...(Number.isInteger(pid) && pid > 0 ? { pid } : {}),
    ...(Number.isInteger(last) ? { lastExitCode: last } : {}),
  };
}

async function probeService(platform: NodeJS.Platform, home: string): Promise<ServiceProbe> {
  if (platform === "darwin") {
    const path = launchAgentPath(home);
    const domain = `gui/${userInfo().uid}`;
    const installed = existsSync(path);
    const base = { kind: "launchd" as const, path, domain, label: SERVICE_LABEL, installed };
    if (!installed) return base;
    const printed = await run("launchctl", ["print", `${domain}/${SERVICE_LABEL}`]);
    // 113 is launchd's "no such service"; anything else that failed is a launchctl we could not ask.
    if (!printed.ok) return printed.code === 113 ? { ...base, loaded: false } : base;
    return { ...base, loaded: true, ...parseLaunchctlPrint(printed.stdout) };
  }
  if (platform === "linux") {
    const path = systemdUnitPath(home);
    const user = process.env.USER ?? userInfo().username;
    const unit = "frizz.service";
    const installed = existsSync(path);
    const base = { kind: "systemd" as const, path, unit, user, installed };
    if (!installed) return base;
    const [enabled, active, linger] = await Promise.all([
      run("systemctl", ["--user", "is-enabled", unit]),
      run("systemctl", ["--user", "is-active", unit]),
      run("loginctl", ["show-user", user, "--property=Linger", "--value"]),
    ]);
    // is-enabled and is-active exit non-zero for every answer but the good one, and still print it.
    const word = (ran: Ran) => ran.stdout.trim().split("\n")[0] || undefined;
    return { ...base, enabled: word(enabled), active: word(active), linger: linger.ok ? word(linger) : undefined };
  }
  if (platform === "win32") {
    const stateDir = frizzPaths().state;
    const recorded = readText(windowsTaskNamePath(stateDir))?.trim();
    const taskName = recorded || windowsTaskName(taskAccount(await windowsAccount((file, args) => run(file, args).then((r) => (r.ok ? r : Promise.reject(r))), process.env)));
    const queried = await run("schtasks", ["/Query", "/TN", taskName]);
    const startup = existsSync(windowsStartupPath(process.env, home));
    return { kind: "schtasks", taskName, task: queried.ok ? true : queried.code === "ENOENT" ? undefined : false, startup };
  }
  return { kind: "unsupported", platform };
}

/** The names of the variables the installed service starts with. Values are never read out. */
function serviceEnvNames(service: ServiceProbe): Promise<string[]> {
  if (service.kind === "launchd" && service.installed)
    return run("plutil", ["-convert", "json", "-o", "-", service.path]).then((ran) => {
      try { return Object.keys((JSON.parse(ran.stdout) as { EnvironmentVariables?: object }).EnvironmentVariables ?? {}); } catch { return []; }
    });
  if (service.kind === "systemd" && service.installed)
    return Promise.resolve([...(readText(service.path) ?? "").matchAll(/^Environment="?([A-Za-z_][A-Za-z0-9_]*)=/gmu)].map((match) => match[1]!));
  return Promise.resolve([]);
}

// ---- Board and remote access ----------------------------------------------------------------------------

async function boardStatus(port: number): Promise<{ version?: string; state?: string; message?: string } | undefined> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${SUPERVISOR_STATUS_PATH}`, {
      headers: { origin: `http://127.0.0.1:${port}` },
      signal: AbortSignal.timeout(2_000),
    });
    if (!response.ok) return undefined;
    const body = (await response.json()) as { protocol?: unknown; version?: unknown; state?: unknown; message?: unknown };
    if (typeof body.protocol !== "number") return undefined;
    return {
      ...(typeof body.version === "string" ? { version: body.version } : {}),
      ...(typeof body.state === "string" ? { state: body.state } : {}),
      ...(typeof body.message === "string" && body.message ? { message: body.message } : {}),
    };
  } catch {
    return undefined;
  }
}

/**
 * The board the machine-wide record names, else one answering on a port Frizz picks by default. The record
 * is read only where Frizz's data folder already exists: finding the record creates that folder, and this
 * command changes nothing.
 */
async function probeBoard(): Promise<BoardProbe> {
  const owner = (() => {
    try { return existsSync(frizzPaths().data) ? readStableServerOwner() : undefined; } catch { return undefined; }
  })();
  const ports = [...new Set([
    ...(owner?.kind === "running" ? [owner.port] : []),
    DEFAULT_PORT, fallbackPort(DEFAULT_PORT), DEFAULT_DEV_PORT, fallbackPort(DEFAULT_DEV_PORT),
  ])];
  for (const port of ports) {
    const status = await boardStatus(port);
    if (status?.state === "failed") return { running: true, port, ...status, serving: (await readFrizzHealth(port)) !== null };
    if (status) return { running: true, port, ...status };
  }
  return { running: false };
}

/**
 * Ask the public address from here, the way a phone would. A request with no session is refused by the
 * BOARD (401, with no `WWW-Authenticate`), which is the proof it was reached and serves that name: the
 * relay, a tunnel or a proxy that cannot reach it answers 5xx (Cloudflare's own 530 included) or nothing
 * at all, and a proxy asking for its own password sends a challenge. Nothing is changed by asking.
 */
async function probeReach(hostname: string): Promise<RemoteProbe["reach"]> {
  try {
    const response = await fetch(`https://${hostname}${SUPERVISOR_STATUS_PATH}`, { redirect: "manual", signal: AbortSignal.timeout(8_000) });
    await response.body?.cancel().catch(() => undefined);
    return { status: response.status, ...(response.headers.has("www-authenticate") ? { challenge: true } : {}) };
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause?.code;
    return { error: cause ?? (error instanceof Error && error.name === "TimeoutError" ? "timed out" : "no answer") };
  }
}

async function probeRemote(board: BoardProbe): Promise<RemoteProbe> {
  const config = readCloudConfig();
  if (!config) return { config: null };
  const serve = config.serve ?? "tunnel";
  return {
    config: { hostname: config.hostname, via: describeCloudConfig(config), serve, ...(config.provider ? { provider: config.provider } : {}) },
    ...(board.running ? { reach: await probeReach(config.hostname) } : {}),
  };
}

// ---- Power, restart and updates (macOS) ------------------------------------------------------------------

/** `pmset -g custom` as { "AC Power": { sleep: "0", … }, "Battery Power": … }. */
export function parsePmsetCustom(out: string): Record<string, Record<string, string>> {
  const sections: Record<string, Record<string, string>> = {};
  let current: Record<string, string> | undefined;
  for (const line of out.split("\n")) {
    const header = /^(\S.*):\s*$/u.exec(line);
    if (header) {
      current = sections[header[1]!] = {};
      continue;
    }
    // Most settings are padded into a column; "Sleep On Power Button 1" is not, and its value is the last word.
    const setting = /^\s+(\S+?)\s{2,}(\S.*)$/u.exec(line) ?? /^\s+(\S.*?)\s+(\S+)$/u.exec(line);
    if (current && setting) current[setting[1]!.trim()] = setting[2]!.trim();
  }
  return sections;
}

async function probeMacPower(): Promise<MacPowerProbe> {
  const [custom, live, battery] = await Promise.all([run("pmset", ["-g", "custom"]), run("pmset", ["-g"]), run("pmset", ["-g", "batt"])]);
  const sections = parsePmsetCustom(custom.stdout);
  const number = (value: string | undefined) => (value !== undefined && /^\d+/u.test(value) ? Number.parseInt(value, 10) : undefined);
  const ac = sections["AC Power"];
  const sleepDisabled = /^\s*SleepDisabled\s+(\d)/mu.exec(live.stdout)?.[1];
  return {
    kind: "mac",
    ...(ac ? { acSleep: number(ac.sleep), autorestart: number(ac.autorestart) } : {}),
    ...(sections["Battery Power"] ? { batterySleep: number(sections["Battery Power"].sleep) } : {}),
    ...(live.ok ? { sleepDisabled: sleepDisabled === "1" } : {}),
    ...(battery.ok ? { hasBattery: /InternalBattery/u.test(battery.stdout) } : {}),
  };
}

/** Remote Login without sudo: launchd's enabled override for sshd, or launchd listening on port 22. */
export function remoteLoginFrom(disabled: Ran, netstat: Ran): boolean | undefined {
  const override = /"com\.openssh\.sshd"\s*=>\s*(enabled|disabled|true|false)/u.exec(disabled.stdout)?.[1];
  if (override === "enabled" || override === "false") return true;
  if (netstat.ok && /^tcp\S*\s+\S+\s+\S+\s+(?:\*|0\.0\.0\.0|::)[.:]22\s+\S+\s+LISTEN/mu.test(netstat.stdout)) return true;
  if (disabled.ok || netstat.ok) return false;
  return undefined;
}

async function probeMacRestart(): Promise<MacRestartProbe> {
  const [vault, arm, version, disabled, netstat, autoLogin] = await Promise.all([
    run("fdesetup", ["status"]),
    run("sysctl", ["-n", "hw.optional.arm64"]),
    run("sw_vers", ["-productVersion"]),
    run("launchctl", ["print-disabled", "system"]),
    run("netstat", ["-an", "-p", "tcp"]),
    run("defaults", ["read", "/Library/Preferences/com.apple.loginwindow", "autoLoginUser"]),
  ]);
  const fileVault = /FileVault is On/u.test(vault.stdout) ? true : /FileVault is Off/u.test(vault.stdout) ? false : undefined;
  const major = Number.parseInt(version.stdout.trim(), 10);
  const missingKey = /does not exist|Could not find/u.test(autoLogin.stderr);
  return {
    kind: "mac",
    user: userInfo().username,
    ...(fileVault !== undefined ? { fileVault } : {}),
    ...(arm.ok ? { appleSilicon: arm.stdout.trim() === "1" } : {}),
    ...(Number.isInteger(major) ? { macosMajor: major } : {}),
    ...(() => { const on = remoteLoginFrom(disabled, netstat); return on === undefined ? {} : { remoteLogin: on }; })(),
    ...(autoLogin.ok ? { autoLoginUser: autoLogin.stdout.trim() || null } : missingKey ? { autoLoginUser: null } : {}),
  };
}

async function probeMacUpdates(): Promise<UpdatesProbe> {
  const read = await run("defaults", ["read", "/Library/Preferences/com.apple.SoftwareUpdate", "AutomaticallyInstallMacOSUpdates"]);
  if (read.ok) return { kind: "mac", autoInstall: read.stdout.trim() === "1" };
  return { kind: "mac", ...(/does not exist|Could not find/u.test(read.stderr) ? { autoInstall: null } : {}) };
}

// ---- Power and updates (Linux) ----------------------------------------------------------------------------

/** logind's settings: the main file, then its drop-ins in order, the last word winning. */
export function parseLogind(texts: string[]): Record<string, string> {
  const settings: Record<string, string> = {};
  for (const text of texts)
    for (const line of text.split("\n")) {
      const setting = /^\s*(HandleLidSwitch|HandleLidSwitchExternalPower|IdleAction)\s*=\s*(\S+)/u.exec(line);
      if (setting) settings[setting[1]!] = setting[2]!;
    }
  return settings;
}

function dropIns(dir: string): string[] {
  try { return readdirSync(dir).filter((name) => name.endsWith(".conf")).sort().map((name) => join(dir, name)); } catch { return []; }
}

async function probeLinuxPower(): Promise<LinuxPowerProbe> {
  const names = ["sleep.target", "suspend.target", "hibernate.target", "hybrid-sleep.target"];
  const enabled = await run("systemctl", ["is-enabled", ...names]);
  const states = enabled.stdout.trim().split("\n");
  const targets: Record<string, string> = {};
  if (states.length === names.length) names.forEach((name, index) => { targets[name] = states[index]!.trim(); });
  const files = ["/etc/systemd/logind.conf", ...dropIns("/usr/lib/systemd/logind.conf.d"), ...dropIns("/etc/systemd/logind.conf.d")];
  const logind = parseLogind(files.map((path) => readText(path) ?? ""));
  const lidSwitch = logind.HandleLidSwitch ?? "suspend";
  const hasBattery = (() => {
    try {
      return readdirSync("/sys/class/power_supply").some((name) => readText(join("/sys/class/power_supply", name, "type"))?.trim() === "Battery");
    } catch { return undefined; }
  })();
  const gnome = (key: string) => run("gsettings", ["get", "org.gnome.settings-daemon.plugins.power", key]);
  const [gsettings, gnomeTimeout] = findOnPath("gsettings")
    ? await Promise.all([gnome("sleep-inactive-ac-type"), gnome("sleep-inactive-ac-timeout")])
    : [undefined, undefined];
  // `uint32 0` or `0`: GNOME reads a timeout of 0 as never.
  const timeout = gnomeTimeout?.ok ? Number(/(\d+)\s*$/u.exec(gnomeTimeout.stdout.trim())?.[1]) : Number.NaN;
  return {
    kind: "linux",
    targets,
    idleAction: logind.IdleAction ?? "ignore",
    lidSwitch,
    lidSwitchExternalPower: logind.HandleLidSwitchExternalPower ?? lidSwitch,
    ...(hasBattery !== undefined ? { hasBattery } : {}),
    ...(gsettings?.ok ? { gnomeAcSleep: gsettings.stdout.trim().replace(/^'|'$/gu, "") } : {}),
    ...(Number.isInteger(timeout) ? { gnomeAcTimeout: timeout } : {}),
  };
}

function probeLinuxUpdates(): UpdatesProbe {
  const dir = "/etc/apt/apt.conf.d";
  if (!existsSync(dir)) return { kind: "linux", autoReboot: null };
  let reboot = false;
  // apt reads every file in the folder in name order (50unattended-upgrades has no extension).
  for (const path of readdirSafe(dir).map((name) => join(dir, name)))
    for (const line of (readText(path) ?? "").split("\n")) {
      const setting = /^\s*Unattended-Upgrade::Automatic-Reboot\s+"(true|false)"/u.exec(line);
      if (setting) reboot = setting[1] === "true";
    }
  return { kind: "linux", autoReboot: reboot };
}

function readdirSafe(dir: string): string[] {
  try { return readdirSync(dir).sort(); } catch { return []; }
}

// ---- Agent sign-ins ---------------------------------------------------------------------------------------

/** What Claude Code signs in with besides its own OAuth login and a `claude setup-token` token. */
const CLAUDE_OTHER = CLAUDE_CREDENTIAL_ENV.filter((name) => name !== "CLAUDE_CODE_OAUTH_TOKEN");

/** An OAuth blob's dates and plan, and nothing else: the tokens stay in this function. */
export function oauthDates(raw: string): { refreshExpiresAt?: number; subscription?: string } | undefined {
  try {
    const doc = JSON.parse(raw) as { claudeAiOauth?: Record<string, unknown> };
    const oauth = doc.claudeAiOauth;
    if (!oauth || typeof oauth !== "object" || typeof oauth.accessToken !== "string") return undefined;
    return {
      ...(typeof oauth.refreshTokenExpiresAt === "number" ? { refreshExpiresAt: oauth.refreshTokenExpiresAt } : {}),
      ...(typeof oauth.subscriptionType === "string" ? { subscription: oauth.subscriptionType } : {}),
    };
  } catch {
    return undefined;
  }
}

async function probeClaude(platform: NodeJS.Platform, serviceNames: string[]): Promise<ClaudeProbe> {
  const configDir = process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude");
  const tokenIn: ClaudeProbe["tokenIn"] = [];
  if (serviceNames.includes("CLAUDE_CODE_OAUTH_TOKEN")) tokenIn.push("service");
  let settingsEnv: Record<string, unknown> = {};
  let apiKeyHelper = false;
  try {
    const settings = JSON.parse(readFileSync(join(configDir, "settings.json"), "utf8")) as { env?: unknown; apiKeyHelper?: unknown };
    if (settings.env && typeof settings.env === "object") settingsEnv = settings.env as Record<string, unknown>;
    apiKeyHelper = Boolean(settings.apiKeyHelper);
  } catch { /* no settings file is the ordinary case */ }
  if (settingsEnv.CLAUDE_CODE_OAUTH_TOKEN) tokenIn.push("settings");
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN) tokenIn.push("shell");
  const other =
    CLAUDE_OTHER.find((name) => serviceNames.includes(name) || settingsEnv[name]) ??
    (apiKeyHelper ? "an apiKeyHelper (settings.json)" : undefined);
  let unreadable = false;
  let oauth: ClaudeProbe["oauth"] = null;
  // The keychain first, as Claude Code reads it; the file is where it lives off macOS.
  if (platform === "darwin") {
    const read = await run("security", ["find-generic-password", "-s", "Claude Code-credentials", "-w"]);
    const dates = read.ok ? oauthDates(read.stdout.trim()) : undefined;
    if (dates) oauth = { source: "keychain", ...dates };
    else if (!read.ok && read.code !== 44) unreadable = true;
  }
  if (!oauth) {
    const raw = readText(join(configDir, ".credentials.json"));
    const dates = raw === undefined ? undefined : oauthDates(raw);
    if (dates) {
      oauth = { source: "file", ...dates };
      unreadable = false;
    }
  }
  return { tokenIn, ...(other ? { otherCredential: other } : {}), oauth, ...(unreadable ? { unreadable } : {}) };
}

function probeCodex(serviceNames: string[]): CodexProbe {
  const inService = CODEX_CREDENTIAL_ENV.find((name) => serviceNames.includes(name));
  const inShell = CODEX_CREDENTIAL_ENV.find((name) => process.env[name]);
  const env = inService ? { name: inService, in: "service" as const } : inShell ? { name: inShell, in: "shell" as const } : undefined;
  const path = join(process.env.CODEX_HOME?.trim() || join(homedir(), ".codex"), "auth.json");
  const raw = readText(path);
  if (raw === undefined) return { ...(env ? { env } : {}), file: existsSync(path) ? undefined : null, ...(existsSync(path) ? { unreadable: true } : {}) };
  try {
    const doc = JSON.parse(raw) as { OPENAI_API_KEY?: unknown; tokens?: { access_token?: unknown }; last_refresh?: unknown };
    const lastRefresh = typeof doc.last_refresh === "string" ? Date.parse(doc.last_refresh) : Number.NaN;
    return {
      ...(env ? { env } : {}),
      file: {
        apiKey: typeof doc.OPENAI_API_KEY === "string" && doc.OPENAI_API_KEY.length > 0,
        chatgpt: typeof doc.tokens?.access_token === "string",
        ...(Number.isFinite(lastRefresh) ? { lastRefresh } : Number.isFinite(statMtime(path)) ? { lastRefresh: statMtime(path) } : {}),
      },
    };
  } catch {
    return { ...(env ? { env } : {}), unreadable: true };
  }
}

function statMtime(path: string): number {
  try { return statSync(path).mtimeMs; } catch { return Number.NaN; }
}

// ---- VPN --------------------------------------------------------------------------------------------------

async function probeVpn(platform: NodeJS.Platform): Promise<VpnProbe> {
  const app = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
  const bin = findOnPath("tailscale") ?? (platform === "darwin" && existsSync(app) ? app : undefined);
  if (!bin) return {};
  const status = await run(bin, ["status", "--json"]);
  try {
    const doc = JSON.parse(status.stdout) as { BackendState?: unknown; Self?: { Online?: unknown; DNSName?: unknown } };
    return {
      tailscale: {
        ...(typeof doc.BackendState === "string" ? { state: doc.BackendState } : {}),
        ...(typeof doc.Self?.Online === "boolean" ? { online: doc.Self.Online } : {}),
        ...(typeof doc.Self?.DNSName === "string" && doc.Self.DNSName ? { name: doc.Self.DNSName.replace(/\.$/u, "") } : {}),
      },
    };
  } catch {
    return { tailscale: null };
  }
}

// ---- The command --------------------------------------------------------------------------------------------

export async function gatherAwayProbes(command: string): Promise<AwayProbes> {
  const platform = process.platform;
  const home = homedir();
  const service = await probeService(platform, home);
  const names = await serviceEnvNames(service);
  const board = await probeBoard();
  const [remote, power, restart, updates, claude, vpn] = await Promise.all([
    probeRemote(board),
    platform === "darwin" ? probeMacPower() : platform === "linux" ? probeLinuxPower() : Promise.resolve(undefined),
    platform === "darwin" ? probeMacRestart() : Promise.resolve(undefined),
    platform === "darwin" ? probeMacUpdates() : platform === "linux" ? Promise.resolve(probeLinuxUpdates()) : Promise.resolve(undefined),
    probeClaude(platform, names),
    probeVpn(platform),
  ]);
  return {
    platform,
    now: Date.now(),
    command,
    service,
    board,
    remote,
    ...(power ? { power } : {}),
    ...(restart ? { restart } : {}),
    ...(updates ? { updates } : {}),
    claude,
    codex: probeCodex(names),
    vpn,
  };
}

/** `--away-check`: read, judge, print, exit. Never returns, and never starts or joins a board. */
export async function runAwayCheck(options: { command: string; json: boolean }): Promise<never> {
  try {
    const probes = await gatherAwayProbes(options.command);
    const checks = evaluateAway(probes);
    console.log(options.json ? awayJson(probes, checks) : renderAway(checks, { color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR }));
    process.exit(awayExitCode(checks));
  } catch (error) {
    console.error(`frizz: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}
