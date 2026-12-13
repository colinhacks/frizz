import { test } from "node:test"
import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, delimiter, dirname, join } from "node:path"
import type { AccountLoginStatus } from "@frizz/shared"
import { createAccountLogin, lastMeaningfulLine, loginEnvironment, signInUrlFrom } from "./account-login.ts"

// Real children over real pipes: each provider CLI is a small node script standing in for it, so the
// whole path (spawn, output parsing, stdin, the JSON-RPC exchange, the loopback replay, the exit) runs.

const CLAUDE_URL = "https://claude.example/oauth/authorize?z-challenge"

// `claude auth login`, as 2.1.346 behaves over pipes: the address in an OSC 8 hyperlink, then the prompt.
// A pasted "good-code" signs in. A code without its "#" is refused on stderr and another is read, with
// no prompt printed again; one with a "#" that is not good ends the CLI with its reason (both measured
// against the real 2.1.346, 2026-12-13). "ask-again" is refused WITH the prompt, as a later CLI may do.
const FAKE_CLAUDE = `#!/usr/bin/env node
const { writeFileSync } = require("node:fs")
if (process.env.FAKE_LOG) writeFileSync(process.env.FAKE_LOG, JSON.stringify({ argv: process.argv.slice(2), browser: process.env.BROWSER ?? null, pid: process.pid }))
process.stdout.write("Opening browser to sign in…\\n")
process.stdout.write("If the browser didn't open, visit:\\n\\x1b]8;;${CLAUDE_URL}\\x07${CLAUDE_URL}\\x1b]8;;\\x07\\nPaste code here if prompted > ")
let buffer = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, index); buffer = buffer.slice(index + 1)
    if (line === "good-code") { process.stdout.write("\\nLogin successful.\\n"); process.exit(0) }
    if (line === "ask-again") { process.stdout.write("\\nInvalid code. Check it and try again.\\nPaste code here if prompted > "); continue }
    if (!line.includes("#")) { process.stderr.write("That doesn't look like the full code. Copy all of it, including the # in the middle.\\n\\n"); continue }
    process.stderr.write("Couldn't log in: That code wasn't accepted. Sign in again to get a new code.\\n\\n")
    setTimeout(() => process.exit(1), 120)
  }
})
`

// `codex app-server`'s login: a real localhost listener at /auth/callback, a real JSON-RPC exchange.
const FAKE_CODEX = `#!/usr/bin/env node
const http = require("node:http")
const { createInterface } = require("node:readline")
const fs = require("node:fs")
const path = require("node:path")
if (process.env.FAKE_LOG) fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({ argv: process.argv.slice(2), browser: process.env.BROWSER ?? null, pid: process.pid }))
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n")
const state = "state-" + process.pid
let server
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line)
  if (m.method === "initialize") send({ id: m.id, result: { userAgent: "frizz/0.0.1", codexHome: "/nowhere" } })
  if (m.method === "account/login/start") {
    // As codex-rs login/src/server.rs (0.177.4) behaves with the local success page: a good callback
    // answers 302 to its own /success and keeps listening; the flow ends, and the app-server reports
    // it, only when /success is asked for. FAKE_SUCCESS_LOCATION swaps that Location for another one.
    server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://127.0.0.1")
      if (process.env.FAKE_REQUESTS) fs.appendFileSync(process.env.FAKE_REQUESTS, url.pathname + "\\n")
      if (url.pathname === "/success") {
        res.writeHead(200, { "content-type": "text/html" }); res.end("Signed in")
        // FAKE_NO_COMPLETION: a Codex that saves its credential and never says so.
        if (!process.env.FAKE_NO_COMPLETION) send({ method: "account/login/completed", params: { loginId: "login-1", success: true, error: null } })
        // Real Codex may report completion a beat before its credential is on disk: write it late, or never.
        const delay = process.env.FAKE_AUTH_DELAY_MS ?? "300"
        if (delay !== "never") setTimeout(() => {
          fs.mkdirSync(process.env.CODEX_HOME, { recursive: true })
          fs.writeFileSync(path.join(process.env.CODEX_HOME, "auth.json"), JSON.stringify({ tokens: { access_token: "fake" } }))
        }, Number(delay))
        return
      }
      if (url.pathname !== "/auth/callback" || url.searchParams.get("state") !== state) { res.writeHead(400); res.end("State mismatch"); return }
      if (url.searchParams.get("code") !== "good") {
        res.writeHead(400); res.end("Token exchange failed")
        send({ method: "account/login/completed", params: { loginId: "login-1", success: false, error: "Token exchange failed" } })
        return
      }
      const port = server.address().port
      const location = (process.env.FAKE_SUCCESS_LOCATION ?? "http://127.0.0.1:{port}/success?id_token=x&needs_setup=false").replace("{port}", String(port))
      res.writeHead(302, { location }); res.end()
    }).listen(0, "127.0.0.1", () => {
      const redirect = encodeURIComponent("http://localhost:" + server.address().port + "/auth/callback")
      send({ id: m.id, result: { type: "chatgpt", loginId: "login-1", authUrl: "https://auth.example/oauth/authorize?redirect_uri=" + redirect + "&state=" + state } })
    })
  }
  if (m.method === "account/login/cancel") { server?.close(); send({ id: m.id, result: {} }) }
})
`

// The credential reader also counts an API key in this process's environment as signed in, which would
// let a Codex test pass without the file it is about. Hide those while these tests run.
const CODEX_KEY_ENV = ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"] as const

function fixture(t: { after(fn: () => void): void }, extraEnv: NodeJS.ProcessEnv = {}, options: { credentialWaitMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "frizz-account-login-"))
  const saved = CODEX_KEY_ENV.map((name) => [name, process.env[name]] as const)
  for (const name of CODEX_KEY_ENV) delete process.env[name]
  t.after(() => { for (const [name, value] of saved) if (value !== undefined) process.env[name] = value })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const write = (name: string, body: string) => {
    const file = join(dir, name)
    writeFileSync(file, body)
    chmodSync(file, 0o755)
    return file
  }
  const log = join(dir, "log.json")
  const codexHome = join(dir, "codex-home")
  const login = createAccountLogin({ env: { ...process.env, FAKE_LOG: log, CODEX_HOME: codexHome, ...extraEnv }, retentionMs: 60_000, ...options })
  t.after(() => login.stop())
  return { claudeBin: write("claude", FAKE_CLAUDE), codexBin: write("codex", FAKE_CODEX), log, login, codexHome, readLog: () => JSON.parse(readFileSync(log, "utf8")) as { argv: string[]; browser: string | null; pid: number } }
}

async function until(read: () => AccountLoginStatus | null, done: (status: AccountLoginStatus | null) => boolean, what: string): Promise<AccountLoginStatus | null> {
  const deadline = Date.now() + 10_000
  for (;;) {
    const status = read()
    if (done(status)) return status
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; last status ${JSON.stringify(status)}`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

test("signInUrlFrom reads the OSC 8 target, and plain text when there is no hyperlink", () => {
  assert.equal(signInUrlFrom(`visit:\n\x1b]8;;${CLAUDE_URL}\x07shown text\x1b]8;;\x07\n`), CLAUDE_URL)
  assert.equal(signInUrlFrom("navigate to this URL:\n\nhttps://auth.example/authorize?a=1&b=2\n\nOn a remote"), "https://auth.example/authorize?a=1&b=2")
  assert.equal(signInUrlFrom("Opening browser to sign in…\n"), undefined)
})

test("lastMeaningfulLine skips the prompt, the address and blank lines", () => {
  assert.equal(lastMeaningfulLine(`Invalid code\n${CLAUDE_URL}\n\x1b[2mPaste code here if prompted > \x1b[0m\n\n`), "Invalid code")
  assert.equal(lastMeaningfulLine("\n\n"), undefined)
})

test("the login's environment points $BROWSER at a no-op off Windows", () => {
  assert.equal(loginEnvironment({ BROWSER: "firefox" }, "darwin").BROWSER, "true")
  assert.equal(loginEnvironment({}, "linux").BROWSER, "true")
  assert.equal(loginEnvironment({}, "win32").BROWSER, undefined)
})

test("Claude: the address arrives, a refused code goes back to the box, a good one signs in", async (t) => {
  const f = fixture(t)
  const started = f.login.start("claude", { claudeBin: f.claudeBin })
  assert.equal(started.phase, "starting")
  const waiting = await until(() => f.login.status(started.attemptId), (s) => s?.phase === "waiting", "the address")
  assert.equal(waiting?.url, CLAUDE_URL)
  const spawned = f.readLog()
  assert.deepEqual(spawned.argv, ["auth", "login"])
  assert.equal(spawned.browser, "true", "the CLI cannot open a browser on the machine")

  assert.equal(f.login.start("claude", { claudeBin: f.claudeBin }).attemptId, started.attemptId, "a second start joins the running attempt")

  // Refused on stderr, with no prompt after it: the CLI is reading another code, so the card is too.
  const refused = await f.login.submit(started.attemptId, "half-a-code")
  assert.equal(refused.error, undefined)
  assert.equal(refused.status?.phase, "verifying")
  const back = await until(() => f.login.status(started.attemptId), (s) => s?.phase !== "verifying", "the refusal")
  assert.equal(back?.phase, "waiting")
  assert.equal(back?.detail, "That doesn't look like the full code. Copy all of it, including the # in the middle.")

  // Refused with the prompt printed again: back to the box at once.
  await f.login.submit(started.attemptId, "ask-again")
  const again = await until(() => f.login.status(started.attemptId), (s) => s?.phase === "waiting", "the prompt again")
  assert.equal(again?.detail, "Invalid code. Check it and try again.")

  const twoLines = await f.login.submit(started.attemptId, "two\nlines")
  assert.ok(twoLines.error, "a paste with a newline is refused, never written")
  assert.equal(twoLines.status?.phase, "waiting")
  await f.login.submit(started.attemptId, "  good-code  ")
  const done = await until(() => f.login.status(started.attemptId), (s) => s?.phase === "succeeded" || s?.phase === "failed", "the verdict")
  assert.equal(done?.phase, "succeeded")
  assert.equal(done?.url, undefined, "the address is dropped with the attempt's output")

  const next = f.login.start("claude", { claudeBin: f.claudeBin })
  assert.notEqual(next.attemptId, started.attemptId, "a finished attempt is replaced, not rejoined")
})

test("Claude: an exit reports the CLI's last line", async (t) => {
  const f = fixture(t)
  const { attemptId } = f.login.start("claude", { claudeBin: f.claudeBin })
  await until(() => f.login.status(attemptId), (s) => s?.phase === "waiting", "the address")
  await f.login.submit(attemptId, "wrong#code")
  const done = await until(() => f.login.status(attemptId), (s) => s?.phase !== "verifying", "the failure")
  assert.equal(done?.phase, "failed", "a line the CLI dies right after is its verdict, not a refusal to retry")
  assert.equal(done?.detail, "Couldn't log in: That code wasn't accepted. Sign in again to get a new code.")
})

test("cancel ends the CLI and forgets the attempt; stop ends every attempt", async (t) => {
  const f = fixture(t)
  const { attemptId } = f.login.start("claude", { claudeBin: f.claudeBin })
  await until(() => f.login.status(attemptId), (s) => s?.phase === "waiting", "the address")
  const { pid } = f.readLog()
  assert.ok(alive(pid))
  f.login.cancel(attemptId)
  assert.equal(f.login.status(attemptId), null)
  await until(() => (alive(pid) ? null : ({} as AccountLoginStatus)), (s) => s !== null, "the CLI to exit")
  const late = await f.login.submit(attemptId, "good-code")
  assert.ok(late.error, "a paste into a cancelled sign-in is refused")
  assert.equal(late.status, null)

  const codex = f.login.start("codex", { codexBin: f.codexBin })
  await until(() => f.login.status(codex.attemptId), (s) => s?.phase === "waiting", "the Codex address")
  const codexPid = f.readLog().pid
  f.login.stop()
  assert.equal(f.login.status(codex.attemptId), null)
  await until(() => (alive(codexPid) ? null : ({} as AccountLoginStatus)), (s) => s !== null, "the app-server to exit")
})

test("a CLI that does not resolve fails the attempt with why, rather than throwing", async (t) => {
  const f = fixture(t)
  const status = f.login.start("claude", { claudeBin: join(tmpdir(), "no-such-claude-binary") })
  const done = await until(() => f.login.status(status.attemptId), (s) => s?.phase === "failed", "the failure")
  assert.match(done?.detail ?? "", /ENOENT/, "the spawn's own reason reaches the card")
})

test("an attempt that outlives its lifetime fails and its CLI is ended", async (t) => {
  const f = fixture(t)
  const login = createAccountLogin({ env: { ...process.env, FAKE_LOG: f.log }, lifetimeMs: 2000 })
  t.after(() => login.stop())
  const { attemptId } = login.start("claude", { claudeBin: f.claudeBin })
  await until(() => login.status(attemptId), (s) => s?.phase === "waiting", "the address")
  const { pid } = f.readLog()
  // The CLI never exits by itself, so only the lifetime can fail it.
  await until(() => login.status(attemptId), (s) => s?.phase === "failed", "the timeout")
  await until(() => (alive(pid) ? null : ({} as AccountLoginStatus)), (s) => s !== null, "the CLI to exit")
})

test("Codex: the app-server's address, then a pasted callback replayed to its listener signs in", async (t) => {
  const f = fixture(t)
  const { attemptId } = f.login.start("codex", { codexBin: f.codexBin })
  const waiting = await until(() => f.login.status(attemptId), (s) => s?.phase === "waiting", "the address")
  assert.deepEqual(f.readLog().argv, ["app-server"])
  const authUrl = new URL(waiting!.url!)
  const redirect = new URL(authUrl.searchParams.get("redirect_uri")!)
  const state = authUrl.searchParams.get("state")!

  // Refused before anything is sent: another host, another port, another path, another attempt's state.
  for (const pasted of [
    `http://evil.example:${redirect.port}/auth/callback?code=good&state=${state}`,
    `http://localhost:${Number(redirect.port) + 1}/auth/callback?code=good&state=${state}`,
    `http://localhost:${redirect.port}/other?code=good&state=${state}`,
    `http://localhost:${redirect.port}/auth/callback?code=good&state=forged`,
    `http://user:pw@localhost:${redirect.port}/auth/callback?code=good&state=${state}`,
    `http://localhost:${redirect.port}/auth/callback?state=${state}`,
  ]) {
    const refused = await f.login.submit(attemptId, pasted)
    assert.ok(refused.error, `refused: ${pasted}`)
    assert.equal(refused.status?.phase, "waiting", `still waiting after: ${pasted}`)
  }

  const taken = await f.login.submit(attemptId, `http://localhost:${redirect.port}/auth/callback?code=good&scope=openid&state=${state}`)
  assert.equal(taken.error, undefined)
  const done = await until(() => f.login.status(attemptId), (s) => s?.phase === "succeeded" || s?.phase === "failed", "the verdict")
  assert.equal(done?.phase, "succeeded")
})

test("Codex: a credential saved with no completion message still signs the card in", async (t) => {
  const f = fixture(t, { FAKE_NO_COMPLETION: "1" })
  const { attemptId } = f.login.start("codex", { codexBin: f.codexBin })
  const waiting = await until(() => f.login.status(attemptId), (s) => s?.phase === "waiting", "the address")
  const authUrl = new URL(waiting!.url!)
  const port = new URL(authUrl.searchParams.get("redirect_uri")!).port
  await f.login.submit(attemptId, `http://localhost:${port}/auth/callback?code=good&state=${authUrl.searchParams.get("state")}`)
  const done = await until(() => f.login.status(attemptId), (s) => s?.phase === "succeeded" || s?.phase === "failed", "the verdict")
  assert.equal(done?.phase, "succeeded")
})

test("an explicit relative path to either CLI is relative to where Frizz runs", async (t) => {
  const f = fixture(t)
  // Run from the fakes' own folder, where `./claude` and `./codex` name them and the home folder and the
  // PATH hold no such files.
  const launchedFrom = process.cwd()
  t.after(() => process.chdir(launchedFrom))
  process.chdir(dirname(f.codexBin))
  const codex = f.login.start("codex", { codexBin: "./codex" })
  const claude = f.login.start("claude", { claudeBin: "./claude" })
  process.chdir(launchedFrom)
  for (const { attemptId, backend } of [codex, claude]) {
    const settled = await until(() => f.login.status(attemptId), (s) => s?.phase !== "starting", `the ${backend} address`)
    assert.equal(settled?.phase, "waiting", `${backend}: ${settled?.detail}`)
  }
})

test("a CLI found under a relative PATH folder is relative to where Frizz runs", async (t) => {
  const f = fixture(t)
  const folder = dirname(f.codexBin)
  const launchedFrom = process.cwd()
  t.after(() => process.chdir(launchedFrom))
  // The fakes' folder on the PATH by its name alone, from the folder above it, and as `.` from itself.
  for (const [entry, runFrom] of [[basename(folder), dirname(folder)], [".", folder]]) {
    const login = createAccountLogin({ env: { ...process.env, FAKE_LOG: f.log, CODEX_HOME: f.codexHome, PATH: `${entry}${delimiter}${process.env.PATH}` } })
    t.after(() => login.stop())
    process.chdir(runFrom)
    const codex = login.start("codex", {})
    const claude = login.start("claude", {})
    // Each provider resolves its CLI once its runtime is ready, a tick later: stay put until both have.
    const settled = await Promise.all([codex, claude].map(({ attemptId, backend }) =>
      until(() => login.status(attemptId), (s) => s?.phase !== "starting", `the ${backend} address`)))
    process.chdir(launchedFrom)
    login.stop()
    for (const s of settled) assert.equal(s?.phase, "waiting", `PATH ${entry}, ${s?.backend}: ${s?.detail}`)
  }
})

test("Codex: success waits for the credential Frizz reads, with the app-server still running", async (t) => {
  const f = fixture(t, { FAKE_AUTH_DELAY_MS: "1500" })
  const { attemptId } = f.login.start("codex", { codexBin: f.codexBin })
  const waiting = await until(() => f.login.status(attemptId), (s) => s?.phase === "waiting", "the address")
  const authUrl = new URL(waiting!.url!)
  const port = new URL(authUrl.searchParams.get("redirect_uri")!).port
  const { pid } = f.readLog()
  await f.login.submit(attemptId, `http://localhost:${port}/auth/callback?code=good&state=${authUrl.searchParams.get("state")}`)
  // Codex has said "completed"; its credential lands 1.5s later.
  await new Promise((resolve) => setTimeout(resolve, 700))
  assert.equal(f.login.status(attemptId)?.phase, "verifying", "not reported signed in before the credential exists")
  assert.ok(alive(pid), "the app-server is not ended while it may still be writing")
  const done = await until(() => f.login.status(attemptId), (s) => s?.phase === "succeeded" || s?.phase === "failed", "the verdict")
  assert.equal(done?.phase, "succeeded")
  assert.ok(existsSync(join(f.codexHome, "auth.json")))
})

test("Codex: a completion whose credential never appears fails the card", async (t) => {
  const f = fixture(t, { FAKE_AUTH_DELAY_MS: "never" }, { credentialWaitMs: 600 })
  const { attemptId } = f.login.start("codex", { codexBin: f.codexBin })
  const waiting = await until(() => f.login.status(attemptId), (s) => s?.phase === "waiting", "the address")
  const authUrl = new URL(waiting!.url!)
  const port = new URL(authUrl.searchParams.get("redirect_uri")!).port
  await f.login.submit(attemptId, `http://localhost:${port}/auth/callback?code=good&state=${authUrl.searchParams.get("state")}`)
  const done = await until(() => f.login.status(attemptId), (s) => s?.phase === "succeeded" || s?.phase === "failed", "the verdict")
  assert.equal(done?.phase, "failed")
  assert.ok(done?.detail, "the card says why it failed")
})

test("Codex: a code the provider refuses fails with its reason", async (t) => {
  const f = fixture(t)
  const { attemptId } = f.login.start("codex", { codexBin: f.codexBin })
  const waiting = await until(() => f.login.status(attemptId), (s) => s?.phase === "waiting", "the address")
  const authUrl = new URL(waiting!.url!)
  const redirect = new URL(authUrl.searchParams.get("redirect_uri")!)
  const refused = await f.login.submit(attemptId, `http://127.0.0.1:${redirect.port}/auth/callback?code=bad&state=${authUrl.searchParams.get("state")}`)
  assert.match(refused.error ?? "", /400: Token exchange failed/)
  const done = await until(() => f.login.status(attemptId), (s) => s?.phase === "failed", "the failure")
  assert.equal(done?.detail, "Token exchange failed")
})

test("Codex: a phone's replayed callback follows the listener's own /success hop, and completes", async (t) => {
  const f = fixture(t, { FAKE_REQUESTS: join(tmpdir(), `frizz-login-requests-${process.pid}-a`) })
  t.after(() => rmSync(join(tmpdir(), `frizz-login-requests-${process.pid}-a`), { force: true }))
  const { attemptId } = f.login.start("codex", { codexBin: f.codexBin })
  const waiting = await until(() => f.login.status(attemptId), (s) => s?.phase === "waiting", "the address")
  const authUrl = new URL(waiting!.url!)
  const port = new URL(authUrl.searchParams.get("redirect_uri")!).port
  const taken = await f.login.submit(attemptId, `http://localhost:${port}/auth/callback?code=good&state=${authUrl.searchParams.get("state")}`)
  assert.equal(taken.error, undefined)
  const done = await until(() => f.login.status(attemptId), (s) => s?.phase === "succeeded" || s?.phase === "failed", "the verdict")
  assert.equal(done?.phase, "succeeded")
  assert.deepEqual(readFileSync(join(tmpdir(), `frizz-login-requests-${process.pid}-a`), "utf8").trim().split("\n"), ["/auth/callback", "/success"])
})

test("Codex: a redirect anywhere but the listener's own /success is never followed", async (t) => {
  // A sentinel on another loopback port: following a Location there would show up as a request.
  const http = await import("node:http")
  const hits: string[] = []
  const sentinel = http.createServer((req, res) => { hits.push(req.url ?? ""); res.end() })
  await new Promise<void>((resolve) => sentinel.listen(0, "127.0.0.1", resolve))
  t.after(() => sentinel.close())
  const other = (sentinel.address() as { port: number }).port
  for (const [index, location] of [
    `http://127.0.0.1:${other}/success`,
    `http://localhost:${other}/success?x=1`,
    "http://127.0.0.1:{port}/elsewhere",
    "https://127.0.0.1:{port}/success",
    "http://evil.example:{port}/success",
  ].entries()) {
    const requests = join(tmpdir(), `frizz-login-requests-${process.pid}-b${index}`)
    t.after(() => rmSync(requests, { force: true }))
    const f = fixture(t, { FAKE_SUCCESS_LOCATION: location, FAKE_REQUESTS: requests })
    const { attemptId } = f.login.start("codex", { codexBin: f.codexBin })
    const waiting = await until(() => f.login.status(attemptId), (s) => s?.phase === "waiting", "the address")
    const authUrl = new URL(waiting!.url!)
    const port = new URL(authUrl.searchParams.get("redirect_uri")!).port
    await f.login.submit(attemptId, `http://localhost:${port}/auth/callback?code=good&state=${authUrl.searchParams.get("state")}`)
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.deepEqual(readFileSync(requests, "utf8").trim().split("\n"), ["/auth/callback"], `only the callback reached the listener for ${location}`)
    assert.equal(f.login.status(attemptId)?.phase, "verifying", `not signed in by ${location}`)
    f.login.stop()
  }
  assert.deepEqual(hits, [], "nothing was sent to another listener")
})

test("a deferred runtime is downloaded before its sign-in starts, and a failed download says so", async (t) => {
  const { deferRuntime, resetDeferredRuntimes } = await import("../runtime-deferral.ts")
  t.after(() => resetDeferredRuntimes())
  const f = fixture(t)
  const dir = mkdtempSync(join(tmpdir(), "frizz-deferred-claude-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pinned = join(dir, "claude") // where the pin WILL land: absent until the download runs
  let release!: () => void
  deferRuntime("claude", async () => {
    await new Promise<void>((resolve) => { release = resolve })
    writeFileSync(pinned, readFileSync(f.claudeBin))
    chmodSync(pinned, 0o755)
  })
  const { attemptId } = f.login.start("claude", { claudeBin: pinned })
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(f.login.status(attemptId)?.phase, "starting", "no spawn of an absent binary while it downloads")
  assert.ok(f.login.status(attemptId)?.detail, "the card has a reason to show while it waits")
  assert.equal(existsSync(f.log), false)
  release()
  const waiting = await until(() => f.login.status(attemptId), (s) => s?.phase !== "starting", "the address")
  assert.equal(waiting?.phase, "waiting")
  assert.equal(waiting?.url, CLAUDE_URL)
  assert.equal(waiting?.detail, undefined)
  f.login.stop()

  deferRuntime("codex", async () => { throw new Error("registry unreachable") })
  const codex = f.login.start("codex", { codexBin: join(dir, "codex") })
  const failed = await until(() => f.login.status(codex.attemptId), (s) => s?.phase === "failed", "the failure")
  assert.match(failed?.detail ?? "", /registry unreachable/, "the download's own reason reaches the card")
})

test("a sign-in cancelled or timed out while its runtime downloads never starts the CLI", async (t) => {
  const { deferRuntime, resetDeferredRuntimes } = await import("../runtime-deferral.ts")
  t.after(() => resetDeferredRuntimes())
  const f = fixture(t)
  const dir = mkdtempSync(join(tmpdir(), "frizz-deferred-claude-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pinned = join(dir, "claude")
  let release!: () => void
  const landed = new Promise<void>((resolve) => {
    deferRuntime("claude", async () => {
      await new Promise<void>((go) => { release = go })
      writeFileSync(pinned, readFileSync(f.claudeBin))
      chmodSync(pinned, 0o755)
      resolve()
    })
  })
  const { attemptId } = f.login.start("claude", { claudeBin: pinned })
  await new Promise((resolve) => setTimeout(resolve, 50))
  f.login.cancel(attemptId)
  release()
  await landed
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(f.login.status(attemptId), null)
  assert.equal(existsSync(f.log), false, "the cancelled attempt spawned nothing once the download landed")

  // The same for one that times out while downloading (the pin is on disk now, so defer it afresh).
  const short = createAccountLogin({ env: { ...process.env, FAKE_LOG: f.log }, lifetimeMs: 100 })
  t.after(() => short.stop())
  let releaseAgain!: () => void
  deferRuntime("claude", async () => { await new Promise<void>((go) => { releaseAgain = go }) })
  const timed = short.start("claude", { claudeBin: pinned })
  // The download never lands before the lifetime runs out, so only the lifetime can fail it.
  await until(() => short.status(timed.attemptId), (s) => s?.phase === "failed", "the timeout")
  releaseAgain()
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(existsSync(f.log), false, "the timed-out attempt spawned nothing either")
})

test("Codex: a stale credential already on disk is not taken for the new sign-in", async (t) => {
  const f = fixture(t, { FAKE_AUTH_DELAY_MS: "1500" })
  // The card usually opens because this credential was rejected, and it still reads as signed in.
  mkdirSync(f.codexHome, { recursive: true })
  writeFileSync(join(f.codexHome, "auth.json"), JSON.stringify({ tokens: { access_token: "stale" } }))
  const { attemptId } = f.login.start("codex", { codexBin: f.codexBin })
  const waiting = await until(() => f.login.status(attemptId), (s) => s?.phase === "waiting", "the address")
  const authUrl = new URL(waiting!.url!)
  const port = new URL(authUrl.searchParams.get("redirect_uri")!).port
  await f.login.submit(attemptId, `http://localhost:${port}/auth/callback?code=good&state=${authUrl.searchParams.get("state")}`)
  await new Promise((resolve) => setTimeout(resolve, 700))
  assert.equal(f.login.status(attemptId)?.phase, "verifying", "the stale file does not count")
  const done = await until(() => f.login.status(attemptId), (s) => s?.phase === "succeeded" || s?.phase === "failed", "the verdict")
  assert.equal(done?.phase, "succeeded")
  assert.match(readFileSync(join(f.codexHome, "auth.json"), "utf8"), /"fake"/)
})

test("Codex: a second paste while the first is being delivered is refused, not replayed", async (t) => {
  const f = fixture(t)
  let deliveries = 0
  const held: Array<() => void> = []
  const release = () => { for (const resolve of held.splice(0)) resolve() }
  const login = createAccountLogin({
    env: { ...process.env, CODEX_HOME: f.codexHome },
    fetch: async () => { deliveries++; await new Promise<void>((resolve) => { held.push(resolve) }); return new Response("", { status: 302 }) },
  })
  t.after(() => login.stop())
  const { attemptId } = login.start("codex", { codexBin: f.codexBin })
  const waiting = await until(() => login.status(attemptId), (s) => s?.phase === "waiting", "the address")
  const authUrl = new URL(waiting!.url!)
  const pasted = `http://localhost:${new URL(authUrl.searchParams.get("redirect_uri")!).port}/auth/callback?code=good&state=${authUrl.searchParams.get("state")}`
  const first = login.submit(attemptId, pasted)
  const secondPending = login.submit(attemptId, pasted)
  await new Promise((resolve) => setTimeout(resolve, 50))
  release()
  const second = await secondPending
  assert.ok(second.error, "the second paste is refused while the first is in flight")
  assert.equal((await first).error, undefined)
  assert.equal(deliveries, 1)
})

test("an attempt two cards joined ends only when both let go", async (t) => {
  const f = fixture(t)
  const { attemptId } = f.login.start("claude", { claudeBin: f.claudeBin })
  await until(() => f.login.status(attemptId), (s) => s?.phase === "waiting", "the address")
  assert.equal(f.login.start("claude", { claudeBin: f.claudeBin }).attemptId, attemptId, "a second card joins")
  const { pid } = f.readLog()
  f.login.cancel(attemptId)
  assert.equal(f.login.status(attemptId)?.phase, "waiting", "the other card still holds it")
  assert.ok(alive(pid))
  f.login.cancel(attemptId)
  assert.equal(f.login.status(attemptId), null)
  await until(() => (alive(pid) ? null : ({} as AccountLoginStatus)), (s) => s !== null, "the CLI to exit")
})
