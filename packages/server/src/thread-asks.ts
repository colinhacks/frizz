// A QUESTION ONE THREAD ASKS ANOTHER (`frizzctl ask-thread`, maintainer 2026-12-15) — the facts its three
// readers share: the router, which registers and settles one; the scheduler, which holds the thread asked to
// it and tells the thread waiting when no answer is coming; and `frizzctl activity`, which lists it.
//
// The rule is one sentence: A THREAD THAT OWES AN ANSWER MAY NOT COME TO REST. A steer could always carry a
// question, and nothing made the reply come: the thread steered read it among everything else it was doing and
// rested, and the asker's park ran out its `for:` on an answer nobody was writing.
import { randomUUID } from "node:crypto"
import type { OwedThreadAsk } from "@frizz/shared"
import { resolveSessionTitle } from "./board.ts"
import type { ThreadInbox } from "./context.ts"
import type { SessionRow, Storage, ThreadAskRow } from "./storage.ts"

/** How many rests Frizz sends one question back to before it gives up and tells the thread waiting. Its own
 *  count, on the question's row, rather than the park corrections' shared one (awaiting.ts PARK_BUMP_MAX):
 *  that one stops a thread arguing with Frizz about its own fence, and this one decides what ANOTHER thread
 *  is told. */
export const ASK_REMINDER_MAX = 3

/** A thread marked done this recently may still be on its way back (a takeover archives the source before it
 *  moves what the source owed, and a message to a done thread reopens it), so its end is read only after. */
export const ASK_END_GRACE_MS = 30_000

export function newThreadAskId(): string {
  return `ask_${randomUUID().replace(/-/g, "").slice(0, 12)}`
}

/**
 * Whether the thread on one end of a question is still there for it: `done` once the human marked it so,
 * `gone` once it was deleted, and `ending` while a done one may still be on its way back (ASK_END_GRACE_MS),
 * when nothing is sent to it and nothing is settled.
 *
 * A slug is freed by a delete and can be taken again, so a row YOUNGER than `sinceMs`, when these two threads
 * came to stand on the question (ThreadAskRow.held_since), is a different thread: the one it was is gone.
 * Archived BEFORE that means the question's own delivery is still reopening it.
 */
export function threadAskEnd(row: Pick<SessionRow, "state" | "archived" | "archived_at" | "spawned_at"> | undefined, sinceMs: number, nowMs: number): "live" | "ending" | "done" | "gone" {
  if (!row || Date.parse(row.spawned_at) > sinceMs) return "gone"
  if (row.state !== "archived" && row.archived !== 1) return "live"
  const archivedAtMs = Date.parse(row.archived_at ?? "")
  const from = Number.isFinite(archivedAtMs) && archivedAtMs >= sinceMs ? archivedAtMs : sinceMs + ASK_END_GRACE_MS
  return nowMs - from >= ASK_END_GRACE_MS ? "done" : "ending"
}

/**
 * ONE MESSAGE AT A TIME ABOUT ONE QUESTION. Handing a message to a thread can take as long as starting its
 * process, and the row says nothing about it meanwhile: it is `open` until the answer has arrived, so that a
 * crash repeats a message rather than losing it. So whoever is about to send one claims it first:
 *
 *   - `asking`: the question itself. An open row with no `delivered_at` that nobody claims is one whose
 *     server stopped in between; its thread may never have seen it.
 *   - `ending`: an answer, a `--later` note, or Frizz's word that none is coming. A worker whose `reply` ran
 *     past its timeout runs it again, and the scheduler gives up on a question somebody is just answering.
 *
 * In memory on purpose: one server holds every project, and a claim must not outlive it. Returns the release,
 * or undefined when it is taken.
 */
const claims = new Set<string>()
export function claimThreadAsk(step: "asking" | "ending", id: string): (() => void) | undefined {
  const key = `${step} ${id}`
  if (claims.has(key)) return undefined
  claims.add(key)
  return () => void claims.delete(key)
}

/** Did this question's server stop before it was handed over? Nobody owes it an answer then, and the thread
 *  that asked was told the call failed. */
export function neverDelivered(ask: ThreadAskRow): boolean {
  return ask.delivered_at === null && !claims.has(`asking ${ask.id}`)
}

/** One project's threads as a question reaches them: its rows, and the inbox that delivers there. */
export interface ThreadAskProject {
  id: string
  /** Its board's URL slug, for the sender line of a message crossing projects. */
  slug: string
  storage: Pick<Storage, "getSession">
  inbox: ThreadInbox
}

/** The thread WAITING on a question, as the project that owes the answer sees it. `closed` is a project this
 *  Frizz does not have open just now: nothing can reach the thread, and nothing says it is gone, so its
 *  question neither holds anyone nor settles. Only a `live` one is owed its answer. */
export type ThreadAsker =
  | { state: "live" | "ending" | "done"; project: ThreadAskProject; row: SessionRow }
  | { state: "gone"; project: ThreadAskProject }
  | { state: "closed" }

export function threadAskerOf(project: ThreadAskProject | undefined, ask: ThreadAskRow, nowMs: number): ThreadAsker {
  if (!project) return { state: "closed" }
  const row = project.storage.getSession(ask.from_slug)
  const end = threadAskEnd(row, ask.held_since, nowMs)
  return !row || end === "gone" ? { state: "gone", project } : { state: end, project, row }
}

/** The fence facts the rest rule reads (tailer telemetry `lastFence`). */
export interface AskRestFence {
  kind: string
  /** What its `threads:` line names, by fence key. */
  threads?: readonly string[]
}

/**
 * The questions a rest leaves unanswered that it may not: what Frizz sends the worker back for (scheduler
 * SOURCE 21). `owed` is the thread's open questions with a live asker; a question asked after the agent last
 * spoke is not this rest's, since its message is the next turn.
 *
 * What its rest is ON makes no difference, its own running work included: a thread that parks on one build
 * after another would hold the question for as long as it has builds. When the answer is in that work, saying
 * so is one command:
 *
 *   - One it has said it cannot answer yet (`reply --later`) lets it rest, but not sign off done.
 *   - A park on a question of its OWN holds only for what it was asked BEFORE that: that is a clarification,
 *     or the next link of a chain. An older question says nothing about this one, and letting it count would
 *     let two threads wait on each other for good, each parked on the question it asked first.
 */
export function unansweredAtRest(
  owed: readonly ThreadAskRow[],
  out: readonly ThreadAskRow[],
  fence: AskRestFence | undefined,
  spokeAtMs: number,
): ThreadAskRow[] {
  const named = new Set(fence?.kind === "awaiting" ? fence.threads ?? [] : [])
  const waitingSince = Math.max(...out.filter((a) => named.has(a.id) || named.has(a.thread_slug)).map((a) => a.asked_at), -Infinity)
  return owed.filter((ask) =>
    ask.delivered_at !== null && ask.asked_at < spokeAtMs
    && !(ask.deferred_at !== null && fence?.kind !== "done")
    && !(waitingSince > ask.asked_at),
  )
}

export function owedThreadAsk(ask: ThreadAskRow, asker: ThreadAsker): OwedThreadAsk {
  return { id: ask.id, from: { slug: ask.from_slug, title: askThreadTitle("row" in asker ? asker.row : undefined, ask.from_title) }, question: ask.question }
}

/** A thread's title for a sentence about it: its name now, else the one it had when the question was asked. */
export function askThreadTitle(row: SessionRow | undefined, atAsk: string): string {
  if (!row) return atAsk
  const shown = resolveSessionTitle(row, undefined)
  return shown.aiTitle || shown.title || atAsk
}

/** Why no answer is coming, in Frizz's words: the body of the message that tells the thread waiting. */
export function unansweredReason(why: "done" | "gone" | "unreachable" | "reminded", title: string, reminders: number): string {
  const head = "This is Frizz, not that thread."
  if (why === "done") return `${head} «${title}» was marked done without answering your question.`
  if (why === "gone") return `${head} «${title}» was deleted without answering your question.`
  if (why === "unreachable") return `${head} «${title}» came to rest without answering your question, and Frizz could not reach it to ask again.`
  return `${head} «${title}» came to rest without answering your question, and did again after each of ${reminders} reminders, so Frizz has stopped asking it.`
}
