// CHILD THREADS (Settings.childThreads, 2026-11-04) — the facts about a thread's children that the board
// and the scheduler both read, so the two cannot disagree about whether a parent's `threads:` park holds.
//
// A child is an ordinary thread whose row names its parent (SessionRow.parent_slug): the thread that
// spawned it, or one that adopted it later. The rest of the feature lives where its rule does: the queue rule
// in board.ts (deriveChildHandoff), the delivery in scheduler.ts (SOURCE 17), the spawn, the adoption and the
// promotion in router.ts (`spawnChild`, `adoptChildThread`, `promoteChildThread`).
import { AskedQuestionSchema, movedAnswersNote, type AskedQuestion } from "@frizz/shared"
import type { LimitFault } from "./backend/types.ts"
import { resolveLimitAutoResume } from "./backend/usage-limit.ts"
import type { MovedQuestion, SessionRow, Storage, ThreadAskRow, ThreadStatusWatchRow, ThreadSteerRow } from "./storage.ts"

// ---- WHOSE CHILD IT WAS, AND WHEN ------------------------------------------------------------------
// A thread's parent can change while it lives (`frizzctl adopt`, `frizzctl promote`, 2026-12-22), and the
// rules about what a child may write are applied to a transcript that is read again on every tick. So each
// message is judged by the parent its thread had WHEN IT WAS WRITTEN. Judged by the current one, a promoted
// thread's refused questions would all register the tick after, cards for decisions its parent settled long
// ago, and an adopted thread's old ones would be refused as if they had never been asked.

/** One change of parent: the instant, and the parent the thread had until then. */
export interface ParentChange {
  at: string
  from: string | null
}

type ParentRow = Pick<SessionRow, "parent_slug" | "parent_changes">

/** The thread's changes of parent, oldest first (SessionRow.parent_changes). Unreadable reads as none. */
export function parentChanges(row: Pick<SessionRow, "parent_changes">): ParentChange[] {
  if (!row.parent_changes) return []
  try {
    const parsed: unknown = JSON.parse(row.parent_changes)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((c): c is ParentChange =>
      !!c && typeof c === "object" && Number.isFinite(Date.parse((c as ParentChange).at)) &&
      ((c as ParentChange).from === null || typeof (c as ParentChange).from === "string"))
  } catch {
    return []
  }
}

/** The parent the thread had at `atMs`, or undefined when it had none. */
export function parentSlugAt(row: ParentRow, atMs: number): string | undefined {
  const next = parentChanges(row).find((change) => atMs <= Date.parse(change.at))
  return (next ? next.from : row.parent_slug) ?? undefined
}

/** When the thread became the child it is now, or undefined for one that started as it. What it put to the
 *  human before then is the human's still (board.ts cardsWithHuman). */
export function adoptedAt(row: ParentRow): number | undefined {
  const last = row.parent_slug ? parentChanges(row).at(-1) : undefined
  return last ? Date.parse(last.at) : undefined
}

/** The tailer reading these rules need: turn state, timestamps, boot-failure flag, and limit fault. */
export interface ChildTelemetry {
  turn?: string
  lastAssistantAt?: string
  lastUserAt?: string
  lastActivityAt?: string
  noTranscript?: boolean
  limitFault?: LimitFault
}

/** Whether the child's runtime has crashed or exited (from board derivation or live probes). */
export interface ChildStopState {
  crashed?: boolean
  exited?: boolean
}

function newestTimestamp(...candidates: (string | undefined)[]): string | undefined {
  let best: string | undefined
  let bestMs = Number.NEGATIVE_INFINITY
  for (const at of candidates) {
    if (!at) continue
    const ms = Date.parse(at)
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms
      best = at
    }
  }
  return best
}

/**
 * The canonical stop/report instant of a child thread, shared by board.ts (`ThreadView.handoffRestAt`),
 * child-threads.ts (`liveChildThreads`), and scheduler.ts (`evalChildHandoffs`).
 *
 * For an idle rest (including a Codex bridge-only `nativeFailure`, whose overlay puts `turn = "idle"`
 * and `lastAssistantAt = error.at`), this is `tele.lastAssistantAt`. For a crashed or exited child
 * whose turn never reached an idle assistant record (or whose `lastAssistantAt` belongs to an earlier
 * turn), this is the newest timestamp recorded on the child (`lastActivityAt`, `lastUserAt`,
 * `lastAssistantAt`, or `row.spawned_at`). Returns undefined while the child is still working or
 * before its transcript has been read (`tele === undefined`), so an unread restart row never invents
 * a stop.
 */
export function childStopAt(
  row: Pick<SessionRow, "spawned_at">,
  tele: ChildTelemetry | undefined,
  state?: ChildStopState,
): string | undefined {
  if (!tele) return undefined
  if (state?.crashed || (state?.exited && !tele.lastAssistantAt)) {
    return newestTimestamp(tele.lastActivityAt, tele.lastUserAt, tele.lastAssistantAt, row.spawned_at)
  }
  if (tele.turn !== "idle") return undefined
  return tele.lastAssistantAt
}

/** Every thread's children, by parent slug, from one pass over the registry. */
export function childrenByParent(rows: readonly SessionRow[]): ReadonlyMap<string, readonly SessionRow[]> {
  const out = new Map<string, SessionRow[]>()
  for (const row of rows) {
    if (!row.parent_slug) continue
    const list = out.get(row.parent_slug)
    if (list) list.push(row)
    else out.set(row.parent_slug, [row])
  }
  return out
}

/**
 * The children a parent may still be waiting on — what a `threads: [slug]` line in its ```awaiting fence
 * is checked against. A child is LIVE while it is working, resting on a rest or crash whose handoff has
 * not yet reached its parent (a quiet park of its own, or a handoff the scheduler has still to deliver),
 * or paused on a usage limit with Frizz auto-resume armed (even after the limit stop has been reported to
 * the parent, so a parent that chooses to wait for auto-resume can park on `threads: [slug]`). Once its
 * latest stop/rest has been reported (child_reported_at) and nothing will wake it automatically, the
 * parent has been woken with it, so a park that still names the child is waiting on nothing.
 *
 * A child with a question open with the human (a secret) stays live after its rest is reported: the answer
 * wakes it, and its next rest is reported in turn. `awaitsAnswer` says which.
 *
 * An archived child is never live: nothing wakes it, so nothing it does can end the wait.
 */
export function liveChildThreads<T extends ChildTelemetry = ChildTelemetry>(
  children: readonly SessionRow[],
  teleOf: (slug: string) => T | undefined,
  nowMs = Date.now(),
  stopStateOf?: (child: SessionRow, tele: T | undefined) => ChildStopState | undefined,
  awaitsAnswer: (slug: string) => boolean = () => false,
): Set<string> {
  const live = new Set<string>()
  for (const child of children) {
    if (child.state === "archived" || child.archived === 1) continue
    const tele = teleOf(child.slug)
    const stopAt = childStopAt(child, tele, stopStateOf?.(child, tele))
    const awaitingLimitResume = Boolean(
      tele?.limitFault && resolveLimitAutoResume(child.backend, tele.limitFault, nowMs, { stopped: child.exited === 1 }).autoResume,
    )
    if (stopAt && reported(child, stopAt) && !awaitingLimitResume && !awaitsAnswer(child.slug)) continue
    live.add(child.slug)
  }
  return live
}

/** `awaitsAnswer`, as every caller reads it: has the child a question open with the human? */
export function childAwaitsAnswer(storage: Pick<Storage, "threadQuestionsBySlug">): (slug: string) => boolean {
  return (slug) => (storage.threadQuestionsBySlug().get(slug) ?? []).some((q) => q.state === "open")
}

// ---- WHAT IT HAD ASKED THE HUMAN -------------------------------------------------------------------
// A CHILD HAS NO QUESTION OF ITS OWN WITH THE HUMAN (2026-12-25). One it writes as a child is refused
// (question-fences childQuestionFault), and one it had open when it became a child moves to its parent, the same
// card on the parent's thread. The parent hears what is asked, and the answer, and passes it on. A secret stays
// the child's, since its value is served once, to the thread that asked.
//
// Until then an adopted thread kept its card, and its parent was only told not to ask the same thing again. So
// neither could settle it: the child waited on the human, the parent had been told to leave it alone, and the
// parent's row sat in the queue for a question that was on another page.

/** Move a child's open questions to its parent. Undefined when it has none, and when no parent is there to take
 *  them: an archived one is in no queue, so a question put on it would be asked of nobody. */
export function handUpQuestions(
  storage: Pick<Storage, "getSession" | "moveChildQuestions" | "clearThreadDone">,
  child: Pick<SessionRow, "slug" | "parent_slug">,
  atMs: number,
): { parent: SessionRow; questions: MovedQuestion[] } | undefined {
  const parent = child.parent_slug ? storage.getSession(child.parent_slug) : undefined
  if (!parent || parent.state === "archived" || parent.archived === 1) return undefined
  const questions = storage.moveChildQuestions(child.slug, parent.slug, atMs)
  if (questions.length === 0) return undefined
  // A question newly put to the human trumps a done, as one the parent asked itself does (syncQuestionFences).
  storage.clearThreadDone(parent.slug)
  return { parent, questions }
}

/** Undefined on a spec that no longer reads, which then goes by its id alone. */
function specOf(q: MovedQuestion): AskedQuestion | undefined {
  try {
    return AskedQuestionSchema.safeParse(JSON.parse(q.spec)).data
  } catch {
    return undefined
  }
}

/** Those questions as their new thread is told of them: the id it has each under, the id the child had, and what
 *  it asks. One the `ask` RPC registered has no name of its own, so it goes by its row. */
export function movedQuestionViews(moved: readonly MovedQuestion[]): { id: string; was: string; spec?: AskedQuestion }[] {
  return moved.map((q) => {
    const spec = specOf(q)
    return { id: q.name ?? q.id, was: q.was ?? q.id, ...(spec ? { spec } : {}) }
  })
}

/** The body of the `<thread-message>` a parent gets when the sweep moved its child's questions to it (scheduler
 *  evalChildQuestions). `frizzctl adopt` prints them itself. */
export function childQuestionsMessage(input: { child: string; title: string; parent: string; questions: readonly { id: string; spec?: AskedQuestion }[] }): string {
  const one = input.questions.length === 1
  const them = one ? "it" : "them"
  const rows = input.questions.map(({ id, spec }) => {
    const options = (spec?.options ?? []).map((o) => `${o.label}${o.recommended ? " [recommended]" : ""}`)
    return `- \`${id}\`${spec ? `: ${spec.question}${options.length ? ` (${options.join(" | ")})` : ""}` : ""}`
  })
  return (
    `Your child thread «${input.title}» (\`${input.child}\`) had ${one ? "a question" : `${input.questions.length} questions`} open with the human. ` +
    `A child asks the human nothing itself, so Frizz moved ${them} to you, and the card${one ? " is" : "s are"} on your thread now:\n\n${rows.join("\n")}\n\n` +
    `Read ${them} in full with \`frizzctl thread ${input.parent}\`. If ${one ? "it is" : "one is"} yours to decide, withdraw it (\`frizzctl unask <id>\`) and tell the child ` +
    `(\`frizzctl steer ${input.child} --message-file <file|->\`). Otherwise leave it for the human, without asking it again, and rest as you would on a question you asked: their answer comes to you, and the child is waiting for you to pass it on.`
  )
}

/** The questions open on `parent` that `child` asked, by the ids the parent has them under. */
export function openQuestionsFrom(storage: Pick<Storage, "getSession" | "questionMovedFrom" | "listThreadQuestions">, parent: string, child: string): string[] {
  return storage.listThreadQuestions(parent)
    .filter((q) => q.state === "open" && questionAsker(storage, q.id)?.slug === child)
    .map((q) => q.handle ?? q.id)
}

/** The thread still at work that asked this question first, for one that moved here. A takeover's source is
 *  archived, so what it brought along reads as asked here, or by the child it had it from. */
export function questionAsker(storage: Pick<Storage, "getSession" | "questionMovedFrom">, id: string): SessionRow | undefined {
  const seen = new Set([id])
  for (let from = storage.questionMovedFrom(id); from && !seen.has(from.id); from = storage.questionMovedFrom(from.id)) {
    seen.add(from.id)
    const row = storage.getSession(from.thread_slug)
    if (row && row.state !== "archived" && row.archived !== 1) return row
  }
  return undefined
}

/** What a message carrying these questions' answers tells the worker about whose they are (shared
 *  movedAnswersNote), or undefined when it asked them all itself. */
export function answersNoteFor(storage: Pick<Storage, "getSession" | "questionMovedFrom" | "getThreadQuestion">, ids: readonly string[]): string | undefined {
  const byAsker = new Map<string, { slug: string; title: string; questions: string[] }>()
  for (const id of ids) {
    const asker = questionAsker(storage, id)
    if (!asker) continue
    const entry = byAsker.get(asker.slug) ?? { slug: asker.slug, title: asker.title || asker.slug, questions: [] }
    entry.questions.push(storage.getThreadQuestion(id)?.handle ?? id)
    byAsker.set(asker.slug, entry)
  }
  return movedAnswersNote([...byAsker.values()])
}

/** Has the rest at `restAt` already been handed to the parent? */
function reported(child: Pick<SessionRow, "child_reported_at">, restAt: string | undefined): boolean {
  if (!child.child_reported_at || !restAt) return false
  return Date.parse(child.child_reported_at) >= Date.parse(restAt)
}

// ---- THREADS IT STEERED ---------------------------------------------------------------------------
// A `threads:` line also names a thread this one STEERED and has not heard back from (2026-12-01). A worker
// that asks another thread for something — the Copywriter for a draft, the releaser for a cut — is woken
// by the reply, which arrives as a `<thread-message>`, so there is a live thing to wait on. Until then the
// only legal park named nothing for it, and Frizz refused the one a worker wrote naming the thread
// ("NOT YOUR CHILD"), which put a card with nothing on it in the human's queue.

/** How long a steer stays a wait with no reply. A park's own `for:` is the real bound (a day for a thread);
 *  this only keeps a steer nobody answered from counting forever. */
export const STEER_REPLY_WAIT_MAX_MS = 7 * 24 * 60 * 60_000

/** Is this steer still waiting on its reply? */
export function steerAwaitingReply(steer: Pick<ThreadSteerRow, "sent_at" | "replied_at">, nowMs: number): boolean {
  if (steer.replied_at !== null && steer.replied_at >= steer.sent_at) return false
  return nowMs - steer.sent_at < STEER_REPLY_WAIT_MAX_MS
}

/** Can this steer still be answered? Not when its target is a thread of THIS project that has since been
 *  archived or deleted: nothing will ever reply, so a park naming it would spin until its `for:` ran out
 *  and then be re-parked on the same dead wait (2026-12-03). `ownProject` holds every name a local steer
 *  is recorded under — the project's id and its registry slug (router projectSlugOf). A steer to another
 *  project is kept, since its rows are not visible here, and the park's own `for:` still bounds it. */
export function steerAnswerable(
  rows: readonly Pick<SessionRow, "slug" | "state" | "archived">[],
  ownProject: ReadonlySet<string>,
): (steer: Pick<ThreadSteerRow, "to_project" | "to_slug">) => boolean {
  const bySlug = new Map(rows.map((row) => [row.slug, row]))
  return (steer) => {
    if (!ownProject.has(steer.to_project)) return true
    const target = bySlug.get(steer.to_slug)
    return target !== undefined && target.state !== "archived" && target.archived !== 1
  }
}

/** Every thread a `threads:` line may name for this one: its live children, the threads it steered and has
 *  not heard back from, by bare slug (awaiting.threadFenceKey), and every thread it WATCHES (`frizzctl
 *  watch-thread`, 2026-12-10) — by the watched thread's slug or by the `thw_…` id, while the watch is armed:
 *  the watch is what wakes it, the way a steered thread's reply is. And every thread it ASKED a question
 *  (`frizzctl ask-thread`, 2026-12-15), by that thread's slug or by the `ask_…` id, while the question is
 *  open: an open question always ends in a wake, the answer or the news that none is coming. The board, the scheduler and `frizzctl
 *  activity` all read this, so the three cannot disagree. */
export function awaitedThreads(
  liveChildren: ReadonlySet<string>,
  steers: readonly ThreadSteerRow[],
  nowMs: number,
  answerable: (steer: ThreadSteerRow) => boolean = () => true,
  watches: readonly Pick<ThreadStatusWatchRow, "id" | "target_slug">[] = [],
  asks: readonly Pick<ThreadAskRow, "id" | "thread_slug">[] = [],
): Set<string> {
  const out = new Set(liveChildren)
  for (const steer of steers) if (steerAwaitingReply(steer, nowMs) && answerable(steer)) out.add(steer.to_slug)
  for (const w of watches) {
    out.add(w.target_slug)
    out.add(w.id)
  }
  for (const ask of asks) {
    out.add(ask.thread_slug)
    out.add(ask.id)
  }
  return out
}
