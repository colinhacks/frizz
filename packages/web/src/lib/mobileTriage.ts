import { boardQueuedThread, type CompletionHold, type ThreadView } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { closeDrawersById, openThread, showToast, store } from "../store.ts"
import { appPushedCurrentEntry, boardThreadHref, openInPlace, queueDestination, spaNavigate } from "./router.ts"
import { standaloneThreadSlug } from "./standaloneThreadRoute.ts"
import { futureSnoozedUntil, shelfOnly, needsAction, orderQueue, partitionActive, nextAfterDone, sectionThreads, type QueueDirection, type SectionedThreads } from "../groups.ts"
import { prefs } from "./prefs.ts"
import { archivingAtNow, clearArchived, markArchived, optimisticallyArchived } from "./optimisticArchive.ts"
import { activitySnoozed } from "./snooze.ts"
import { completionArchivesImmediately } from "./threadLifecycle.ts"
import { settleCompletion } from "./completionPins.ts"

// THE PHONE'S TRIAGE LOOP: open the top row, read, answer or Done, repeat — without the board in
// between (the approved phone design, 2026-09-30). Done files the thread and opens the next one that
// needs you, in the order the phone's queue lists them; when nothing is left it goes back to the board.
// A snooze does the same, whichever control sent it. An Undo toast puts the thread back.
//
// One module, because several surfaces fire it: the thread's bottom bar (Done or Snooze), the thread's
// ⋯ sheet and the resting card. All must pick the same next thread and restore the same way, so none
// owns a copy.

/**
 * The phone board's Pinned shelf, Queue and Running tab, cut from the rail's own
 * bands (`sectionThreads`'s pinned shelf, then `partitionActive`'s Queue/Running split), so a row sits in
 * the same band on both shells. lib/phoneLists.ts adds Snoozed and Done, and the column each list reads.
 *
 * Pinned is the rail's Pinned shelf, in its order (oldest pin first). It was folded into the top of the
 * Queue until 2026-11-19 (maintainer), since the phone had no band for it and `sectionThreads` diverts a pinned thread out
 * of every other one. A tab of its own from then, it is a labeled shelf at the head of the Queue tab since
 * 2026-12-02, under its own head, which folds it.
 *
 * Queue is every other waiting row in the ONE time order the desktop cue uses (`orderQueue`), asks and
 * handoffs together, so "Oldest first" / "Newest first" is true of every row it lists. An ask is told
 * apart by its "?" mark, not by its place. (Asks led the Queue until
 * colinhacks/frizz#78: the desktop cue dropped its own attention band on 2026-07-21, and since the
 * Running tab split off on 2026-11-11 the phone's Queue holds the cue's rows.) Running is the rail's
 * Running band, newest entry first: a tab until 2026-11-29, the Working tab's first section until
 * 2026-12-02, and a tab again since.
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
 * The Queue tab's rows in order: the Pinned shelf, then the Queue. Built from the SAME bands MobileBoard
 * renders (`phoneBands`): Done advancing to a row the board would not have put next would make the loop
 * feel random. Skip the shelf copy of any thread with a regular Queue row.
 */
export function phoneQueue(threads: readonly ThreadView[], direction = prefs.queueOrder): ThreadView[] {
  const { pinned, queue } = phoneBands(sectionThreads(threads, direction), direction)
  return [...pinned.filter(shelfOnly), ...queue]
}

/**
 * The next thread that needs you after `fromSlug`, in the phone queue's order. WHICH row (the one below,
 * wrapping; the pin rule) is groups `nextAfterDone`, the pick the desktop pane's Done reads too. This says
 * which rows take a turn: only one holding a queue card (an ask, or a rested handoff waiting to be read),
 * and an ask alone while Settings › Queue › Show lists the asks alone, so the loop never opens a row the
 * Queue tab hid. Skip running rows and shelf-only reports. Apply the board's optimistic archive
 * overlay so the loop cannot bounce back onto a thread just filed.
 *
 * `wasListed` says the filed thread was a row of the Queue tab when the action began (`listedInPhoneQueue`,
 * read by the caller before its round trip). A thread opened from Snoozed or Running was not, and has no
 * place in the Queue to walk on from, so the loop starts at the top.
 */
export function nextThreadNeedingYou(
  threads: readonly ThreadView[],
  fromSlug: string,
  direction = prefs.queueOrder,
  archivingAt: Readonly<Record<string, number>> = archivingAtNow(),
  show = prefs.phoneQueueShow,
  wasListed = false,
): ThreadView | undefined {
  const from = threads.find((t) => t.id === fromSlug)
  const fromPinned = from !== undefined && shelfOnly(from)
  // The filed thread keeps its place in the list it is read from: it is spared its own optimistic Done, and
  // a Queue row the board has already moved out (a snooze the server confirmed before this ran) goes back
  // where the Queue's time key puts it.
  const overlaid = threads.map((t) => (t.id === fromSlug ? t : optimisticallyArchived(t, archivingAt[t.id])))
  const { pinned, queue } = phoneBands(sectionThreads(overlaid, direction), direction)
  const listed = [...pinned, ...queue].some((t) => t.id === fromSlug)
  const putBack = from !== undefined && !fromPinned && !listed && wasListed
  const rows = [...pinned.filter(shelfOnly), ...(putBack ? orderQueue([...queue, from], direction) : queue)]
  return nextAfterDone(rows, (t) => t.id === fromSlug, fromPinned, shelfOnly, (t) => boardQueuedThread(t) && (show === "all" || needsAction(t)))
}

/** Whether `slug` is a row of the phone's Queue tab (the Pinned shelf or the Queue) on the board right now. */
export function listedInPhoneQueue(slug: string): boolean {
  return phoneQueue((store.board?.threads ?? []) as ThreadView[]).some((t) => t.id === slug)
}

// Leave the thread just filed: open the next one that needs you, or close back to the board.
//
// THE NEXT THREAD TAKES THE FILED ONE'S HISTORY ENTRY. Back from any thread of the loop goes where Back
// from the first one would have, in one step, however many threads were filed on the way (the board's
// tab, for a loop started there), and never to a thread already done. Pushing the next thread instead
// stacked one entry per thread filed. Popping the filed entry and pushing the next one from the board's
// (until 2026-12-03) kept the count right but showed the wrong page under an iOS edge swipe: Safari
// pictures the page it would go back to as it looked when that entry was left, and the board's entry was
// left at the push, with the filed thread still on screen. And a loop begun on a thread opened by a link
// (a notification) had no board entry to pop to: each pop landed on that first thread, so Back from every
// later one reopened it, done.
//
// With no next thread, the filed thread closes THROUGH HISTORY when the app pushed its entry: popped,
// exactly as the header's ← does. Closing the drawer directly instead makes the router replace the
// thread's entry with the board, leaving two board entries, so the next Back does nothing visible. A cold
// deep link (nothing of ours to pop) closes directly.
//
// `wasListed` is `listedInPhoneQueue(slug)` read before the action's round trip (see nextThreadNeedingYou).
export function leaveFiledThread(slug: string, wasListed: boolean): void {
  const threads = (store.board?.threads ?? []) as ThreadView[]
  const next = nextThreadNeedingYou(threads, slug, undefined, undefined, undefined, wasListed)
  if (appPushedCurrentEntry() && !next) {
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
    openInPlace(next.id)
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
  const wasListed = listedInPhoneQueue(slug)
  const filed = () => {
    markArchived(slug)
    leaveFiledThread(slug, wasListed)
    // No "Unpin" here, unlike every other completion toast (lib/completionPins.ts): a toast holds one
    // action, and on the triage loop's Done that slot is Undo, the loop's only way back to a thread it
    // has already moved past. Nothing is lost: Done keeps the pin, and lifting it is the thread's ⋯ sheet's
    // Unpin (MobileThreadActionsSheet).
    // The words the board's swipe uses, and not the title: it ran the toast to two lines over the next thread.
    showToast("Marked as done", { action: { label: "Undo", run: () => void undoMarkDone(slug) } })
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

/** What a snooze is bound to, and the park it takes the thread out of (`undoSnoozeAction`). */
type SnoozedThread = Pick<ThreadView, "id" | "sessionId" | "snoozedUntil" | "snoozePrompt" | "bgSnoozed" | "runtime" | "wakesOnItsOwn">

/**
 * The triage loop's event-SNOOZE ("until new activity"), then on to the next thread, as Done does. Three
 * doors fire it: the bottom bar's Snooze (PhoneSnoozeButton), the Snooze in Done's "End this session?"
 * dialog, and the resting card's own where the bar carries none (AwaitingBackgroundCard AwaitingSnooze).
 * The ⋯ sheet's Snooze page sends its own (it has a sheet to close first) and leaves the same way, through
 * `leaveFiledThread` and `undoSnoozeAction`. EVERY SNOOZE ON THE PHONE'S THREAD PAGE MOVES ON: the sheet's
 * times and the card's left the reader on the thread they had just put away until 2026-12-21, though the
 * desktop's alarm-clock menu has always moved the pane.
 *
 * Resolves false where the server refused (the rest it was bound to ended between the render and the
 * tap: a turn started, or nothing can wake it any more); the thread stays open, and the toast says why.
 */
export async function snoozeUntilActivityAndAdvance(thread: SnoozedThread): Promise<boolean> {
  const slug = thread.id
  const wasListed = listedInPhoneQueue(slug)
  try {
    await rpc.snoozeAwaitingBackground({ slug, sessionId: thread.sessionId ?? "" })
  } catch (error) {
    showToast(`Couldn’t snooze: ${(error instanceof Error ? error.message : String(error)).slice(0, 80)}`)
    return false
  }
  leaveFiledThread(slug, wasListed)
  showToast("Snoozed until activity", { action: undoSnoozeAction(thread) })
  return true
}

/**
 * The Undo a snooze's toast carries once the loop has moved on, as Done's does: a snooze is one tap, and
 * Undo is then the only way back to a thread snoozed by mistake. It puts back the park `thread` was in
 * BEFORE the snooze (its own clock and prompt, or its event-snooze, when the snooze replaced one), else
 * wakes it, and reopens the thread.
 */
export function undoSnoozeAction(thread: SnoozedThread): { label: string; run: () => void } {
  const slug = thread.id
  const sessionId = thread.sessionId ?? ""
  const until = futureSnoozedUntil(thread) ?? null
  const prompt = until ? thread.snoozePrompt ?? null : null
  const byActivity = !until && activitySnoozed(thread)
  const undo = async () => {
    try {
      if (byActivity) await rpc.snoozeAwaitingBackground({ slug, sessionId })
      else await rpc.setThreadSnooze({ slug, sessionId, until, prompt })
      openThread(slug)
    } catch (error) {
      showToast(`Couldn’t undo: ${(error as Error).message.slice(0, 80)}`)
    }
  }
  return { label: "Undo", run: () => void undo() }
}
