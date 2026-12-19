import { closeSync, openSync, readSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import type { TranscriptMessage, TranscriptToolCall } from "@frizz/shared"
import { parseAcpRecord } from "./backend/acp-transcript.ts"
import { cleanAntigravityReasoning } from "./backend/antigravity-transcript.ts"
import { antigravityToolShape } from "./backend/antigravity-types.ts"
import type { OpencodeToolCardBuilder } from "./backend/opencode-transcript.ts"
import { createLineFramer, isWholeJsonLine, type LineHandler } from "./line-fold.ts"

// ---- antigravity sub-agent tracking & native transcript projection ----
// Antigravity (`agy acp`) runs sub-agents (`invoke_subagent`) in the background inside its own
// process and does not stream child events over ACP: the parent's `invoke_subagent` tool call
// settles in milliseconds with a launch ACK, and the child's own work happens silently until it
// sends a message back to the parent (which arrives as a self-started turn).
//
// `agy` DOES write both the parent's and every child's native transcript on disk at
// `<antigravityHome>/brain/<conversationId>/.system_generated/logs/transcript.jsonl`:
//   - the parent's native file records each `invoke_subagent` result (`conversationId` +
//     `logAbsoluteUri`), each child's report back (`SYSTEM_MESSAGE` with `sender=<conversationId>`),
//     and server-restart stops (`All your subagents and background tasks have been stopped...`);
//   - each child's native file records its opening prompt, model (with thinking level, e.g.
//     `gemini-4-neon-high`), token usage, reasoning, tool calls, background tasks, and final turn.
//
// This module is the Antigravity counterpart of `codex-subagents.ts`: a self-contained tracker
// wired to the tailer's `onLine` + `poll` seam, writing through a narrow sink into `state.subAgents`
// and `state.retiredSubAgents`, plus the native child transcript projector that backs `SubAgentSheet`.

export type AntigravityRetireStatus = "completed" | "failed" | "killed"

export interface AntigravitySubAgentProgress {
  activity?: string
  activityDetail?: string
  toolUses?: number
}

export interface AntigravitySubAgentSink {
  setLive(
    id: string,
    entry: {
      label: string
      startedAt: string
      subagentType?: string
      outputFile?: string
      taskId?: string
      progress?: AntigravitySubAgentProgress
    },
  ): void
  retire(
    id: string,
    finishedAt: string | undefined,
    status: AntigravityRetireStatus,
    extra?: { subagentType?: string; outputFile?: string; taskId?: string },
  ): void
}

export interface AntigravitySubAgentDeps {
  sink: AntigravitySubAgentSink
  antigravityHome?: string
  readAppended?: (path: string, offset: number) => { text: string; offset: number; restarted: boolean } | undefined
  readHeadLine?: (path: string) => string | undefined
}

export interface AntigravitySubAgentTracker {
  onLine(line: string): void
  poll(nowMs: number): void
  liveCount(): number
}

const EFFORTS = new Set(["low", "medium", "high", "xhigh", "max", "ultra", "ultracode"])
const RESOLVE_GRACE_MS = 2 * 60_000
const SLOTS_MAX = 128
const READ_WINDOW = 16 * 1024 * 1024
const TOOL_TEXT_MAX = 12_000

const SERVER_STOP_MARKER = "All your subagents and background tasks have been stopped"
const CREATED_SUBAGENT_MARKER = "Created the following subagent:"

export function defaultAntigravityHome(): string {
  return process.env.ANTIGRAVITY_HOME?.trim() || join(homedir(), ".gemini", "antigravity-cli")
}

export function antigravityHomeForProfile(accountDir?: string, homeDir = homedir()): string {
  if (accountDir && /^[a-z0-9][a-z0-9_-]{0,95}$/i.test(accountDir)) {
    return join(homeDir, ".gemini", accountDir)
  }
  return defaultAntigravityHome()
}

export function antigravityNativeTranscriptPath(antigravityHome: string, conversationId: string): string {
  return join(antigravityHome, "brain", conversationId, ".system_generated", "logs", "transcript.jsonl")
}

/** Split a trailing thinking-level suffix (`-low`..`-ultracode`) off an Antigravity native model id. */
export function splitAntigravityModelEffort(raw: string | undefined): { model: string; effort?: string } | undefined {
  const trimmed = raw?.trim()
  if (!trimmed) return undefined
  const at = trimmed.lastIndexOf("-")
  if (at > 0) {
    const tail = trimmed.slice(at + 1).toLowerCase()
    if (EFFORTS.has(tail)) return { model: trimmed.slice(0, at), effort: tail }
  }
  return { model: trimmed }
}

/** Strip trailing thinking-level suffix so a child's native model (`gemini-4-neon-high`) matches its
 *  parent session's base model id (`gemini-4-neon`) when resolving the shared context window. */
export function stripAntigravityModelEffort(raw: string | undefined): string | undefined {
  return splitAntigravityModelEffort(raw)?.model
}

/** Whether an Antigravity `TypeName` just means "inherit parent" rather than naming a distinct role. */
export function isAntigravityInheritedType(raw: string | undefined): boolean {
  const value = raw?.trim().toLowerCase()
  return !value || value === "self"
}

/** Whether an Antigravity `Model` argument just means "inherit parent" rather than naming a model. */
export function isAntigravityInheritedModel(raw: string | undefined): boolean {
  const value = raw?.trim().toLowerCase()
  return !value || value === "inherit"
}

/** Compose the dispatch profile cell for an Antigravity sub-agent (`web/lib/subAgentProfile.ts`).
 *  Never emits raw `"self"` or `"inherit"`: resolves inherited models from the child's observed
 *  `PLANNER_RESPONSE.model` first, then explicit model, then the parent's `acp-session.model`. */
export function formatAntigravitySubAgentCell(input: {
  typeName?: string
  model?: string
  observedModel?: string
  parentModel?: string
}): string | undefined {
  const role = isAntigravityInheritedType(input.typeName) ? undefined : input.typeName!.trim()
  const chosen = input.observedModel?.trim()
    || (!isAntigravityInheritedModel(input.model) ? input.model!.trim() : undefined)
    || input.parentModel?.trim()
  const parsed = splitAntigravityModelEffort(chosen)
  const cell = parsed ? (parsed.effort ? `${parsed.model}/${parsed.effort}` : parsed.model) : undefined
  const out = [role, cell].filter(Boolean).join(" ")
  return out || undefined
}

// ---- native transcript parsing helpers ------------------------------------------------------------

interface NativeToolCall {
  name?: unknown
  args?: Record<string, unknown>
}

interface NativeRecord {
  step_index?: unknown
  source?: unknown
  type?: unknown
  status?: unknown
  created_at?: unknown
  model?: unknown
  input_tokens?: unknown
  cache_read_tokens?: unknown
  output_tokens?: unknown
  thinking?: unknown
  content?: unknown
  error?: unknown
  tool_calls?: NativeToolCall[]
}

function parseNativeRecord(line: string): NativeRecord | undefined {
  if (!line.trim()) return undefined
  try {
    const raw = JSON.parse(line)
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as NativeRecord : undefined
  } catch {
    return undefined
  }
}

/** Antigravity's native `transcript.jsonl` stores each tool argument value as a JSON-encoded string
 *  (e.g. `"\"git status\""`, `"10000"`, `"[{\"Target\":\"a\"}]"`), and truncates very long strings.
 *  Decode each value safely without losing truncated content. */
export function parseNativeToolArgs(rawArgs: unknown): Record<string, unknown> {
  if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) return {}
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(rawArgs as Record<string, unknown>)) {
    if (typeof value !== "string") {
      out[key] = value
      continue
    }
    try {
      out[key] = JSON.parse(value)
    } catch {
      out[key] = decodeTruncatedJsonString(value)
    }
  }
  return out
}

function decodeTruncatedJsonString(raw: string): string {
  if (!raw.startsWith('"')) return raw
  let body = raw.slice(1)
  if (body.endsWith('"') && !body.endsWith('\\"')) body = body.slice(0, -1)
  return body
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, "\\")
}

/** Extract `{ conversationId, logAbsoluteUri }` from a native `invoke_subagent` GENERIC result. */
export function parseCreatedSubAgent(content: string): { conversationId: string; logAbsoluteUri?: string } | undefined {
  if (!content.includes(CREATED_SUBAGENT_MARKER) && !content.includes('"conversationId"')) return undefined
  const cid = /"conversationId"\s*:\s*"([A-Za-z0-9-]+)"/.exec(content)?.[1]
  if (!cid) return undefined
  const uri = /"logAbsoluteUri"\s*:\s*"([^"]+)"/.exec(content)?.[1]
  return { conversationId: cid, ...(uri ? { logAbsoluteUri: uri } : {}) }
}

interface ParsedSystemMessage {
  sender?: string
  timestamp?: string
  body: string
}

/** Unwrap Antigravity's `<SYSTEM_MESSAGE>\n[Message] timestamp=... sender=... priority=... content=...` envelope. */
export function parseNativeSystemMessage(content: string): ParsedSystemMessage {
  // Note: the preamble itself says "The following is a <SYSTEM_MESSAGE> not actually sent by the user",
  // so match the `[Message]` block directly (or the last `<SYSTEM_MESSAGE>\n` block) rather than the
  // first `<SYSTEM_MESSAGE>` occurrence.
  const stripped = content.replace(/\s*<\/SYSTEM_MESSAGE>\s*$/, "")
  const messageAt = stripped.indexOf("[Message] ")
  if (messageAt !== -1) {
    const slice = stripped.slice(messageAt)
    const header = /^\[Message\]\s+([^\n]*?)content=([\s\S]*)$/.exec(slice)
    if (header) {
      const meta = header[1]!
      const sender = /\bsender=([^\s]+)/.exec(meta)?.[1]
      const timestamp = /\btimestamp=([^\s]+)/.exec(meta)?.[1]
      return {
        ...(sender ? { sender } : {}),
        ...(timestamp ? { timestamp } : {}),
        body: header[2]!.trim(),
      }
    }
  }
  const tagAt = stripped.lastIndexOf("<SYSTEM_MESSAGE>\n")
  const inner = tagAt !== -1 ? stripped.slice(tagAt + "<SYSTEM_MESSAGE>\n".length) : stripped
  return { body: inner.trim() }
}

function resolveChildOutputPath(antigravityHome: string, conversationId: string, logAbsoluteUri?: string): string {
  const fallback = antigravityNativeTranscriptPath(antigravityHome, conversationId)
  if (!logAbsoluteUri?.startsWith("file://")) return fallback
  try {
    const candidate = resolve(fileURLToPath(logAbsoluteUri))
    const root = resolve(antigravityHome)
    if (candidate === root || candidate.startsWith(root + sep)) return candidate
  } catch { /* fall through to canonical brain path */ }
  return fallback
}

function stripGenericTimestamps(content: string): string {
  let text = content.replace(/\r\n?/g, "\n")
  text = text.replace(/^Created At: [^\n]*\n(?:Completed At: [^\n]*\n)?/, "")
  return text
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

// ---- native child transcript projection (for SubAgentSheet) ---------------------------------------

/** Project an Antigravity native `transcript.jsonl` into Frizz `TranscriptMessage[]` for SubAgentSheet. */
export function projectAntigravityNativeTranscript(
  raw: string,
  identityPrefix: string,
  buildCards: OpencodeToolCardBuilder,
  parentSessionId?: string,
): TranscriptMessage[] {
  const { handle, out } = createAntigravityNativeLineProjector(identityPrefix, buildCards, parentSessionId)
  const framer = createLineFramer(handle, isWholeJsonLine)
  framer.ingest(raw)
  framer.finalize()
  return out
}

/** The same projection a line at a time (line-fold.ts), for a retained fold over a child's file. */
export function createAntigravityNativeLineProjector(
  identityPrefix: string,
  buildCards: OpencodeToolCardBuilder,
  parentSessionId?: string,
): { handle: LineHandler; out: TranscriptMessage[] } {
  const out: TranscriptMessage[] = []
  let current: TranscriptMessage | undefined
  let turnReasoning: TranscriptMessage | undefined
  let thoughtSinceText = false
  let resolvedParentId = parentSessionId
  // Pending tool calls from the most recent PLANNER_RESPONSE, matched 1:1 against following GENERIC records.
  const pendingCalls: TranscriptToolCall[][] = []
  // Background tasks started inside the child (`status: "RUNNING"` with `task id: ...`) so their
  // cards settle once their completion/cancellation SYSTEM_MESSAGE arrives rather than reading live.
  const bgTaskCalls = new Map<string, TranscriptToolCall[]>()

  const close = () => {
    current = undefined
    thoughtSinceText = false
  }
  const openAssistant = (index: number, at: string | undefined): TranscriptMessage => {
    if (!current) {
      current = { sourceId: `${identityPrefix}:${index}`, role: "assistant", text: "", tools: [], parts: [], ...(at ? { at } : {}) }
      out.push(current)
    }
    return current
  }
  const appendText = (msg: TranscriptMessage, text: string, separate = false) => {
    const last = msg.parts[msg.parts.length - 1]
    if (last?.kind === "text") last.text = separate && last.text ? `${last.text}\n\n${text}` : last.text + text
    else msg.parts.push({ kind: "text", text })
    msg.text = msg.parts.filter((p) => p.kind === "text").map((p) => (p as { text: string }).text).join("\n\n")
  }
  const appendTool = (msg: TranscriptMessage, tool: TranscriptToolCall) => {
    const last = msg.parts[msg.parts.length - 1]
    if (last?.kind === "tools") last.tools.push(tool)
    else msg.parts.push({ kind: "tools", tools: [tool] })
    msg.tools.push(tool)
  }

  const handle = (line: string, _byteOffset: number, i: number): void => {
    const rec = parseNativeRecord(line)
    if (!rec || typeof rec.type !== "string") return
    const at = typeof rec.created_at === "string" ? rec.created_at : undefined

    switch (rec.type) {
      case "SYSTEM_MESSAGE": {
        close()
        turnReasoning = undefined
        pendingCalls.length = 0
        const content = typeof rec.content === "string" ? rec.content : ""
        if (!content.trim()) break
        const parsed = parseNativeSystemMessage(content)
        if (parsed.sender) {
          const bg = bgTaskCalls.get(parsed.sender)
          if (bg) {
            bgTaskCalls.delete(parsed.sender)
            const canceled = /\bwas canceled\b/i.test(parsed.body)
            const exitMatch = /Command exited with code (\d+)/.exec(parsed.body)
            const exitCode = exitMatch ? Number(exitMatch[1]) : undefined
            const failed = exitCode !== undefined && exitCode !== 0
            for (const call of bg) {
              call.status = canceled ? "cancelled" : failed ? "failed" : "completed"
              if (exitCode !== undefined && call.name === "Bash") call.exitCode = exitCode
            }
          }
        }
        if (content.includes(SERVER_STOP_MARKER)) {
          for (const bg of bgTaskCalls.values()) {
            for (const call of bg) call.status = "cancelled"
          }
          bgTaskCalls.clear()
        }
        const isOpening = out.length === 0
        if (isOpening && parsed.sender && !resolvedParentId && !parsed.sender.includes("/") && parsed.sender !== "system") {
          resolvedParentId = parsed.sender
        }
        const fromParent = isOpening || (Boolean(resolvedParentId) && parsed.sender === resolvedParentId)
        out.push({
          sourceId: `${identityPrefix}:${i}`,
          role: "user",
          text: parsed.body || content.trim(),
          tools: [],
          parts: [],
          ...(at ? { at } : {}),
          ...(!fromParent ? { wake: true } : {}),
        })
        break
      }
      case "USER_INPUT": {
        close()
        turnReasoning = undefined
        pendingCalls.length = 0
        const rawText = typeof rec.content === "string" ? rec.content : ""
        const extracted = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(rawText)?.[1] ?? rawText
        if (!extracted.trim()) break
        out.push({
          sourceId: `${identityPrefix}:${i}`,
          role: "user",
          text: extracted.trim(),
          tools: [],
          parts: [],
          ...(at ? { at } : {}),
        })
        break
      }
      case "PLANNER_RESPONSE": {
        pendingCalls.length = 0
        const thinking = typeof rec.thinking === "string" ? cleanAntigravityReasoning(rec.thinking) : ""
        if (thinking) {
          if (turnReasoning) {
            turnReasoning.text = `${turnReasoning.text}\n\n${thinking}`
            thoughtSinceText = true
          } else {
            close()
            turnReasoning = { sourceId: `${identityPrefix}:${i}:r`, role: "assistant", kind: "reasoning", text: thinking, tools: [], parts: [], ...(at ? { at } : {}) }
            out.push(turnReasoning)
          }
        }
        const prose = typeof rec.content === "string" ? rec.content.trim() : ""
        const rawCalls = Array.isArray(rec.tool_calls) ? rec.tool_calls : []
        if (prose) {
          const msg = openAssistant(i, at)
          appendText(msg, prose, thoughtSinceText)
          thoughtSinceText = false
        }
        if (rawCalls.length > 0) {
          const msg = openAssistant(i, at)
          thoughtSinceText = false
          for (let k = 0; k < rawCalls.length; k++) {
            const tc = rawCalls[k]!
            const name = typeof tc.name === "string" && tc.name ? tc.name : "tool"
            const args = parseNativeToolArgs(tc.args)
            if (name === "manage_task" && args.Action === "kill" && typeof args.TaskId === "string") {
              const bg = bgTaskCalls.get(args.TaskId)
              if (bg) {
                bgTaskCalls.delete(args.TaskId)
                for (const call of bg) call.status = "cancelled"
              }
            }
            // When the child messages its own parent, normalize recipient to "main" so SendMessageCard
            // reads "Reported" instead of "Steered" (ChatView sendMessageVerb).
            const normalizedArgs = name === "send_message" && resolvedParentId && args.Recipient === resolvedParentId
              ? { ...args, Recipient: "main" }
              : args
            const shaped = antigravityToolShape(name, normalizedArgs)
            const id = `${identityPrefix}:${i}:tc:${k}`
            const cards = buildCards({ id, name: shaped.name, input: shaped.input })
            const built = cards.length > 0 ? cards : [{ name: shaped.name }]
            for (const card of built) {
              card.status = "pending"
              appendTool(msg, card)
            }
            pendingCalls.push(built)
          }
        }
        // A response with no tool calls closes the current assistant step (subsequent text starts fresh).
        if (rawCalls.length === 0) {
          close()
          turnReasoning = undefined
        }
        break
      }
      case "GENERIC": {
        const group = pendingCalls.shift()
        if (!group) break
        const body = typeof rec.content === "string" ? stripGenericTimestamps(rec.content) : ""
        const isRunning = rec.status === "RUNNING"
        const exitMatch = /^Command exited with code (\d+)\./m.exec(body)
        const exitCode = exitMatch ? Number(exitMatch[1]) : undefined
        const failed = rec.status === "ERROR" || (exitCode !== undefined && exitCode !== 0)
        const marker = "Command output:\n"
        const atMarker = body.indexOf(marker)
        const output = atMarker !== -1 ? body.slice(atMarker + marker.length) : body
        for (const call of group) {
          if (isRunning) {
            call.status = "pending"
            if (call.name === "Bash") call.backgroundState = "background"
          } else {
            call.status = failed ? "failed" : "completed"
          }
          if (exitCode !== undefined && call.name === "Bash") call.exitCode = exitCode
          if (output && (!call.edit || call.status !== "completed")) {
            if (call.name === "Read") call.read = clip(output, TOOL_TEXT_MAX)
            else call.output = clip(output, TOOL_TEXT_MAX)
          }
        }
        if (isRunning) {
          const taskId = /task id:\s*([^\s]+)/i.exec(body)?.[1]
          if (taskId) bgTaskCalls.set(taskId, group)
        }
        break
      }
      case "ERROR_MESSAGE": {
        close()
        turnReasoning = undefined
        const message = typeof rec.error === "string" && rec.error.trim()
          ? rec.error.trim()
          : typeof rec.content === "string" && rec.content.trim()
            ? rec.content.trim()
            : "Antigravity error"
        out.push({
          sourceId: `${identityPrefix}:${i}`,
          role: "assistant",
          kind: "event",
          text: message,
          providerError: { message },
          tools: [],
          parts: [],
          ...(at ? { at } : {}),
        })
        break
      }
    }
  }
  return { handle, out }
}

// ---- live sub-agent tracker -----------------------------------------------------------------------

interface ParentNativeState {
  acpSessionId: string
  home: string
  path: string
  model?: string
  offset: number
  partial: string
}

interface Slot {
  callId: string
  acpSessionId?: string
  label: string
  prompt?: string
  startedAt: string
  rawType?: string
  rawModel?: string
  parentModel?: string
  observedModel?: string
  subagentType?: string
  conversationId?: string
  outputFile?: string
  // Byte cursor into the CHILD's native transcript.jsonl.
  offset: number
  partial: string
  live: boolean
  liveSinceMs: number
  // Set when the parent's native transcript reports completion or a server-restart stop for this child.
  parentTerminal?: { status: AntigravityRetireStatus; at?: string }
  // Child runtime tracking for live activity and turn-completion backstop.
  toolUses: number
  activity?: string
  activityDetail?: string
  openBgTasks: Set<string>
  openChildSubAgents: Set<string>
  hasOpenSchedule: boolean
  pendingTools: number
  lastPublishedSig?: string
  firstPolledAtMs: number
}

function summarizeToolActivity(name: string, args: Record<string, unknown>): { activity: string; activityDetail?: string } {
  const shaped = antigravityToolShape(name, args)
  const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined)
  if (shaped.name === "Bash") {
    const desc = str(shaped.input.description) ?? str(shaped.input.command)?.split("\n")[0]?.trim()
    return { activity: "Bash", ...(desc ? { activityDetail: clip(desc, 120) } : {}) }
  }
  const target = str(shaped.input.file_path) ?? str(shaped.input.query) ?? str(shaped.input.description) ?? str(args.Path)
  return { activity: shaped.name, ...(target ? { activityDetail: clip(target, 120) } : {}) }
}

export function createAntigravitySubAgentTracker(deps: AntigravitySubAgentDeps): AntigravitySubAgentTracker {
  const defaultHome = deps.antigravityHome ?? defaultAntigravityHome()
  const profileHome = (accountDir?: string): string =>
    deps.antigravityHome ?? antigravityHomeForProfile(accountDir)
  const readAppended = deps.readAppended ?? defaultReadAppended
  const readHeadLine = deps.readHeadLine ?? defaultReadHeadLine

  const parents = new Map<string, ParentNativeState>()
  let currentAcpSessionId: string | undefined
  let currentSessionModel: string | undefined
  let currentHome = defaultHome
  const slots = new Map<string, Slot>()
  const byConversationId = new Map<string, string>()
  // Native child spawns that appeared in the parent's native file before we saw their Frizz tool-call line.
  const unmatchedSpawns: Array<{ acpSessionId: string; conversationId: string; outputFile: string; createdAt?: string; headBody?: string }> = []

  function computeCell(slot: Slot): string | undefined {
    return formatAntigravitySubAgentCell({
      typeName: slot.rawType,
      model: slot.rawModel,
      observedModel: slot.observedModel,
      parentModel: slot.parentModel,
    })
  }

  function publish(slot: Slot, force = false): void {
    slot.subagentType = computeCell(slot)
    const progress: AntigravitySubAgentProgress | undefined = slot.toolUses > 0 || slot.activity
      ? {
          ...(slot.activity ? { activity: slot.activity } : {}),
          ...(slot.activityDetail ? { activityDetail: slot.activityDetail } : {}),
          ...(slot.toolUses > 0 ? { toolUses: slot.toolUses } : {}),
        }
      : undefined
    const sig = `${slot.label}\0${slot.subagentType ?? ""}\0${slot.outputFile ?? ""}\0${slot.conversationId ?? ""}\0${progress?.activity ?? ""}\0${progress?.activityDetail ?? ""}\0${progress?.toolUses ?? ""}`
    if (!force && sig === slot.lastPublishedSig) return
    slot.lastPublishedSig = sig
    deps.sink.setLive(slot.callId, {
      label: slot.label,
      startedAt: slot.startedAt,
      ...(slot.subagentType ? { subagentType: slot.subagentType } : {}),
      ...(slot.outputFile ? { outputFile: slot.outputFile } : {}),
      ...(slot.conversationId ? { taskId: slot.conversationId } : {}),
      ...(progress ? { progress } : {}),
    })
  }

  function retire(slot: Slot, at: string | undefined, status: AntigravityRetireStatus): void {
    if (!slot.live) return
    slot.live = false
    slot.subagentType = computeCell(slot)
    slot.lastPublishedSig = undefined
    deps.sink.retire(slot.callId, at, status, {
      ...(slot.subagentType ? { subagentType: slot.subagentType } : {}),
      ...(slot.outputFile ? { outputFile: slot.outputFile } : {}),
      ...(slot.conversationId ? { taskId: slot.conversationId } : {}),
    })
  }

  function bindSlot(slot: Slot, conversationId: string, outputFile: string): void {
    if (slot.conversationId === conversationId && slot.outputFile === outputFile) return
    slot.conversationId = conversationId
    slot.outputFile = outputFile
    byConversationId.set(conversationId, slot.callId)
    if (slot.live) publish(slot, true)
  }

  function evictOldestRetired(): void {
    if (slots.size <= SLOTS_MAX) return
    for (const [id, slot] of slots) {
      if (slot.live) continue
      slots.delete(id)
      if (slot.conversationId && byConversationId.get(slot.conversationId) === id) {
        byConversationId.delete(slot.conversationId)
      }
      if (slots.size <= SLOTS_MAX) return
    }
  }

  function ensureParent(acpSessionId: string, model?: string, accountDir?: string): ParentNativeState {
    const home = profileHome(accountDir)
    let parent = parents.get(acpSessionId)
    if (!parent) {
      parent = {
        acpSessionId,
        home,
        path: antigravityNativeTranscriptPath(home, acpSessionId),
        model,
        offset: 0,
        partial: "",
      }
      parents.set(acpSessionId, parent)
    } else {
      if (model) parent.model = model
      if (accountDir && parent.home !== home && parent.offset === 0) {
        parent.home = home
        parent.path = antigravityNativeTranscriptPath(home, acpSessionId)
      }
    }
    return parent
  }

  function matchSpawnToUnboundSlot(acpSessionId: string, conversationId: string, outputFile: string, headBody?: string): Slot | undefined {
    const candidates: Slot[] = []
    for (const slot of slots.values()) {
      if (slot.conversationId) continue
      if (slot.acpSessionId && slot.acpSessionId !== acpSessionId) continue
      candidates.push(slot)
    }
    if (candidates.length === 0) return undefined
    // Exact prompt-prefix match handles parallel invoke_subagent results that land out of order.
    if (headBody) {
      const match = candidates.find((slot) => {
        const prompt = slot.prompt?.trim()
        if (!prompt) return false
        const probe = prompt.slice(0, Math.min(80, prompt.length))
        return headBody.startsWith(probe) || headBody.includes(probe)
      })
      if (match) return match
    }
    // Fallback: oldest unbound slot in dispatch order.
    return candidates[0]
  }

  function tryBindFromUnmatched(slot: Slot): void {
    if (slot.conversationId || unmatchedSpawns.length === 0) return
    const prompt = slot.prompt?.trim()
    const probe = prompt ? prompt.slice(0, Math.min(80, prompt.length)) : undefined
    let idx = -1
    if (probe) {
      idx = unmatchedSpawns.findIndex((s) => (!slot.acpSessionId || s.acpSessionId === slot.acpSessionId) && s.headBody && (s.headBody.startsWith(probe) || s.headBody.includes(probe)))
    }
    if (idx === -1) {
      idx = unmatchedSpawns.findIndex((s) => !slot.acpSessionId || s.acpSessionId === slot.acpSessionId)
    }
    if (idx === -1) return
    const [spawn] = unmatchedSpawns.splice(idx, 1)
    bindSlot(slot, spawn!.conversationId, spawn!.outputFile)
  }

  function pollParent(parent: ParentNativeState): void {
    const read = readAppended(parent.path, parent.offset)
    if (!read) return
    if (read.restarted) parent.partial = ""
    parent.offset = read.offset
    if (!read.text) return
    const lines = (parent.partial + read.text).split("\n")
    parent.partial = lines.pop() ?? ""
    for (const line of lines) {
      const rec = parseNativeRecord(line)
      if (!rec) continue
      const at = typeof rec.created_at === "string" ? rec.created_at : undefined
      const atMs = at ? Date.parse(at) : Number.NaN

      if (rec.type === "GENERIC" && typeof rec.content === "string") {
        const created = parseCreatedSubAgent(rec.content)
        if (!created) continue
        if (byConversationId.has(created.conversationId)) continue
        const outputFile = resolveChildOutputPath(parent.home, created.conversationId, created.logAbsoluteUri)
        const firstLine = readHeadLine(outputFile)
        const firstRec = firstLine ? parseNativeRecord(firstLine) : undefined
        const headBody = typeof firstRec?.content === "string" ? parseNativeSystemMessage(firstRec.content).body : undefined
        const matched = matchSpawnToUnboundSlot(parent.acpSessionId, created.conversationId, outputFile, headBody)
        if (matched) {
          bindSlot(matched, created.conversationId, outputFile)
        } else {
          unmatchedSpawns.push({ acpSessionId: parent.acpSessionId, conversationId: created.conversationId, outputFile, createdAt: at, headBody })
          if (unmatchedSpawns.length > SLOTS_MAX) unmatchedSpawns.shift()
        }
        continue
      }

      if (rec.type === "PLANNER_RESPONSE" && Array.isArray(rec.tool_calls)) {
        for (const tc of rec.tool_calls) {
          const name = typeof tc.name === "string" ? tc.name : ""
          if (name === "send_message") {
            const args = parseNativeToolArgs(tc.args)
            const recipient = typeof args.Recipient === "string" ? args.Recipient.trim() : undefined
            const callId = recipient ? byConversationId.get(recipient) : undefined
            const slot = callId ? slots.get(callId) : undefined
            if (!slot) continue
            if (Number.isFinite(atMs) && Number.isFinite(slot.liveSinceMs) && atMs < slot.liveSinceMs - 2_000) continue
            slot.live = true
            slot.parentTerminal = undefined
            if (Number.isFinite(atMs)) slot.liveSinceMs = atMs
            publish(slot, true)
          } else if (name === "manage_subagents") {
            const args = parseNativeToolArgs(tc.args)
            const action = typeof args.Action === "string" ? args.Action : undefined
            if (action === "kill_all") {
              for (const slot of slots.values()) {
                if (!slot.live || (slot.acpSessionId && slot.acpSessionId !== parent.acpSessionId)) continue
                if (Number.isFinite(atMs) && Number.isFinite(slot.liveSinceMs) && atMs < slot.liveSinceMs - 2_000) continue
                slot.parentTerminal = { status: "killed", at }
              }
            } else if (action === "kill" && Array.isArray(args.ConversationIds)) {
              for (const rawId of args.ConversationIds) {
                if (typeof rawId !== "string") continue
                const callId = byConversationId.get(rawId)
                const slot = callId ? slots.get(callId) : undefined
                if (!slot?.live) continue
                if (Number.isFinite(atMs) && Number.isFinite(slot.liveSinceMs) && atMs < slot.liveSinceMs - 2_000) continue
                slot.parentTerminal = { status: "killed", at }
              }
            }
          }
        }
        continue
      }

      if (rec.type === "SYSTEM_MESSAGE" && typeof rec.content === "string") {
        if (rec.content.includes(SERVER_STOP_MARKER)) {
          for (const slot of slots.values()) {
            if (!slot.live) continue
            if (slot.acpSessionId && slot.acpSessionId !== parent.acpSessionId) continue
            if (Number.isFinite(atMs) && Number.isFinite(slot.liveSinceMs) && atMs < slot.liveSinceMs - 2_000) continue
            slot.parentTerminal = { status: "killed", at }
          }
          continue
        }
        const parsed = parseNativeSystemMessage(rec.content)
        if (!parsed.sender) continue
        const callId = byConversationId.get(parsed.sender)
        if (!callId) continue
        const slot = slots.get(callId)
        if (!slot || !slot.live) continue
        if (Number.isFinite(atMs) && Number.isFinite(slot.liveSinceMs) && atMs < slot.liveSinceMs - 2_000) continue
        slot.parentTerminal = { status: "completed", at: at ?? parsed.timestamp }
      }
    }
  }

  function foldChild(slot: Slot, nowMs: number): void {
    if (!slot.outputFile) return
    const read = readAppended(slot.outputFile, slot.offset)
    if (!read) return
    if (read.restarted) {
      slot.partial = ""
      slot.openBgTasks.clear()
      slot.openChildSubAgents.clear()
      slot.hasOpenSchedule = false
      slot.pendingTools = 0
    }
    slot.offset = read.offset
    if (!read.text) return
    const lines = (slot.partial + read.text).split("\n")
    slot.partial = lines.pop() ?? ""
    let terminalStatus: AntigravityRetireStatus | undefined
    let terminalAt: string | undefined

    for (const line of lines) {
      const rec = parseNativeRecord(line)
      if (!rec || typeof rec.type !== "string") continue
      const at = typeof rec.created_at === "string" ? rec.created_at : undefined
      const atMs = at ? Date.parse(at) : Number.NaN
      const afterLive = !Number.isFinite(atMs) || !Number.isFinite(slot.liveSinceMs) || atMs >= slot.liveSinceMs - 2_000

      if (rec.type === "PLANNER_RESPONSE") {
        if (typeof rec.model === "string" && rec.model.trim()) slot.observedModel = rec.model.trim()
        const rawCalls = Array.isArray(rec.tool_calls) ? rec.tool_calls : []
        if (rawCalls.length > 0) {
          terminalStatus = undefined
          terminalAt = undefined
          slot.pendingTools = rawCalls.length
          slot.toolUses += rawCalls.length
          for (const tc of rawCalls) {
            const name = typeof tc.name === "string" ? tc.name : ""
            const args = parseNativeToolArgs(tc.args)
            if (name === "schedule") slot.hasOpenSchedule = true
            if (name === "manage_task" && args.Action === "kill" && typeof args.TaskId === "string") {
              slot.openBgTasks.delete(args.TaskId)
            }
            if (name) {
              const summary = summarizeToolActivity(name, args)
              slot.activity = summary.activity
              slot.activityDetail = summary.activityDetail
            }
          }
        } else {
          slot.pendingTools = 0
          if (afterLive && rec.status === "ERROR") {
            terminalStatus = "failed"
            terminalAt = at
          } else if (afterLive && rec.status === "DONE" && slot.openBgTasks.size === 0 && slot.openChildSubAgents.size === 0 && !slot.hasOpenSchedule) {
            terminalStatus = "completed"
            terminalAt = at
          }
        }
      } else if (rec.type === "GENERIC") {
        if (slot.pendingTools > 0) slot.pendingTools--
        const content = typeof rec.content === "string" ? rec.content : ""
        if (rec.status === "RUNNING") {
          const taskId = /task id:\s*([^\s]+)/i.exec(content)?.[1]
          if (taskId) slot.openBgTasks.add(taskId)
        }
        const nested = parseCreatedSubAgent(content)
        if (nested) slot.openChildSubAgents.add(nested.conversationId)
      } else if (rec.type === "SYSTEM_MESSAGE" && typeof rec.content === "string") {
        if (rec.content.includes(SERVER_STOP_MARKER)) {
          slot.openBgTasks.clear()
          slot.openChildSubAgents.clear()
          slot.hasOpenSchedule = false
          continue
        }
        const parsed = parseNativeSystemMessage(rec.content)
        if (parsed.sender) {
          const matchedKnown = slot.openBgTasks.delete(parsed.sender) || slot.openChildSubAgents.delete(parsed.sender)
          if (!matchedKnown && slot.hasOpenSchedule && afterLive) slot.hasOpenSchedule = false
        }
        if (afterLive) {
          terminalStatus = undefined
          terminalAt = undefined
        }
      }
    }

    if (slot.live) {
      if (terminalStatus) {
        retire(slot, terminalAt ?? new Date(nowMs).toISOString(), terminalStatus)
      } else {
        publish(slot)
      }
    }
  }

  return {
    onLine(line: string): void {
      if (
        !line.includes('"acp-session"') &&
        !line.includes('"tool-call"') &&
        !line.includes('"tool-result"')
      ) return
      const rec = parseAcpRecord(line)
      if (!rec) return
      if (rec.kind === "acp-session") {
        currentAcpSessionId = rec.acpSessionId
        if (rec.model) currentSessionModel = rec.model
        currentHome = profileHome(rec.accountDir)
        ensureParent(rec.acpSessionId, rec.model, rec.accountDir)
        return
      }
      if (rec.kind === "tool-call") {
        const input = (rec.input && typeof rec.input === "object" && !Array.isArray(rec.input))
          ? rec.input as Record<string, unknown>
          : {}
        if (rec.name === "Agent") {
          const id = rec.id
          if (!id) return
          const startedAt = rec.at ?? ""
          const rawType = typeof input.subagent_type === "string" && input.subagent_type.trim() ? input.subagent_type.trim() : undefined
          const rawModel = typeof input.model === "string" && input.model.trim() ? input.model.trim() : undefined
          const label = typeof input.description === "string" && input.description.trim() ? input.description.trim() : "sub-agent"
          const prompt = typeof input.prompt === "string" && input.prompt.trim() ? input.prompt.trim() : undefined
          const slot: Slot = {
            callId: id,
            acpSessionId: currentAcpSessionId,
            label,
            prompt,
            startedAt,
            rawType,
            rawModel,
            parentModel: currentSessionModel,
            offset: 0,
            partial: "",
            live: true,
            liveSinceMs: Date.parse(startedAt),
            toolUses: 0,
            openBgTasks: new Set(),
            openChildSubAgents: new Set(),
            hasOpenSchedule: false,
            pendingTools: 0,
            firstPolledAtMs: 0,
          }
          slots.set(id, slot)
          evictOldestRetired()
          tryBindFromUnmatched(slot)
          publish(slot, true)
          return
        }
        if (rec.name === "send_message" || rec.name === "SendMessage") {
          const recipient = typeof input.Recipient === "string" ? input.Recipient.trim()
            : typeof input.to === "string" ? input.to.trim()
            : undefined
          if (!recipient) return
          const callId = byConversationId.get(recipient)
          const slot = callId ? slots.get(callId) : undefined
          if (!slot || slot.live) return
          slot.live = true
          slot.parentTerminal = undefined
          slot.liveSinceMs = rec.at ? Date.parse(rec.at) : Number.NaN
          publish(slot, true)
          return
        }
        if (rec.name === "manage_subagents") {
          const action = typeof input.Action === "string" ? input.Action : undefined
          if (action === "kill_all") {
            for (const slot of slots.values()) if (slot.live) retire(slot, rec.at, "killed")
          } else if (action === "kill" && Array.isArray(input.ConversationIds)) {
            for (const rawId of input.ConversationIds) {
              if (typeof rawId !== "string") continue
              const callId = byConversationId.get(rawId)
              const slot = callId ? slots.get(callId) : undefined
              if (slot?.live) retire(slot, rec.at, "killed")
            }
          }
          return
        }
        return
      }
      if (rec.kind === "tool-result") {
        const slot = slots.get(rec.id)
        if (!slot) return
        const meta = rec as { failed?: boolean; cancelled?: boolean; text?: string; at?: string }
        if (meta.cancelled || meta.failed) {
          retire(slot, meta.at, meta.cancelled ? "killed" : "failed")
          return
        }
        if (typeof meta.text === "string" && meta.text) {
          const created = parseCreatedSubAgent(meta.text)
          if (created) {
            const home = (slot.acpSessionId ? parents.get(slot.acpSessionId)?.home : undefined) ?? currentHome
            const outputFile = resolveChildOutputPath(home, created.conversationId, created.logAbsoluteUri)
            bindSlot(slot, created.conversationId, outputFile)
          }
        }
      }
    },

    poll(nowMs: number): void {
      for (const parent of parents.values()) pollParent(parent)
      for (const slot of slots.values()) {
        if (!slot.live) continue
        if (!slot.firstPolledAtMs) slot.firstPolledAtMs = nowMs
        if (slot.outputFile) foldChild(slot, nowMs)
        if (slot.live && slot.parentTerminal) {
          const term = slot.parentTerminal
          slot.parentTerminal = undefined
          retire(slot, term.at || new Date(nowMs).toISOString(), term.status)
          continue
        }
        if (slot.live && !slot.conversationId) {
          const startedMs = Date.parse(slot.startedAt)
          const age = Number.isFinite(startedMs) ? nowMs - startedMs : nowMs - slot.firstPolledAtMs
          if (age > RESOLVE_GRACE_MS) {
            // Never resolved a native conversationId (deleted brain dir or old unlinked call).
            // Retire instead of pinning the thread Active forever.
            retire(slot, slot.startedAt || new Date(nowMs).toISOString(), "completed")
          }
        }
      }
    },

    liveCount(): number {
      let n = 0
      for (const slot of slots.values()) if (slot.live) n++
      return n
    },
  }
}

function defaultReadHeadLine(path: string): string | undefined {
  let fd: number | undefined
  try {
    fd = openSync(path, "r")
    const buf = Buffer.allocUnsafe(8192)
    const n = readSync(fd, buf, 0, buf.length, 0)
    if (n <= 0) return undefined
    const text = buf.toString("utf8", 0, n)
    const nl = text.indexOf("\n")
    return nl >= 0 ? text.slice(0, nl) : text
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) try { closeSync(fd) } catch {}
  }
}

function defaultReadAppended(path: string, offset: number): { text: string; offset: number; restarted: boolean } | undefined {
  let size: number
  try {
    size = statSync(path).size
  } catch {
    return undefined
  }
  const restarted = size < offset
  const from = restarted ? 0 : offset
  if (size <= from) return { text: "", offset: from, restarted }
  try {
    const fd = openSync(path, "r")
    try {
      const want = Math.min(READ_WINDOW, size - from)
      const buf = Buffer.allocUnsafe(want)
      const read = readSync(fd, buf, 0, want, from)
      const lastNl = buf.lastIndexOf(0x0a, read - 1)
      const end = read < size - from && lastNl >= 0 ? lastNl + 1 : read
      return { text: buf.toString("utf8", 0, end), offset: from + end, restarted }
    } finally {
      closeSync(fd)
    }
  } catch {
    return undefined
  }
}
