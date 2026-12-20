// CHILD THREADS (Settings.childThreads, 2026-11-04) — the facts about a thread's children that the board
// and the scheduler both read, so the two cannot disagree about whether a parent's `threads:` park holds.
//
// A child is an ordinary thread whose row names the thread that spawned it (SessionRow.parent_slug). The
// rest of the feature lives where its rule does: the queue rule in board.ts (deriveChildHandoff), the
// delivery in scheduler.ts (SOURCE 17), the spawn in router.ts (`spawnChild`).
import type { LimitFault } from "./backend/types.ts"
import { resolveLimitAutoResume } from "./backend/usage-limit.ts"
import type { SessionRow, ThreadAskRow, ThreadStatusWatchRow, ThreadSteerRow } from "./storage.ts"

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
 * An archived child is never live: nothing wakes it, so nothing it does can end the wait.
 */
export function liveChildThreads<T extends ChildTelemetry = ChildTelemetry>(
  children: readonly SessionRow[],
  teleOf: (slug: string) => T | undefined,
  nowMs = Date.now(),
  stopStateOf?: (child: SessionRow, tele: T | undefined) => ChildStopState | undefined,
): Set<string> {
  const live = new Set<string>()
  for (const child of children) {
    if (child.state === "archived" || child.archived === 1) continue
    const tele = teleOf(child.slug)
    const stopAt = childStopAt(child, tele, stopStateOf?.(child, tele))
    const awaitingLimitResume = Boolean(
      tele?.limitFault && resolveLimitAutoResume(child.backend, tele.limitFault, nowMs, { stopped: child.exited === 1 }).autoResume,
    )
    if (stopAt && reported(child, stopAt) && !awaitingLimitResume) continue
    live.add(child.slug)
  }
  return live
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
