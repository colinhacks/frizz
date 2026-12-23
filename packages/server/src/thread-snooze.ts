import { SnoozeUntil, snoozeParksThread, type ThreadSnooze } from "@frizz/shared"
import type { SessionRow } from "./storage.ts"

// THE HUMAN'S SNOOZE ON A THREAD, READ OFF ITS ROW. The row stores each kind in its own columns (one
// writer, Storage.setSnooze) and this is the one place they are read back into the one value everything
// else asks about (shared ThreadSnooze): the board, the scheduler and the RPCs. A reader that looked at the
// columns itself would be free to forget a kind, which is how the kinds drifted apart before 2026-12-23.

/** What Storage.setSnooze writes: a kind, with what the row has to remember about it. */
export type SnoozeWrite =
  | { kind: "until"; until: string; prompt?: string | null }
  /** Bound to the rest it was taken on: `restedAt` is the row's `rested_at`. */
  | { kind: "activity"; restedAt: string }
  /** `crashed`: the thread had already crashed, so that crash is not news (indefiniteSnoozeEnds). */
  | { kind: "indefinite"; since: string; crashed: boolean }

export type SnoozeColumns = Pick<SessionRow, "snoozed_until" | "snooze_prompt" | "bg_snooze_rested_at" | "rested_at" | "indefinite_snooze_at">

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

// The event-snooze ("Until activity") is armed for the CURRENT rest iff the captured rested_at still
// equals the row's rested_at. rested_at only advances when the top-level turn comes to a NEW rest, so
// any advance — the exact event of a sub-agent/shell returning and the worker acting on it — auto-clears
// the snooze and re-surfaces the card. No scheduler, no reaper: the snooze expires itself on next rest.
// That self-clearing IS the promise the card's Snooze button makes to the human ("until one of the
// background shells completes, in which case the agent will resume automatically" — maintainer
// 2026-08-04): a Claude/Codex worker is re-invoked by its own completion notification, and the card comes
// back the moment that turn ends. A shell that never finishes therefore stays snoozed, which is the point.
export function bgSnoozeArmed(row: Pick<SessionRow, "bg_snooze_rested_at" | "rested_at">): boolean {
  return row.bg_snooze_rested_at != null && row.rested_at != null && row.bg_snooze_rested_at === row.rested_at
}

/** The snooze standing on this row at `nowMs`. The writer leaves at most one kind; the order only settles a
 *  row an older Frizz wrote, where a clock can sit beside an event-snooze. */
export function rowSnooze(row: SnoozeColumns, nowMs: number): ThreadSnooze | undefined {
  if (row.indefinite_snooze_at != null) return { kind: "indefinite", since: row.indefinite_snooze_at }
  const at = snoozeInstantOf(row.snoozed_until)
  if (at !== undefined && at > nowMs) return { kind: "until", until: row.snoozed_until!, ...(row.snooze_prompt ? { prompt: row.snooze_prompt } : {}) }
  return bgSnoozeArmed(row) ? { kind: "activity" } : undefined
}

/** Has the human parked this whole thread, whatever it asks (shared snoozeParksThread)? */
export function rowParked(row: SnoozeColumns, nowMs: number): boolean {
  const snooze = rowSnooze(row, nowMs)
  return snooze !== undefined && snoozeParksThread(snooze)
}

/** What a thread holds beside an indefinite snooze, as the board just derived it. */
export interface SinceSnoozed {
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
 * DOES SOMETHING NEW END AN INDEFINITE SNOOZE? (2026-12-23) The human parked the thread knowing what it held,
 * so everything already waiting at that instant stays parked: an open question, a done card, a crash.
 * Only something NEWER that needs them brings the thread back to the queue: a question or steps, finished
 * work, a crash or a failure. A wake that asks nothing of them changes nothing, and the thread keeps its
 * place at the top of Snoozed: a watcher that fires and is parked quietly again, a reply to another
 * thread's message, a rest on its signal fence alone.
 *
 * Each reason is compared by its OWN instant, because `queues` cannot say which one queued the thread.
 */
export function indefiniteSnoozeEnds(t: SinceSnoozed): boolean {
  if (!t.queues) return false
  const after = (ms: number | undefined): boolean => ms !== undefined && ms > t.sinceMs
  if (t.asksAnew || after(t.handedOverMs)) return true
  // A crash has no instant: the process went, and its transcript just stops. One that stood at the snooze
  // is news again only once the thread has moved since.
  if (t.crashed) return !t.crashedThen || after(t.lastActivityMs)
  if (t.stopped) return after(t.lastActivityMs)
  return after(t.saidAtMs)
}
