// ASK ASIDE (2026-12-04): a question about a Claude thread that must not change it — "why 100ms?", "which
// file was that?", "where are you with this?".
//
// It is a conversation fork like the one router.ts forkThread starts, with everything that makes a fork a
// thread taken away: the copy is never saved (`persistSession: false`, so no transcript, no board row, no
// tailer), it can only read (Read, Grep and Glob, and `dontAsk` refuses anything else), it loads no MCP
// server, settings or plugin, and it lives in this process for as long as its one answer takes. It reads
// the conversation up to the thread's last FINISHED turn, so a running turn's half-written records are
// never part of it, and the thread itself is never touched: nothing reaches it unless the human sends it.
//
// The page polls a run (`asideRun`) rather than holding one request open for the minute an answer can
// take. Runs are kept in memory and dropped after RUN_TTL_MS: an aside is ephemeral by design, and a
// server restart losing one costs a re-ask.
import { randomUUID } from "node:crypto"
import { query } from "@frizz/claude-agent-sdk-runtime"
import type { AsideRunView } from "@frizz/shared"
import { sanitizeProviderChildEnvironment } from "./backend/claude-agent-sdk.ts"
import { inheritWorkerEnvironment } from "./backend/worker-env.ts"

/** The tools an aside may use: reading the checkout, never changing it or anything else. */
export const ASIDE_TOOLS = ["Read", "Grep", "Glob"] as const
const MAX_TURNS = 16
const RUN_TIMEOUT_MS = 5 * 60_000
const RUN_TTL_MS = 60 * 60_000
const MAX_STEPS = 40

const ORIENTATION = [
  "You are answering a SIDE QUESTION about the conversation above, asked by the human who is reading it.",
  "This is a read-only aside: nothing you write here is added to that conversation, and the thread it",
  "belongs to carries on without seeing it. You can read files with Read, Grep and Glob, and nothing else:",
  "do not try to edit, run commands, or use frizzctl, and do not sign off with any fence. Answer the question",
  "directly and briefly, in plain Markdown.",
].join(" ")

interface Run {
  slug: string
  view: AsideRunView
  startedAt: number
}

const runs = new Map<string, Run>()

function prune(now: number): void {
  for (const [id, run] of runs) if (now - run.startedAt > RUN_TTL_MS) runs.delete(id)
}

/** What a tool call read, in one short line. */
function stepLine(name: string, input: Record<string, unknown> | undefined): string {
  const arg = input?.file_path ?? input?.pattern ?? input?.path
  return typeof arg === "string" && arg ? `${name} ${arg}` : name
}

/** The question as the aside receives it: the passage it was asked about first, quoted. */
export function asidePrompt(question: string, quote?: string): string {
  const passage = quote?.trim()
  return passage ? `About this passage:\n\n${passage.split("\n").map((l) => `> ${l}`).join("\n")}\n\n${question.trim()}` : question.trim()
}

export interface StartAsideOptions {
  slug: string
  /** The thread's Claude session, whose conversation the aside copies. */
  transcriptId: string
  /** The chain uuid of the last finished turn's final record: where the copy is cut. */
  at: string
  cwd: string
  executable: string
  question: string
  quote?: string
  model?: string
}

/** Start an aside and return its id; `asideRun` reads its progress. */
export function startAside(options: StartAsideOptions): string {
  const now = Date.now()
  prune(now)
  const id = randomUUID()
  const run: Run = { slug: options.slug, view: { status: "running", answer: "", steps: [] }, startedAt: now }
  runs.set(id, run)
  void drive(run, options)
  return id
}

export function asideRun(id: string): AsideRunView | undefined {
  return runs.get(id)?.view
}

async function drive(run: Run, options: StartAsideOptions): Promise<void> {
  const q = query({
    prompt: asidePrompt(options.question, options.quote),
    options: {
      cwd: options.cwd,
      env: sanitizeProviderChildEnvironment(inheritWorkerEnvironment()),
      pathToClaudeCodeExecutable: options.executable,
      resume: options.transcriptId,
      forkSession: true,
      resumeSessionAt: options.at,
      persistSession: false,
      tools: [...ASIDE_TOOLS],
      allowedTools: [...ASIDE_TOOLS],
      permissionMode: "dontAsk",
      strictMcpConfig: true,
      mcpServers: {},
      settingSources: [],
      maxTurns: MAX_TURNS,
      systemPrompt: { type: "preset", preset: "claude_code", append: ORIENTATION },
      ...(options.model ? { model: options.model } : {}),
    },
  })
  const timer = setTimeout(() => {
    if (run.view.status === "running") run.view = { ...run.view, status: "failed", error: "The aside took longer than 5 minutes and was stopped." }
    q.close()
  }, RUN_TIMEOUT_MS)
  // The stream can carry one assistant message more than once as it grows, so a call is counted by its id.
  const seenCalls = new Set<string>()
  try {
    for await (const message of q) {
      if (run.view.status !== "running") break
      if (message.type === "assistant") {
        const content = (message.message as { content?: unknown }).content
        if (!Array.isArray(content)) continue
        const text = content.filter((b): b is { type: "text"; text: string } => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n\n").trim()
        const steps = content
          .filter((b) => b?.type === "tool_use" && !seenCalls.has(String(b.id)))
          .map((b) => {
            seenCalls.add(String(b.id))
            return stepLine(String(b.name), b.input as Record<string, unknown> | undefined)
          })
        run.view = {
          ...run.view,
          ...(text ? { answer: text } : {}),
          steps: [...run.view.steps, ...steps].slice(-MAX_STEPS),
        }
      } else if (message.type === "result") {
        const result = message as { subtype?: string; result?: unknown; is_error?: boolean }
        if (result.subtype === "success" && !result.is_error) {
          run.view = { ...run.view, status: "done", ...(typeof result.result === "string" && result.result.trim() ? { answer: result.result.trim() } : {}) }
        } else {
          run.view = { ...run.view, status: "failed", error: result.subtype === "error_max_turns" ? "The aside read too much without answering. Ask something narrower." : "The aside could not answer." }
        }
        break
      }
    }
    if (run.view.status === "running") run.view = { ...run.view, status: run.view.answer ? "done" : "failed", ...(run.view.answer ? {} : { error: "The aside ended without an answer." }) }
  } catch (err) {
    run.view = { ...run.view, status: "failed", error: `The aside failed: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}` }
  } finally {
    clearTimeout(timer)
    q.close()
  }
}
