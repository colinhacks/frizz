import assert from "node:assert/strict";
import test from "node:test";
import {
  awayExitCode,
  boardAnswered,
  checkBoard,
  checkClaude,
  checkCodex,
  checkLid,
  checkPowerLoss,
  checkRemote,
  checkRestart,
  checkService,
  checkSleep,
  checkUpdates,
  evaluateAway,
  spanLabel,
  type AwayProbes,
} from "./away-check.ts";
import { oauthDates, parseLaunchctlPrint, parseLogind, parsePmsetCustom, remoteLoginFrom } from "./away-probes.ts";
import { parseCliArgs } from "./launcher.ts";

// The verdicts, not the words: every assertion here is on a status, an id or whether a fix is offered.

const NOW = Date.UTC(2026, 11, 13);
const DAY = 86_400_000;

function mac(overrides: Partial<AwayProbes> = {}): AwayProbes {
  return {
    platform: "darwin",
    now: NOW,
    command: "npx frizz",
    service: { kind: "launchd", path: "/Users/a/Library/LaunchAgents/sh.frizz.board.plist", domain: "gui/501", label: "sh.frizz.board", installed: true, loaded: true, running: true, pid: 4 },
    board: { running: true, port: 9393, version: "0.15.95", state: "ready" },
    remote: { config: { hostname: "abc.frizz.sh", via: "frizz.sh", serve: "relay" }, reach: { status: 401 } },
    power: { kind: "mac", acSleep: 0, batterySleep: 0, sleepDisabled: false, hasBattery: false, autorestart: 1 },
    restart: { kind: "mac", user: "a", fileVault: false, appleSilicon: true, macosMajor: 26, remoteLogin: true, autoLoginUser: "a" },
    updates: { kind: "mac", autoInstall: false },
    claude: { tokenIn: [], oauth: { source: "keychain", refreshExpiresAt: NOW + 30 * DAY } },
    codex: { file: null },
    vpn: {},
    ...overrides,
  };
}

const statuses = (probes: AwayProbes) => Object.fromEntries(evaluateAway(probes).map((check) => [check.id, check.status]));

test("a desktop Mac set up for leaving passes every check and exits 0", () => {
  const checks = evaluateAway(mac());
  assert.deepEqual(checks.filter((check) => check.status === "fail" || check.status === "warn"), []);
  assert.equal(awayExitCode(checks), 0);
  // A desktop gets the power-cut check and no lid check; a laptop the other way round.
  assert.ok(checks.some((check) => check.id === "power-loss"));
  assert.ok(!checks.some((check) => check.id === "lid"));
  const laptop = evaluateAway(mac({ power: { kind: "mac", acSleep: 0, sleepDisabled: false, hasBattery: true } }));
  assert.ok(laptop.some((check) => check.id === "lid"));
  assert.ok(!laptop.some((check) => check.id === "power-loss"));
});

test("any failed check makes the exit code non-zero; warnings alone do not", () => {
  assert.equal(awayExitCode([{ id: "sleep", status: "warn", summary: "" }]), 0);
  assert.equal(awayExitCode([{ id: "sleep", status: "warn", summary: "" }, { id: "board", status: "fail", summary: "" }]), 1);
});

test("every check that is not a pass, info or skip offers a fix", () => {
  const broken = mac({
    service: { kind: "launchd", path: "/p", domain: "gui/501", label: "sh.frizz.board", installed: false },
    board: { running: false },
    remote: { config: null },
    power: { kind: "mac", acSleep: 10, sleepDisabled: false, hasBattery: true },
    restart: { kind: "mac", user: "a", fileVault: true, appleSilicon: false, macosMajor: 15 },
    updates: { kind: "mac", autoInstall: true },
    claude: { tokenIn: [], oauth: { source: "file", refreshExpiresAt: NOW - DAY } },
    codex: { env: { name: "OPENAI_API_KEY", in: "shell" }, file: null },
  });
  const checks = evaluateAway(broken);
  for (const check of checks)
    if (check.status === "fail" || check.status === "warn") assert.ok(check.fix && check.fix.length > 0, `${check.id} has no fix`);
  assert.equal(awayExitCode(checks), 1);
});

test("service: missing and unloaded fail, an unreadable launchctl is not a guess", () => {
  assert.equal(checkService(mac({ service: { kind: "launchd", path: "/p", domain: "gui/1", label: "l", installed: false } })).status, "fail");
  assert.equal(checkService(mac({ service: { kind: "launchd", path: "/p", domain: "gui/1", label: "l", installed: true, loaded: false } })).status, "fail");
  assert.equal(checkService(mac({ service: { kind: "launchd", path: "/p", domain: "gui/1", label: "l", installed: true } })).status, "skip");
  const idle = { kind: "launchd" as const, path: "/p", domain: "gui/1", label: "l", installed: true, loaded: true, running: false, lastExitCode: 0 };
  assert.equal(checkService(mac({ service: idle, board: { running: false } })).status, "pass");
});

test("service: a board started by hand beside an idle service has nothing to restart it on a crash", () => {
  // The service's launcher joined that board and exited 0, which neither launchd nor systemd restarts.
  const idle = { kind: "launchd" as const, path: "/p", domain: "gui/1", label: "l", installed: true, loaded: true, running: false, lastExitCode: 0 };
  assert.equal(checkService(mac({ service: idle })).status, "warn");
  assert.equal(checkService(mac({ service: { ...idle, running: true, pid: 4 } })).status, "pass");
  const unit = { kind: "systemd" as const, path: "/u", unit: "frizz.service", user: "a", installed: true, enabled: "enabled", linger: "yes" };
  assert.equal(checkService(mac({ platform: "linux", service: { ...unit, active: "inactive" } })).status, "warn");
  assert.equal(checkService(mac({ platform: "linux", service: { ...unit, active: "inactive" }, board: { running: false } })).status, "pass");
  assert.equal(checkService(mac({ platform: "linux", service: { ...unit, active: "active" } })).status, "pass");
});

test("service on Linux: a unit without lingering fails, because a restart starts nothing until someone logs in", () => {
  const base = { kind: "systemd" as const, path: "/u", unit: "frizz.service", user: "a", installed: true, enabled: "enabled", active: "active" };
  assert.equal(checkService(mac({ platform: "linux", service: { ...base, linger: "yes" } })).status, "pass");
  assert.equal(checkService(mac({ platform: "linux", service: { ...base, linger: "no" } })).status, "fail");
  assert.equal(checkService(mac({ platform: "linux", service: { ...base, enabled: "disabled", linger: "yes" } })).status, "fail");
});

test("service on Windows: a task passes, the Startup folder warns (no crash restart), neither fails", () => {
  assert.equal(checkService(mac({ platform: "win32", service: { kind: "schtasks", taskName: "Frizz-a", task: true, startup: false } })).status, "pass");
  assert.equal(checkService(mac({ platform: "win32", service: { kind: "schtasks", taskName: "Frizz-a", task: false, startup: true } })).status, "warn");
  assert.equal(checkService(mac({ platform: "win32", service: { kind: "schtasks", taskName: "Frizz-a", task: false, startup: false } })).status, "fail");
});

test("board and remote: a board that is down fails once, and the saved setup is not tried", () => {
  const down = mac({ board: { running: false }, remote: { config: { hostname: "abc.frizz.sh", via: "frizz.sh", serve: "relay" } } });
  assert.equal(checkBoard(down).status, "fail");
  assert.equal(checkRemote(down).status, "warn");
  assert.equal(checkRemote(mac({ remote: { config: null } })).status, "fail");
  // A failed update leaves the release before it serving; only a board whose app is gone is down.
  assert.equal(checkBoard(mac({ board: { running: true, port: 9393, state: "failed", serving: true } })).status, "warn");
  assert.equal(checkBoard(mac({ board: { running: true, port: 9393, state: "failed", serving: false } })).status, "fail");
  assert.equal(checkBoard(mac({ board: { running: true, port: 9393, state: "restarting" } })).status, "warn");
});

test("remote: only the board's own refusal of a sessionless request proves it serves the name", () => {
  assert.equal(boardAnswered({ status: 401 }), true);
  assert.equal(boardAnswered({ status: 401, challenge: true }), false, "a proxy asking for its own password");
  assert.equal(boardAnswered({ status: 403 }), false, "the board refusing a Host it does not serve");
  assert.equal(boardAnswered({ status: 200 }), false, "no session, so not the board's control route");
  assert.equal(boardAnswered({ status: 502 }), false);
  assert.equal(boardAnswered({ status: 404 }), false, "the relay's answer for a name it does not serve");
  assert.equal(boardAnswered({ status: 530 }), false);
  assert.equal(boardAnswered({ error: "ENOTFOUND" }), false);
  assert.equal(boardAnswered(undefined), false);
  const config = { hostname: "abc.frizz.sh", via: "frizz.sh", serve: "relay" as const };
  assert.equal(checkRemote(mac({ remote: { config, reach: { status: 401 } } })).status, "pass");
  assert.equal(checkRemote(mac({ remote: { config, reach: { status: 502 } } })).status, "fail");
  assert.equal(checkRemote(mac({ remote: { config, reach: { error: "ENOTFOUND" } } })).status, "fail");
});

test("sleep on a Mac: an idle timer on the adapter fails unless sleep is disabled outright", () => {
  assert.equal(checkSleep(mac({ power: { kind: "mac", acSleep: 1 } })).status, "fail");
  assert.equal(checkSleep(mac({ power: { kind: "mac", acSleep: 1, sleepDisabled: true } })).status, "pass");
  assert.equal(checkSleep(mac({ power: { kind: "mac", acSleep: 0 } })).status, "pass");
  assert.equal(checkSleep(mac({ power: { kind: "mac" } })).status, "skip");
  assert.equal(checkSleep(mac({ platform: "win32", power: undefined })).status, "skip");
});

test("lid and power loss: a laptop warns about its lid unless sleep is disabled; a desktop about autorestart", () => {
  assert.equal(checkLid(mac({ power: { kind: "mac", acSleep: 0, hasBattery: true } }))?.status, "warn");
  assert.equal(checkLid(mac({ power: { kind: "mac", acSleep: 0, hasBattery: true, sleepDisabled: true } }))?.status, "pass");
  assert.equal(checkLid(mac({ power: { kind: "mac", acSleep: 0, hasBattery: false } })), undefined);
  assert.equal(checkPowerLoss(mac({ power: { kind: "mac", hasBattery: false, autorestart: 0 } }))?.status, "warn");
  assert.equal(checkPowerLoss(mac({ power: { kind: "mac", hasBattery: false, autorestart: 1 } }))?.status, "pass");
  // A battery we could not read is not a desktop.
  assert.equal(checkPowerLoss(mac({ power: { kind: "mac", autorestart: 0 } })), undefined);
});

test("sleep and lid on Linux: masked targets pass; GNOME's idle suspend fails; an open default warns", () => {
  const masked = { "sleep.target": "masked", "suspend.target": "masked", "hibernate.target": "masked", "hybrid-sleep.target": "masked" };
  const open = { ...masked, "suspend.target": "static" };
  const linux = (power: Partial<import("./away-check.ts").LinuxPowerProbe>) =>
    mac({ platform: "linux", power: { kind: "linux", targets: open, idleAction: "ignore", lidSwitch: "suspend", lidSwitchExternalPower: "suspend", hasBattery: true, ...power } });
  assert.equal(checkSleep(linux({ targets: masked, gnomeAcSleep: "suspend" })).status, "pass");
  assert.equal(checkSleep(linux({ gnomeAcSleep: "suspend" })).status, "fail");
  assert.equal(checkSleep(linux({ idleAction: "suspend" })).status, "fail");
  assert.equal(checkSleep(linux({ gnomeAcSleep: "nothing" })).status, "warn");
  assert.equal(checkSleep(linux({ gnomeAcSleep: "suspend", gnomeAcTimeout: 0 })).status, "warn", "GNOME reads a timeout of 0 as never");
  assert.equal(checkLid(linux({}))?.status, "warn");
  assert.equal(checkLid(linux({ lidSwitch: "ignore", lidSwitchExternalPower: "ignore" }))?.status, "pass");
  assert.equal(checkLid(linux({ targets: masked }))?.status, "pass");
  assert.equal(checkLid(linux({ hasBattery: false })), undefined);
});

test("restart: FileVault always waits for someone, since an SSH unlock still stops at the login window", () => {
  const vault = (restart: Partial<import("./away-check.ts").MacRestartProbe>) =>
    checkRestart(mac({ restart: { kind: "mac", user: "a", fileVault: true, appleSilicon: true, macosMajor: 26, remoteLogin: true, ...restart } }));
  assert.equal(vault({}).status, "warn");
  assert.equal(vault({}).fix?.length, 1);
  assert.equal(vault({ remoteLogin: false }).status, "warn");
  assert.equal(vault({ remoteLogin: false }).fix?.length, 2, "offers turning Remote Login on as a second fix");
  assert.equal(vault({ macosMajor: 15 }).status, "warn");
  assert.equal(vault({ macosMajor: 15 }).fix?.length, 1, "no Remote Login fix where SSH cannot unlock FileVault anyway");
  assert.equal(vault({ appleSilicon: false }).status, "warn");
  assert.equal(vault({ fileVault: undefined }).status, "skip");
});

test("restart without FileVault: only automatic login for this user brings the login service back", () => {
  const plain = (autoLoginUser: string | null | undefined) =>
    checkRestart(mac({ restart: { kind: "mac", user: "a", fileVault: false, ...(autoLoginUser !== undefined ? { autoLoginUser } : {}) } })).status;
  assert.equal(plain("a"), "pass");
  assert.equal(plain("b"), "warn");
  assert.equal(plain(null), "warn");
  assert.equal(plain(undefined), "skip");
  assert.equal(checkRestart(mac({ platform: "win32", restart: undefined })).status, "skip");
});

test("updates: automatic installs warn, off passes, unset is only information", () => {
  assert.equal(checkUpdates(mac({ updates: { kind: "mac", autoInstall: true } })).status, "warn");
  assert.equal(checkUpdates(mac({ updates: { kind: "mac", autoInstall: false } })).status, "pass");
  assert.equal(checkUpdates(mac({ updates: { kind: "mac", autoInstall: null } })).status, "info");
  assert.equal(checkUpdates(mac({ platform: "linux", updates: { kind: "linux", autoReboot: true } })).status, "warn");
  assert.equal(checkUpdates(mac({ platform: "linux", updates: { kind: "linux", autoReboot: null } })).status, "skip");
});

test("claude: a long-lived token the service sees passes; one in this shell only warns", () => {
  assert.equal(checkClaude(mac({ claude: { tokenIn: ["service"], oauth: null } })).status, "pass");
  assert.equal(checkClaude(mac({ claude: { tokenIn: ["settings", "shell"], oauth: null } })).status, "pass");
  assert.equal(checkClaude(mac({ claude: { tokenIn: ["shell"], oauth: { source: "keychain", refreshExpiresAt: NOW + 90 * DAY } } })).status, "warn");
  assert.equal(checkClaude(mac({ claude: { tokenIn: [], otherCredential: "ANTHROPIC_API_KEY", oauth: null } })).status, "pass");
});

test("claude: an OAuth sign-in by how long it has left", () => {
  const left = (ms: number) => checkClaude(mac({ claude: { tokenIn: [], oauth: { source: "keychain", refreshExpiresAt: NOW + ms } } })).status;
  assert.equal(left(30 * DAY), "pass");
  assert.equal(left(3 * DAY), "warn");
  assert.equal(left(-1), "fail");
  assert.equal(checkClaude(mac({ claude: { tokenIn: [], oauth: { source: "file" } } })).status, "pass");
  assert.equal(checkClaude(mac({ claude: { tokenIn: [], oauth: null } })).status, "info");
  assert.equal(checkClaude(mac({ claude: { tokenIn: [], oauth: null, unreadable: true } })).status, "skip");
});

test("codex: a key the service carries or a saved one passes; a shell-only key warns", () => {
  assert.equal(checkCodex(mac({ codex: { env: { name: "OPENAI_API_KEY", in: "service" } } })).status, "pass");
  assert.equal(checkCodex(mac({ codex: { env: { name: "OPENAI_API_KEY", in: "shell" }, file: { apiKey: true, chatgpt: false } } })).status, "pass");
  assert.equal(checkCodex(mac({ codex: { env: { name: "OPENAI_API_KEY", in: "shell" }, file: null } })).status, "warn");
  assert.equal(checkCodex(mac({ codex: { file: { apiKey: false, chatgpt: true, lastRefresh: NOW - DAY } } })).status, "pass");
  assert.equal(checkCodex(mac({ codex: { file: null } })).status, "info");
});

test("spanLabel speaks the house duration grammar", () => {
  assert.equal(spanLabel(40 * 60_000), "40m");
  assert.equal(spanLabel(3 * 3_600_000), "3h");
  assert.equal(spanLabel(29 * DAY), "29d");
});

test("launchctl print: only the job's own lines are read, not a nested section's", () => {
  const out = [
    "gui/501/sh.frizz.board = {",
    "\tactive count = 1",
    "\tstate = running",
    "\tpid = 812",
    "\tlast exit code = (never exited)",
    "\tendpoints = {",
    "\t\tstate = active",
    "\t}",
    "}",
  ].join("\n");
  assert.deepEqual(parseLaunchctlPrint(out), { running: true, pid: 812 });
  assert.deepEqual(parseLaunchctlPrint("x = {\n\tstate = not running\n\tlast exit code = 1\n\t\tstate = active\n}"), { running: false, lastExitCode: 1 });
});

test("pmset -g custom splits per power source", () => {
  const sections = parsePmsetCustom(
    ["Battery Power:", " Sleep On Power Button 1", " sleep                1", "AC Power:", " Sleep On Power Button 1", " autorestart          0", " sleep                0 (sleep prevented by caffeinate)"].join("\n"),
  );
  assert.equal(sections["Battery Power"]?.sleep, "1");
  assert.equal(sections["AC Power"]?.autorestart, "0");
  assert.match(sections["AC Power"]?.sleep ?? "", /^0/);
  assert.equal(sections["AC Power"]?.["Sleep On Power Button"], "1");
});

test("Remote Login is read from launchd's override or a listener on port 22", () => {
  const ran = (stdout: string, ok = true) => ({ ok, stdout, stderr: "" });
  assert.equal(remoteLoginFrom(ran('\t\t"com.openssh.sshd" => enabled'), ran("")), true);
  assert.equal(remoteLoginFrom(ran('\t\t"com.openssh.sshd" => disabled'), ran("tcp4  0  0  127.0.0.1.9393  *.*  LISTEN")), false);
  assert.equal(remoteLoginFrom(ran(""), ran("tcp4       0      0  *.22                   *.*                    LISTEN")), true);
  assert.equal(remoteLoginFrom(ran("", false), ran("", false)), undefined);
});

test("logind settings: drop-ins override the main file, comments are skipped", () => {
  assert.deepEqual(parseLogind(["#HandleLidSwitch=ignore\nHandleLidSwitch=suspend\n", "HandleLidSwitch=ignore\nIdleAction=ignore\n"]), {
    HandleLidSwitch: "ignore",
    IdleAction: "ignore",
  });
});

test("oauthDates keeps the dates and the plan, never a token", () => {
  const raw = JSON.stringify({ claudeAiOauth: { accessToken: "secret-a", refreshToken: "secret-r", expiresAt: 1, refreshTokenExpiresAt: 2, subscriptionType: "max" } });
  const dates = oauthDates(raw);
  assert.deepEqual(dates, { refreshExpiresAt: 2, subscription: "max" });
  assert.ok(!JSON.stringify(dates).includes("secret"));
  assert.equal(oauthDates("{}"), undefined);
  assert.equal(oauthDates("not json"), undefined);
});

test("--away-check takes --json and nothing else; --json alone is refused", () => {
  assert.deepEqual(parseCliArgs(["--away-check"]).awayCheck, { json: false });
  assert.deepEqual(parseCliArgs(["--away-check", "--json"]).awayCheck, { json: true });
  assert.equal(parseCliArgs([]).awayCheck, undefined);
  assert.throws(() => parseCliArgs(["--json"]));
  assert.throws(() => parseCliArgs(["--away-check", "--install-service"]));
  assert.throws(() => parseCliArgs(["--away-check", "--port", "9000"]));
});
