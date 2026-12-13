import { spawn as spawnChild, type ChildProcess, type SpawnOptions } from "node:child_process"
import { randomBytes } from "node:crypto"
import { createInterface } from "node:readline"
import type { AccountBackend, AccountLoginStatus, ProviderAuth } from "@frizz/shared"
import { resolveClaudeExecutableAbsolute } from "./claude-broker-host.ts"
import { resolveCodexExecutable } from "./codex-executable.ts"
import { endDaemonTree } from "./daemon-tree.ts"
import { FRIZZ_CODEX_CLIENT_NAME } from "./types.ts"
import { readCodexAuthState } from "./auth-status.ts"
import { ensureRuntime, isRuntimeDeferred } from "../runtime-deferral.ts"
import { homedir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"
import { readFileSync } from "node:fs"
import { inheritWorkerEnvironment } from "./worker-env.ts"
import { deliverLoopbackCallback, loopbackRedirect, type LoopbackRedirect } from "../loopback-callback.ts"

// The sign-in card's own login: Frizz runs the provider's sign-in over PIPES and the card draws it as
// a link and a text box. It exists for the one case "tell an agent to run it" cannot cover, a signed-out
// provider, and above all for a phone, where "run this in a terminal on the machine" is a dead end.
//
// No terminal, no pty and no /term socket. Frizz embedded the login CLI in an xterm.js pane over /term
// until 2026-09-24 (login-utility.ts, removed in e57258b88), and the card showed only the command after
// that. Here nothing renders a terminal: the server reads the two facts the card needs out of the CLI
// (the sign-in address, and whether it finished) and writes the one thing a person types into it.
//
//   - Claude: `claude auth login` prints the sign-in address and then "Paste code here if prompted > ",
//     and reads that code from stdin. The address it PRINTS is the manual flow, whose page shows a code to
//     paste, so it works from any device. It opens the browser through $BROWSER, which is pointed at a
//     no-op here: the card shows the link, and a browser tab opening on a computer across town helps
//     nobody (verified against claude 2.1.346 over pipes, 2026-12-13).
//   - Codex: `codex login` opens the browser through macOS Launch Services, which no environment
//     variable reaches (no $BROWSER, no `open` on PATH; observed 2026-12-13 against codex 0.177.4). So
//     the login runs through `codex app-server` instead, the same binary's JSON-RPC mode:
//     `account/login/start` returns the address without opening anything, and `account/login/completed`
//     says how it ended, so nothing is scraped from prose. A "completed" is confirmed against the
//     credential Frizz itself reads before the card says signed in (`confirmCredential`). The flow is still Codex's loopback callback.
//     On the machine itself the browser's redirect reaches it; from a phone the browser lands on a dead
//     `http://127.0.0.1:1455/auth/callback?code=…` page (codex 0.177.4), and the card takes that address and this server
//     replays it to the callback locally (loopback-callback.ts, a security boundary shared with MCP
//     sign-ins; here the paste must also match the redirect's path and this attempt's `state`). `codex login
//     --device-auth` would avoid the replay, but a ChatGPT account must first allow device codes in its
//     security settings, so it cannot be the default path.
//
// One login per provider for the whole server, not per project: the credential is the machine's, and
// two attempts would race one credential store. Two tabs on the card share the attempt. What the CLI
// prints lives only in memory, is never logged, and is dropped when the attempt ends.

const ATTEMPT_LIFETIME_MS = 10 * 60 * 1000 // a browser OAuth round trip, generously bounded
const FINISHED_RETENTION_MS = 2 * 60 * 1000 // long enough for every open tab's poll to read the verdict
const OUTPUT_CAP = 64 * 1024 // the tail of the CLI's output we keep for its last line
const DETAIL_MAX = 240
// How long Codex's "completed" may run ahead of the credential it saved. The app-server is kept alive
// until Frizz's own reader sees the credential, so ending it can never cut a write short.
const CREDENTIAL_WAIT_MS = 10_000
const CREDENTIAL_POLL_MS = 200
// How long Claude's CLI must outlive a line it wrote after a pasted code for that line to be a refusal it
// will take another code after, rather than the last words of a failed exchange (see startClaude).
const REFUSAL_SETTLE_MS = 1_000
// A CLI that ignores SIGTERM this long gets SIGKILL, so a stuck one never keeps port 1455 or a pipe.
const KILL_GRACE_MS = 3_000

// CSI, OSC (an OSC 8 hyperlink wraps Claude's address) and any other two-byte escape.
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[\s\S]/g
const URL_PATTERN = /https:\/\/[^\s\x07\x1b"'<>]+/

export function stripTerminalEscapes(text: string): string {
  return text.replace(ESCAPES, "").replace(/\r/g, "")
}

/** The first https address in the CLI's output: an OSC 8 hyperlink's target, else plain text. */
export function signInUrlFrom(output: string): string | undefined {
  const linked = /\x1b\]8;[^;\x07\x1b]*;(https:\/\/[^\x07\x1b]+)(?:\x07|\x1b\\)/.exec(output)?.[1]
  if (linked) return linked
  return URL_PATTERN.exec(stripTerminalEscapes(output))?.[0]
}

/** The CLI's last line worth showing: not blank, not its prompt, not the address. */
export function lastMeaningfulLine(output: string): string | undefined {
  const lines = stripTerminalEscapes(output).split("\n").map((line) => line.trim())
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!
    if (!line || /^paste code here/i.test(line) || URL_PATTERN.test(line)) continue
    return line.length > DETAIL_MAX ? `${line.slice(0, DETAIL_MAX - 1)}…` : line
  }
  return undefined
}

interface Attempt {
  status: AccountLoginStatus
  child?: ChildProcess
  output: string
  timer?: NodeJS.Timeout
  /** Cards holding the attempt open: each start that joins it adds one, each cancel takes one away. */
  holders: number
  /** Claude: write the pasted code. Codex: replay the pasted address. */
  submit(value: string): Promise<string | undefined>
  /** Codex: ask the app-server to stop its login server before the process goes. */
  cancel?(): void
}

export interface AccountLoginDeps {
  spawn?: (file: string, args: string[], options: SpawnOptions) => ChildProcess
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  lifetimeMs?: number
  retentionMs?: number
  fetch?: typeof fetch
  /** Frizz's own read of the Codex credential, the one the gate trusts. Defaults to auth.json in $CODEX_HOME. */
  readCodexAuth?: () => ProviderAuth
  credentialWaitMs?: number
  /** Bring a deferred runtime down before its CLI is run (runtime-deferral.ts). */
  ensureRuntime?: (backend: AccountBackend) => Promise<void>
}

export interface AccountLogin {
  /** Start a sign-in, or return the one already running for this provider. */
  start(backend: AccountBackend, bins: { claudeBin?: string; codexBin?: string }): AccountLoginStatus
  status(attemptId: string): AccountLoginStatus | null
  /** Hand the attempt what the person pasted. `error` is set when it was refused without being used. */
  submit(attemptId: string, value: string): Promise<{ status: AccountLoginStatus | null; error?: string }>
  /** Let go of the attempt. It ends once no card that started or joined it still holds it. */
  cancel(attemptId: string): void
  /** End every attempt: the server is going away. */
  stop(): void
}

/** The environment the login runs in: a worker's (worker-env.ts), with the browser hand-off made a no-op. */
export function loginEnvironment(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): NodeJS.ProcessEnv {
  // Claude runs $BROWSER with the address. `true` exists on every POSIX system and ignores it. Windows
  // has no such program, and a $BROWSER that fails to spawn could send the CLI to its own fallback, so
  // there the browser may still open on the machine itself, which is harmless.
  const inherited = inheritWorkerEnvironment(env)
  return platform === "win32" ? inherited : { ...inherited, BROWSER: "true" }
}

// The login runs in the home folder, not the folder Frizz was launched from: the credential is the
// machine's, so no project's own CLI settings should shape the sign-in.
const LOGIN_CWD = homedir()

/** A relative path to a CLI is relative to where Frizz runs, so it is anchored there before the child
 *  moves to the home folder: an explicit one before either provider's resolver reads it (Claude's would
 *  look for it under each PATH folder), and what a resolver found under a relative PATH folder after.
 *  A bare name is left for the PATH. */
function anchorPath(path: string): string {
  return /[\\/]/u.test(path) && !isAbsolute(path) ? resolve(path) : path
}

export function createAccountLogin(deps: AccountLoginDeps = {}): AccountLogin {
  const spawn = deps.spawn ?? ((file, args, options) => spawnChild(file, args, options))
  const platform = deps.platform ?? process.platform
  const lifetimeMs = deps.lifetimeMs ?? ATTEMPT_LIFETIME_MS
  const retentionMs = deps.retentionMs ?? FINISHED_RETENTION_MS
  const fetchLocal = deps.fetch ?? fetch
  const credentialWaitMs = deps.credentialWaitMs ?? CREDENTIAL_WAIT_MS
  const ensureProvider = deps.ensureRuntime ?? ensureRuntime
  const byBackend = new Map<AccountBackend, Attempt>()
  const byId = new Map<string, Attempt>()

  const live = (attempt: Attempt) => attempt.status.phase !== "succeeded" && attempt.status.phase !== "failed"

  function kill(attempt: Attempt): void {
    const child = attempt.child
    if (child?.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
    const pid = child.pid
    endDaemonTree(pid, "SIGTERM")
    const force = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) endDaemonTree(pid, "SIGKILL") }, KILL_GRACE_MS)
    force.unref?.()
    child.once("exit", () => clearTimeout(force))
  }

  function drop(attempt: Attempt): void {
    clearTimeout(attempt.timer)
    byId.delete(attempt.status.attemptId)
    if (byBackend.get(attempt.status.backend) === attempt) byBackend.delete(attempt.status.backend)
    attempt.output = ""
  }

  /** The attempt has its verdict: end the process, forget the output, keep the status a little while. */
  function settle(attempt: Attempt, phase: "succeeded" | "failed", detail?: string): void {
    if (!live(attempt)) return
    attempt.status = { attemptId: attempt.status.attemptId, backend: attempt.status.backend, phase, ...(phase === "failed" && detail ? { detail } : {}) }
    attempt.output = ""
    kill(attempt)
    clearTimeout(attempt.timer)
    attempt.timer = setTimeout(() => drop(attempt), retentionMs)
    attempt.timer.unref?.()
  }

  function startError(backend: AccountBackend, cause: unknown): string {
    const reason = cause instanceof Error ? cause.message : String(cause)
    return `Couldn't start the ${backend === "codex" ? "Codex" : "Claude"} sign-in: ${reason}`.slice(0, DETAIL_MAX)
  }

  function remember(attempt: Attempt, chunk: string): void {
    attempt.output = (attempt.output + chunk).slice(-OUTPUT_CAP)
  }

  function startClaude(attempt: Attempt, claudeBin: string | undefined, env: NodeJS.ProcessEnv): void {
    const child = spawn(anchorPath(resolveClaudeExecutableAbsolute(claudeBin, env)), ["auth", "login"], {
      env: loginEnvironment(env, platform), cwd: LOGIN_CWD, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    })
    attempt.child = child
    let submitted = false
    let refusal: NodeJS.Timeout | undefined
    const backToTheBox = () => {
      clearTimeout(refusal)
      if (attempt.status.phase !== "verifying" || !live(attempt)) return
      const before = stripTerminalEscapes(attempt.output).replace(/paste code here[^>]*>\s*$/i, "")
      attempt.status = { ...attempt.status, phase: "waiting", detail: lastMeaningfulLine(before) ?? "That code didn't work. Try again." }
      attempt.output = ""
    }
    const onOutput = (fromStderr: boolean) => (chunk: string) => {
      if (!live(attempt)) return
      remember(attempt, chunk)
      if (attempt.status.phase === "starting") {
        const url = signInUrlFrom(attempt.output)
        if (url) attempt.status = { ...attempt.status, phase: "waiting", url }
      } else if (attempt.status.phase === "verifying" && submitted) {
        // The CLI refused the code and is reading another: back to the box, with what it said. Claude
        // 2.1.346 does that on stderr WITHOUT printing its prompt again ("That doesn't look like the full
        // code. Copy all of it, including the # in the middle."), and ends the process instead for a code
        // it tried and could not use (exit 1, ~120ms after its line). So a prompt is a refusal at once,
        // and a stderr line the process outlives by a beat is one too; the exit settles everything else.
        if (/paste code here[^>]*>\s*$/i.test(stripTerminalEscapes(attempt.output))) backToTheBox()
        else if (fromStderr) {
          clearTimeout(refusal)
          refusal = setTimeout(backToTheBox, REFUSAL_SETTLE_MS)
          refusal.unref?.()
        }
      }
    }
    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", onOutput(false))
    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", onOutput(true))
    child.stdin?.on("error", () => { /* the CLI exited with a line in flight */ })
    child.once("error", (cause) => settle(attempt, "failed", startError("claude", cause)))
    child.once("close", (code) => {
      clearTimeout(refusal)
      if (code === 0) settle(attempt, "succeeded")
      else settle(attempt, "failed", lastMeaningfulLine(attempt.output) ?? `The Claude sign-in ended (exit ${code ?? "signal"}).`)
    })
    attempt.submit = async (value) => {
      const code = value.trim()
      if (!code || code.length > 4096 || /[\x00-\x1f\x7f]/.test(code)) return "Paste the code the sign-in page shows."
      if (attempt.status.phase !== "waiting") return "This sign-in isn't waiting for a code."
      submitted = true
      attempt.output = ""
      attempt.status = { attemptId: attempt.status.attemptId, backend: "claude", phase: "verifying", ...(attempt.status.url ? { url: attempt.status.url } : {}) }
      child.stdin?.write(`${code}\n`)
      return undefined
    }
  }

  function startCodex(attempt: Attempt, codexBin: string | undefined, env: NodeJS.ProcessEnv): void {
    const codex = resolveCodexExecutable(codexBin, { env })
    const child = spawn(anchorPath(codex.file), [...codex.args, "app-server"], {
      env: loginEnvironment(env, platform), cwd: LOGIN_CWD, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    })
    attempt.child = child
    let loginId: string | undefined
    let expected: LoopbackRedirect | undefined
    let confirming = false
    let delivering = false
    // Codex says it finished. Success is the credential the dispatch gate reads, not the message: the
    // app-server stays up (it may still be writing) until Frizz's own reader sees Codex signed in, and a
    // credential that never appears fails the card rather than reporting a sign-in that did not land.
    // The credential must also be a NEW one: the card usually opens because the one on disk was
    // rejected, and that stale file already reads as signed in.
    const codexHome = env.CODEX_HOME?.trim() || join(homedir(), ".codex")
    const readAuth = deps.readCodexAuth ?? (() => readCodexAuthState(codexHome))
    const credentialFile = () => { try { return readFileSync(join(codexHome, "auth.json"), "utf8") } catch { return null } }
    const credentialBefore = credentialFile()
    const confirmCredential = async () => {
      if (confirming || !live(attempt)) return
      confirming = true
      attempt.status = { ...attempt.status, phase: "verifying" }
      const deadline = Date.now() + credentialWaitMs
      for (;;) {
        if (!live(attempt)) return
        if (readAuth() === "authed" && credentialFile() !== credentialBefore) return settle(attempt, "succeeded")
        if (Date.now() >= deadline) {
          return settle(attempt, "failed", "The sign-in finished, but no Codex credential appeared on this machine. Start again, or run the command below.")
        }
        await new Promise((resolve) => setTimeout(resolve, CREDENTIAL_POLL_MS))
      }
    }
    const send = (message: Record<string, unknown>) => {
      if (child.stdin?.writable) child.stdin.write(`${JSON.stringify(message)}\n`)
    }
    child.stdin?.on("error", () => { /* the app-server exited with a line in flight */ })
    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk: string) => remember(attempt, chunk))
    createInterface({ input: child.stdout! }).on("line", (line) => {
      if (!live(attempt)) return
      let message: { id?: unknown; method?: unknown; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { message?: unknown } }
      try {
        message = JSON.parse(line)
      } catch {
        return
      }
      if (message.id === 1) {
        if (message.error) return settle(attempt, "failed", startError("codex", String(message.error.message ?? "the app-server refused to start")))
        send({ method: "initialized" })
        send({ id: 2, method: "account/login/start", params: { type: "chatgpt" } })
      } else if (message.id === 2) {
        const authUrl = typeof message.result?.authUrl === "string" && message.result.authUrl.startsWith("https://") ? message.result.authUrl : undefined
        expected = loopbackRedirect(authUrl)
        if (message.error || !authUrl || !expected?.state) {
          return settle(attempt, "failed", String(message.error?.message ?? "Codex didn't return a sign-in address.").slice(0, DETAIL_MAX))
        }
        loginId = typeof message.result?.loginId === "string" ? message.result.loginId : undefined
        attempt.status = { ...attempt.status, phase: "waiting", url: authUrl }
      } else if (message.method === "account/login/completed") {
        const params = message.params ?? {}
        if (loginId && params.loginId && params.loginId !== loginId) return
        if (params.success === true) void confirmCredential()
        else settle(attempt, "failed", typeof params.error === "string" && params.error ? params.error.slice(0, DETAIL_MAX) : "The Codex sign-in didn't complete.")
      }
    })
    child.once("error", (cause) => settle(attempt, "failed", startError("codex", cause)))
    // While the credential is being confirmed, the poll decides: an app-server that exits on its own
    // after saving it has still signed the person in.
    child.once("close", (code) => { if (!confirming) settle(attempt, "failed", lastMeaningfulLine(attempt.output) ?? `The Codex sign-in ended (exit ${code ?? "signal"}).`) })
    send({ id: 1, method: "initialize", params: { clientInfo: { name: FRIZZ_CODEX_CLIENT_NAME, title: "Frizz", version: "0.0.1" }, capabilities: { experimentalApi: true } } })
    attempt.cancel = () => { if (loginId) send({ id: 3, method: "account/login/cancel", params: { loginId } }) }
    attempt.submit = async (value) => {
      if (attempt.status.phase !== "waiting" || !expected || delivering) return "This sign-in isn't waiting for an address."
      // One delivery at a time: a second tap (or a second tab) while the first is in flight would replay
      // the callback twice, and the listener's answer to the spent one would read as a refusal.
      delivering = true
      try {
        // Codex keeps listening after its 302 until its own /success page is asked for, and reports
        // the sign-in only then; a browser on the machine follows that hop, so a replay must too.
        await deliverLoopbackCallback(value, expected, fetchLocal, { followTo: "/success" })
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      } finally {
        delivering = false
      }
      // The listener took the callback. Codex 0.177.4 saves the credential BEFORE its 302 to /success, so
      // the credential decides from here rather than the completion the hop above brings: a Codex that
      // ends its flow some other way still signs the card in, and a failed trade still arrives as
      // account/login/completed with its reason, well inside the wait.
      if (live(attempt)) void confirmCredential()
      return undefined
    }
  }

  return {
    start(backend, bins) {
      const running = byBackend.get(backend)
      if (running && live(running)) {
        running.holders++
        return running.status
      }
      if (running) drop(running)
      const attemptId = `login-${randomBytes(8).toString("hex")}`
      const attempt: Attempt = {
        status: { attemptId, backend, phase: "starting" },
        output: "",
        holders: 1,
        submit: async () => "This sign-in isn't ready yet.",
      }
      byBackend.set(backend, attempt)
      byId.set(attemptId, attempt)
      attempt.timer = setTimeout(() => settle(attempt, "failed", "The sign-in timed out. Start again."), lifetimeMs)
      attempt.timer.unref?.()
      const env = deps.env ?? process.env
      const claudeBin = bins.claudeBin && anchorPath(bins.claudeBin)
      const codexBin = bins.codexBin && anchorPath(bins.codexBin)
      // A machine signed out of a provider usually has not downloaded its runtime yet: boot defers the
      // pin until the first thread needs it (runtime-deferral.ts), and the bin it hands out is where the
      // pin WILL land. The card opens before any dispatch, so it brings the runtime down itself, sharing
      // a download already running, and stays "starting" meanwhile. A cancel, a timeout or a newer
      // attempt that lands while it downloads wins: nothing is spawned for an attempt that is gone.
      // A download can take a minute, so the card says what it is waiting on.
      if (isRuntimeDeferred(backend)) attempt.status = { ...attempt.status, detail: `Downloading ${backend === "codex" ? "Codex" : "Claude Code"} to run its sign-in…` }
      void ensureProvider(backend).then(
        () => {
          if (byId.get(attemptId) !== attempt || !live(attempt)) return
          attempt.status = { attemptId, backend, phase: "starting" }
          try {
            if (backend === "codex") startCodex(attempt, codexBin, env)
            else startClaude(attempt, claudeBin, env)
          } catch (cause) {
            // Nothing resolved to an executable: the attempt still answers, with why.
            settle(attempt, "failed", startError(backend, cause))
          }
        },
        (cause) => {
          const reason = cause instanceof Error ? cause.message : String(cause)
          settle(attempt, "failed", `Couldn't download ${backend === "codex" ? "Codex" : "Claude Code"} to sign in: ${reason}`.slice(0, DETAIL_MAX))
        },
      )
      return attempt.status
    },
    status(attemptId) {
      return byId.get(attemptId)?.status ?? null
    },
    async submit(attemptId, value) {
      const attempt = byId.get(attemptId)
      if (!attempt) return { status: null, error: "This sign-in has ended. Start again." }
      const error = await attempt.submit(value)
      return { status: attempt.status, ...(error ? { error } : {}) }
    },
    cancel(attemptId) {
      const attempt = byId.get(attemptId)
      if (!attempt) return
      // Closing the card on one device must not end the sign-in someone is finishing on another.
      if (live(attempt) && --attempt.holders > 0) return
      if (live(attempt)) attempt.cancel?.()
      kill(attempt)
      drop(attempt)
    },
    stop() {
      for (const attempt of [...byId.values()]) {
        if (live(attempt)) attempt.cancel?.()
        kill(attempt)
        drop(attempt)
      }
    },
  }
}

/** The server's one set of sign-ins (see the header: the credential is the machine's). */
export const accountLogins = createAccountLogin()
