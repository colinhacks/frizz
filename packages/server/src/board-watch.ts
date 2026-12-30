import { boardQueuedThread, boardWatchExpiredWakeMessage, boardWatchWakeMessage, displayTitle, isChildThread, standingSnooze, type BoardChange, type ThreadSnooze, type ThreadView, type WatchEventClass } from "@frizz/shared"

export { boardWatchExpiredWakeMessage, boardWatchWakeMessage, type BoardChange }

// BOARD WATCHES — `frizzctl watch-board` (2026-12-07), scheduler SOURCE 19. A thread's wait on a BOARD: it
// is woken when a thread there comes to rest in the human's queue, or hands the human a new question or a
// new step. Built for an ORCHESTRATOR thread, which reads threads as they rest and steers the ones whose
// card has a clear answer; it polled `frizzctl threads --json` from a monitor before this.
//
// THE SAME DIFF READS ONE THREAD (2026-12-10). `frizzctl watch-thread` (status-watch.ts, SOURCE 20) watches a
// single thread through `diffThreads` below, and both watchers name what they report in one vocabulary,
// WATCH_EVENT_CLASSES (@frizz/shared): `rest`, `queued`, `done`, `question`, `steps`, `stuck`, `human`,
// `archived`. A board watch reports `queued`, `question` and `steps` unless told otherwise, which is
// exactly what it reported before the classes existed.
//
// LEVEL-TRIGGERED OVER THE BOARD'S OWN VIEWS, with a cursor. Each pass reads the board snapshot (the cached
// one every surface reads, including the machine's pin policy in `boardQueuedThread`), compares it with what the cursor says was
// reported, and reports the difference once. Pure: the scheduler hands it the views, the cursor and a clock.
//
// A CHANGE IS NEWS ONLY ONCE IT HAS STOOD FOR `settle`. A rest Frizz itself answers at once (a sign-off
// reminder, a park correction) moves the thread on before then, and so does a human who acts on it within
// the window, and neither wakes the watcher. Three things do not wait the full settle:
//   - a STUCK thread (a permission prompt, a usage limit, a crash, a provider error) waits `urgentSettle`
//     (30s unless told, never longer than `settle`): no human clears one of those by themselves, so the
//     courtesy only delays the fix;
//   - what the HUMAN did, and an archive or reopen, are facts rather than states that may yet move on, so
//     they are reported at the next pass.
// The watcher's own thread is never reported, and neither is a child thread, whose rests go to its parent
// rather than the human — except to ANOTHER CHILD OF THE SAME PARENT (2026-12-22). A parent may run its work
// through one long-lived child that nudges the others, and adopting that orchestrator beside the threads it
// watched would otherwise have blinded its watch to every one of them. A child has no queue of its own, so its
// handoff to its parent is what `queued` means on it (cardRestAt), here and for `watch-thread`.

/** What a watch last saw of one thread. Only the fields its events need are kept, so a watch on the board's
 *  default classes keeps exactly what it kept before 2026-12-10, and ids that leave the board leave it. */
export interface WatchMark {
  /** The QUEUED rest instant last reported (or moved past, when it was its fence alone). */
  rest?: string
  /** The rest instant of ANY kind last handled — kept only when `rest` or `done` is watched. A second field
   *  rather than `rest` reused, because a thread can enter the queue at a rest it made earlier out of it (a
   *  snooze running out, a pin coming off) and that entry is still `queued` news. */
  turn?: string
  /** Question and step ids reported. */
  questions?: string[]
  steps?: string[]
  /** The stuck state last reported (stuckKey) — kept only when `stuck` is watched. */
  stuck?: string
  // HUMAN — kept only when `human` is watched, and read only on a thread the watch already knew.
  /** `lastHumanAt` as last seen. */
  human?: string
  /** Every open question as last seen, whatever the settle: id → the name the worker gave it. */
  asked?: Record<string, string>
  /** Every unticked step id as last seen. */
  todo?: string[]
  /** The snooze instant as last seen. */
  snooze?: string
  /** "a" while archived — kept only when `archived` is watched. */
  st?: "a"
}

export interface BoardWatchCursor {
  threads: Record<string, WatchMark>
}

export function parseBoardWatchCursor(raw: string | null | undefined): BoardWatchCursor {
  try {
    const parsed = JSON.parse(raw ?? "") as BoardWatchCursor
    if (parsed && typeof parsed.threads === "object" && parsed.threads) return parsed
  } catch {}
  return { threads: {} }
}

/** One thread a pass reads: its view, the key its cursor entry is filed under, and — on a watch over every
 *  board — the board it is on, as `--project` names it. */
export interface WatchEntry {
  key: string
  view: ThreadView
  project?: string
}

export interface WatchOptions {
  nowMs: number
  settleMs: number
  /** How long a STUCK thread stands before it is reported. Capped at `settleMs`. */
  urgentSettleMs: number
  events: ReadonlySet<WatchEventClass>
}

/** The threads a board watch reads: every session row on the board but the watcher and other threads' children.
 *  The watcher's SIBLINGS, children of the parent it has itself, are read. An archived thread only when the
 *  watch reports archives and reopens; a label filter keeps only the threads carrying it. */
export function boardWatchedViews(
  views: readonly ThreadView[],
  watcher: string | undefined,
  opts: { archived?: boolean; label?: string | null } = {},
): ThreadView[] {
  const parent = watcher === undefined ? undefined : views.find((t) => t.id === watcher)?.parentSlug
  return views.filter((t) =>
    t.kind === "session" && t.foreign !== true && t.id !== watcher && (!isChildThread(t) || t.parentSlug === parent) &&
    (opts.archived || t.state !== "archived") &&
    (!opts.label || (t.labels ?? []).includes(opts.label)),
  )
}

/** When the thread came to the rest it wants somebody to read, if it is at one: the rest behind its card in
 *  the human's queue, or, on a child thread, the one it handed its parent or is held on the human by. */
function cardRestAt(t: ThreadView): string | undefined {
  if (!isChildThread(t)) return boardQueuedThread(t) ? t.lastAssistantAt : undefined
  if (t.state === "archived") return undefined
  return t.handoffToParent ? t.handoffRestAt ?? t.lastAssistantAt : t.needsYou ? t.lastAssistantAt : undefined
}

/** Is this rest only the last sign-off again? Its fence alone, or a registered done (`frizzctl done`) from
 *  before the rest already reported, which a thread woken with nothing new rests under. */
function repeatsSignOff(t: ThreadView, before: WatchMark): boolean {
  if (t.restFenceAlone) return true
  const doneAt = Date.parse(t.lastFence?.registeredAt ?? "")
  return [before.rest, before.turn].some((at) => doneAt <= Date.parse(at ?? ""))
}

function limitStopName(limit: ThreadView["limitPause"]): string {
  return limit?.window === "plan" ? "an account whose plan has ended" : "a usage limit"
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
  if (t.limitPause || t.codexLimit) return `stopped on ${limitStopName(t.limitPause ?? t.codexLimit)}`
  if (t.crashed) return "stopped mid-turn without signing off"
  if (t.providerError || t.providerFault) return "stopped on a provider error"
  if (t.lastFence?.kind === "done") return "signed off done"
  return "handed off a report"
}

/** How a thread rested when the rest drew no queue card, in a clause. */
export function quietRestClause(t: ThreadView): string {
  if (t.lastFence?.kind === "done") return t.pinnedAt ? "signed off done on its pinned row" : "signed off done"
  if (t.handoffToParent) return "handed off to its parent"
  if (t.waitStatus === "working") return "parked, waiting on work it started"
  if (t.waitStatus === "watching") return "parked, watching for something outside it"
  if (t.restFenceAlone) return "rested on its fence alone, with nothing new"
  if (standingSnooze(t)) return "rested while snoozed"
  if (t.pinnedAt && t.plainReport) return "handed off a report on its pinned row"
  return "came to rest out of the human's queue"
}

/** The thread ended its turn and is at rest: not mid-turn, not at a permission prompt, and not about to run
 *  a message already on its way to it. */
function atRest(t: ThreadView): boolean {
  return (t.runtime === "turn-idle" || t.runtime === "exited") && !t.deliveryInFlight && typeof t.lastAssistantAt === "string"
}

/** The stuck state a thread is in, as a key that changes when it is stuck AGAIN, and the instant it began;
 *  undefined when it is not stuck. */
export function stuckOf(t: ThreadView): { key: string; at?: string; what: string } | undefined {
  if (t.runtime === "perm-prompt") return { key: "perm-prompt", at: t.lastActivityAt ?? t.lastAssistantAt, what: "it waits on a permission prompt" }
  const limit = t.limitPause ?? t.codexLimit
  if (limit) return { key: `limit:${limit.at}`, at: limit.at, what: `it stopped on ${limitStopName(limit)}` }
  if (t.crashed) return { key: `crash:${t.lastActivityAt ?? t.lastAssistantAt ?? ""}`, at: t.lastActivityAt ?? t.lastAssistantAt, what: "it stopped mid-turn without signing off" }
  if (t.providerError && !t.providerError.retrying) {
    const at = t.providerError.at ?? t.lastActivityAt
    return { key: `provider:${at ?? ""}`, at, what: `it stopped on a provider error: ${t.providerError.message.replace(/\s+/g, " ").slice(0, 160)}` }
  }
  if (t.providerFault) return { key: `auth:${t.providerFault.category}`, at: t.lastActivityAt, what: "its provider refused its sign-in" }
  return undefined
}

/** The name a question goes by in a wake: the worker's own id when it gave one. */
function questionName(q: NonNullable<ThreadView["questions"]>[number]): string {
  return q.handle ?? q.spec.handle ?? q.id
}

const has = (events: ReadonlySet<WatchEventClass>, ...cs: WatchEventClass[]) => cs.some((c) => events.has(c))

/** The human's snooze as a mark keeps it, and what a watch says when one is taken; undefined for one that is
 *  not theirs, which a watch for the human's own acts does not report. */
function snoozeNews(snooze: ThreadSnooze | undefined): { key: string; said: string } | undefined {
  if (!snooze) return undefined
  switch (snooze.kind) {
    case "until": return { key: snooze.until, said: `it was snoozed until ${snooze.until}` }
    case "activity": return snooze.byAgent ? undefined : { key: `${ACTIVITY_KEY}${snooze.since}`, said: "it was snoozed until activity" }
  }
}
const ACTIVITY_KEY = "activity:"

/** Did the HUMAN end the snooze a mark remembers, now that it is gone? A clock's own deadline ends it, and so
 *  does something new ending "until activity" (thread-snooze.ts), which is no act of theirs. That leaves a
 *  trace in the transcript, so one that ended with nothing said since was theirs to end. */
function liftedByHuman(key: string, t: ThreadView, nowMs: number): boolean {
  if (!key.startsWith(ACTIVITY_KEY)) return Date.parse(key) > nowMs
  return !(Date.parse(t.lastActivityAt ?? "") > Date.parse(key.slice(ACTIVITY_KEY.length)))
}

/** A thread's mark as it stands, for a watch's first cursor: it reports what changes after it is registered,
 *  never what was already waiting (`frizzctl threads` lists that). */
function markNow(t: ThreadView, events: ReadonlySet<WatchEventClass>): WatchMark {
  const mark: WatchMark = {}
  if (t.state === "archived") {
    if (events.has("archived")) mark.st = "a"
    return mark
  }
  const questions = (t.questions ?? []).map((q) => q.id)
  const steps = (t.humanTodos ?? []).filter((s) => !s.done).map((s) => s.id)
  const rest = cardRestAt(t)
  if (rest) mark.rest = rest
  if (has(events, "rest", "done") && atRest(t)) mark.turn = t.lastAssistantAt
  if (questions.length) mark.questions = questions
  if (steps.length) mark.steps = steps
  if (events.has("stuck")) {
    const stuck = stuckOf(t)
    if (stuck) mark.stuck = stuck.key
  }
  if (events.has("human")) {
    if (t.lastHumanAt) mark.human = t.lastHumanAt
    if (questions.length) mark.asked = Object.fromEntries((t.questions ?? []).map((q) => [q.id, questionName(q)]))
    if (steps.length) mark.todo = steps
    const snooze = snoozeNews(t.snooze)
    if (snooze) mark.snooze = snooze.key
  }
  return mark
}

/** Whether a watch keeps an entry for every thread it reads, even one with nothing in it: only a watch that
 *  reports what happens TO a thread it knew (the human, an archive) needs to know it knew it. */
function keepsEveryThread(events: ReadonlySet<WatchEventClass>): boolean {
  return has(events, "human", "archived")
}

function isEmpty(mark: WatchMark): boolean {
  return Object.keys(mark).length === 0
}

/** Everything the watch reads as already seen, for its first cursor. */
export function watchBaseline(entries: readonly WatchEntry[], events: ReadonlySet<WatchEventClass>): BoardWatchCursor {
  const threads: BoardWatchCursor["threads"] = {}
  const every = keepsEveryThread(events)
  for (const e of entries) {
    const mark = markNow(e.view, events)
    if (every || !isEmpty(mark)) threads[e.key] = mark
  }
  return { threads }
}

/** A board's baseline as the board watch first took it, keyed by bare slug. */
export function boardWatchBaseline(views: readonly ThreadView[], watcher: string, events: ReadonlySet<WatchEventClass> = new Set(["queued", "question", "steps"])): BoardWatchCursor {
  return watchBaseline(boardWatchedViews(views, watcher, { archived: events.has("archived") }).map((view) => ({ key: view.id, view })), events)
}

/** One pass over `entries`: what changed since `cursor` that the watch's events ask for, and the cursor after
 *  reporting it. A change belongs to every class it is news under (`classes`), and is reported when any of
 *  them is one the watch asked for. */
export function diffThreads(
  entries: readonly WatchEntry[],
  cursor: BoardWatchCursor,
  opts: WatchOptions,
): { changes: BoardChange[]; cursor: BoardWatchCursor } {
  const urgentMs = Math.min(opts.urgentSettleMs, opts.settleMs)
  const stood = (iso: string | undefined, settleMs: number) => {
    const at = Date.parse(iso ?? "")
    return Number.isFinite(at) && opts.nowMs - at >= settleMs
  }
  const events = opts.events
  const every = keepsEveryThread(events)
  const next: BoardWatchCursor["threads"] = {}
  const changes: BoardChange[] = []
  for (const { key, view: t, project } of entries) {
    const known = Object.hasOwn(cursor.threads, key)
    const before = cursor.threads[key] ?? {}
    const classes = new Set<WatchEventClass>()
    const change: BoardChange = { slug: t.id, title: displayTitle(t), ...(project ? { project } : {}), questions: [], steps: [] }
    const mark: WatchMark = {}

    // ARCHIVED: an archived thread is read for its archive alone; its rests, cards and steps are over.
    if (t.state === "archived") {
      if (events.has("archived")) {
        mark.st = "a"
        if (known && before.st !== "a") {
          classes.add("archived")
          change.archived = "archived"
        }
      }
    } else {
      if (events.has("archived") && known && before.st === "a") {
        classes.add("archived")
        change.archived = "reopened"
      }
      const stuck = stuckOf(t)
      // A stuck thread's rest is news at the urgent settle, its queue card included.
      const restSettle = stuck ? urgentMs : opts.settleMs

      // QUEUED: what a board watch reported before 2026-12-10, settle for settle.
      const queuedAt = cardRestAt(t)
      const repeats = repeatsSignOff(t, before)
      let rest = before.rest
      let queuedNews = false
      if (queuedAt && queuedAt !== before.rest && stood(queuedAt, restSettle)) {
        // A rest that only repeats the last sign-off says nothing new, and a thread a standing card keeps in the queue
        // rests that way at every wake it handles quietly: reylo's CI watcher, every CI cycle, woke its
        // orchestrator for nothing (2026-12-08). The cursor moves past it; its cards are reported below.
        if (!repeats) queuedNews = true
        rest = queuedAt
      }
      if (rest) mark.rest = rest

      // ANY REST (`rest`, `done`): a turn's end, queued or not.
      let turnNews = false
      if (has(events, "rest", "done")) {
        let turn = before.turn
        if (atRest(t) && t.lastAssistantAt !== before.turn && stood(t.lastAssistantAt, restSettle)) {
          turnNews = true
          turn = t.lastAssistantAt
        }
        if (turn) mark.turn = turn
      }
      if (queuedNews) {
        classes.add("queued")
        change.rested = { at: queuedAt!, what: restClause(t), ...(isChildThread(t) ? { child: t.handoffToParent ? "handoff" as const : "held" as const } : {}) }
      }
      if (turnNews) {
        classes.add("rest")
        if (!change.rested) change.turn = { at: t.lastAssistantAt!, what: queuedAt && !repeats ? restClause(t) : quietRestClause(t) }
      }
      if ((queuedNews || turnNews) && t.lastFence?.kind === "done" && !repeats) classes.add("done")

      // STUCK: a thread that stopped where only a person can move it.
      if (events.has("stuck")) {
        let stuckKey = stuck ? before.stuck : undefined
        if (stuck && stuck.key !== before.stuck && (stuck.at === undefined || stood(stuck.at, urgentMs))) {
          classes.add("stuck")
          stuckKey = stuck.key
          // A rest reported in the same pass already says how it stopped.
          if (!change.rested && !change.turn) change.stuck = stuck.what.replace(/^it /, "")
        }
        if (stuckKey) mark.stuck = stuckKey
      }

      // QUESTIONS AND STEPS: news once each has stood for the settle; one still inside it waits for a later pass.
      const seenQuestions = new Set(before.questions ?? [])
      const questions: string[] = []
      for (const q of t.questions ?? []) {
        if (seenQuestions.has(q.id)) questions.push(q.id)
        else if (stood(q.askedAt, opts.settleMs)) {
          questions.push(q.id)
          change.questions.push({ id: questionName(q), question: q.spec.question })
          classes.add("question")
        }
      }
      if (questions.length) mark.questions = questions
      // A step carries no instant of its own; it was handed over at the rest that listed it.
      const seenSteps = new Set(before.steps ?? [])
      const steps: string[] = []
      for (const s of t.humanTodos ?? []) {
        if (s.done) continue
        if (seenSteps.has(s.id)) steps.push(s.id)
        else if (stood(t.lastAssistantAt, opts.settleMs)) {
          steps.push(s.id)
          change.steps.push(s.text)
          classes.add("steps")
        }
      }
      if (steps.length) mark.steps = steps

      // HUMAN: facts about a thread the watch already knew, reported at once.
      if (events.has("human")) {
        const human: string[] = []
        if (known && t.lastHumanAt && t.lastHumanAt !== before.human) human.push("the human wrote to it")
        const open = new Map((t.questions ?? []).map((q) => [q.id, questionName(q)]))
        const snooze = snoozeNews(t.snooze)
        if (known) {
          for (const [id, name] of Object.entries(before.asked ?? {})) {
            if (open.has(id)) continue
            const closed = t.closedQuestions?.find((c) => c.id === id)
            if (closed?.state === "withdrawn") continue
            human.push(closed?.state === "dismissed" ? `the human dismissed question \`${name}\`` : `the human answered question \`${name}\``)
          }
          for (const id of before.todo ?? []) {
            const step = t.humanTodos?.find((s) => s.id === id)
            if (step?.done) human.push(`the human ticked the step “${step.text.replace(/\s+/g, " ").slice(0, 120)}”`)
          }
          if (snooze && snooze.key !== before.snooze) human.push(snooze.said)
          else if (!snooze && before.snooze && liftedByHuman(before.snooze, t, opts.nowMs)) human.push("its snooze was lifted early")
        }
        if (t.lastHumanAt) mark.human = t.lastHumanAt
        if (open.size) mark.asked = Object.fromEntries(open)
        const todo = (t.humanTodos ?? []).filter((s) => !s.done).map((s) => s.id)
        if (todo.length) mark.todo = todo
        if (snooze) mark.snooze = snooze.key
        if (human.length) {
          classes.add("human")
          change.human = human
        }
      }
    }

    if (every || !isEmpty(mark)) next[key] = mark
    const asked = [...classes].filter((c) => events.has(c))
    if (!asked.length) continue
    // Only the news the watch asked for is said: a board watch on `queued` alone is not told a question was
    // answered because the same pass saw it. A rest is said when any class it is news under was asked for —
    // a crash rest to a watch on `stuck` alone says how the thread stopped.
    if (!events.has("question")) change.questions = []
    if (!events.has("steps")) change.steps = []
    if (!events.has("human")) delete change.human
    if (!asked.some((c) => c === "queued" || c === "rest" || c === "done" || c === "stuck")) {
      delete change.rested
      delete change.turn
    }
    change.classes = asked
    if (change.rested || change.turn || change.questions.length || change.steps.length) {
      const line = t.lastAssistantLine?.trim()
      if (line) change.lastLine = line.length > 200 ? `${line.slice(0, 199)}…` : line
    }
    changes.push(change)
  }
  return { changes, cursor: { threads: next } }
}

/** One pass over a single board, keyed by bare slug: what `frizzctl watch-board` read before `--all`. */
export function diffBoard(
  views: readonly ThreadView[],
  cursor: BoardWatchCursor,
  opts: { watcher: string; nowMs: number; settleMs: number; urgentSettleMs?: number; events?: ReadonlySet<WatchEventClass>; label?: string | null },
): { changes: BoardChange[]; cursor: BoardWatchCursor } {
  const events = opts.events ?? new Set<WatchEventClass>(["queued", "question", "steps"])
  const entries = boardWatchedViews(views, opts.watcher, { archived: events.has("archived"), label: opts.label }).map((view) => ({ key: view.id, view }))
  return diffThreads(entries, cursor, { nowMs: opts.nowMs, settleMs: opts.settleMs, urgentSettleMs: opts.urgentSettleMs ?? opts.settleMs, events })
}
