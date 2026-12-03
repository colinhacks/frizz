import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createAccountHelper, runHelperCommand, type AccountHelperConfig } from "./account-helper.ts"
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
  const key = request.op === "accounts" || request.op === "handover" ? request.op + ":" + request.provider : request.op
  const seen = fs.readFileSync(logPath, "utf8").split("\\n").filter(Boolean).filter((l) => JSON.parse(l).op === request.op).length
  const scripted = answers[key]
  // { delays: [ms, …], answer }: the Nth request of this op waits delays[N-1] before answering.
  const answer = scripted && scripted.delays ? scripted.answer : scripted
  const delay = scripted && scripted.delays ? scripted.delays[seen - 1] || 0 : 0
  if (delay) return setTimeout(() => process.stdout.write(JSON.stringify(answer)), delay)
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

test("the account in use carries the provider's own reading, so its row and the gauge above it agree", async () => {
  // The helper read account a at 96% used a minute ago; the gauge has just read it at 97%.
  const f = fixture({ describe: DESCRIBE, "accounts:claude": {
    active: "a",
    accounts: [
      { id: "a", label: "a@example.com", state: "ok", windows: [{ key: "weekly", label: "Weekly", usedPercent: 96 }, { key: "weekly-fable", label: "Weekly (Fable)", usedPercent: 3 }] },
      { id: "c", label: "c@example.com", state: "ok", windows: [{ key: "weekly", label: "Weekly", usedPercent: 40 }] },
    ],
  } })
  try {
    const helper = createAccountHelper({ readConfig: () => f.config, log: () => {} })
    const gauge = { key: "weekly", label: "Weekly", usedPercent: 97, resetsAt: 1_800_000_000 }
    const snapshot = await withHelperAccounts({
      claude: { status: "ok", account: "a@example.com", windows: [{ key: "5h", label: "5h", usedPercent: 19 }, gauge] },
      codex: { status: "unavailable", windows: [] },
    }, helper, { claude: "a@example.com" })
    const accounts = snapshot.claude.helperAccounts?.accounts ?? []
    const weekly = (id: string) => accounts.find((a) => a.id === id)?.windows.find((w) => w.key === "weekly")?.usedPercent
    assert.equal(weekly("a"), 97, "the account in use reads what the gauge reads")
    assert.equal(weekly("c"), 40, "every other account keeps the helper's reading")
    assert.equal(accounts.find((a) => a.id === "a")?.windows.find((w) => w.key === "weekly-fable")?.usedPercent, 3, "a window the provider did not report keeps the helper's")

    // A provider read that failed has nothing to agree with, so the helper's reading stands.
    const failed = await withHelperAccounts({ claude: { status: "unavailable", windows: [] }, codex: { status: "unavailable", windows: [] } }, helper, { claude: "a@example.com" })
    assert.equal(failed.claude.helperAccounts?.accounts.find((a) => a.id === "a")?.windows.find((w) => w.key === "weekly")?.usedPercent, 96)
  } finally {
    f.done()
  }
})

test("a switch the helper made on its own is not hidden behind the held list: the gauge's account is the one in use", async () => {
  // The helper rotated from a to c by itself; Frizz still holds the list it read while a was signed in.
  const before = {
    active: "a",
    accounts: [
      { id: "a", label: "a@example.com", state: "ok", windows: [{ key: "5h", label: "5h", usedPercent: 3 }] },
      { id: "c", label: "C@example.com", state: "ok", windows: [{ key: "5h", label: "5h", usedPercent: 0 }] },
    ],
  }
  const f = fixture({ describe: DESCRIBE, "accounts:claude": before })
  try {
    const clock = 0
    const helper = createAccountHelper({ readConfig: () => f.config, now: () => clock, log: () => {} })
    assert.equal((await helper.accounts("claude", "a@example.com"))?.active, "a")
    f.set({ describe: DESCRIBE, "accounts:claude": { ...before, active: "c" } })
    assert.equal((await helper.accounts("claude", "c@example.com"))?.active, "c", "inside the minute, a new sign-in waits for a fresh list")
    assert.equal(f.requests().filter((r) => r.op === "accounts").length, 2)
    assert.equal((await helper.accounts("claude", "c@example.com"))?.active, "c")
    assert.equal(f.requests().filter((r) => r.op === "accounts").length, 2, "and that list is then held like any other")

    // A helper that has not caught up still names a; the credential, and the gauge read with it, say c.
    f.set({ describe: DESCRIBE, "accounts:claude": before })
    const gauge = { claude: { status: "ok" as const, account: "c@example.com", windows: [{ key: "5h", label: "5h", usedPercent: 1 }] }, codex: { status: "unavailable" as const, windows: [] } }
    const snapshot = await withHelperAccounts(gauge, helper, { claude: "a@example.com" })
    const list = (await withHelperAccounts(gauge, helper, { claude: "c@example.com" })).claude.helperAccounts
    assert.equal(snapshot.claude.helperAccounts?.active, "a")
    assert.equal(list?.active, "c", "the row labeled with the signed-in email is the one ticked")
    const fiveHour = (id: string) => list?.accounts.find((a) => a.id === id)?.windows.find((w) => w.key === "5h")?.usedPercent
    assert.equal(fiveHour("c"), 1, "and it carries the gauge's reading")
    assert.equal(fiveHour("a"), 3, "while the account the helper named keeps its own")
  } finally {
    f.done()
  }
})

test("a reading taken for another account, or for no known one, leaves the in-use row its own reading", async () => {
  // The quota cache still holds a's reading after the credential moved to c (a Codex memo, a Claude
  // reading served while it refreshes). Laying it over c's row would show a's usage under c.
  const f = fixture({ describe: DESCRIBE, "accounts:claude": {
    active: "c",
    accounts: [
      { id: "a", label: "a@example.com", state: "ok", windows: [{ key: "weekly", label: "Weekly", usedPercent: 99 }] },
      { id: "c", label: "c@example.com", state: "ok", windows: [{ key: "weekly", label: "Weekly", usedPercent: 2 }] },
    ],
  } })
  try {
    const helper = createAccountHelper({ readConfig: () => f.config, log: () => {} })
    const reading = (account: string | undefined) => ({
      claude: { status: "ok" as const, ...(account ? { account } : {}), windows: [{ key: "weekly", label: "Weekly", usedPercent: 99 }] },
      codex: { status: "unavailable" as const, windows: [] },
    })
    const weeklyOfC = async (account: string | undefined) => (await withHelperAccounts(reading(account), helper, { claude: "c@example.com" })).claude.helperAccounts?.accounts.find((a) => a.id === "c")?.windows[0]?.usedPercent
    assert.equal(await weeklyOfC("a@example.com"), 2, "the previous account's reading stays off the new account's row")
    assert.equal(await weeklyOfC(undefined), 2, "and so does a reading that names no account (the rollout tail)")
    assert.equal(await weeklyOfC("C@Example.com"), 99, "the signed-in account's own reading is laid over, whatever its case")
  } finally {
    f.done()
  }
})

test("a read that a sign-in superseded does not evict the newer account's list", async () => {
  // a's read is slow; c signs in meanwhile and c's read answers first. a's late answer must not replace
  // c's held list, or c's next poll starts a third read and waits on it.
  const f = fixture({ describe: DESCRIBE, "accounts:claude": { delays: [300, 0], answer: ACCOUNTS } })
  try {
    const helper = createAccountHelper({ readConfig: () => f.config, now: () => 0, log: () => {} })
    const slow = helper.accounts("claude", "a@example.com")
    // Let a's read reach the helper before c's starts, so a is the first request and takes the delay.
    const until = Date.now() + 5_000
    while (f.requests().filter((r) => r.op === "accounts").length < 1 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 10))
    await helper.accounts("claude", "c@example.com")
    await slow
    await helper.accounts("claude", "c@example.com")
    assert.equal(f.requests().filter((r) => r.op === "accounts").length, 2, "c's list is still the held one")
  } finally {
    f.done()
  }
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
