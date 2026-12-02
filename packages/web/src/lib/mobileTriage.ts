import { boardQueuedThread, type CompletionHold, type ThreadView } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { closeDrawersById, openThread, showToast, store } from "../store.ts"
import { afterBack } from "./backDismiss.ts"
import { appPushedCurrentEntry, boardThreadHref, queueDestination, spaNavigate } from "./router.ts"
import { standaloneThreadSlug } from "./standaloneThreadRoute.ts"
import { displayTitle, needsAction, orderQueue, partitionActive, sectionThreads, type QueueDirection, type SectionedThreads } from "../groups.ts"
import { prefs } from "./prefs.ts"
import { archivingAtNow, clearArchived, markArchived, optimisticallyArchived } from "./optimisticArchive.ts"
import { completionArchivesImmediately } from "./threadLifecycle.ts"
import { settleCompletion } from "./completionPins.ts"

// THE PHONE'S TRIAGE LOOP: open the top row, read, answer or Done, repeat — without the board in
// between (the approved phone design, 2026-09-30). Done files the thread and opens the next one that
// needs you, in the order the phone's queue lists them; when nothing is left it goes back to the board.
// An Undo toast puts the thread back.
//
// One module, because two surfaces fire it: the thread's bottom bar (the Done button) and the thread's
// ⋯ sheet. Both must pick the same next thread and restore the same way, so neither owns a copy.

/**
 * The phone board's Pinned and Queue tabs and its Working tab's Running section, cut from the rail's own
 * bands (`sectionThreads`'s pinned shelf, then `partitionActive`'s Queue/Running split), so a row sits in
 * the same band on both shells. lib/phoneLists.ts adds Snoozed and Done, and the column each list reads.
 *
 * Pinned is the rail's Pinned shelf, in its order (oldest pin first). It was folded into the top of the
 * Queue until 2026-11-19 (maintainer: "pinned threads show up in the queue tab, which I hate. It should
 * be its own thing"), since the phone had no band for it and `sectionThreads` diverts a pinned thread out
 * of every other one.
 *
 * Queue is every other waiting row in the ONE time order the desktop cue uses (`orderQueue`), asks and
 * handoffs together, so "Oldest first" / "Newest first" is true of every row it lists. An ask is told
 * apart by its "?" mark, not by its place. (Asks led the Queue until
 * colinhacks/frizz#78: the desktop cue dropped its own attention band on 2026-07-21, and since the
 * Running tab split off on 2026-11-11 the phone's Queue holds the cue's rows.) Running is the rail's
 * Running band, newest entry first: a tab until 2026-11-29, the Working tab's first section since.
 *
 * ONE DEPARTURE FROM THE RAIL: every ask is in the Queue, whichever band the server's queue bit puts it
 * in. A phone shows one band at a time, and the Queue is where it looks for what needs an answer, so an
 * ask rowed under Running would sit where nobody looks for it.
 */
export function phoneBands(sections: SectionedThreads, direction: QueueDirection): { pinned: ThreadView[]; queue: ThreadView[]; running: ThreadView[] } {
  const { running, rested } = partitionActive(sections.active)
  const runningAsks = running.filter(needsAction)
  // `rested` arrives in `orderQueue` order already (sectionThreads → orderActive); only an ask lifted
  // out of Running needs sorting into it.
  if (runningAsks.length === 0) return { pinned: sections.pinned, queue: rested, running }
  return {
    pinned: sections.pinned,
    queue: orderQueue([...rested, ...runningAsks], direction),
    running: running.filter((t) => !needsAction(t)),
  }
}

/**
 * The triage loop's order: the Pinned tab, then the Queue tab, as the desktop pane steps through the
 * pinned band before the queue (ThreadPane usePaneQueue). Built from the SAME bands
 * MobileBoard renders (`phoneBands`): Done advancing to a row the board would not have put next would make
 * the loop feel random. Only a row holding a queue card takes a turn (`nextThreadNeedingYou`), and a
 * pinned thread queues only its asks (maintainer 2026-11-06), so the loop stops at a pinned thread's
 * question and passes over its plain report.
 */
export function phoneQueue(threads: readonly ThreadView[], direction = prefs.queueOrder): ThreadView[] {
  const { pinned, queue } = phoneBands(sectionThreads(threads, direction), direction)
  return [...pinned, ...queue]
}

// THE WALK STAYS IN THE QUEUE SEGMENT IT STARTED FROM (2026-12-02). The phone's Queue tab shows one of
// three lists at a time (Needs you, Finished, Resting: lib/phoneLists.ts QueueView), so a thread opened from
// Needs you walks on to the next ask, not to whatever handoff comes next in the whole Queue, and one opened
// from Finished walks the finished reports. MobileBoard names the segment as it opens a row from it
// (`walkWithin`), and the segment belongs to THAT thread: it carries on to each thread the walk opens
// (`carryWalk`), and a thread reached any other way (a row of another tab, a toast's Open, a link in a
// transcript, a status list) is not the thread it was set for, so its walk is the whole Queue as before.
// It was a bare filter until review (#176): the last segment tapped outlived the tap, and Done from a
// thread opened by a link walked the wrong list or ended early. When the segment has nothing left the walk
// ends on the board, where the segment says it is empty. Module state, not the store: it is the board's
// last word on where the reader came from, read once per Done, and a reload rightly forgets it.
let walk: { slug: string; filter: (t: ThreadView) => boolean } | null = null

/** Opening `slug` from a Queue segment: its walk stays in rows `filter` accepts. Null for a walk of the whole Queue. */
export function walkWithin(slug: string, filter: ((t: ThreadView) => boolean) | null): void {
  walk = filter ? { slug, filter } : null
}

/** The segment `slug`'s walk stays in, or null when it was not opened from one. */
export function walkFilterFor(slug: string): ((t: ThreadView) => boolean) | null {
  return walk?.slug === slug ? walk.filter : null
}

/** The walk moved from `from` to `to`: the segment goes with it. */
export function carryWalk(from: string, to: string): void {
  if (walk?.slug === from) walk = { slug: to, filter: walk.filter }
}

/**
 * The next thread that needs you after `fromSlug`: the first row of the phone queue holding a queue card
 * (an ask, or a rested handoff waiting to be read), other than the one being filed. A running row is in
 * the Working tab, so the loop never lands on one, and neither is a pinned thread's plain report a turn in
 * it: it waits on the row, on the phone as on the desktop. A thread the operator marked done a
 * moment ago whose archive the board has not echoed yet is folded through the same optimistic overlay
 * the board uses, so the loop cannot bounce back onto it.
 */
export function nextThreadNeedingYou(
  threads: readonly ThreadView[],
  fromSlug: string,
  direction = prefs.queueOrder,
  archivingAt: Readonly<Record<string, number>> = archivingAtNow(),
  within: ((t: ThreadView) => boolean) | null = walkFilterFor(fromSlug),
): ThreadView | undefined {
  const overlaid = threads.map((t) => optimisticallyArchived(t, archivingAt[t.id]))
  // Within a segment the walk is that segment's rows of the Queue tab: the Pinned tab is not one of them.
  const rows = within
    ? phoneBands(sectionThreads(overlaid, direction), direction).queue.filter(within)
    : phoneQueue(overlaid, direction)
  return rows.find((t) => t.id !== fromSlug && boardQueuedThread(t))
}

// Leave the thread just filed: open the next one that needs you, or close back to the board.
//
// THROUGH HISTORY, NOT AROUND IT. When the app pushed the filed thread's entry (the usual case: it was
// opened from the board), that entry is POPPED first — exactly what the header's ← does — and the next
// thread then opens from the board's entry. Closing the drawer directly instead makes the router REPLACE
// the thread's entry with the board, leaving two board entries, so the next Back does nothing visible;
// and opening the next thread on top of the filed one would make Back return to a thread already done.
// Either way the history reads board → next, and Back from the next thread lands on the board. A cold
// deep link (nothing of ours to pop) keeps the direct path.
export function leaveFiledThread(slug: string): void {
  const threads = (store.board?.threads ?? []) as ThreadView[]
  const next = nextThreadNeedingYou(threads, slug)
  if (next) carryWalk(slug, next.id)
  if (appPushedCurrentEntry()) {
    if (next) afterBack(() => setTimeout(() => openThread(next.id), 0))
    history.back()
    return
  }
  // THE THREAD'S OWN PAGE (a cold link to it) has no drawer to close and none to open the next one in, so
  // the page itself moves: to the next thread over the board, or to the board. A thread filed in a drawer
  // OVER that page is not the page's, and takes the drawer's path below.
  if (standaloneThreadSlug() === slug) {
    spaNavigate(next ? boardThreadHref(next.id) : queueDestination("/"), { replace: true })
    return
  }
  if (next) {
    openThread(next.id)
    return
  }
  const open = store.drawers.filter((drawer) => !drawer.closing).map((drawer) => drawer.id)
  if (open.length) closeDrawersById(open)
}

// A completion still on the wire, per thread. Undo waits on it: an un-archive that reached the server
// ahead of the archive it undoes would be overwritten by it, and the thread would stay done.
const inFlight = new Map<string, Promise<unknown>>()

export type MarkDoneOutcome =
  | { kind: "done" }
  // The server wants the operator's confirmation (a turn or background work is still going, or the
  // worker was cut off). Only returned when the caller is still on the thread to ask: the optimistic
  // path has already left it, and hands the decision back with a toast instead, as the board's swipe does.
  | { kind: "needs-confirmation"; hold?: CompletionHold }
  | { kind: "declined" }
  | { kind: "failed" }

/**
 * Mark `thread` done through the session-first completion (`rpc.completeThread` — never the legacy
 * `markComplete`, see MobileBoard's swipe), then advance.
 *
 * OPTIMISTIC exactly when the desktop header's check is: when `completionArchivesImmediately` predicts no
 * dialog, or the operator has already answered it (`terminateLive`). Then the row drops into Done, the
 * next thread opens and the Undo toast shows at once, ahead of the round trip; a server that declines
 * after all puts the row back and says so. Otherwise it waits, and a `needs-confirmation` reply goes
 * back to the caller, which is still on the thread and can ask.
 */
export async function markDoneAndAdvance(thread: ThreadView, opts: { terminateLive?: boolean } = {}): Promise<MarkDoneOutcome> {
  const slug = thread.id
  const terminateLive = opts.terminateLive === true
  const optimistic = terminateLive || completionArchivesImmediately(thread)
  const title = displayTitle(thread)
  const filed = () => {
    markArchived(slug)
    leaveFiledThread(slug)
    // No "Unpin" here, unlike every other completion toast (lib/completionPins.ts): a toast holds one
    // action, and on the triage loop's Done that slot is Undo, the loop's only way back to a thread it
    // has already moved past. Nothing is lost: Done keeps the pin, and lifting it is the thread's ⋯ sheet's
    // Unpin (MobileThreadActionsSheet).
    showToast(`“${title}” marked done`, { action: { label: "Undo", run: () => void undoMarkDone(slug) } })
  }
  if (optimistic) filed()
  const request = rpc.completeThread({ slug, sessionId: thread.sessionId ?? "", terminateLive })
  inFlight.set(slug, request)
  try {
    const result = await request
    if (result.needsConfirmation) {
      clearArchived(slug)
      if (!optimistic) return { kind: "needs-confirmation", hold: result.hold }
      // Already moved on from the thread: the swipe's hand-back, with a way back to it.
      showToast(result.hold?.cutOff
        ? "Cut off mid-turn — open the thread to retry it, or to mark it done anyway"
        : "Still running — open the thread to finish it", { link: { label: "Open", slug } })
      return { kind: "declined" }
    }
    if (!optimistic) filed()
    return { kind: "done" }
  } catch (error) {
    clearArchived(slug)
    const message = `Couldn’t finish: ${(error as Error).message.slice(0, 80)}`
    showToast(message, optimistic ? { link: { label: "Open", slug } } : undefined)
    return { kind: "failed" }
  } finally {
    if (inFlight.get(slug) === request) inFlight.delete(slug)
  }
}

/**
 * Mark `thread` done from a LIST, where nothing can ask the operator a question: the phone board's swipe
 * and the command palette. The session-first completion, as the header's check (never the legacy
 * `markComplete`, which 500s on a session thread with no `.frizz/<slug>.md` and stops no worker: the
 * palette's "complete" called it until 2026-12-01 and swallowed the error, so it did nothing at all).
 *
 * A turn still running, or one cut off, is a decision with a dialog behind it, which a list cannot hold:
 * the row goes back and a toast hands the decision to the thread.
 */
export async function markDoneFromList(thread: ThreadView): Promise<boolean> {
  markArchived(thread.id) // the same optimism the desktop's check runs on, so the row leaves the Queue at once
  try {
    const result = await rpc.completeThread({ slug: thread.id, sessionId: thread.sessionId ?? "", terminateLive: false })
    if (result.needsConfirmation) {
      clearArchived(thread.id)
      showToast(result.hold?.cutOff
        ? "Cut off mid-turn — open the thread to retry it, or to mark it done anyway"
        : "Still running — open the thread to finish it", { link: { label: "Open", slug: thread.id } })
      return false
    }
    settleCompletion("Marked as done", thread) // keeps a pin, with "Unpin" on offer (lib/completionPins.ts)
    return true
  } catch (error) {
    clearArchived(thread.id)
    showToast(error instanceof Error ? error.message.slice(0, 100) : "Could not mark as done")
    return false
  }
}

// How many requests "Mark all done" and its Undo keep on the wire at once: a Finished list of 60 is 60
// requests either way, and the server answers each with a board write.
const MARK_ALL_CONCURRENCY = 6

/**
 * Run `run` over every item, at most `limit` at a time, in order; resolves when all have settled. `run`
 * handles its own failure: one that throws stops nothing but its own item.
 */
export async function eachAtMost<T>(items: readonly T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const worker = async () => {
    while (next < items.length) await run(items[next++]!).catch(() => undefined)
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

/**
 * "MARK ALL DONE" ON THE QUEUE'S FINISHED SEGMENT (MobileBoard): every row, through the same completion a
 * row's swipe sends (`completeThread`, never the legacy `markComplete`). Every row leaves at once (the
 * optimistic overlay the swipe uses), so the list folds as one, and a toast carries Undo, the guard on a
 * bulk act: the toast system already holds an action, so a confirm sheet would be a second tap on every
 * sweep to protect the rare mis-tap that Undo covers. Undo puts every thread that was marked done back to
 * open (`setThreadState`, the one Undo the triage loop's Done uses), and opens none of them: they return to
 * the list they left. A row the server will not finish without a decision (a turn still going, a cut-off
 * worker) comes back on its own, and the toast says how many.
 *
 * Resolves the number of threads marked done.
 */
export async function markAllDoneFromList(threads: readonly ThreadView[]): Promise<number> {
  if (threads.length === 0) return 0
  for (const t of threads) markArchived(t.id)
  const done: string[] = []
  let held = 0
  let failed = 0
  await eachAtMost(threads, MARK_ALL_CONCURRENCY, async (thread) => {
    const request = rpc.completeThread({ slug: thread.id, sessionId: thread.sessionId ?? "", terminateLive: false })
    inFlight.set(thread.id, request)
    try {
      const result = await request
      if (result.needsConfirmation) {
        clearArchived(thread.id)
        held++
      } else done.push(thread.id)
    } catch {
      clearArchived(thread.id)
      failed++
    } finally {
      if (inFlight.get(thread.id) === request) inFlight.delete(thread.id)
    }
  })
  const text = markAllDoneText(done.length, held, failed)
  showToast(text, done.length ? { action: { label: "Undo", run: () => void undoMarkAllDone(done) } } : undefined)
  return done.length
}

/**
 * The toast after "Mark all done". A held row is a turn still going or a cut-off worker (needsConfirmation),
 * which the row's own swipe explains the same way: not an error, so "Couldn’t" is kept for a request that
 * failed.
 */
export function markAllDoneText(done: number, held: number, failed: number): string {
  if (done === 0) return failed ? "Couldn’t mark any done" : "Still running — open each thread to finish it"
  const left = held + failed
  return `Marked ${done} ${done === 1 ? "thread" : "threads"} done${left ? ` · ${left} still open` : ""}`
}

// Capped like the sweep it undoes (eachAtMost): each reopen is a board write too.
async function undoMarkAllDone(slugs: readonly string[]): Promise<void> {
  let failed = 0
  await eachAtMost(slugs, MARK_ALL_CONCURRENCY, async (slug) => {
    try {
      await rpc.setThreadState({ slug, state: "open" })
      clearArchived(slug)
    } catch {
      failed++
    }
  })
  if (failed) showToast(`Couldn’t undo ${failed} of ${slugs.length}`)
}

/**
 * Put a thread marked done back where it was, and reopen it.
 *
 * Frizz has no Reopen verb in its UI — sending a thread a message is what reopens it — but the server has
 * the explicit lifecycle write that verb would use (`setThreadState`, the only writer of `state`), and
 * that is all this does: `state` goes back to `open`. What completion also did stays done. A worker that
 * was resting live was stopped, and the next message resumes the conversation from disk in a new one,
 * exactly as it does for any thread whose worker exited; a snooze it carried was cleared and is not
 * re-armed. Unread is left cleared — the operator has just read it.
 */
export async function undoMarkDone(slug: string): Promise<void> {
  // An Undo can beat the completion it undoes to the server. Let that land first; its failure has
  // already been reported and left the thread open, which is all an Undo would do.
  await inFlight.get(slug)?.catch(() => undefined)
  try {
    await rpc.setThreadState({ slug, state: "open" })
    clearArchived(slug)
    openThread(slug)
  } catch (error) {
    showToast(`Couldn’t undo: ${(error as Error).message.slice(0, 80)}`)
  }
}

/**
 * The triage loop's SNOOZE: the resting card's event-snooze ("until new activity"), then on to the next
 * thread, as Done does. Two doors fire it, the bottom bar's Snooze (PhoneSnoozeButton) and the Snooze in
 * Done's "End this session?" dialog, so it lives here beside Done rather than in each.
 *
 * Its toast carries Undo, as Done's does: the Snooze sits right beside Done in the bar, and once the loop
 * has moved on, Undo is the only way back to a thread snoozed by a mis-tap. Undo is Wake now
 * (setThreadSnooze with no time, which clears the event-snooze too), then the thread again.
 *
 * Resolves false where the server refused (the rest it was bound to ended between the render and the
 * tap: a turn started, or nothing can wake it any more); the thread stays open, and the toast says why.
 */
export async function snoozeUntilActivityAndAdvance(thread: ThreadView): Promise<boolean> {
  const slug = thread.id
  const sessionId = thread.sessionId ?? ""
  try {
    await rpc.snoozeAwaitingBackground({ slug, sessionId })
  } catch (error) {
    showToast(`Couldn’t snooze: ${(error instanceof Error ? error.message : String(error)).slice(0, 80)}`)
    return false
  }
  leaveFiledThread(slug)
  showToast("Snoozed until activity", { action: { label: "Undo", run: () => void undoSnooze(slug, sessionId) } })
  return true
}

async function undoSnooze(slug: string, sessionId: string): Promise<void> {
  try {
    await rpc.setThreadSnooze({ slug, sessionId, until: null, prompt: null })
    openThread(slug)
  } catch (error) {
    showToast(`Couldn’t undo: ${(error as Error).message.slice(0, 80)}`)
  }
}
