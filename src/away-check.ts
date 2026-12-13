/**
 * `--away-check`: will this machine still be reachable from a phone after you walk away from it?
 *
 * Someone who drives every thread from a phone, with the computer far away, needs to know BEFORE leaving
 * whether the board comes back after an idle sleep, a crash or a restart, and whether the agents' sign-ins
 * will still work when it does. Nothing else reports that, so this command reads it, changes nothing, and
 * says for each thing that is not right the exact command or setting that fixes it.
 *
 * It lives in the launcher, not the server, because the question matters most when the board is down.
 *
 * This file is the judgment and nothing else: every check is a pure function over what the probes read
 * (away-probes.ts), so each verdict is tested against fixtures without a Mac, a systemd or a keychain.
 * A probe that could not read something hands over `undefined`, and the check says "not checked" rather
 * than guessing in either direction.
 */

export type AwayStatus = "pass" | "warn" | "fail" | "info" | "skip";

export type AwayCheckId =
  | "service"
  | "board"
  | "remote"
  | "sleep"
  | "lid"
  | "power-loss"
  | "restart"
  | "updates"
  | "claude"
  | "codex"
  | "vpn";

export interface AwayCheck {
  id: AwayCheckId;
  status: AwayStatus;
  summary: string;
  /** What to run or change, one step per entry. Only on a check that is not a pass. */
  fix?: string[];
}

export type ServiceProbe =
  | {
      kind: "launchd";
      /** The LaunchAgent's plist path, and the launchd domain it loads into (`gui/<uid>`). */
      path: string;
      domain: string;
      label: string;
      installed: boolean;
      /** `launchctl print` found the job. Undefined when launchctl could not be asked. */
      loaded?: boolean;
      running?: boolean;
      pid?: number;
      lastExitCode?: number;
    }
  | {
      kind: "systemd";
      path: string;
      unit: string;
      user: string;
      installed: boolean;
      /** `systemctl --user is-enabled` / `is-active`, as printed. */
      enabled?: string;
      active?: string;
      /** `loginctl show-user --property=Linger --value`: "yes" or "no". */
      linger?: string;
    }
  | {
      kind: "schtasks";
      taskName: string;
      /** `schtasks /Query` found the task. Undefined when it could not be asked. */
      task?: boolean;
      /** The Startup-folder fallback `--install-service` writes when a task cannot be made. */
      startup: boolean;
    }
  | { kind: "unsupported"; platform: string };

/** `serving`: read only when the supervisor reports `failed`, whether the board's app still answers its health route. */
export type BoardProbe = { running: false } | { running: true; port: number; version?: string; state?: string; serving?: boolean };

export interface RemoteProbe {
  /** The saved setup (`cloud.json`), or null when there is none. */
  config: { hostname: string; via: string; serve: "relay" | "tunnel" | "external"; provider?: string } | null;
  /** What `https://<hostname>` answered from this machine, asked only while a board runs. `challenge`: it
   * came with a `WWW-Authenticate` header, a proxy asking for its own password rather than the board. */
  reach?: { status?: number; error?: string; challenge?: boolean };
}

export interface MacPowerProbe {
  kind: "mac";
  /** `sleep` minutes on the power adapter and on battery (`pmset -g custom`); 0 is never. */
  acSleep?: number;
  batterySleep?: number;
  /** `pmset -a disablesleep 1`: no sleep at all, a closed lid included. */
  sleepDisabled?: boolean;
  /** `autorestart` on the power adapter: start up again after a power failure. */
  autorestart?: number;
  hasBattery?: boolean;
}

export interface LinuxPowerProbe {
  kind: "linux";
  /** `systemctl is-enabled` of each sleep target: "masked" means it can never be entered. */
  targets: Record<string, string>;
  /** logind's settings, with its defaults applied. */
  idleAction?: string;
  lidSwitch?: string;
  lidSwitchExternalPower?: string;
  hasBattery?: boolean;
  /** GNOME's own idle suspend on the power adapter, when gsettings answered ("suspend", "nothing", …). */
  gnomeAcSleep?: string;
  /** Its idle timeout in seconds; 0 is never. */
  gnomeAcTimeout?: number;
}

export interface MacRestartProbe {
  kind: "mac";
  user: string;
  fileVault?: boolean;
  appleSilicon?: boolean;
  macosMajor?: number;
  /** System Settings › Sharing › Remote Login, read without sudo. */
  remoteLogin?: boolean;
  /** `autoLoginUser` from loginwindow, or null when none is set. */
  autoLoginUser?: string | null;
}

export type UpdatesProbe =
  /** `AutomaticallyInstallMacOSUpdates`: true, false, or null when the key is not set. */
  | { kind: "mac"; autoInstall?: boolean | null }
  /** unattended-upgrades' `Automatic-Reboot`: null when apt is not on this machine. */
  | { kind: "linux"; autoReboot?: boolean | null };

export interface ClaudeProbe {
  /** Where `CLAUDE_CODE_OAUTH_TOKEN` (a `claude setup-token` token) is set. Names only, never the value. */
  tokenIn: Array<"service" | "settings" | "shell">;
  /** Another credential Claude Code signs in with: an API key, a cloud route, an apiKeyHelper. */
  otherCredential?: string;
  /** The OAuth sign-in `claude auth login` saves, read for its dates only. Null when there is none. */
  oauth?: { source: "keychain" | "file"; refreshExpiresAt?: number; subscription?: string } | null;
  /** A store exists that could not be read, so "none" would be a guess. */
  unreadable?: boolean;
}

export interface CodexProbe {
  /** An API key variable Codex reads, and where it is set. */
  env?: { name: string; in: "service" | "shell" };
  /** `$CODEX_HOME/auth.json`, read for its shape only. Null when there is none. */
  file?: { apiKey: boolean; chatgpt: boolean; lastRefresh?: number } | null;
  unreadable?: boolean;
}

export interface VpnProbe {
  tailscale?: { state?: string; online?: boolean; name?: string } | null;
}

export interface AwayProbes {
  platform: NodeJS.Platform;
  now: number;
  /** How the person runs this launcher, for fixes that name it: `npx frizz` or `frizz-dev`. */
  command: string;
  service: ServiceProbe;
  board: BoardProbe;
  remote: RemoteProbe;
  power?: MacPowerProbe | LinuxPowerProbe;
  restart?: MacRestartProbe;
  updates?: UpdatesProbe;
  claude: ClaudeProbe;
  codex: CodexProbe;
  vpn: VpnProbe;
}

const DAY_MS = 86_400_000;
/** A Claude sign-in that lapses sooner than this is worth renewing before a trip. */
export const CLAUDE_EXPIRY_WARN_MS = 7 * DAY_MS;

/** One unit, house grammar (`40m`, `3h`, `29d`): a reading, not a countdown. */
export function spanLabel(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

function day(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function startBoard(probes: AwayProbes): string {
  const service = probes.service;
  if (service.kind === "launchd" && service.installed) return `launchctl kickstart ${service.domain}/${service.label}`;
  if (service.kind === "systemd" && service.installed) return `systemctl --user start ${service.unit}`;
  if (service.kind === "schtasks" && service.task) return `schtasks /Run /TN "${service.taskName}"`;
  return `${probes.command} --install-service`;
}

export function checkService(probes: AwayProbes): AwayCheck {
  const service = probes.service;
  const install = `${probes.command} --install-service`;
  if (service.kind === "unsupported")
    return { id: "service", status: "skip", summary: `not checked: --install-service has no service manager on ${service.platform}` };
  if (service.kind === "launchd") {
    if (!service.installed)
      return { id: "service", status: "fail", summary: "no login service: after a crash or a restart nothing starts Frizz again", fix: [install] };
    if (service.loaded === undefined)
      return { id: "service", status: "skip", summary: `${service.path} exists, but launchctl could not be asked whether it is loaded` };
    if (!service.loaded)
      return {
        id: "service",
        status: "fail",
        summary: `${service.label} is installed but not loaded, so it will not start Frizz`,
        fix: [`launchctl bootstrap ${service.domain} ${quotePath(service.path)}`, `or reinstall it: ${install}`],
      };
    // The service's launcher joins a board that is already running and exits 0, which launchd does not
    // restart, so a board started by hand before it keeps running with nothing to restart it on a crash.
    if (!service.running && probes.board.running)
      return {
        id: "service",
        status: "warn",
        summary: `${service.label} is loaded, but the running board was not started by it, so a crash is not restarted until your next login`,
        fix: [`${probes.command} --stop`, `then: launchctl kickstart ${service.domain}/${service.label}`],
      };
    const state = service.running
      ? `running${service.pid ? `, pid ${service.pid}` : ""}`
      : `not running${service.lastExitCode !== undefined ? `, last exit code ${service.lastExitCode}` : ""}`;
    return { id: "service", status: "pass", summary: `launchd agent ${service.label} is loaded (${state}); starts Frizz at login, restarts it on a crash` };
  }
  if (service.kind === "systemd") {
    if (!service.installed)
      return { id: "service", status: "fail", summary: "no systemd user unit: after a crash or a restart nothing starts Frizz again", fix: [install] };
    if (service.enabled !== undefined && service.enabled !== "enabled")
      return {
        id: "service",
        status: "fail",
        summary: `${service.unit} is installed but ${service.enabled}, so it will not start Frizz`,
        fix: [`systemctl --user enable --now ${service.unit}`],
      };
    if (service.linger !== undefined && service.linger !== "yes")
      return {
        id: "service",
        status: "fail",
        summary: `${service.unit} is enabled, but without lingering it starts only once you log in, and logging out stops it`,
        fix: [`sudo loginctl enable-linger ${service.user}`],
      };
    if (service.enabled === undefined)
      return { id: "service", status: "skip", summary: `${service.path} exists, but systemctl could not be asked whether it is enabled` };
    // As on launchd: a board started by hand before the unit is not the unit's, and Restart=on-failure
    // does not cover it.
    if (service.active !== undefined && service.active !== "active" && probes.board.running)
      return {
        id: "service",
        status: "warn",
        summary: `${service.unit} is enabled, but the running board was not started by it, so a crash is not restarted`,
        fix: [`${probes.command} --stop`, `then: systemctl --user start ${service.unit}`],
      };
    return {
      id: "service",
      status: "pass",
      summary: `systemd user unit ${service.unit} is enabled (${service.active ?? "state unknown"})${service.linger === "yes" ? " and lingers, so it starts at boot" : ""}`,
    };
  }
  if (service.task)
    return { id: "service", status: "pass", summary: `scheduled task "${service.taskName}" starts Frizz at sign-in` };
  if (service.startup)
    return {
      id: "service",
      status: "warn",
      summary: "Frizz starts from the Startup folder at sign-in, which does not restart it after a crash",
      fix: [`try a scheduled task instead: ${install}`],
    };
  if (service.task === undefined)
    return { id: "service", status: "skip", summary: "schtasks could not be asked whether Frizz's task exists" };
  return { id: "service", status: "fail", summary: "no sign-in task: after a crash or a restart nothing starts Frizz again", fix: [install] };
}

export function checkBoard(probes: AwayProbes): AwayCheck {
  const board = probes.board;
  if (!board.running)
    return { id: "board", status: "fail", summary: "Frizz is not running on this machine", fix: [startBoard(probes)] };
  const version = board.version ? `, version ${board.version}` : "";
  // `failed` is the supervisor's last action, which can be an update that failed while the release before it
  // keeps serving. Only a board whose app no longer answers is down, and then the supervisor's own page is
  // the way back: `--stop` asks the app, which is gone.
  if (board.state === "failed" && board.serving === false)
    return {
      id: "board",
      status: "fail",
      summary: `Frizz's supervisor runs on 127.0.0.1:${board.port}${version}, but the board itself is down after a failed start`,
      fix: [`open http://127.0.0.1:${board.port} and choose Restart Frizz`],
    };
  if (board.state === "failed")
    return {
      id: "board",
      status: "warn",
      summary: `running on 127.0.0.1:${board.port}${version}, but its last update or restart failed`,
      fix: [`open http://127.0.0.1:${board.port} to read what failed`],
    };
  if (board.state && board.state !== "ready")
    return { id: "board", status: "warn", summary: `running on 127.0.0.1:${board.port}${version}, but ${board.state}` };
  return { id: "board", status: "pass", summary: `running on 127.0.0.1:${board.port}${version}` };
}

/**
 * Did the BOARD answer the probe of its control route, and serve that name, rather than whatever stands in
 * front of it? The probe carries no session, and a board that serves the name refuses it with a bare 401
 * (restart-supervisor.ts handleControl). Anything else is not that: a 403 is the board refusing a Host it
 * does not serve, so a phone would get a forbidden page; a 200 with no session is some other page; a 401
 * with `WWW-Authenticate` is a proxy's own password; and the relay's 404 for a name it does not serve, its
 * 502 for a board that is not connected, Cloudflare's 530 and a proxy's 5xx are the carrier.
 */
export function boardAnswered(reach: RemoteProbe["reach"]): boolean {
  return reach?.status === 401 && !reach.challenge;
}

export function checkRemote(probes: AwayProbes): AwayCheck {
  const config = probes.remote.config;
  if (!config)
    return {
      id: "remote",
      status: "fail",
      summary: "no remote access is saved, so the board answers on this machine only",
      fix: ["press R in the terminal running Frizz to set up a frizz.sh subdomain, a Cloudflare Tunnel, Tailscale or your own proxy"],
    };
  const named = `https://${config.hostname} (${config.via})`;
  if (!probes.board.running)
    return { id: "remote", status: "warn", summary: `${named} is saved, but the board is not running, so it was not tried` };
  const reach = probes.remote.reach;
  if (boardAnswered(reach))
    return { id: "remote", status: "pass", summary: `${named} reaches the board right now (HTTP 401)` };
  const why = reach?.status !== undefined ? `HTTP ${reach.status}${reach.challenge ? " asking for a password" : ""}` : reach?.error ?? "no answer";
  const fix =
    config.serve === "relay"
      ? ["the board reconnects to the relay on its own; if it stays down, restart Frizz", `check the relay from here: curl -sI https://${config.hostname}`]
      : config.serve === "tunnel"
        ? ["the board runs cloudflared itself; restart Frizz, then read its log for the tunnel's error"]
        : config.provider === "tailscale"
          ? [`tailscale serve status (it should proxy to http://127.0.0.1:${probes.board.port})`]
          : [`check that your proxy forwards https://${config.hostname} to http://127.0.0.1:${probes.board.port}`];
  return { id: "remote", status: "fail", summary: `${named} does not reach the board from here (${why})`, fix };
}

export function checkSleep(probes: AwayProbes): AwayCheck {
  const power = probes.power;
  if (!power) return { id: "sleep", status: "skip", summary: `not checked on ${probes.platform}` };
  if (power.kind === "mac") {
    if (power.sleepDisabled) return { id: "sleep", status: "pass", summary: "sleep is disabled system-wide (disablesleep)" };
    if (power.acSleep === undefined) return { id: "sleep", status: "skip", summary: "pmset did not report the sleep timer" };
    if (power.acSleep === 0) return { id: "sleep", status: "pass", summary: "never sleeps on the power adapter (sleep 0)" };
    return {
      id: "sleep",
      status: "fail",
      summary: `sleeps after ${power.acSleep}m idle on the power adapter; Frizz keeps it awake only while an agent is working`,
      fix: [
        "sudo pmset -c sleep 0",
        power.hasBattery
          ? "or System Settings › Battery › Options › Prevent automatic sleeping on power adapter when the display is off"
          : "or System Settings › Energy › Prevent automatic sleeping when the display is off",
      ],
    };
  }
  const targets = Object.entries(power.targets);
  if (targets.length > 0 && targets.every(([, state]) => state === "masked"))
    return { id: "sleep", status: "pass", summary: "every sleep target is masked, so nothing can suspend it" };
  const mask = "sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target";
  if (power.gnomeAcSleep && power.gnomeAcSleep !== "nothing" && power.gnomeAcSleep !== "blank" && power.gnomeAcTimeout !== 0)
    return {
      id: "sleep",
      status: "fail",
      summary: `GNOME will ${power.gnomeAcSleep} it when idle on the power adapter; Frizz holds it awake only while an agent is working`,
      fix: ["gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'nothing'", `or rule sleep out entirely: ${mask}`],
    };
  if (power.idleAction && power.idleAction !== "ignore" && power.idleAction !== "lock")
    return {
      id: "sleep",
      status: "fail",
      summary: `logind's IdleAction is ${power.idleAction}`,
      fix: ["set IdleAction=ignore in /etc/systemd/logind.conf, then: sudo systemctl restart systemd-logind", `or: ${mask}`],
    };
  return {
    id: "sleep",
    status: "warn",
    summary: "nothing here suspends it when idle, but sleep is still allowed (a desktop's own power settings were not all read)",
    fix: [mask],
  };
}

/** Only for a machine with a battery: a lid, and a power adapter someone can unplug. */
export function checkLid(probes: AwayProbes): AwayCheck | undefined {
  const power = probes.power;
  if (!power?.hasBattery) return undefined;
  if (power.kind === "mac") {
    if (power.sleepDisabled) return { id: "lid", status: "pass", summary: "a closed lid does not sleep it (disablesleep is on)" };
    return {
      id: "lid",
      status: "warn",
      summary: "closing the lid sleeps this Mac unless an external display is connected; leave it open and plugged in",
      fix: ["or keep it awake with the lid closed: sudo pmset -a disablesleep 1 (undo: sudo pmset -a disablesleep 0)"],
    };
  }
  const targets = Object.values(power.targets);
  if (targets.length > 0 && targets.every((state) => state === "masked"))
    return { id: "lid", status: "pass", summary: "a closed lid cannot suspend it (the sleep targets are masked)" };
  const quiet = (action: string | undefined) => action === "ignore" || action === "lock";
  if (quiet(power.lidSwitchExternalPower) && quiet(power.lidSwitch))
    return { id: "lid", status: "pass", summary: "logind ignores the lid on battery and on the power adapter" };
  return {
    id: "lid",
    status: "warn",
    summary: `closing the lid ${power.lidSwitchExternalPower ?? "suspend"}s it on the power adapter (logind)`,
    fix: ["set HandleLidSwitch=ignore and HandleLidSwitchExternalPower=ignore in /etc/systemd/logind.conf, then: sudo systemctl restart systemd-logind"],
  };
}

/** Only for a machine without a battery, which a power cut turns off. */
export function checkPowerLoss(probes: AwayProbes): AwayCheck | undefined {
  const power = probes.power;
  if (!power || power.hasBattery !== false) return undefined;
  if (power.kind === "linux")
    return { id: "power-loss", status: "skip", summary: "not checked: starting again after a power cut is a firmware (BIOS/UEFI) setting" };
  if (power.autorestart === undefined) return { id: "power-loss", status: "skip", summary: "pmset did not report autorestart" };
  if (power.autorestart > 0) return { id: "power-loss", status: "pass", summary: "starts up again after a power failure (autorestart)" };
  return {
    id: "power-loss",
    status: "warn",
    summary: "stays off after a power failure",
    fix: ["sudo pmset -a autorestart 1", "or System Settings › Energy › Start up automatically after a power failure"],
  };
}

/** The first macOS release that unlocks FileVault over SSH, on Apple silicon. */
export const FILEVAULT_SSH_UNLOCK_MACOS = 26;

export function checkRestart(probes: AwayProbes): AwayCheck {
  const restart = probes.restart;
  if (!restart) {
    if (probes.platform === "linux")
      return { id: "restart", status: "skip", summary: "not checked: a disk that asks for a passphrase at boot would stop a restart before Frizz starts" };
    return { id: "restart", status: "skip", summary: `not checked on ${probes.platform}` };
  }
  if (restart.fileVault === undefined) return { id: "restart", status: "skip", summary: "fdesetup did not say whether FileVault is on" };
  // An unlock over SSH gets past FileVault but logs nobody in: the Mac goes on to the login window, and the
  // login service is a LaunchAgent, which starts only with a login (apple_ssh_and_filevault(7)). So FileVault
  // always waits for someone; the SSH unlock is only how they can do it from the same network.
  if (restart.fileVault) {
    const sshUnlock = restart.appleSilicon === true && (restart.macosMajor ?? 0) >= FILEVAULT_SSH_UNLOCK_MACOS;
    const ssh =
      !sshUnlock ? "" :
      restart.remoteLogin ? "; from the same network, Remote Login can unlock it over SSH, then Screen Sharing can log in" :
      restart.remoteLogin === undefined ? " (Remote Login could not be read)" : "";
    const fix = ["when you restart it yourself, use sudo fdesetup authrestart: it restarts at once and comes back past the unlock screen"];
    if (sshUnlock && restart.remoteLogin === false)
      fix.push("to unlock it over SSH from the same network: System Settings › General › Sharing › Remote Login, then log in with Screen Sharing");
    return {
      id: "restart",
      status: "warn",
      summary: `FileVault is on: after a restart this Mac waits at the unlock screen, and Frizz starts only once someone unlocks it and logs in${ssh}`,
      fix,
    };
  }
  if (restart.autoLoginUser === undefined)
    return { id: "restart", status: "skip", summary: "FileVault is off; whether this Mac logs in by itself could not be read" };
  if (restart.autoLoginUser === restart.user)
    return { id: "restart", status: "pass", summary: `FileVault is off and this Mac logs ${restart.user} in by itself, so the login service starts after a restart` };
  return {
    id: "restart",
    status: "warn",
    summary: "after a restart this Mac waits at the login window, and the login service starts Frizz only once you log in",
    fix: [`System Settings › Users & Groups › Automatically log in as ${restart.user}`],
  };
}

export function checkUpdates(probes: AwayProbes): AwayCheck {
  const updates = probes.updates;
  if (!updates) return { id: "updates", status: "skip", summary: `not checked on ${probes.platform}` };
  if (updates.kind === "mac") {
    if (updates.autoInstall === undefined) return { id: "updates", status: "skip", summary: "the software update settings could not be read" };
    if (updates.autoInstall === null) return { id: "updates", status: "info", summary: "automatic macOS installs are not set here, so macOS's default applies" };
    if (!updates.autoInstall) return { id: "updates", status: "pass", summary: "macOS updates are not installed automatically" };
    return {
      id: "updates",
      status: "warn",
      summary: "macOS installs updates by itself, and an install restarts the Mac",
      fix: ["System Settings › General › Software Update › Automatic updates › turn off Install macOS updates"],
    };
  }
  if (updates.autoReboot === undefined) return { id: "updates", status: "skip", summary: "unattended-upgrades' settings could not be read" };
  if (updates.autoReboot === null) return { id: "updates", status: "skip", summary: "not checked: no apt here, and other updaters are not read" };
  if (!updates.autoReboot) return { id: "updates", status: "pass", summary: "unattended-upgrades does not reboot by itself" };
  return {
    id: "updates",
    status: "warn",
    summary: "unattended-upgrades reboots the machine after an update",
    fix: ['set Unattended-Upgrade::Automatic-Reboot "false"; in /etc/apt/apt.conf.d/50unattended-upgrades'],
  };
}

const SETTINGS_TOKEN_FIX = 'claude setup-token, then put the token under "env" as "CLAUDE_CODE_OAUTH_TOKEN" in ~/.claude/settings.json';

export function checkClaude(probes: AwayProbes): AwayCheck {
  const claude = probes.claude;
  const lasting = claude.tokenIn.find((where) => where !== "shell");
  if (lasting)
    return {
      id: "claude",
      status: "pass",
      summary: `long-lived token (CLAUDE_CODE_OAUTH_TOKEN in ${lasting === "service" ? "the login service's environment" : "~/.claude/settings.json"}); its expiry cannot be read, and one from claude setup-token lasts a year`,
    };
  if (claude.tokenIn.includes("shell"))
    return {
      id: "claude",
      status: "warn",
      summary: "CLAUDE_CODE_OAUTH_TOKEN is set in this shell only, so a board the login service starts will not have it",
      fix: ['put it under "env" as "CLAUDE_CODE_OAUTH_TOKEN" in ~/.claude/settings.json'],
    };
  if (claude.otherCredential)
    return { id: "claude", status: "pass", summary: `signs in with ${claude.otherCredential}, which does not lapse on a timer` };
  const oauth = claude.oauth;
  if (oauth) {
    const where = oauth.source === "keychain" ? "login keychain" : "~/.claude/.credentials.json";
    if (oauth.refreshExpiresAt === undefined)
      return { id: "claude", status: "pass", summary: `signed in with claude auth login (${where}); no expiry is recorded` };
    const left = oauth.refreshExpiresAt - probes.now;
    if (left <= 0)
      return {
        id: "claude",
        status: "fail",
        summary: `the sign-in in the ${where} expired on ${day(oauth.refreshExpiresAt)}`,
        fix: ["claude auth login", `or, for a token that lasts a year: ${SETTINGS_TOKEN_FIX}`],
      };
    if (left < CLAUDE_EXPIRY_WARN_MS)
      return {
        id: "claude",
        status: "warn",
        summary: `the sign-in in the ${where} expires on ${day(oauth.refreshExpiresAt)}, in ${spanLabel(left)}`,
        fix: ["sign in again before you leave: claude auth login", `or, for a token that lasts a year: ${SETTINGS_TOKEN_FIX}`],
      };
    return { id: "claude", status: "pass", summary: `signed in with claude auth login (${where}), good until ${day(oauth.refreshExpiresAt)} (${spanLabel(left)})` };
  }
  if (claude.unreadable) return { id: "claude", status: "skip", summary: "Claude's sign-in exists but could not be read" };
  return { id: "claude", status: "info", summary: "Claude is not signed in on this machine", fix: ["claude auth login"] };
}

export function checkCodex(probes: AwayProbes): AwayCheck {
  const codex = probes.codex;
  if (codex.env?.in === "service") return { id: "codex", status: "pass", summary: `signs in with ${codex.env.name} from the login service's environment` };
  if (codex.file?.apiKey) return { id: "codex", status: "pass", summary: "signs in with an API key saved by codex login, which does not lapse on a timer" };
  if (codex.env)
    return {
      id: "codex",
      status: "warn",
      summary: `${codex.env.name} is set in this shell only, so a board the login service starts will not have it`,
      fix: [`save it for Codex: printenv ${codex.env.name} | codex login --with-api-key`],
    };
  if (codex.file?.chatgpt) {
    const renewed = codex.file.lastRefresh !== undefined ? `, last renewed ${spanLabel(probes.now - codex.file.lastRefresh)} ago` : "";
    return { id: "codex", status: "pass", summary: `signed in with ChatGPT${renewed}` };
  }
  if (codex.unreadable) return { id: "codex", status: "skip", summary: "Codex's sign-in exists but could not be read" };
  return { id: "codex", status: "info", summary: "Codex is not signed in on this machine" };
}

export function checkVpn(probes: AwayProbes): AwayCheck {
  const tailscale = probes.vpn.tailscale;
  if (tailscale === undefined) return { id: "vpn", status: "info", summary: "Tailscale is not installed" };
  if (tailscale === null) return { id: "vpn", status: "info", summary: "Tailscale is installed, but its status could not be read" };
  if (tailscale.state === "Running")
    return { id: "vpn", status: "info", summary: `Tailscale is connected${tailscale.name ? ` as ${tailscale.name}` : ""}${tailscale.online === false ? ", but reports itself offline" : ""}` };
  return { id: "vpn", status: "info", summary: `Tailscale is installed but ${tailscale.state ? tailscale.state.toLowerCase() : "not connected"}` };
}

/** Every check, in the order a person fixes them: what brings Frizz back, what reaches it, what keeps it up, what it signs in with. */
export function evaluateAway(probes: AwayProbes): AwayCheck[] {
  return [
    checkService(probes),
    checkBoard(probes),
    checkRemote(probes),
    checkSleep(probes),
    checkLid(probes),
    checkPowerLoss(probes),
    checkRestart(probes),
    checkUpdates(probes),
    checkClaude(probes),
    checkCodex(probes),
    checkVpn(probes),
  ].filter((check): check is AwayCheck => check !== undefined);
}

export function awayExitCode(checks: AwayCheck[]): number {
  return checks.some((check) => check.status === "fail") ? 1 : 0;
}

const STATUS_COLOR: Record<AwayStatus, string> = { pass: "32", warn: "33", fail: "31", info: "36", skip: "2" };

export function renderAway(checks: AwayCheck[], options: { color?: boolean } = {}): string {
  const width = Math.max(...checks.map((check) => check.id.length));
  const paint = (status: AwayStatus) => {
    const word = status.padEnd(4);
    return options.color ? `\x1b[${STATUS_COLOR[status]}m${word}\x1b[0m` : word;
  };
  const lines: string[] = [];
  for (const check of checks) {
    lines.push(`${paint(check.status)}  ${check.id.padEnd(width)}  ${check.summary}`);
    for (const step of check.fix ?? []) lines.push(`${" ".repeat(width + 8)}fix: ${step}`);
  }
  const count = (status: AwayStatus) => checks.filter((check) => check.status === status).length;
  const failed = count("fail");
  const warned = count("warn");
  lines.push("");
  lines.push(
    failed + warned === 0
      ? "Nothing found that would keep this machine from coming back. Nothing was changed."
      : `${failed} failed, ${warned} ${warned === 1 ? "warning" : "warnings"}. Nothing was changed.`,
  );
  return lines.join("\n");
}

export function awayJson(probes: Pick<AwayProbes, "platform">, checks: AwayCheck[]): string {
  return JSON.stringify({ ok: awayExitCode(checks) === 0, platform: probes.platform, checks }, null, 2);
}

function quotePath(path: string): string {
  return /^[\w@%+=:,./-]+$/u.test(path) ? path : `'${path.replace(/'/gu, `'\\''`)}'`;
}
