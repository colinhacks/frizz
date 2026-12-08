import { boardQueuedThread, displayTitle, drawnUnderParent, type ThreadView } from "@frizz/shared"

// BOARD WATCHES — `frizzctl watch-board` (2026-12-07), scheduler SOURCE 19. A thread's wait on a BOARD: it
// is woken when a thread there comes to rest in the human's queue, or hands the human a new question or a
// new step. Built for an ORCHESTRATOR thread, which reads threads as they rest and steers the ones whose
// card has a clear answer; it polled `frizzctl threads --json` from a monitor before this.
//
// LEVEL-TRIGGERED OVER THE BOARD'S OWN VIEWS, with a cursor. Each pass reads the board snapshot (the cached
// one every surface reads, so "in the human's queue" is the board's own `boardQueuedThread`, and a pinned
// thread's plain report, which draws no card, is no news), compares it with what the cursor says was
// reported, and reports the difference once. Pure: the scheduler hands it the views, the cursor and a clock.
//
// A CHANGE IS NEWS ONLY ONCE IT HAS STOOD FOR `settle`. A rest Frizz itself answers at once (a sign-off
// reminder, a park correction) moves the thread on before then, and so does a human who acts on it within
// the window, and neither wakes the watcher. The watcher's own thread is never reported, and neither is a
// child thread, whose rests go to its parent rather than the human.

/** What a watch last reported for each thread: the rest instant it reported the thread queued at, and the
 *  question and step ids it reported. Ids that leave the board leave the cursor, so it stays bounded. */
export interface BoardWatchCursor {
  threads: Record<string, { rest?: string; questions?: string[]; steps?: string[] }>
}

export interface BoardChange {
  slug: string
  title: string
  /** It came to rest with a card in the human's queue: when, and what the card is. */
  rested?: { at: string; what: string }
  /** Questions registered since the last report, by the worker's id when it gave one. */
  questions: { id: string; question: string }[]
  /** Steps handed to the human since the last report, still unticked. */
  steps: string[]
  /** The first line of its newest message, for the wake. */
  lastLine?: string
}

export function parseBoardWatchCursor(raw: string | null | undefined): BoardWatchCursor {
  try {
    const parsed = JSON.parse(raw ?? "") as BoardWatchCursor
    if (parsed && typeof parsed.threads === "object" && parsed.threads) return parsed
  } catch {}
  return { threads: {} }
}

/** The threads a watch reads: every open session row on the board but the watcher and child threads. */
function watched(views: readonly ThreadView[], watcher: string): ThreadView[] {
  return views.filter((t) => t.kind === "session" && t.foreign !== true && t.state !== "archived" && t.id !== watcher && !drawnUnderParent(t))
}

/** What the queue card for a thread's rest is, in a clause. */
export function restClause(t: ThreadView): string {
  const asks = (t.questions ?? []).filter((q) => q.standing !== false).length
  const steps = (t.humanTodos ?? []).filter((s) => !s.done).length
  const parts: string[] = []
  if (t.runtime === "perm-prompt") parts.push("waits on a permission prompt")
  if (t.pendingAsk) parts.push("waits on a native question")
  if (asks) parts.push(`asks ${asks === 1 ? "a question" : `${asks} questions`}`)
  if (steps) parts.push(`hands over ${steps === 1 ? "a step" : `${steps} steps`}`)
  if (parts.length) return parts.join(", ")
  if (t.limitPause) return "stopped on a usage limit"
  if (t.crashed) return "stopped mid-turn without signing off"
  if (t.providerError) return "stopped on a provider error"
  if (t.lastFence?.kind === "done") return "signed off done"
  return "handed off a report"
}

/** Everything on the board as already seen, for a watch's first cursor: it reports what changes after it is
 *  registered, never what was already waiting (`frizzctl threads` lists that). */
export function boardWatchBaseline(views: readonly ThreadView[], watcher: string): BoardWatchCursor {
  const threads: BoardWatchCursor["threads"] = {}
  for (const t of watched(views, watcher)) {
    const questions = (t.questions ?? []).map((q) => q.id)
    const steps = (t.humanTodos ?? []).filter((s) => !s.done).map((s) => s.id)
    const rest = boardQueuedThread(t) ? t.lastAssistantAt : undefined
    if (!rest && !questions.length && !steps.length) continue
    threads[t.id] = { ...(rest ? { rest } : {}), ...(questions.length ? { questions } : {}), ...(steps.length ? { steps } : {}) }
  }
  return { threads }
}

/** One pass: what changed on the board since `cursor`, and the cursor after reporting it. */
export function diffBoard(
  views: readonly ThreadView[],
  cursor: BoardWatchCursor,
  opts: { watcher: string; nowMs: number; settleMs: number },
): { changes: BoardChange[]; cursor: BoardWatchCursor } {
  const stood = (iso: string | undefined) => {
    const at = Date.parse(iso ?? "")
    return Number.isFinite(at) && opts.nowMs - at >= opts.settleMs
  }
  const next: BoardWatchCursor["threads"] = {}
  const changes: BoardChange[] = []
  for (const t of watched(views, opts.watcher)) {
    const before = cursor.threads[t.id] ?? {}
    const seenQuestions = new Set(before.questions ?? [])
    const seenSteps = new Set(before.steps ?? [])
    const change: BoardChange = { slug: t.id, title: displayTitle(t), questions: [], steps: [] }

    const queuedAt = boardQueuedThread(t) ? t.lastAssistantAt : undefined
    let rest = before.rest
    if (queuedAt && queuedAt !== before.rest && stood(queuedAt)) {
      // A rest that is its fence alone says nothing new, and a thread a standing card keeps in the queue
      // rests that way at every wake it handles quietly: reylo's CI watcher, every CI cycle, woke its
      // orchestrator for nothing (2026-12-08). The cursor moves past it; its cards are reported below.
      if (!t.restFenceAlone) change.rested = { at: queuedAt, what: restClause(t) }
      rest = queuedAt
    }
    // A question is news once it has stood for the settle; one still inside it is left for a later pass.
    const questions: string[] = []
    for (const q of t.questions ?? []) {
      if (seenQuestions.has(q.id)) questions.push(q.id)
      else if (stood(q.askedAt)) {
        questions.push(q.id)
        change.questions.push({ id: q.handle ?? q.spec.handle ?? q.id, question: q.spec.question })
      }
    }
    // A step carries no instant of its own; it was handed over at the rest that listed it.
    const steps: string[] = []
    for (const s of t.humanTodos ?? []) {
      if (s.done) continue
      if (seenSteps.has(s.id)) steps.push(s.id)
      else if (stood(t.lastAssistantAt)) {
        steps.push(s.id)
        change.steps.push(s.text)
      }
    }
    if (rest || questions.length || steps.length) {
      next[t.id] = { ...(rest ? { rest } : {}), ...(questions.length ? { questions } : {}), ...(steps.length ? { steps } : {}) }
    }
    if (change.rested || change.questions.length || change.steps.length) {
      const line = t.lastAssistantLine?.trim()
      if (line) change.lastLine = line.length > 200 ? `${line.slice(0, 199)}…` : line
      changes.push(change)
    }
  }
  return { changes, cursor: { threads: next } }
}

/** The wake a watch sends for one pass's changes. `board` is how the watched board is named, and `project`
 *  the `--project` a command for one of its threads needs (absent for the watcher's own board). */
export function boardWatchWakeMessage(input: { id: string; board: string; project?: string; changes: readonly BoardChange[]; nowMs: number }): string {
  const ago = (iso: string) => {
    const s = Math.max(0, Math.round((input.nowMs - Date.parse(iso)) / 1000))
    if (s < 60) return `${s}s`
    const m = Math.floor(s / 60)
    if (m < 60) return `${m}m`
    const h = Math.floor(m / 60)
    return m % 60 ? `${h}h ${m % 60}m` : `${h}h`
  }
  const flag = input.project ? ` --project ${input.project}` : ""
  const n = input.changes.length
  const lines = [`Board watch ${input.id} on the ${input.board} board: ${n === 1 ? "a thread" : `${n} threads`} changed for the human.`, ""]
  for (const c of input.changes) {
    const what: string[] = []
    if (c.rested) what.push(`came to rest in the human's queue ${ago(c.rested.at)} ago: ${c.rested.what}`)
    for (const q of c.questions) what.push(`new question \`${q.id}\`: ${q.question.replace(/\s+/g, " ").slice(0, 160)}`)
    if (c.steps.length) {
      // A rest's clause already counts its steps ("hands over 2 steps"), so it names them alone.
      const named = c.steps.map((s) => `“${s.replace(/\s+/g, " ").slice(0, 120)}”`).join(", ")
      const one = c.steps.length === 1
      what.push(c.rested ? `${one ? "the step" : "the steps"}: ${named}` : `handed the human ${one ? "a step" : `${c.steps.length} steps`}: ${named}`)
    }
    lines.push(`- «${c.title}» (\`${c.slug}\`) ${what.join("; ")}.`)
    if (c.lastLine) lines.push(`  > ${c.lastLine.replace(/\s+/g, " ")}`)
  }
  lines.push(
    "",
    `Read one whole with \`frizzctl thread <slug>${flag}\`, and message it with \`frizzctl steer <slug>${flag}\`. ` +
    `The watch stays armed; \`frizzctl watch-board drop ${input.id}\` ends it.`,
  )
  return lines.join("\n")
}

/** The wake a watch sends when its `for` runs out. */
export function boardWatchExpiredWakeMessage(input: { id: string; board: string }): string {
  return (
    `Board watch ${input.id} on the ${input.board} board ran out of time and is no longer armed, so nothing on that ` +
    "board will wake you now. Register it again with `frizzctl watch-board add` if you still mean to watch it."
  )
}
