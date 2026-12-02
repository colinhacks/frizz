import type { ThreadView } from "@frizz/shared"
import { doneAt, lastActiveLabelAt, needsAction, restIsWorking, sessionIndicatorKind, type QueueDirection, type SectionedThreads } from "../groups.ts"
import { ageSpan, wakeReading } from "./activityTime.ts"
import { wakeAt } from "./mobileBoardRow.ts"
import { phoneBands } from "./mobileTriage.ts"

// THE PHONE BOARD'S LISTS, AND WHAT EACH ROW'S RIGHT-HAND COLUMN READS: one definition per list, holding
// the instant the column reads, how it reads it, and what the list's order says about that instant.
//
// The column and the order lived in two places until 2026-11-29 (a ternary in MobileBoard's row, and each
// band's own sort), and they parted company twice. Snoozed showed when each thread wakes and was sorted by
// last activity, so it read "2h, 15h, 39m, 2d" down the column (colinhacks/frizz#91). Done was sorted by
// when each thread was marked done and showed when it last rested, so a thread finished today that had
// gone quiet three days before sat at the top reading "3d" above a row reading "1h". Now a list declares
// its order here, and phoneListOrder.test.ts walks every list and fails on a column that reads out of
// order.
//
// A LIST MAY READ ITS INSTANT ON THE ROW'S SECOND LINE INSTEAD (`place: "line"`, 2026-12-02). Snoozed's
// wake was the right-hand column, `wakes Sat 10:42 PM`, which left the title about 20 characters on a 390pt
// screen while every row's second line said only "Snoozed by you". The wake is that line now (`Wakes Sat
// 10:42 PM`, or after a wait the line already names: "Waiting on a timer · wakes in 3h"), the column is
// empty, and the order is unchanged: the list is still sorted by the instant its rows read, wherever they
// read it.
//
// The desktop rail is not a list here: its Snoozed band is ordered by rest time ON PURPOSE, because its
// column is the rest time (colinhacks/frizz#66, Sidebar.tsx), and its Done band draws no column at all.

export type PhoneList = "pinned" | "queue" | "running" | "snoozed" | "done"

/**
 * What a list's order says about its column.
 *
 * - `soonest`: the list is sorted HERE by the column's instant, soonest first, rows with no reading last
 *   (in the order they arrived). Order and column are one function, so they cannot disagree.
 * - `newest`: the band's own sort reads the same instant, newest first (Done: `doneAt`, which orderDone
 *   sorts by and the column reads).
 * - `queue`: the queue's time order, either direction (`orderQueue` sorts by the rest instant the column
 *   reads, groups.ts `lastActiveAt` / `lastActiveLabelAt`).
 * - `own`: an order that is not a time the column reads, so the column makes no claim about it: a shelf
 *   the human arranged (Pinned), or a band ordered by when each row entered it (Running).
 */
type ColumnOrder = "soonest" | "newest" | "queue" | "own"

interface PhoneColumn {
  /** The instant the row reads for `t`, in ms, or undefined when the row shows none. A row still going
   *  (`inMotion`, the row's own reading) has no rest to date. */
  at(t: ThreadView, nowMs: number, inMotion: boolean): number | undefined
  /** The reading for that instant. */
  label(atMs: number, nowMs: number): string | null
  order: ColumnOrder
  /** Where the row draws the reading: its right-hand column, or its second line (lib/mobileBoardRow
   *  rowSecondLine's `wake`). */
  place: "column" | "line"
}

const iso = (ms: number) => new Date(ms).toISOString()
const parsed = (at: string | undefined) => {
  const ms = at ? Date.parse(at) : NaN
  return Number.isFinite(ms) ? ms : undefined
}

/** The rest time: when the thread last came to rest, and nothing for a row still going. */
const restColumn = (order: ColumnOrder): PhoneColumn => ({
  at: (t, _now, inMotion) => (inMotion ? undefined : parsed(lastActiveLabelAt(t))),
  label: (atMs, nowMs) => ageSpan(iso(atMs), nowMs),
  order,
  place: "column",
})

export const PHONE_COLUMNS: Record<PhoneList, PhoneColumn> = {
  pinned: restColumn("own"),
  queue: restColumn("queue"),
  running: restColumn("own"),
  // When the thread wakes: the user's snooze or the earliest armed timer, on the row's second line, so
  // the title has the row's whole width. A park with no clock behind it (a PR or CI wait) reads nothing,
  // and its second line already names what it waits on.
  snoozed: {
    at: (t, nowMs) => parsed(wakeAt(t, nowMs)),
    label: (atMs, nowMs) => wakeReading(iso(atMs), nowMs),
    order: "soonest",
    place: "line",
  },
  // How long ago the thread was marked done: the instant the Done band is sorted by.
  done: {
    at: (t) => doneAt(t),
    label: (atMs, nowMs) => ageSpan(iso(atMs), nowMs),
    order: "newest",
    place: "column",
  },
}

function reading(list: PhoneList, place: PhoneColumn["place"], t: ThreadView, nowMs: number, inMotion: boolean): string | null {
  const column = PHONE_COLUMNS[list]
  if (column.place !== place) return null
  const at = column.at(t, nowMs, inMotion)
  return at === undefined ? null : column.label(at, nowMs)
}

/** A row's right-hand reading in `list`, or null for none. */
export function phoneColumnReading(list: PhoneList, t: ThreadView, nowMs: number, inMotion: boolean): string | null {
  return reading(list, "column", t, nowMs, inMotion)
}

/** The reading a list puts on its rows' second line (Snoozed's wake), or null for none. */
export function phoneLineReading(list: PhoneList, t: ThreadView, nowMs: number, inMotion: boolean): string | null {
  return reading(list, "line", t, nowMs, inMotion)
}

/**
 * `rows` in `list`'s order. Only a `soonest` list is sorted here; every other list arrives in its band's
 * order (see ColumnOrder), and comes back as it came. Stable, so rows with no reading keep their order.
 */
export function phoneListOrder(list: PhoneList, rows: readonly ThreadView[], nowMs: number): ThreadView[] {
  const column = PHONE_COLUMNS[list]
  if (column.order !== "soonest") return [...rows]
  const keyed = rows.map((t, i) => ({ t, i, at: column.at(t, nowMs, false) }))
  keyed.sort((a, b) => {
    if (a.at === undefined || b.at === undefined) return a.at === b.at ? a.i - b.i : a.at === undefined ? 1 : -1
    return a.at - b.at || a.i - b.i
  })
  return keyed.map((k) => k.t)
}

/**
 * Is the row still going? A rest time dates a HANDOFF, so a row in motion has nothing to date: the rail's
 * own rule. "Still going" is the MARK's answer, not `isActivelyRunning`'s. The two part company on one
 * shape: a thread parked on a PR whose CI has already settled counts as live work to the server flag
 * behind `isActivelyRunning` (it earns the resting card), while nothing about it is actually moving, so it
 * reads […] here, and a row that reads at-rest has to carry the rest time that goes with it. A shell or PR
 * rest is in motion only when its worker called it `working` (groups.restIsWorking, 2026-10-05): the same
 * rest in the queue or the Snoozed tab is a handoff, and carries its rest time.
 */
export function rowInMotion(t: ThreadView): boolean {
  const kind = sessionIndicatorKind(t)
  const waitMoving = (kind === "background" || kind === "pr") && restIsWorking(t)
  return t.runtime === "running" || t.runtime === "spawning" || kind === "working" || waitMoving
}

/** Every phone list, cut from the rail's bands and put in its own order. */
export function phoneLists(sections: SectionedThreads, direction: QueueDirection, nowMs: number): Record<PhoneList, ThreadView[]> {
  const { pinned, queue, running } = phoneBands(sections, direction)
  return {
    pinned,
    queue,
    running,
    snoozed: phoneListOrder("snoozed", sections.snoozed, nowMs),
    done: sections.inactive,
  }
}

/** The order a list's column claims, for the test that holds every list to it. */
export function phoneColumnOrder(list: PhoneList): ColumnOrder {
  return PHONE_COLUMNS[list].order
}

/** The Working tab's three lists, each a segment of its switch (MobileBoard WorkingSwitch). */
export type WorkingView = "running" | "snoozed" | "done"
export const WORKING_VIEWS: readonly WorkingView[] = ["running", "snoozed", "done"]

/**
 * The segment the Working tab opens on when nothing remembers one: Running when anything runs, else
 * Snoozed when anything is parked, else Done, so a first visit never opens on an empty list while another
 * one has rows. Chosen when the tab is first shown with the board loaded, and remembered from then on
 * (lib/phoneTabMemory) for as long as it has rows (settledView).
 */
export function firstWorkingView(lists: Pick<Record<PhoneList, readonly ThreadView[]>, "running" | "snoozed">): WorkingView {
  if (lists.running.length > 0) return "running"
  if (lists.snoozed.length > 0) return "snoozed"
  return "done"
}

/**
 * The Queue tab's three lists, each a segment of its switch (MobileBoard ListSwitch), split by what a row
 * needs from you (2026-12-02, the owner's pick from four mockups):
 *
 * - `needs-you`: an ask, by the predicate the board's badges count (`needsAction`, which `boardAskThread`
 *   reads), so the Queue tab's badge and this segment's count are one number.
 * - `finished`: not an ask, and ended on a ```done fence ("**Fixed** — landed on main"): `sessionIndicatorKind`
 *   reads `done`, the rail's check. A report to acknowledge, and the segment "Mark all done" clears.
 * - `resting`: every other row in the Queue: a handoff to read, a bare rest.
 *
 * Each keeps the Queue's own order (fifo or lifo, prefs), so a segment is a filter, never a re-sort.
 */
export type QueueView = "needs-you" | "finished" | "resting"
export const QUEUE_VIEWS: readonly QueueView[] = ["needs-you", "finished", "resting"]

export function queueViewOf(t: ThreadView): QueueView {
  if (needsAction(t)) return "needs-you"
  return sessionIndicatorKind(t) === "done" ? "finished" : "resting"
}

/** The Queue's rows by segment, each in the Queue's order. */
export function splitQueue(queue: readonly ThreadView[]): Record<QueueView, ThreadView[]> {
  const split: Record<QueueView, ThreadView[]> = { "needs-you": [], finished: [], resting: [] }
  for (const t of queue) split[queueViewOf(t)].push(t)
  return split
}

/** The segment the Queue tab opens on when nothing remembers one: the first with rows, Needs you first. */
export function firstQueueView(split: Record<QueueView, readonly ThreadView[]>): QueueView {
  return QUEUE_VIEWS.find((view) => split[view].length > 0) ?? "needs-you"
}

/**
 * THE LIST A TAB'S SWITCH SHOWS: the one picked, unless it is empty while another has rows; then the first
 * with rows, in the switch's own order (Needs you · Finished · Resting, Running · Snoozed · Done).
 *
 * CHANGED 2026-12-03: a pick stuck even when its list was empty, so clearing Resting left the reader on an
 * empty Resting while a new ask sat in Needs you, and picking another project carried a list that project
 * had nothing in (Lubos: "it would've been way more beneficial to show needs input"). Two rules had been
 * running, a first visit picking the first list with rows and every later arrival keeping the pick, and the
 * reader could not tell which. Now one rule holds on every arrival and while the reader looks:
 *
 * - A list with rows is never left on its own: a new ask does not pull the reader off a Resting that still
 *   has rows. The Needs you count says it is there.
 * - An emptied list waits for its last row to fold away (`pickedShownEmpty`, MobileBoard's listShownEmpty),
 *   so a swipe or "Mark all done" finishes on screen before the switch moves.
 * - With every list empty the pick stays, and the tab draws its empty state.
 *
 * MobileBoard writes the result back as the pick, so the move is remembered like a tap and a row returning
 * to the old list does not pull the reader back.
 */
export function settledView<V extends string>(picked: V, views: readonly V[], count: (view: V) => number, pickedShownEmpty = true): V {
  if (count(picked) > 0 || !pickedShownEmpty) return picked
  return views.find((view) => count(view) > 0) ?? picked
}
