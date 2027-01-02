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
// WHAT IT COSTS, AND THE CAP (stress-tested 2026-12-04). Each aside is one Claude Code process, measured
// at a 270MB peak, so a hundred asked at once would be 27GB on the human's machine. One runner serves the
// whole server (every project), answering MAX_RUNNING at a time and queueing up to MAX_WAITING more in
// the order they were asked; past that, and past MAX_PER_THREAD unfinished on one thread, it refuses with
// a reason the page shows. The page polls an aside rather than holding a request open, and the router
// keeps each one's progress in the thread's aside table (storage.ts thread_aside), so this module holds
// only what is unfinished: a restart loses those, and the router reports them as lost.
import { query as sdkQuery } from "@frizz/claude-agent-sdk-runtime"
import { questionFenceBlocks, signalFenceBlocks, type AsideStatus } from "@frizz/shared"
import { claudeSpawn, sanitizeProviderChildEnvironment } from "./backend/claude-agent-sdk.ts"
import { inheritWorkerEnvironment, onNamedAccount } from "./backend/worker-env.ts"

/** The tools an aside may use: reading the checkout, never changing it or anything else. */
export const ASIDE_TOOLS = ["Read", "Grep", "Glob"] as const
const MAX_TURNS = 16
const RUN_TIMEOUT_MS = 5 * 60_000
const MAX_STEPS = 40
/** An answer is kept up to this many characters. */
export const MAX_ANSWER_CHARS = 40_000

export const ASIDE_LIMITS = { maxRunning: 3, maxWaiting: 20, maxPerThread: 3 }

const ORIENTATION = [
  "You are answering a SIDE QUESTION about the conversation above, asked by the human who is reading it.",
  "This is a read-only aside: nothing you write here is added to that conversation, and the thread it",
  "belongs to carries on without seeing it. You can read files with Read, Grep and Glob, and nothing else:",
  "do not try to edit, run commands, or use frizzctl, and do not sign off with any fence. Answer the question",
  "directly and briefly, in plain Markdown. The human cannot reply to this answer, so ask them nothing and",
  "offer nothing: do not end on a question. Where a choice is theirs, name it and say which way you would go.",
].join(" ")

/** What tells the page how an aside is going. */
export interface AsideProgress {
  status: AsideStatus
  answer: string
  steps: string[]
  error?: string
}

/**
 * An answer as the page shows it: without Frizz's own fences, which the copy picks up from the thread it
 * was copied from (a Haiku aside closed its answer with a ```question reference to the thread's open
 * question, 2026-12-03). An aside asks nothing and signs nothing off, and its answer can be added to a
 * prompt, where a fence would be read. The fences are found by the same readers that register them, so one
 * quoted inside another code block stays, as an example.
 */
export function asideAnswer(text: string): string {
  const spans = [...questionFenceBlocks(text), ...signalFenceBlocks(text)].sort((a, b) => b.start - a.start)
  let out = text
  for (const { start, end } of spans) out = out.slice(0, start) + out.slice(end)
  return out.trim()
}

/** What a tool call read, in one short line. */
function stepLine(name: string, input: Record<string, unknown> | undefined): string {
  const arg = input?.file_path ?? input?.pattern ?? input?.path
  return typeof arg === "string" && arg ? `${name} ${arg}` : name
}

export interface StartAsideOptions {
  id: string
  slug: string
  /** The project the thread is in: the per-thread cap is per (project, slug). */
  projectId: string
  /** The thread's Claude session, whose conversation the aside copies. */
  transcriptId: string
  /** The chain uuid of the last finished turn's final record: where the copy is cut. */
  at: string
  cwd: string
  executable: string
  /** The project's Claude launch prefix (Settings.launchPrefix.claude, as words): a secret injector or a
   *  sandbox a thread's worker runs under, which an aside runs under too. */
  launchPrefix?: readonly string[]
  /** Where the thread's named account keeps its sign-in (account-helper.ts): the copy holds the thread's
   *  conversation, so it is asked on the thread's account. */
  credentialDir?: string
  /** As the prompt box sent it: the typed words, with any pending comments quoted above them. */
  question: string
  model?: string
  /** Each change of progress, in order; the last one is final (done or failed). */
  onChange: (progress: AsideProgress) => void
}

type Query = typeof sdkQuery

interface Job {
  options: StartAsideOptions
  progress: AsideProgress
}

export interface AsideRunner {
  /** Why a new aside on this thread would be refused now, or undefined when it would be taken. */
  refusal(projectId: string, slug: string): string | undefined
  /** Take an aside: it runs now, or waits its turn. Call `refusal` first. */
  start(options: StartAsideOptions): void
  /** Whether this process is still answering (or holding) the aside. */
  isLive(id: string): boolean
  /** How many asides a waiting one is behind: every one answering, and those queued before it. */
  ahead(id: string): number | undefined
}

export function createAsideRunner({ query = sdkQuery, limits = ASIDE_LIMITS, timeoutMs = RUN_TIMEOUT_MS }: { query?: Query; limits?: typeof ASIDE_LIMITS; timeoutMs?: number } = {}): AsideRunner {
  const live = new Map<string, Job>()
  const waiting: Job[] = []
  let running = 0

  const emit = (job: Job, next: Partial<AsideProgress>) => {
    job.progress = { ...job.progress, ...next, ...(next.answer !== undefined ? { answer: asideAnswer(next.answer) } : {}) }
    if (job.progress.answer.length > MAX_ANSWER_CHARS) job.progress.answer = `${job.progress.answer.slice(0, MAX_ANSWER_CHARS)}…`
    try {
      job.options.onChange(job.progress)
    } catch {
      // A sink that throws (its project closed) must not stop the queue.
    }
  }

  const pump = () => {
    while (running < limits.maxRunning && waiting.length) {
      const job = waiting.shift()!
      running++
      void drive(job).finally(() => {
        running--
        live.delete(job.options.id)
        pump()
      })
    }
  }

  async function drive(job: Job): Promise<void> {
    const { options } = job
    emit(job, { status: "running" })
    let q: ReturnType<Query> | undefined
    // A stuck aside gives its place up when it is stopped, whether or not its stream ever ends.
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        if (job.progress.status === "running") emit(job, { status: "failed", error: "Timed out after 5m." })
        q?.close()
        resolve()
      }, timeoutMs)
    })
    // The stream can carry one assistant message more than once as it grows, so a call is counted by its id.
    const seenCalls = new Set<string>()
    try {
      q = query({
        prompt: options.question.trim(),
        options: {
          cwd: options.cwd,
          env: sanitizeProviderChildEnvironment(options.credentialDir ? onNamedAccount(inheritWorkerEnvironment(), options.credentialDir) : inheritWorkerEnvironment()),
          pathToClaudeCodeExecutable: options.executable,
          ...(options.launchPrefix?.length ? { spawnClaudeCodeProcess: claudeSpawn(options.launchPrefix, () => {}) } : {}),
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
      const stream = q
      await Promise.race([timedOut, (async () => { for await (const message of stream) {
        if (job.progress.status !== "running") break
        if (message.type === "assistant") {
          const content = (message.message as { content?: unknown }).content
          if (!Array.isArray(content)) continue
          const text = content.filter((b): b is { type: "text"; text: string } => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n\n").trim()
          // Only the tools an aside has: a call to any other (the copied conversation is full of Bash and
          // Edit) is refused by the CLI, and listing it would read as if it had run.
          const steps = content
            .filter((b) => b?.type === "tool_use" && (ASIDE_TOOLS as readonly string[]).includes(String(b.name)) && !seenCalls.has(String(b.id)))
            .map((b) => {
              seenCalls.add(String(b.id))
              return stepLine(String(b.name), b.input as Record<string, unknown> | undefined)
            })
          if (!text && !steps.length) continue
          emit(job, { ...(text ? { answer: text } : {}), steps: [...job.progress.steps, ...steps].slice(-MAX_STEPS) })
        } else if (message.type === "result") {
          const result = message as { subtype?: string; result?: unknown; is_error?: boolean }
          // Read as the dialog shows it: a result that is only a fence says nothing.
          const answer = typeof result.result === "string" ? asideAnswer(result.result) : ""
          // A thread with a background shell still running hands the copy that shell's notification first,
          // and Claude Code answers it with a turn of its own: an empty result before the question's
          // (measured 2026-12-04). The question's answer is the next one.
          if (result.subtype === "success" && !result.is_error && !answer && !job.progress.answer) continue
          if (result.subtype === "success" && !result.is_error) {
            emit(job, { status: "done", ...(answer ? { answer } : {}) })
          } else {
            emit(job, { status: "failed", error: result.subtype === "error_max_turns" ? "Read too much without answering. Try a narrower question." : "Couldn't answer." })
          }
          break
        }
      } })()])
      if (job.progress.status === "running") {
        emit(job, job.progress.answer ? { status: "done" } : { status: "failed", error: "Ended without an answer." })
      }
    } catch (err) {
      if (job.progress.status === "running") emit(job, { status: "failed", error: `Failed: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}` })
    } finally {
      clearTimeout(timer)
      q?.close()
    }
  }

  return {
    refusal(projectId, slug) {
      const mine = [...live.values()].filter((j) => j.options.projectId === projectId && j.options.slug === slug).length
      if (mine >= limits.maxPerThread) return `${mine} asides are already running on this thread`
      if (running >= limits.maxRunning && waiting.length >= limits.maxWaiting) return `Frizz is at its ${limits.maxRunning + limits.maxWaiting}-aside limit — try again in a minute`
      return undefined
    },
    start(options) {
      const job: Job = { options, progress: { status: "waiting", answer: "", steps: [] } }
      live.set(options.id, job)
      waiting.push(job)
      pump()
    },
    isLive: (id) => live.has(id),
    ahead(id) {
      const at = waiting.findIndex((j) => j.options.id === id)
      return at < 0 ? undefined : running + at
    },
  }
}

/** The server's one runner: the cap is on the machine, so it spans every project. */
export const asides = createAsideRunner()
