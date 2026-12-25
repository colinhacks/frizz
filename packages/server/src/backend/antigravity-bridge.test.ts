import { test } from "node:test"
import assert from "node:assert/strict"
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import Database from "../sqlite.ts"
import { createInteractionStore, type InteractionStore } from "../interaction-store.ts"
import { newTailState } from "../tailer.ts"
import { daemonAcpHost, liveAcpDaemonRecord, liveAcpDaemonSessionIds, stopAcpDaemon } from "./acp-host.ts"
import { spawnAcpChild } from "./acp-rpc.ts"
import { parseAcpRecord, type AcpRecord } from "./acp-transcript.ts"
import { createAntigravityBridge, runAntigravityUsage, type AntigravityBridge } from "./antigravity-bridge.ts"
import { antigravityTranscriptPath, createAntigravityBackend, projectAntigravityTranscript } from "./antigravity-transcript.ts"
import { AntigravitySwitchBlocked } from "./antigravity-switch.ts"
import { opencodeToolCards } from "../transcript.ts"

// The bridge against a fake `agy` that speaks the measured dialect over REAL stdio (and, where it says
// so, through the REAL detached daemon), with a REAL InteractionStore. What the tailer folds and the
// drawer projects is read back from the transcript file the bridge wrote. The same scenarios run against
// the real CLI in `_live_antigravity.mts`.

const FAKE = fileURLToPath(new URL("./antigravity.fixtures/fake-agy.mjs", import.meta.url))

interface Rig { bridge: AntigravityBridge; stateDir: string; store: InteractionStore; log: string; status: number; diagnostics: string[]; pinned: string[]; contractModes: (string | null)[] }

interface RigOptions {
  mode?: string; daemon?: boolean; stateDir?: string; installed?: boolean; quietMs?: number; idleMs?: number; cancelWaitMs?: number; contract?: string
  accountDir?: () => Promise<string | null | undefined>
  hasLiveChildren?: (pid: number) => boolean | undefined
  liveSubAgents?: (threadSlug: string, sessionId: string) => boolean | undefined
  now?: () => Date
  /** The store in a file under the state directory, as the server's is: a second rig on the same
   *  directory reads what the first one journaled. */
  persistentStore?: boolean
}

function rig(opts: RigOptions = {}): Rig {
  const stateDir = opts.stateDir ?? mkdtempSync(join(tmpdir(), "agy-bridge-"))
  const log = join(stateDir, "agy-frames.jsonl")
  const store = createInteractionStore(new Database(opts.persistentStore ? join(stateDir, "interactions.db") : ":memory:"), { projectId: "proj-1" })
  const r: Rig = { stateDir, store, log, status: 0, diagnostics: [], pinned: [], contractModes: [], bridge: undefined as unknown as AntigravityBridge }
  // The fake is "installed" as a node script: every launch is `node fake-agy.mjs <agy's own arguments>`.
  const asNode = <T extends { command: string; args: readonly string[] }>(o: T): T => ({ ...o, command: process.execPath, args: [FAKE, ...o.args] })
  r.bridge = createAntigravityBridge({
    projectId: "proj-1",
    stateDir,
    accountDir: opts.accountDir,
    ...(opts.hasLiveChildren ? { hasLiveChildren: opts.hasLiveChildren } : {}),
    ...(opts.liveSubAgents ? { liveSubAgents: opts.liveSubAgents } : {}),
    ...(opts.now ? { now: opts.now } : {}),
    interactions: store,
    env: { ...process.env, FAKE_AGY_MODE: opts.mode ?? "", FAKE_AGY_LOG: log, FAKE_AGY_USAGE_FAIL: join(stateDir, "usage-fails") },
    bin: () => (opts.installed === false ? undefined : "/fake/bin/agy"),
    spawn: (o) => spawnAcpChild(asNode(o)),
    runUsage: (o) => runAntigravityUsage(asNode(o)),
    // The production transport: a REAL detached daemon per session. Without it, a plain child.
    ...(opts.daemon ? { host: (o) => daemonAcpHost(asNode(o)) } : {}),
    contractFor: (_slug, _sessionId, profile) => { r.contractModes.push(profile.permissionMode); return opts.contract ?? "THE CONTRACT" },
    onStatusChange: () => { r.status++ },
    onSessionPinned: ({ agySessionId }) => { r.pinned.push(agySessionId) },
    onDiagnostic: (d) => { if (d.kind !== "stderr") r.diagnostics.push(`${d.kind}: ${d.message}`) },
    flushMs: 20,
    quietMs: opts.quietMs ?? 150,
    ...(opts.idleMs ? { idleMs: opts.idleMs } : {}),
    ...(opts.cancelWaitMs ? { cancelWaitMs: opts.cancelWaitMs } : {}),
    initializeTimeoutMs: 5_000,
  })
  return r
}

/** `shutdown()` DETACHES from a daemon (that is its point), so a test ends its daemons itself. */
async function teardown(r: Rig): Promise<void> {
  await r.bridge.shutdown()
  for (const sessionId of liveAcpDaemonSessionIds(r.stateDir)) await stopAcpDaemon(r.stateDir, sessionId)
  rmSync(r.stateDir, { recursive: true, force: true })
}

const records = (r: Rig, sessionId = "s1"): AcpRecord[] =>
  readFileSync(antigravityTranscriptPath(r.stateDir, sessionId), "utf8").split("\n").map(parseAcpRecord).filter((x): x is AcpRecord => x !== undefined)
const kinds = (r: Rig, sessionId = "s1"): string[] => records(r, sessionId).map((x) => x.kind)
const frames = (r: Rig): any[] => readFileSync(r.log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
const sent = (r: Rig, method: string): any[] => frames(r).filter((f) => f.method === method)

async function until(what: string, check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const t0 = Date.now()
  while (!check()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`)
    await new Promise((res) => setTimeout(res, 15))
  }
}
const sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms))
const count = (r: Rig, kind: string): number => kinds(r).filter((k) => k === kind).length
const finalTexts = (r: Rig): Array<string | undefined> => records(r).filter((x) => x.kind === "turn-end").map((x) => (x as { finalText?: string }).finalText)
const untilIdle = (r: Rig, sessionId = "s1", slug = "t1") => until("the turn to end", () => r.bridge.turnLiveness(slug, sessionId)?.turnActive !== true)
const untilTurn = (r: Rig, sessionId = "s1", slug = "t1") => until("a turn to start", () => r.bridge.turnLiveness(slug, sessionId)?.turnActive === true)

const scope = { projectId: "proj-1", threadSlug: "t1", sessionId: "s1" }
async function card(r: Rig) {
  await until("a card", () => r.store.listPending(scope).length > 0)
  return r.store.listPending(scope)[0]!
}

const base = { threadSlug: "t1", sessionId: "s1" }

test("antigravity-bridge: a dispatch appends the contract as a system prompt, applies the profile, and writes a foldable transcript", async () => {
  const r = rig({ daemon: true })
  try {
    const info = await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, modelId: "gem-flash", effort: "low", permissionMode: "acceptEdits", prompt: "ORIENTATION\n\nSay hi", userText: "Say hi" })
    assert.match(info.agySessionId, /^agy_/)
    assert.deepEqual({ version: info.version, model: info.model, effort: info.effort, mode: info.mode }, { version: "9.9.9", model: "gem-flash", effort: "low", mode: "accept-edits" })
    await untilIdle(r)

    // What reached the agent: the contract in the session's system prompt and NOT in the prompt, the form
    // capability that turns `ask_question` into a request, and the profile as session options.
    assert.deepEqual(frames(r)[0], { argv: ["acp"] }, "no bypass flag outside bypass")
    assert.deepEqual(sent(r, "initialize")[0].params.clientCapabilities.elicitation, { form: {} })
    assert.deepEqual(sent(r, "session/new")[0].params._meta, { antigravity: { systemPrompt: { append: "THE CONTRACT" } } })
    assert.deepEqual(r.contractModes, ["acceptEdits"], "the contract is asked for with the mode the session opens on")
    assert.deepEqual(sent(r, "session/set_config_option").map((f) => [f.params.configId, f.params.value]), [["thought_level", "low"], ["mode", "accept-edits"]], "the default model is not asked for again")
    assert.deepEqual(sent(r, "session/prompt")[0].params.prompt, [{ type: "text", text: "ORIENTATION\n\nSay hi" }])

    const recs = records(r)
    assert.deepEqual(recs.map((x) => x.kind), ["acp-session", "user-message", "turn-start", "reasoning", "tool-call", "tool-result", "assistant-text", "context-usage", "turn-end"])
    assert.equal((recs[1] as { text: string }).text, "Say hi", "the transcript records what the human wrote")
    assert.equal((recs[3] as { text: string }).text, "thinking about it")
    // The tool call is written in the vocabulary Frizz's cards are built from, and the result is the
    // command's own output with agy's report header and CRLFs gone. A repeated closing frame adds nothing.
    assert.deepEqual({ name: (recs[4] as any).name, input: (recs[4] as any).input }, { name: "Bash", input: { command: "echo hi", description: "Saying hi" } })
    assert.equal((recs[5] as { text: string }).text, "hi\n")
    assert.equal((recs[8] as { finalText?: string }).finalText, "PONG")

    // The fold the tailer runs, and the drawer.
    const raw = readFileSync(antigravityTranscriptPath(r.stateDir, "s1"), "utf8")
    const state = newTailState("t1", "s1", "/x")
    const backend = createAntigravityBackend({ stateDir: r.stateDir })
    for (const line of raw.split("\n")) backend.foldLine(state, line)
    assert.equal(state.turn, "idle")
    assert.equal(state.lastAssistant, "PONG")
    assert.equal(state.model, "gem-flash")
    const messages = projectAntigravityTranscript(raw, "antigravity:s1", opencodeToolCards)
    assert.deepEqual(messages.map((m) => m.role), ["user", "assistant", "assistant"])
    const tool = messages.flatMap((m) => m.tools)[0]!
    assert.equal(tool.name, "Bash")
    assert.equal(tool.status, "completed")
    assert.deepEqual(r.bridge.commands("t1", "s1").map((c) => c.name), ["compact", "usage"], "the agent's slash commands are the thread's")
    assert.ok(r.status >= 2, "the board heard the turn start and end")
  } finally { await teardown(r) }
})

test("antigravity-bridge: bypass is a launch flag, and the session under it stays on the default mode", async () => {
  const r = rig()
  try {
    const info = await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, permissionMode: "bypassPermissions", prompt: "go", userText: "go" })
    await untilIdle(r)
    assert.deepEqual(frames(r)[0], { argv: ["acp", "--dangerously-skip-permissions"] })
    // The contract is asked for with the mode the session opens on, the only one that teaches monitors.
    assert.deepEqual(r.contractModes, ["bypassPermissions"])
    assert.equal(info.mode, "default")
    assert.deepEqual(sent(r, "session/set_config_option"), [], "nothing to change: the default model, its default level, the default mode")
  } finally { await teardown(r) }
})

test("antigravity-bridge: a thinking level is not asked of a model that takes none, and a refused one is noted", async () => {
  const r = rig()
  try {
    const info = await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, modelId: "third-party", effort: "high", prompt: "go", userText: "go" })
    await untilIdle(r)
    assert.deepEqual({ model: info.model, effort: info.effort }, { model: "third-party", effort: undefined })
    assert.deepEqual(sent(r, "session/set_config_option").map((f) => f.params.configId), ["model"])

    const refused = await r.bridge.setProfile("t1", "s1", { modelId: "gem-flash", effort: "xhigh" })
    assert.deepEqual(refused, { applied: true, model: "gem-flash", effort: "high" }, "the session runs on what the agent kept")
    const note = records(r).filter((x) => x.kind === "acp-note").at(-1) as { text: string }
    assert.match(note.text, /could not set the thinking level to xhigh .*not offered.*runs at high/)
  } finally { await teardown(r) }
})

test("antigravity-bridge: a follow-up sent mid-turn joins the turn, which ends when the last prompt returns", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, prompt: "SLOW", userText: "SLOW" })
    await until("the agent to speak", () => kinds(r).includes("assistant-text"))
    const steer = await r.bridge.followUp({ ...base, cwd: r.stateDir, text: "STOP_NOW please" })
    assert.deepEqual({ state: steer.state, resumed: steer.resumed }, { state: "steered", resumed: "live" })
    // The first prompt has returned (the fake answers it the moment it is steered), and the turn is still on.
    assert.equal(r.bridge.turnLiveness("t1", "s1")?.turnActive, true)
    await untilIdle(r)
    const recs = records(r)
    assert.equal(recs.filter((x) => x.kind === "turn-start").length, 1)
    assert.equal(recs.filter((x) => x.kind === "turn-end").length, 1)
    assert.deepEqual(recs.filter((x) => x.kind === "user-message").map((x) => (x as { text: string }).text), ["SLOW", "STOP_NOW please"])
    assert.equal((recs.at(-1) as { finalText?: string }).finalText, "STOPPED", "what was said before the steer is not the turn's answer")
    assert.equal(sent(r, "session/prompt").length, 2)
  } finally { await teardown(r) }
})

test("antigravity-bridge: stopping a turn cancels it and records the cancelled call", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, prompt: "SLOW", userText: "SLOW" })
    await until("the agent to speak", () => kinds(r).includes("assistant-text"))
    assert.deepEqual(await r.bridge.interruptTurn("t1", "s1"), { interrupted: true })
    assert.equal(r.bridge.turnLiveness("t1", "s1")?.turnActive, false)
    const recs = records(r)
    assert.equal((recs.find((x) => x.kind === "tool-result") as { cancelled?: boolean }).cancelled, true)
    const end = recs.findIndex((x) => x.kind === "turn-end")
    assert.equal((recs[end] as { successful: boolean }).successful, false)
    assert.equal((recs[end + 1] as { text: string }).text, "Turn cancelled.")
    assert.deepEqual(await r.bridge.interruptTurn("t1", "s1"), { interrupted: false }, "nothing is running now")
  } finally { await teardown(r) }
})

test("antigravity-bridge: work the agent starts by itself is a turn of its own, closed by silence after a usage reading", async () => {
  const r = rig({ quietMs: 120 })
  try {
    await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, prompt: "BACKGROUND", userText: "BACKGROUND" })
    await until("the first turn to end", () => kinds(r).includes("turn-end"))
    assert.equal((records(r).find((x) => x.kind === "tool-call") as any).input.run_in_background, true)
    assert.equal(kinds(r).includes("tool-result"), false, "the daemon command outlives the turn that started it")

    await untilTurn(r)
    assert.equal(r.bridge.turnLiveness("t1", "s1")?.autonomous, true)
    await untilIdle(r)
    const recs = records(r)
    const firstEnd = recs.findIndex((x) => x.kind === "turn-end")
    // The command's result lands with no turn open, where its call is; the agent SPEAKING is what opens one.
    assert.deepEqual(recs.slice(firstEnd + 1).map((x) => x.kind), ["tool-result", "user-message", "turn-start", "assistant-text", "context-usage", "turn-end"])
    assert.equal((recs[firstEnd + 1] as { text: string }).text, "late\n")
    const wake = recs[firstEnd + 2] as { text: string; synthetic?: boolean }
    assert.equal(wake.synthetic, true)
    assert.match(wake.text, /carried on by itself/)
    assert.deepEqual({ finalText: (recs.at(-1) as any).finalText, successful: (recs.at(-1) as any).successful }, { finalText: "The background command printed late.", successful: true })
  } finally { await teardown(r) }
})

test("antigravity-bridge: a plain frizzctl command is allowed without a card; anything else asks", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, permissionMode: "default", prompt: "RUN: frizzctl title 'Fix the lookup'", userText: "go" })
    await untilIdle(r)
    assert.equal(r.store.listPending(scope).length, 0)
    assert.deepEqual(frames(r).find((f) => f.permissionOutcome)?.permissionOutcome, { outcome: "selected", optionId: "allow" })

    await r.bridge.followUp({ ...base, cwd: r.stateDir, text: "RUN: frizzctl done && rm -rf build" })
    const pending = await card(r)
    assert.equal(pending.provider.kind, "antigravity")
    assert.equal(pending.payload.kind, "command-approval")
    assert.equal((pending.payload as { command: { preview: string } }).command.preview, "frizzctl done && rm -rf build")
    assert.deepEqual(pending.allowedDecisions.map((d) => [d.id, d.semantic]), [["accept", "approve"], ["decline", "deny"]])
    assert.equal(r.bridge.ownsInteraction(scope, pending.id), true)
    r.store.resolve(scope, { slug: "t1", sessionId: "s1", interactionId: pending.id, sessionEpoch: pending.owner.sessionEpoch, capabilityRevision: pending.owner.capabilityRevision, expectedRecordRevision: pending.recordRevision, responseId: "resp-1", decisionId: "decline" })
    await untilIdle(r)
    assert.deepEqual(frames(r).filter((f) => f.permissionOutcome).at(-1)?.permissionOutcome, { outcome: "selected", optionId: "deny" })
    assert.equal((records(r).at(-1) as { finalText?: string }).finalText, "DENIED")
    assert.equal((records(r).filter((x) => x.kind === "tool-result").at(-1) as { failed?: boolean }).failed, true)
  } finally { await teardown(r) }
})

test("antigravity-bridge: under Bypass, a call agy asks about anyway is approved without a card", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, permissionMode: "bypassPermissions", prompt: "RUN: ls -la", userText: "go" })
    await untilIdle(r)
    assert.equal(r.store.listPending(scope).length, 0)
    assert.deepEqual(frames(r).find((f) => f.permissionOutcome)?.permissionOutcome, { outcome: "selected", optionId: "allow" })
    assert.equal((records(r).at(-1) as { finalText?: string }).finalText, "ALLOWED")
  } finally { await teardown(r) }
})

test("antigravity-bridge: a message sent while a card is open waits for its answer, then joins the turn", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, permissionMode: "default", prompt: "RUN: ls -la", userText: "go" })
    const pending = await card(r)
    assert.equal((await r.bridge.followUp({ ...base, cwd: r.stateDir, text: "ECHO later" })).state, "steered")
    await sleep(100)
    assert.equal(sent(r, "session/prompt").length, 1, "nothing is sent while the agent waits on the card")
    assert.ok(records(r).some((x) => x.kind === "user-message" && (x as { text: string }).text === "ECHO later"), "the words are in the transcript at once")
    r.store.resolve(scope, { slug: "t1", sessionId: "s1", interactionId: pending.id, sessionEpoch: pending.owner.sessionEpoch, capabilityRevision: pending.owner.capabilityRevision, expectedRecordRevision: pending.recordRevision, responseId: "resp-1", decisionId: "accept" })
    await untilIdle(r)
    assert.deepEqual(sent(r, "session/prompt").map((f) => f.params.prompt[0].text), ["RUN: ls -la", "ECHO later"])
    assert.equal(count(r, "provider-error"), 0)
    // The fake finishes the call before the held words reach it, so they get an answer of their own.
    assert.deepEqual(finalTexts(r), ["ECHO later"])
  } finally { await teardown(r) }
})

test("antigravity-bridge: a held message the agent refuses because it asked again in between waits for that card too", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, permissionMode: "default", prompt: "RUN2: ls -la", userText: "go" })
    const first = await card(r)
    await r.bridge.followUp({ ...base, cwd: r.stateDir, text: "ECHO later" })
    r.store.resolve(scope, { slug: "t1", sessionId: "s1", interactionId: first.id, sessionEpoch: first.owner.sessionEpoch, capabilityRevision: first.owner.capabilityRevision, expectedRecordRevision: first.recordRevision, responseId: "resp-1", decisionId: "accept" })
    await until("the second card", () => r.store.listPending(scope).some((c) => c.id !== first.id))
    const second = r.store.listPending(scope)[0]!
    // The first call's closing frame released the words, and they reached the agent as it asked again.
    await until("the refused prompt", () => sent(r, "session/prompt").length === 2)
    await sleep(100)
    assert.equal(count(r, "provider-error"), 0, "a refusal on a card is not an error")
    r.store.resolve(scope, { slug: "t1", sessionId: "s1", interactionId: second.id, sessionEpoch: second.owner.sessionEpoch, capabilityRevision: second.owner.capabilityRevision, expectedRecordRevision: second.recordRevision, responseId: "resp-2", decisionId: "accept" })
    await until("the held message's answer", () => finalTexts(r).includes("ECHO later"))
    assert.deepEqual(sent(r, "session/prompt").map((f) => f.params.prompt[0].text), ["RUN2: ls -la", "ECHO later", "ECHO later"])
    assert.equal(count(r, "provider-error"), 0)
    assert.equal(records(r).filter((x) => x.kind === "user-message" && (x as { text: string }).text === "ECHO later").length, 1, "written once")
  } finally { await teardown(r) }
})

test("antigravity-bridge: a refusal that arrives after its card has closed sends the held message at once", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, permissionMode: "default", prompt: "RUN2: ls -la", userText: "go" })
    const first = await card(r)
    await r.bridge.followUp({ ...base, cwd: r.stateDir, text: "ECHO LATE" })
    r.store.resolve(scope, { slug: "t1", sessionId: "s1", interactionId: first.id, sessionEpoch: first.owner.sessionEpoch, capabilityRevision: first.owner.capabilityRevision, expectedRecordRevision: first.recordRevision, responseId: "resp-1", decisionId: "accept" })
    await until("the second card", () => r.store.listPending(scope).some((c) => c.id !== first.id))
    const second = r.store.listPending(scope)[0]!
    // Answered before the refusal of the words sent as the first card closed comes back.
    r.store.resolve(scope, { slug: "t1", sessionId: "s1", interactionId: second.id, sessionEpoch: second.owner.sessionEpoch, capabilityRevision: second.owner.capabilityRevision, expectedRecordRevision: second.recordRevision, responseId: "resp-2", decisionId: "accept" })
    await until("the held message's answer", () => finalTexts(r).includes("ECHO LATE"))
    assert.deepEqual(sent(r, "session/prompt").map((f) => f.params.prompt[0].text), ["RUN2: ls -la", "ECHO LATE", "ECHO LATE"])
    assert.equal(count(r, "provider-error"), 0)
  } finally { await teardown(r) }
})

test("antigravity-bridge: another internal failure after the card closed is an error, not a resend", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, permissionMode: "default", prompt: "RUN2: ls -la", userText: "go" })
    const first = await card(r)
    await r.bridge.followUp({ ...base, cwd: r.stateDir, text: "ECHO BROKEN" })
    r.store.resolve(scope, { slug: "t1", sessionId: "s1", interactionId: first.id, sessionEpoch: first.owner.sessionEpoch, capabilityRevision: first.owner.capabilityRevision, expectedRecordRevision: first.recordRevision, responseId: "resp-1", decisionId: "accept" })
    await until("the second card", () => r.store.listPending(scope).some((c) => c.id !== first.id))
    const second = r.store.listPending(scope)[0]!
    r.store.resolve(scope, { slug: "t1", sessionId: "s1", interactionId: second.id, sessionEpoch: second.owner.sessionEpoch, capabilityRevision: second.owner.capabilityRevision, expectedRecordRevision: second.recordRevision, responseId: "resp-2", decisionId: "accept" })
    await until("the error", () => count(r, "provider-error") === 1)
    await untilIdle(r)
    assert.deepEqual(sent(r, "session/prompt").map((f) => f.params.prompt[0].text), ["RUN2: ls -la", "ECHO BROKEN"])
  } finally { await teardown(r) }
})

test("antigravity-bridge: a message held on a card through a stop gets a turn of its own after it", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, permissionMode: "default", prompt: "RUN: ls -la", userText: "go" })
    await card(r)
    await r.bridge.followUp({ ...base, cwd: r.stateDir, text: "ECHO after" })
    await r.bridge.interruptTurn("t1", "s1")
    await until("the held message's turn", () => finalTexts(r).length === 2)
    assert.deepEqual(sent(r, "session/prompt").map((f) => f.params.prompt[0].text), ["RUN: ls -la", "ECHO after"])
    assert.equal(count(r, "provider-error"), 0)
    assert.deepEqual(finalTexts(r), ["DENIED", "ECHO after"])
    assert.equal(count(r, "turn-start"), 2)
  } finally { await teardown(r) }
})

test("antigravity-bridge: a move to Bypass mid-turn still asks within that turn, until the restart after it", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, permissionMode: "default", prompt: "DELAY\nRUN: ls -la", userText: "go" })
    await untilTurn(r)
    assert.equal((await r.bridge.setProfile("t1", "s1", { permissionMode: "bypassPermissions" })).restarting, true)
    const pending = await card(r)
    assert.equal(pending.provider.kind, "antigravity")
    assert.equal(frames(r).some((f) => f.permissionOutcome), false, "nothing answered the request for the human")
  } finally { await teardown(r) }
})

test("antigravity-bridge: a message held on a card reaches the agent restarted for a move to Bypass", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, permissionMode: "default", prompt: "RUN: ls -la", userText: "go" })
    await card(r)
    await r.bridge.followUp({ ...base, cwd: r.stateDir, text: "ECHO kept" })
    assert.equal((await r.bridge.setProfile("t1", "s1", { permissionMode: "bypassPermissions" })).restarting, true)
    await r.bridge.interruptTurn("t1", "s1")
    await until("the held message's turn", () => finalTexts(r).length === 2)
    assert.deepEqual(frames(r).filter((f) => f.argv).map((f) => f.argv), [["acp"], ["acp", "--dangerously-skip-permissions"]])
    assert.deepEqual(finalTexts(r), ["DENIED", "ECHO kept"])
    assert.equal(records(r).filter((x) => x.kind === "user-message" && (x as { text: string }).text === "ECHO kept").length, 1, "written once")
    assert.equal(count(r, "provider-error"), 0)
  } finally { await teardown(r) }
})

test("antigravity-bridge: a held message whose restart could not resume pins the fresh session it went to", async () => {
  const r = rig({ mode: "no-resume" })
  try {
    const first = await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, permissionMode: "default", prompt: "RUN: ls -la", userText: "go" })
    await card(r)
    await r.bridge.followUp({ ...base, cwd: r.stateDir, text: "ECHO fresh" })
    await r.bridge.setProfile("t1", "s1", { permissionMode: "bypassPermissions" })
    await r.bridge.interruptTurn("t1", "s1")
    await until("the held message's turn", () => finalTexts(r).length === 2)
    const now = r.bridge.session("t1", "s1")?.agySessionId
    assert.ok(now && now !== first.agySessionId, "a fresh session")
    assert.deepEqual(r.pinned, [now])
    assert.deepEqual(finalTexts(r).at(-1), "ECHO fresh")
  } finally { await teardown(r) }
})

test("antigravity-bridge: ask_question becomes a question card, and its answer goes back in the form's own terms", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, prompt: "ASK", userText: "ASK" })
    const pending = await card(r)
    assert.equal(pending.payload.kind, "agent-question")
    const fields = (pending.payload as any).fields
    assert.deepEqual(fields.map((f: any) => [f.id, f.input]), [["q1", "select"], ["q1_notes", "multiline"], ["q2", "multi-select"]])
    assert.deepEqual(fields[0].options, [{ value: "1", label: "SQLite" }, { value: "2", label: "JSON file" }])
    r.store.resolve(scope, { slug: "t1", sessionId: "s1", interactionId: pending.id, sessionEpoch: 0, capabilityRevision: 0, expectedRecordRevision: pending.recordRevision, responseId: "resp-1", decisionId: "answer", values: { q1: "2", q1_notes: "one per project", q2: ["1", "3"] } })
    await untilIdle(r)
    assert.deepEqual(frames(r).find((f) => f.elicitationResult)?.elicitationResult, { action: "accept", content: { q1: "2", q1_other: "one per project", q2: ["1", "3"] } })
    const ask = projectAntigravityTranscript(readFileSync(antigravityTranscriptPath(r.stateDir, "s1"), "utf8"), "antigravity:s1", opencodeToolCards).flatMap((m) => m.tools).find((t) => t.ask)!
    assert.equal(ask.name, "AskUserQuestion")
    assert.deepEqual(ask.askAnswers, ["JSON file, one per project", "Mon, Wed"])
  } finally { await teardown(r) }
})

test("antigravity-bridge: a declined question tells the agent nobody answered", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, prompt: "ASK", userText: "ASK" })
    const pending = await card(r)
    r.store.resolve(scope, { slug: "t1", sessionId: "s1", interactionId: pending.id, sessionEpoch: 0, capabilityRevision: 0, expectedRecordRevision: pending.recordRevision, responseId: "resp-1", decisionId: "decline" })
    await untilIdle(r)
    assert.deepEqual(frames(r).find((f) => f.elicitationResult)?.elicitationResult, { action: "decline" })
  } finally { await teardown(r) }
})

test("antigravity-bridge: a follow-up after the agent has gone resumes the session and puts the profile back", async () => {
  const r = rig({ daemon: true })
  try {
    const first = await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, effort: "low", prompt: "go", userText: "go" })
    await untilIdle(r)
    await r.bridge.endSession("t1", "s1")
    assert.equal(r.bridge.isAgentAlive("t1", "s1"), false)
    const before = records(r).length
    const again = await r.bridge.followUp({ ...base, cwd: r.stateDir, agySessionId: first.agySessionId, effort: "low", text: "more" })
    assert.deepEqual({ state: again.state, resumed: again.resumed, id: again.agySessionId, effort: again.effort }, { state: "delivered", resumed: "resumed", id: first.agySessionId, effort: "low" })
    await untilIdle(r)
    // `session/resume`, with no system prompt on it: the session kept the contract. The level is asked
    // for again, because the agent keeps no config option across a reopen.
    assert.deepEqual(sent(r, "session/resume").map((f) => f.params), [{ sessionId: first.agySessionId, cwd: r.stateDir, mcpServers: [] }])
    assert.equal(sent(r, "session/new").length, 1)
    assert.equal(sent(r, "session/set_config_option").filter((f) => f.params.configId === "thought_level").length, 2)
    assert.deepEqual(records(r).slice(before).map((x) => x.kind), ["user-message", "turn-start", "reasoning", "tool-call", "tool-result", "assistant-text", "context-usage", "turn-end"], "no second header, no replayed history")
  } finally { await teardown(r) }
})

// Hibernation (thread-hibernation.ts): an idle agent is stopped while its thread stays as it is, and
// the next message resumes the session. The bridge says what only it can see that would forbid it.
test("antigravity-bridge: a resting session hibernates, and the next message resumes it with nothing written about a stop", async () => {
  const r = rig({ daemon: true })
  try {
    const first = await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, prompt: "go", userText: "go" })
    await untilIdle(r)
    assert.equal(r.bridge.hibernationHold("t1", "s1", null), "no-resume-handle", "nothing pinned to resume")
    assert.equal(r.bridge.hibernationHold("t1", "s1", "someone-else"), "no-resume-handle")
    assert.equal(r.bridge.hibernationHold("t1", "s1", first.agySessionId), undefined)
    assert.equal(r.bridge.holdsNoProcess("t1", "s1"), process.platform !== "win32", "an agent that started nothing")
    assert.equal(r.bridge.holdsNoProcess("t1", "s2"), false, "a session nobody holds is not known to run nothing")
    const before = records(r).length
    assert.equal(r.bridge.hibernate("t1", "s1"), true)
    assert.equal(r.bridge.hibernationHold("t1", "s1", first.agySessionId) !== undefined, true, "a session being stopped is not one to decide on")
    await until("the daemon to stop", () => liveAcpDaemonRecord(r.stateDir, "s1") === null)
    assert.equal(r.bridge.isAgentAlive("t1", "s1"), false)
    assert.equal(r.bridge.hibernate("t1", "s1"), false, "no daemon left to stop")
    await until("the stop to settle", () => r.bridge.hibernationHold("t1", "s1", first.agySessionId) === "not-attached")
    assert.deepEqual(records(r).slice(before), [], "a hibernation writes nothing: no cancelled turn, no stopped agent")
    const again = await r.bridge.followUp({ ...base, cwd: r.stateDir, agySessionId: first.agySessionId, text: "more" })
    assert.deepEqual({ resumed: again.resumed, id: again.agySessionId }, { resumed: "resumed", id: first.agySessionId })
    await untilIdle(r)
    assert.equal(sent(r, "session/new").length, 1, "resumed, not replaced")
  } finally { await teardown(r) }
})

// Waking on the first keystroke (thread-typing.ts): the message joins the agent it started, or that start.
test("antigravity-bridge: a wake reopens a sleeping session once, writes nothing, and the message that follows joins it", async () => {
  const r = rig({ daemon: true })
  try {
    const first = await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, prompt: "go", userText: "go" })
    await untilIdle(r)
    assert.equal(r.bridge.isAsleep("t1", "s1", first.agySessionId), false, "a session that is running")
    for (const messageWaits of [true, false]) {
      r.bridge.hibernate("t1", "s1")
      await until("it to be asleep", () => r.bridge.isAsleep("t1", "s1", first.agySessionId))
      assert.equal(r.bridge.isAsleep("t1", "s1", null), false, "nothing pinned to bring back")
      const [resumes, before] = [sent(r, "session/resume").length, records(r).length]
      const waking = r.bridge.wake({ ...base, cwd: r.stateDir, agySessionId: first.agySessionId })
      if (messageWaits) {
        assert.deepEqual(await waking, { agySessionId: first.agySessionId })
        assert.deepEqual(records(r).slice(before), [], "a wake writes nothing")
      }
      const sentTo = await r.bridge.followUp({ ...base, cwd: r.stateDir, agySessionId: first.agySessionId, text: "more" })
      assert.equal(sentTo.agySessionId, first.agySessionId)
      await waking
      await untilIdle(r)
      assert.equal(sent(r, "session/resume").length - resumes, 1, "one agent for the wake and the message")
    }
    assert.equal(sent(r, "session/new").length, 1, "resumed, not replaced")
  } finally { await teardown(r) }
})

test("antigravity-bridge: a hibernation waits out a turn, a card, a running background command, an unreported sub-agent and a schedule", async () => {
  const r = rig({ daemon: true })
  try {
    const first = await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, prompt: "SLOW", userText: "SLOW" })
    await untilTurn(r)
    assert.equal(r.bridge.hibernationHold("t1", "s1", first.agySessionId), "turn-in-flight")
    await r.bridge.followUp({ ...base, cwd: r.stateDir, text: "STOP_NOW" })
    await untilIdle(r)
    assert.equal(r.bridge.hibernationHold("t1", "s1", first.agySessionId), undefined)

    await r.bridge.followUp({ ...base, cwd: r.stateDir, text: "ASK" })
    await card(r)
    assert.equal(r.bridge.hibernationHold("t1", "s1", first.agySessionId) !== undefined, true, "a card open on the turn")

    // What the transcript alone says: a background command's call stays open until the command ends;
    // a sub-agent's call returns at once, so one dispatched in the newest turn may still be working;
    // and a schedule is a timer inside the agent.
    const quiet = rig({ daemon: true, stateDir: mkdtempSync(join(tmpdir(), "agy-bridge-")) })
    try {
      const q = await quiet.bridge.spawnDispatch({ ...base, cwd: quiet.stateDir, prompt: "go", userText: "go" })
      await untilIdle(quiet)
      const qpath = antigravityTranscriptPath(quiet.stateDir, "s1")
      const at = new Date().toISOString()
      const add = (rec: Record<string, unknown>) => appendFileSync(qpath, JSON.stringify({ at, ...rec }) + "\n")
      const hold = () => quiet.bridge.hibernationHold("t1", "s1", q.agySessionId)
      add({ kind: "turn-start" })
      add({ kind: "tool-call", id: "bg-1", name: "Bash", input: { command: "next dev", run_in_background: true } })
      add({ kind: "turn-end", successful: true })
      assert.equal(hold(), "background-shells")
      add({ kind: "tool-result", id: "bg-1", text: "Command was terminated" })
      assert.equal(hold(), undefined)
      add({ kind: "turn-start" })
      add({ kind: "tool-call", id: "sub-1", name: "Agent", input: { description: "review" } })
      add({ kind: "tool-result", id: "sub-1", text: "" })
      add({ kind: "turn-end", successful: true })
      assert.equal(hold(), "sub-agents")
      assert.deepEqual(quiet.bridge.accountSwitchHold("t1", "s1"), {
        reason: "sub-agents", retryAt: new Date(Date.parse(at) + 86_400_000).toISOString(),
      })
      add({ kind: "user-message", text: "and another thing" })
      add({ kind: "turn-start" })
      add({ kind: "turn-end", successful: true })
      assert.equal(hold(), "sub-agents", "a turn the person started says nothing about the child")
      add({ kind: "user-message", text: "Antigravity carried on by itself", synthetic: true })
      add({ kind: "turn-start" })
      add({ kind: "turn-end", successful: true })
      assert.equal(hold(), undefined, "a turn the agent started is where its report lands")
      const dayAgo = new Date(Date.now() - 25 * 60 * 60_000).toISOString()
      add({ kind: "tool-call", id: "sub-2", name: "send_message", input: { Message: "go on" }, at: dayAgo })
      assert.equal(hold(), undefined, "a child silent for over a day no longer holds the thread")
      add({ kind: "tool-call", id: "sub-3", name: "Agent", input: { description: "again" } })
      assert.equal(hold(), "sub-agents")
      add({ kind: "user-message", text: "Antigravity carried on by itself", synthetic: true })
      add({ kind: "turn-start" })
      add({ kind: "turn-end", successful: true })
      add({ kind: "turn-start" })
      add({ kind: "tool-call", id: "cron-1", name: "schedule", input: { CronExpression: "0 */6 * * *" } })
      add({ kind: "tool-result", id: "cron-1", text: "" })
      add({ kind: "turn-end", successful: true })
      assert.equal(hold(), "agent-schedule")
    } finally { await teardown(quiet) }
  } finally { await teardown(r) }
})

test("antigravity-bridge: account switches do not deadlock on background dev servers, schedules, or missing resume capability, and hand off retired-work context", async () => {
  let profile: string | null = null
  const r = rig({ daemon: true, mode: "no-resume-capability", accountDir: async () => profile })
  try {
    const input = { ...base, cwd: r.stateDir }
    const first = await r.bridge.spawnDispatch({ ...input, prompt: "ECHO opening", userText: "opening task" })
    await untilIdle(r)
    const path = antigravityTranscriptPath(r.stateDir, "s1")
    const add = (rec: object) => appendFileSync(path, JSON.stringify({ at: new Date().toISOString(), ...rec }) + "\n")
    // Open IsDaemon dev server (with a bearer token to verify redaction) + active recurring schedule.
    add({ kind: "tool-call", id: "job", name: "Bash", input: { command: "vite --port 57125; Authorization: Bearer secret-value", run_in_background: true } })
    add({ kind: "tool-call", id: "cron", name: "schedule", input: { CronExpression: "0 */6 * * *" } })
    add({ kind: "tool-result", id: "cron", text: "" })
    // Unattended hibernation MUST still stay off (`no-resume-capability` -> `no-resume-handle`).
    assert.equal(r.bridge.hibernationHold("t1", "s1", first.agySessionId), "no-resume-handle")
    // Account switch opens `session/new` with handoff, so neither missing resume, dev servers, nor schedules block it.
    assert.equal(r.bridge.accountSwitchHold("t1", "s1"), undefined)
    profile = "example-profile"
    const next = { ...input, agySessionId: first.agySessionId, text: "ECHO continue" }
    const result = await r.bridge.followUp(next)
    assert.equal(result.resumed, "fresh")
    assert.notEqual(result.agySessionId, first.agySessionId)
    await untilIdle(r)
    assert.equal(sent(r, "session/prompt").length, 2)
    const switchedPrompt: string = sent(r, "session/prompt").at(-1).params.prompt[0].text
    assert.match(switchedPrompt, /background command: vite --port 57125/)
    assert.match(switchedPrompt, /in-process schedule/)
    assert.doesNotMatch(switchedPrompt, /secret-value/)
    const note = records(r).find((x) => x.kind === "acp-note" && "text" in x && /Switched Antigravity profile; retired the previous session/.test(x.text))
    assert.ok(note, "transcript notes the retired background work")
    const latestHeader = records(r).filter((x) => x.kind === "acp-session").at(-1) as { retiredWork?: string[] }
    assert.ok(latestHeader.retiredWork?.some((w) => w.includes("vite --port 57125")))
  } finally { await teardown(r) }
})

test("antigravity-bridge: live sub-agents hold unattended switches, clear via tracker, and yield to explicit human follow-ups", async () => {
  let profile: string | null = null
  let subAgentLive: boolean | undefined = true
  let clock = Date.parse("2026-12-19T12:00:00.000Z")
  const r = rig({
    daemon: true,
    accountDir: async () => profile,
    liveSubAgents: () => subAgentLive,
    now: () => new Date(clock),
  })
  try {
    const input = { ...base, cwd: r.stateDir }
    const first = await r.bridge.spawnDispatch({ ...input, prompt: "ECHO opening", userText: "opening task" })
    await untilIdle(r)
    const path = antigravityTranscriptPath(r.stateDir, "s1")
    const add = (rec: object) => appendFileSync(path, JSON.stringify({ at: new Date(clock).toISOString(), ...rec }) + "\n")
    add({ kind: "tool-call", id: "sub-1", name: "Agent", input: { description: "research" } })
    add({ kind: "tool-result", id: "sub-1", text: "" })
    profile = "example-profile"
    const next = { ...input, agySessionId: first.agySessionId, text: "ECHO continue" }

    // Unattended wake sees the live sub-agent and holds without sending or retiring.
    assert.deepEqual(r.bridge.accountSwitchHold("t1", "s1"), { reason: "sub-agents" })
    await assert.rejects(r.bridge.followUp(next), (err) => {
      assert.ok(err instanceof AntigravitySwitchBlocked)
      assert.deepEqual(err.hold, { reason: "sub-agents" })
      return true
    })
    assert.equal(sent(r, "session/prompt").length, 1)

    // Once the native tracker confirms no child is running (past the fold grace), unattended holds clear.
    subAgentLive = false
    clock += 15_000
    assert.equal(r.bridge.hibernationHold("t1", "s1", first.agySessionId), undefined)
    assert.equal(r.bridge.accountSwitchHold("t1", "s1"), undefined)

    // If a child IS live again, an explicit human follow-up still switches instead of deadlocking the user.
    subAgentLive = true
    assert.deepEqual(r.bridge.accountSwitchHold("t1", "s1"), { reason: "sub-agents" })
    assert.equal(r.bridge.accountSwitchHold("t1", "s1", { human: true }), undefined)
    const result = await r.bridge.followUp({ ...next, human: true })
    assert.equal(result.resumed, "fresh")
    assert.notEqual(result.agySessionId, first.agySessionId)
    await untilIdle(r)
    assert.match(sent(r, "session/prompt").at(-1).params.prompt[0].text, /in-process sub-agent/)
  } finally { await teardown(r) }
})

test("antigravity-bridge: stale foreground tools and dead background shells clear after turn end and reattach", async () => {
  let childrenAlive: boolean | undefined = true
  let r = rig({ daemon: true, hasLiveChildren: () => childrenAlive })
  try {
    const input = { ...base, cwd: r.stateDir }
    const first = await r.bridge.spawnDispatch({ ...input, prompt: "ECHO opening", userText: "opening task" })
    await untilIdle(r)
    const path = antigravityTranscriptPath(r.stateDir, "s1")
    const add = (rec: object) => appendFileSync(path, JSON.stringify({ at: new Date().toISOString(), ...rec }) + "\n")
    // Write a foreground tool call whose closing frame was lost before turn-end, plus a dead background shell.
    add({ kind: "turn-start" })
    add({ kind: "tool-call", id: "fg-lost", name: "Bash", input: { command: "echo hi" } })
    add({ kind: "tool-call", id: "bg-dead", name: "Bash", input: { command: "vite --port 4179", run_in_background: true } })
    add({ kind: "turn-end", successful: true })

    // Reattach after a Frizz restart: the closed-turn foreground tool must NOT seed a phantom `foreground-tool` hold.
    await r.bridge.shutdown()
    r = rig({ daemon: true, stateDir: r.stateDir, hasLiveChildren: () => childrenAlive })
    await r.bridge.warmUp([{ ...input, agySessionId: first.agySessionId }])
    // Wait for boot reattach's async `applyProfile` (`configuring`) to finish.
    await until("reattach config", () => r.bridge.hibernationHold("t1", "s1", first.agySessionId) !== "turn-in-flight")

    // While OS child check says children are alive (or unknown), hibernation still holds on the background shell.
    assert.equal(r.bridge.hibernationHold("t1", "s1", first.agySessionId), "background-shells")
    childrenAlive = undefined
    assert.equal(r.bridge.hibernationHold("t1", "s1", first.agySessionId), "background-shells")
    // Once OS confirms `agy` owns zero children, the dead background shell clears too — and no foreground-tool hold exists.
    childrenAlive = false
    assert.equal(r.bridge.hibernationHold("t1", "s1", first.agySessionId), undefined)
    assert.equal(r.bridge.accountSwitchHold("t1", "s1"), undefined)
  } finally { await teardown(r) }
})

test("antigravity-bridge: switching profiles carries only conversation, once, including on the first follow-up after a restart", async () => {
  let profile: string | null | undefined = null
  const options = { daemon: true, accountDir: async () => profile }
  let r = rig(options)
  try {
    const input = { ...base, cwd: r.stateDir }
    const first = await r.bridge.spawnDispatch({ ...input, prompt: "orientation\nECHO progress", userText: "opening task" })
    await untilIdle(r)
    const path = antigravityTranscriptPath(r.stateDir, "s1")
    for (const record of [
      { kind: "reasoning", text: "private thought" },
      { kind: "tool-result", id: "t", text: "tool output" },
      { kind: "user-message", synthetic: true, text: "synthetic wake" },
      { kind: "assistant-text", text: "report; Authorization: Bearer fixture-value" },
    ]) appendFileSync(path, JSON.stringify({ ...record, at: new Date().toISOString() }) + "\n")
    const prompt = () => sent(r, "session/prompt").at(-1).params.prompt[0].text
    profile = "example-profile"
    const next = await r.bridge.followUp({ ...input, agySessionId: first.agySessionId, text: "ECHO next" })
    await untilIdle(r)
    assert.equal(next.resumed, "fresh")
    assert.notEqual(next.agySessionId, first.agySessionId)
    assert.equal(sent(r, "session/resume").length, 0)
    assert.match(prompt(), /opening task.*ECHO progress.*report.*ECHO next$/s)
    assert.doesNotMatch(prompt(), /orientation|private thought|tool output|synthetic wake|fixture-value/)
    assert.equal(readFileSync(path, "utf8").split("opening task").length, 2)
    assert.deepEqual(sent(r, "session/new").at(-1).params._meta, { antigravity: { systemPrompt: { append: "THE CONTRACT" } } })

    await r.bridge.endSession("t1", "s1")
    profile = undefined
    await assert.rejects(r.bridge.followUp({ ...input, agySessionId: next.agySessionId, text: "not delivered" }), /confirm the Antigravity account/)
    profile = "example-profile"
    const same = await r.bridge.followUp({ ...input, agySessionId: next.agySessionId, text: "ECHO same" })
    await untilIdle(r)
    assert.equal(same.resumed, "resumed")
    assert.equal(prompt(), "ECHO same")

    await r.bridge.shutdown()
    // Simulate an older writer: only the running daemon knows its profile.
    const legacy = records(r).map((record) => JSON.stringify(record, (key, value) =>
      key === "accountDir" || key === "accountHandoff" ? undefined : value))
    writeFileSync(path, legacy.join("\n") + "\n")
    profile = null
    r = rig({ ...options, stateDir: r.stateDir })
    const back = await r.bridge.followUp({ ...input, agySessionId: same.agySessionId, text: "ECHO back" })
    await untilIdle(r)
    assert.equal(back.resumed, "fresh")
    assert.match(prompt(), /ECHO same.*ECHO back$/s)
    assert.doesNotMatch(prompt(), /not delivered/)
  } finally { await teardown(r) }
})

test("antigravity-bridge: a session that cannot be resumed starts fresh, with the contract again, and the transcript says so", async () => {
  const r = rig({ mode: "no-resume" })
  try {
    const first = await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, prompt: "go", userText: "go" })
    await untilIdle(r)
    assert.equal(r.bridge.accountSwitchHold("t1", "s1"), undefined, "resume is advertised, but the later request will fail")
    await r.bridge.endSession("t1", "s1")
    const again = await r.bridge.followUp({ ...base, cwd: r.stateDir, agySessionId: first.agySessionId, text: "more" })
    assert.equal(again.resumed, "fresh")
    assert.notEqual(again.agySessionId, first.agySessionId)
    await untilIdle(r)
    assert.equal(sent(r, "session/new").length, 2)
    assert.deepEqual(sent(r, "session/new")[1].params._meta, { antigravity: { systemPrompt: { append: "THE CONTRACT" } } })
    const note = records(r).filter((x) => x.kind === "acp-note").at(-1) as { text: string }
    assert.match(note.text, /fresh Antigravity session.*no longer has the earlier conversation/)
  } finally { await teardown(r) }
})

test("antigravity-bridge: a live session takes a model, level or mode change at once, and a move to bypass restarts the agent", async () => {
  const r = rig({ daemon: true })
  try {
    const first = await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, permissionMode: "default", prompt: "go", userText: "go" })
    await untilIdle(r)
    assert.deepEqual(await r.bridge.setProfile("t1", "s1", { modelId: "gem-flash", effort: "medium", permissionMode: "plan" }), { applied: true, model: "gem-flash", effort: "medium" })
    assert.equal(r.bridge.session("t1", "s1")?.mode, "plan")

    // Bypass cannot be put on a running agent. Idle, it is restarted now; the next message resumes on the flag.
    assert.deepEqual(await r.bridge.setProfile("t1", "s1", { modelId: "gem-flash", effort: "medium", permissionMode: "bypassPermissions" }), { applied: true, restarting: true, model: "gem-flash", effort: "medium" })
    assert.equal(r.bridge.isAgentAlive("t1", "s1"), false)
    const again = await r.bridge.followUp({ ...base, cwd: r.stateDir, agySessionId: first.agySessionId, modelId: "gem-flash", effort: "medium", permissionMode: "bypassPermissions", text: "more" })
    assert.equal(again.resumed, "resumed")
    await untilIdle(r)
    assert.deepEqual(frames(r).filter((f) => f.argv).map((f) => f.argv), [["acp"], ["acp", "--dangerously-skip-permissions"]])
    assert.deepEqual(await r.bridge.setProfile("t1", "nope", {}), { applied: false }, "a session that is not open takes its profile at the next open")
  } finally { await teardown(r) }
})

test("antigravity-bridge: a mode change to bypass made mid-turn restarts the agent when that turn ends", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, permissionMode: "default", prompt: "SLOW", userText: "SLOW" })
    await until("the agent to speak", () => kinds(r).includes("assistant-text"))
    const result = await r.bridge.setProfile("t1", "s1", { permissionMode: "bypassPermissions" })
    assert.equal(result.restarting, true)
    assert.equal(r.bridge.turnLiveness("t1", "s1")?.turnActive, true, "the turn in flight is left alone")
    await r.bridge.followUp({ ...base, cwd: r.stateDir, permissionMode: "bypassPermissions", text: "STOP_NOW" })
    await until("the agent to be retired", () => r.bridge.turnLiveness("t1", "s1") === undefined)
    assert.equal((records(r).filter((x) => x.kind === "turn-end").at(-1) as { successful: boolean }).successful, true, "the turn ended on its own terms first")
  } finally { await teardown(r) }
})

test("antigravity-bridge: /compact records a compaction and re-sends nothing", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, prompt: "go", userText: "go" })
    await untilIdle(r)
    const before = records(r).length
    await r.bridge.followUp({ ...base, cwd: r.stateDir, text: "/compact" })
    await untilIdle(r)
    assert.deepEqual(records(r).slice(before).map((x) => x.kind), ["user-message", "turn-start", "compaction", "turn-end"])
    assert.equal(sent(r, "session/prompt").length, 2, "the contract is the session's system prompt; nothing follows the compaction")
  } finally { await teardown(r) }
})

test("antigravity-bridge: the model list names each model's own thinking levels, and says why when it cannot be read", async () => {
  const r = rig()
  try {
    assert.deepEqual(await r.bridge.models(r.stateDir), {
      available: true,
      version: "9.9.9",
      defaultModel: "gem-flash",
      tier: "Free",
      models: [
        { id: "gem-flash", name: "Gem Flash", efforts: ["low", "medium", "high"], defaultEffort: "high" },
        { id: "third-party", name: "Third Party", efforts: [] },
      ],
    })
    assert.equal(sent(r, "session/prompt").length, 0, "reading the list costs no tokens")
    assert.equal(sent(r, "session/close").length, 1)
  } finally { await teardown(r) }

  const signedOut = rig({ mode: "no-auth" })
  try {
    const list = await signedOut.bridge.models(signedOut.stateDir)
    assert.deepEqual({ available: list.available, models: list.models }, { available: true, models: [] })
    assert.match(list.error ?? "", /not signed in\. Run `agy` in a terminal/)
    await assert.rejects(signedOut.bridge.spawnDispatch({ ...base, cwd: signedOut.stateDir, prompt: "go", userText: "go" }), /needs a sign-in first: run `agy`/)
    assert.equal(signedOut.bridge.turnLiveness("t1", "s1"), undefined, "a failed open leaves no session")
  } finally { await teardown(signedOut) }

  const missing = rig({ installed: false })
  try {
    assert.equal(missing.bridge.bin(), undefined)
    assert.deepEqual(await missing.bridge.models(missing.stateDir), { available: false, models: [], error: "Antigravity is not installed: `agy` is not on PATH." })
    await assert.rejects(missing.bridge.spawnDispatch({ ...base, cwd: missing.stateDir, prompt: "go", userText: "go" }), /is not installed: `agy` is not on PATH/)
  } finally { await teardown(missing) }
})

test("antigravity-bridge: a turn survives a Frizz restart in its daemon, and the next bridge adopts it", async () => {
  const a = rig({ daemon: true })
  let b: Rig | undefined
  try {
    await a.bridge.spawnDispatch({ ...base, cwd: a.stateDir, prompt: "SLOW", userText: "SLOW" })
    await until("the agent to speak", () => kinds(a).includes("assistant-text"))
    await a.bridge.shutdown()
    assert.equal(kinds(a).includes("turn-end"), false, "a detach leaves the turn open in the file")

    b = rig({ daemon: true, stateDir: a.stateDir })
    assert.equal(b.bridge.isAgentAlive("t1", "s1"), true)
    await b.bridge.warmUp([{ ...base, cwd: a.stateDir }])
    assert.equal(b.bridge.turnLiveness("t1", "s1")?.turnActive, true, "the prompt still in flight is this bridge's turn now")
    await b.bridge.followUp({ ...base, cwd: a.stateDir, text: "STOP_NOW" })
    await untilIdle(b)
    const recs = records(b)
    assert.equal(recs.filter((x) => x.kind === "turn-start").length, 1)
    assert.equal(recs.filter((x) => x.kind === "turn-end").length, 1)
    assert.match((recs.find((x) => x.kind === "acp-note") as { text: string }).text, /Reattached to the running Antigravity session/)
    assert.equal(sent(b, "session/new").length, 1, "the same agent, the same session")
  } finally { await teardown(b ?? a) }
})

test("antigravity-bridge: quota is agy's own usage report, each limit naming the models it meters", async () => {
  const r = rig()
  try {
    const usageRuns = () => frames(r).filter((f) => f.argv?.[0] === "-p").length
    const quota = await r.bridge.quota(r.stateDir)
    assert.deepEqual(quota, {
      status: "ok",
      // The plan is the one the model list's session reported.
      planType: "Free",
      windows: [
        // The configured model is Gem Flash, so the bare slug ("") is metered with it.
        { key: "gem-weekly", label: "Gem", usedPercent: 25, resetsAt: Date.parse("2026-11-27T18:21:42Z") / 1000, models: ["gem-flash", ""], span: "weekly" },
        { key: "3p-weekly", label: "Third party", usedPercent: 0, resetsAt: Date.parse("2026-11-27T19:44:49Z") / 1000, models: ["third-party"], span: "weekly" },
      ],
    })
    assert.deepEqual(frames(r).find((f) => f.argv?.[0] === "-p")!.argv, ["-p", "/usage", "--output-format", "json"])
    // A reading is held: the gauge's poll starts nothing, and its click does.
    assert.deepEqual((await r.bridge.cachedQuota())?.windows, quota.windows)
    await r.bridge.quota(r.stateDir)
    assert.equal(usageRuns(), 1)
    await r.bridge.quota(r.stateDir, { force: true })
    assert.equal(usageRuns(), 2)
    // A refresh that fails keeps the reading it had.
    writeFileSync(join(r.stateDir, "usage-fails"), "")
    assert.deepEqual(await r.bridge.quota(r.stateDir, { force: true }), quota)
    assert.equal(usageRuns(), 3)
    rmSync(join(r.stateDir, "usage-fails"))
  } finally { await teardown(r) }
})

test("antigravity-bridge: quota never runs the CLI's own prompt mode for an account ACP has not vouched for", async () => {
  // Signed out: the model list says so over ACP, and `agy -p` is not started to find out for itself.
  const signedOut = rig({ mode: "no-auth" })
  try {
    assert.deepEqual(await signedOut.bridge.quota(signedOut.stateDir), { status: "unavailable", windows: [], detail: "Antigravity is not signed in. Run `agy` in a terminal and sign in." })
    assert.equal(frames(signedOut).some((f) => f.argv?.[0] === "-p"), false)
  } finally { await teardown(signedOut) }
  const missing = rig({ installed: false })
  try {
    assert.deepEqual(await missing.bridge.quota(missing.stateDir), { status: "unavailable", windows: [], detail: "Antigravity is not installed" })
  } finally { await teardown(missing) }
  // With no reading to keep, a report that cannot be had says so.
  const failing = rig()
  try {
    writeFileSync(join(failing.stateDir, "usage-fails"), "")
    const quota = await failing.bridge.quota(failing.stateDir)
    assert.deepEqual({ status: quota.status, windows: quota.windows }, { status: "unavailable", windows: [] })
    assert.match(quota.detail ?? "", /^Antigravity did not report its usage: it exited with code 1$/)
  } finally { await teardown(failing) }
})

// ---- restarts, stops and races, each found by the stress run of 2026-11-20 ----------------------------

test("antigravity-bridge: a turn whose prompt returned while Frizz was away ends on the quiet rule, its tool call written once", async () => {
  const a = rig({ daemon: true })
  let b: Rig | undefined
  try {
    await a.bridge.spawnDispatch({ ...base, cwd: a.stateDir, prompt: "WAIT 300", userText: "wait" })
    await until("the tool call", () => kinds(a).includes("tool-call"))
    await a.bridge.shutdown()
    await sleep(800) // the call settles, the agent answers and the prompt returns, all to nobody
    b = rig({ daemon: true, stateDir: a.stateDir })
    await b.bridge.warmUp([{ ...base, cwd: a.stateDir }])
    // The replay ends on the MESSAGE: in a turn a prompt started, `agy` sends a step's usage reading
    // first. The idle fallback is five minutes away, so only the quiet rule can end this in time.
    await untilIdle(b)
    assert.deepEqual(kinds(b), ["acp-session", "user-message", "turn-start", "tool-call", "acp-note", "tool-result", "context-usage", "assistant-text", "turn-end"])
    assert.deepEqual(records(b).at(-1), { ...records(b).at(-1), kind: "turn-end", finalText: "WAITED", successful: true })
  } finally { await teardown(b ?? a) }
})

for (const [name, away] of [["a restart while the agent writes its answer", 0], ["an answer finished while Frizz was away", 1_200]] as const) {
  test(`antigravity-bridge: ${name} leaves one message, and the turn's final text is all of it`, async () => {
    const a = rig({ daemon: true })
    let b: Rig | undefined
    try {
      await a.bridge.spawnDispatch({ ...base, cwd: a.stateDir, prompt: "TALK 40", userText: "talk" })
      await until("part of the answer in the file", () => count(a, "assistant-text") >= 2)
      await a.bridge.shutdown()
      if (away) await sleep(away)
      b = rig({ daemon: true, stateDir: a.stateDir })
      await b.bridge.warmUp([{ ...base, cwd: a.stateDir }])
      await untilIdle(b)
      const whole = `${Array.from({ length: 40 }, (_, i) => `w${i + 1} `).join("")}END`
      assert.deepEqual(finalTexts(b), [whole], "what a fence in the answer is read from")
      const messages = projectAntigravityTranscript(readFileSync(antigravityTranscriptPath(a.stateDir, "s1"), "utf8"), "antigravity:s1", opencodeToolCards).filter((m) => m.role === "assistant")
      assert.deepEqual(messages.map((m) => m.text), [whole], "one bubble, not one on each side of the restart")
    } finally { await teardown(b ?? a) }
  })
}

test("antigravity-bridge: a tool call that spans a Frizz restart is one call with one result", async () => {
  const a = rig({ daemon: true })
  let b: Rig | undefined
  try {
    await a.bridge.spawnDispatch({ ...base, cwd: a.stateDir, prompt: "WAIT 700", userText: "wait" })
    await until("the tool call", () => kinds(a).includes("tool-call"))
    await a.bridge.shutdown()
    b = rig({ daemon: true, stateDir: a.stateDir })
    await b.bridge.warmUp([{ ...base, cwd: a.stateDir }])
    assert.deepEqual(b.bridge.turnLiveness("t1", "s1"), { sessionLive: true, turnActive: true, autonomous: false })
    await untilIdle(b)
    assert.deepEqual([count(b, "tool-call"), count(b, "tool-result"), count(b, "turn-start"), count(b, "turn-end")], [1, 1, 1, 1])
    const tools = projectAntigravityTranscript(readFileSync(antigravityTranscriptPath(a.stateDir, "s1"), "utf8"), "antigravity:s1", opencodeToolCards).flatMap((m) => m.tools)
    assert.deepEqual(tools.map((t) => t.status), ["completed"], "the drawer shows no second, forever-pending row")
  } finally { await teardown(b ?? a) }
})

test("antigravity-bridge: a card open across a Frizz restart is raised again, and its answer reaches the agent", async () => {
  const a = rig({ daemon: true, persistentStore: true })
  let b: Rig | undefined
  try {
    await a.bridge.spawnDispatch({ ...base, cwd: a.stateDir, permissionMode: "default", prompt: "RUN: ls -la", userText: "go" })
    const first = await card(a)
    await a.bridge.shutdown()
    assert.equal(a.store.listPending(scope).length, 0, "the old runtime cancels its card on the way out")
    // The same store, as the server's is: the daemon sends the request again, under the same tool call.
    b = rig({ daemon: true, stateDir: a.stateDir, persistentStore: true })
    await b.bridge.warmUp([{ ...base, cwd: a.stateDir }])
    const again = await card(b)
    assert.notEqual(again.id, first.id, "a new card, not the cancelled one")
    b.store.resolve(scope, { slug: "t1", sessionId: "s1", interactionId: again.id, sessionEpoch: again.owner.sessionEpoch, capabilityRevision: again.owner.capabilityRevision, expectedRecordRevision: again.recordRevision, responseId: "resp-1", decisionId: "accept" })
    await untilIdle(b)
    assert.deepEqual(frames(b).filter((f) => f.permissionOutcome).at(-1)?.permissionOutcome, { outcome: "selected", optionId: "allow" })
    assert.deepEqual([finalTexts(b).at(-1), count(b, "tool-call"), count(b, "tool-result")], ["ALLOWED", 1, 1])
  } finally { await teardown(b ?? a) }
})

test("antigravity-bridge: Stop ends an agent that does not act on the cancel, and the next message resumes the session", async () => {
  const r = rig({ daemon: true, cancelWaitMs: 300 })
  try {
    const first = await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, prompt: "DEAF 6000", userText: "deaf" })
    await until("the agent to speak", () => kinds(r).includes("assistant-text"))
    assert.deepEqual(await r.bridge.interruptTurn("t1", "s1"), { interrupted: true })
    // Detaching from the daemon would have left it working unobserved, for the next message to join.
    assert.equal(r.bridge.isAgentAlive("t1", "s1"), false)
    assert.deepEqual(kinds(r).slice(-2), ["turn-end", "acp-note"])
    assert.equal((records(r).at(-1) as { text: string }).text, "Turn cancelled.")
    const again = await r.bridge.followUp({ ...base, cwd: r.stateDir, agySessionId: first.agySessionId, text: "ECHO after" })
    assert.deepEqual({ state: again.state, resumed: again.resumed }, { state: "delivered", resumed: "resumed" })
    await untilIdle(r)
    assert.equal(finalTexts(r).at(-1), "ECHO after")
    assert.deepEqual([count(r, "turn-start"), count(r, "turn-end")], [2, 2])
  } finally { await teardown(r) }
})

test("antigravity-bridge: a message sent while a turn is being stopped waits for the stop and gets a turn of its own", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, prompt: "DEAF 400", userText: "deaf" })
    await until("the agent to speak", () => kinds(r).includes("assistant-text"))
    const stop = r.bridge.interruptTurn("t1", "s1")
    const follow = await r.bridge.followUp({ ...base, cwd: r.stateDir, text: "ECHO after" })
    assert.equal(follow.state, "delivered", "it did not join the turn being cancelled")
    await stop
    await untilIdle(r)
    const recs = records(r)
    const firstEnd = recs.findIndex((x) => x.kind === "turn-end")
    assert.ok(recs.findIndex((x) => x.kind === "user-message" && (x as { text: string }).text === "ECHO after") > firstEnd, "its words follow the stopped turn's ending")
    assert.deepEqual([count(r, "turn-start"), count(r, "turn-end"), finalTexts(r).at(-1)], [2, 2, "ECHO after"])
  } finally { await teardown(r) }
})

test("antigravity-bridge: a turn the agent started is not closed while a command of its own runs in silence", async () => {
  // The last resort is 200ms here and the command runs for 900ms.
  const r = rig({ quietMs: 100, idleMs: 200 })
  try {
    await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, prompt: "WAKE_TOOL 900", userText: "go" })
    await until("the first turn to end", () => kinds(r).includes("turn-end"))
    await until("the agent to finish its check", () => records(r).some((x) => x.kind === "assistant-text" && (x as { text: string }).text.includes("CHECK DONE")))
    await untilIdle(r)
    const after = kinds(r).slice(kinds(r).indexOf("turn-end") + 1)
    assert.deepEqual(after, ["user-message", "turn-start", "assistant-text", "context-usage", "tool-call", "tool-result", "assistant-text", "context-usage", "turn-end"], "one turn, not one before the command and one after")
  } finally { await teardown(r) }
})

test("antigravity-bridge: a profile change made while the session is opening reaches it", async () => {
  const r = rig()
  try {
    const dispatch = r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, modelId: "gem-flash", effort: "high", prompt: "ECHO a", userText: "a" })
    assert.deepEqual(await r.bridge.setProfile("t1", "s1", { modelId: "third-party" }), { applied: true, model: "third-party" })
    await dispatch
    await untilIdle(r)
    assert.equal(r.bridge.session("t1", "s1")?.model, "third-party")
  } finally { await teardown(r) }
})

test("antigravity-bridge: leaving Bypass mid-turn is still owed a restart after Frizz itself restarts", async () => {
  const a = rig({ daemon: true })
  let b: Rig | undefined
  try {
    const first = await a.bridge.spawnDispatch({ ...base, cwd: a.stateDir, permissionMode: "bypassPermissions", prompt: "SLOW", userText: "SLOW" })
    await until("the agent to speak", () => kinds(a).includes("assistant-text"))
    assert.equal((await a.bridge.setProfile("t1", "s1", { permissionMode: "default" })).restarting, true)
    await a.bridge.shutdown()
    // The thread's row says Ask by now. The agent still running was launched to ask nothing.
    b = rig({ daemon: true, stateDir: a.stateDir })
    await b.bridge.warmUp([{ ...base, cwd: a.stateDir, permissionMode: "default" }])
    await b.bridge.followUp({ ...base, cwd: a.stateDir, permissionMode: "default", text: "STOP_NOW" })
    await until("the bypass agent to be retired", () => b!.bridge.turnLiveness("t1", "s1") === undefined)
    await b.bridge.followUp({ ...base, cwd: a.stateDir, agySessionId: first.agySessionId, permissionMode: "default", text: "ECHO asked" })
    await untilIdle(b)
    assert.deepEqual(frames(b).filter((f) => f.argv).map((f) => f.argv), [["acp", "--dangerously-skip-permissions"], ["acp"]])
    assert.equal(finalTexts(b).at(-1), "ECHO asked")
  } finally { await teardown(b ?? a) }
})

test("antigravity-bridge: a turn whose agent did not survive the restart is closed at boot", async () => {
  const a = rig({ daemon: true })
  let b: Rig | undefined
  try {
    await a.bridge.spawnDispatch({ ...base, cwd: a.stateDir, prompt: "SLOW", userText: "SLOW" })
    await until("the agent to speak", () => kinds(a).includes("assistant-text"))
    await a.bridge.shutdown()
    await stopAcpDaemon(a.stateDir, "s1") // a reboot: the daemon is gone with everything else
    b = rig({ daemon: true, stateDir: a.stateDir })
    await b.bridge.warmUp([{ ...base, cwd: a.stateDir }])
    assert.deepEqual(kinds(b).slice(-2), ["turn-end", "acp-note"])
    assert.match((records(b).at(-1) as { text: string }).text, /agent stopped while this turn was running/)
    const state = newTailState("t1", "s1", "/x")
    const backend = createAntigravityBackend({ stateDir: a.stateDir })
    for (const line of readFileSync(antigravityTranscriptPath(a.stateDir, "s1"), "utf8").split("\n")) backend.foldLine(state, line)
    assert.equal(state.turn, "idle", "the board stops spinning")
    // And it is written once: the next boot finds the turn closed.
    const before = kinds(b).length
    await b.bridge.warmUp([{ ...base, cwd: a.stateDir }])
    assert.equal(kinds(b).length, before)
  } finally { await teardown(b ?? a) }
})

test("antigravity-bridge: a dispatch racing a shutdown is refused, and the closed bridge holds no session", async () => {
  const r = rig({ daemon: true })
  try {
    const dispatch = r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, prompt: "ECHO a", userText: "a" })
    await r.bridge.shutdown()
    await assert.rejects(dispatch, /Antigravity bridge is closed/)
    assert.equal(r.bridge.turnLiveness("t1", "s1"), undefined)
    assert.equal(sent(r, "session/prompt").length, 0)
  } finally { await teardown(r) }
})

test("antigravity-bridge: a reading that cannot be had is held, so a poll does not start agy each time", async () => {
  const launches = (r: Rig) => frames(r).filter((f) => f.argv).length
  const signedOut = rig({ mode: "no-auth" })
  try {
    const first = await signedOut.bridge.models(signedOut.stateDir)
    assert.match(first.error ?? "", /not signed in/)
    assert.deepEqual(await signedOut.bridge.models(signedOut.stateDir), first)
    assert.equal(launches(signedOut), 1, "the second ask is answered from the first")
    await signedOut.bridge.models(signedOut.stateDir, { refresh: true })
    assert.equal(launches(signedOut), 2, "an explicit refresh asks again")
  } finally { await teardown(signedOut) }
  const failing = rig()
  try {
    writeFileSync(join(failing.stateDir, "usage-fails"), "")
    const usageRuns = () => frames(failing).filter((f) => f.argv?.[0] === "-p").length
    const first = await failing.bridge.quota(failing.stateDir)
    assert.equal(first.status, "unavailable")
    assert.deepEqual(await failing.bridge.quota(failing.stateDir), first)
    assert.equal(usageRuns(), 1, "the gauge's next poll runs nothing")
    rmSync(join(failing.stateDir, "usage-fails"))
    assert.equal((await failing.bridge.quota(failing.stateDir, { force: true })).status, "ok", "the gauge's click asks again")
    assert.equal(usageRuns(), 2)
  } finally { await teardown(failing) }
})

test("antigravity-bridge: update_steps records as TodoWrite and projects onto TodoBlock", async () => {
  const r = rig()
  try {
    await r.bridge.spawnDispatch({ ...base, cwd: r.stateDir, prompt: "STEPS", userText: "STEPS" })
    await untilIdle(r)
    const raw = readFileSync(antigravityTranscriptPath(r.stateDir, "s1"), "utf8")
    const messages = projectAntigravityTranscript(raw, "antigravity:s1", opencodeToolCards)
    const [card] = messages.flatMap((m) => m.tools)
    assert.ok(card)
    assert.equal(card.name, "TodoWrite")
    assert.equal(card.status, "completed")
    assert.deepEqual(card.todos, [
      { text: "Check setup", status: "completed" },
      { text: "Run task", status: "in_progress" },
      { text: "Finish up", status: "pending" },
    ])
    assert.equal(finalTexts(r).at(-1), "STEPS OK")
  } finally { await teardown(r) }
})
