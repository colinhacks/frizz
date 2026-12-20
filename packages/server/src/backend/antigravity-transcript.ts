import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { TranscriptMessage } from "@frizz/shared"
import { applyEvent } from "../tailer.ts"
import { parseAcpLine, parseAcpRecord, projectAcpTranscript, type AcpUserRecordProjector, type WrittenTranscriptDialect } from "./acp-transcript.ts"
import { antigravityToolShape } from "./antigravity-types.ts"
import { frizzToolDialect, type OpencodeToolCardBuilder } from "./opencode-transcript.ts"
import type { AgentBackend, BuiltCommand, FoldState, LimitFault, ResumeOpts, SpawnOpts } from "./types.ts"

// An Antigravity thread's transcript: a file FRIZZ writes at `<stateDir>/antigravity/<frizz session
// id>.jsonl`, because `agy acp` streams `session/update` notifications and keeps its history to itself.
// It is the ACP file format (acp-transcript.ts): one `acp-session` header, `acp-note`s, then
// NormalizedEvents, so the fold and the rest of the board need nothing new. Its tool records are written
// in the vocabulary Claude's are (antigravity-types.ts `antigravityToolShape`), and drawn by the same
// card builder, which is how OpenCode's file is read too.

export const ANTIGRAVITY_TRANSCRIPT_DIR = "antigravity"

export function antigravityTranscriptPath(stateDir: string, sessionId: string): string {
  return join(stateDir, ANTIGRAVITY_TRANSCRIPT_DIR, `${sessionId}.jsonl`)
}

// agy can end a turn with a warning instead of failing the ACP request. Only its standalone
// warning counts as a limit in ordinary text; a mention in a response or a tool result does not.
export function antigravityLimit(text: string, at: string, providerError = false): LimitFault | undefined {
  const start = Date.parse(at)
  if (!Number.isFinite(start)) return undefined
  const warning = /^⚠\uFE0F?\s+individual quota reached\b[^\n]*?\bresets in\s+([\d dhms]+)\.?$/i.exec(text.trim())
  if (!warning && !(providerError && /\b(?:quota[_ ](?:exhausted|exceeded)|(?:reached|exhausted) your (?:usage limit|quota)|(?:individual quota|quota limit) reached)\b/i.test(text))) return undefined
  const fault: LimitFault = { window: "unknown", at }
  const duration = warning?.[1] ?? /\bresets in\s+([\d dhms]+)/i.exec(text)?.[1]
  const parts = duration?.trim().match(/^(?:(\d+)d\s*)?(?:(\d+)h\s*)?(?:(\d+)m\s*)?(?:(\d+)s)?$/i)
  if (parts) {
    const seconds = Number(parts[1] ?? 0) * 86400 + Number(parts[2] ?? 0) * 3600 + Number(parts[3] ?? 0) * 60 + Number(parts[4] ?? 0)
    const reset = new Date(start + seconds * 1000)
    if (seconds > 0 && seconds <= 31 * 86400 && Number.isFinite(reset.getTime())) fault.resetAt = reset.toISOString()
  }
  return fault
}

export function createAntigravityBackend(opts: { stateDir: string }): AgentBackend {
  return {
    kind: "antigravity",
    buildSpawn(_o: SpawnOpts): BuiltCommand { throw new Error("antigravity runs through its ACP bridge; this argv builder has no live caller") },
    buildResume(_o: ResumeOpts): BuiltCommand { throw new Error("antigravity runs through its ACP bridge; this argv builder has no live caller") },
    transcriptPath(sessionId: string): string | undefined { return antigravityTranscriptPath(opts.stateDir, sessionId) },
    parseLine: parseAcpLine,
    foldLine(state: FoldState, line: string): void {
      const rec = parseAcpRecord(line)
      if (!rec) return
      if (rec.kind === "acp-session") {
        state.antigravityProfile = rec.accountDir ?? "default"
        if (rec.model) { state.model = rec.model; state.profileAt = rec.at; state.profileRevision = (state.profileRevision ?? 0) + 1 }
        return
      }
      // The bridge flushes a message's text as it streams, so an `assistant-text` record is a PIECE.
      const messageId = (rec as { messageId?: unknown }).messageId
      for (const ev of parseAcpLine(line)) {
        applyEvent(state, ev.kind === "assistant-text" ? { ...ev, streamed: typeof messageId === "string" ? { messageId } : {} } : ev)
        const fault = ev.kind === "provider-error" && !ev.error.retrying && ev.at
          ? antigravityLimit(ev.error.message, ev.at, true)
          : ev.kind === "turn-end" && ev.finalText && ev.at ? antigravityLimit(ev.finalText, ev.at) : undefined
        if (fault) {
          state.apiFault = true
          state.limitFault = { ...fault, antigravityProfile: state.antigravityProfile ?? "default" }
        }
      }
    },
  }
}

export interface AntigravityKnownCalls {
  /** Calls that have their result, oldest first. */
  settled: string[]
  /** Calls with no result yet. `inOpenTurn`: made in the turn the file leaves open. */
  open: Array<{ id: string; name: string; background: boolean; inOpenTurn: boolean; at?: string; command?: string }>
  /** The agent holds an active `schedule` of its own: a timer inside the `agy` process, which ends with it. */
  scheduled: boolean
  /** When the newest sub-agent dispatch (or message to one) was made, if no turn the agent started by
   *  itself, which is where a report lands, has begun since; otherwise null. */
  unreportedSubAgentAt: string | null
}

// What a hibernation would kill that a call's result does not show. Measured on this Mac's 105
// Antigravity transcripts, 2026-12-09: a background `run_command` keeps its call open until the command
// ends (open for up to 13 days, a dev server), so an open call is a running command. `invoke_subagent`
// answers in about a second (42 of 42) and the child reports later, either into the turn that is still
// running or as a turn the agent starts by itself; nothing names which child a report came from. So a
// sub-agent may still be working until a turn the agent started by itself follows its dispatch: a turn
// the person started proves nothing about it. With several children, the first report clears them all,
// the one reading this file cannot tell apart. `send_message` wakes a child that already exists, so it
// counts as a dispatch.
const SUB_AGENT_TOOLS = new Set(["Agent", "send_message", "SendMessage"])
// Grace past a one-shot `schedule` timer's `DurationSeconds` before treating it as expired when no
// synthetic wake arrived (e.g. cancelled early by TimerCondition or dropped while detached).
const ONE_SHOT_SCHEDULE_GRACE_MS = 60_000

interface TrackedSchedule {
  recurring: boolean
  expiresAtMs: number | null
  taskId?: string
}

/** The tool calls a transcript already holds. A bridge reattaching to a running agent starts from
 *  these: a call that spans the restart is settled where it was written, and a closing frame the daemon
 *  replays for a call that has its result is not a new call. */
export function antigravityToolCalls(path: string, nowMs = Date.now()): AntigravityKnownCalls {
  let text: string
  try { text = readFileSync(path, "utf8") } catch { return { settled: [], open: [], scheduled: false, unreportedSubAgentAt: null } }
  const settled: string[] = []
  const open = new Map<string, { id: string; name: string; background: boolean; turn: number; at?: string; command?: string }>()
  const pendingSchedules = new Map<string, TrackedSchedule>()
  const armedSchedules = new Map<string, TrackedSchedule>()
  let turn = 0
  let turnOpen = false
  let subAgentAt: string | null = null
  let woken = false
  let nativeSession: string | undefined
  for (const line of text.split("\n")) {
    if (!line.includes('"acp-session"') && !line.includes('"tool-call"') && !line.includes('"tool-result"') && !line.includes('"turn-start"') && !line.includes('"turn-end"') && !line.includes('"synthetic"')) continue
    const rec = parseAcpRecord(line)
    if (!rec) continue
    // The Frizz transcript spans multiple native agents. Only a NEW native session ends the
    // previous one's work; on reattachment the bridge can repeat a header to fill in a profile.
    if (rec.kind === "acp-session" && rec.acpSessionId) {
      if (nativeSession && nativeSession !== rec.acpSessionId) {
        settled.length = 0
        open.clear()
        pendingSchedules.clear()
        armedSchedules.clear()
        subAgentAt = null
        woken = turnOpen = false
      }
      nativeSession = rec.acpSessionId
      continue
    }
    // The bridge writes a synthetic user message right before the turn-start of a turn the agent began.
    if (rec.kind === "user-message") { woken = (rec as { synthetic?: unknown }).synthetic === true; continue }
    if (rec.kind === "turn-start") {
      turn++
      turnOpen = true
      if (woken) {
        subAgentAt = null
        for (const [id, sched] of armedSchedules) if (!sched.recurring) armedSchedules.delete(id)
      }
      woken = false
    } else if (rec.kind === "turn-end") {
      turnOpen = false
    } else if (rec.kind === "tool-call") {
      const input = (rec.input && typeof rec.input === "object" && !Array.isArray(rec.input)) ? rec.input as Record<string, unknown> : {}
      const command = typeof input.command === "string" && input.command.trim() ? input.command.trim() : undefined
      const at = typeof rec.at === "string" && rec.at ? rec.at : undefined
      open.set(rec.id, {
        id: rec.id,
        name: rec.name,
        background: input.run_in_background === true,
        turn,
        ...(at ? { at } : {}),
        ...(command ? { command } : {}),
      })
      if (rec.name === "schedule") {
        const hasCron = typeof input.CronExpression === "string" && input.CronExpression.trim() !== ""
        const durationSec = typeof input.DurationSeconds === "number" && Number.isFinite(input.DurationSeconds) && input.DurationSeconds > 0
          ? input.DurationSeconds
          : undefined
        const atMs = at ? Date.parse(at) : Number.NaN
        if (!hasCron && durationSec !== undefined && Number.isFinite(atMs)) {
          pendingSchedules.set(rec.id, { recurring: false, expiresAtMs: atMs + durationSec * 1000 + ONE_SHOT_SCHEDULE_GRACE_MS })
        } else {
          pendingSchedules.set(rec.id, { recurring: true, expiresAtMs: null })
        }
      } else if (rec.name === "manage_task" && input.Action === "kill" && typeof input.TaskId === "string" && input.TaskId.trim()) {
        const taskId = input.TaskId.trim()
        for (const [id, sched] of armedSchedules) if (sched.taskId === taskId) armedSchedules.delete(id)
      }
      // A dispatch with no readable time still holds: the bridge reads an unparseable instant as recent.
      if (SUB_AGENT_TOOLS.has(rec.name)) subAgentAt = rec.at ?? ""
    } else if (rec.kind === "tool-result") {
      open.delete(rec.id)
      settled.push(rec.id)
      const pending = pendingSchedules.get(rec.id)
      if (pending) {
        pendingSchedules.delete(rec.id)
        const meta = rec as { failed?: unknown; cancelled?: unknown; text?: unknown }
        if (meta.failed !== true && meta.cancelled !== true) {
          const taskId = typeof meta.text === "string"
            ? /(?:task[ _-]?id|schedule[ _-]?id|id)\s*[:=]\s*["`]?([A-Za-z0-9/_-]{4,})/i.exec(meta.text)?.[1]
            : undefined
          armedSchedules.set(rec.id, { ...pending, ...(taskId ? { taskId } : {}) })
        }
      }
    }
  }
  const scheduled = [...pendingSchedules.values(), ...armedSchedules.values()].some(
    (sched) => sched.recurring || sched.expiresAtMs === null || nowMs < sched.expiresAtMs,
  )
  return {
    settled,
    open: [...open.values()].map(({ turn: madeIn, ...call }) => ({ ...call, inOpenTurn: turnOpen && madeIn === turn })),
    scheduled,
    unreportedSubAgentAt: subAgentAt,
  }
}

// Gemini emits this literal placeholder as its entire thought chunk or as a leading line before real
// reasoning prose (25 occurrences across the first 6 Antigravity threads, 10 of them solo). Stripping
// it removes the empty line from real blocks and lets solo-filler steps drop out completely so tool
// calls on either side coalesce into one `Ran N tool calls` run.
const ANTIGRAVITY_REASONING_FILLER = /^I['’]m thinking through how to approach this\.?$/i

export function cleanAntigravityReasoning(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((line) => !ANTIGRAVITY_REASONING_FILLER.test(line.trim()))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

export function projectAntigravityTranscript(raw: string, identityPrefix: string, buildCards: OpencodeToolCardBuilder, userProjector?: AcpUserRecordProjector): TranscriptMessage[] {
  return projectAcpTranscript(raw, identityPrefix, userProjector, antigravityDialect(buildCards))
}

/** How an Antigravity transcript differs from a plain ACP one, for the projector and the retained fold alike. */
export function antigravityDialect(buildCards: OpencodeToolCardBuilder): WrittenTranscriptDialect {
  return {
    // Legacy transcripts written before `update_steps` mapped onto `TodoWrite` still render as TodoBlock.
    ...frizzToolDialect((block) => {
      if (block.name === "update_steps") {
        const shaped = antigravityToolShape(block.name, block.input)
        return buildCards({ ...block, name: shaped.name, input: shaped.input })
      }
      return buildCards(block)
    }),
    reasoning: (text) => cleanAntigravityReasoning(text) || null,
  }
}
