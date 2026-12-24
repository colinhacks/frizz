import { SnoozeUntil, type ThreadSnooze } from "@frizz/shared"
import type { SessionRow } from "./storage.ts"

// THE HUMAN'S SNOOZE ON A THREAD, READ OFF ITS ROW. The row stores each kind in its own columns (one
// writer, Storage.setSnooze) and this is the one place they are read back into the one value everything
// else asks about (shared ThreadSnooze): the board, the scheduler and the RPCs. A reader that looked at the
// columns itself would be free to forget a kind, which is how the kinds drifted apart before 2026-12-23.

/** What Storage.setSnooze writes: a kind, with what the row has to remember about it. */
export type SnoozeWrite =
  | { kind: "until"; until: string; prompt?: string | null }
  /** `crashed`: the thread had already crashed, so that crash is not news (activitySnoozeEnds). `byAgent`: an
   *  agent's, not the human's own (shared ThreadSnooze). */
  | { kind: "activity"; since: string; crashed: boolean; byAgent?: boolean }

export type SnoozeColumns = Pick<SessionRow, "snoozed_until" | "snooze_prompt" | "indefinite_snooze_at" | "undated_snooze_by_agent">

// THE INSTANT, PARSED ONCE PER VALUE. Every open thread's view is derived on every build, and this schema
// ran on every one of them: zod's failure path builds an issue list, so a row with no snooze (nearly every
// row) paid for an error object per build. The answer is the schema's own: a null or absent value fails
// it, and a value is parsed once and remembered.
const snoozeInstants = new Map<string, number | null>()
function snoozeInstantOf(value: string | null | undefined): number | undefined {
  if (value === null || value === undefined) return undefined
  let at = snoozeInstants.get(value)
  if (at === undefined) {
    const parsed = SnoozeUntil.safeParse(value)
    at = parsed.success ? Date.parse(parsed.data) : null
    if (snoozeInstants.size >= 1024) snoozeInstants.delete(snoozeInstants.keys().next().value!)
    snoozeInstants.set(value, at)
  }
  return at ?? undefined
}

/** The snooze standing on this row at `nowMs`. The writer leaves at most one kind. */
export function rowSnooze(row: SnoozeColumns, nowMs: number): ThreadSnooze | undefined {
  if (row.indefinite_snooze_at != null) {
    return { kind: "activity", since: row.indefinite_snooze_at, ...(row.undated_snooze_by_agent === 1 ? { byAgent: true as const } : {}) }
  }
  const at = snoozeInstantOf(row.snoozed_until)
  if (at === undefined || at <= nowMs) return undefined
  return { kind: "until", until: row.snoozed_until!, ...(row.snooze_prompt ? { prompt: row.snooze_prompt } : {}) }
}

/** DOES THE SNOOZE ALSO HOLD WHAT FRIZZ WOULD SEND BY ITSELF to a thread that was cut off: the continue after a
 *  network block, the resume after a restart? One with a date does, because its own end picks the thread up.
 *  "Until activity" has no such end: the work it hides goes on, and a cut-off left where it is would come back to
 *  the human as a crash Frizz could have resumed. */
export function snoozeHoldsResume(row: SnoozeColumns, nowMs: number): boolean {
  return rowSnooze(row, nowMs)?.kind === "until"
}

/** What a thread holds beside its "Until activity" snooze, as the board just derived it. */
export interface SinceSnoozed {
  /** An agent's snooze whose thread is at rest with nothing left of its own that could wake it. */
  strandedByAgent: boolean
  /** The snooze's own instant. */
  sinceMs: number
  /** Would the thread queue if it were not snoozed, leaving out what the human had already been handed when they
   *  snoozed it: questions asked by then, and handoffs of steps made by then? */
  queues: boolean
  /** An approval or a question raised after the snooze. Each carries its own instant, so the caller compares. */
  asksAnew: boolean
  /** The newest steps handed over, by a fence or by `frizzctl todo`. */
  handedOverMs?: number
  crashed: boolean
  /** …and it already was when it was snoozed. */
  crashedThen: boolean
  /** Its turn is held at a prompt, or the provider failed it or cut it off. */
  stopped: boolean
  /** The newest record in its transcript. */
  lastActivityMs?: number
  /** The newest rest that said something: a registered done's own instant, or the last rest that was more than
   *  its fence alone. */
  saidAtMs?: number
}

/**
 * WHAT ENDS "UNTIL ACTIVITY" (2026-12-23). The human parked the thread knowing what it held,
 * so everything already waiting at that instant stays parked: an open question, a done card, a crash.
 * Only something NEWER that needs them brings the thread back to the queue: a question or steps, finished
 * work, a crash or a failure. A wake that asks nothing of them changes nothing, and the thread keeps its
 * place at the top of Snoozed: a watcher that fires and is parked quietly again, a reply to another
 * thread's message, a rest on its signal fence alone.
 *
 * Each reason is compared by its OWN instant, because `queues` cannot say which one queued the thread.
 *
 * An AGENT's ends as well once nothing of the thread's own can wake it. The human's is kept where they look for
 * it, at the top of Snoozed; an agent's is not, so a thread nothing will wake would be lost behind it.
 */
export function activitySnoozeEnds(t: SinceSnoozed): boolean {
  if (t.strandedByAgent) return true
  if (!t.queues) return false
  const after = (ms: number | undefined): boolean => ms !== undefined && ms > t.sinceMs
  if (t.asksAnew || after(t.handedOverMs)) return true
  // A crash has no instant: the process went, and its transcript just stops. One that stood at the snooze
  // is news again only once the thread has moved since.
  if (t.crashed) return !t.crashedThen || after(t.lastActivityMs)
  if (t.stopped) return after(t.lastActivityMs)
  return after(t.saidAtMs)
}
