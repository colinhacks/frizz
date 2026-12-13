import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import {
  awayNotices,
  boardAnswered,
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
  renderAway,
  spanLabel,
  type AwayCheck,
  type AwayProbes,
  type LinuxPowerProbe,
  type MacRestartProbe,
} from "./away-check.ts"
import { oauthDates, parseLaunchctlPrint, parseLogind, parsePmsetCustom, remoteLoginFrom } from "./away-probes.ts"
import { awayLaunchNotices } from "./launch-notices.ts"
import { launcherCommand, parseAwayRouteAnswer } from "./away-protocol.ts"

// The verdicts, not the words: every assertion here is on a status, an id, whether a fix or a readout
// notice is offered, or which lines are printed.

const NOW = Date.UTC(2026, 11, 13)
const DAY = 86_400_000

function mac(overrides: Partial<AwayProbes> = {}): AwayProbes {
  return {
    platform: "darwin",
    now: NOW,
    command: "npx frizz",
    port: 9393,
    service: { kind: "launchd", path: "/Users/a/Library/LaunchAgents/sh.frizz.board.plist", domain: "gui/501", label: "sh.frizz.board", installed: true, loaded: true, running: true, pid: 4 },
    remote: { config: { hostname: "abc.frizz.sh", via: "frizz.sh", serve: "relay" }, reach: { status: 401 } },
    power: { kind: "mac", acSleep: 0, batterySleep: 0, sleepDisabled: false, hasBattery: false, autorestart: 1 },
    restart: { kind: "mac", user: "a", fileVault: false, appleSilicon: true, macosMajor: 26, remoteLogin: true, autoLoginUser: "a" },
    updates: { kind: "mac", autoInstall: false },
    claude: { tokenIn: [], oauth: { source: "keychain", refreshExpiresAt: NOW + 30 * DAY } },
    codex: { file: null },
    ...overrides,
  }
}

test("a desktop Mac set up for leaving raises nothing to fix, and its readout says nothing", () => {
  const checks = evaluateAway(mac())
  assert.deepEqual(checks.filter((check) => check.status === "fail" || check.status === "warn"), [])
  assert.deepEqual(awayNotices(checks), [])
  // A desktop gets the power-cut check and no lid check; a laptop the other way round.
  assert.ok(checks.some((check) => check.id === "power-loss"))
  assert.ok(!checks.some((check) => check.id === "lid"))
  const laptop = evaluateAway(mac({ power: { kind: "mac", acSleep: 0, sleepDisabled: false, hasBattery: true } }))
  assert.ok(laptop.some((check) => check.id === "lid"))
  assert.ok(!laptop.some((check) => check.id === "power-loss"))
})

test("every check that is not a pass, info or skip offers a fix", () => {
  const broken = mac({
    service: { kind: "launchd", path: "/p", domain: "gui/501", label: "sh.frizz.board", installed: false },
    remote: { config: { hostname: "abc.frizz.sh", via: "frizz.sh", serve: "relay" }, reach: { status: 502 } },
    power: { kind: "mac", acSleep: 10, sleepDisabled: false, hasBattery: true },
    restart: { kind: "mac", user: "a", fileVault: true, appleSilicon: false, macosMajor: 15 },
    updates: { kind: "mac", autoInstall: true },
    claude: { tokenIn: [], oauth: { source: "file", refreshExpiresAt: NOW - DAY } },
    codex: { env: { name: "OPENAI_API_KEY", in: "board" }, file: null },
  })
  for (const check of evaluateAway(broken))
    if (check.status === "fail" || check.status === "warn") assert.ok(check.fix && check.fix.length > 0, `${check.id} has no fix`)
})

test("the readout carries only what can be fixed on the spot: the login service, idle sleep, Claude's sign-in", () => {
  const broken = mac({
    service: { kind: "launchd", path: "/p", domain: "gui/501", label: "sh.frizz.board", installed: false },
    remote: { config: { hostname: "abc.frizz.sh", via: "frizz.sh", serve: "relay" }, reach: { status: 502 } },
    power: { kind: "mac", acSleep: 10, sleepDisabled: false, hasBattery: true },
    restart: { kind: "mac", user: "a", fileVault: true, appleSilicon: true, macosMajor: 26, remoteLogin: false },
    updates: { kind: "mac", autoInstall: true },
    claude: { tokenIn: [], oauth: { source: "keychain", refreshExpiresAt: NOW + 2 * DAY } },
  })
  const noticed = evaluateAway(broken).filter((check) => check.notice).map((check) => check.id)
  assert.deepEqual(noticed, ["service", "sleep", "claude"])
  assert.equal(awayNotices(evaluateAway(broken)).length, 3)
  // Each launch fix names the launcher the person runs.
  const dev = checkService(mac({ command: "frizz-dev", service: { kind: "launchd", path: "/p", domain: "gui/1", label: "l", installed: false } }))
  assert.deepEqual(dev.fix, ["frizz-dev install-service"])
  assert.match(dev.notice ?? "", /frizz-dev install-service/)
})

test("service: missing and unloaded fail, an unreadable launchctl is not a guess", () => {
  assert.equal(checkService(mac({ service: { kind: "launchd", path: "/p", domain: "gui/1", label: "l", installed: false } })).status, "fail")
  assert.equal(checkService(mac({ service: { kind: "launchd", path: "/p", domain: "gui/1", label: "l", installed: true, loaded: false } })).status, "fail")
  assert.equal(checkService(mac({ service: { kind: "launchd", path: "/p", domain: "gui/1", label: "l", installed: true } })).status, "skip")
})

test("service: a board started by hand beside an idle service has nothing to restart it on a crash", () => {
  // The service's launcher joined that board and exited 0, which neither launchd nor systemd restarts.
  const idle = { kind: "launchd" as const, path: "/p", domain: "gui/1", label: "l", installed: true, loaded: true, running: false, lastExitCode: 0 }
  assert.equal(checkService(mac({ service: idle })).status, "warn")
  assert.ok(checkService(mac({ service: idle })).notice)
  assert.equal(checkService(mac({ service: { ...idle, running: true, pid: 4 } })).status, "pass")
  const unit = { kind: "systemd" as const, path: "/u", unit: "frizz.service", user: "a", installed: true, enabled: "enabled", linger: "yes" }
  assert.equal(checkService(mac({ platform: "linux", service: { ...unit, active: "inactive" } })).status, "warn")
  assert.equal(checkService(mac({ platform: "linux", service: { ...unit, active: "active" } })).status, "pass")
})

test("service on Linux: a unit without lingering fails, because a restart starts nothing until someone logs in", () => {
  const base = { kind: "systemd" as const, path: "/u", unit: "frizz.service", user: "a", installed: true, enabled: "enabled", active: "active" }
  assert.equal(checkService(mac({ platform: "linux", service: { ...base, linger: "yes" } })).status, "pass")
  assert.equal(checkService(mac({ platform: "linux", service: { ...base, linger: "no" } })).status, "fail")
  assert.equal(checkService(mac({ platform: "linux", service: { ...base, enabled: "disabled", linger: "yes" } })).status, "fail")
})

test("service on Windows: a task passes, the Startup folder warns (no crash restart), neither fails", () => {
  assert.equal(checkService(mac({ platform: "win32", service: { kind: "schtasks", taskName: "Frizz-a", task: true, startup: false } })).status, "pass")
  assert.equal(checkService(mac({ platform: "win32", service: { kind: "schtasks", taskName: "Frizz-a", task: false, startup: true } })).status, "warn")
  assert.equal(checkService(mac({ platform: "win32", service: { kind: "schtasks", taskName: "Frizz-a", task: false, startup: false } })).status, "fail")
})

test("remote: only the board's own refusal of a sessionless request proves it serves the name", () => {
  assert.equal(boardAnswered({ status: 401 }), true)
  assert.equal(boardAnswered({ status: 401, challenge: true }), false, "a proxy asking for its own password")
  assert.equal(boardAnswered({ status: 403 }), false, "the board refusing a Host it does not serve")
  assert.equal(boardAnswered({ status: 200 }), false, "no session, so not the board's control route")
  assert.equal(boardAnswered({ status: 502 }), false)
  assert.equal(boardAnswered({ status: 404 }), false, "the relay's answer for a name it does not serve")
  assert.equal(boardAnswered({ status: 530 }), false)
  assert.equal(boardAnswered({ error: "ENOTFOUND" }), false)
  assert.equal(boardAnswered(undefined), false)
  const config = { hostname: "abc.frizz.sh", via: "frizz.sh", serve: "relay" as const }
  assert.equal(checkRemote(mac({ remote: { config, reach: { status: 401 } } })).status, "pass")
  assert.equal(checkRemote(mac({ remote: { config, reach: { status: 502 } } })).status, "fail")
  assert.equal(checkRemote(mac({ remote: { config, reach: { error: "ENOTFOUND" } } })).status, "fail")
  // No remote access at all is a choice, not a fault: a board used on this machine alone.
  assert.equal(checkRemote(mac({ remote: { config: null } })).status, "info")
})

test("sleep on a Mac: an idle timer on the adapter fails unless sleep is disabled outright", () => {
  assert.equal(checkSleep(mac({ power: { kind: "mac", acSleep: 1 } })).status, "fail")
  assert.equal(checkSleep(mac({ power: { kind: "mac", acSleep: 1, sleepDisabled: true } })).status, "pass")
  assert.equal(checkSleep(mac({ power: { kind: "mac", acSleep: 0 } })).status, "pass")
  assert.equal(checkSleep(mac({ power: { kind: "mac" } })).status, "skip")
  assert.equal(checkSleep(mac({ platform: "win32", power: undefined })).status, "skip")
})

test("lid and power loss: a laptop warns about its lid unless sleep is disabled; a desktop about autorestart", () => {
  assert.equal(checkLid(mac({ power: { kind: "mac", acSleep: 0, hasBattery: true } }))?.status, "warn")
  assert.equal(checkLid(mac({ power: { kind: "mac", acSleep: 0, hasBattery: true, sleepDisabled: true } }))?.status, "pass")
  assert.equal(checkLid(mac({ power: { kind: "mac", acSleep: 0, hasBattery: false } })), undefined)
  assert.equal(checkPowerLoss(mac({ power: { kind: "mac", hasBattery: false, autorestart: 0 } }))?.status, "warn")
  assert.equal(checkPowerLoss(mac({ power: { kind: "mac", hasBattery: false, autorestart: 1 } }))?.status, "pass")
  // A battery we could not read is not a desktop.
  assert.equal(checkPowerLoss(mac({ power: { kind: "mac", autorestart: 0 } })), undefined)
})

test("sleep and lid on Linux: masked targets pass; GNOME's idle suspend fails; an open default warns", () => {
  const masked = { "sleep.target": "masked", "suspend.target": "masked", "hibernate.target": "masked", "hybrid-sleep.target": "masked" }
  const open = { ...masked, "suspend.target": "static" }
  const linux = (power: Partial<LinuxPowerProbe>) =>
    mac({ platform: "linux", power: { kind: "linux", targets: open, idleAction: "ignore", lidSwitch: "suspend", lidSwitchExternalPower: "suspend", hasBattery: true, ...power } })
  assert.equal(checkSleep(linux({ targets: masked, gnomeAcSleep: "suspend" })).status, "pass")
  assert.equal(checkSleep(linux({ gnomeAcSleep: "suspend" })).status, "fail")
  assert.equal(checkSleep(linux({ idleAction: "suspend" })).status, "fail")
  assert.equal(checkSleep(linux({ gnomeAcSleep: "nothing" })).status, "warn")
  assert.equal(checkSleep(linux({ gnomeAcSleep: "suspend", gnomeAcTimeout: 0 })).status, "warn", "GNOME reads a timeout of 0 as never")
  assert.equal(checkLid(linux({}))?.status, "warn")
  assert.equal(checkLid(linux({ lidSwitch: "ignore", lidSwitchExternalPower: "ignore" }))?.status, "pass")
  assert.equal(checkLid(linux({ targets: masked }))?.status, "pass")
  assert.equal(checkLid(linux({ hasBattery: false })), undefined)
})

test("restart: FileVault always waits for someone, since an SSH unlock still stops at the login window", () => {
  const vault = (restart: Partial<MacRestartProbe>) =>
    checkRestart(mac({ restart: { kind: "mac", user: "a", fileVault: true, appleSilicon: true, macosMajor: 26, remoteLogin: true, ...restart } }))
  assert.equal(vault({}).status, "warn")
  assert.equal(vault({}).fix?.length, 1)
  assert.equal(vault({ remoteLogin: false }).status, "warn")
  assert.equal(vault({ remoteLogin: false }).fix?.length, 2, "offers turning Remote Login on as a second fix")
  assert.equal(vault({ macosMajor: 15 }).status, "warn")
  assert.equal(vault({ macosMajor: 15 }).fix?.length, 1, "no Remote Login fix where SSH cannot unlock FileVault anyway")
  assert.equal(vault({ appleSilicon: false }).status, "warn")
  assert.equal(vault({ fileVault: undefined }).status, "skip")
})

test("restart without FileVault: only automatic login for this user brings the login service back", () => {
  const plain = (autoLoginUser: string | null | undefined) =>
    checkRestart(mac({ restart: { kind: "mac", user: "a", fileVault: false, ...(autoLoginUser !== undefined ? { autoLoginUser } : {}) } })).status
  assert.equal(plain("a"), "pass")
  assert.equal(plain("b"), "warn")
  assert.equal(plain(null), "warn")
  assert.equal(plain(undefined), "skip")
  assert.equal(checkRestart(mac({ platform: "win32", restart: undefined })).status, "skip")
})

test("updates: automatic installs warn, off passes, unset is only information", () => {
  assert.equal(checkUpdates(mac({ updates: { kind: "mac", autoInstall: true } })).status, "warn")
  assert.equal(checkUpdates(mac({ updates: { kind: "mac", autoInstall: false } })).status, "pass")
  assert.equal(checkUpdates(mac({ updates: { kind: "mac", autoInstall: null } })).status, "info")
  assert.equal(checkUpdates(mac({ platform: "linux", updates: { kind: "linux", autoReboot: true } })).status, "warn")
  assert.equal(checkUpdates(mac({ platform: "linux", updates: { kind: "linux", autoReboot: null } })).status, "skip")
})

test("claude: a long-lived token the service sees passes; one in this board's environment only warns", () => {
  assert.equal(checkClaude(mac({ claude: { tokenIn: ["service"], oauth: null } })).status, "pass")
  assert.equal(checkClaude(mac({ claude: { tokenIn: ["settings", "board"], oauth: null } })).status, "pass")
  assert.equal(checkClaude(mac({ claude: { tokenIn: ["board"], oauth: { source: "keychain", refreshExpiresAt: NOW + 90 * DAY } } })).status, "warn")
  assert.equal(checkClaude(mac({ claude: { tokenIn: [], otherCredential: "ANTHROPIC_API_KEY", oauth: null } })).status, "pass")
})

test("claude: an OAuth sign-in by how long it has left", () => {
  const left = (ms: number) => checkClaude(mac({ claude: { tokenIn: [], oauth: { source: "keychain", refreshExpiresAt: NOW + ms } } }))
  assert.equal(left(30 * DAY).status, "pass")
  assert.equal(left(30 * DAY).notice, undefined)
  assert.equal(left(3 * DAY).status, "warn")
  assert.ok(left(3 * DAY).notice)
  assert.equal(left(-1).status, "fail")
  assert.ok(left(-1).notice)
  assert.equal(checkClaude(mac({ claude: { tokenIn: [], oauth: { source: "file" } } })).status, "pass")
  assert.equal(checkClaude(mac({ claude: { tokenIn: [], oauth: null } })).status, "info")
  assert.equal(checkClaude(mac({ claude: { tokenIn: [], oauth: null, unreadable: true } })).status, "skip")
})

test("codex: a key the service carries or a saved one passes; a key only this board has warns", () => {
  assert.equal(checkCodex(mac({ codex: { env: { name: "OPENAI_API_KEY", in: "service" } } })).status, "pass")
  assert.equal(checkCodex(mac({ codex: { env: { name: "OPENAI_API_KEY", in: "board" }, file: { apiKey: true, chatgpt: false } } })).status, "pass")
  assert.equal(checkCodex(mac({ codex: { env: { name: "OPENAI_API_KEY", in: "board" }, file: null } })).status, "warn")
  assert.equal(checkCodex(mac({ codex: { file: { apiKey: false, chatgpt: true, lastRefresh: NOW - DAY } } })).status, "pass")
  assert.equal(checkCodex(mac({ codex: { file: null } })).status, "info")
})

test("status prints every check it could read, each fix under its own check, and nothing for a machine it could read none of", () => {
  const checks: AwayCheck[] = [
    { id: "service", status: "fail", summary: "S-summary", fix: ["S-fix-1", "S-fix-2"] },
    { id: "remote", status: "info", summary: "R-summary" },
    { id: "sleep", status: "skip", summary: "unread" },
    { id: "claude", status: "pass", summary: "C-summary" },
  ]
  const lines = renderAway(checks)
  const at = (text: string) => lines.findIndex((line) => line.includes(text))
  assert.ok(at("S-summary") > 0, "a heading comes first")
  assert.deepEqual([at("S-fix-1"), at("S-fix-2")], [at("S-summary") + 1, at("S-summary") + 2])
  assert.ok(at("R-summary") > at("S-fix-2") && at("C-summary") > at("R-summary"))
  assert.equal(at("unread"), -1, "a check that could not be read is left out")
  assert.equal(lines.length, 6)
  assert.deepEqual(renderAway([{ id: "sleep", status: "skip", summary: "unread" }]), [])
  assert.ok(renderAway(checks, { color: true }).some((line) => line.includes("\x1b[")))
  assert.ok(!lines.some((line) => line.includes("\x1b[")))
})

test("a launch's readout skips the machine checks for a sandbox, without remote access, and when they take too long", async () => {
  const home = mkdtempSync(join(tmpdir(), "frizz-away-notices-"))
  try {
    let asked = 0
    const read = async () => { asked++; return [{ id: "sleep" as const, status: "fail" as const, summary: "", notice: "a notice" }] }
    assert.deepEqual(await awayLaunchNotices({ sandbox: true }, { home, port: 1, read }), [])
    assert.deepEqual(await awayLaunchNotices({}, { home, port: 1, read }), ["a notice"])
    assert.equal(asked, 1, "a sandbox reads nothing")
    const slow = () => new Promise<AwayCheck[]>((resolve) => setTimeout(() => resolve([{ id: "sleep", status: "fail", summary: "", notice: "late" }]), 200))
    assert.deepEqual(await awayLaunchNotices({}, { home, port: 1, read: slow, budgetMs: 20 }), [])
    // The real reader reads nothing at all until remote access is set up.
    assert.deepEqual(await awayLaunchNotices({}, { home, port: 1 }), [])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("the launcher's name is a word or two of plain characters, or it is dropped", () => {
  assert.equal(launcherCommand("npx frizz"), "npx frizz")
  assert.equal(launcherCommand("frizz-dev"), "frizz-dev")
  assert.equal(launcherCommand("npx frizz; rm -rf ~"), undefined)
  assert.equal(launcherCommand("a b c"), undefined)
  assert.equal(launcherCommand("$(id)"), undefined)
  assert.equal(launcherCommand(7), undefined)
})

test("the launcher prints an answer's lines with their color and nothing else that drives a terminal", () => {
  assert.deepEqual(parseAwayRouteAnswer({ protocol: 1, lines: ["\x1b[31mfail\x1b[0m plain", "a\x1b]0;title\x07b", 5, "\x1b[2Jcleared"] }), [
    "\x1b[31mfail\x1b[0m plain",
    "a]0;titleb",
    "[2Jcleared",
  ])
  assert.equal(parseAwayRouteAnswer({ protocol: 2, lines: [] }), undefined)
  assert.equal(parseAwayRouteAnswer({ protocol: 1 }), undefined)
  assert.equal(parseAwayRouteAnswer(null), undefined)
})

test("spanLabel speaks the house duration grammar", () => {
  assert.equal(spanLabel(40 * 60_000), "40m")
  assert.equal(spanLabel(3 * 3_600_000), "3h")
  assert.equal(spanLabel(29 * DAY), "29d")
})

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
  ].join("\n")
  assert.deepEqual(parseLaunchctlPrint(out), { running: true, pid: 812 })
  assert.deepEqual(parseLaunchctlPrint("x = {\n\tstate = not running\n\tlast exit code = 1\n\t\tstate = active\n}"), { running: false, lastExitCode: 1 })
})

test("pmset -g custom splits per power source", () => {
  const sections = parsePmsetCustom(
    ["Battery Power:", " Sleep On Power Button 1", " sleep                1", "AC Power:", " Sleep On Power Button 1", " autorestart          0", " sleep                0 (sleep prevented by caffeinate)"].join("\n"),
  )
  assert.equal(sections["Battery Power"]?.sleep, "1")
  assert.equal(sections["AC Power"]?.autorestart, "0")
  assert.match(sections["AC Power"]?.sleep ?? "", /^0/)
  assert.equal(sections["AC Power"]?.["Sleep On Power Button"], "1")
})

test("Remote Login is read from launchd's override or a listener on port 22", () => {
  const ran = (stdout: string, ok = true) => ({ ok, stdout, stderr: "" })
  assert.equal(remoteLoginFrom(ran('\t\t"com.openssh.sshd" => enabled'), ran("")), true)
  assert.equal(remoteLoginFrom(ran('\t\t"com.openssh.sshd" => disabled'), ran("tcp4  0  0  127.0.0.1.9393  *.*  LISTEN")), false)
  assert.equal(remoteLoginFrom(ran(""), ran("tcp4       0      0  *.22                   *.*                    LISTEN")), true)
  assert.equal(remoteLoginFrom(ran("", false), ran("", false)), undefined)
})

test("logind settings: drop-ins override the main file, comments are skipped", () => {
  assert.deepEqual(parseLogind(["#HandleLidSwitch=ignore\nHandleLidSwitch=suspend\n", "HandleLidSwitch=ignore\nIdleAction=ignore\n"]), {
    HandleLidSwitch: "ignore",
    IdleAction: "ignore",
  })
})

test("oauthDates keeps the dates and the plan, never a token", () => {
  const raw = JSON.stringify({ claudeAiOauth: { accessToken: "secret-a", refreshToken: "secret-r", expiresAt: 1, refreshTokenExpiresAt: 2, subscriptionType: "max" } })
  const dates = oauthDates(raw)
  assert.deepEqual(dates, { refreshExpiresAt: 2, subscription: "max" })
  assert.ok(!JSON.stringify(dates).includes("secret"))
  assert.equal(oauthDates("{}"), undefined)
  assert.equal(oauthDates("not json"), undefined)
})
