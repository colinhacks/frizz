import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { ProviderQuota } from "@frizz/shared"
import { ACCOUNT_HELPER_CONFIG_KEY, AccountSignInError, THREAD_ACCOUNTS_OFF, accountHelper, createAccountHelper, onAccountSwitch, runHelperCommand, type AccountHelperConfig } from "./account-helper.ts"
import { frizzRoots, resetFrizzRoots } from "./frizz-paths.ts"
import { writeMachineConfig } from "./machine-config.ts"
import { withHelperAccounts } from "./quota.ts"

// A REAL helper process: a node script that answers from a JSON file the test writes, and appends every
// request it was sent to a log. The runner is the seam the operator's own tool plugs into, so it is
// exercised through a real spawn rather than a stub.
const HELPER = `
const fs = require("node:fs")
const [answersPath, logPath] = process.argv.slice(2)
let input = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (c) => { input += c })
process.stdin.on("end", () => {
  const request = JSON.parse(input)
  fs.appendFileSync(logPath, JSON.stringify(request) + "\\n")
  const answers = JSON.parse(fs.readFileSync(answersPath, "utf8"))
  const key = request.op === "accounts" || request.op === "handover" || request.op === "use" ? request.op + ":" + request.provider : request.op
  const answer = answers[key]
  if (answer === "hang") return setTimeout(() => {}, 60_000)
  if (answer === "fail") { process.stderr.write("broken helper\\n"); process.exit(3) }
  if (answer === "garbage") return process.stdout.write("not json")
  process.stdout.write(JSON.stringify(answer))
})
`

const DESCRIBE = { protocol: 1, name: "accounts-helper", providers: ["claude", "codex"], ops: ["accounts", "handover"] }
const ACCOUNTS = {
  active: "a",
  accounts: [
    { id: "a", label: "a@example.com", state: "ok", windows: [{ key: "weekly", label: "Weekly", usedPercent: 96 }] },
    { id: "b", label: "b@example.com", state: "needs-login", detail: "refresh token rejected", windows: [] },
  ],
}

function fixture(answers: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), "frizz-account-helper-"))
  const script = join(dir, "helper.cjs")
  const answersPath = join(dir, "answers.json")
  const logPath = join(dir, "requests.log")
  writeFileSync(script, HELPER)
  writeFileSync(logPath, "")
  const set = (next: Record<string, unknown>) => writeFileSync(answersPath, JSON.stringify(next))
  set(answers)
  const config: AccountHelperConfig = { command: [process.execPath, script, answersPath, logPath], timeoutMs: 5_000 }
  return {
    config,
    set,
    requests: () => readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>),
    done: () => rmSync(dir, { recursive: true, force: true }),
  }
}

const FAULT = { window: "weekly" as const, at: "2026-12-02T10:00:00.000Z" }
const AFTER_FAULT = Date.parse(FAULT.at) + 1_000

test("the runner sends one JSON request and reads one JSON answer, and refuses what is not one", async () => {
  const f = fixture({ describe: DESCRIBE, "accounts:claude": "fail", "accounts:codex": "garbage" })
  try {
    assert.deepEqual(await runHelperCommand(f.config.command, { op: "describe", protocol: 1 }, 5_000), DESCRIBE)
    assert.deepEqual(f.requests(), [{ op: "describe", protocol: 1 }])
    await assert.rejects(runHelperCommand(f.config.command, { op: "accounts", provider: "claude" }, 5_000), /exited 3: broken helper/)
    await assert.rejects(runHelperCommand(f.config.command, { op: "accounts", provider: "codex" }, 5_000), /other than JSON/)
    await assert.rejects(runHelperCommand(["/nonexistent/helper"], { op: "describe" }, 5_000), /ENOENT/)
  } finally {
    f.done()
  }
})

test("a helper that never answers is killed at its deadline", async () => {
  const f = fixture({ describe: "hang" })
  try {
    const started = Date.now()
    await assert.rejects(runHelperCommand(f.config.command, { op: "describe" }, 300), /timed out after 300ms/)
    assert.ok(Date.now() - started < 3_000, "the deadline, not the helper, ends the run")
  } finally {
    f.done()
  }
})

test("the helper runs without Frizz's own variables, and a run it ends takes what it started with it", { skip: process.platform === "win32" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-account-helper-tree-"))
  const script = join(dir, "tree.cjs")
  const pidPath = join(dir, "grandchild.pid")
  writeFileSync(script, `
const { spawn } = require("node:child_process")
const fs = require("node:fs")
const grandchild = spawn("sleep", ["30"], { stdio: "ignore" })
fs.writeFileSync(${JSON.stringify(pidPath)}, JSON.stringify({ pid: grandchild.pid, frizz: Object.keys(process.env).filter((k) => k.startsWith("FRIZZ_")) }))
// Past the output cap, which the runner answers with the same group kill as its deadline. An event, not
// a clock, so a loaded machine cannot race it.
process.stdout.write("x".repeat(1024 * 1024 + 1))
setTimeout(() => {}, 60_000)
`)
  process.env.FRIZZ_ACCOUNT_HELPER_PROBE = "server-only"
  try {
    await assert.rejects(runHelperCommand([process.execPath, script], { op: "describe" }, 60_000), /more than 1MB/)
    const seen = JSON.parse(readFileSync(pidPath, "utf8")) as { pid: number; frizz: string[] }
    assert.deepEqual(seen.frizz, [], "no FRIZZ_ control-plane variable reaches the helper")
    const until = Date.now() + 3_000
    let alive = true
    while (alive && Date.now() < until) {
      try {
        process.kill(seen.pid, 0)
        // Killed but not yet reaped (a PID 1 that never reaps, as in a container without an init) still answers signal 0.
        if (process.platform === "linux" && readFileSync(`/proc/${seen.pid}/stat`, "utf8").split(") ").at(-1)?.startsWith("Z")) alive = false
      } catch { alive = false }
      if (alive) await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(alive, false, "the helper's own child went with it")
  } finally {
    delete process.env.FRIZZ_ACCOUNT_HELPER_PROBE
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the account list carries the helper's name and is held for a minute, then refreshed behind the held answer", async () => {
  const f = fixture({ describe: DESCRIBE, "accounts:claude": ACCOUNTS })
  let clock = AFTER_FAULT
  try {
    const helper = createAccountHelper({ readConfig: () => f.config, now: () => clock, log: () => {} })
    const list = await helper.accounts("claude")
    assert.equal(list?.helper, "accounts-helper")
    assert.equal(list?.active, "a")
    assert.deepEqual(list?.accounts.map((a) => [a.id, a.state]), [["a", "ok"], ["b", "needs-login"]])
    await helper.accounts("claude")
    assert.equal(f.requests().filter((r) => r.op === "accounts").length, 1, "a second read inside the minute asks nothing")

    f.set({ describe: DESCRIBE, "accounts:claude": { ...ACCOUNTS, active: "b" } })
    clock += 61_000
    assert.equal((await helper.accounts("claude"))?.active, "a", "past the minute, the held answer is shown while the refresh runs")
    // The refresh is one helper run; wait for its answer to land rather than for a guessed duration.
    const until = Date.now() + 5_000
    while ((await helper.accounts("claude"))?.active !== "b" && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal((await helper.accounts("claude"))?.active, "b", "and the refreshed one after it lands")
    assert.equal(f.requests().filter((r) => r.op === "accounts").length, 2, "exactly one refresh")
  } finally {
    f.done()
  }
})

// ONE READING PER ACCOUNT (quota.ts): the gauge's reading names the account it was taken for, so it is
// filed under that account's row, the newer of two readings of a window wins, and the gauge draws it too.
const NOW_S = 1_800_000_000
const NOW_MS = NOW_S * 1000
const RESET = NOW_S + 3 * 86400
const TWO_ACCOUNTS = {
  active: "a",
  accounts: [
    { id: "a", label: "Work", email: "a@example.com", state: "ok", windows: [{ key: "weekly", label: "Weekly", usedPercent: 86 }, { key: "weekly-fable", label: "Weekly (Fable)", usedPercent: 3 }] },
    { id: "b", label: "b@example.com", state: "ok", windows: [{ key: "weekly", label: "Weekly", usedPercent: 10 }] },
  ],
}
const gaugeOf = (account: string | undefined, weekly: number, readAt: number): ProviderQuota => ({
  status: "ok",
  windows: [{ key: "5h", label: "5h", usedPercent: 19, resetsAt: NOW_S + 3600 }, { key: "weekly", label: "Weekly", usedPercent: weekly, resetsAt: RESET }],
  ...(account ? { account } : {}),
  readAt,
})
const NO_CODEX: ProviderQuota = { status: "unavailable", windows: [] }

async function cardFor(gauge: ProviderQuota, answer: unknown, signedIn?: { email: string; changedAt: number }) {
  const f = fixture({ describe: DESCRIBE, "accounts:claude": answer })
  try {
    // The helper's list is received at NOW_MS.
    const helper = createAccountHelper({ readConfig: () => f.config, now: () => NOW_MS, log: () => {} })
    const snapshot = await withHelperAccounts({ claude: gauge, codex: NO_CODEX }, helper, () => signedIn, NOW_MS)
    const list = snapshot.claude.helperAccounts!
    const row = (id: string, key = "weekly") => list.accounts.find((a) => a.id === id)?.windows.find((w) => w.key === key)?.usedPercent
    const gaugeRead = (key = "weekly") => snapshot.claude.windows.find((w) => w.key === key)?.usedPercent
    return { list, row, gaugeRead, snapshot }
  } finally {
    f.done()
  }
}

test("one account's two readings agree on the newer one, on its row and on the gauge alike", async () => {
  // The helper read 86% after the gauge's cached 85%: both draw 86.
  const older = await cardFor(gaugeOf("a@example.com", 85, NOW_MS - 90_000), TWO_ACCOUNTS)
  assert.equal(older.gaugeRead(), 86)
  assert.equal(older.row("a"), 86)
  assert.equal(older.snapshot.claude.windows.find((w) => w.key === "weekly")?.resetsAt, RESET, "the gauge keeps its reset time")
  // The gauge read 87% after the helper: both draw 87, with the gauge's reset time on the row too.
  const newer = await cardFor(gaugeOf("A@Example.com", 87, NOW_MS + 30_000), TWO_ACCOUNTS)
  assert.equal(newer.gaugeRead(), 87)
  assert.equal(newer.row("a"), 87)
  assert.equal(newer.list.accounts[0]!.windows.find((w) => w.key === "weekly")?.resetsAt, RESET)
  assert.equal(newer.row("a", "5h"), 19, "a window only the gauge read joins the row")
  assert.equal(newer.row("a", "weekly-fable"), 3, "a window only the helper read stays")
  assert.equal(newer.row("b"), 10, "another account's row is its own")
})

test("right after a switch, the old account's reading lands on the old account and the gauge shows the new one", async () => {
  // Frizz's handover moved the helper to b and dropped its held list; the gauge still holds a's reading.
  const card = await cardFor(gaugeOf("a@example.com", 100, NOW_MS - 60_000), { ...TWO_ACCOUNTS, active: "b" })
  assert.equal(card.list.active, "b")
  assert.equal(card.row("b"), 10, "the new account keeps its own number")
  assert.equal(card.row("a"), 86, "the old account's row keeps the helper's reading, the newer of its two")
  assert.equal(card.gaugeRead(), 10, "the gauge draws the account in use")
  assert.equal(card.gaugeRead("5h"), undefined, "never a window of the old account under the new one")
  assert.equal(card.snapshot.claude.account, undefined)
})

// The gauge after a switch is the account in use, from its own row alone: no window, number or reset of
// the old account's reading fills in what the new account's row does not carry.
test("right after a switch, the gauge is the new account's own windows, and nothing of the old one's", async () => {
  // b reports no reset for its weekly: the gauge says none, rather than a's.
  const sameKey = await cardFor(gaugeOf("a@example.com", 100, NOW_MS - 60_000), { ...TWO_ACCOUNTS, active: "b" })
  assert.equal(sameKey.gaugeRead(), 10)
  assert.equal(sameKey.snapshot.claude.windows.find((w) => w.key === "weekly")?.resetsAt, undefined)
  // b reports only a window a's reading does not have: the gauge shows it, not a's weekly.
  const onlyFive = { ...TWO_ACCOUNTS, active: "b", accounts: [TWO_ACCOUNTS.accounts[0]!, { ...TWO_ACCOUNTS.accounts[1]!, windows: [{ key: "5h", label: "5h", usedPercent: 40 }] }] }
  const otherKey = await cardFor({ ...gaugeOf("a@example.com", 100, NOW_MS - 60_000), windows: [{ key: "weekly", label: "Weekly", usedPercent: 100, resetsAt: RESET }] }, onlyFive)
  assert.deepEqual(otherKey.snapshot.claude.windows.map((w) => [w.key, w.usedPercent]), [["5h", 40]])
  // b's row reads nothing at all: the gauge has no reading, never a's.
  const empty = { ...TWO_ACCOUNTS, active: "b", accounts: [TWO_ACCOUNTS.accounts[0]!, { ...TWO_ACCOUNTS.accounts[1]!, windows: [] }] }
  const none = await cardFor(gaugeOf("a@example.com", 100, NOW_MS - 60_000), empty)
  assert.deepEqual(none.snapshot.claude.windows, [])
  assert.equal(none.snapshot.claude.status, "unavailable")
})

test("an account's unlimited spans ride through the helper's parse and the merge to the list", async () => {
  const answer = { ...TWO_ACCOUNTS, accounts: TWO_ACCOUNTS.accounts.map((a) => ({ ...a, unlimited: ["5h"] })) }
  // a's row is merged with the gauge's reading, b's is passed through: both keep the marker.
  const card = await cardFor(gaugeOf("a@example.com", 85, NOW_MS - 90_000), answer)
  assert.deepEqual(card.list.accounts.map((a) => a.unlimited), [["5h"], ["5h"]])
})

// Claude's reader goes on serving its last good reading for a day (claude-quota.ts), and a refused account
// answers no new one, so the gauge would show the room an account had before its plan ended.
test("an account whose plan has ended draws no room, however recent the reading held for it", async () => {
  const ended = { id: "a", label: "a@example.com", state: "error", problem: "no-plan", detail: "The plan has ended", windows: [] }
  const inUse = await cardFor(gaugeOf("a@example.com", 12, NOW_MS + 30_000), { active: "a", accounts: [ended, TWO_ACCOUNTS.accounts[1]!] })
  assert.equal(inUse.snapshot.claude.status, "unavailable")
  assert.deepEqual(inUse.snapshot.claude.windows, [])
  assert.equal(inUse.snapshot.claude.detail, "The plan has ended")
  assert.equal(inUse.row("a"), undefined)
  const left = await cardFor(gaugeOf("a@example.com", 12, NOW_MS + 30_000), { active: "b", accounts: [ended, TWO_ACCOUNTS.accounts[1]!] })
  assert.equal(left.row("a"), undefined)
  assert.equal(left.list.accounts[0]!.problem, "no-plan")
  assert.equal(left.gaugeRead(), 10)
})

// Frizz drops its reading at a switch, and the endpoint may not answer for the next account yet.
test("with no reading of Frizz's own, the gauge shows the account in use as its row does", async () => {
  const blank: ProviderQuota = { status: "unavailable", windows: [], detail: "Not read yet" }
  const known = await cardFor(blank, { ...TWO_ACCOUNTS, active: "b" })
  assert.equal(known.snapshot.claude.status, "ok")
  assert.equal(known.gaugeRead(), 10)
  assert.equal(known.row("b"), 10)
  // A window that has since reset, or a row the helper could not read, is no reading to show.
  const over = { ...TWO_ACCOUNTS.accounts[1]!, windows: [{ key: "5h", label: "5h", usedPercent: 100, resetsAt: NOW_S - 60 }] }
  for (const row of [over, { ...TWO_ACCOUNTS.accounts[1]!, state: "error" }]) {
    const none = await cardFor(blank, { active: "b", accounts: [TWO_ACCOUNTS.accounts[0]!, row] })
    assert.deepEqual([none.snapshot.claude.status, none.snapshot.claude.windows], ["unavailable", []])
  }
})

test("a problem this build does not know leaves the account on the list", async () => {
  const card = await cardFor(gaugeOf(undefined, 12, NOW_MS), { active: "b", accounts: [{ id: "a", label: "a", state: "error", problem: "on-fire", windows: [] }, TWO_ACCOUNTS.accounts[1]!] })
  assert.deepEqual(card.list.accounts.map((a) => [a.id, a.problem]), [["a", undefined], ["b", undefined]])
})

test("a reading that names no account changes no row, and the sign-in that moved last says which account is in use", async () => {
  const untagged = await cardFor(gaugeOf(undefined, 100, NOW_MS), TWO_ACCOUNTS)
  assert.equal(untagged.row("a"), 86)
  assert.equal(untagged.gaugeRead(), 100)

  // The CLI was signed in as b after the helper's list was read (a switch the helper made on its own).
  const moved = await cardFor(gaugeOf("b@example.com", 11, NOW_MS + 5_000), TWO_ACCOUNTS, { email: "b@example.com", changedAt: NOW_MS + 1_000 })
  assert.equal(moved.list.active, "b")
  assert.equal(moved.gaugeRead(), 11)
  assert.equal(moved.row("b"), 11)
  // A sign-in record older than the list does not overrule the helper, which may have switched since.
  const stale = await cardFor(gaugeOf(undefined, 11, NOW_MS), TWO_ACCOUNTS, { email: "b@example.com", changedAt: NOW_MS - 1_000 })
  assert.equal(stale.list.active, "a")
})

test("no config, a helper that does not serve the provider, or a wrong-shaped answer shows no account list", async () => {
  const f = fixture({ describe: { ...DESCRIBE, providers: ["claude"] }, "accounts:claude": { accounts: "nope" } })
  try {
    assert.equal(await createAccountHelper({ readConfig: () => undefined, log: () => {} }).accounts("claude"), undefined)
    const helper = createAccountHelper({ readConfig: () => f.config, log: () => {} })
    assert.equal(await helper.accounts("codex"), undefined, "codex is not one of its providers")
    assert.equal(await helper.accounts("claude"), undefined, "an answer outside the protocol is dropped, not drawn")
    assert.equal(f.requests().filter((r) => r.provider === "codex").length, 0, "nothing is asked of a provider it does not serve")
  } finally {
    f.done()
  }
})

test("a handover is asked once in the background, and the switch answers every fault from before it", async () => {
  const f = fixture({ describe: DESCRIBE, "handover:claude": { outcome: "switched", active: { id: "b", label: "b@example.com" } } })
  let clock = AFTER_FAULT
  const heard: string[] = []
  try {
    const helper = createAccountHelper({ readConfig: () => f.config, now: () => clock, log: () => {}, onSwitch: (p, c) => heard.push(`${p}:${c.active.id}`) })
    assert.equal(helper.switchedSince("claude", FAULT), undefined)
    assert.equal(helper.requestHandover("claude", FAULT), true, "the request is under way")
    assert.equal(helper.requestHandover("claude", { ...FAULT, at: "2026-12-02T10:00:00.500Z" }), true, "a second thread's fault joins the same request")
    await helper.idle()
    const asked = f.requests().filter((r) => r.op === "handover")
    assert.deepEqual(asked, [{ op: "handover", provider: "claude", protocol: 1, reason: { kind: "limit", window: "weekly", at: FAULT.at } }])
    assert.deepEqual(heard, ["claude:b"])
    assert.equal(helper.switchedSince("claude", FAULT)?.active.id, "b")
    assert.equal(helper.switchedSince("codex", FAULT), undefined, "a switch belongs to its own provider")
    const later = (ms: number, extra: object = {}) => ({ ...FAULT, at: new Date(clock + ms).toISOString(), ...extra })
    assert.equal(helper.switchedSince("claude", later(5_000))?.active.id, "b", "a process still on the old account hits its wall just after the switch")
    assert.equal(helper.switchedSince("claude", later(5_000, { window: "session" })), undefined, "another window is another wall")
    assert.equal(helper.switchedSince("claude", later(5_000, { model: "Fable 5" })), undefined, "a model's cap is another wall")
    assert.equal(helper.switchedSince("claude", later(9 * 60_000))?.active.id, "b", "a tool call that ran for minutes kept the old account until its next request")
    assert.equal(helper.switchedSince("claude", later(15 * 60_000)), undefined, "with no reset clock, a wall long after the switch is on the new account")
  } finally {
    f.done()
  }
})

test("a fault after the switch on the wall it left is answered by it, at any distance", async () => {
  const f = fixture({ describe: DESCRIBE, "handover:claude": { outcome: "switched", active: { id: "b", label: "b@example.com" } } })
  const clock = AFTER_FAULT
  const resetClock = { hour: 16, minute: 0, timeZone: "America/Los_Angeles" }
  try {
    const helper = createAccountHelper({ readConfig: () => f.config, now: () => clock, log: () => {} })
    helper.requestHandover("claude", { ...FAULT, resetClock })
    await helper.idle()
    const later = (ms: number, clockAt = resetClock) => ({ ...FAULT, resetClock: clockAt, at: new Date(clock + ms).toISOString() })
    assert.equal(helper.switchedSince("claude", later(20 * 60_000))?.active.id, "b", "a Codex turn kept the old account's app-server for twenty minutes")
    assert.equal(helper.switchedSince("claude", later(5_000, { ...resetClock, hour: 9 })), undefined, "another reset clock is the new account's own wall")
  } finally {
    f.done()
  }
})

test("a refusal holds off asking for five minutes, and the switches per hour are bounded", async () => {
  const f = fixture({ describe: DESCRIBE, "handover:claude": { outcome: "none", refusals: [{ id: "b", label: "b@example.com", reason: "needs login" }] } })
  let clock = AFTER_FAULT
  const lines: string[] = []
  try {
    const helper = createAccountHelper({ readConfig: () => f.config, now: () => clock, log: (m) => lines.push(m) })
    assert.equal(helper.requestHandover("claude", FAULT), true)
    await helper.idle()
    assert.ok(lines.some((m) => m.includes("no account can take over (b@example.com: needs login)")), lines.join("\n"))
    assert.equal(helper.switchedSince("claude", FAULT), undefined)
    clock += 60_000
    assert.equal(helper.requestHandover("claude", FAULT), false, "inside the cooldown nothing is asked")
    clock += 5 * 60_000
    f.set({ describe: DESCRIBE, "handover:claude": { outcome: "switched", active: { id: "b", label: "b" } } })
    for (let i = 0; i < 6; i++) {
      helper.requestHandover("claude", { ...FAULT, at: new Date(clock - 1).toISOString() })
      await helper.idle()
      clock += 60_000
    }
    assert.equal(f.requests().filter((r) => r.op === "handover").length, 1 + 4, "four switches an hour, then threads wait out their windows")
  } finally {
    f.done()
  }
})

// AN ACCOUNT WHOSE PLAN HAS ENDED. Its own reason kind, sent only to a helper that lists it: one written
// before it would read the request as a limit, or fail it.
const PLAN_FAULT = { window: "plan" as const, at: FAULT.at }
const PLAN_DESCRIBE = { ...DESCRIBE, ops: ["accounts", "handover", "use"], handoverReasons: ["limit", "plan"] }

test("an ended plan is handed over with its own reason, and only to a helper that lists it", async () => {
  const switched = { "handover:claude": { outcome: "switched", active: { id: "b", label: "b@example.com" } } }
  const f = fixture({ describe: PLAN_DESCRIBE, ...switched })
  const old = fixture({ describe: DESCRIBE, ...switched })
  const only = fixture({ describe: { ...PLAN_DESCRIBE, handoverReasons: ["plan"] }, ...switched })
  try {
    const helper = createAccountHelper({ readConfig: () => f.config, now: () => AFTER_FAULT, log: () => {} })
    assert.equal(helper.requestHandover("claude", PLAN_FAULT), true)
    await helper.idle()
    assert.deepEqual(f.requests().filter((r) => r.op === "handover").map((r) => r.reason), [{ kind: "plan", at: FAULT.at }])
    assert.equal(helper.switchedSince("claude", PLAN_FAULT)?.active.id, "b")
    assert.equal(helper.switchedSince("claude", { ...FAULT, at: new Date(AFTER_FAULT + 5_000).toISOString() }), undefined, "a limit after it is the new account's own")

    const older = createAccountHelper({ readConfig: () => old.config, now: () => AFTER_FAULT, log: () => {} })
    older.requestHandover("claude", PLAN_FAULT)
    await older.idle()
    assert.deepEqual(old.requests().filter((r) => r.op === "handover"), [])
    assert.equal(older.switchedSince("claude", PLAN_FAULT), undefined)
    older.requestHandover("claude", FAULT)
    await older.idle()
    assert.equal(older.switchedSince("claude", FAULT)?.active.id, "b", "and its limits are handed over as before")

    const plansOnly = createAccountHelper({ readConfig: () => only.config, now: () => AFTER_FAULT, log: () => {} })
    plansOnly.requestHandover("claude", FAULT)
    await plansOnly.idle()
    assert.deepEqual(only.requests().filter((r) => r.op === "handover"), [], "a list without limits is not asked about one")
  } finally {
    f.done()
    old.done()
    only.done()
  }
})

test("the account a person picks is used: every stop before it is answered, and nothing holds it back", async () => {
  const f = fixture({
    describe: PLAN_DESCRIBE,
    "accounts:claude": ACCOUNTS,
    "handover:claude": { outcome: "none", refusals: [] },
    "use:claude": { outcome: "switched", active: { id: "b", label: "b@example.com" } },
  })
  let clock = AFTER_FAULT
  const heard: string[] = []
  try {
    const helper = createAccountHelper({ readConfig: () => f.config, now: () => clock, log: () => {}, onSwitch: (p, c) => heard.push(`${p}:${c.active.id}`) })
    const before = await helper.accounts("claude")
    assert.equal(before?.canUse, true)
    helper.requestHandover("claude", FAULT)
    await helper.idle()
    assert.equal(helper.requestHandover("claude", FAULT), false, "the helper has just refused")

    f.set({ describe: PLAN_DESCRIBE, "accounts:claude": { ...ACCOUNTS, active: "b" }, "handover:claude": { outcome: "none", refusals: [] }, "use:claude": { outcome: "switched", active: { id: "b", label: "b@example.com" } } })
    assert.deepEqual(await helper.use("claude", "b"), { outcome: "switched", label: "b@example.com" })
    assert.deepEqual(f.requests().filter((r) => r.op === "use"), [{ op: "use", provider: "claude", id: "b", protocol: 1 }])
    assert.deepEqual(heard, ["claude:b"])
    assert.equal((await helper.accounts("claude"))?.active, "b", "the list read before the switch is gone")
    for (const fault of [FAULT, PLAN_FAULT]) {
      assert.equal(helper.switchedSince("claude", fault)?.active.id, "b")
      assert.equal(helper.switchedSince("claude", { ...fault, at: new Date(clock + 5_000).toISOString() })?.active.id, "b", "a request still on the old account fails just after")
    }
    assert.equal(helper.switchedSince("claude", { ...FAULT, at: new Date(clock + 15 * 60_000).toISOString() }), undefined)
    clock += 15 * 60_000
    assert.equal(helper.requestHandover("claude", { ...FAULT, at: new Date(clock - 1).toISOString() }), true, "the old refusal holds nothing back on the new account")
    await helper.idle()
  } finally {
    f.done()
  }
})

test("a pick the helper refuses, fails or does not offer says why and changes nothing", async () => {
  const f = fixture({ describe: PLAN_DESCRIBE, "accounts:claude": ACCOUNTS, "use:claude": { outcome: "none", reason: "b@example.com needs a sign-in" } })
  const heard: string[] = []
  try {
    const make = () => createAccountHelper({ readConfig: () => f.config, now: () => AFTER_FAULT, log: () => {}, onSwitch: () => heard.push("switched") })
    const helper = make()
    assert.deepEqual(await helper.use("claude", "b"), { outcome: "none", reason: "b@example.com needs a sign-in" })
    f.set({ describe: PLAN_DESCRIBE, "accounts:claude": ACCOUNTS, "use:claude": "fail" })
    const failed = await helper.use("claude", "b")
    assert.ok(failed.outcome === "none" && failed.reason.includes("broken helper"), JSON.stringify(failed))
    assert.equal(helper.switchedSince("claude", FAULT), undefined)

    f.set({ describe: DESCRIBE, "accounts:claude": ACCOUNTS })
    const old = make()
    assert.equal((await old.accounts("claude"))?.canUse, undefined, "no row offers it")
    assert.equal((await old.use("claude", "b")).outcome, "none")
    assert.equal(f.requests().filter((r) => r.op === "use").length, 2, "and the helper is not asked for what it does not list")
    assert.deepEqual(heard, [])
  } finally {
    f.done()
  }
})

test("a helper that fails at a handover is a refusal, not a switch", async () => {
  const f = fixture({ describe: DESCRIBE, "handover:claude": "fail" })
  try {
    const helper = createAccountHelper({ readConfig: () => f.config, now: () => AFTER_FAULT, log: () => {} })
    helper.requestHandover("claude", FAULT)
    await helper.idle()
    assert.equal(helper.switchedSince("claude", FAULT), undefined)
    assert.equal(helper.requestHandover("claude", FAULT), false)
  } finally {
    f.done()
  }
})

// The server's own helper ages out the gauge's cached reading when it switches, before the scheduler
// it kicks reads the quota: the new account may be signed in through the credential alone, which
// leaves `.claude.json`'s email, and so the reading's stamp, where it was (claude-quota.ts).
test("the server's helper ages out the provider's cached quota reading when it switches", async () => {
  const f = fixture({ describe: DESCRIBE, "handover:claude": { outcome: "switched", active: { id: "b", label: "b@example.com" } } })
  const root = mkdtempSync(join(tmpdir(), "frizz-account-helper-home-"))
  const names = ["HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "CLAUDE_CONFIG_DIR"] as const
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]))
  try {
    // The cache root, the machine config and the config dir are all the fixture's.
    process.env.HOME = root
    process.env.XDG_CACHE_HOME = join(root, "cache")
    process.env.XDG_DATA_HOME = join(root, "data")
    process.env.CLAUDE_CONFIG_DIR = join(root, "claude")
    resetFrizzRoots()
    const cacheDir = join(frizzRoots().cache, "quota-cache")
    mkdirSync(cacheDir, { recursive: true })
    const record = join(cacheDir, `claude-${createHash("sha256").update(process.env.CLAUDE_CONFIG_DIR).digest("hex").slice(0, 12)}.json`)
    const at = Date.now()
    writeFileSync(record, JSON.stringify({ at, account: "a@example.com", quota: { status: "ok", windows: [{ key: "weekly", label: "Weekly", usedPercent: 100 }] } }))
    writeMachineConfig(root, ACCOUNT_HELPER_CONFIG_KEY, f.config)
    const heard: string[] = []
    const stop = onAccountSwitch(root, (provider) => heard.push(`${provider}:${(JSON.parse(readFileSync(record, "utf8")) as { at: number }).at < at - 86_400_000}`))
    const helper = accountHelper(root)
    assert.equal(helper.requestHandover("claude", FAULT), true)
    await helper.idle()
    stop()
    assert.deepEqual(heard, ["claude:true"], "the reading is aged out before anyone hears of the switch")
  } finally {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
    resetFrizzRoots()
    rmSync(root, { recursive: true, force: true })
    f.done()
  }
})

const NAMED = {
  active: "a",
  accounts: [
    { id: "a", label: "Work", email: "work@example.com", state: "ok", windows: [{ key: "weekly", label: "Weekly", usedPercent: 96 }] },
    { id: "b", label: "Research", email: "research@example.com", state: "ok", windows: [{ key: "weekly", label: "Weekly", usedPercent: 12 }] },
    { id: "c", label: "Shared", state: "error", windows: [{ key: "weekly", label: "Weekly", usedPercent: 1 }] },
    { id: "d", label: "Shared", state: "needs-login", windows: [] },
  ],
}
const SESSIONS = { ...DESCRIBE, ops: ["accounts", "handover", "session"] }

test("a thread's account is offered only when the operator turned it on and the helper can sign one in", async () => {
  const f = fixture({ describe: SESSIONS, "accounts:claude": NAMED })
  try {
    const helperFor = (config: AccountHelperConfig | undefined) => createAccountHelper({ readConfig: () => config, log: () => {} })
    const off = helperFor(f.config)
    assert.equal(await off.threadAccounts!(), undefined)
    await assert.rejects(off.threadAccount!("research@example.com"), { message: THREAD_ACCOUNTS_OFF })
    assert.deepEqual(f.requests(), [], "off, the helper is not even asked")

    const on = { ...f.config, threadAccounts: true }
    const helper = helperFor(on)
    assert.deepEqual((await helper.threadAccounts!())?.accounts.map((a) => a.id), ["a", "b", "c", "d"])
    for (const named of ["b", "Research", " research@EXAMPLE.com "]) {
      assert.deepEqual(await helper.threadAccount!(named), { id: "b", name: "research@example.com" }, named)
    }
    await assert.rejects(helper.threadAccount!("nobody@example.com"), /nobody@example\.com/)
    await assert.rejects(helper.threadAccount!("shared"), /c, d/, "two accounts of one name are told apart by id, never guessed between")
    assert.equal((await helper.threadAccount!("d")).id, "d")

    f.set({ describe: DESCRIBE, "accounts:claude": NAMED })
    const older = helperFor(on)
    assert.equal(await older.threadAccounts!(), undefined, "a helper that does not list `session` offers nothing")
    await assert.rejects(older.threadAccount!("b"))
  } finally {
    f.done()
  }
})

test("an account's sign-in is asked at every start, needs no opt-in, and is never another account's", async () => {
  const ready = (id: string, credentialDir = "/accounts/b") => ({ outcome: "ready", account: { id, label: "Research" }, credentialDir })
  const f = fixture({ describe: SESSIONS, session: ready("b") })
  const account = { id: "b", name: "research@example.com" }
  try {
    const helper = createAccountHelper({ readConfig: () => f.config, log: () => {} })
    assert.deepEqual(await Promise.all([helper.credentialDir!(account), helper.credentialDir!(account)]), ["/accounts/b", "/accounts/b"])
    assert.deepEqual(f.requests(), [{ op: "session", provider: "claude", id: "b", protocol: 1 }], "two starts at once share one run")
    await helper.credentialDir!(account)
    assert.equal(f.requests().length, 2, "a later start asks again: the sign-in may have been renewed since")

    for (const answer of [
      { outcome: "none", reason: "sign in again" },
      ready("a"),
      ready("b", "relative/dir"),
      "fail",
      "garbage",
    ]) {
      f.set({ describe: SESSIONS, session: answer })
      await assert.rejects(helper.credentialDir!(account), (error: Error) => error instanceof AccountSignInError && error.message.includes(account.name), JSON.stringify(answer))
    }
    await assert.rejects(createAccountHelper({ readConfig: () => undefined, log: () => {} }).credentialDir!(account), AccountSignInError)
  } finally {
    f.done()
  }
})

test("a named account's usage is its own row, and a row the helper could not read is no reading", async () => {
  const f = fixture({ describe: SESSIONS, "accounts:claude": NAMED })
  try {
    const helper = createAccountHelper({ readConfig: () => f.config, log: () => {} })
    const quota = (id: string) => helper.accountQuota!({ id, name: id })
    assert.deepEqual((await quota("b"))?.windows.map((w) => w.usedPercent), [12])
    for (const id of ["c", "d", "gone"]) assert.equal(await quota(id), undefined, id)
  } finally {
    f.done()
  }
})
