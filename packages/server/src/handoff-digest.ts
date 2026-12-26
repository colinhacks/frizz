// THE HANDOFF DIGEST — what `frizzctl takeover` gives the thread that takes over another (router
// takeoverThread, plans: "Continue in another agent").
//
// A thread runs on one harness for life, so when that harness's account is out (a five-hour or weekly
// limit), the work moves to a NEW thread on another harness, and that thread needs to know what the old
// one knew. Nobody can summarize it with a model: the stuck harness is out of capacity, and a third model
// would read the whole transcript to write a lossy summary the new worker then reads again. So Frizz
// builds the digest itself, from the projection it already keeps of every harness in one shape
// (TranscriptMessage, transcript.ts), with no model call:
//
//   - the newest Claude compaction summary, when there is one, read off the raw record (the projection
//     drops it, transcript.ts `isCompactSummary`), and then only what came after that compaction. A Codex
//     replacement history is encrypted, so a Codex source starts from the top;
//   - every human and agent word verbatim;
//   - each tool call as ONE line: its name and the path or command it named. In full, their inputs are
//     several times the prose (measured on the largest transcripts on the maintainer's machine: 179k
//     tokens of inputs against 23k as one line each);
//   - no tool output, except in the LAST turn, each result cut to about 2k characters: that is the turn
//     the limit cut short, and the new worker needs to see exactly where it stopped;
//   - none of Frizz's own wake envelopes (`wake` messages), which are the server talking, not the work;
//   - a cap of about 40k tokens, trimmed oldest first, ending with the transcript's path to grep.
//
// File contents never go in: the new worker shares the checkout and reads `git status` and `git diff`,
// which are the truth, where any copy in a transcript is only what a file once was.
import { closeSync, fstatSync, openSync, readSync } from "node:fs"
import { promptSpawner, type TranscriptMessage, type TranscriptToolCall } from "@frizz/shared"

/** About 40k tokens, at the usual four characters a token. */
export const HANDOFF_DIGEST_MAX_CHARS = 160_000
/** Each tool result in the last turn. */
export const HANDOFF_LAST_TURN_RESULT_CHARS = 2_000
/** A compaction summary is normally 4-5k tokens; one far past that keeps its head. */
const SUMMARY_MAX_CHARS = 40_000
/** The opening task, kept even when the trim reaches it (no compaction summary carries it then). */
const OPENING_MAX_CHARS = 8_000
const TOOL_LINE_MAX_CHARS = 240

export interface HandoffSource {
  slug: string
  title: string
  /** The harness it ran on: claude, codex, acp, opencode or antigravity. */
  backend: string
  model?: string | null
  /** The transcript file the digest was built from, named at the end for grep. */
  transcriptPath?: string
  /** One line on why it stopped, when Frizz knows (a usage limit and its reset). */
  stopped?: string
}

/** One id a takeover gave a moved question or a still-owed answer (storage QuestionRename). */
export interface QuestionRenameLine { from: string; to: string; state: "open" | "answered" | "dismissed" }

/** How the handoff and the reply word one rename. */
export function questionRenameText(r: QuestionRenameLine): string {
  return r.state === "open"
    ? `its open question \`${r.from}\` is \`${r.to}\` on your thread`
    : `the human's ${r.state === "answered" ? "answer" : "dismissal"} of \`${r.from}\` reaches you as \`${r.to}\``
}

export interface HandoffDigestInput {
  source: HandoffSource
  /** The WHOLE projection, oldest first — not the latest window. */
  messages: readonly TranscriptMessage[]
  compactionSummary?: string
  /** Its `SIGNOFF.md`, on a thread that kept one (plans/sign-off-file.md): what it last told the human is true. */
  signOff?: string
  maxChars?: number
  /** What the takeover moved under another id than the source used (storage takeOverThread's committed
   *  map), so the handoff says which id each of its fences now means. */
  renamedQuestions?: readonly QuestionRenameLine[]
}

export interface HandoffDigest {
  text: string
  /** Transcript entries left out to keep under the cap. */
  omitted: number
}

const HARNESS_NAMES: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  acp: "an ACP agent",
  opencode: "OpenCode",
  antigravity: "Antigravity",
}

export function harnessName(backend: string): string {
  return HARNESS_NAMES[backend] ?? backend
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

function stamp(at: string | undefined): string {
  if (!at) return ""
  const ms = Date.parse(at)
  return Number.isFinite(ms) ? ` (${new Date(ms).toISOString().slice(0, 16).replace("T", " ")}Z)` : ""
}

function toolLine(tool: TranscriptToolCall): string {
  const named = tool.detail ?? tool.command ?? tool.desc ?? ""
  const status = tool.status === "failed" ? " (failed)" : tool.status === "cancelled" ? " (cancelled)" : ""
  return `- ${tool.name}${named ? `: ${oneLine(named, TOOL_LINE_MAX_CHARS)}` : ""}${status}`
}

function toolResult(tool: TranscriptToolCall): string {
  const output = tool.output ?? tool.read
  if (!output || !output.trim()) return ""
  const cut = output.length > HANDOFF_LAST_TURN_RESULT_CHARS
    ? `${output.slice(0, HANDOFF_LAST_TURN_RESULT_CHARS)}\n… (${output.length - HANDOFF_LAST_TURN_RESULT_CHARS} more characters)`
    : output
  // A fence longer than any run of backticks inside, so an output that prints a fence cannot close it.
  const longest = Math.max(2, ...[...cut.matchAll(/`+/g)].map((m) => m[0].length))
  const fence = "`".repeat(longest + 1)
  return `${fence}\n${cut}\n${fence}`
}

/** The text a human would read for this message: the projection's display peel when it has one. */
function messageText(m: TranscriptMessage): string {
  return (m.displayText ?? m.text).trim()
}

/** Who is speaking, for a user-side message, or undefined when the digest leaves it out. `task` marks a
 *  prompt a thread can open on: the human's, or the one another thread started it with. */
function userSpeaker(m: TranscriptMessage): { who: string; task?: true } | undefined {
  if (m.wake || m.queued) return undefined // Frizz's own envelopes; a send that never arrived
  if (m.sessionPeer) return { who: `${m.sessionPeer.ask === "question" ? "Question" : m.sessionPeer.ask === "answer" ? "Answer" : "Message"} from thread «${m.sessionPeer.thread?.title ?? m.sessionPeer.name ?? "another session"}»` }
  if (m.agentInstruction) return { who: "Instruction from the parent agent" }
  if (m.peerFrom) return { who: `Report from sub-agent «${m.peerFrom}»` }
  const spawner = promptSpawner(m.text)
  return { who: spawner ? `Task from thread \`${spawner.slug}\`` : "Human", task: true }
}

function assistantBody(m: TranscriptMessage, withResults: boolean): string {
  const lines: string[] = []
  const tools = (tool: TranscriptToolCall) => {
    lines.push(toolLine(tool))
    if (withResults) {
      const result = toolResult(tool)
      if (result) lines.push(result)
    }
  }
  if (m.parts.length > 0) {
    for (const part of m.parts) {
      if (part.kind === "text") {
        if (part.text.trim()) lines.push(part.text.trim())
      } else for (const tool of part.tools) tools(tool)
    }
  } else {
    if (m.text.trim()) lines.push(m.text.trim())
    for (const tool of m.tools) tools(tool)
  }
  if (m.providerError) lines.push(`(Provider error: ${oneLine(m.providerError.message, 400)})`)
  return lines.join("\n")
}

/** Where the last turn starts: the newest message on the user side that was delivered. */
function lastTurnStart(messages: readonly TranscriptMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === "user" && !m.kind && !m.queued) return i
  }
  return 0
}

/** One rendered entry per message the digest keeps, oldest first. `opening` marks the task. */
function entriesOf(messages: readonly TranscriptMessage[]): { text: string; opening: boolean }[] {
  const lastTurn = lastTurnStart(messages)
  const out: { text: string; opening: boolean }[] = []
  let sawTask = false
  messages.forEach((m, i) => {
    if (m.kind === "reasoning") return
    if (m.kind === "event") {
      if (m.boundary === "rest" || m.boundary === "wake") return
      const text = m.text.trim()
      if (text) out.push({ text: `_${oneLine(text, 300)}_`, opening: false })
      return
    }
    if (m.role === "user") {
      const speaker = userSpeaker(m)
      const text = messageText(m)
      if (!speaker || !text) return
      const opening = speaker.task === true && !sawTask
      if (speaker.task) sawTask = true
      out.push({ text: `**${speaker.who}**${stamp(m.at)}:\n${text}`, opening })
      return
    }
    const body = assistantBody(m, i >= lastTurn)
    if (body) out.push({ text: `**Agent**:\n${body}`, opening: false })
  })
  return out
}

/** Only what came after the newest compaction, when its summary stands in for what came before. */
function sinceCompaction(messages: readonly TranscriptMessage[]): readonly TranscriptMessage[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].kind === "event" && messages[i].boundary === "compaction") return messages.slice(i + 1)
  }
  return messages
}

export function buildHandoffDigest(input: HandoffDigestInput): HandoffDigest {
  const { source } = input
  const maxChars = input.maxChars ?? HANDOFF_DIGEST_MAX_CHARS
  const summary = input.compactionSummary?.trim()
  const model = source.model ? ` (${source.model})` : ""
  const head = [
    `# Handoff from «${source.title}»`,
    "",
    `Thread \`${source.slug}\` ran on ${harnessName(source.backend)}${model}. Frizz built this from its stored transcript, ` +
      "without a model: every human and agent message as it was written, each tool call as one line, and tool output " +
      "only for the last turn. Files are not copied here: read the checkout, `git status` and `git diff` for the current state.",
    ...(source.stopped ? ["", source.stopped] : []),
    ...(input.renamedQuestions?.length
      ? ["", `Your thread already used some of its question ids, so they go by new ones here: ${input.renamedQuestions.map(questionRenameText).join("; ")}.`]
      : []),
  ].join("\n")
  const summaryBlock = summary
    ? [
        "## Summary from its last compaction",
        "",
        summary.length > SUMMARY_MAX_CHARS ? `${summary.slice(0, SUMMARY_MAX_CHARS)}\n… (summary cut)` : summary,
      ].join("\n")
    : ""
  const signOffBlock = input.signOff?.trim() ? `## Its sign-off, as the human last read it\n\n${input.signOff.trim()}` : ""
  const foot = source.transcriptPath
    ? `---\n\nFull transcript: \`${source.transcriptPath}\`. Grep it for anything this leaves out.`
    : ""

  const entries = entriesOf(summary ? sinceCompaction(input.messages) : input.messages)
  const fixed = [head, signOffBlock, summaryBlock, foot].filter(Boolean).join("\n\n").length + 200
  let budget = Math.max(0, maxChars - fixed)
  // Newest first until the budget runs out: the end of the work is what the new worker picks up.
  let keepFrom = entries.length
  while (keepFrom > 0) {
    const cost = entries[keepFrom - 1].text.length + 2
    if (cost > budget) break
    budget -= cost
    keepFrom--
  }
  const kept = entries.slice(keepFrom)
  // The task itself survives the trim when no compaction summary restates it.
  const opening = !summary && keepFrom > 0 ? entries.slice(0, keepFrom).find((e) => e.opening) : undefined
  const openingText = opening
    ? (opening.text.length > OPENING_MAX_CHARS ? `${opening.text.slice(0, OPENING_MAX_CHARS)}\n… (cut)` : opening.text)
    : undefined
  let omitted = keepFrom - (opening ? 1 : 0)
  // A kept opening can push past the cap; give back the oldest kept entries to make room.
  if (openingText) {
    let over = openingText.length + 2 - budget
    while (over > 0 && kept.length > 1) {
      over -= kept.shift()!.text.length + 2
      omitted++
    }
  }
  const transcript = [
    "## Transcript",
    ...(openingText ? ["", openingText] : []),
    ...(omitted > 0 ? ["", `_(${omitted} earlier ${omitted === 1 ? "entry" : "entries"} left out to keep this under about ${Math.round(maxChars / 4000)}k tokens.)_`] : []),
    ...kept.flatMap((e) => ["", e.text]),
  ].join("\n")
  const text = [head, signOffBlock, summaryBlock, transcript, foot].filter(Boolean).join("\n\n") + "\n"
  return { text, omitted }
}

const COMPACT_MARK = '"isCompactSummary":true'
const SCAN_CHUNK = 4 * 1024 * 1024

/**
 * The text of the NEWEST compaction summary in a Claude transcript, or undefined when it has none.
 * Scanned from the END in chunks, because the file can run to tens of megabytes and the newest summary
 * is near its tail. The record is a `user` line whose content is the summary Claude Code wrote.
 */
export function readClaudeCompactionSummary(path: string): string | undefined {
  let fd: number | undefined
  try {
    fd = openSync(path, "r")
    const size = fstatSync(fd).size
    let end = size
    let carry = Buffer.alloc(0)
    while (end > 0) {
      const start = Math.max(0, end - SCAN_CHUNK)
      const buf = Buffer.alloc(end - start)
      readSync(fd, buf, 0, buf.length, start)
      // The tail of the previous (later) chunk up to its first newline completes this chunk's last line.
      const joined = Buffer.concat([buf, carry])
      const text = joined.toString("utf8")
      const firstNewline = start === 0 ? -1 : text.indexOf("\n")
      const scannable = text.slice(firstNewline + 1)
      let at = scannable.lastIndexOf(COMPACT_MARK)
      while (at >= 0) {
        const lineStart = scannable.lastIndexOf("\n", at) + 1
        const lineEnd = scannable.indexOf("\n", at)
        const line = scannable.slice(lineStart, lineEnd < 0 ? undefined : lineEnd)
        const summary = summaryOf(line)
        if (summary) return summary
        at = scannable.lastIndexOf(COMPACT_MARK, lineStart - 1)
        if (lineStart === 0) break
      }
      carry = firstNewline < 0 ? Buffer.alloc(0) : Buffer.from(text.slice(0, firstNewline + 1), "utf8")
      end = start
    }
    return undefined
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function summaryOf(line: string): string | undefined {
  try {
    const rec = JSON.parse(line) as { type?: string; isCompactSummary?: boolean; isSidechain?: boolean; message?: { content?: unknown } }
    if (rec.type !== "user" || rec.isCompactSummary !== true || rec.isSidechain === true) return undefined
    const content = rec.message?.content
    const text = typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.map((b) => (b && typeof b === "object" && (b as { type?: string }).type === "text" ? String((b as { text?: unknown }).text ?? "") : "")).join("\n")
        : ""
    return text.trim() || undefined
  } catch {
    return undefined
  }
}
