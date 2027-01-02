import { EventEmitter } from "node:events"
import { rmSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { test } from "node:test"
import assert from "node:assert/strict"
import { InteractionRequest } from "@frizz/shared"
import Database from "../sqlite.ts"
import { createInteractionStore, InteractionStoreError } from "../interaction-store.ts"
import { createStorage, type SessionRow } from "../storage.ts"
import { directChildHost } from "./codex-app-server-host.ts"
import { CodexExecutionHealth } from "./codex-execution-health.ts"
import { FRIZZ_MCP } from "./types.ts"
import {
  CODEX_APP_SERVER_MINIMUM_VERSION,
  CODEX_APP_SERVER_PROTOCOL_REVISION,
  CODEX_APP_SERVER_SUPPORTED_VERSION,
  CodexAppServerBridge,
  codexVersionVerdict,
  compareCodexVersions,
  codexAppServerEnvironment,
  codexAppServerBridgeEnabled,
  selectCodexHostKind,
  type CodexAppServerProcess,
  type CodexAppServerSpawn,
} from "./codex-app-server.ts"

type Message = Record<string, unknown>

// Thread/turn ids are minted PROCESS-INDEPENDENTLY because the real app-server mints uuidv7s and never
// reuses one. Per-process counters silently handed a restarted fake the same `codex-turn-1`, which
// makes a restart test pass for the wrong reason (the "new" turn is indistinguishable from the dead one).
let nextProviderId = 0

class FakeAppServerProcess extends EventEmitter implements CodexAppServerProcess {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly inbound: Message[] = []
  readonly clientRequests: Message[] = []
  readonly clientResponses: Message[] = []
  private buffer = ""
  private activeTurn: { threadId: string; turnId: string } | null = null
  // When set, a turn/steer completes the turn (turn/completed) then rejects — modelling the turn
  // ending in the bridge's read→steer window, which must trigger followUp's start-fallback.
  rejectSteerAsEnded = false
  // How the fake answers turn/interrupt. "accept" is the real behavior (ack, then turn/completed).
  // "reject-ended" models the turn reaching its own ending in the read→RPC window: turn/completed
  // first, then the server rejects an interrupt for a turn it no longer runs. "reject-running"
  // rejects WITHOUT the turn ending — a rejection that must never read as a stop. "accept-no-end"
  // acks but never ends the turn.
  interruptBehavior: "accept" | "reject-ended" | "reject-running" | "accept-no-end" = "accept"
  killed = false
  readonly version: string
  // Set to model a daemon attachment, which lets go by half-closing (CodexAppServerProcess.release).
  release?: () => void
  afterInitializeResponse?: () => void
  afterThreadStartResponse?: () => void
  serviceExitCode = 0
  beforeProbeReply?: () => void
  // What `thread/resume` reports about the thread's LIVE state: `{type:"active"}` while a turn is
  // still running inside this app-server, `{type:"idle"}` once it has ended. Left undefined by
  // default so the existing tests keep exercising the pre-status behavior of an older server.
  resumeThreadStatus?: { type: string; activeFlags?: string[] }
  // What `thread/backgroundTerminals/list` reports, per codex thread id: the execs still running in
  // this process's PTYs. Left undefined by default so the method answers "not implemented", exactly
  // like a codex that predates it.
  backgroundTerminals?: Record<string, Array<Record<string, unknown>>>
  // `thread/unsubscribe` is answered, as the audited Codex answers it. Set to model one that has no
  // such method.
  unsubscribeRefused = false

  constructor(version = CODEX_APP_SERVER_SUPPORTED_VERSION) {
    super()
    this.version = version
    this.stdin.on("data", (chunk: Buffer) => this.consume(chunk.toString("utf8")))
  }

  kill(): boolean {
    if (this.killed) return false
    this.killed = true
    queueMicrotask(() => this.emit("exit", 0, "SIGTERM"))
    return true
  }

  disconnect(): void {
    if (this.killed) return
    this.killed = true
    this.emit("exit", 1, null)
  }

  send(message: Message): void {
    this.stdout.write(`${JSON.stringify(message)}\n`)
  }

  sendRaw(value: string | Buffer): void {
    this.stdout.write(value)
  }

  sendBatch(messages: Message[]): void {
    this.sendRaw(messages.map((message) => JSON.stringify(message)).join("\n") + "\n")
  }

  request(id: string | number, method: string, params: unknown): void {
    this.send({ id, method, params })
  }

  notify(method: string, params: unknown): void {
    this.send({ method, params })
  }

  // Open a turn the way the app-server does BY ITSELF — a thread goal's continuation — with no
  // `turn/start` from the client: the turn is active server-side and only `turn/started` announces it.
  startOwnTurn(threadId: string, turnId: string): void {
    this.activeTurn = { threadId, turnId }
    this.notify("turn/started", { threadId, turn: { id: turnId } })
  }

  // End the active turn the way a real turn/completed would, clearing the bridge's current_turn_id.
  completeActiveTurn(threadId?: string, turnId?: string): void {
    const active = this.activeTurn
    const id = turnId ?? active?.turnId
    const thread = threadId ?? active?.threadId
    if (!id || !thread) return
    this.activeTurn = null
    this.notify("turn/completed", { threadId: thread, turn: { id } })
  }

  private consume(chunk: string): void {
    this.buffer += chunk
    while (true) {
      const newline = this.buffer.indexOf("\n")
      if (newline < 0) return
      const line = this.buffer.slice(0, newline)
      this.buffer = this.buffer.slice(newline + 1)
      if (!line) continue
      const message = JSON.parse(line) as Message
      this.inbound.push(message)
      if (typeof message.method === "string" && typeof message.id === "number") {
        this.clientRequests.push(message)
        this.answerClientRequest(message)
      } else if ("id" in message && ("result" in message || "error" in message)) {
        this.clientResponses.push(message)
      }
    }
  }

  private answerClientRequest(message: Message): void {
    const id = message.id as number
    if (message.method === "command/exec") {
      this.beforeProbeReply?.()
      this.send({ id, result: { exitCode: this.serviceExitCode, stdout: this.serviceExitCode === 0 ? "system/com.apple.configd = {" : "", stderr: "" } })
      return
    }
    if (message.method === "initialize") {
      this.send({
        id,
        result: {
          userAgent: `frizz/${this.version} (test; bridge)`,
          codexHome: "/tmp/fake-codex-home",
          platformFamily: "unix",
          platformOs: "macos",
        },
      })
      this.afterInitializeResponse?.()
      return
    }
    if (message.method === "thread/start") {
      const params = message.params as { ephemeral?: boolean }
      const suffix = ++nextProviderId
      this.send({
        id,
        result: {
          thread: {
            id: `codex-thread-${suffix}`,
            sessionId: `codex-session-${suffix}`,
            ephemeral: params.ephemeral ?? false,
          },
          model: "gpt-5",
        },
      })
      this.afterThreadStartResponse?.()
      return
    }
    if (message.method === "thread/resume") {
      const params = message.params as { threadId: string }
      this.send({
        id,
        result: {
          thread: {
            id: params.threadId,
            sessionId: `resumed-${params.threadId}`,
            ephemeral: false,
            ...(this.resumeThreadStatus ? { status: this.resumeThreadStatus } : {}),
          },
          model: "gpt-5",
        },
      })
      return
    }
    if (message.method === "thread/unsubscribe" && !this.unsubscribeRefused) {
      this.send({ id, result: { status: "unsubscribed" } })
      return
    }
    if (message.method === "turn/start") {
      const params = message.params as { threadId: string }
      const turnId = `codex-turn-${++nextProviderId}`
      this.activeTurn = { threadId: params.threadId, turnId }
      this.notify("turn/started", { threadId: params.threadId, turn: { id: turnId } })
      this.send({ id, result: { turn: { id: turnId } } })
      return
    }
    if (message.method === "turn/steer") {
      const params = message.params as { threadId: string; expectedTurnId: string }
      if (this.rejectSteerAsEnded) {
        // Emit turn/completed FIRST (clears the bridge's current_turn_id) then reject the steer.
        this.completeActiveTurn(params.threadId, params.expectedTurnId)
        this.send({ id, error: { code: -32602, message: "activeTurnNotSteerable" } })
        return
      }
      // Model the real precondition: steer only lands on the currently-active turn; a stale
      // expectedTurnId (turn already ended) is rejected — the signal `followUp` falls back on.
      if (this.activeTurn && this.activeTurn.turnId === params.expectedTurnId) {
        this.send({ id, result: { turnId: this.activeTurn.turnId } })
      } else {
        this.send({ id, error: { code: -32602, message: "activeTurnNotSteerable" } })
      }
      return
    }
    if (message.method === "turn/interrupt") {
      const params = message.params as { threadId: string; turnId: string }
      if (this.interruptBehavior === "reject-ended") {
        this.completeActiveTurn(params.threadId, params.turnId)
        this.send({ id, error: { code: -32602, message: "turn is not running" } })
        return
      }
      if (this.interruptBehavior === "reject-running") {
        this.send({ id, error: { code: -32602, message: "turn is not running" } })
        return
      }
      this.send({ id, result: {} })
      if (this.interruptBehavior !== "accept-no-end") this.completeActiveTurn(params.threadId, params.turnId)
      return
    }
    if (message.method === "thread/backgroundTerminals/list" && this.backgroundTerminals) {
      const params = message.params as { threadId: string }
      this.send({ id, result: { data: this.backgroundTerminals[params.threadId] ?? [], nextCursor: null } })
      return
    }
    if (message.method === "skills/list") {
      const params = message.params as { cwds?: string[] }
      this.send({ id, result: { data: (params.cwds ?? []).map((cwd) => ({
        cwd,
        errors: [],
        skills: [
          { name: "frizz-stack", description: "Boot a disposable Frizz", enabled: true, path: `${cwd}/.agents/skills/frizz-stack/SKILL.md`, scope: "repo" },
          { name: "agent-browser", description: "Drive a browser", enabled: true, path: "/home/x/.agents/skills/agent-browser/SKILL.md", scope: "user" },
          { name: "imagegen", description: "Generate an image", enabled: true, path: "/home/x/.codex/skills/.system/imagegen/SKILL.md", scope: "system" },
          { name: "from-the-future", description: "Resolved from a root frizz has no name for", enabled: true, path: "/elsewhere/SKILL.md", scope: "someFutureRoot" },
          { name: "switched-off", description: "Present on disk but disabled", enabled: false, path: `${cwd}/off/SKILL.md`, scope: "user" },
        ],
      })) } })
      return
    }
    if (message.method === "mcpServerStatus/list") {
      this.send({ id, result: { data: [{ name: "linear", authStatus: "oAuth", runtimeStatus: null, tools: { list_issues: {}, create_issue: {} } }], nextCursor: null } })
      return
    }
    if (message.method === "config/mcpServer/reload") {
      this.send({ id, result: {} })
      return
    }
    this.send({ id, error: { code: -32601, message: "not implemented by fake" } })
  }
}

async function waitFor(predicate: () => boolean, message = "condition", attempts = 100): Promise<void> {
  for (let index = 0; index < attempts; index++) {
    if (predicate()) return
    await new Promise<void>((resolve) => setTimeout(resolve, 2))
  }
  assert.fail(`timed out waiting for ${message}`)
}

function harness(
  version = CODEX_APP_SERVER_SUPPORTED_VERSION,
  setupProcess?: (process: FakeAppServerProcess) => void,
  codexAuthAccountId?: () => string | undefined,
  attachmentAccountId?: (requested: string | undefined, attachment: number) => string | undefined,
  authReplacementWaitMs?: number,
  getSettings?: () => { codexContextWindow?: number },
  frizzMcp?: import("./types.ts").FrizzMcp,
  launchPrefix?: () => string[],
) {
  const dir = mkdtempSync(join(tmpdir(), "frizz-codex-app-server-"))
  const dbPath = join(dir, "ui.db")
  const db = new Database(dbPath)
  db.pragma("journal_mode = WAL")
  const now = new Date("2026-07-13T12:00:00.000Z")
  let interactionId = 0
  let clientId = 0
  const diagnostics: unknown[] = []
  const interactions = createInteractionStore(db, {
    projectId: "project-1",
    now: () => now,
    id: () => `interaction-${++interactionId}`,
  })
  const processes: FakeAppServerProcess[] = []
  const calls: Array<{ binary: string; args: readonly string[]; cwd: string; env: NodeJS.ProcessEnv }> = []
  const spawn: CodexAppServerSpawn = (binary, args, options) => {
    const process = new FakeAppServerProcess(version)
    setupProcess?.(process)
    processes.push(process)
    calls.push({ binary, args, cwd: options.cwd, env: options.env })
    return process
  }
  const bridges: CodexAppServerBridge[] = []
  const directHost = directChildHost(spawn)
  let attachment = 0
  const newBridge = () => {
    const bridge = new CodexAppServerBridge({
      projectId: "project-1",
      projectDir: dir,
      db,
      interactions,
      codexBin: "/opt/codex",
      ...(attachmentAccountId
        ? { host: async (options) => ({
            ...await directHost(options),
            authAccountId: attachmentAccountId(options.authAccountId, attachment++),
          }) }
        : { spawn }),
      now: () => now,
      id: () => `client-message-${++clientId}`,
      requestTimeoutMs: 1_000,
      executionHealth: new CodexExecutionHealth("darwin", async () => true),
      diagnostic: (event) => diagnostics.push(event),
      codexAuthAccountId: codexAuthAccountId ?? (() => undefined),
      ...(authReplacementWaitMs === undefined ? {} : { authReplacementWaitMs }),
      ...(getSettings ? { getSettings } : {}),
      ...(frizzMcp ? { frizzMcp } : {}),
      ...(launchPrefix ? { launchPrefix } : {}),
    })
    bridges.push(bridge)
    return bridge
  }
  const bridge = newBridge()
  return {
    dir,
    db,
    interactions,
    bridge,
    processes,
    calls,
    diagnostics,
    newBridge,
    close() {
      for (const activeBridge of bridges.reverse()) activeBridge.close()
      interactions.dispose()
      db.close()
    },
  }
}

test("an unhealthy reachable backend cannot admit a new conversation", async () => {
  const h = harness(CODEX_APP_SERVER_SUPPORTED_VERSION, (process) => { process.serviceExitCode = 141 })
  try {
    await assert.rejects(h.bridge.startDisposableSession({
      threadSlug: "unhealthy", sessionId: "unhealthy-session", cwd: h.dir,
    }), /Codex cannot access macOS system services/)
    assert.equal(h.processes.length, 1)
    assert.equal(h.processes[0]!.killed, false)
    assert.equal(h.processes[0]!.clientRequests.some((r) => r.method === "thread/start"), false)
    assert.ok(h.diagnostics.some((event) => (event as { event: string }).event === "execution-health-failed"))
    // initialize and the transport remain usable, but neither clears the health failure.
    await assert.rejects(h.bridge.startDisposableSession({
      threadSlug: "another", sessionId: "another-session", cwd: h.dir,
    }), /Codex cannot access macOS system services/)
    assert.equal(h.processes.length, 1)
  } finally { h.close() }
})

test("losing macOS services blocks starts and steers without killing active turns or disabling interrupt", async () => {
  const h = harness()
  try {
    const binding = await h.bridge.startDisposableSession({ threadSlug: "active", sessionId: "active-session", cwd: h.dir, ephemeral: false })
    const input = { threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "work" }
    const { turnId } = await h.bridge.startTurn(input)
    const process = h.processes[0]!
    process.serviceExitCode = 141
    await assert.rejects(h.bridge.steerTurn(input), /Codex cannot access macOS system services/)
    assert.equal(h.bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId, turnId)
    assert.equal(process.killed, false)
    assert.equal(process.clientRequests.filter((r) => r.method === "turn/steer").length, 0)
    await h.bridge.interruptTurn(binding.threadSlug, binding.sessionId)
    await assert.rejects(h.bridge.startTurn(input), /Codex cannot access macOS system services/)
    assert.equal(process.clientRequests.filter((r) => r.method === "turn/start").length, 1)
    assert.equal(h.bridge.binding(binding.threadSlug, binding.sessionId)?.codexThreadId, binding.codexThreadId)
    process.serviceExitCode = 0
    await h.bridge.startTurn(input)
    assert.equal(h.processes.length, 1, "a transient probe failure does not churn the backend")
  } finally { h.close() }
})

test("an auth change cannot replace a backend that failed its execution health check", async () => {
  let account = "original"
  const h = harness(CODEX_APP_SERVER_SUPPORTED_VERSION, undefined, () => account)
  try {
    await h.bridge.startDisposableSession({ threadSlug: "auth-health", sessionId: "auth-health-session", cwd: h.dir })
    account = "new-account"
    h.processes[0]!.serviceExitCode = 141
    await assert.rejects(h.bridge.startTurn({ threadSlug: "auth-health", sessionId: "auth-health-session", text: "work" }), /macOS system services/)
    assert.equal(h.processes.length, 1)
    assert.equal(h.processes[0]!.killed, false)
  } finally { h.close() }
})

test("a listener record from before account tracking is replaced once, then upgraded in place", async () => {
  const h = harness(
    CODEX_APP_SERVER_SUPPORTED_VERSION,
    undefined,
    () => "account-one",
    (requested, attachment) => attachment === 0 ? undefined : requested,
  )
  await h.bridge.startDisposableSession({
    threadSlug: "legacy-listener", sessionId: "legacy-listener-session", cwd: h.dir, ephemeral: false,
  })
  assert.equal(h.processes.length, 2, "an unlabelled legacy listener cannot be trusted to hold the active account")
  assert.equal(h.processes[0]!.killed, true)
  assert.equal(h.processes[1]!.killed, false)
  await h.bridge.startTurn({ threadSlug: "legacy-listener", sessionId: "legacy-listener-session", text: "current account" })
  assert.equal(h.processes.length, 2, "the replacement records its account and does not churn again")
  h.close()
})

test("live Codex error notices are turn-scoped and clear on recovery", async () => {
  const h = harness()
  try {
    const binding = await h.bridge.startDisposableSession({ threadSlug: "failure", sessionId: "failure-sid", cwd: h.dir, ephemeral: false })
    await h.bridge.startTurn({ threadSlug: "failure", sessionId: "failure-sid", text: "hello" })
    const proc = h.processes.at(-1)!
    const turnId = h.bridge.binding("failure", "failure-sid")!.currentTurnId!
    proc.notify("error", { threadId: binding.codexThreadId, turnId: "wrong-turn", willRetry: false, error: { message: "Wrong turn" } })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(h.bridge.turnLiveness("failure", "failure-sid")?.providerError, undefined)
    proc.notify("error", { threadId: binding.codexThreadId, turnId, willRetry: true, error: { message: "Reconnecting", codexErrorInfo: "serverOverloaded" } })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(h.bridge.turnLiveness("failure", "failure-sid")?.providerError?.retrying, true)
    assert.equal(h.bridge.turnLiveness("failure", "failure-sid")?.bridgeTurn, true)
    proc.notify("turn/completed", { threadId: binding.codexThreadId, turn: { id: turnId, status: "failed", error: { message: "Policy rejection", codexErrorInfo: "cyberPolicy" } } })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(h.bridge.turnLiveness("failure", "failure-sid")?.providerError?.code, "cyber_policy")
    assert.equal(h.bridge.turnLiveness("failure", "failure-sid")?.bridgeTurn, false)
    assert.equal(h.bridge.turnLiveness("failure", "other-session"), undefined)
    await h.bridge.startTurn({ threadSlug: "failure", sessionId: "failure-sid", text: "retry" })
    assert.equal(h.bridge.turnLiveness("failure", "failure-sid")?.providerError, undefined)
    proc.completeActiveTurn()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(h.bridge.turnLiveness("failure", "failure-sid")?.providerError, undefined)
  } finally { h.close() }
})

// The project's Codex LAUNCH PREFIX is a property of the app-server PROCESS, which every Codex thread in
// the project shares, so a change has to replace that process — and must do it the way an account
// change does: at a turn boundary, resuming the thread on the replacement, never mid-turn. These are the
// same three beats as the account test below, plus the case only a prefix has: one that cannot be used.
test("the app-server starts through the project's launch prefix, and a changed prefix replaces it at the next turn", async () => {
  let prefix: () => string[] = () => ["op", "run", "--env-file", ".env", "--"]
  const h = harness(CODEX_APP_SERVER_SUPPORTED_VERSION, undefined, undefined, undefined, undefined, undefined, undefined, () => prefix())
  try {
    const binding = await h.bridge.startDisposableSession({ threadSlug: "prefixed", sessionId: "frizz-session-prefix", cwd: h.dir, ephemeral: false })
    await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "first" })
    assert.equal(h.calls[0]!.binary, "op", "the prefix's command is what starts")
    assert.deepEqual(h.calls[0]!.args.slice(0, 5), ["run", "--env-file", ".env", "--", "/opt/codex"], "…with the codex command after the prefix's words")
    assert.equal(h.calls[0]!.args[5], "app-server")
    h.processes[0]!.completeActiveTurn()
    await waitFor(() => h.bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "first turn completion")

    prefix = () => ["env", "OPENAI_BASE_URL=http://127.0.0.1:8787/v1"]
    await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "second" })
    assert.equal(h.processes.length, 2, "the app-server started through the old prefix must be replaced")
    assert.equal(h.processes[0]!.killed, true)
    assert.equal(h.calls[1]!.binary, "env")
    assert.ok(h.processes[1]!.clientRequests.some((message) => message.method === "thread/resume"), "the thread resumes on the replacement")
    assert.ok(h.processes[1]!.clientRequests.some((message) => message.method === "turn/start"), "the follow-up runs on the replacement")
    assert.ok(h.diagnostics.some((event) => (event as { event?: string }).event === "launch-prefix-applied"))
    assert.ok(!h.diagnostics.some((event) => (event as { event?: string }).event === "auth-account-refreshed"), "a prefix change is not reported as an account change")

    h.processes[1]!.completeActiveTurn()
    await waitFor(() => h.bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "second turn completion")
    await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "third" })
    assert.equal(h.processes.length, 2, "an unchanged prefix must not churn the app-server")

    // A prefix that cannot be used never tears down a working app-server to fail its replacement.
    h.processes[1]!.completeActiveTurn()
    await waitFor(() => h.bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "third turn completion")
    prefix = () => { throw new Error("The Codex launch prefix in this project's settings cannot be used: A single quote is never closed.") }
    await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "fourth" })
    assert.equal(h.processes.length, 2, "the running app-server keeps serving")
    assert.ok(h.processes[1]!.clientRequests.filter((message) => message.method === "turn/start").length >= 3)
  } finally { h.close() }
})

test("an existing thread uses a newly activated ChatGPT account on its next turn", async () => {
  let accountId = "account-one"
  const h = harness(CODEX_APP_SERVER_SUPPORTED_VERSION, undefined, () => accountId)
  const binding = await h.bridge.startDisposableSession({
    threadSlug: "rotated-account",
    sessionId: "frizz-session-account",
    cwd: h.dir,
    ephemeral: false,
  })
  await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "first" })
  h.processes[0]!.completeActiveTurn()
  await waitFor(() => h.bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "first turn completion")

  accountId = "account-two"
  await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "second" })

  assert.equal(h.processes.length, 2, "the app-server that cached the previous account must be replaced")
  assert.equal(h.processes[0]!.killed, true)
  assert.ok(h.processes[1]!.clientRequests.some((message) => message.method === "thread/resume"), "the existing rollout must survive the replacement")
  assert.ok(h.processes[1]!.clientRequests.some((message) => message.method === "turn/start"), "the follow-up must run on the replacement")
  assert.ok(h.diagnostics.some((event) => (event as { event?: string }).event === "auth-account-refreshed"))

  h.processes[1]!.completeActiveTurn()
  await waitFor(() => h.bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "second turn completion")
  await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "third" })
  assert.equal(h.processes.length, 2, "an unchanged account must not churn the listener")
  h.close()
})

test("an account switch waits for every active turn before replacing the shared app-server", async () => {
  let accountId = "account-one"
  const h = harness(CODEX_APP_SERVER_SUPPORTED_VERSION, undefined, () => accountId)
  const active = await h.bridge.startDisposableSession({
    threadSlug: "active-before-switch", sessionId: "active-session", cwd: h.dir, ephemeral: false,
  })
  const waiting = await h.bridge.startDisposableSession({
    threadSlug: "waiting-after-switch", sessionId: "waiting-session", cwd: h.dir, ephemeral: false,
  })
  await h.bridge.startTurn({ threadSlug: active.threadSlug, sessionId: active.sessionId, text: "still running" })

  accountId = "account-two"
  let settled = false
  const nextTurn = h.bridge.startTurn({ threadSlug: waiting.threadSlug, sessionId: waiting.sessionId, text: "use the new account" })
    .finally(() => { settled = true })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(settled, false, "new work must wait at the safe turn boundary")
  assert.equal(h.processes.length, 1)
  assert.equal(h.processes[0]!.killed, false, "the process running an existing turn must not be killed")

  h.processes[0]!.completeActiveTurn()
  await nextTurn
  assert.equal(h.processes.length, 2)
  assert.equal(h.processes[0]!.killed, true)
  assert.ok(h.processes[1]!.clientRequests.some((message) => message.method === "turn/start"))
  h.close()
})

// AND THE WAIT IS BOUNDED. "Every turn in this project is idle" is a whole-PROJECT condition over a
// SHARED app-server, so on a board running several codex threads it can be a long time coming — and
// until it came, the operator's own turn start hung on it with no timeout and no error. Measured
// 2026-09-05 on `design-nub-static-server`: auth.json changed at 21:45Z, the thread's turn ended at
// 23:00Z, and every follow-up typed into it hung here until the project happened to go quiet at
// 00:19Z. Running one turn on the account already loaded is visible and recoverable; hanging the send
// is neither, so the replacement stays armed and the turn goes ahead.
test("a turn does not hang on an idle boundary that never comes", async () => {
  let accountId = "account-one"
  const h = harness(CODEX_APP_SERVER_SUPPORTED_VERSION, undefined, () => accountId, undefined, 25)
  const active = await h.bridge.startDisposableSession({
    threadSlug: "never-finishes", sessionId: "never-finishes-session", cwd: h.dir, ephemeral: false,
  })
  const waiting = await h.bridge.startDisposableSession({
    threadSlug: "typed-into", sessionId: "typed-into-session", cwd: h.dir, ephemeral: false,
  })
  // This turn is never completed, so the project never reaches the boundary the replacement waits for.
  await h.bridge.startTurn({ threadSlug: active.threadSlug, sessionId: active.sessionId, text: "still running" })

  accountId = "account-two"
  // Raced rather than awaited: without the bound this never settles, and a hung await would take the
  // whole suite down with no reading of its own.
  const outcome = await Promise.race([
    h.bridge.startTurn({ threadSlug: waiting.threadSlug, sessionId: waiting.sessionId, text: "the operator's steer" })
      .then(() => "started" as const, (error: Error) => `failed: ${error.message}` as const),
    new Promise<"hung">((resolve) => { setTimeout(() => resolve("hung"), 3_000).unref?.() }),
  ])
  assert.equal(outcome, "started", "an operator turn must not wait on unrelated threads forever")
  assert.equal(h.processes.length, 1, "the process running an existing turn is still not killed")
  assert.equal(h.processes[0]!.killed, false)
  h.close()
})

function commandParams(threadId: string, turnId: string, over: Record<string, unknown> = {}) {
  return {
    // On every command approval since codex 0.150 (captured from 0.167.0, 2026-11-07).
    kind: "command",
    threadId,
    turnId,
    itemId: "item-command-1",
    startedAtMs: Date.parse("2026-07-13T12:00:00.000Z"),
    environmentId: null,
    approvalId: null,
    reason: "Tests need to run",
    command: "pnpm test --token secret-that-must-not-be-journaled",
    cwd: "/tmp/project",
    availableDecisions: ["accept", "acceptForSession", "decline", "cancel"],
    ...over,
  }
}

function sessionRow(slug: string, sessionId: string, backend = "claude"): SessionRow {
  return {
    slug,
    session_id: sessionId,
    thread_name: `frizz-${slug}`,
    spawned_at: "2026-07-13T12:00:00.000Z",
    last_read_at: null,
    unread: 0,
    exited: 0,
    archived: 0,
    rested_at: null,
    title_auto: 0,
    title: null,
    state: null,
    meta: null,
    seen_at: null,
    transcript_id: null,
    backend,
  }
}

test("bridge is the sole codex transport (always enabled) and negotiates exact installed protocol over stdio", async () => {
  // The TUI path is retired: app-server is always the codex transport.
  assert.equal(codexAppServerBridgeEnabled(), true)
  const h = harness()
  const binding = await h.bridge.startDisposableSession({
    threadSlug: "bridge-thread",
    sessionId: "frizz-session-1",
    cwd: h.dir,
  })
  assert.equal(binding.ephemeral, true)
  assert.equal(h.calls.length, 1)
  // `app-server <mcp -c overrides…> --stdio`. When a frizz descriptor is supplied, its `-c` override
  // sits BETWEEN the subcommand and the transport flag (see codex-mcp.ts). This harness supplies NO
  // frizz descriptor, so no `mcp_servers.*` override — and no top-level `default_tools_approval_mode`
  // (rejected by Codex 0.178 #67348 on app-server startup) — is emitted: frizz mounts the `frizz`
  // server or nothing at all. The frizz mount's own shape is pinned in codex-mcp.test.ts.
  const args = h.calls[0]!.args
  assert.equal(args[0], "app-server")
  assert.equal(args[args.length - 1], "--stdio")
  assert.ok(!args.includes("-c"), "no -c overrides should be emitted without a frizz descriptor")
  assert.ok(!args.some((a) => a.startsWith("mcp_servers.")), "nothing should be mounted without a descriptor")
  assert.ok(!args.some((a) => a.includes("chrome-devtools")), "frizz must inject no browser")
  assert.ok(!args.some((a) => a.startsWith("default_tools_approval_mode=")), "top-level default_tools_approval_mode is rejected by Codex 0.178+")
  assert.equal(h.calls[0]!.binary, "/opt/codex")
  // Spelled out rather than derived, on purpose: this is the ONE place the audited coordinate has to
  // be retyped by hand, so a bump that moves the version and forgets the source tag or the commit
  // fails here instead of shipping a revision that names a build nobody audited.
  assert.deepEqual(CODEX_APP_SERVER_PROTOCOL_REVISION, {
    packageVersion: "0.180.0",
    sourceTag: "rust-v0.180.0",
    sourceCommit: "cc8ab2ea5654c15673ca3095fee461c88429a0c3",
  })
  assert.notEqual(h.calls[0]!.env, process.env, "the child receives a point-in-time environment snapshot")
  // Looked up the way the OS does, because the snapshot is a PLAIN object: `process.env` is a
  // case-insensitive proxy on Windows, where the variable is spelled `Path`, and copying it out through
  // Object.entries (inheritWorkerEnvironment) keeps that spelling. The child inherits it either way —
  // libuv's environment block and node's own win32 env dedupe are both case-insensitive — so pinning
  // the upper-case key would pin a POSIX accident rather than the behaviour this asserts.
  const snapshot = h.calls[0]!.env
  const inherited = (key: string) =>
    Object.entries(snapshot).find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1]
  for (const key of ["HOME", "PATH", "CODEX_HOME", "OPENAI_API_KEY"] as const) {
    assert.equal(inherited(key), process.env[key], `${key} is preserved for first-party Codex auth/config`)
  }
  const initialize = h.processes[0]!.clientRequests.find((message) => message.method === "initialize")!
  assert.deepEqual((initialize.params as Message).capabilities, {
    experimentalApi: true,
    requestAttestation: false,
    mcpServerOpenaiFormElicitation: false,
    optOutNotificationMethods: [
      "turn/diff/updated", "item/agentMessage/delta", "item/reasoning/summaryTextDelta",
      "item/reasoning/summaryPartAdded", "item/reasoning/textDelta",
      "item/commandExecution/outputDelta", "thread/tokenUsage/updated", "account/rateLimits/updated",
    ],
  })
  assert.ok(h.processes[0]!.inbound.some((message) => message.method === "initialized"))
  assert.equal(h.processes[0]!.inbound.some((message) => "jsonrpc" in message), false)
  h.close()
})

// The app-server inherits the operator's environment and drops only frizz's OWN control plane. This
// REVERSES a prior ~35-key allowlist (see worker-env.ts for the full reasoning): the curated lists had
// drifted between backends — this one carried HTTP_PROXY/SSL_CERT_FILE and the claude ones did not, so
// the same task succeeded or failed depending on which backend the operator picked — and none of them
// carried SSH_AUTH_SOCK or any toolchain variable, so a build inside a worker diverged from the same
// build in the operator's shell. This is explicitly NOT a secrets boundary: a worker has a shell and
// filesystem read, so anything worth stealing is already on disk.
test("child environment inherits the operator's variables and withholds only frizz's own control plane", () => {
  const source: NodeJS.ProcessEnv = {
    HOME: "/Users/tester",
    PATH: "/opt/codex/bin:/usr/bin",
    LANG: "en_US.UTF-8",
    CODEX_HOME: "/Users/tester/.codex",
    OPENAI_API_KEY: "openai-secret",
    CODEX_ACCESS_TOKEN: "codex-secret",
    HTTPS_PROXY: "http://proxy-secret@example.test",
    SSH_AUTH_SOCK: "/tmp/ssh-agent.sock",
    NVM_DIR: "/Users/tester/.nvm",
    GITHUB_TOKEN: "github-secret",
    FRIZZ_CLAUDE_BROKER: "frizz-daemon-payload",
    FRIZZ_LAUNCH_OWNER_TOKEN: "frizz-owner-secret",
    UNDEFINED_ENTRY: undefined,
  }
  const environment = codexAppServerEnvironment(source)
  assert.notEqual(environment, source, "the child gets a point-in-time snapshot, not the live object")

  // The two things that must never cross: frizz's daemon payload and its launch identity. Asserted
  // BEFORE the deepEqual below, whose `asserts actual is T` signature narrows `environment` to the
  // literal and would make these lookups a type error.
  assert.equal(environment.FRIZZ_CLAUDE_BROKER, undefined)
  assert.equal(environment.FRIZZ_LAUNCH_OWNER_TOKEN, undefined)
  assert.equal(JSON.stringify(environment).includes("frizz-owner-secret"), false)
  // An undefined value is dropped rather than forwarded as the string "undefined".
  assert.equal("UNDEFINED_ENTRY" in environment, false)

  // Everything that is not frizz's own — including the variables the old allowlist silently dropped.
  assert.deepEqual(environment, {
    HOME: source.HOME,
    PATH: source.PATH,
    LANG: source.LANG,
    CODEX_HOME: source.CODEX_HOME,
    OPENAI_API_KEY: source.OPENAI_API_KEY,
    CODEX_ACCESS_TOKEN: source.CODEX_ACCESS_TOKEN,
    HTTPS_PROXY: source.HTTPS_PROXY,
    SSH_AUTH_SOCK: source.SSH_AUTH_SOCK,
    NVM_DIR: source.NVM_DIR,
    GITHUB_TOKEN: source.GITHUB_TOKEN,
  })
})

test("command response is written once and the journal resolves only after serverRequest/resolved", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({
    threadSlug: "bridge-thread",
    sessionId: "frizz-session-1",
    cwd: h.dir,
  })
  const { turnId } = await h.bridge.startTurn({
    threadSlug: binding.threadSlug,
    sessionId: binding.sessionId,
    text: "Run the tests",
  })
  const process = h.processes[0]!
  process.request("approval-1", "item/commandExecution/requestApproval", commandParams(binding.codexThreadId, turnId))
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  await waitFor(() => h.interactions.listPending(scope).length === 1, "command interaction")
  const pending = h.interactions.listPending(scope)[0]!
  assert.equal(pending.payload.kind, "command-approval")
  assert.equal(JSON.stringify(pending).includes("secret-that-must-not-be-journaled"), false)
  const queued = await h.bridge.resolveInteraction(scope, {
    slug: binding.threadSlug,
    sessionId: binding.sessionId,
    interactionId: pending.id,
    sessionEpoch: pending.owner.sessionEpoch,
    capabilityRevision: pending.owner.capabilityRevision,
    expectedRecordRevision: pending.recordRevision,
    responseId: "human-response-1",
    decisionId: "accept",
  })
  assert.equal(queued?.effect, "queued")
  await waitFor(() => process.clientResponses.some((message) => message.id === "approval-1"), "provider response")
  assert.deepEqual(process.clientResponses.filter((message) => message.id === "approval-1"), [
    { id: "approval-1", result: { decision: "accept" } },
  ])
  const duplicate = await h.bridge.resolveInteraction(scope, {
    slug: binding.threadSlug,
    sessionId: binding.sessionId,
    interactionId: pending.id,
    sessionEpoch: pending.owner.sessionEpoch,
    capabilityRevision: pending.owner.capabilityRevision,
    expectedRecordRevision: pending.recordRevision,
    responseId: "human-response-1",
    decisionId: "accept",
  })
  assert.equal(duplicate?.effect, "already-sent")
  assert.equal(process.clientResponses.filter((message) => message.id === "approval-1").length, 1)
  assert.equal(h.interactions.get(scope, pending.id)?.lifecycle, "pending", "pipe acceptance is not provider acknowledgement")
  process.notify("serverRequest/resolved", { threadId: binding.codexThreadId, requestId: "approval-1" })
  await waitFor(() => h.interactions.get(scope, pending.id)?.lifecycle === "resolved", "provider acknowledgement")
  process.notify("serverRequest/resolved", { threadId: binding.codexThreadId, requestId: "approval-1" })
  await new Promise<void>((resolve) => setTimeout(resolve, 5))
  assert.equal(process.clientResponses.filter((message) => message.id === "approval-1").length, 1)
  h.close()
})

test("command approval display preserves complete structural risk while redacting hostile exact protocol fields", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({
    threadSlug: "display-command",
    sessionId: "display-command-session",
    cwd: h.dir,
  })
  const { turnId } = await h.bridge.startTurn({
    threadSlug: binding.threadSlug,
    sessionId: binding.sessionId,
    text: "Show informed consent",
  })
  const process = h.processes[0]!
  const secrets = {
    api: "sk-proj-abcdefghijklmnopqrstuv",
    bearer: "bearerCredential1234567890",
    password: "command-password-123",
    urlPassword: "url-password-123",
    jwt: "abcdefgh.ijklmnop.qrstuvw-",
    pathToken: "path-token-secret-123",
    apiHeader: "header-api-key-secret-123",
    embedded: "embedded-credential-secret-123",
    curlUser: "fixture-curl-user-credential",
    equalsToken: "fixture-equals-token-credential",
    encodedUrl: "%66%69%78%74%75%72%65-url-credential",
  }
  const command = [
    `OPENAI_API_KEY=${secrets.api} rm -rf / --password ${secrets.password}`,
    `curl -H "Authorization: Bearer ${secrets.bearer}" https://alice:${secrets.urlPassword}@packages.example.test/private`,
    `curl -u alice:${secrets.curlUser} --token=${secrets.equalsToken} https://bob:${secrets.encodedUrl}@packages.example.test/encoded`,
    `curl -H "X-Api-Key: ${secrets.apiHeader}" https://packages.example.test && chmod -R 777 /`,
    `danger --password "${secrets.embedded}\$(rm -rf /credential-shadow)" && echo structure-visible`,
    `printf '%s' ${secrets.jwt} && echo '<script>alert(1)</script>' && git push --force`,
    ...Array.from({ length: 100 }, (_, index) => `echo line-${index}`),
  ].join("\n")
  process.request("hostile-command", "item/commandExecution/requestApproval", commandParams(binding.codexThreadId, turnId, {
    itemId: "hostile-command-item",
    reason: `Need a privileged operation; token=${secrets.pathToken}; callback=https://bob%3A${secrets.encodedUrl}@packages.example.test; **provider markdown** <img src=x onerror=alert(1)>`,
    command,
    cwd: `/tmp/<script>/workspace\u202E\u061C\u{E0001}\uD800/token=${secrets.pathToken}`,
    commandActions: [
      { type: "read", command: `cat --token ${secrets.pathToken} /etc/passwd`, name: "passwd", path: "/etc/passwd" },
      { type: "search", command: "rg --hidden credential", query: "credential", path: "/" },
      { type: "listFiles", command: "find / -maxdepth 2", path: null },
      { type: "unknown", command: "rm -rf /" },
    ],
    networkApprovalContext: { host: "packages.example.test", protocol: "https" },
    additionalPermissions: {
      network: { enabled: true },
      fileSystem: {
        read: ["/etc/passwd"],
        write: [`/tmp/token=${secrets.pathToken}/output`],
        globScanMaxDepth: 0,
        entries: [
          { access: "deny", path: { type: "special", value: { kind: "root" } } },
          { access: "read", path: { type: "glob_pattern", pattern: "/var/**/<script>" } },
        ],
      },
    },
    proposedExecpolicyAmendment: ["git", "push", "--force"],
    proposedNetworkPolicyAmendments: [
      { host: "packages.example.test", action: "allow" },
      { host: "metadata.internal", action: "deny" },
    ],
  }))
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  await waitFor(() => h.interactions.listPending(scope).length === 1, "hostile command display")
  const record = h.interactions.listPending(scope)[0]!
  assert.equal(record.payload.kind, "command-approval")
  if (record.payload.kind !== "command-approval") assert.fail("expected command approval")
  const serialized = JSON.stringify(record)
  for (const secret of Object.values(secrets)) assert.equal(serialized.includes(secret), false, `redacts ${secret}`)
  assert.match(record.payload.command.preview, /rm -rf \/.*--password \[REDACTED\]/)
  assert.match(record.payload.command.preview, /curl -u alice:\[REDACTED\] --token=\[REDACTED\]/)
  assert.match(record.payload.command.preview, /https:\/\/\[REDACTED\]@packages\.example\.test\/encoded/)
  assert.match(record.payload.command.preview, /git push --force/)
  assert.match(record.payload.command.preview, /chmod -R 777 \//)
  assert.match(record.payload.command.preview, /embedded executable shell syntax: \$\(rm -rf \/credential-shadow\)/)
  assert.match(record.payload.command.preview, /<script>alert\(1\)<\/script>/)
  assert.match(record.payload.command.preview, /echo line-99/)
  assert.doesNotMatch(record.payload.command.preview, /truncated|omitted/)
  assert.match(record.payload.command.workingDirectoryLabel ?? "", /\[U\+202E\].*\[U\+061C\].*\[U\+E0001\].*\[U\+D800\]/)
  assert.deepEqual(record.payload.command.actions?.map((action) => action.kind), ["read", "search", "list-files", "unknown"])
  assert.match(record.payload.command.actions?.[3]?.commandPreview ?? "", /rm -rf \//)
  assert.ok(record.payload.capabilities?.some((capability) => capability.kind === "network" && capability.hosts.includes("https: packages.example.test")))
  assert.ok(record.payload.capabilities?.some((capability) => capability.kind === "filesystem" && capability.access === "deny"))
  assert.ok(record.payload.capabilities?.some((capability) => capability.kind === "glob-scan" && capability.depth === 0))
  assert.ok(record.payload.capabilities?.some((capability) => capability.kind === "exec-policy" && capability.prefixes.includes("--force")))
  assert.ok(record.payload.capabilities?.some((capability) => capability.kind === "network-policy" && capability.access === "deny" && capability.hosts.includes("metadata.internal")))
  assert.match(record.payload.message ?? "", /\*\*provider markdown\*\* <img src=x onerror=alert\(1\)>/)
  h.close()
})

test("approval mapping rejects unseen authority instead of truncating commands, actions, policies, resources, or file changes", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({
    threadSlug: "complete-authority",
    sessionId: "complete-authority-session",
    cwd: h.dir,
  })
  const { turnId } = await h.bridge.startTurn({
    threadSlug: binding.threadSlug,
    sessionId: binding.sessionId,
    text: "Reject partial consent",
  })
  const process = h.processes[0]!
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  const rejects = async (id: string, method: string, params: unknown) => {
    process.request(id, method, params)
    await waitFor(() => process.clientResponses.some((message) => message.id === id && "error" in message), `${id} rejection`)
    assert.equal(h.interactions.listPending(scope).length, 0)
  }

  await rejects("oversized-command", "item/commandExecution/requestApproval", commandParams(binding.codexThreadId, turnId, {
    itemId: "oversized-command-item",
    command: "😀".repeat(8_000),
  }))
  await rejects("too-many-actions", "item/commandExecution/requestApproval", commandParams(binding.codexThreadId, turnId, {
    itemId: "too-many-actions-item",
    commandActions: Array.from({ length: 17 }, (_, index) => ({ type: "unknown" as const, command: `echo ${index}` })),
  }))
  await rejects("too-many-policy-prefixes", "item/commandExecution/requestApproval", commandParams(binding.codexThreadId, turnId, {
    itemId: "too-many-policy-prefixes-item",
    proposedExecpolicyAmendment: Array.from({ length: 33 }, (_, index) => `prefix-${index}`),
  }))
  await rejects("too-many-filesystem-resources", "item/permissions/requestApproval", {
    threadId: binding.codexThreadId,
    turnId,
    itemId: "too-many-filesystem-resources-item",
    environmentId: null,
    startedAtMs: Date.now(),
    cwd: h.dir,
    reason: "Request many paths",
    permissions: {
      network: null,
      fileSystem: {
        read: Array.from({ length: 33 }, (_, index) => `/tmp/read-${index}`),
        write: [],
        entries: [],
      },
    },
  })

  process.notify("item/started", {
    threadId: binding.codexThreadId,
    turnId,
    startedAtMs: Date.now(),
    item: {
      type: "fileChange",
      id: "too-many-file-changes-item",
      status: "inProgress",
      changes: Array.from({ length: 17 }, (_, index) => ({
        path: `/tmp/file-${index}`,
        kind: { type: "add" as const },
        diff: `+${index}`,
      })),
    },
  })
  await rejects("too-many-file-changes", "item/fileChange/requestApproval", {
    threadId: binding.codexThreadId,
    turnId,
    itemId: "too-many-file-changes-item",
    startedAtMs: Date.now(),
    reason: "Apply all changes",
    grantRoot: null,
  })
  h.close()
})

// Codex 0.166.0 (#57172) flattens `startedAtMs` / `completedAtMs` onto every ThreadItem and always
// serializes both, so this is the shape a fileChange item now arrives in. Frizz's strict item schema
// refused it, remembered nothing, and answered every file approval with a protocol error. The last
// request proves the schema is still strict about a key nobody audited.
test("a fileChange item carrying 0.166.0's lifecycle stamps still correlates its file approval", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({ threadSlug: "stamped-file", sessionId: "stamped-file-session", cwd: h.dir })
  const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Write a file" })
  const process = h.processes[0]!
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  const started = Date.now()
  const item = (id: string, extra: Record<string, unknown>) => ({
    type: "fileChange",
    id,
    status: "inProgress",
    changes: [{ path: join(h.dir, `${id}.txt`), kind: { type: "add" }, diff: "+stamped\n" }],
    ...extra,
  })
  const approval = (id: string, itemId: string) => process.request(id, "item/fileChange/requestApproval", {
    threadId: binding.codexThreadId,
    turnId,
    itemId,
    startedAtMs: Date.now(),
    reason: "Write the stamped file",
    grantRoot: h.dir,
  })

  process.notify("item/started", { threadId: binding.codexThreadId, turnId, startedAtMs: started, item: item("stamped", { startedAtMs: started, completedAtMs: null }) })
  approval("stamped-approval", "stamped")
  await waitFor(() => h.interactions.listPending(scope).length === 1, "file approval card for a stamped item")
  assert.equal(h.interactions.listPending(scope)[0]!.payload.kind, "file-approval")
  assert.equal(process.clientResponses.some((message) => message.id === "stamped-approval" && "error" in message), false)

  process.notify("item/completed", { threadId: binding.codexThreadId, turnId, completedAtMs: started + 1, item: { ...item("stamped", { startedAtMs: started, completedAtMs: started + 1 }), status: "completed" } })
  await waitFor(() => h.interactions.listPending(scope).length === 0, "a stamped completion retires the card")

  process.notify("item/started", { threadId: binding.codexThreadId, turnId, startedAtMs: started, item: item("unaudited", { startedAtMs: started, completedAtMs: null, unauditedKey: true }) })
  approval("unaudited-approval", "unaudited")
  await waitFor(() => process.clientResponses.some((message) => message.id === "unaudited-approval" && "error" in message), "an unaudited item key still fails closed")
  assert.equal(h.interactions.listPending(scope).length, 0)
  h.close()
})

// Codex 0.169.0 (#59041) adds `contentTokenCount` to the `item/completed` ENVELOPE, serialized on
// every completion (null unless the item is an assistant message). The envelope schema is strict, so
// until the key was named every completion was dropped whole: no file approval was retired by its
// item completing, and no background exec row was cleared by its exec ending.
test("an item/completed carrying 0.169.0's contentTokenCount still retires the file approval it ends", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({ threadSlug: "counted-file", sessionId: "counted-file-session", cwd: h.dir })
  const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Write two files" })
  const process = h.processes[0]!
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  const item = (id: string, status: string) => ({
    type: "fileChange",
    id,
    status,
    changes: [{ path: join(h.dir, `${id}.txt`), kind: { type: "add" }, diff: "+counted\n" }],
    startedAtMs: Date.now(),
    completedAtMs: null,
  })
  for (const [id, contentTokenCount] of [["null-count", null], ["numeric-count", 42]] as const) {
    process.notify("item/started", { threadId: binding.codexThreadId, turnId, startedAtMs: Date.now(), item: item(id, "inProgress") })
    process.request(`${id}-approval`, "item/fileChange/requestApproval", {
      threadId: binding.codexThreadId,
      turnId,
      itemId: id,
      startedAtMs: Date.now(),
      reason: "Write the counted file",
      grantRoot: h.dir,
    })
    await waitFor(() => h.interactions.listPending(scope).length === 1, `file approval card for ${id}`)
    process.notify("item/completed", { threadId: binding.codexThreadId, turnId, completedAtMs: Date.now(), contentTokenCount, item: item(id, "completed") })
    await waitFor(() => h.interactions.listPending(scope).length === 0, `a completion with contentTokenCount ${contentTokenCount} retires the card`)
  }
  h.close()
})

// Codex 0.171.0 adds `environmentId` (the MCP server's registration scope, string or null) to the
// `mcpServer/elicitation/request` params, serialized on every request. Each mode's schema is strict,
// so until the key was named every MCP form and authorization request was answered -32602 and drew no
// card. The `openai/form` request still parses, and is then refused by name (-32601), not as invalid.
test("an MCP elicitation carrying 0.171.0's environmentId still draws its card", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({ threadSlug: "scoped-mcp", sessionId: "scoped-mcp-session", cwd: h.dir })
  const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Ask through MCP" })
  const process = h.processes[0]!
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  const base = { threadId: binding.codexThreadId, turnId, serverName: "github", _meta: null }
  const rejected = () => process.clientResponses.filter((message) => "error" in message && message.id !== "scoped-openai-form")
  process.request("scoped-form", "mcpServer/elicitation/request", {
    ...base,
    environmentId: null,
    mode: "form",
    message: "Choose a repository",
    requestedSchema: { type: "object", properties: { repo: { type: "string", title: "Repository" } }, required: ["repo"] },
  })
  process.request("scoped-url", "mcpServer/elicitation/request", {
    ...base,
    environmentId: "env-remote",
    mode: "url",
    message: "Authorize access",
    url: "https://example.test/authorize?state=scoped",
    elicitationId: "elicit-scoped",
  })
  process.request("scoped-openai-form", "mcpServer/elicitation/request", {
    ...base,
    environmentId: "env-remote",
    mode: "openai/form",
    message: "Vendor form",
    requestedSchema: { type: "object", properties: {} },
  })
  await waitFor(
    () => h.interactions.listPending(scope).length === 2 || rejected().length > 0,
    "both elicitation cards, or a rejection",
  )
  assert.deepEqual(rejected(), [], "no elicitation is refused for carrying environmentId")
  assert.deepEqual(
    h.interactions.listPending(scope).map((record) => record.payload.kind).sort(),
    ["mcp-elicitation-form", "mcp-elicitation-url"],
  )
  await waitFor(() => process.clientResponses.some((message) => message.id === "scoped-openai-form"), "the openai/form answer")
  const vendor = process.clientResponses.find((message) => message.id === "scoped-openai-form") as { error?: { code: number } }
  assert.equal(vendor.error?.code, -32601, "openai/form parses and is refused by name, not as invalid params")
  h.close()
})

test("file approval requires exact snapshots and invalidates stale cards across patch, completion, turn, disconnect, and restart", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({
    threadSlug: "file-correlation",
    sessionId: "file-correlation-session",
    cwd: h.dir,
    ephemeral: false,
  })
  const { turnId } = await h.bridge.startTurn({
    threadSlug: binding.threadSlug,
    sessionId: binding.sessionId,
    text: "Prepare a patch",
  })
  const process = h.processes[0]!
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  const approval = (id: string, itemId = "file-item") => process.request(id, "item/fileChange/requestApproval", {
    threadId: binding.codexThreadId,
    turnId,
    itemId,
    startedAtMs: Date.now(),
    reason: "Apply the exact patch",
    grantRoot: h.dir,
  })

  approval("request-before-item")
  await waitFor(() => process.clientResponses.some((message) => message.id === "request-before-item" && "error" in message), "request-before-item rejection")
  process.notify("item/started", {
    threadId: binding.codexThreadId,
    turnId,
    startedAtMs: Date.now(),
    item: {
      type: "fileChange",
      id: "different-item",
      status: "inProgress",
      changes: [{ path: "/tmp/different", kind: { type: "add" }, diff: "+different" }],
    },
  })
  approval("wrong-item-correlation")
  await waitFor(() => process.clientResponses.some((message) => message.id === "wrong-item-correlation" && "error" in message), "wrong item rejection")
  process.notify("item/started", {
    threadId: binding.codexThreadId,
    turnId: "different-turn",
    startedAtMs: Date.now(),
    item: {
      type: "fileChange",
      id: "file-item",
      status: "inProgress",
      changes: [{ path: "/tmp/different-turn", kind: { type: "add" }, diff: "+different turn" }],
    },
  })
  approval("wrong-turn-correlation")
  await waitFor(() => process.clientResponses.some((message) => message.id === "wrong-turn-correlation" && "error" in message), "wrong turn rejection")
  process.notify("item/fileChange/patchUpdated", {
    threadId: binding.codexThreadId,
    turnId,
    itemId: "file-item",
    changes: [{ path: "/tmp/uncorrelated", kind: { type: "add" }, diff: "+must not appear" }],
  })
  approval("patch-before-item")
  await waitFor(() => process.clientResponses.some((message) => message.id === "patch-before-item" && "error" in message), "patch-before-item rejection")

  const diffSecret = "file-diff-token-secret"
  process.notify("item/started", {
    threadId: binding.codexThreadId,
    turnId,
    startedAtMs: Date.now(),
    item: {
      type: "fileChange",
      id: "file-item",
      status: "inProgress",
      changes: [{ path: "/tmp/original", kind: { type: "update", move_path: null }, diff: "+original" }],
    },
  })
  process.notify("item/fileChange/patchUpdated", {
    threadId: binding.codexThreadId,
    turnId,
    itemId: "file-item",
    changes: [
      {
        path: "/tmp/<script>/source\u202E.txt",
        kind: { type: "update", move_path: `/tmp/token=${diffSecret}/destination.txt` },
        diff: [`+API_TOKEN=${diffSecret}`, "+rm -rf /", ...Array.from({ length: 120 }, (_, index) => `+line ${index}`)].join("\n"),
      },
      ...Array.from({ length: 2 }, (_, index) => ({
        path: `/tmp/generated-${index}.txt`,
        kind: { type: index % 2 === 0 ? "add" as const : "delete" as const },
        diff: index % 2 === 0 ? "+created" : "-deleted",
      })),
    ],
  })
  approval("correlated-file")
  await waitFor(() => h.interactions.listPending(scope).length === 1, "correlated file interaction")
  const record = h.interactions.listPending(scope)[0]!
  assert.equal(record.payload.kind, "file-approval")
  if (record.payload.kind !== "file-approval") assert.fail("expected file approval")
  assert.equal(record.payload.changes?.length, 3)
  assert.equal(record.payload.pathLabel, "3 affected paths")
  assert.equal(record.payload.grantRootLabel, h.dir)
  assert.match(record.payload.scopeLabel ?? "", /writes below this root.*current Codex session/)
  assert.equal(JSON.stringify(record).includes(diffSecret), false)
  assert.match(record.payload.changes?.[0]?.pathLabel ?? "", /<script>.*\[U\+202E\]/)
  assert.match(record.payload.changes?.[0]?.diffPreview ?? "", /rm -rf \//)
  assert.match(record.payload.changes?.[0]?.diffPreview ?? "", /\+line 119/)
  assert.doesNotMatch(record.payload.changes?.[0]?.diffPreview ?? "", /truncated|omitted/)

  process.notify("item/fileChange/patchUpdated", {
    threadId: binding.codexThreadId,
    turnId,
    itemId: "file-item",
    changes: [{ path: "/tmp/revised", kind: { type: "delete" }, diff: "-revised" }],
  })
  await waitFor(() => h.interactions.get(scope, record.id)?.lifecycle === "cancelled", "old patch cancellation")
  assert.equal(h.interactions.get(scope, record.id)?.cancellationReason, "provider-cancelled")
  await waitFor(() => process.clientResponses.some((message) => message.id === "correlated-file" && "error" in message), "old approval invalidation response")
  assert.equal(h.interactions.listPending(scope).length, 0)
  approval("revised-file")
  await waitFor(() => h.interactions.listPending(scope).length === 1, "revised file interaction")
  const revised = h.interactions.listPending(scope)[0]!
  assert.equal(revised.payload.kind, "file-approval")
  if (revised.payload.kind !== "file-approval") assert.fail("expected revised file approval")
  assert.equal(revised.payload.pathLabel, "/tmp/revised")
  assert.equal(revised.payload.operation, "delete")
  process.notify("item/started", {
    threadId: binding.codexThreadId,
    turnId,
    startedAtMs: Date.now(),
    item: {
      type: "fileChange",
      id: "file-item",
      status: "inProgress",
      changes: [{ path: "/tmp/revised", kind: { type: "delete" }, diff: "-revised" }],
    },
  })
  await new Promise<void>((resolve) => setTimeout(resolve, 5))
  assert.equal(h.interactions.get(scope, revised.id)?.lifecycle, "pending", "identical item replay preserves exact approval")
  assert.equal(process.clientResponses.some((message) => message.id === "revised-file"), false)

  process.notify("item/completed", {
    threadId: binding.codexThreadId,
    turnId,
    completedAtMs: Date.now(),
    item: {
      type: "fileChange",
      id: "file-item",
      status: "completed",
      changes: [{ path: "/tmp/final", kind: { type: "add" }, diff: "+final" }],
    },
  })
  await waitFor(() => h.interactions.get(scope, revised.id)?.lifecycle === "cancelled", "completed item cancellation")
  await waitFor(() => process.clientResponses.some((message) => message.id === "revised-file" && "error" in message), "completed item invalidation response")
  approval("completed-item")
  await waitFor(() => process.clientResponses.some((message) => message.id === "completed-item" && "error" in message), "completed item rejection")

  process.notify("item/started", {
    threadId: binding.codexThreadId,
    turnId,
    startedAtMs: Date.now(),
    item: {
      type: "fileChange",
      id: "restart-item",
      status: "inProgress",
      changes: [{ path: "/tmp/restart", kind: { type: "add" }, diff: "+restart" }],
    },
  })
  approval("restart-original", "restart-item")
  await waitFor(() => h.interactions.listPending(scope).some((item) => item.owner.itemId === "restart-item"), "pre-restart file interaction")
  const preRestart = h.interactions.listPending(scope).find((item) => item.owner.itemId === "restart-item")!
  h.bridge.close()
  const restarted = h.newBridge()
  await restarted.resumeOwnedSession(binding.threadSlug, binding.sessionId)
  const second = h.processes[1]!
  // The pre-restart turn died with its connection (measured against the real app-server in
  // scripts/verify-codex-turn-survives-connection.mjs: the rollout never grows again after a resume),
  // so its card is retired at the rebind — it could never be answered, and the provider can only
  // re-ask inside a NEW turn. Everything after the restart therefore rides that new turn.
  assert.equal(h.interactions.get(scope, preRestart.id)?.lifecycle, "cancelled")
  assert.equal(h.interactions.get(scope, preRestart.id)?.cancellationReason, "turn-ended")
  assert.notEqual(h.interactions.providerDelivery(scope, preRestart.id)?.connectionEpoch, restarted.binding(binding.threadSlug, binding.sessionId)?.connectionEpoch)
  const { turnId: restartTurnId } = await restarted.startTurn({
    threadSlug: binding.threadSlug,
    sessionId: binding.sessionId,
    text: "Continue",
  })
  assert.notEqual(restartTurnId, turnId)
  second.request("restart-without-replay", "item/fileChange/requestApproval", {
    threadId: binding.codexThreadId,
    turnId: restartTurnId,
    itemId: "restart-item",
    startedAtMs: Date.now(),
    reason: "Fresh correlation required",
    grantRoot: null,
  })
  await waitFor(() => second.clientResponses.some((message) => message.id === "restart-without-replay" && "error" in message), "restart cache rejection")
  second.notify("item/started", {
    threadId: binding.codexThreadId,
    turnId: restartTurnId,
    startedAtMs: Date.now(),
    item: {
      type: "fileChange",
      id: "restart-item",
      status: "inProgress",
      changes: [{ path: "/tmp/replayed", kind: { type: "add" }, diff: "+replayed" }],
    },
  })
  second.request("restart-after-replay", "item/fileChange/requestApproval", {
    threadId: binding.codexThreadId,
    turnId: restartTurnId,
    itemId: "restart-item",
    startedAtMs: Date.now(),
    reason: "Fresh correlation witnessed",
    grantRoot: null,
  })
  await waitFor(() => h.interactions.listPending(scope).some((item) => item.owner.itemId === "restart-item"), "restart replay interaction")
  const postRestart = h.interactions.listPending(scope).find((item) => item.owner.itemId === "restart-item")!
  assert.notEqual(postRestart.id, preRestart.id)
  assert.equal(postRestart.payload.kind, "file-approval")
  if (postRestart.payload.kind !== "file-approval") assert.fail("expected post-restart file approval")
  assert.equal(postRestart.payload.pathLabel, "/tmp/replayed")

  second.notify("turn/completed", { threadId: binding.codexThreadId, turn: { id: restartTurnId, status: "completed" } })
  await waitFor(() => h.interactions.get(scope, postRestart.id)?.lifecycle === "cancelled", "turn completion cancellation")
  assert.equal(h.interactions.get(scope, postRestart.id)?.cancellationReason, "turn-ended")
  await waitFor(() => second.clientResponses.some((message) => message.id === "restart-after-replay" && "error" in message), "turn completion invalidation response")
  h.close()
})

test("permissions approval displays exact filesystem and network capabilities without leaking secret path text", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({
    threadSlug: "permission-display",
    sessionId: "permission-display-session",
    cwd: h.dir,
  })
  const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Request capability" })
  const process = h.processes[0]!
  const pathSecret = "permission-path-secret"
  const requestedPermissions = {
    network: { enabled: true },
    fileSystem: {
      read: ["/etc/hosts"],
      write: [`${h.dir}/token=${pathSecret}/output`],
      globScanMaxDepth: 7,
      entries: [
        { access: "read" as const, path: { type: "special" as const, value: { kind: "project_roots" as const, subpath: "src/<script>" } } },
        { access: "write" as const, path: { type: "glob_pattern" as const, pattern: `${h.dir}/**/*.ts` } },
        { access: "deny" as const, path: { type: "special" as const, value: { kind: "root" as const } } },
        { access: "read" as const, path: { type: "special" as const, value: { kind: "unknown" as const, path: "/provider/root", subpath: "nested" } } },
      ],
    },
  }
  process.request("permission-display-request", "item/permissions/requestApproval", {
    threadId: binding.codexThreadId,
    turnId,
    itemId: "permission-display-item",
    environmentId: null,
    startedAtMs: Date.now(),
    cwd: `${h.dir}/token=${pathSecret}`,
    reason: `Need exact roots, password=${pathSecret}`,
    permissions: requestedPermissions,
  })
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  await waitFor(() => h.interactions.listPending(scope).length === 1, "permission display")
  const record = h.interactions.listPending(scope)[0]!
  assert.equal(record.payload.kind, "permission-approval")
  if (record.payload.kind !== "permission-approval") assert.fail("expected permission approval")
  assert.equal(JSON.stringify(record).includes(pathSecret), false)
  assert.equal(record.payload.permission, "network+filesystem")
  assert.match(record.payload.scopeLabel ?? "", /turn.*session/)
  assert.ok(record.payload.capabilities?.some((capability) => capability.kind === "network" && capability.enabled === true))
  assert.ok(record.payload.capabilities?.some((capability) => capability.kind === "filesystem" && capability.access === "read" && capability.resources.some((path) => path.includes("/etc/hosts"))))
  assert.ok(record.payload.capabilities?.some((capability) => capability.kind === "filesystem" && capability.access === "write" && capability.resources.some((path) => path.includes("Glob pattern:"))))
  assert.ok(record.payload.capabilities?.some((capability) => capability.kind === "filesystem" && capability.access === "deny" && capability.resources.some((path) => path.includes("Filesystem root"))))
  assert.ok(record.payload.capabilities?.some((capability) => capability.kind === "glob-scan" && capability.depth === 7))
  assert.match(JSON.stringify(record.payload.capabilities), /src\/<script>/)
  await h.bridge.resolveInteraction(scope, {
    slug: binding.threadSlug,
    sessionId: binding.sessionId,
    interactionId: record.id,
    sessionEpoch: record.owner.sessionEpoch,
    capabilityRevision: record.owner.capabilityRevision,
    expectedRecordRevision: record.recordRevision,
    responseId: "permission-display-response",
    decisionId: "grant-turn",
  })
  await waitFor(() => process.clientResponses.some((message) => message.id === "permission-display-request"), "permission provider response")
  assert.deepEqual(process.clientResponses.find((message) => message.id === "permission-display-request"), {
    id: "permission-display-request",
    result: { permissions: requestedPermissions, scope: "turn" },
  })
  h.close()
})

test("duplicate provider requests deduplicate exactly while conflicting reuse fails closed", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({ threadSlug: "duplicate-thread", sessionId: "duplicate-session", cwd: h.dir })
  const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Check duplicates" })
  const process = h.processes[0]!
  const params = commandParams(binding.codexThreadId, turnId)
  process.request("duplicate-1", "item/commandExecution/requestApproval", params)
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  await waitFor(() => h.interactions.listPending(scope).length === 1)
  process.request("duplicate-1", "item/commandExecution/requestApproval", params)
  await new Promise<void>((resolve) => setTimeout(resolve, 5))
  assert.equal(h.interactions.listPending(scope).length, 1)

  process.request("duplicate-conflict", "item/commandExecution/requestApproval", {
    ...params,
    reason: "A materially different request reusing the same authority ids",
  })
  await waitFor(
    () => process.clientResponses.some((message) => message.id === "duplicate-conflict" && "error" in message),
    "conflicting provider request rejection",
  )
  assert.equal(h.interactions.listPending(scope).length, 1)
  h.close()
})

test("provider fingerprints and durable context ignore JSON object insertion order", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({ threadSlug: "ordered-thread", sessionId: "ordered-session", cwd: h.dir })
  const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Normalize requests" })
  const process = h.processes[0]!
  const base = commandParams(binding.codexThreadId, turnId, {
    additionalPermissions: { fileSystem: null, network: { enabled: true } },
  })
  process.request("ordered-request", "item/commandExecution/requestApproval", base)
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  await waitFor(() => h.interactions.listPending(scope).length === 1)
  process.request("ordered-request", "item/commandExecution/requestApproval", {
    ...base,
    additionalPermissions: { network: { enabled: true }, fileSystem: null },
  })
  await new Promise<void>((resolve) => setTimeout(resolve, 5))
  assert.equal(h.interactions.listPending(scope).length, 1)
  assert.equal(process.clientResponses.some((message) => message.id === "ordered-request" && "error" in message), false)
  h.close()
})

test("only locally witnessed turn ids may own provider requests and notifications cannot replace them", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({ threadSlug: "turn-owner", sessionId: "turn-owner-session", cwd: h.dir })
  const process = h.processes[0]!
  process.request("unsolicited", "item/commandExecution/requestApproval", commandParams(binding.codexThreadId, "foreign-turn", {
    itemId: "unsolicited-item",
  }))
  await waitFor(() => process.clientResponses.some((message) => message.id === "unsolicited" && "error" in message), "unsolicited turn rejection")
  assert.equal(h.bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId, null)

  const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Own one turn" })
  process.notify("turn/started", { threadId: binding.codexThreadId, turn: { id: "replacement-turn" } })
  await new Promise<void>((resolve) => setTimeout(resolve, 5))
  assert.equal(h.bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId, turnId)
  process.request("owned", "item/commandExecution/requestApproval", commandParams(binding.codexThreadId, turnId, { itemId: "owned-item" }))
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  await waitFor(() => h.interactions.listPending(scope).length === 1, "owned turn request")
  h.close()
})

// A codex thread goal makes the app-server open a continuation turn BY ITSELF the instant the previous
// one completes, on the connection Frizz holds. Ignoring that `turn/started` left `current_turn_id`
// null for the turn's whole life: the operator's steer was refused as an outside writer and the board
// saw no bridge turn (live 2026-09-10). Such a turn is adopted, steered, and retired like a local one.
test("a turn the app-server starts on its own is adopted as the current turn and steerable", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({ threadSlug: "goal-owner", sessionId: "goal-owner-session", cwd: h.dir })
  const process = h.processes[0]!
  assert.equal(h.bridge.turnLiveness(binding.threadSlug, binding.sessionId)?.bridgeTurn, false)

  process.startOwnTurn(binding.codexThreadId, "goal-turn")
  await waitFor(() => h.bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === "goal-turn", "goal turn adopted")
  assert.equal(h.bridge.turnLiveness(binding.threadSlug, binding.sessionId)?.bridgeTurn, true)

  // An approval raised inside the adopted turn is owned, not rejected as unwitnessed.
  process.request("goal-approval", "item/commandExecution/requestApproval", commandParams(binding.codexThreadId, "goal-turn", { itemId: "goal-item" }))
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  await waitFor(() => h.interactions.listPending(scope).length === 1, "adopted turn request")

  // The operator's follow-up steers the adopted turn instead of racing a second one onto it.
  const followUp = await h.bridge.followUp({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Steer the goal turn" })
  assert.deepEqual(followUp, { turnId: "goal-turn", mode: "steer", deduped: false })
  assert.equal(process.clientRequests.filter((message) => message.method === "turn/start").length, 0)

  process.completeActiveTurn()
  await waitFor(() => h.bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "goal turn retired")
  assert.equal(h.bridge.turnLiveness(binding.threadSlug, binding.sessionId)?.bridgeTurn, false)
  h.close()
})

test("listSkills asks the app-server for the session cwd's skills and drops disabled ones", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({ threadSlug: "skills-thread", sessionId: "skills-session", cwd: h.dir })
  const skills = await h.bridge.listSkills(binding.threadSlug, binding.sessionId)
  // Codex's own scope vocabulary, normalized: repo→project, user→user, system→builtin. A scope frizz
  // has no mapping for keeps its row and loses only its label — a wrong label is worse than none.
  assert.deepEqual(skills, [
    { name: "frizz-stack", description: "Boot a disposable Frizz", source: "project" },
    { name: "agent-browser", description: "Drive a browser", source: "user" },
    { name: "imagegen", description: "Generate an image", source: "builtin" },
    { name: "from-the-future", description: "Resolved from a root frizz has no name for", source: undefined },
  ])
  const request = h.processes[0]!.clientRequests.find((message) => message.method === "skills/list")!
  assert.deepEqual(request.params, { cwds: [h.dir] })
  await assert.rejects(h.bridge.listSkills("unknown-thread", "unknown-session"), /bridge-owned session/)
  await h.close()
})

test("listSkillsForCwd answers for a directory with no thread, as the new-thread box asks", async () => {
  const h = harness()
  const skills = await h.bridge.listSkillsForCwd(h.dir)
  assert.deepEqual(skills.map((skill) => skill.name), ["frizz-stack", "agent-browser", "imagegen", "from-the-future"])
  const request = h.processes[0]!.clientRequests.find((message) => message.method === "skills/list")!
  assert.deepEqual(request.params, { cwds: [h.dir] })
  // No session was started to ask it.
  assert.equal(h.processes[0]!.clientRequests.some((message) => message.method === "thread/start"), false)
  await h.close()
})

test("steerTurn injects into the active turn; interruptTurn cancels it and is a no-op when idle", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({ threadSlug: "steer-thread", sessionId: "steer-session", cwd: h.dir })
  const process = h.processes[0]!
  const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Start" })
  await waitFor(() => h.bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === turnId, "turn active")

  const steer = await h.bridge.steerTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "More" })
  assert.equal(steer.turnId, turnId)
  const steerReq = process.clientRequests.find((message) => message.method === "turn/steer")!
  assert.equal((steerReq.params as Message).expectedTurnId, turnId)

  assert.deepEqual(await h.bridge.interruptTurn(binding.threadSlug, binding.sessionId), { interrupted: true })
  await waitFor(() => h.bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "cleared after interrupt")

  assert.deepEqual(await h.bridge.interruptTurn(binding.threadSlug, binding.sessionId), { interrupted: false })
  await assert.rejects(
    h.bridge.steerTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "x" }),
    /requires an active turn/,
  )
  h.close()
})

// interruptTurn is the ONLY thing that stops an app-server Codex worker (there is no pane to kill),
// and since the app-server moved into a detached daemon a turn it fails to stop has no backstop — it
// keeps running with no frizz-side owner. So it must never report a stop that did not happen, and the
// router marks the row exited/done strictly on its word.
test("interruptTurn is honest: a turn that ended under it is 'nothing to stop', a rejection while it still runs is a failure", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({ threadSlug: "honest-interrupt", sessionId: "honest-session", cwd: h.dir })
  const process = h.processes[0]!
  const scope = [binding.threadSlug, binding.sessionId] as const

  // The turn reaches its own ending in the read→RPC window: the server rejects an interrupt for a turn
  // it no longer runs. Definitive AND corroborated by current_turn_id retiring ⇒ nothing to stop.
  process.interruptBehavior = "reject-ended"
  const ended = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "one" })
  await waitFor(() => h.bridge.binding(...scope)?.currentTurnId === ended.turnId, "first turn active")
  assert.deepEqual(await h.bridge.interruptTurn(...scope), { interrupted: false })
  assert.equal(h.bridge.binding(...scope)?.currentTurnId, null)

  // The same rejection with the turn STILL RUNNING must propagate. Degrading it to "nothing to stop"
  // is exactly how the row gets archived while the worker carries on.
  process.interruptBehavior = "reject-running"
  const running = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "two" })
  await waitFor(() => h.bridge.binding(...scope)?.currentTurnId === running.turnId, "second turn active")
  await assert.rejects(h.bridge.interruptTurn(binding.threadSlug, binding.sessionId, 200), /turn is not running/)
  assert.equal(h.bridge.binding(...scope)?.currentTurnId, running.turnId, "and the turn is left exactly as it was")

  // An ACCEPTED interrupt whose turn never ends is not a stop either. Returning here would let the
  // caller archive a row still carrying a live turn id — which a recycled runtime replays through
  // autoResumeInterruptedTurns, restarting the turn the operator just killed.
  process.interruptBehavior = "accept-no-end"
  await assert.rejects(h.bridge.interruptTurn(binding.threadSlug, binding.sessionId, 200), /has not ended/)
  assert.equal(h.bridge.binding(...scope)?.currentTurnId, running.turnId)
  h.close()
})

test("followUp starts a turn when idle and steers when a turn is live", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({ threadSlug: "fu-thread", sessionId: "fu-session", cwd: h.dir })
  const idle = await h.bridge.followUp({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "First" })
  assert.equal(idle.mode, "start")
  await waitFor(() => h.bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === idle.turnId, "active after start")
  const live = await h.bridge.followUp({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Second" })
  assert.deepEqual(live, { turnId: idle.turnId, mode: "steer", deduped: false })
  h.close()
})

test("followUp dedupes a repeated deliveryId — the second delivery never opens a second turn", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({ threadSlug: "fu-dedup", sessionId: "fu-dedup-session", cwd: h.dir })
  const process = h.processes[0]!
  const first = await h.bridge.followUp({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Once", deliveryId: "d1" })
  const startsBefore = process.clientRequests.filter((message) => message.method === "turn/start").length
  const dup = await h.bridge.followUp({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Once", deliveryId: "d1" })
  assert.deepEqual(dup, { turnId: first.turnId, mode: first.mode, deduped: true })
  assert.equal(process.clientRequests.filter((message) => message.method === "turn/start").length, startsBefore)
  h.close()
})

test("followUp starts once if the turn ends while the steer is checking execution health", async () => {
  const h = harness()
  try {
    const ref = { threadSlug: "probe-race", sessionId: "probe-session" }
    await h.bridge.startDisposableSession({ ...ref, cwd: h.dir })
    await h.bridge.startTurn({ ...ref, text: "First" })
    const proc = h.processes[0]!
    proc.beforeProbeReply = () => proc.completeActiveTurn()
    const input = { ...ref, text: "Second", deliveryId: "probe-follow-up" }
    const second = await h.bridge.followUp(input)
    assert.equal(second.mode, "start")
    assert.deepEqual(await h.bridge.followUp(input), { ...second, deduped: true })
    assert.deepEqual(proc.clientRequests.map((m) => m.method).filter((m) => String(m).startsWith("turn/")), ["turn/start", "turn/start"])
  } finally { h.close() }
})

test("followUp falls back to a fresh turn when the live steer is rejected (turn ended in the window)", async () => {
  const h = harness(CODEX_APP_SERVER_SUPPORTED_VERSION, (proc) => { proc.rejectSteerAsEnded = true })
  const binding = await h.bridge.startDisposableSession({ threadSlug: "fu-fallback", sessionId: "fu-fallback-session", cwd: h.dir })
  const process = h.processes[0]!
  const first = await h.bridge.followUp({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "First" })
  assert.equal(first.mode, "start")
  await waitFor(() => h.bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === first.turnId, "active")
  // current_turn_id is set, so followUp tries steer; the fake ends the turn + rejects, so it must
  // recover by STARTING a fresh turn rather than surfacing an error or dropping the message.
  const recovered = await h.bridge.followUp({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Second" })
  assert.equal(recovered.mode, "start")
  assert.notEqual(recovered.turnId, first.turnId)
  assert.equal(process.clientRequests.filter((message) => message.method === "turn/steer").length, 1)
  h.close()
})

// A turn cannot outlive the connection running it: the app-server process that owned it is gone, and
// `thread/resume` (excludeTurns) never resurrects one. Carrying `current_turn_id` across the rebind
// wedged the thread permanently — followUp steered a turn the new process had never heard of, then
// startTurn refused with "already has an active turn", so every later follow-up failed. Observed live
// 2026-07-22: four codex threads died with their app-server at 23:26:33Z and stayed unusable.
test("a turn never survives its connection: rebinding clears the dead turn so follow-ups still land", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({
    threadSlug: "stalled-thread",
    sessionId: "stalled-session",
    cwd: h.dir,
    ephemeral: false,
  })
  const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Work" })
  await waitFor(() => h.bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === turnId, "turn active")

  // The app-server dies mid-turn (no turn/completed ever arrives).
  h.processes[0]!.disconnect()
  await waitFor(() => h.bridge.binding(binding.threadSlug, binding.sessionId)?.state === "detached", "detached on disconnect")

  await h.bridge.resumeOwnedSession(binding.threadSlug, binding.sessionId)
  const rebound = h.bridge.binding(binding.threadSlug, binding.sessionId)!
  assert.equal(rebound.state, "active")
  assert.equal(rebound.currentTurnId, null, "the dead connection's turn must not survive the rebind")

  // The operator's next follow-up must open a fresh turn rather than steering a phantom one.
  const next = await h.bridge.followUp({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Still there?" })
  assert.equal(next.mode, "start")
  assert.notEqual(next.turnId, turnId)
  assert.equal(h.processes[1]!.clientRequests.filter((message) => message.method === "turn/steer").length, 0)
  h.close()
})

// A bridge constructed at server boot owns no connection, so no binding it INHERITS can still be
// active. Without this, a SIGKILLed frizz (close() never ran) left rows claiming `active` at the last
// epoch, and every ownership check — including the board's liveness read — took that at face value.
test("a fresh bridge inherits no active bindings: boot detaches what a SIGKILLed process abandoned", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({
    threadSlug: "killed-thread",
    sessionId: "killed-session",
    cwd: h.dir,
    ephemeral: false,
  })
  const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Work" })
  // Simulate SIGKILL: the process vanishes without close()/handleDisconnect ever running.
  const abandoned = h.db.prepare("SELECT state, current_turn_id FROM codex_app_server_session WHERE project_id = 'project-1' AND thread_slug = ?")
    .get(binding.threadSlug) as { state: string; current_turn_id: string | null }
  assert.equal(abandoned.state, "active")
  assert.equal(abandoned.current_turn_id, turnId)

  const restarted = h.newBridge()
  const inherited = restarted.binding(binding.threadSlug, binding.sessionId)!
  assert.equal(inherited.state, "detached")
  assert.equal(inherited.currentTurnId, turnId, "detach preserves the turn id; the rebind retires it")

  await restarted.resumeOwnedSession(binding.threadSlug, binding.sessionId)
  assert.equal(restarted.binding(binding.threadSlug, binding.sessionId)?.currentTurnId, null)
  h.close()
})

// The resume a Frizz RESTART issues: the fresh bridge's warmUp() reconciles every row that was mid-turn
// when its app-server died. That `thread/resume` carried no per-thread frizz mount until 2026-09-18, so
// a codex worker that was working through a restart came back onto the new app-server with no
// `mcp__frizz__*` at all and could neither ask nor sign off (hypergres/this-is-a-fresh-project-i: "The
// restart removed Frizz's question-registration tool"). The argv mount is no fallback on that path —
// see codexThreadMcpConfig — so the mount has to ride this resume exactly as it rides the lazy one.
test("a mid-turn thread reconciled onto a FRESH app-server carries the per-thread frizz mount on its thread/resume", async () => {
  const h = harness(undefined, undefined, undefined, undefined, undefined, undefined, {
    scriptPath: "/plugin/bin/frizz-mcp.mjs", stateDir: "/state/project-1", projectId: "project-1",
  })
  const binding = await h.bridge.startDisposableSession({ threadSlug: "mid-turn", sessionId: "mid-turn-session", cwd: h.dir, ephemeral: false })
  const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Work" })
  await waitFor(() => h.bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === turnId, "turn active")

  // A SIGKILLed frizz: close() never ran, the row still says active with a turn — the boot reconcile
  // is the only thing that will ever resume it.
  const restarted = h.newBridge()
  await restarted.warmUp()
  const resume = h.processes[1]!.clientRequests.find((message) => message.method === "thread/resume")!
  const config = (resume.params as Message).config as { mcp_servers: Record<string, { env: Record<string, string>; cwd: string; default_tools_approval_mode: string }> }
  const frizz = config.mcp_servers[FRIZZ_MCP.name]!
  assert.equal(frizz.env.FRIZZ_THREAD_SLUG, "mid-turn", "the resumed thread must know who it is")
  assert.equal(frizz.default_tools_approval_mode, "approve")
  assert.equal(frizz.cwd, "/state/project-1")
  assert.equal((resume.params as Message).cwd, undefined, "a recorded cwd that still exists is left alone")
  // ...and the recovery nudge went out on the mounted thread, as before.
  assert.ok(h.processes[1]!.clientRequests.some((message) => message.method === "turn/start"), "the interrupted turn is auto-resumed")
  h.close()
})

// A project directory rename (3baa6371) leaves every existing codex thread recorded at a path that no
// longer exists, and codex then spawns NO stdio MCP child for the thread at all (measured 2026-09-18,
// `_live_codex_resume_mcp.mts` with STALE_CWD=1: no child, the model answers NOTOOL). `thread/resume`
// takes a `cwd` override, so a resume whose recorded cwd is gone follows the project to where it is now.
test("a resume whose recorded cwd no longer exists retargets the thread at the project's current directory", async () => {
  const h = harness()
  const renamedAway = join(h.dir, "old-name")
  mkdirSync(renamedAway)
  const binding = await h.bridge.startDisposableSession({ threadSlug: "moved", sessionId: "moved-session", cwd: renamedAway, ephemeral: false })
  h.processes[0]!.disconnect()
  await waitFor(() => h.bridge.binding(binding.threadSlug, binding.sessionId)?.state === "detached", "detached on disconnect")
  rmSync(renamedAway, { recursive: true }) // the directory was renamed under the thread

  await h.bridge.resumeOwnedSession(binding.threadSlug, binding.sessionId)
  const resume = h.processes[1]!.clientRequests.find((message) => message.method === "thread/resume")!
  assert.equal((resume.params as Message).cwd, h.dir, "the thread follows the project to its current path")
  assert.equal(h.bridge.binding(binding.threadSlug, binding.sessionId)?.cwd, h.dir, "and the binding records where it now lives")

  // A cwd that is still there is never second-guessed — an adopted rollout may live anywhere.
  const stay = await h.bridge.startDisposableSession({ threadSlug: "stay", sessionId: "stay-session", cwd: h.dir, ephemeral: false })
  h.processes[1]!.disconnect()
  await waitFor(() => h.bridge.binding(stay.threadSlug, stay.sessionId)?.state === "detached", "detached again")
  await h.bridge.resumeOwnedSession(stay.threadSlug, stay.sessionId)
  const untouched = h.processes[2]!.clientRequests.find((message) => message.method === "thread/resume")!
  assert.equal((untouched.params as Message).cwd, undefined)
  h.close()
})

// A Frizz rename leaves a link at the old path while Claude workers from before it still run
// (project-relocation.ts), so a thread recorded there still "exists" — until the link comes down, when
// it would lose its shell mid-turn. A resume through that link moves the thread to the real folder.
test("a resume whose recorded cwd is only a link to the project follows it to the real folder", async () => {
  const h = harness()
  const link = `${h.dir}-old-name`
  symlinkSync(h.dir, link)
  try {
    const binding = await h.bridge.startDisposableSession({ threadSlug: "linked", sessionId: "linked-session", cwd: link, ephemeral: false })
    h.processes[0]!.disconnect()
    await waitFor(() => h.bridge.binding(binding.threadSlug, binding.sessionId)?.state === "detached", "detached on disconnect")
    await h.bridge.resumeOwnedSession(binding.threadSlug, binding.sessionId)
    const resume = h.processes[1]!.clientRequests.find((message) => message.method === "thread/resume")!
    assert.equal((resume.params as Message).cwd, h.dir)
    assert.equal(h.bridge.binding(binding.threadSlug, binding.sessionId)?.cwd, h.dir)
  } finally {
    rmSync(link, { force: true })
    h.close()
  }
})

test("startDisposableSession forwards worker-contract/title/config instruction surfaces to thread/start", async () => {
  const h = harness()
  await h.bridge.startDisposableSession({
    threadSlug: "cfg-thread", sessionId: "cfg-session", cwd: h.dir,
    baseInstructions: "WORKER CONTRACT BODY", developerInstructions: "TITLE PROTOCOL",
    config: { model_reasoning_summary: "detailed" },
  })
  const start = h.processes[0]!.clientRequests.find((message) => message.method === "thread/start")!
  const params = start.params as Message
  assert.equal(params.baseInstructions, "WORKER CONTRACT BODY")
  assert.equal(params.developerInstructions, "TITLE PROTOCOL")
  assert.deepEqual(params.config, { model_reasoning_summary: "detailed" })
  h.close()
})

test("the Codex context window from Settings rides thread/start AND a cold thread/resume, read live", async () => {
  // Settings is a mutable seam here because the bridge outlives many settings writes: the value must
  // be the one at the moment of the wire call, not the one at construction.
  const settings: { codexContextWindow?: number } = { codexContextWindow: 600_000 }
  const h = harness(CODEX_APP_SERVER_SUPPORTED_VERSION, undefined, undefined, undefined, undefined, () => settings)
  const binding = await h.bridge.startDisposableSession({
    threadSlug: "window-thread", sessionId: "window-session", cwd: h.dir, ephemeral: false,
    config: { model_reasoning_summary: "detailed" },
  })
  const start = h.processes[0]!.clientRequests.find((message) => message.method === "thread/start")!
  const startConfig = (start.params as Message).config as Record<string, unknown>
  assert.equal(startConfig.model_context_window, 600_000)
  // The caller's own keys are still there beside it — this is a default merged in, not a replacement.
  assert.equal(startConfig.model_reasoning_summary, "detailed")

  // The operator raises the window while the thread is detached; the resume by a FRESH app-server (the
  // one after a daemon death or a Frizz restart) is exactly when a thread would otherwise keep the old
  // window for the rest of its life.
  settings.codexContextWindow = 1_000_000
  const restarted = h.newBridge()
  await restarted.resumeOwnedSession(binding.threadSlug, binding.sessionId)
  const resume = h.processes[1]!.clientRequests.find((message) => message.method === "thread/resume")!
  const resumeConfig = (resume.params as Message).config as Record<string, unknown>
  assert.equal(resumeConfig.model_context_window, 1_000_000)

  // Unset ⇒ no override at all, so a thread gets codex's own window exactly as before the setting.
  delete settings.codexContextWindow
  await restarted.startDisposableSession({ threadSlug: "stock-thread", sessionId: "stock-session", cwd: h.dir })
  const stock = h.processes[1]!.clientRequests.find((message) => message.method === "thread/start")!
  assert.equal((stock.params as Message).config, undefined)
  h.close()
})

test("unsupported structured command decisions fail closed instead of silently broadening approval", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({ threadSlug: "structured-decision", sessionId: "structured-session", cwd: h.dir })
  const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Ask for approval" })
  const process = h.processes[0]!
  process.request("structured-request", "item/commandExecution/requestApproval", commandParams(binding.codexThreadId, turnId, {
    availableDecisions: [
      "accept",
      { acceptWithExecpolicyAmendment: { execpolicy_amendment: [{ program: "git" }] } },
      "decline",
    ],
  }))
  await waitFor(() => process.clientResponses.some((message) => message.id === "structured-request" && "error" in message), "structured decision rejection")
  assert.equal(h.interactions.listPending({
    projectId: "project-1",
    threadSlug: binding.threadSlug,
    sessionId: binding.sessionId,
  }).length, 0)
  h.close()
})

test("missing command decisions fail closed instead of inventing a legacy approval menu", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({ threadSlug: "missing-decisions", sessionId: "missing-decisions-session", cwd: h.dir })
  const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Ask for approval" })
  const process = h.processes[0]!
  for (const [requestId, availableDecisions] of [["omitted-decisions", undefined], ["null-decisions", null]] as const) {
    process.request(requestId, "item/commandExecution/requestApproval", commandParams(binding.codexThreadId, turnId, {
      availableDecisions,
      itemId: `${requestId}-item`,
    }))
  }
  await waitFor(
    () => process.clientResponses.filter((message) => "error" in message).length === 2,
    "missing decision rejection",
  )
  assert.equal(h.interactions.listPending({
    projectId: "project-1",
    threadSlug: binding.threadSlug,
    sessionId: binding.sessionId,
  }).length, 0)
  h.close()
})

test("generated MCP titled multi-select shapes map exactly and enforce item bounds", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({ threadSlug: "mcp-anyof", sessionId: "mcp-anyof-session", cwd: h.dir })
  const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Map MCP schema" })
  h.processes[0]!.request("mcp-anyof-request", "mcpServer/elicitation/request", {
    threadId: binding.codexThreadId,
    turnId,
    serverName: "tickets",
    mode: "form",
    _meta: null,
    message: "Choose labels",
    requestedSchema: {
      type: "object",
      properties: {
        labels: {
          type: "array",
          title: "Labels",
          minItems: 1,
          maxItems: 2,
          items: { anyOf: [{ const: "bug", title: "Bug" }, { const: "urgent", title: "Urgent" }] },
          default: ["bug"],
        },
      },
      required: ["labels"],
    },
  })
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  await waitFor(() => h.interactions.listPending(scope).length === 1, "MCP titled multi-select")
  const record = h.interactions.listPending(scope)[0]!
  assert.equal(record.payload.kind, "mcp-elicitation-form")
  if (record.payload.kind !== "mcp-elicitation-form") assert.fail("unexpected interaction kind")
  assert.deepEqual(record.payload.fields, [{
    id: "labels",
    label: "Labels",
    required: true,
    secret: false,
    input: "multi-select",
    options: [{ value: "bug", label: "Bug" }, { value: "urgent", label: "Urgent" }],
    minItems: 1,
    maxItems: 2,
    default: ["bug"],
  }])
  h.close()
})

test("JSONL parsing preserves partial records and closes on malformed or flooded input", async () => {
  const partial = harness()
  await partial.bridge.startDisposableSession({ threadSlug: "partial-jsonl", sessionId: "partial-jsonl-session", cwd: partial.dir })
  const partialProcess = partial.processes[0]!
  partialProcess.sendRaw('{"method":"unknown/notification","params":')
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(partialProcess.killed, false)
  partialProcess.sendRaw('{} }\n')
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(partialProcess.killed, false)
  partialProcess.sendRaw("not-json\n")
  await waitFor(() => partialProcess.killed, "malformed JSONL disconnect")
  partial.close()

  const flooded = harness()
  await flooded.bridge.startDisposableSession({ threadSlug: "flood-jsonl", sessionId: "flood-jsonl-session", cwd: flooded.dir })
  const floodProcess = flooded.processes[0]!
  floodProcess.sendBatch(Array.from({ length: 257 }, (_, index) => ({
    method: "unknown/notification",
    params: { index },
  })))
  await waitFor(() => floodProcess.killed, "bounded inbound queue disconnect")
  flooded.close()

  const versioned = harness()
  await versioned.bridge.startDisposableSession({ threadSlug: "versioned-jsonl", sessionId: "versioned-jsonl-session", cwd: versioned.dir })
  const versionedProcess = versioned.processes[0]!
  versionedProcess.send({ jsonrpc: "2.0", method: "unknown/notification", params: {} })
  await waitFor(() => versionedProcess.killed, "versioned envelope disconnect")
  versioned.close()
})

for (const scenario of ["large item", "delta burst", "coalesced records"] as const) test(`${scenario} does not detach a live turn`, async () => {
  const h = harness()
  try {
    const binding = await h.bridge.startDisposableSession({ threadSlug: "large-items", sessionId: "large-items-session", cwd: h.dir })
    const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "work" })
    const process = h.processes[0]!
    if (scenario !== "large item") {
      process.sendBatch(Array.from({ length: 1000 }, () => ({
        method: "item/commandExecution/outputDelta", params: { delta: "x".repeat(scenario === "delta burst" ? 64 : 1024) },
      })))
    }
    // MCP output, image payloads and completed tool items can legitimately exceed 256 KiB.
    const line = JSON.stringify({ method: "item/completed", params: {
      threadId: binding.codexThreadId, turnId,
      item: { type: "mcpToolCall", id: "large-result", result: { content: [{ type: "text", text: "é".repeat(300_000) }] } },
    } }) + "\n"
    const bytes = Buffer.from(line)
    if (scenario === "large item") {
      process.sendRaw(bytes.subarray(0, 300_001))
      process.sendRaw(bytes.subarray(300_001))
    }
    process.completeActiveTurn()
    await waitFor(() => h.bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "completion after large tool output")
    assert.equal(process.killed, false)
    assert.equal(h.bridge.binding(binding.threadSlug, binding.sessionId)?.state, "active")
  } finally { h.close() }
})

test("inbound line bounds reject complete and unfinished oversized records with payload-free diagnostics", async () => {
  for (const complete of [false, true]) {
    const h = harness()
    try {
      await h.bridge.startDisposableSession({ threadSlug: "oversized", sessionId: "oversized-session", cwd: h.dir })
      const process = h.processes[0]!
      const line = JSON.stringify({ method: "item/completed", params: { secret: "provider-secret", text: "x".repeat(8 * 1024 * 1024) } })
      process.sendRaw(line + (complete ? "\n" : ""))
      await waitFor(() => process.killed, "oversized record disconnect")
      assert.ok(h.diagnostics.some(event => (event as Message).event === "protocol-failure"))
      assert.ok(!JSON.stringify(h.diagnostics).includes("provider-secret"))
    } finally { h.close() }
  }
})

test("opted-out method names never bypass request or envelope validation", async () => {
  const h = harness()
  try {
    await h.bridge.startDisposableSession({ threadSlug: "notification-only", sessionId: "notification-only-session", cwd: h.dir })
    const process = h.processes[0]!
    process.request("not-a-notification", "turn/diff/updated", {})
    await waitFor(() => process.clientResponses.some(r => r.id === "not-a-notification"), "unsupported request rejected")
    assert.equal((process.clientResponses.find(r => r.id === "not-a-notification")!.error as Message).code, -32601)
    process.send({ jsonrpc: "2.0", method: "turn/diff/updated", params: {} })
    await waitFor(() => process.killed, "invalid opted-out envelope rejected")
  } finally { h.close() }
})

test("stderr diagnostics are byte-only and never retain provider or token text", async () => {
  const h = harness()
  await h.bridge.startDisposableSession({ threadSlug: "stderr-safe", sessionId: "stderr-safe-session", cwd: h.dir })
  const secret = "stderr-secret-token-that-must-not-escape"
  h.processes[0]!.stderr.write(secret)
  h.processes[0]!.stderr.write("x".repeat(20_000))
  await new Promise<void>((resolve) => setImmediate(resolve))
  const serialized = JSON.stringify(h.diagnostics)
  assert.equal(serialized.includes(secret), false)
  assert.ok(h.diagnostics.some((event) => (event as Message).event === "stderr" && (event as Message).truncated === true))
  h.close()
})

test("request acknowledgements cannot cross bridge-owned session boundaries", async () => {
  const h = harness()
  const left = await h.bridge.startDisposableSession({ threadSlug: "left-thread", sessionId: "left-session", cwd: h.dir })
  const right = await h.bridge.startDisposableSession({ threadSlug: "right-thread", sessionId: "right-session", cwd: h.dir })
  await h.bridge.startTurn({ threadSlug: left.threadSlug, sessionId: left.sessionId, text: "Left" })
  const { turnId } = await h.bridge.startTurn({ threadSlug: right.threadSlug, sessionId: right.sessionId, text: "Right" })
  const process = h.processes[0]!
  process.request("right-approval", "item/commandExecution/requestApproval", commandParams(right.codexThreadId, turnId))
  const scope = { projectId: "project-1", threadSlug: right.threadSlug, sessionId: right.sessionId }
  await waitFor(() => h.interactions.listPending(scope).length === 1)
  const pending = h.interactions.listPending(scope)[0]!
  await h.bridge.resolveInteraction(scope, {
    slug: right.threadSlug,
    sessionId: right.sessionId,
    interactionId: pending.id,
    sessionEpoch: pending.owner.sessionEpoch,
    capabilityRevision: pending.owner.capabilityRevision,
    expectedRecordRevision: 0,
    responseId: "right-response",
    decisionId: "accept",
  })
  await waitFor(() => process.clientResponses.some((message) => message.id === "right-approval"))
  process.notify("serverRequest/resolved", { threadId: left.codexThreadId, requestId: "right-approval" })
  await new Promise<void>((resolve) => setTimeout(resolve, 5))
  assert.equal(h.interactions.get(scope, pending.id)?.lifecycle, "pending")
  process.notify("serverRequest/resolved", { threadId: right.codexThreadId, requestId: "right-approval" })
  await waitFor(() => h.interactions.get(scope, pending.id)?.lifecycle === "resolved")
  h.close()
})

test("restart never blindly replays a sent response, and retires the card whose turn died with the connection", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({
    threadSlug: "persisted-thread",
    sessionId: "frizz-session-persisted",
    cwd: h.dir,
    ephemeral: false,
  })
  const { turnId } = await h.bridge.startTurn({
    threadSlug: binding.threadSlug,
    sessionId: binding.sessionId,
    text: "Run the tests",
  })
  const first = h.processes[0]!
  const params = commandParams(binding.codexThreadId, turnId)
  first.request("approval-old", "item/commandExecution/requestApproval", params)
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  await waitFor(() => h.interactions.listPending(scope).length === 1)
  const pending = h.interactions.listPending(scope)[0]!
  await h.bridge.resolveInteraction(scope, {
    slug: binding.threadSlug,
    sessionId: binding.sessionId,
    interactionId: pending.id,
    sessionEpoch: pending.owner.sessionEpoch,
    capabilityRevision: pending.owner.capabilityRevision,
    expectedRecordRevision: 0,
    responseId: "human-response-restart",
    decisionId: "accept",
  })
  await waitFor(() => first.clientResponses.some((message) => message.id === "approval-old"))
  first.disconnect()
  h.bridge.close()
  const restarted = h.newBridge()

  await restarted.resumeOwnedSession(binding.threadSlug, binding.sessionId)
  assert.equal(h.processes.length, 2)
  const second = h.processes[1]!
  assert.ok(second.clientRequests.some((message) => message.method === "thread/resume"))
  assert.equal(second.clientResponses.length, 0, "SENT/unknown response is not replayed during reconnect reconciliation")
  // The decided response went to a connection that is now dead, and no acknowledgement can ever
  // arrive: the turn it belonged to died with that connection (measured against the real app-server in
  // scripts/verify-codex-turn-survives-connection.mjs), and the provider can only re-ask inside a NEW
  // turn — a different logical request by construction, so nothing will ever rebind this one. Retiring
  // it at the rebind is what keeps the thread from dangling on an unanswerable card forever.
  assert.equal(h.interactions.get(scope, pending.id)?.lifecycle, "cancelled")
  assert.equal(h.interactions.get(scope, pending.id)?.cancellationReason, "turn-ended")
  first.request("stale-old-connection", "item/commandExecution/requestApproval", {
    ...params,
    itemId: "item-from-stale-connection",
  })
  await new Promise<void>((resolve) => setTimeout(resolve, 5))
  assert.equal(h.interactions.listPending(scope).length, 0, "messages from the disconnected epoch are ignored")

  // A fresh turn on the live connection asks again and is journaled as its own card — the retired one
  // is never resurrected, and the human is asked once, on the turn that is actually running.
  const { turnId: restartTurnId } = await restarted.startTurn({
    threadSlug: binding.threadSlug,
    sessionId: binding.sessionId,
    text: "Continue",
  })
  assert.notEqual(restartTurnId, turnId)
  second.request("approval-new", "item/commandExecution/requestApproval", {
    ...params,
    turnId: restartTurnId,
    startedAtMs: (params.startedAtMs as number) + 5_000,
  })
  await waitFor(() => h.interactions.listPending(scope).length === 1, "fresh-turn approval card")
  const reasked = h.interactions.listPending(scope)[0]!
  assert.notEqual(reasked.id, pending.id)
  assert.equal(second.clientResponses.length, 0, "a retired decision is never auto-answered on the new turn")
  h.close()
})

test("typed request adapters cover file, permissions, standard MCP form/URL, and experimental user input", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({
    threadSlug: "typed-thread",
    sessionId: "typed-session",
    cwd: h.dir,
  })
  const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Exercise adapters" })
  const process = h.processes[0]!
  process.notify("item/started", {
    threadId: binding.codexThreadId,
    turnId,
    startedAtMs: Date.now(),
    item: {
      type: "fileChange",
      id: "item-file",
      status: "inProgress",
      changes: [{
        path: join(h.dir, "generated.txt"),
        kind: { type: "add" },
        diff: "+generated output\n",
      }],
    },
  })
  process.request("file-1", "item/fileChange/requestApproval", {
    threadId: binding.codexThreadId,
    turnId,
    itemId: "item-file",
    startedAtMs: Date.now(),
    reason: "Write generated output",
    grantRoot: h.dir,
  })
  process.request("permissions-1", "item/permissions/requestApproval", {
    threadId: binding.codexThreadId,
    turnId,
    itemId: "item-permissions",
    environmentId: null,
    startedAtMs: Date.now(),
    cwd: h.dir,
    reason: "Reach the package registry",
    permissions: { network: { enabled: true }, fileSystem: null },
  })
  process.request("mcp-form-1", "mcpServer/elicitation/request", {
    threadId: binding.codexThreadId,
    turnId,
    serverName: "github",
    mode: "form",
    _meta: null,
    message: "Choose a repository",
    requestedSchema: {
      type: "object",
      properties: { repo: { type: "string", title: "Repository", minLength: 1 } },
      required: ["repo"],
    },
  })
  process.request("mcp-url-1", "mcpServer/elicitation/request", {
    threadId: binding.codexThreadId,
    turnId,
    serverName: "github",
    mode: "url",
    _meta: null,
    message: "Authorize access",
    url: "https://example.test/authorize?state=opaque",
    elicitationId: "elicit-url-1",
  })
  process.request("question-1", "item/tool/requestUserInput", {
    threadId: binding.codexThreadId,
    turnId,
    itemId: "item-question",
    autoResolutionMs: 60_000,
    isBlocking: true,
    questions: [{
      id: "choice",
      header: "Choice",
      question: "Which option?",
      isOther: false,
      isSecret: false,
      options: [{ label: "A", description: "Option A" }, { label: "B", description: "Option B" }],
    }],
  })
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  await waitFor(() => h.interactions.listPending(scope).length === 5, "all typed interactions")
  assert.deepEqual(
    h.interactions.listPending(scope).map((record) => record.payload.kind).sort(),
    ["agent-question", "file-approval", "mcp-elicitation-form", "mcp-elicitation-url", "permission-approval"].sort(),
  )
  const pendingByKind = new Map(h.interactions.listPending(scope).map((record) => [record.payload.kind, record]))
  const choices = [
    ["file-approval", "file-response", "acceptForSession", undefined],
    ["permission-approval", "permission-response", "grant-session", undefined],
    ["mcp-elicitation-form", "mcp-form-response", "accept", { repo: "openai/codex" }],
    ["mcp-elicitation-url", "mcp-url-response", "decline", undefined],
    ["agent-question", "question-response", "answer", { choice: "A" }],
  ] as const
  for (const [kind, responseId, decisionId, values] of choices) {
    const record = pendingByKind.get(kind)!
    await h.bridge.resolveInteraction(scope, {
      slug: binding.threadSlug,
      sessionId: binding.sessionId,
      interactionId: record.id,
      sessionEpoch: record.owner.sessionEpoch,
      capabilityRevision: record.owner.capabilityRevision,
      expectedRecordRevision: record.recordRevision,
      responseId,
      decisionId,
      ...(values === undefined ? {} : { values }),
    })
  }
  await waitFor(() => process.clientResponses.length === 5, "all typed provider responses")
  assert.deepEqual(process.clientResponses, [
    { id: "file-1", result: { decision: "acceptForSession" } },
    { id: "permissions-1", result: { permissions: { network: { enabled: true } }, scope: "session" } },
    { id: "mcp-form-1", result: { action: "accept", content: { repo: "openai/codex" }, _meta: null } },
    { id: "mcp-url-1", result: { action: "decline", content: null, _meta: null } },
    { id: "question-1", result: { answers: { choice: { answers: ["A"] } } } },
  ])
  h.close()
})

test("exact 0.144.1 permissions and user-input choices never advertise fabricated cancellation responses", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({
    threadSlug: "response-contract-thread",
    sessionId: "response-contract-session",
    cwd: h.dir,
  })
  const { turnId } = await h.bridge.startTurn({
    threadSlug: binding.threadSlug,
    sessionId: binding.sessionId,
    text: "Exercise exact response contracts",
  })
  const process = h.processes[0]!
  process.request("permission-contract", "item/permissions/requestApproval", {
    threadId: binding.codexThreadId,
    turnId,
    itemId: "permission-contract-item",
    environmentId: null,
    startedAtMs: Date.now(),
    cwd: h.dir,
    reason: "Need network",
    permissions: { network: { enabled: true }, fileSystem: null },
  })
  process.request("question-contract", "item/tool/requestUserInput", {
    threadId: binding.codexThreadId,
    turnId,
    itemId: "question-contract-item",
    autoResolutionMs: null,
    isBlocking: true,
    questions: [{
      id: "choice",
      header: "Choice",
      question: "Which option?",
      isOther: false,
      isSecret: false,
      options: [{ label: "A", description: "Option A" }],
    }],
  })
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  await waitFor(() => h.interactions.listPending(scope).length === 2, "exact response interactions")
  const byKind = new Map(h.interactions.listPending(scope).map((record) => [record.payload.kind, record]))
  const permission = byKind.get("permission-approval")!
  const question = byKind.get("agent-question")!
  assert.deepEqual(permission.allowedDecisions.map(({ id, semantic }) => ({ id, semantic })), [
    { id: "grant-turn", semantic: "approve" },
    { id: "grant-session", semantic: "approve" },
    { id: "deny", semantic: "deny" },
  ])
  assert.deepEqual(question.allowedDecisions.map(({ id, semantic }) => ({ id, semantic })), [
    { id: "answer", semantic: "answer" },
  ])
  for (const [record, decisionId] of [[permission, "cancel"], [question, "decline"], [question, "cancel"]] as const) {
    await assert.rejects(
      h.bridge.resolveInteraction(scope, {
        slug: scope.threadSlug,
        sessionId: scope.sessionId,
        interactionId: record.id,
        sessionEpoch: record.owner.sessionEpoch,
        capabilityRevision: record.owner.capabilityRevision,
        expectedRecordRevision: record.recordRevision,
        responseId: `unsupported-${decisionId}`,
        decisionId,
      }),
      (error: unknown) => error instanceof InteractionStoreError && error.code === "invalid-decision",
    )
  }
  await h.bridge.resolveInteraction(scope, {
    slug: scope.threadSlug,
    sessionId: scope.sessionId,
    interactionId: permission.id,
    sessionEpoch: permission.owner.sessionEpoch,
    capabilityRevision: permission.owner.capabilityRevision,
    expectedRecordRevision: permission.recordRevision,
    responseId: "deny-permissions",
    decisionId: "deny",
  })
  await h.bridge.resolveInteraction(scope, {
    slug: scope.threadSlug,
    sessionId: scope.sessionId,
    interactionId: question.id,
    sessionEpoch: question.owner.sessionEpoch,
    capabilityRevision: question.owner.capabilityRevision,
    expectedRecordRevision: question.recordRevision,
    responseId: "answer-question",
    decisionId: "answer",
    values: { choice: "A" },
  })
  await waitFor(() => process.clientResponses.length === 2, "exact response payloads")
  assert.deepEqual(process.clientResponses, [
    { id: "permission-contract", result: { permissions: {}, scope: "turn" } },
    { id: "question-contract", result: { answers: { choice: { answers: ["A"] } } } },
  ])
  h.close()
})

test("secret user-input capability is unavailable instead of rendering an unusable durable action", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({ threadSlug: "secret-thread", sessionId: "secret-session", cwd: h.dir })
  const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Ask safely" })
  const process = h.processes[0]!
  process.request("secret-question", "item/tool/requestUserInput", {
    threadId: binding.codexThreadId,
    turnId,
    itemId: "item-secret",
    autoResolutionMs: null,
    isBlocking: true,
    questions: [{ id: "token", header: "Token", question: "Enter token", isOther: false, isSecret: true, options: null }],
  })
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  await waitFor(
    () => process.clientResponses.some((message) => message.id === "secret-question" && "error" in message),
    "secret capability rejection",
  )
  assert.equal(h.interactions.listPending(scope).length, 0)
  assert.ok(h.diagnostics.some((event) => (
    (event as Message).event === "request-rejected" &&
    (event as Message).method === "item/tool/requestUserInput"
  )))
  h.close()
})

test("an OLDER Codex fails negotiation before any thread is created", async () => {
  // The floor. An older binary may genuinely lack params frizz sends, and that is the direction where
  // proceeding produces silent misbehaviour rather than a loud failure.
  const h = harness("0.143.0")
  await assert.rejects(
    h.bridge.startDisposableSession({ threadSlug: "bad-version", sessionId: "bad-version-session", cwd: h.dir }),
    /older than the audited protocol/,
  )
  assert.equal(h.processes[0]!.clientRequests.some((message) => message.method === "thread/start"), false)
  assert.deepEqual(h.diagnostics, [{
    event: "version-rejected",
    expected: CODEX_APP_SERVER_SUPPORTED_VERSION,
    received: "0.143.0",
  }])
  h.close()
})

/** One minor above the audited pin — always "newer", whatever the pin is re-audited to. */
function aheadOfPin(): string {
  const [major, minor] = CODEX_APP_SERVER_SUPPORTED_VERSION.split(".").map(Number)
  return `${major}.${minor + 1}.0`
}

test("a NEWER Codex RUNS, and records that it is ahead of the audit", async () => {
  // This case used to be a hard refusal, and that made one `npm i -g @openai/codex` a total,
  // permanent Codex outage: no fallback transport, every operation gated behind ensureConnected, recovery
  // only by editing a source constant and rebuilding frizz. codex ships a stable roughly every two
  // days, so the pin is behind a published stable almost immediately after every re-audit.
  // Derived from the pin rather than written as a literal: a re-pin used to silently turn this test's
  // hardcoded "newer" version into an OLDER one, testing the refusal path under the ahead path's name.
  const ahead = aheadOfPin()
  const h = harness(ahead)
  const session = await h.bridge.startDisposableSession({ threadSlug: "newer", sessionId: "newer-session", cwd: h.dir })
  assert.ok(session, "a newer app-server is usable")
  assert.equal(h.processes[0]!.clientRequests.some((message) => message.method === "thread/start"), true)
  assert.ok(
    h.diagnostics.some((d) => (d as { event?: string; received?: string }).event === "version-ahead" && (d as { received?: string }).received === ahead),
    `diagnostics were ${JSON.stringify(h.diagnostics)}`,
  )
  h.close()
})

test("closing during initialize keeps SQLite alive until negotiation unwinds", async () => {
  let bridge: CodexAppServerBridge
  const h = harness(CODEX_APP_SERVER_SUPPORTED_VERSION, (process) => {
    process.afterInitializeResponse = () => queueMicrotask(() => bridge.close())
  })
  bridge = h.bridge
  await assert.rejects(
    bridge.startDisposableSession({ threadSlug: "closing-thread", sessionId: "closing-session", cwd: h.dir }),
    /closed during negotiation|connection is closed|connection closed/,
  )
  assert.equal(h.processes[0]?.killed, true)
  h.close()
})

test("shutdown re-detaches a binding written by an operation already past its RPC await", async () => {
  let bridge: CodexAppServerBridge
  const h = harness(CODEX_APP_SERVER_SUPPORTED_VERSION, (process) => {
    process.afterThreadStartResponse = () => queueMicrotask(() => bridge.close())
  })
  bridge = h.bridge

  await bridge.startDisposableSession({
    threadSlug: "closing-after-response",
    sessionId: "closing-after-response-session",
    cwd: h.dir,
  })
  await bridge.shutdown()
  const row = h.db.prepare<[], { state: string }>(`
    SELECT state FROM codex_app_server_session
    WHERE project_id = 'project-1' AND thread_slug = 'closing-after-response'
  `).get()
  assert.equal(row?.state, "detached", "no operation can leave live native authority after shutdown")
  h.close()
})

test("registry replacement releases only its exact native binding, process requests, and delivery authority", async () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-codex-lifecycle-"))
  const storage = createStorage(join(dir, "ui.db"), "project-1")
  const processes: FakeAppServerProcess[] = []
  const bridge = new CodexAppServerBridge({
    projectId: "project-1",
    projectDir: dir,
    db: storage.db,
    interactions: storage.interactions,
    spawn: () => {
      const process = new FakeAppServerProcess()
      processes.push(process)
      return process
    },
    requestTimeoutMs: 1_000,
  })
  storage.subscribeSessionLifecycle((event) => {
    bridge.releaseSession(
      event.previous.slug,
      event.previous.session_id,
      event.type === "replaced" ? "session-replaced" : "session-deleted",
    )
  })
  storage.upsertSession(sessionRow("native-thread", "native-session", "codex-app-server"))
  storage.upsertSession(sessionRow("tui-thread", "tui-session", "codex"))
  const binding = await bridge.startDisposableSession({
    threadSlug: "native-thread",
    sessionId: "native-session",
    cwd: dir,
  })
  const { turnId } = await bridge.startTurn({
    threadSlug: binding.threadSlug,
    sessionId: binding.sessionId,
    text: "Wait for approval",
  })
  const process = processes[0]!
  process.request("lifecycle-approval", "item/commandExecution/requestApproval", commandParams(binding.codexThreadId, turnId))
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  await waitFor(() => storage.interactions.listPending(scope).length === 1, "lifecycle interaction")
  const pending = storage.interactions.listPending(scope)[0]!

  // A normal Codex TUI registry replacement has no app-server binding and must not touch the child.
  storage.upsertSession(sessionRow("tui-thread", "tui-session-replacement", "codex"))
  assert.equal(process.killed, false)
  assert.equal(bridge.binding(binding.threadSlug, binding.sessionId)?.state, "active")

  storage.upsertSession(sessionRow("native-thread", "native-session-replacement", "codex-app-server"))
  await waitFor(() => process.killed, "native child termination")
  assert.equal(bridge.binding(binding.threadSlug, binding.sessionId), undefined)
  assert.equal(bridge.ownsInteraction(scope, pending.id), false)
  assert.equal(storage.interactions.get(scope, pending.id)?.lifecycle, "cancelled")
  assert.equal(storage.interactions.get(scope, pending.id)?.cancellationReason, "session-replaced")
  assert.equal(storage.interactions.providerDelivery(scope, pending.id)?.state, "cancelled")

  storage.upsertSession(sessionRow("delete-thread", "delete-session", "codex-app-server"))
  const deleteBinding = await bridge.startDisposableSession({
    threadSlug: "delete-thread",
    sessionId: "delete-session",
    cwd: dir,
  })
  const deleteTurn = await bridge.startTurn({
    threadSlug: deleteBinding.threadSlug,
    sessionId: deleteBinding.sessionId,
    text: "Wait for deletion",
  })
  const deleteProcess = processes[1]!
  deleteProcess.request(
    "delete-approval",
    "item/commandExecution/requestApproval",
    commandParams(deleteBinding.codexThreadId, deleteTurn.turnId),
  )
  const deleteScope = {
    projectId: "project-1",
    threadSlug: deleteBinding.threadSlug,
    sessionId: deleteBinding.sessionId,
  }
  await waitFor(() => storage.interactions.listPending(deleteScope).length === 1, "delete interaction")
  const deletePending = storage.interactions.listPending(deleteScope)[0]!
  storage.forgetSession(deleteBinding.threadSlug)
  await waitFor(() => deleteProcess.killed, "deleted native child termination")
  assert.equal(bridge.binding(deleteBinding.threadSlug, deleteBinding.sessionId), undefined)
  assert.equal(storage.interactions.get(deleteScope, deletePending.id)?.cancellationReason, "session-deleted")
  assert.equal(storage.interactions.providerDelivery(deleteScope, deletePending.id)?.state, "cancelled")
  bridge.close()
  storage.close()
})

test("bridge close detaches persisted bindings and makes pending delivery rows non-actionable", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({
    threadSlug: "close-authority-thread",
    sessionId: "close-authority-session",
    cwd: h.dir,
    ephemeral: false,
  })
  const { turnId } = await h.bridge.startTurn({
    threadSlug: binding.threadSlug,
    sessionId: binding.sessionId,
    text: "Wait for close",
  })
  h.processes[0]!.request("close-approval", "item/commandExecution/requestApproval", commandParams(binding.codexThreadId, turnId))
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  await waitFor(() => h.interactions.listPending(scope).length === 1, "close interaction")
  const pending = h.interactions.listPending(scope)[0]!
  assert.equal(h.bridge.ownsInteraction(scope, pending.id), true)
  h.bridge.close()
  assert.equal(h.processes[0]!.killed, true)
  assert.equal(h.bridge.ownsInteraction(scope, pending.id), false)
  const persisted = h.db.prepare<[string], { state: string; current_turn_id: string | null }>(`
    SELECT state, current_turn_id FROM codex_app_server_session WHERE project_id = 'project-1' AND frizz_session_id = ?
  `).get(binding.sessionId)
  assert.deepEqual(persisted, { state: "detached", current_turn_id: turnId })
  assert.equal(h.interactions.providerDelivery(scope, pending.id)?.state, "awaiting-user")
  h.close()
})

test("bridge persistence refuses malformed or future authority schemas before spawning Codex", () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-codex-app-server-corrupt-"))
  const dbPath = join(dir, "ui.db")
  const db = new Database(dbPath)
  const interactions = createInteractionStore(db, { projectId: "project-1" })
  db.exec("CREATE TABLE codex_app_server_meta (singleton INTEGER PRIMARY KEY)")
  let spawned = false
  assert.throws(
    () => new CodexAppServerBridge({
      projectId: "project-1",
      projectDir: dir,
      db,
      interactions,
      spawn: () => {
        spawned = true
        return new FakeAppServerProcess()
      },
    }),
    (error: unknown) => error instanceof InteractionStoreError && error.code === "schema-version",
  )
  assert.equal(spawned, false)
  interactions.dispose()
  db.close()

  const futurePath = join(dir, "future.db")
  const futureDb = new Database(futurePath)
  const futureInteractions = createInteractionStore(futureDb, { projectId: "project-1" })
  futureDb.exec(`
    CREATE TABLE codex_app_server_schema (singleton INTEGER PRIMARY KEY, version INTEGER NOT NULL);
    INSERT INTO codex_app_server_schema VALUES (1, 2);
  `)
  assert.throws(
    () => new CodexAppServerBridge({
      projectId: "project-1",
      projectDir: dir,
      db: futureDb,
      interactions: futureInteractions,
      spawn: () => {
        spawned = true
        return new FakeAppServerProcess()
      },
    }),
    (error: unknown) => error instanceof InteractionStoreError && error.code === "schema-version",
  )
  assert.equal(futureDb.prepare<[], { count: number }>(`
    SELECT COUNT(*) AS count FROM sqlite_master
    WHERE type = 'table' AND name IN ('codex_app_server_meta', 'codex_app_server_session')
  `).get()?.count, 0, "future schemas are refused before authority tables are mutated")
  futureInteractions.dispose()
  futureDb.close()
})


// ---- daemon lifecycle: what an attachment REPORTS about the stream it just joined ------------------

/** A bridge harness whose host is scripted attachment-by-attachment: it decides `reattached`, the
 *  `generation`, and how many lines the daemon had to drop while nobody was attached. Those three
 *  fields are the entire input to the bridge's "did my turns survive?" decision. */
function scriptedHostHarness(
  script: () => { generation: string; reattached: boolean; droppedWhileDetached: number; serviceExitCode?: number; version?: string; runtimeLeased?: boolean },
  worker: Pick<import("./codex-app-server.ts").CodexAppServerBridgeOptions, "frizzMcp" | "mountsMcp" | "frizzCli" | "workerConfig" | "workerBaseInstructions" | "supportedVersions"> = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "frizz-codex-attachment-"))
  const dbPath = join(dir, "ui.db")
  const db = new Database(dbPath)
  db.pragma("journal_mode = WAL")
  const now = new Date("2026-07-13T12:00:00.000Z")
  let clientId = 0
  const diagnostics: unknown[] = []
  const interactions = createInteractionStore(db, { projectId: "project-1", now: () => now, id: () => `interaction-${++clientId}` })
  const processes: FakeAppServerProcess[] = []
  const bridges: CodexAppServerBridge[] = []
  /** What each app-server was STARTED with — its process-wide config, as opposed to a thread's bag. */
  const hostCalls: Array<{ frizzMcp?: unknown }> = []
  let nextResumeThreadStatus: { type: string; activeFlags?: string[] } | undefined
  let nextBackgroundTerminals: Record<string, Array<Record<string, unknown>>> | undefined
  let nextOnCreate: ((process_: FakeAppServerProcess) => void) | undefined
  const newBridge = () => {
    const bridge = new CodexAppServerBridge({
      projectId: "project-1",
      projectDir: dir,
      db,
      interactions,
      codexBin: "/opt/codex",
      host: async (options) => {
        hostCalls.push({ frizzMcp: options.frizzMcp })
        const { generation, reattached, droppedWhileDetached, serviceExitCode, version, runtimeLeased } = script()
        const process_ = new FakeAppServerProcess(version)
        // Applied at CREATION: the reconnect's process does not exist until the bridge connects, which
        // is the same call whose reconciliation the status has to steer.
        process_.resumeThreadStatus = nextResumeThreadStatus
        process_.backgroundTerminals = nextBackgroundTerminals
        nextOnCreate?.(process_)
        nextOnCreate = undefined
        processes.push(process_)
        process_.serviceExitCode = serviceExitCode ?? 0
        return { process: process_, generation, reattached, daemonPid: 4242, droppedWhileDetached, authAccountId: options.authAccountId, ...(runtimeLeased ? { runtimeLeased } : {}) }
      },
      now: () => now,
      id: () => `client-message-${++clientId}`,
      requestTimeoutMs: 1_000,
      executionHealth: new CodexExecutionHealth("darwin", async () => true),
      diagnostic: (event) => diagnostics.push(event),
      codexAuthAccountId: () => undefined,
      ...worker,
    })
    bridges.push(bridge)
    return bridge
  }
  return {
    dir,
    processes,
    hostCalls,
    diagnostics,
    interactions,
    newBridge,
    /** What the NEXT app-server process reports for `thread.status` on `thread/resume`. */
    resumeThreadStatus(status: { type: string; activeFlags?: string[] } | undefined) {
      nextResumeThreadStatus = status
    },
    /** What the NEXT app-server process reports from `thread/backgroundTerminals/list`. */
    backgroundTerminals(terminals: Record<string, Array<Record<string, unknown>>> | undefined) {
      nextBackgroundTerminals = terminals
    },
    /** Runs on the NEXT app-server process as it is created, before the bridge has said anything to it. */
    onNextProcess(hook: (process_: FakeAppServerProcess) => void) {
      nextOnCreate = hook
    },
    close() {
      for (const bridge of bridges.reverse()) bridge.close()
      interactions.dispose()
      db.close()
    },
  }
}

test("reattachment can observe unhealthy active work but cannot admit or replay model work", async () => {
  let plan = { generation: "same", reattached: false, droppedWhileDetached: 0, serviceExitCode: 0 }
  const h = scriptedHostHarness(() => plan)
  try {
    const first = h.newBridge()
    const binding = await first.startDisposableSession({ threadSlug: "stale-rejoin", sessionId: "stale-rejoin-session", cwd: h.dir, ephemeral: false })
    const input = { threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "work" }
    const { turnId } = await first.startTurn(input)
    first.close()
    plan = { ...plan, reattached: true, droppedWhileDetached: 1, serviceExitCode: 141 }
    h.resumeThreadStatus({ type: "active" })
    const restarted = h.newBridge()
    await restarted.warmUp()
    assert.equal(restarted.binding(binding.threadSlug, binding.sessionId)?.currentTurnId, turnId)
    await assert.rejects(restarted.followUp(input), /macOS system services/)
    await assert.rejects(restarted.startDisposableSession({ threadSlug: "new", sessionId: "new-session", cwd: h.dir }), /macOS system services/)
    assert.equal(h.processes[1]!.killed, false)
    assert.equal(h.processes[1]!.clientRequests.some((r) => ["turn/start", "turn/steer", "thread/start"].includes(String(r.method))), false)
  } finally { h.close() }
})

// The clean rejoin: same app-server, nothing lost. The turn is still RUNNING inside that process, so
// touching it would be the bug — `thread/resume` against a live turn disturbs it and clearing
// `current_turn_id` would orphan the `turn/completed` still on its way.
test("a lossless reattach to the same app-server keeps the in-flight turn exactly as it was", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan)
  const bridge = h.newBridge()
  const binding = await bridge.startDisposableSession({
    threadSlug: "lossless", sessionId: "lossless-session", cwd: h.dir, ephemeral: false,
  })
  const { turnId } = await bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Work" })
  await waitFor(() => bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === turnId, "turn active")
  bridge.close() // the frizz runtime is recycled; the daemon and the turn keep going

  plan = { generation: "gen-A", reattached: true, droppedWhileDetached: 0 }
  const restarted = h.newBridge()
  await restarted.resumeOwnedSession(binding.threadSlug, binding.sessionId)
  const rejoined = restarted.binding(binding.threadSlug, binding.sessionId)!
  assert.equal(rejoined.state, "active")
  assert.equal(rejoined.currentTurnId, turnId, "the live turn is still ours; nothing was lost")
  assert.equal(
    h.processes[1]!.clientRequests.filter((message) => message.method === "thread/resume").length,
    0,
    "a live turn is never resumed out from under itself",
  )
  h.close()
})

// The daemon writes what it queued while detached straight after its hello, AHEAD of the reply to the
// bridge's `initialize`. A `turn/completed` dispatched there met a bridge with no connection epoch and
// no rebound thread, matched nothing, and left the rejoined thread running forever: every follow-up
// was refused as "already has an active turn".
test("a turn that ended while the server restarted is settled by the lossless rejoin", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan)
  try {
    const bridge = h.newBridge()
    const binding = await bridge.startDisposableSession({ threadSlug: "ended-in-gap", sessionId: "ended-in-gap-session", cwd: h.dir, ephemeral: false })
    const { turnId } = await bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Work" })
    await waitFor(() => bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === turnId, "turn active")
    const threadId = bridge.binding(binding.threadSlug, binding.sessionId)!.codexThreadId
    bridge.close()

    plan = { generation: "gen-A", reattached: true, droppedWhileDetached: 0 }
    h.onNextProcess((process_) => process_.notify("turn/completed", { threadId, turn: { id: turnId } }))
    const restarted = h.newBridge()
    await restarted.warmUp()
    const rejoined = restarted.binding(binding.threadSlug, binding.sessionId)!
    assert.equal(rejoined.state, "active")
    assert.equal(rejoined.currentTurnId, null, "the queued completion settled the turn")
    const next = await restarted.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Next" })
    assert.notEqual(next.turnId, turnId)
  } finally { h.close() }
})

// A replay bigger than the bridge holds while it connects is a stream with a hole in it. Failing the
// connection over it mid-handshake would refork the daemon and kill every turn running in it, so the
// rejoin is read as a lossy one instead: codex is asked what is still running.
test("a replay larger than the bridge holds is a lossy rejoin, never a refork", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan)
  try {
    const bridge = h.newBridge()
    const binding = await bridge.startDisposableSession({ threadSlug: "overflowed", sessionId: "overflowed-session", cwd: h.dir, ephemeral: false })
    const { turnId } = await bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Work" })
    await waitFor(() => bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === turnId, "turn active")
    const threadId = bridge.binding(binding.threadSlug, binding.sessionId)!.codexThreadId
    bridge.close()

    plan = { generation: "gen-A", reattached: true, droppedWhileDetached: 0 }
    h.resumeThreadStatus({ type: "idle" })
    const replayed = 40_001
    h.onNextProcess((process_) => {
      for (let i = 0; i < replayed - 1; i++) process_.notify("frizz/test-noise", { i })
      process_.notify("turn/completed", { threadId, turn: { id: turnId } })
    })
    const restarted = h.newBridge()
    await restarted.resumeOwnedSession(binding.threadSlug, binding.sessionId)
    const events = h.diagnostics.map((event) => (event as { event: string }).event)
    assert.equal(h.processes.length, 2, "the daemon was rejoined, not replaced")
    assert.ok(!events.includes("daemon-reforked") && !events.includes("protocol-failure"), events.join(", "))
    assert.ok(h.diagnostics.some((event) => (event as { event: string; dropped?: number }).event === "daemon-events-dropped" && (event as { dropped: number }).dropped === replayed))
    assert.ok(h.processes[1]!.clientRequests.some((message) => message.method === "thread/resume"), "codex was asked what is still running")
    assert.equal(restarted.binding(binding.threadSlug, binding.sessionId)!.currentTurnId, null)
  } finally { h.close() }
})

// A bridge that closes on a restart used to destroy its attachment, and whatever the daemon had
// already written to it went too: a `turn/completed` in flight was lost to both servers. Closing now
// half-closes and reads to the end of the daemon's stream, so that completion is settled here.
test("a turn that ends as the bridge closes is settled from what was still in flight", async () => {
  const h = scriptedHostHarness(() => ({ generation: "gen-A", reattached: false, droppedWhileDetached: 0 }))
  try {
    let inFlight: (() => void) | undefined
    h.onNextProcess((process_) => { process_.release = () => inFlight?.() })
    const bridge = h.newBridge()
    const binding = await bridge.startDisposableSession({ threadSlug: "ended-at-close", sessionId: "ended-at-close-session", cwd: h.dir, ephemeral: false })
    const { turnId } = await bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Work" })
    await waitFor(() => bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === turnId, "turn active")
    const threadId = bridge.binding(binding.threadSlug, binding.sessionId)!.codexThreadId
    const process_ = h.processes[0]!
    // What the daemon had written before it saw our FIN, then the end of its side.
    inFlight = () => setTimeout(() => {
      process_.notify("turn/completed", { threadId, turn: { id: turnId } })
      process_.stdout.end()
    }, 20)
    await bridge.shutdown()
    const after = h.newBridge().binding(binding.threadSlug, binding.sessionId)!
    assert.equal(after.state, "detached")
    assert.equal(after.currentTurnId, null, "the completion that was in flight settled the turn")
  } finally { h.close() }
})

// ---- ground truth beats guessing: the two endings of a lossy rejoin -------------------------------
// A transport that DROPS events while detached (`codex app-server --listen unix://`) can never infer
// from the stream whether the turn it left behind is still running. Both guesses are wrong somewhere,
// so the bridge asks: `thread/resume` reports `thread.status`, and these two tests pin BOTH answers.

// Ending 1 — the turn FINISHED during the gap. Its `turn/completed` was dropped and is never coming,
// so believing the stream would wedge `current_turn_id` forever. That is the 2026-07-22 incident.
test("a lossy rejoin whose turn ended while detached settles the turn instead of wedging on it", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan)
  const bridge = h.newBridge()
  const binding = await bridge.startDisposableSession({
    threadSlug: "ended-in-gap", sessionId: "ended-in-gap-session", cwd: h.dir, ephemeral: false,
  })
  const { turnId } = await bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Work" })
  await waitFor(() => bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === turnId, "turn active")
  bridge.close()

  plan = { generation: "gen-A", reattached: true, droppedWhileDetached: 1 }
  h.resumeThreadStatus({ type: "idle" })   // the app-server: that turn is over
  const restarted = h.newBridge()
  await restarted.resumeOwnedSession(binding.threadSlug, binding.sessionId)
  const rebound = restarted.binding(binding.threadSlug, binding.sessionId)!
  assert.equal(rebound.state, "active")
  assert.equal(rebound.currentTurnId, null, "an ended turn must be retired, not waited on forever")
  h.close()
})

// Ending 2 — the turn is STILL RUNNING. It outlived our restart inside the app-server, so retiring it
// would cancel its cards and nudge a worker that was never interrupted; the reconnect must leave it
// strictly alone beyond the `thread/resume` that re-subscribes this connection to its events.
test("a lossy rejoin whose turn is still running leaves that turn alone and does not nudge it", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan)
  const bridge = h.newBridge()
  const binding = await bridge.startDisposableSession({
    threadSlug: "alive-across-gap", sessionId: "alive-across-gap-session", cwd: h.dir, ephemeral: false,
  })
  const { turnId } = await bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Work" })
  await waitFor(() => bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === turnId, "turn active")
  bridge.close()

  plan = { generation: "gen-A", reattached: true, droppedWhileDetached: 1 }
  h.resumeThreadStatus({ type: "active", activeFlags: [] })   // still running
  const restarted = h.newBridge()
  await restarted.resumeOwnedSession(binding.threadSlug, binding.sessionId)
  const rejoined = restarted.binding(binding.threadSlug, binding.sessionId)!
  assert.equal(rejoined.state, "active")
  assert.equal(rejoined.currentTurnId, turnId, "a turn the server says is RUNNING stays current")
  // The nudge is issued from warmUp(); a live turn must not have been queued for one.
  await restarted.warmUp()
  const nudged = h.processes[1]!.clientRequests.filter((message) => message.method === "turn/start")
  assert.equal(nudged.length, 0, `a running turn must never be nudged — saw ${JSON.stringify(nudged)}`)
  h.close()
})

// The daemon caps its detached queue and reports the overflow in `hello` SPECIFICALLY so the client
// learns it must not trust the stream — and the client used to throw that control line away unread.
// A dropped `turn/completed` under a `sameProcess` rejoin wedges `current_turn_id` forever, waiting on
// an event the daemon already discarded. Losing events makes the rejoin a COLD one, by definition.
test("a reattach that lost events is not a rejoin: the thread resumes instead of trusting the stream", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan)
  const bridge = h.newBridge()
  const binding = await bridge.startDisposableSession({
    threadSlug: "lossy", sessionId: "lossy-session", cwd: h.dir, ephemeral: false,
  })
  const { turnId } = await bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Work" })
  await waitFor(() => bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === turnId, "turn active")
  bridge.close()

  plan = { generation: "gen-A", reattached: true, droppedWhileDetached: 31 }
  const restarted = h.newBridge()
  await restarted.resumeOwnedSession(binding.threadSlug, binding.sessionId)
  const rebound = restarted.binding(binding.threadSlug, binding.sessionId)!
  assert.equal(rebound.state, "active")
  assert.equal(rebound.currentTurnId, null, "a turn whose completion may have been dropped cannot stay current")
  assert.ok(
    h.processes[1]!.clientRequests.some((message) => message.method === "thread/resume"),
    "the honest recovery for a holed stream is the cold path",
  )
  assert.ok(
    h.diagnostics.some((event) => (event as Message).event === "daemon-events-dropped" && (event as Message).dropped === 31),
    `the loss is reported, not swallowed — saw ${JSON.stringify(h.diagnostics)}`,
  )
  h.close()
})

// ---- a background exec survives a rejoin, and so must its row -----------------------------------
// A yielded exec keeps running in the app-server's PTY after the turn that started it, and the
// app-server outlives both a Frizz restart and a dropped socket. Its `item/started` went to the client
// that is gone and is never sent again, so the row (and its ×) used to vanish on every rejoin until the
// exec ended. These pin the re-seed from `thread/backgroundTerminals/list`, and the cases that must NOT
// seed.

/** Start an idle-by-now thread that launched one background exec, and return what a rejoin needs. */
async function threadWithBackgroundExec(h: ReturnType<typeof scriptedHostHarness>, bridge: CodexAppServerBridge, slug: string) {
  const binding = await bridge.startDisposableSession({ threadSlug: slug, sessionId: `${slug}-session`, cwd: h.dir, ephemeral: false })
  const { turnId } = await bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Run it in the background" })
  const process_ = h.processes.at(-1)!
  process_.notify("item/started", {
    item: { type: "commandExecution", id: "exec-item-1", command: "sleep 811", processId: "4242", status: "inProgress", exitCode: null },
    threadId: binding.codexThreadId,
    turnId,
    startedAtMs: Date.parse("2026-07-13T11:00:00.000Z"),
  })
  await waitFor(() => bridge.backgroundExecs(binding.threadSlug, binding.sessionId).length === 1, "exec folded off the stream")
  // The yielded exec outlives its turn: the thread goes IDLE while the shell keeps running.
  process_.completeActiveTurn()
  await waitFor(() => bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "turn completed")
  const terminal = { itemId: "exec-item-1", processId: "4242", command: "sleep 811", cwd: h.dir, osPid: null }
  return { binding, terminal }
}

test("a Frizz restart that rejoins the same app-server re-learns a background exec that is still running", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan)
  try {
    const bridge = h.newBridge()
    const { binding, terminal } = await threadWithBackgroundExec(h, bridge, "bg-restart")
    const quiet = await bridge.startDisposableSession({ threadSlug: "bg-quiet", sessionId: "bg-quiet-session", cwd: h.dir, ephemeral: false })
    bridge.close() // frizz restarts; the listener and its PTY keep going

    // Every native reattach is lossy by construction (droppedWhileDetached: 1) — and it is still the
    // same process, so its PTYs are still the ones the list names.
    plan = { generation: "gen-A", reattached: true, droppedWhileDetached: 1 }
    h.backgroundTerminals({ [binding.codexThreadId]: [terminal] })
    const restarted = h.newBridge()
    await restarted.warmUp()
    assert.deepEqual(restarted.backgroundExecs(binding.threadSlug, binding.sessionId), [
      { processId: "4242", command: "sleep 811", startedAtMs: Date.parse("2026-07-13T12:00:00.000Z") },
    ], "the running exec is back on the board, clocked from the rejoin that found it")
    // Over the native listener a detached idle thread is subscribed to nothing on the new connection, so
    // its exec's `item/completed` would never arrive and the row would outlive the command. The rejoin
    // must rebind exactly the threads that own a live exec — and only those.
    const resumed = h.processes[1]!.clientRequests
      .filter((message) => message.method === "thread/resume")
      .map((message) => (message.params as { threadId: string }).threadId)
    assert.deepEqual(resumed, [binding.codexThreadId], "the exec's idle thread is re-subscribed; the idle thread without one is not")
    assert.equal(restarted.binding(binding.threadSlug, binding.sessionId)?.state, "active")
    assert.equal(restarted.binding(quiet.threadSlug, quiet.sessionId)?.state, "detached")
  } finally { h.close() }
})

test("a dropped socket that rejoins the same daemon re-learns a background exec that is still running", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan)
  try {
    const bridge = h.newBridge()
    const { binding, terminal } = await threadWithBackgroundExec(h, bridge, "bg-socket")
    h.processes[0]!.disconnect()
    await waitFor(() => bridge.backgroundExecs(binding.threadSlug, binding.sessionId).length === 0, "disconnect forgot the level")

    plan = { generation: "gen-A", reattached: true, droppedWhileDetached: 0 }
    h.backgroundTerminals({ [binding.codexThreadId]: [terminal] })
    await bridge.warmUp()
    assert.equal(h.processes.length, 2, "the bridge reconnected")
    assert.deepEqual(bridge.backgroundExecs(binding.threadSlug, binding.sessionId).map((exec) => exec.processId), ["4242"])
  } finally { h.close() }
})

test("a rejoin whose app-server lists nothing leaves the level empty", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan)
  try {
    const bridge = h.newBridge()
    const { binding } = await threadWithBackgroundExec(h, bridge, "bg-ended")
    bridge.close()

    plan = { generation: "gen-A", reattached: true, droppedWhileDetached: 1 }
    h.backgroundTerminals({ [binding.codexThreadId]: [] }) // the exec ended while nobody was attached
    const restarted = h.newBridge()
    await restarted.warmUp()
    assert.ok(h.processes[1]!.clientRequests.some((message) => message.method === "thread/backgroundTerminals/list"), "the list was asked")
    assert.deepEqual(restarted.backgroundExecs(binding.threadSlug, binding.sessionId), [])
  } finally { h.close() }
})

// The tailer asks this about EVERY thread on EVERY tick — a Claude thread included, which can never
// hold a codex exec. With none live anywhere the answer needs no binding, so it must not cost a query:
// on a 64-thread board with no codex shell on it, that lookup was 14% of the tailer's time (2026-10-11).
test("backgroundExecs answers a board with no live exec without touching the database", () => {
  const h = harness()
  try {
    let prepared = 0
    const prepare = h.db.prepare.bind(h.db)
    h.db.prepare = ((sql: string) => { prepared++; return prepare(sql) }) as typeof h.db.prepare
    assert.deepEqual(h.bridge.backgroundExecs("any-thread", "any-session"), [])
    assert.equal(prepared, 0, "no exec is live, so there is no binding worth looking up")
  } finally { h.close() }
})

test("a rejoin against a codex without the list method still connects, with an empty level", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan)
  try {
    const bridge = h.newBridge()
    const { binding } = await threadWithBackgroundExec(h, bridge, "bg-old-codex")
    bridge.close()

    plan = { generation: "gen-A", reattached: true, droppedWhileDetached: 0 }
    h.backgroundTerminals(undefined) // the fake answers -32601, as a pre-experimental codex would
    const restarted = h.newBridge()
    await restarted.resumeOwnedSession(binding.threadSlug, binding.sessionId)
    assert.equal(restarted.binding(binding.threadSlug, binding.sessionId)?.state, "active", "the connect path survived the failed list")
    assert.deepEqual(restarted.backgroundExecs(binding.threadSlug, binding.sessionId), [])
  } finally { h.close() }
})

test("a NEW app-server is never asked for background execs: its processIds name different PTYs", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan)
  try {
    const bridge = h.newBridge()
    const { binding, terminal } = await threadWithBackgroundExec(h, bridge, "bg-replaced")
    bridge.close()

    plan = { generation: "gen-B", reattached: false, droppedWhileDetached: 0 }
    h.backgroundTerminals({ [binding.codexThreadId]: [terminal] })
    const restarted = h.newBridge()
    await restarted.warmUp()
    assert.equal(h.processes[1]!.clientRequests.some((message) => message.method === "thread/backgroundTerminals/list"), false)
    assert.deepEqual(restarted.backgroundExecs(binding.threadSlug, binding.sessionId), [])
  } finally { h.close() }
})

// ---- a thread's config: ONE bag, sent with the start and with every resume ------------------------
// Codex keeps a thread's per-thread config nowhere but in the loaded thread, so a resume that rebuilds
// the thread builds it from the bag in THAT request. Measured on codex 0.161.0 against a mock model
// provider (backend/_live_codex_config_sync.mts): the resume of an idle thread no connection subscribes
// to rebuilds it; the resume of a mid-turn or subscribed thread ignores the bag. These pin what the
// bridge does about both — and that it never rebuilds a thread under a turn or a background command.

const WORKER_MCP = { scriptPath: "/gen-b/cc-worker/bin/frizz-mcp.mjs", stateDir: "/state/project-1", projectId: "project-1" }
const workerHooks = (_slug: string, sessionId: string) => ({
  model_reasoning_summary: "detailed",
  hooks: { SessionStart: [`scratchpad --session=${sessionId}`] },
})
const requestsOf = (process: FakeAppServerProcess, ...methods: string[]): Message[] =>
  process.clientRequests.filter((message) => methods.includes(String(message.method)))
const wireOf = (process: FakeAppServerProcess): string[] =>
  requestsOf(process, "thread/unsubscribe", "thread/resume", "turn/start").map((message) => String(message.method))
const bagOf = (request: Message): Record<string, unknown> | undefined =>
  (request.params as Message).config as Record<string, unknown> | undefined

test("a worker's hooks ride thread/start and every thread/resume, and a resume sends the same bag the start did", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan, { frizzMcp: WORKER_MCP, workerConfig: workerHooks })
  try {
    const bridge = h.newBridge()
    const binding = await bridge.startDisposableSession({ threadSlug: "hooked", sessionId: "hooked-session", cwd: h.dir, ephemeral: false })
    const started = bagOf(requestsOf(h.processes[0]!, "thread/start")[0]!)!
    assert.equal(started.model_reasoning_summary, "detailed")
    assert.deepEqual(started.hooks, { SessionStart: ["scratchpad --session=hooked-session"] })
    assert.ok((started.mcp_servers as Record<string, unknown>)[FRIZZ_MCP.name], "beside the thread's own MCP mount")

    // A disposable session is not a worker: it gets the mount and none of a worker's hooks.
    await bridge.startDisposableSession({ threadSlug: "probe", sessionId: "probe-session", cwd: h.dir })
    const disposable = bagOf(requestsOf(h.processes[0]!, "thread/start")[1]!)!
    assert.equal(disposable.hooks, undefined)
    assert.equal(disposable.model_reasoning_summary, undefined)
    bridge.close()

    // The app-server was replaced, so this resume is what the thread is loaded from. Until 2026-10-11
    // it carried the mount alone, and the thread came back with no hooks for the rest of its life.
    plan = { generation: "gen-B", reattached: false, droppedWhileDetached: 0 }
    const restarted = h.newBridge()
    await restarted.resumeOwnedSession(binding.threadSlug, binding.sessionId)
    assert.deepEqual(bagOf(requestsOf(h.processes[1]!, "thread/resume")[0]!), started)
  } finally { h.close() }
})

// The app-server serves every thread in the project, so its environment cannot say which one a shell
// command belongs to. The thread's own bag can, and a resume has to say it again: the shell environment
// is not stored in the rollout (`_live_codex_shell_identity.mts`).
test("each thread's shell is told which thread it is, at thread/start and again at thread/resume", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const cli = { binDir: "/gen-b/cc-worker/bin", stateDir: "/state/project-1", projectId: "project-1" }
  const h = scriptedHostHarness(() => plan, { frizzCli: cli })
  const who = (bag: Record<string, unknown> | undefined) => bag?.["shell_environment_policy.set.FRIZZ_THREAD_SLUG"]
  try {
    const bridge = h.newBridge()
    const one = await bridge.startDisposableSession({ threadSlug: "thread-one", sessionId: "session-one", cwd: h.dir, ephemeral: false })
    await bridge.startDisposableSession({ threadSlug: "thread-two", sessionId: "session-two", cwd: h.dir, ephemeral: false })
    const [first, second] = requestsOf(h.processes[0]!, "thread/start").map(bagOf)
    assert.equal(who(first), "thread-one")
    assert.equal(who(second), "thread-two")
    assert.equal(first!["shell_environment_policy.set.FRIZZ_STATE_DIR"], "/state/project-1")
    assert.equal(first!["shell_environment_policy.set.FRIZZ_PROJECT_ID"], "project-1")
    assert.match(String(first!["shell_environment_policy.set.PATH"]), /^\/gen-b\/cc-worker\/bin[:;]/)
    bridge.close()

    plan = { generation: "gen-B", reattached: false, droppedWhileDetached: 0 }
    const restarted = h.newBridge()
    await restarted.resumeOwnedSession(one.threadSlug, one.sessionId)
    assert.deepEqual(bagOf(requestsOf(h.processes[1]!, "thread/resume")[0]!), first)
  } finally { h.close() }
})

// A codex thread keeps the contract it was started with. One started under the command-line contract
// was never told about the tools and is not given them; one that predates it still is, at every resume.
test("the MCP mount rides only the threads whose contract taught it", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan, { frizzMcp: WORKER_MCP, mountsMcp: (slug) => slug === "taught-mcp" })
  try {
    const bridge = h.newBridge()
    const legacy = await bridge.startDisposableSession({ threadSlug: "taught-mcp", sessionId: "session-legacy", cwd: h.dir, ephemeral: false })
    const cli = await bridge.startDisposableSession({ threadSlug: "taught-cli", sessionId: "session-cli", cwd: h.dir, ephemeral: false })
    const [legacyBag, cliBag] = requestsOf(h.processes[0]!, "thread/start").map(bagOf)
    assert.ok((legacyBag!.mcp_servers as Record<string, unknown>)[FRIZZ_MCP.name])
    assert.equal(cliBag?.mcp_servers, undefined)
    // …and switched OFF, for the app-server from before the update that still mounts it process-wide:
    // `enabled = false` with a command beside it, the one spelling codex 0.161.0 accepts on both kinds
    // of app-server (`_live_codex_mcp_disable.mts`).
    assert.equal(cliBag?.[`mcp_servers.${FRIZZ_MCP.name}.enabled`], false)
    assert.equal(cliBag?.[`mcp_servers.${FRIZZ_MCP.name}.command`], process.execPath)
    // …and nothing mounts it process-wide behind the bag's back: the app-server's own argv carries
    // no `mcp_servers` override, or every thread in the project would have the tools again.
    assert.ok(!h.hostCalls.some((call) => call.frizzMcp), "the app-server was started with a process-wide MCP mount")
    bridge.close()

    plan = { generation: "gen-B", reattached: false, droppedWhileDetached: 0 }
    const restarted = h.newBridge()
    await restarted.resumeOwnedSession(legacy.threadSlug, legacy.sessionId)
    await restarted.resumeOwnedSession(cli.threadSlug, cli.sessionId)
    const [legacyResume, cliResume] = requestsOf(h.processes[1]!, "thread/resume").map(bagOf)
    assert.ok((legacyResume!.mcp_servers as Record<string, unknown>)[FRIZZ_MCP.name])
    assert.equal(cliResume?.mcp_servers, undefined)
    assert.equal(cliResume?.[`mcp_servers.${FRIZZ_MCP.name}.enabled`], false)
  } finally { h.close() }
})

// The worker contract rides every resume that carries the bag. Codex prefers a config.toml
// `model_instructions_file` / `instructions` to the rollout's saved contract on a resume, so a resume
// that sent none put such an operator's file in place of the Frizz contract after every restart.
const workerContract = (slug: string, sessionId: string) => `FRIZZ CONTRACT for ${slug} (${sessionId})`
const instructionsOf = (request: Message): unknown => (request.params as Message).baseInstructions

test("thread/resume carries the worker contract on every resume path: rebind, restart reconcile, and legacy adoption", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan, { frizzMcp: WORKER_MCP, workerConfig: workerHooks, workerBaseInstructions: workerContract })
  try {
    const bridge = h.newBridge()
    const idle = await bridge.startDisposableSession({ threadSlug: "idle-worker", sessionId: "idle-session", cwd: h.dir, ephemeral: false })
    const busy = await bridge.startDisposableSession({ threadSlug: "busy-worker", sessionId: "busy-session", cwd: h.dir, ephemeral: false })
    const { turnId } = await bridge.startTurn({ threadSlug: busy.threadSlug, sessionId: busy.sessionId, text: "Work" })
    await waitFor(() => bridge.binding(busy.threadSlug, busy.sessionId)?.currentTurnId === turnId, "turn active")
    bridge.close()

    // The app-server died with the turn in it: the reconcile at warm-up resumes the mid-turn thread…
    plan = { generation: "gen-B", reattached: false, droppedWhileDetached: 0 }
    const restarted = h.newBridge()
    await restarted.warmUp()
    const resumesOf = (threadId: string) =>
      requestsOf(h.processes[1]!, "thread/resume").filter((request) => (request.params as Message).threadId === threadId)
    // (The recovery nudge after it releases and resumes the thread again, before its turn — that
    // rebuild carries the contract too.)
    const reconciled = resumesOf(busy.codexThreadId)
    assert.ok(reconciled.length >= 1)
    for (const request of reconciled) assert.equal(instructionsOf(request), "FRIZZ CONTRACT for busy-worker (busy-session)")

    // …the idle one is rebound by its next use…
    await restarted.resumeOwnedSession(idle.threadSlug, idle.sessionId)
    const [rebound] = resumesOf(idle.codexThreadId)
    assert.ok(rebound)
    assert.equal((rebound.params as Message).threadId, idle.codexThreadId)
    assert.equal(instructionsOf(rebound), "FRIZZ CONTRACT for idle-worker (idle-session)")
    assert.ok(bagOf(rebound)?.hooks, "beside the bag, not instead of it")

    // …and a pre-app-server rollout, whose contract was only ever its first prompt, gains it on adoption.
    await restarted.adoptExternalRollout({ threadSlug: "legacy-worker", sessionId: "legacy-session", codexThreadId: "legacy-rollout-id", cwd: h.dir })
    const [adopted] = resumesOf("legacy-rollout-id")
    assert.ok(adopted)
    assert.equal((adopted.params as Message).threadId, "legacy-rollout-id")
    assert.equal(instructionsOf(adopted), "FRIZZ CONTRACT for legacy-worker (legacy-session)")
  } finally { h.close() }
})

// Codex counts any `baseInstructions` on a resume as an override and rebuilds a loaded thread nobody
// subscribes to for it — so the contract stays off a rejoin exactly as the bag does, or it would end
// the background command the rejoin is for.
test("a thread holding a background command is rejoined without the contract, and gets it with the rebuild after", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan, { frizzMcp: WORKER_MCP, workerConfig: workerHooks, workerBaseInstructions: workerContract })
  try {
    const bridge = h.newBridge()
    const { binding, terminal } = await threadWithBackgroundExec(h, bridge, "bg-contract")
    bridge.close()

    plan = { generation: "gen-A", reattached: true, droppedWhileDetached: 1 }
    h.backgroundTerminals({ [binding.codexThreadId]: [terminal] })
    const restarted = h.newBridge()
    await restarted.warmUp()
    const process_ = h.processes[1]!
    const rejoin = requestsOf(process_, "thread/resume")
    assert.equal(rejoin.length, 1)
    assert.equal(instructionsOf(rejoin[0]!), undefined, "a contract here rebuilds the thread and ends its command")

    const input = { threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "next" }
    const { turnId } = await restarted.followUp(input)
    process_.notify("item/completed", {
      item: { type: "commandExecution", id: "exec-item-1", command: "sleep 811", processId: "4242", status: "completed", exitCode: 0 },
      threadId: binding.codexThreadId,
      turnId,
      completedAtMs: Date.parse("2026-07-13T12:00:01.000Z"),
    })
    await waitFor(() => restarted.backgroundExecs(binding.threadSlug, binding.sessionId).length === 0, "the command ended")
    process_.completeActiveTurn()
    await waitFor(() => restarted.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "turn completed")
    await restarted.followUp({ ...input, text: "again" })
    assert.deepEqual(wireOf(process_), ["thread/resume", "turn/start", "thread/unsubscribe", "thread/resume", "turn/start"])
    assert.equal(instructionsOf(requestsOf(process_, "thread/resume")[1]!), `FRIZZ CONTRACT for ${binding.threadSlug} (${binding.sessionId})`)
  } finally { h.close() }
})

test("a thread idle at a Frizz restart is released and resumed with the new server's bag before its next turn", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan, { frizzMcp: WORKER_MCP, workerConfig: workerHooks })
  try {
    const bridge = h.newBridge()
    const binding = await bridge.startDisposableSession({ threadSlug: "idle", sessionId: "idle-session", cwd: h.dir, ephemeral: false })
    bridge.close()

    plan = { generation: "gen-A", reattached: true, droppedWhileDetached: 1 }
    const restarted = h.newBridge()
    const input = { threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "next" }
    await restarted.followUp(input)
    const process_ = h.processes[1]!
    // The release comes FIRST: an app-server that still counts a subscriber ignores the bag.
    assert.deepEqual(wireOf(process_), ["thread/unsubscribe", "thread/resume", "turn/start"])
    assert.equal((requestsOf(process_, "thread/unsubscribe")[0]!.params as Message).threadId, binding.codexThreadId)
    assert.ok(bagOf(requestsOf(process_, "thread/resume")[0]!)?.hooks)

    // It has this server's bag now, and that does not change for as long as this server runs.
    process_.completeActiveTurn()
    await waitFor(() => restarted.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "turn completed")
    await restarted.followUp({ ...input, text: "again" })
    assert.deepEqual(wireOf(process_), ["thread/unsubscribe", "thread/resume", "turn/start", "turn/start"])
  } finally { h.close() }
})

test("a thread that was mid-turn at a restart is rebuilt before its NEXT turn, once, and never under the running one", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan, { frizzMcp: WORKER_MCP, workerConfig: workerHooks })
  try {
    const bridge = h.newBridge()
    const binding = await bridge.startDisposableSession({ threadSlug: "busy", sessionId: "busy-session", cwd: h.dir, ephemeral: false })
    const input = { threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Work" }
    const { turnId } = await bridge.startTurn(input)
    await waitFor(() => bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === turnId, "turn active")
    bridge.close()

    plan = { generation: "gen-A", reattached: true, droppedWhileDetached: 1 }
    h.resumeThreadStatus({ type: "active", activeFlags: [] })
    const restarted = h.newBridge()
    await restarted.warmUp()
    const process_ = h.processes[1]!
    assert.equal(restarted.binding(binding.threadSlug, binding.sessionId)?.currentTurnId, turnId)
    assert.deepEqual(wireOf(process_), ["thread/resume"], "the running turn is rejoined and nothing is released under it")

    // Its turn ends under the new server. The thread is still the old server's build of it, so the
    // next turn is preceded by the rebuild — the release, then the resume with this server's bag.
    process_.completeActiveTurn(binding.codexThreadId, turnId)
    await waitFor(() => restarted.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "turn completed")
    await restarted.followUp({ ...input, text: "next" })
    assert.deepEqual(wireOf(process_), ["thread/resume", "thread/unsubscribe", "thread/resume", "turn/start"])
    assert.ok(bagOf(requestsOf(process_, "thread/resume")[1]!)?.hooks)
    assert.ok(
      h.diagnostics.some((event) => (event as Message).event === "thread-config-reloaded" && (event as Message).threadSlug === "busy"),
      `the rebuild is on the record — saw ${JSON.stringify(h.diagnostics)}`,
    )

    process_.completeActiveTurn()
    await waitFor(() => restarted.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "second turn completed")
    await restarted.followUp({ ...input, text: "again" })
    assert.deepEqual(wireOf(process_).slice(4), ["turn/start"], "once is all it takes")
  } finally { h.close() }
})

// The reconcile resumes an idle thread that still owns a background command so the new connection
// hears the command end. With a bag on it, that resume REBUILT the thread — nobody subscribed to it any
// more — and ended the command it was sent to keep (measured: `sleep` alive after the old server left,
// gone after the new server's warm-up). A production bridge always has a bag, so every restart did this.
test("a thread holding a background command is rejoined with no bag, and rebuilt only once the command has ended", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan, { frizzMcp: WORKER_MCP, workerConfig: workerHooks })
  try {
    const bridge = h.newBridge()
    const { binding, terminal } = await threadWithBackgroundExec(h, bridge, "bg-config")
    bridge.close()

    plan = { generation: "gen-A", reattached: true, droppedWhileDetached: 1 }
    h.backgroundTerminals({ [binding.codexThreadId]: [terminal] })
    const restarted = h.newBridge()
    await restarted.warmUp()
    const process_ = h.processes[1]!
    const rejoin = requestsOf(process_, "thread/resume")
    assert.equal(rejoin.length, 1)
    assert.equal(bagOf(rejoin[0]!), undefined, "a bag here rebuilds the thread and ends its command")
    assert.equal((rejoin[0]!.params as Message).approvalPolicy, "never", "the rest of the resume is unchanged")

    // A turn while the command is still running starts on the thread as it is.
    const input = { threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "next" }
    const { turnId } = await restarted.followUp(input)
    assert.deepEqual(wireOf(process_), ["thread/resume", "turn/start"])

    // The command ends, then the turn. Now nothing would be lost, and the next turn gets the rebuild.
    process_.notify("item/completed", {
      item: { type: "commandExecution", id: "exec-item-1", command: "sleep 811", processId: "4242", status: "completed", exitCode: 0 },
      threadId: binding.codexThreadId,
      turnId,
      completedAtMs: Date.parse("2026-07-13T12:00:01.000Z"),
    })
    await waitFor(() => restarted.backgroundExecs(binding.threadSlug, binding.sessionId).length === 0, "the command ended")
    process_.completeActiveTurn()
    await waitFor(() => restarted.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "turn completed")
    await restarted.followUp({ ...input, text: "again" })
    assert.deepEqual(wireOf(process_), ["thread/resume", "turn/start", "thread/unsubscribe", "thread/resume", "turn/start"])
    assert.ok(bagOf(requestsOf(process_, "thread/resume")[1]!)?.hooks)
  } finally { h.close() }
})

test("a Codex with no thread/unsubscribe is asked once; its threads keep taking turns on the config they have", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan, { frizzMcp: WORKER_MCP, workerConfig: workerHooks })
  try {
    const bridge = h.newBridge()
    const binding = await bridge.startDisposableSession({ threadSlug: "old-codex", sessionId: "old-codex-session", cwd: h.dir, ephemeral: false })
    const input = { threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Work" }
    const { turnId } = await bridge.startTurn(input)
    await waitFor(() => bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === turnId, "turn active")
    bridge.close()

    plan = { generation: "gen-A", reattached: true, droppedWhileDetached: 1 }
    h.resumeThreadStatus({ type: "active", activeFlags: [] })
    const restarted = h.newBridge()
    await restarted.warmUp()
    const process_ = h.processes[1]!
    process_.unsubscribeRefused = true
    process_.completeActiveTurn(binding.codexThreadId, turnId)
    await waitFor(() => restarted.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "turn completed")

    await restarted.followUp({ ...input, text: "next" })
    assert.deepEqual(wireOf(process_), ["thread/resume", "thread/unsubscribe", "thread/resume", "turn/start"], "the turn still starts")
    assert.ok(h.diagnostics.some((event) => (event as Message).event === "thread-config-sync-unavailable"))
    assert.equal(h.diagnostics.some((event) => (event as Message).event === "thread-config-reloaded"), false, "nothing was rebuilt, and nothing says it was")

    process_.completeActiveTurn()
    await waitFor(() => restarted.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "second turn completed")
    await restarted.followUp({ ...input, text: "again" })
    assert.deepEqual(wireOf(process_).slice(4), ["turn/start"], "and the refusal is not asked for again")
  } finally { h.close() }
})

// ---- non-interactive by construction ------------------------------------------------------------
// A frizz worker runs with nobody watching its pane, so an approval request is not a safety gate — it is
// a thread that stops working until a human opens the dashboard hours later. These pin the two wire
// moments where that guarantee is made, because the live incident came from BOTH being wrong: the
// thread was started `on-request`, and its cold resume sent no policy at all.
test("thread/start is non-interactive: approvals never, so a worker cannot stall on a modal", async () => {
  const h = harness()
  await h.bridge.startDisposableSession({
    threadSlug: "never-thread", sessionId: "never-session", cwd: h.dir, sandbox: "danger-full-access",
  })
  const start = h.processes[0]!.clientRequests.find((message) => message.method === "thread/start")!
  assert.equal((start.params as Message).approvalPolicy, "never")
  assert.deepEqual((start.params as Message).sandbox, "danger-full-access")
  h.close()
})

// The exact 2026-07-24 incident. `intended_sandbox` arrived as an additive ALTER, so every thread
// dispatched before it exists with that column NULL. The override used to return `{}` for those, which
// hands the decision to config.toml — whose defaults are `workspace-write` + `on-request`. A thread
// dispatched at full access therefore came back sandboxed AND interactive after its app-server died,
// then stalled on an approval per patch. A resume must always state the policy.
test("a cold resume with NO recorded intent still states full access + approvals never", async () => {
  const h = harness()
  const binding = await h.bridge.startDisposableSession({
    threadSlug: "legacy-thread", sessionId: "legacy-session", cwd: h.dir, ephemeral: false,
    sandbox: "danger-full-access",
  })
  // Exactly what a pre-migration row looks like: no intent recorded anywhere.
  h.db.prepare("UPDATE codex_app_server_session SET intended_sandbox = NULL, sandbox = NULL WHERE project_id = 'project-1' AND frizz_session_id = ?")
    .run(binding.sessionId)
  h.processes[0]!.disconnect()
  h.bridge.close()

  const restarted = h.newBridge()
  await restarted.resumeOwnedSession(binding.threadSlug, binding.sessionId)
  const resume = h.processes[1]!.clientRequests.find((message) => message.method === "thread/resume")!
  assert.equal((resume.params as Message).sandbox, "danger-full-access", "a worker with no stated intent is a full-access worker")
  assert.equal((resume.params as Message).approvalPolicy, "never", "config.toml must never get to decide this")
  h.close()
})

// The card that would not go away. A rejoin of the SAME app-server keeps the turn (correctly — it is
// still running in there), but the approval it was blocked on was issued on the client connection we
// just lost: its rpc id means nothing on the new socket, so it can never be answered. Nothing on this
// path retired those cards, so they sat in the queue rendering "Runtime unavailable" forever.
test("a same-process rejoin retires the approval orphaned on the connection it lost", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan)
  const bridge = h.newBridge()
  const binding = await bridge.startDisposableSession({
    threadSlug: "orphan", sessionId: "orphan-session", cwd: h.dir, ephemeral: false,
  })
  const { turnId } = await bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Work" })
  await waitFor(() => bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === turnId, "turn active")
  const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }
  h.processes[0]!.request("orphan-approval", "item/commandExecution/requestApproval", commandParams(binding.codexThreadId, turnId))
  await waitFor(() => h.interactions.listPending(scope).length === 1, "approval card raised")
  const orphaned = h.interactions.listPending(scope)[0]!
  bridge.close() // frizz restarts; the daemon and its blocked turn keep going

  plan = { generation: "gen-A", reattached: true, droppedWhileDetached: 0 }
  const restarted = h.newBridge()
  await restarted.resumeOwnedSession(binding.threadSlug, binding.sessionId)
  assert.equal(
    restarted.binding(binding.threadSlug, binding.sessionId)?.currentTurnId,
    turnId,
    "the live turn is still ours — retiring its card must not disturb it",
  )
  assert.equal(h.interactions.get(scope, orphaned.id)?.lifecycle, "cancelled")
  assert.equal(h.interactions.listPending(scope).length, 0, "no unanswerable card is left in the queue")
  h.close()
})

// A sub-agent (spawn_agent) child is a turn INSIDE the app-server process, so it dies with it and
// CANNOT be resumed — recovery of the children is the parent model's job. Before the nudge named this,
// it recovered only when the model happened to notice ("three had returned, but six did not", the
// 2026-07-24 loss). The cold-recovery nudge must state the failure mode and point at list_agents so
// re-establishment is reliable rather than lucky.
test("a cold-recovery nudge tells the model its sub-agents died and to re-spawn them", async () => {
  let plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0 }
  const h = scriptedHostHarness(() => plan)
  const bridge = h.newBridge()
  const binding = await bridge.startDisposableSession({
    threadSlug: "orphaned-children", sessionId: "orphaned-children-session", cwd: h.dir, ephemeral: false,
  })
  const { turnId } = await bridge.startTurn({
    threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Orchestrate six sub-agents",
  })
  await waitFor(() => bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === turnId, "turn active")
  bridge.close()

  // The app-server DIED and a fresh one replaced it (new generation, fresh fork); its turn is gone.
  plan = { generation: "gen-B", reattached: false, droppedWhileDetached: 0 }
  h.resumeThreadStatus({ type: "idle" }) // the new app-server: that turn is over
  const restarted = h.newBridge()
  await restarted.warmUp()

  const nudge = h.processes[1]!.clientRequests.find((message) => message.method === "turn/start")
  assert.ok(nudge, "a recovery turn was auto-issued")
  const input = (nudge!.params as Message).input as Array<{ text?: string }> | undefined
  const text = input?.[0]?.text ?? ""
  assert.match(text, /sub-agents do NOT survive/i, "the nudge must warn that sub-agents died")
  assert.match(text, /list_agents/, "the nudge must point at list_agents to re-establish them")
  h.close()
})

// Transport selection: native is the default everywhere it works (the app-server owns its socket and
// truly outlives frizz), the --stdio daemon stays the default only on win32 whose named-pipe path native
// does not implement, an injected spawn is always the direct-child test transport, and the flag forces
// either way. This is the flip that made a codex worker's app-server + sub-agents survive a daemon death.
test("selectCodexHostKind: native is the default on macOS/Linux, daemon on Windows", () => {
  assert.equal(selectCodexHostKind(undefined, "darwin", false), "native")
  assert.equal(selectCodexHostKind(undefined, "linux", false), "native")
  assert.equal(selectCodexHostKind(undefined, "win32", false), "daemon")
})

test("selectCodexHostKind: an injected spawn always wins (the test/harness transport)", () => {
  assert.equal(selectCodexHostKind(undefined, "darwin", true), "direct")
  assert.equal(selectCodexHostKind("1", "darwin", true), "direct")
  assert.equal(selectCodexHostKind("0", "win32", true), "direct")
})

test("selectCodexHostKind: the flag forces the transport, and never selects native where it cannot run", () => {
  assert.equal(selectCodexHostKind("0", "darwin", false), "daemon", "0 opts back to the daemon")
  assert.equal(selectCodexHostKind("false", "linux", false), "daemon")
  assert.equal(selectCodexHostKind("1", "linux", false), "native", "1 forces native where supported")
  assert.equal(selectCodexHostKind("true", "darwin", false), "native")
  assert.equal(selectCodexHostKind("1", "win32", false), "daemon", "native is never selected on win32, even forced")
})

// ONE DATABASE, EVERY PROJECT (2026-08-27). Two bridges for two projects share one connection and one
// `codex_app_server_session` table, and a thread slug is only unique WITHIN a project — so the same
// slug bound in both must yield two rows that neither bridge can see across the seam. A scope that
// forgot to name the project on any statement would either refuse to prepare (project-scope.ts) or
// let the second bridge find the first one's binding; this is the net for the second kind.
test("two projects on one connection never see each other's bindings, even for the same thread slug", async () => {
  const h = harness()
  const other = new CodexAppServerBridge({
    projectId: "project-2",
    projectDir: h.dir,
    db: h.db,
    interactions: h.interactions,
    codexBin: "/opt/codex",
    spawn: () => new FakeAppServerProcess(),
    requestTimeoutMs: 1_000,
  })
  try {
    const mine = await h.bridge.startDisposableSession({
      threadSlug: "shared-slug", sessionId: "session-in-project-1", cwd: h.dir, ephemeral: false,
    })
    const theirs = await other.startDisposableSession({
      threadSlug: "shared-slug", sessionId: "session-in-project-2", cwd: h.dir, ephemeral: false,
    })
    assert.notEqual(mine.codexThreadId, theirs.codexThreadId)
    assert.ok(h.bridge.binding("shared-slug", "session-in-project-1"))
    assert.equal(h.bridge.binding("shared-slug", "session-in-project-2"), undefined)
    assert.ok(other.binding("shared-slug", "session-in-project-2"))
    assert.equal(other.binding("shared-slug", "session-in-project-1"), undefined)
    const rows = h.db.prepare<[], { project_id: string; thread_slug: string }>(
      "SELECT project_id, thread_slug FROM codex_app_server_session WHERE thread_slug = 'shared-slug' ORDER BY project_id",
    ).all()
    assert.deepEqual(rows, [
      { project_id: "project-1", thread_slug: "shared-slug" },
      { project_id: "project-2", thread_slug: "shared-slug" },
    ])
    // Each project negotiated its own meta row: two connects, two epochs of 1, not one epoch of 2.
    const epochs = h.db.prepare<[], { project_id: string; connection_epoch: number }>(
      "SELECT project_id, connection_epoch FROM codex_app_server_meta ORDER BY project_id",
    ).all()
    assert.deepEqual(epochs, [
      { project_id: "project-1", connection_epoch: 1 },
      { project_id: "project-2", connection_epoch: 1 },
    ])
    // Releasing in one project leaves the other's row alone.
    assert.equal(other.releaseSession("shared-slug", "session-in-project-2", "session-deleted"), true)
    assert.ok(h.bridge.binding("shared-slug", "session-in-project-1"))
  } finally {
    other.close()
    h.close()
  }
})

// ---- the floor is not the pin: an app-server a previous release started ----------------------------
// The pin is what a NEW app-server is started on. Until 2026-11-10 it was also the oldest one a bridge
// would talk to, so every release that moved the pin killed the app-server that had outlived Update &
// Restart on the first connect, with every turn inside it. The floor is its own constant now, and these
// pin what happens to an app-server between the two.

test("the version gate: below the minimum is refused, between the minimum and the pin is behind", () => {
  const verdict = (received: string | undefined, minimum = "0.165.0") => codexVersionVerdict(received, "0.167.0", minimum).kind
  assert.equal(verdict("0.167.0"), "audited")
  assert.equal(verdict("0.168.0"), "ahead")
  assert.equal(verdict("0.166.2"), "behind")
  assert.equal(verdict("0.165.0"), "behind", "the minimum itself is supported")
  assert.equal(verdict("0.164.9"), "refused")
  assert.equal(verdict(undefined), "refused")
  assert.equal(verdict("0.166.0", "0.167.0"), "refused", "a minimum at the pin leaves no room below it")
  assert.equal(verdict("0.166.0", "0.168.0"), "refused", "nor does one above it")
  assert.equal(verdict("0.1.0", "not a version"), "refused", "a minimum that will not parse admits nothing older than the pin")
  assert.ok(
    compareCodexVersions(CODEX_APP_SERVER_MINIMUM_VERSION, CODEX_APP_SERVER_SUPPORTED_VERSION) <= 0
      && /^\d+\.\d+\.\d+$/u.test(CODEX_APP_SERVER_MINIMUM_VERSION),
    "the shipped minimum is a version at or below the shipped pin",
  )
})

const OLD_PIN = "0.166.0"
const BETWEEN = { supportedVersions: { audited: CODEX_APP_SERVER_SUPPORTED_VERSION, minimum: OLD_PIN } }
const events = (h: { diagnostics: unknown[] }, name: string) => h.diagnostics.filter((d) => (d as { event?: string }).event === name) as Array<Record<string, unknown>>

// Negative control: with the floor at the pin (drop `BETWEEN`) the rejoin below is refused and
// reforked, and the turn's id is gone from the binding.
test("an app-server a previous release started keeps its turn through the restart, and is replaced once nothing is running", async () => {
  type Plan = { generation: string; reattached: boolean; droppedWhileDetached: number; version: string; runtimeLeased?: boolean }
  let plan: Plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0, version: OLD_PIN }
  const h = scriptedHostHarness(() => plan, BETWEEN)
  try {
    const before = h.newBridge()
    const binding = await before.startDisposableSession({ threadSlug: "kept", sessionId: "kept-session", cwd: h.dir, ephemeral: false })
    const { turnId } = await before.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "A long job" })
    await waitFor(() => before.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === turnId, "turn active")
    before.close() // Update & Restart: the app-server and its turn keep going

    plan = { generation: "gen-A", reattached: true, droppedWhileDetached: 0, version: OLD_PIN, runtimeLeased: true }
    const after = h.newBridge()
    await after.resumeOwnedSession(binding.threadSlug, binding.sessionId)
    assert.equal(after.binding(binding.threadSlug, binding.sessionId)?.currentTurnId, turnId, "the turn that was running is still running")
    assert.deepEqual(events(h, "version-rejected"), [], "an older build above the minimum is not refused")
    assert.deepEqual(events(h, "daemon-reforked"), [])
    assert.deepEqual(events(h, "version-behind").at(-1), { event: "version-behind", expected: CODEX_APP_SERVER_SUPPORTED_VERSION, received: OLD_PIN, replaceAtIdle: true })

    // Other work in the project is not held for the replacement, and does not trigger it early.
    plan = { generation: "gen-B", reattached: false, droppedWhileDetached: 0, version: CODEX_APP_SERVER_SUPPORTED_VERSION }
    const outcome = await Promise.race([
      after.startDisposableSession({ threadSlug: "meanwhile", sessionId: "meanwhile-session", cwd: h.dir, ephemeral: false }).then(() => "started" as const),
      new Promise<"held">((resolve) => { setTimeout(() => resolve("held"), 3_000).unref?.() }),
    ])
    assert.equal(outcome, "started", "a new thread starts at once on the build already running")
    assert.equal(h.processes.length, 2, "and nothing was replaced while the turn was in flight")
    assert.equal(h.processes[1]!.killed, false)

    // The turn ends: that is the idle boundary the replacement was waiting for.
    h.processes[1]!.completeActiveTurn(binding.codexThreadId, turnId)
    await waitFor(() => events(h, "pin-moved").length === 1, "the replacement at the idle boundary", 1_000)
    assert.deepEqual(events(h, "pin-moved"), [{ event: "pin-moved", previous: OLD_PIN }])
    assert.equal(h.processes.length, 3)
    assert.equal(h.processes[1]!.killed, true, "the old app-server is gone")
    assert.equal((events(h, "connected").at(-1) as { version?: string }).version, CODEX_APP_SERVER_SUPPORTED_VERSION, "and the one in its place is on the pin")

    // The thread carries on there, and an app-server on the pin is left alone.
    await after.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "And then" })
    assert.ok(h.processes[2]!.clientRequests.some((message) => message.method === "thread/resume"))
    assert.ok(h.processes[2]!.clientRequests.some((message) => message.method === "turn/start"))
    assert.equal(h.processes.length, 3, "no further churn")
  } finally { h.close() }
})

test("an older app-server is not replaced while a background command is still running in it", async () => {
  type Plan = { generation: string; reattached: boolean; droppedWhileDetached: number; version: string; runtimeLeased?: boolean }
  let plan: Plan = { generation: "gen-A", reattached: false, droppedWhileDetached: 0, version: OLD_PIN }
  const h = scriptedHostHarness(() => plan, BETWEEN)
  try {
    const before = h.newBridge()
    const { binding, terminal } = await threadWithBackgroundExec(h, before, "bg-pin")
    before.close()

    plan = { generation: "gen-A", reattached: true, droppedWhileDetached: 1, version: OLD_PIN, runtimeLeased: true }
    h.backgroundTerminals({ [binding.codexThreadId]: [terminal] })
    const after = h.newBridge()
    await after.warmUp()
    assert.equal(after.backgroundExecs(binding.threadSlug, binding.sessionId).length, 1, "control: the command is known to be running")

    plan = { generation: "gen-B", reattached: false, droppedWhileDetached: 0, version: CODEX_APP_SERVER_SUPPORTED_VERSION }
    await after.startDisposableSession({ threadSlug: "bg-other", sessionId: "bg-other-session", cwd: h.dir, ephemeral: false })
    assert.equal(h.processes.length, 2, "no turn is in flight, and the app-server holding the command is still not replaced")
    assert.deepEqual(events(h, "pin-moved"), [])

    // The command ends. The next piece of work finds nothing in the way.
    h.processes[1]!.notify("item/completed", {
      item: { type: "commandExecution", id: "exec-item-1", command: "sleep 811", processId: "4242", status: "completed", exitCode: 0 },
      threadId: binding.codexThreadId,
      turnId: "codex-turn-ended",
      completedAtMs: Date.parse("2026-07-13T12:00:01.000Z"),
    })
    await waitFor(() => after.backgroundExecs(binding.threadSlug, binding.sessionId).length === 0, "the command's end")
    await after.startDisposableSession({ threadSlug: "bg-later", sessionId: "bg-later-session", cwd: h.dir, ephemeral: false })
    assert.equal(h.processes.length, 3)
    assert.deepEqual(events(h, "pin-moved"), [{ event: "pin-moved", previous: OLD_PIN }])
  } finally { h.close() }
})

// Codex starts helpers out of its own version directory long after boot, and a server's boot sweeps
// every directory its pin superseded that nobody leased. An app-server with no lease may be running
// out of a directory that is gone, so it is restarted at once, which is what every older one got.
test("an older app-server with no lease on its files is restarted at once, as before", async () => {
  const plans = [
    { generation: "gen-A", reattached: true, droppedWhileDetached: 0, version: OLD_PIN },
    { generation: "gen-B", reattached: false, droppedWhileDetached: 0, version: CODEX_APP_SERVER_SUPPORTED_VERSION },
  ]
  let attachment = 0
  const h = scriptedHostHarness(() => plans[Math.min(attachment++, plans.length - 1)]!, BETWEEN)
  try {
    const bridge = h.newBridge()
    await bridge.startDisposableSession({ threadSlug: "unleased", sessionId: "unleased-session", cwd: h.dir, ephemeral: false })
    assert.deepEqual(events(h, "version-rejected"), [{ event: "version-rejected", expected: CODEX_APP_SERVER_SUPPORTED_VERSION, received: OLD_PIN }])
    assert.equal(events(h, "daemon-reforked").length, 1)
    assert.deepEqual(events(h, "version-behind"), [])
    assert.equal(h.processes.length, 2)
    assert.ok(h.processes[1]!.clientRequests.some((message) => message.method === "thread/start"), "and the work runs on its replacement")
  } finally { h.close() }
})

// A new app-server is started on the pin, so one that reports an older build anyway is what this
// machine starts. Replacing it would start the same build again, once per piece of work, forever.
test("a freshly started app-server that is behind the pin runs, and is never replaced for it", async () => {
  const h = scriptedHostHarness(() => ({ generation: "gen-A", reattached: false, droppedWhileDetached: 0, version: OLD_PIN }), BETWEEN)
  try {
    const bridge = h.newBridge()
    const binding = await bridge.startDisposableSession({ threadSlug: "fresh-behind", sessionId: "fresh-behind-session", cwd: h.dir, ephemeral: false })
    await bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "one" })
    h.processes[0]!.completeActiveTurn()
    await waitFor(() => bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "turn completed")
    await bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "two" })
    assert.equal(h.processes.length, 1)
    assert.deepEqual(events(h, "version-behind"), [{ event: "version-behind", expected: CODEX_APP_SERVER_SUPPORTED_VERSION, received: OLD_PIN, replaceAtIdle: false }])
    assert.deepEqual(events(h, "pin-moved"), [])
  } finally { h.close() }
})

// ---- a refusal says so --------------------------------------------------------------------------------
// A request the bridge could not parse was answered `-32602` with nothing logged, and a notification was
// dropped on a bare `return`, so a key codex added to a strict schema looked exactly like codex never
// sending the message. Two approval schemas refused everything the pinned binary sends for 17 releases
// that way.

test("a request the bridge cannot read is refused with where it stopped fitting, and never a value", async () => {
  const h = harness()
  try {
    const binding = await h.bridge.startDisposableSession({ threadSlug: "loud", sessionId: "loud-session", cwd: h.dir })
    const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Run it" })
    const process = h.processes[0]!
    process.request("grew-a-key", "item/commandExecution/requestApproval", commandParams(binding.codexThreadId, turnId, {
      addedByCodex: "value-that-must-not-be-logged",
      commandActions: [{ type: "unknown", command: "ls", alsoNew: 1 }],
    }))
    await waitFor(() => process.clientResponses.some((message) => message.id === "grew-a-key"), "the refusal")
    const response = process.clientResponses.find((message) => message.id === "grew-a-key") as { error?: { code?: number } }
    assert.equal(response.error?.code, -32602)
    assert.deepEqual(events(h, "request-rejected"), [{
      event: "request-rejected",
      method: "item/commandExecution/requestApproval",
      code: -32602,
      issues: ["commandActions.0: unrecognized alsoNew", "(params): unrecognized addedByCodex"],
    }])
    assert.equal(JSON.stringify(h.diagnostics).includes("value-that-must-not-be-logged"), false)
    assert.equal(JSON.stringify(h.diagnostics).includes("secret-that-must-not-be-journaled"), false, "nor the command")
    assert.equal(h.interactions.listPending({ projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }).length, 0)
  } finally { h.close() }
})

// `kind` says what is under review. The card reads "run a command", so input for a terminal that is
// already running and a managed checkpoint are refused by name instead of being drawn under it.
test("a command approval is drawn for a command, and refused by name for terminal input", async () => {
  const h = harness()
  try {
    const binding = await h.bridge.startDisposableSession({ threadSlug: "kinds", sessionId: "kinds-session", cwd: h.dir })
    const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Run it" })
    const process = h.processes[0]!
    const scope = { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }

    process.request("stdin", "item/commandExecution/requestApproval", commandParams(binding.codexThreadId, turnId, { kind: "writeStdin", itemId: "item-stdin" }))
    await waitFor(() => process.clientResponses.some((message) => message.id === "stdin"), "the refusal")
    assert.equal((process.clientResponses.find((message) => message.id === "stdin") as { error?: { code?: number } }).error?.code, -32601)
    assert.deepEqual(events(h, "request-rejected"), [{ event: "request-rejected", method: "item/commandExecution/requestApproval", code: -32601 }])
    assert.equal(h.interactions.listPending(scope).length, 0)

    process.request("command", "item/commandExecution/requestApproval", commandParams(binding.codexThreadId, turnId))
    await waitFor(() => h.interactions.listPending(scope).length === 1, "the command's card")
    assert.equal(events(h, "request-rejected").length, 1, "the shape the pinned binary sends is read")
  } finally { h.close() }
})

test("a notification the bridge cannot read is reported once per method, and dropped", async () => {
  const h = harness()
  try {
    const binding = await h.bridge.startDisposableSession({ threadSlug: "unread", sessionId: "unread-session", cwd: h.dir })
    const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Work" })
    const process = h.processes[0]!
    for (let i = 0; i < 3; i++) process.notify("turn/completed", { threadId: binding.codexThreadId, turn: { id: turnId }, addedByCodex: "value-that-must-not-be-logged" })
    await waitFor(() => events(h, "notification-unparsed").length > 0, "the report")
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(events(h, "notification-unparsed"), [{ event: "notification-unparsed", method: "turn/completed", issues: ["(params): unrecognized addedByCodex"] }])
    assert.equal(JSON.stringify(h.diagnostics).includes("value-that-must-not-be-logged"), false)
    assert.equal(h.bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId, turnId, "which is what it costs: the turn still reads as running")

    // A different method is its own report, and one that parses is still handled.
    process.notify("turn/started", { threadId: binding.codexThreadId })
    process.completeActiveTurn()
    await waitFor(() => h.bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "the readable completion")
    assert.deepEqual(events(h, "notification-unparsed").map((event) => event.method), ["turn/completed", "turn/started"])
  } finally { h.close() }
})

// What is still refused, in the shape codex 0.167.0 really sends for one untrusted command (captured
// 2026-11-07, re-typed here with made-up values). Among the choices is a structured one that applies a
// policy amendment, and Frizz has no decision that sends it back, so the menu is refused whole rather
// than drawn short. This is the open half of the Codex approval cards: reading the request is fixed,
// answering this one is a product decision (codex-protocol-conformance.test.ts, REFUSED_ON_PURPOSE).
test("the pinned binary's command approval that offers a policy amendment is refused, and the refusal names the choice", async () => {
  const h = harness()
  try {
    const binding = await h.bridge.startDisposableSession({ threadSlug: "amend", sessionId: "amend-session", cwd: h.dir })
    const { turnId } = await h.bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Touch a file" })
    const process = h.processes[0]!
    process.request("as-sent", "item/commandExecution/requestApproval", {
      kind: "command",
      threadId: binding.codexThreadId,
      turnId,
      itemId: "item-as-sent",
      startedAtMs: Date.parse("2026-07-13T12:00:00.000Z"),
      environmentId: "local",
      command: "/bin/zsh -lc 'touch /tmp/example'",
      cwd: "/tmp/project",
      commandActions: [{ type: "unknown", command: "touch /tmp/example" }],
      proposedExecpolicyAmendment: ["touch", "/tmp/example"],
      availableDecisions: ["accept", { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["touch", "/tmp/example"] } }, "cancel"],
    })
    await waitFor(() => process.clientResponses.some((message) => message.id === "as-sent"), "the refusal")
    assert.deepEqual(events(h, "request-rejected"), [{
      event: "request-rejected",
      method: "item/commandExecution/requestApproval",
      code: -32602,
      issues: ["availableDecisions.1: invalid_type"],
    }])
    assert.equal(h.interactions.listPending({ projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }).length, 0)
  } finally { h.close() }
})

// ---- The project's app-server: started for a thread's work, stopped once nothing needs it ----------
//
// It is detached so a turn outlives a Frizz restart, which also left nothing to end it: on 2026-12-17 the
// maintainer's Mac held 23, up to five days old, 9 of them in projects that had never run a Codex thread
// (the prompt box's skills and MCP readings started those). These pin both halves of the category: no
// app-server starts without a thread that needs it, and none outlives the last thing running in it.

const IDLE_HOUR = 60 * 60_000

function lifetimeHarness(options: { running?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "frizz-codex-lifetime-"))
  const db = new Database(join(dir, "ui.db"))
  db.pragma("journal_mode = WAL")
  let clockMs = Date.parse("2026-12-17T10:00:00.000Z")
  let messageId = 0
  const diagnostics: unknown[] = []
  const interactions = createInteractionStore(db, { projectId: "project-1", now: () => new Date(clockMs), id: () => `interaction-${++messageId}` })
  /** The project's long-lived app-servers, in the order the bridge started them. */
  const servers: FakeAppServerProcess[] = []
  /** The children started for one reading each. */
  const readings: FakeAppServerProcess[] = []
  const stops: number[] = []
  let running = options.running ?? false
  let stopGate: Promise<void> | undefined
  const bridges: CodexAppServerBridge[] = []
  const newBridge = () => {
    const bridge = new CodexAppServerBridge({
      projectId: "project-1",
      projectDir: dir,
      db,
      interactions,
      codexBin: "/opt/codex",
      host: async (hostOptions) => {
        const server = new FakeAppServerProcess()
        servers.push(server)
        running = true
        return { process: server, generation: `generation-${servers.length}`, reattached: false, daemonPid: 4242, droppedWhileDetached: 0, authAccountId: hostOptions.authAccountId }
      },
      readingHost: async () => {
        const child = new FakeAppServerProcess()
        readings.push(child)
        return { process: child, generation: `reading-${readings.length}`, reattached: false, daemonPid: 4343, droppedWhileDetached: 0 }
      },
      appServerRunning: () => running,
      stopAppServer: async () => {
        stops.push(clockMs)
        await stopGate
        running = false
      },
      now: () => new Date(clockMs),
      id: () => `client-message-${++messageId}`,
      requestTimeoutMs: 1_000,
      executionHealth: new CodexExecutionHealth("darwin", async () => true),
      diagnostic: (event) => diagnostics.push(event),
      codexAuthAccountId: () => undefined,
    })
    bridges.push(bridge)
    return bridge
  }
  return {
    dir,
    interactions,
    servers,
    readings,
    stops,
    diagnostics,
    newBridge,
    advance(ms: number) { clockMs += ms },
    setRunning(value: boolean) { running = value },
    holdStop(gate: Promise<void>) { stopGate = gate },
    close() {
      for (const bridge of bridges.reverse()) bridge.close()
      interactions.dispose()
      db.close()
    },
  }
}

test("a reading never starts the project's app-server: a child answers it and is ended", async () => {
  const h = lifetimeHarness()
  try {
    const bridge = h.newBridge()
    const skills = await bridge.listSkillsForCwd(h.dir)
    assert.equal(skills[0]?.name, "frizz-stack")
    assert.deepEqual(await bridge.listMcpServers(), [{ name: "linear", remote: false, tools: 2, status: "connected" }])
    // Nothing is running to bring level with the config, so nothing is started to reload it.
    await bridge.reloadMcpServers()
    assert.equal(h.servers.length, 0, "no reading started the project's app-server")
    assert.equal(h.readings.length, 2)
    await waitFor(() => h.readings.every((child) => child.killed), "each reading's child to end")

    // Once a thread holds the app-server open, it answers readings itself.
    const binding = await bridge.startDisposableSession({ threadSlug: "reader", sessionId: "reader-session", cwd: h.dir, ephemeral: false })
    await bridge.listSkills(binding.threadSlug, binding.sessionId)
    await bridge.reloadMcpServers()
    assert.equal(h.readings.length, 2)
    assert.deepEqual(h.servers[0]!.clientRequests.map((request) => request.method).filter((method) => method === "skills/list" || method === "config/mcpServer/reload"), ["skills/list", "config/mcpServer/reload"])
  } finally { h.close() }
})

test("a boot starts no app-server it does not need, and stops one that serves no Codex thread", async () => {
  // An app-server an older release started for a reading, in a project with no Codex thread: stopped.
  const h = lifetimeHarness({ running: true })
  try {
    await h.newBridge().warmUp()
    assert.equal(h.stops.length, 1)
    assert.equal(h.servers.length, 0)
    assert.deepEqual(events({ diagnostics: h.diagnostics }, "app-server-retired"), [{ event: "app-server-retired", reason: "unused" }])

    // A thread at rest whose app-server has gone (the Mac restarted): nothing to rejoin or recover.
    const first = h.newBridge()
    const resting = await first.startDisposableSession({ threadSlug: "resting", sessionId: "resting-session", cwd: h.dir, ephemeral: false })
    first.close()
    h.setRunning(false)
    await h.newBridge().warmUp()
    assert.equal(h.servers.length, 1, "a resting thread starts nothing at boot")

    // A thread whose turn died with its app-server is recovered, which needs one.
    const second = h.newBridge()
    await second.startTurn({ threadSlug: resting.threadSlug, sessionId: resting.sessionId, text: "Work" })
    second.close()
    h.setRunning(false)
    await h.newBridge().warmUp()
    assert.equal(h.servers.length, 3)
    assert.ok(h.servers[2]!.clientRequests.some((request) => request.method === "turn/start"), "the interrupted turn is auto-resumed")
  } finally { h.close() }
})

test("the app-server is stopped once nothing has run in it for the idle hour, and the next turn starts a new one", async () => {
  const h = lifetimeHarness()
  try {
    const bridge = h.newBridge()
    const binding = await bridge.startDisposableSession({ threadSlug: "idle", sessionId: "idle-session", cwd: h.dir, ephemeral: false })
    const input = { threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Work" }
    await bridge.startTurn(input)
    h.advance(2 * IDLE_HOUR)
    assert.deepEqual(await bridge.retireIfIdle(IDLE_HOUR), { retired: false, heldBy: "turn-in-flight" })

    h.servers[0]!.completeActiveTurn()
    await waitFor(() => bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "the turn to end")
    h.advance(IDLE_HOUR - 1)
    assert.deepEqual(await bridge.retireIfIdle(IDLE_HOUR), { retired: false, heldBy: "not-idle-long-enough" })
    assert.equal(h.stops.length, 0)
    h.advance(1)
    assert.deepEqual(await bridge.retireIfIdle(IDLE_HOUR), { retired: true, idleMs: IDLE_HOUR })
    assert.equal(h.stops.length, 1)
    assert.equal(h.servers[0]!.killed, true)
    assert.equal(bridge.binding(binding.threadSlug, binding.sessionId)?.state, "detached")
    assert.deepEqual(await bridge.retireIfIdle(IDLE_HOUR), { retired: false, heldBy: "not-connected" })

    // A reading while it is stopped starts nothing either.
    await bridge.listSkills(binding.threadSlug, binding.sessionId)
    assert.equal(h.servers.length, 1)

    const next = await bridge.followUp({ ...input, text: "Again" })
    assert.equal(next.mode, "start")
    assert.equal(h.servers.length, 2, "the next turn starts a new app-server")
    const resumed = h.servers[1]!.clientRequests.find((request) => request.method === "thread/resume")
    assert.equal((resumed?.params as { threadId?: string } | undefined)?.threadId, binding.codexThreadId)
    assert.equal(bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId, next.turnId)
  } finally { h.close() }
})

test("a background command, an approval or an MCP sign-in holds the app-server however long it has been idle", async () => {
  const h = lifetimeHarness()
  try {
    const bridge = h.newBridge()
    const binding = await bridge.startDisposableSession({ threadSlug: "held", sessionId: "held-session", cwd: h.dir, ephemeral: false })
    const { turnId } = await bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Run it in the background" })
    const server = h.servers[0]!
    server.notify("item/started", {
      item: { type: "commandExecution", id: "exec-item-1", command: "sleep 811", processId: "4242", status: "inProgress", exitCode: null },
      threadId: binding.codexThreadId,
      turnId,
      startedAtMs: Date.parse("2026-12-17T10:00:00.000Z"),
    })
    await waitFor(() => bridge.backgroundExecs(binding.threadSlug, binding.sessionId).length === 1, "the command to be seen")
    server.completeActiveTurn()
    await waitFor(() => bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "the turn to end")
    h.advance(3 * IDLE_HOUR)
    assert.deepEqual(await bridge.retireIfIdle(IDLE_HOUR), { retired: false, heldBy: "background-command" })
    server.notify("item/completed", {
      item: { type: "commandExecution", id: "exec-item-1", command: "sleep 811", processId: "4242", status: "completed", exitCode: 0 },
      threadId: binding.codexThreadId,
      turnId,
      completedAtMs: Date.parse("2026-12-17T10:00:00.000Z"),
    })
    await waitFor(() => bridge.backgroundExecs(binding.threadSlug, binding.sessionId).length === 0, "the command to end")

    const approval = h.interactions.create(InteractionRequest.parse({
      protocolVersion: 1,
      contentFormat: "plain-text",
      provider: { kind: "codex", version: CODEX_APP_SERVER_SUPPORTED_VERSION },
      source: { kind: "runtime", id: "runtime-1", label: "Codex" },
      owner: { projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId, turnId, itemId: "item-1", sessionEpoch: 1, capabilityRevision: 1 },
      providerRequestId: "provider-request-1",
      allowedDecisions: [
        { id: "approve-once", semantic: "approve", label: "Approve once" },
        { id: "deny", semantic: "deny", label: "Deny" },
        { id: "cancel", semantic: "cancel", label: "Cancel" },
      ],
      payload: { kind: "command-approval", title: "Command approval", command: { summary: "Run tests", preview: "npm test", redacted: true } },
      expiresAt: null,
    }))
    h.advance(3 * IDLE_HOUR)
    assert.deepEqual(await bridge.retireIfIdle(IDLE_HOUR), { retired: false, heldBy: "awaiting-a-human" })
    assert.ok(h.interactions.withdraw({ projectId: "project-1", threadSlug: binding.threadSlug, sessionId: binding.sessionId }, approval.interaction.id))

    const stopListening = bridge.onMcpOAuthCompleted(() => undefined)
    h.advance(3 * IDLE_HOUR)
    assert.deepEqual(await bridge.retireIfIdle(IDLE_HOUR), { retired: false, heldBy: "mcp-sign-in" })
    stopListening()

    // Each look that found it held counts as activity, so the hour starts again from the last one.
    assert.deepEqual(await bridge.retireIfIdle(IDLE_HOUR), { retired: false, heldBy: "not-idle-long-enough" })
    h.advance(IDLE_HOUR)
    assert.deepEqual(await bridge.retireIfIdle(IDLE_HOUR), { retired: true, idleMs: IDLE_HOUR })
  } finally { h.close() }
})

test("an app-server that died mid-turn and was replaced by the next follow-up still retires once idle", async () => {
  const h = lifetimeHarness()
  try {
    const bridge = h.newBridge()
    const binding = await bridge.startDisposableSession({ threadSlug: "crashed", sessionId: "crashed-session", cwd: h.dir, ephemeral: false })
    await bridge.startTurn({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Work" })
    h.servers[0]!.disconnect()
    await waitFor(() => bridge.binding(binding.threadSlug, binding.sessionId)?.state === "detached", "the crash to detach the thread")
    // The follow-up's connect finds the dead turn and records it for a boot recovery that never comes.
    await bridge.followUp({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Carry on" })
    h.servers[1]!.completeActiveTurn()
    await waitFor(() => bridge.binding(binding.threadSlug, binding.sessionId)?.currentTurnId === null, "the turn to end")
    h.advance(IDLE_HOUR)
    assert.deepEqual(await bridge.retireIfIdle(IDLE_HOUR), { retired: true, idleMs: IDLE_HOUR })
  } finally { h.close() }
})

test("a turn asked for while the app-server is being stopped waits until it has gone", async () => {
  const h = lifetimeHarness()
  try {
    const bridge = h.newBridge()
    const binding = await bridge.startDisposableSession({ threadSlug: "race", sessionId: "race-session", cwd: h.dir, ephemeral: false })
    let release!: () => void
    h.holdStop(new Promise<void>((resolve) => { release = resolve }))
    h.advance(IDLE_HOUR)
    const retiring = bridge.retireIfIdle(IDLE_HOUR)
    const turn = bridge.followUp({ threadSlug: binding.threadSlug, sessionId: binding.sessionId, text: "Now" })
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(h.servers.length, 1, "no replacement binds the socket path while the old app-server is still going")
    release()
    assert.deepEqual(await retiring, { retired: true, idleMs: IDLE_HOUR })
    await turn
    assert.equal(h.servers.length, 2)
  } finally { h.close() }
})

// The structural half: every way into the app-server is named here with the thread work it serves. A
// new method that calls ensureConnected or ensureCurrentAuth fails this until it is listed, which is
// the moment to ask whether it needs the project's app-server at all or is a reading (withReading).
test("only a thread's work can start the project's app-server", () => {
  const source = readFileSync(new URL("./codex-app-server.ts", import.meta.url), "utf8")
  const body = source.slice(source.indexOf("export class CodexAppServerBridge"))
  const heads = [...body.matchAll(/^  (?:(?:private|public|protected) )?(?:static )?(?:readonly )?(?:async )?(\w+)\s*(?:<[^>]*>)?\(/gmu)]
  const starters = heads.flatMap((head, index) => {
    const method = body.slice(head.index, heads[index + 1]?.index ?? body.length)
    return /this\.(?:ensureConnected|ensureCurrentAuth)\(/u.test(method) ? [head[1]!] : []
  })
  const THREAD_WORK: Record<string, string> = {
    startDisposableSession: "a new thread",
    rebindOwnedSession: "a thread's resume",
    adoptExternalRollout: "a thread moving onto the app-server",
    startTurn: "a turn",
    steerTurn: "a turn",
    interruptTurn: "a turn (the router asks only while one is live)",
    compactThread: "a compaction, which runs as a turn",
    startMcpOAuthLogin: "a sign-in the app-server must stay up to hear the end of",
    reloadMcpServers: "threads already running, and only while an app-server is",
    warmUp: "rejoining a running app-server, or recovering a turn that died with one",
    ensureCurrentAuth: "the turn that asked for it",
    replaceAppServerAtIdle: "replacing a running app-server with one the turns need",
    terminateBackgroundExec: "a background command, which is running in it",
    setSandbox: "a thread's permission change",
  }
  assert.deepEqual(starters.sort(), Object.keys(THREAD_WORK).sort())
})
