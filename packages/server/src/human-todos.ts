import { createHash } from "node:crypto"
import type { AwaitingStep, HumanTodo } from "@frizz/shared"
import { detached } from "./detached-string.ts"

// THE HUMAN'S TO-DO LIST (2026-11-09, maintainer).
//
// Two sources, joined only when the board reads them:
//
//   · WHAT IS ON THE LIST is a pure fold over the transcript (HumanStep, carried in the tail state): every
//     ```awaiting fence that handed the human `steps:` and that the thread really rested on. Since
//     2026-12-19 `frizzctl todo` writes it one item at a time as well; see "THE LIST, ONE STEP AT A
//     TIME" below for how the two writers make one list.
//   · WHAT IS TICKED is the one thing a transcript cannot hold: the thread_human_todo row, written the
//     moment the box is clicked, so every surface and every device agree before anything is sent.
//
// THE RULES THAT MAKE IT ONE LIST
//
//   · A step is its own text: its title, the first paragraph of its `- ` item. The same title in a later
//     fence is the same item and keeps its box, and the body under it is whatever that fence wrote.
//   · The newest `steps:` says what is still owed. An unticked item it leaves out has been dropped by the
//     worker and leaves the list; a ticked one stays, as the record of what was done.
//   · A rest with no `steps:` says nothing about the list. Handing over the first of three acts and then
//     parking on a build must not lose the other two.
//   · A worker that lists a step AFTER hearing it was done still needs it (the sign-in did not take), so
//     the item reopens. A tick the worker has not heard about is left alone: a worker re-posting its steps
//     on a timer has not said the human's tick was wrong.

export interface HumanStep {
  id: string
  text: string
  /** The Markdown under the title, as the newest fence listing the step wrote it. */
  body?: string
  /** When a fence last listed this step, in ms. */
  listedAt: number
  /** Did the newest fence with `steps:` list it? */
  listed: boolean
  /** A reply said `Done` to the rest that listed it, with no tick behind it: a word typed by hand, or a
   *  reply from before the list existed. Cleared by listing the step again. */
  closedAt?: number
}

/** The ticks of one item, as stored. Both instants are ms. */
export interface HumanTodoTick {
  item_id: string
  done_at: number | null
  reported_at: number | null
}

/** Enough for any real thread. Past it the oldest items no fence lists any more go first. */
export const HUMAN_STEPS_MAX = 64

/** A step's identity: its text, so a re-wrapped copy of the same words is the same item. */
export function humanStepId(text: string): string {
  return createHash("sha256").update(text.trim().replace(/\s+/g, " ")).digest("hex").slice(0, 16)
}

/** The list after a fence listing `steps` landed at `atMs`. Pure: the fold's state is cached as JSON, and
 *  the board reads a fence that has not ended its rest yet through this same function.
 *
 *  THE NEWEST FENCE SETS THE ORDER OF WHAT IT LISTS (2026-11-17). A worker that put a new first
 *  step ahead of three it had handed over before ("Sign up for Azure", then the app, its secret and the
 *  database) got it appended as the fourth, so the list, and the "Done 1 of 4" a send composes from it,
 *  read in a different order from the card the human ticked. What no fence lists any more is the record of
 *  what was done, and keeps its place: under the step it followed, or at the top when no step it followed
 *  is listed, so a step listed again after the one beside it was done does not jump past it. */
export function foldHumanSteps(list: readonly HumanStep[], steps: readonly AwaitingStep[], atMs: number): HumanStep[] {
  const named = new Map(steps.map((step) => [humanStepId(step.text), step]))
  const known = new Map(list.map((step) => [step.id, step]))
  // The record, by the listed step it follows ("" for the top).
  const after = new Map<string, HumanStep[]>()
  let anchor = ""
  for (const step of list) {
    if (named.has(step.id)) anchor = step.id
    else after.set(anchor, [...(after.get(anchor) ?? []), { ...step, listed: false }])
  }
  const next = [...(after.get("") ?? [])]
  // A step is cut out of the reply that listed it, and the list outlives the reply: copy (detached-string.ts).
  for (const [id, { text, body }] of named) {
    // Listing a step again reopens what a typed Done closed, and the newest fence says what its body is.
    const { closedAt: _closed, body: _body, ...open } = known.get(id) ?? { id, text, listedAt: atMs, listed: true }
    next.push({ ...open, text: detached(text), ...(body ? { body: detached(body) } : {}), listedAt: atMs, listed: true })
    next.push(...(after.get(id) ?? []))
  }
  return capHumanSteps(next)
}

/** Past HUMAN_STEPS_MAX the oldest items nothing lists any more go first, then the oldest of all. In place. */
function capHumanSteps(list: HumanStep[]): HumanStep[] {
  while (list.length > HUMAN_STEPS_MAX) {
    const oldest = list.findIndex((step) => !step.listed)
    list.splice(oldest === -1 ? 0 : oldest, 1)
  }
  return list
}

// ── THE LIST, ONE STEP AT A TIME: `frizzctl todo` (2026-12-19) ───────────────────────────────────────
//
// A fence states the WHOLE list, so a thread that hands the human acts as they come (a pinned monitor
// meeting a new message, a release thread meeting a new approval) had to read the list back, copy every
// open step word for word (the text is the item's id) and leave out what was done, at every rest, and a
// compaction in between lost the list it was copying. So the list has a second writer: `frizzctl todo
// add|remove|clear` edits one item, and the server, not the worker, carries the rest over.
//
// ONE LIST, TWO WRITERS, AND WHICHEVER WROTE LAST HOLDS IT. The fence half stays a pure fold over the
// transcript (above, and tailer settleHumanSteps), which now also says when a fence last REPLACED the list
// (NormalizedTail.humanStepsAt). The command's half is the whole list as the last command left it, and
// when (storage thread_human_steps): each command reads the list as it stands, both halves merged, makes
// its one edit and stores the result. Nothing is copied from one half to the other, so neither can drift
// from what the other says; the two are joined only by `humanStepsNow`, by time.
//
//   · A command after the newest fence: the command's list is the list. It was made from everything the
//     fence had listed, so nothing is lost; a close a typed Done made since is carried onto it, and a
//     typed Done closes what the command handed over too (closedByDone, below).
//   · A fence after the newest command: the fence states the whole list, as it always did, so what the
//     command had listed that the fence leaves out is dropped the way a fence drops anything it omits
//     (unticked goes, ticked stays as the record).
//
// The ticks stay where they were (thread_human_todo), keyed by the same id, so an item handed over by
// one writer and ticked is the same box when the other writer lists it.

/** The command's half of the list: the whole list as the last `frizzctl todo` left it, and when (ms). */
export interface RegisteredHumanSteps {
  at: number
  steps: readonly HumanStep[]
}

/** The fence half, as the tail carries it (NormalizedTail): the folded list, when a fence last replaced it
 *  (ms), and when the human last reported every step done. One object, so no reader merges without the
 *  Done. */
export interface FoldedHumanSteps {
  humanSteps?: readonly HumanStep[]
  humanStepsAt?: number
  stepsDoneAt?: string
}

// One merged list per set of inputs, so the board's memos see the same array on every read of a thread
// whose list has not moved (tailer humanStepsOf keeps the fold's array stable the same way).
const mergedSteps = new WeakMap<RegisteredHumanSteps, { fold: readonly HumanStep[] | undefined; foldAt: number | undefined; doneAt: number | undefined; steps: HumanStep[] | undefined }>()

/** The thread's list now: the fold's (`tail`) and the command's (`registered`), whichever was written last. */
export function humanStepsNow(tail: FoldedHumanSteps | undefined, registered: RegisteredHumanSteps | undefined): HumanStep[] | undefined {
  const fold = tail?.humanSteps
  if (!registered) return fold as HumanStep[] | undefined
  const foldAt = tail?.humanStepsAt
  const doneAt = Date.parse(tail?.stepsDoneAt ?? "")
  const done = Number.isFinite(doneAt) ? doneAt : undefined
  const memo = mergedSteps.get(registered)
  if (memo && memo.fold === fold && memo.foldAt === foldAt && memo.doneAt === done) return memo.steps
  const steps = mergeHumanSteps(fold, foldAt, registered, done)
  mergedSteps.set(registered, { fold, foldAt, doneAt: done, steps })
  return steps
}

function mergeHumanSteps(fold: readonly HumanStep[] | undefined, foldAt: number | undefined, registered: RegisteredHumanSteps, doneAt: number | undefined): HumanStep[] | undefined {
  // No fence has replaced the list since the command wrote it (a fold with no instant has never been
  // replaced at all), so the command's list is the list.
  if (foldAt === undefined || registered.at > foldAt) {
    // A typed Done answering a fence's rest closes that fence's steps in the fold alone, stamped with the
    // fence's own instant, which can be older than the command's write: a sub-agent adds a step while its
    // parent rests on the fence, then the human types Done. So a close carries onto the listing it closed,
    // judged by when the step was listed, never by when the command wrote; `--reopen` lists it later.
    const closed = new Map((fold ?? []).flatMap((step) => (step.closedAt !== undefined ? [[step.id, step.closedAt]] : [])))
    return registered.steps.map((step) => {
      const at = closed.get(step.id)
      if (step.closedAt === undefined && at !== undefined && at >= step.listedAt) return { ...step, closedAt: at }
      return closedByDone(step, doneAt)
    })
  }
  const named = new Set((fold ?? []).map((step) => step.id))
  const omitted = registered.steps.filter((step) => !named.has(step.id)).map((step) => (step.listed ? { ...step, listed: false } : step))
  if (omitted.length === 0) return fold as HumanStep[] | undefined
  // What the fence left out is older than everything it listed, so it is the record above them.
  return capHumanSteps([...omitted, ...(fold ?? [])])
}

// A TYPED DONE CLOSES WHAT THE COMMAND HANDED OVER, as it closes a fence's steps (tailer settleHumanSteps).
// The fold knows only the steps a fence listed, so a bare "Done" typed at a monitor's quiet rest answered
// the handoff (board todoHandoffStands reads stepsDoneAt) and left every step the command listed open, drawn
// again at each later rest. Here every owed step listed before the Done is closed at it; one listed after
// (a new add, or `--reopen`) is not. A tick the human set or cleared still outranks a close (humanTodoView).
function closedByDone(step: HumanStep, doneAt: number | undefined): HumanStep {
  if (doneAt === undefined || !step.listed || step.closedAt !== undefined || step.listedAt > doneAt) return step
  return { ...step, closedAt: doneAt }
}

/** A stored list read back (storage thread_human_steps), or undefined when it is not one: an unreadable row
 *  reads as no command list at all, which leaves the fold's. */
export function parseHumanSteps(raw: string): HumanStep[] | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (!Array.isArray(parsed)) return undefined
  const steps: HumanStep[] = []
  for (const item of parsed) {
    if (!item || typeof item !== "object") return undefined
    const { id, text, body, listedAt, listed, closedAt } = item as Record<string, unknown>
    if (typeof id !== "string" || typeof text !== "string" || typeof listedAt !== "number" || typeof listed !== "boolean") return undefined
    steps.push({
      id,
      text,
      ...(typeof body === "string" && body ? { body } : {}),
      listedAt,
      listed,
      ...(typeof closedAt === "number" ? { closedAt } : {}),
    })
  }
  return steps
}

/** What one `frizzctl todo add` did. */
export type HumanStepAdded = "added" | "updated" | "unchanged" | "reopened" | "done"

/** Hand the human one step. NEW TEXT IS A NEW ITEM, appended and handed over now. TEXT ALREADY ON THE LIST
 *  IS THAT ITEM: its body is updated and nothing else, because restating an open step after a wake or a
 *  compaction is not a new handoff, and a step the human already did is not undone by naming it again.
 *  `reopen` hands a done step over again, as a fence listing it after the human's report does (the view's
 *  rule: a tick its worker heard about is dropped, one it has not heard about stands). `done` says the
 *  human has the step ticked or closed now (humanTodoView). */
export function addHumanStep(
  list: readonly HumanStep[] | undefined,
  step: { text: string; body?: string },
  atMs: number,
  options: { done?: boolean; reopen?: boolean } = {},
): { steps: HumanStep[]; outcome: HumanStepAdded } {
  const id = humanStepId(step.text)
  const steps = [...(list ?? [])]
  const at = steps.findIndex((known) => known.id === id)
  const body = step.body?.trim() ? detached(step.body) : undefined
  if (at === -1) {
    steps.push({ id, text: detached(step.text.trim()), ...(body ? { body } : {}), listedAt: atMs, listed: true })
    return { steps: capHumanSteps(steps), outcome: "added" }
  }
  const known = steps[at]
  const withBody = body !== undefined && body !== known.body ? { ...known, body } : known
  // Handed over again: a step nobody can see any more (the worker took it off unticked), or a done one
  // the worker says is owed again. A typed Done's close goes with it, as a fence listing it again drops it.
  if ((!known.listed && !options.done) || (options.done && options.reopen)) {
    const { closedAt: _closed, ...open } = withBody
    steps[at] = { ...open, listedAt: atMs, listed: true }
    return { steps, outcome: options.done ? "reopened" : "added" }
  }
  steps[at] = withBody.listed ? withBody : { ...withBody, listed: true }
  return { steps, outcome: options.done ? "done" : withBody === known ? "unchanged" : "updated" }
}

/** Take steps off the list by id: the worker no longer needs them, as a fence leaving them out says. What
 *  the human never ticked goes, and what they ticked stays as the record (humanTodoView). */
export function removeHumanSteps(list: readonly HumanStep[] | undefined, ids: readonly string[]): HumanStep[] {
  const gone = new Set(ids)
  return (list ?? []).map((step) => (gone.has(step.id) && step.listed ? { ...step, listed: false } : step))
}

/** The newest instant `frizzctl todo` handed the human a step they still owe, in ms, when it is later than
 *  the newest fence handoff (`fenceHandoffAt`). A fenced step is listed at its fence's own handoff, so only
 *  a step the command handed over can be later: this is the handoff the fence's `handoffAt` cannot see,
 *  and the board holds the thread in the queue for it the same way (board handoffStands). */
export function commandHandoffAt(
  steps: readonly HumanStep[] | undefined,
  todos: readonly HumanTodo[],
  fenceHandoffAt: number | undefined,
): number | undefined {
  if (!steps?.length || todos.length === 0) return undefined
  const owed = new Set(todos.filter((todo) => !todo.done).map((todo) => todo.id))
  let newest: number | undefined
  for (const step of steps) {
    if (!step.listed || !owed.has(step.id)) continue
    if (fenceHandoffAt !== undefined && step.listedAt <= fenceHandoffAt) continue
    if (newest === undefined || step.listedAt > newest) newest = step.listedAt
  }
  return newest
}

/** A reply said `Done` to the rest that listed `steps`. */
export function closeHumanSteps(list: readonly HumanStep[], steps: readonly string[], atMs: number): HumanStep[] {
  const named = new Set(steps.map(humanStepId))
  return list.map((step) => (named.has(step.id) ? { ...step, closedAt: atMs } : step))
}

/** The list as the human sees it. `finished` is a thread its worker signed off: nothing is owed any more,
 *  so what was never ticked goes and what was done stays. `retiredAt` is the instant of a registered
 *  `frizzctl done`, in ms: an item no fence has listed since is just as finished, for good, and is not
 *  owed again because the human later typed to the thread. (A fenced done retires its items in the fold,
 *  tailer settleHumanSteps.) `onTheirWay` is the ticks a held or in-flight send carries. */
export function humanTodoView(
  steps: readonly HumanStep[] | undefined,
  ticks: readonly HumanTodoTick[] | undefined,
  options: { finished?: boolean; retiredAt?: number; onTheirWay?: ReadonlyMap<string, boolean> } = {},
): HumanTodo[] {
  if (!steps?.length) return []
  const byId = new Map(ticks?.map((tick) => [tick.item_id, tick]))
  const todos: HumanTodo[] = []
  for (const step of steps) {
    const tick = byId.get(step.id)
    // The worker has listed it since it was last told, so that report no longer stands, and nor does the
    // tick it covered. A tick made after the report is a new one.
    const stale = tick?.reported_at != null && tick.reported_at < step.listedAt
    const doneAt = stale && tick.done_at !== null && tick.done_at <= (tick.reported_at as number) ? null : tick?.done_at ?? null
    const reportedAt = stale ? null : tick?.reported_at ?? null
    const done = tick ? doneAt !== null : step.closedAt !== undefined
    if (!done && (!step.listed || options.finished || (options.retiredAt !== undefined && step.listedAt <= options.retiredAt))) continue
    todos.push({
      id: step.id,
      text: step.text,
      ...(step.body ? { body: step.body } : {}),
      done,
      // A tick a message still on its way already reports, as it stands now, is owed nothing more
      // (delivery-ledger ticksOnTheirWay).
      staged: tick ? done !== (reportedAt !== null) && options.onTheirWay?.get(step.id) !== done : false,
      ...(reportedAt !== null ? { reportedAt } : {}),
    })
  }
  return todos
}
