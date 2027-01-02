import type { BoardChildrenPage, BoardDelta, BoardDonePage, BoardSnapshot, DoneCursor, ThreadSearchResult, ThreadView } from "@frizz/shared"
import { compareDone, compareThreads, diffJson, doneBandThread, doneCursorOf, inFinishedFamily, isChildThread, listedChildThread, restingChild, threadNameHolds, windowableDone } from "@frizz/shared"

// THE BOARD A PAGE READS: every thread that can still move, and only the newest Done ones.
//
// The board shipped every thread its project ever finished until 2026-12-04: ~780 KB of JSON (150 KB
// brotli) at 472 threads, 14 MB at 5,000, on every page load and every resync, and a phone reloads far
// more often than a desktop does (iOS evicts a backgrounded tab). Nearly all of it was Done rows, which
// the phone shows only on a tab of their own and the desktop only in a band that opens collapsed.
//
// So `boardState` (and the SSE keyframe) carries the board less its Done threads past the newest
// DONE_WINDOW (`windowBoard`), says where it stopped (BoardSnapshot.olderDone), and the page reads the
// rest as its Done list is scrolled (`doneAfter`, the `boardDone` query), or by slug when something names
// one it lacks (`threadsBySlug`, the `boardThreads` query). The server's own board is untouched: the
// differ, the counts, `frizzctl threads` and every lookup here still read every thread, and the deltas a
// page receives are the whole board's. A page therefore never loses a thread it holds to a delta, and a
// Done thread it was not sent arrives the moment anything about it changes.
//
// WHY 50. The window must fill the first screen of every Done list without a read, with a screen to
// spare so the first scroll does not wait on one. The phone's Done tab draws 65px rows (a title and a
// second line; measured 2026-12-04 at 390×844) between its header and its bar: an 844pt iPhone shows 11,
// a 932pt Pro Max 12, so the window is four screens of them and the tab reads its next page while the
// reader is still two screens away (MobileBoard DoneMore). The desktop rail's Done band draws 27px rows
// (Sidebar.tsx DONE_ROW_ESTIMATE): ~25 fill the rail at 1440×900, ~45 a 1440px-tall window, and it opens
// collapsed, where it shows only its count (`doneCount`). The Console's Done band opens on 10 rows
// (BAND_PAGE). On a 300-Done board, the seeded one this was measured on, the board read went from 429 KB
// to 93 KB of JSON (15.3 KB to 4.8 KB brotli).
export const DONE_WINDOW = 50

// Every windowable thread of a board, newest first — the Done band's order, and the order pages are
// cut from. Kept per threads array: the server's board is rebuilt only when a thread changes, so a page's
// reads and its scrolls sort once per board state.
const ordered = new WeakMap<readonly ThreadView[], ThreadView[]>()
function doneOrder(threads: readonly ThreadView[]): ThreadView[] {
  let out = ordered.get(threads)
  if (!out) {
    const keyed = threads.filter(windowableDone).map((t) => ({ t, key: doneCursorOf(t) }))
    keyed.sort((a, b) => compareDone(a.key, b.key))
    ordered.set(threads, (out = keyed.map((k) => k.t)))
  }
  return out
}

// THE RESTING CHILDREN OF DONE THREADS ARE LEFT OUT TOO (2027-01-01). Marking a thread done leaves the
// children it started open, so a project that fans out gathers far more of them than rows: 40 finished threads
// with five each are 44 KB of a 55 KB board, gzipped. No list draws one (shared restingChild);
// only its parent's own page does, which reads them as it opens (`restingChildrenOf`, the `boardChildren` query).
// A delta names one that changed instead of sending it (`pageDelta`). One that starts running, or needs the
// human, stops being a resting child and is sent at once, with its parent, as it always was.

const byIds = new WeakMap<readonly ThreadView[], ReadonlyMap<string, ThreadView>>()
function byId(threads: readonly ThreadView[]): ReadonlyMap<string, ThreadView> {
  let out = byIds.get(threads)
  if (!out) byIds.set(threads, (out = new Map(threads.map((t) => [t.id, t]))))
  return out
}

/** Is `t` a child a page's board leaves out: resting, under a thread the Done list holds (or under another such child)? */
export function leftOutChild(t: ThreadView, threads: readonly ThreadView[]): boolean {
  return restingChild(t) && inFinishedFamily(t, (id) => byId(threads).get(id))
}

/** Write each parent's count of listed children on it (ThreadView.openChildren), which is how a page knows
 *  that its board left some out. Replaces a view rather than mutating it, and `settled` hands back the one
 *  last shipped when it says the same. */
export function countOpenChildren(threads: ThreadView[], settled: (t: ThreadView) => ThreadView): void {
  const counts = new Map<string, number>()
  for (const t of threads) if (isChildThread(t) && listedChildThread(t)) counts.set(t.parentSlug!, (counts.get(t.parentSlug!) ?? 0) + 1)
  if (counts.size === 0) return
  for (let i = 0; i < threads.length; i++) {
    const openChildren = counts.get(threads[i]!.id)
    if (openChildren) threads[i] = settled({ ...threads[i]!, openChildren })
  }
}

/** The resting children of the threads `parents` names: what a page's board may have left out of them. */
export function restingChildrenOf(board: BoardSnapshot, parents: readonly string[]): ThreadView[] {
  const named = new Set(parents)
  return board.threads.filter((t) => t.parentSlug !== undefined && named.has(t.parentSlug) && restingChild(t))
}

/** The left-out children whose name holds `query`, each with the threads it is a child of: at most `limit` of
 *  them after `before`, newest dispatch first, an order nothing a child does can move it in between two pages. */
export function restingChildrenNamed(board: BoardSnapshot, query: string, limit: number, before?: DoneCursor): BoardChildrenPage {
  const found = board.threads
    .filter((t) => threadNameHolds(t, query) && leftOutChild(t, board.threads))
    .map((t): DoneCursor => ({ at: Date.parse(t.spawnedAt ?? "") || 0, id: t.id }))
    .filter((key) => !before || compareDone(key, before) > 0)
    .sort(compareDone)
  const page = found.slice(0, limit)
  const threads = threadsBySlug(board, page.map((key) => key.id))
  return found.length > limit ? { threads, next: page.at(-1)! } : { threads }
}

/** A delta as a page is sent it: a left-out child that changed is named under its parent (`resting`) rather
 *  than sent. `threads` is the board the delta leads to. */
export function pageDelta(event: BoardDelta, threads: readonly ThreadView[]): BoardDelta {
  const resting = new Map<string, string[]>()
  const upserts = event.upserts.filter((t) => {
    if (!leftOutChild(t, threads)) return true
    const named = resting.get(t.parentSlug!)
    if (named) named.push(t.id)
    else resting.set(t.parentSlug!, [t.id])
    return false
  })
  return resting.size === 0 ? event : { ...event, upserts, resting: Object.fromEntries(resting) }
}

/** The board a page reads: `board` less its left-out children, and less its windowable threads past the newest `n` rows of the Done
 *  band, and never more than `most` of them, with `olderDone` saying where it stopped. The same board
 *  when nothing is left out. */
export function windowBoard(board: BoardSnapshot, n: number = DONE_WINDOW, most: number = n * 4): BoardSnapshot {
  const order = doneOrder(board.threads)
  // The window is `n` ROWS of the Done band: a finished child is windowable but drawn nowhere (shared
  // windowableDone), so it is kept where it falls and not counted, or a project with many children would
  // open on a Done list shorter than its first screen. Not without end, though: a board of 49 Done rows
  // and 500 finished children never reached its 50th row and went out whole (Pullfrog on #224). Past
  // `most` threads the window stops wherever it is, and the Done list reads the rest as it is scrolled.
  let cut = -1
  for (let i = 0, rows = 0; i < order.length; i++) {
    if ((doneBandThread(order[i]!) && ++rows === n) || i + 1 === most) {
      cut = i + 1
      break
    }
  }
  const children = new Set<string>()
  for (const t of board.threads) if (leftOutChild(t, board.threads)) children.add(t.id)
  const omit = new Set(children)
  if (cut >= 0) for (let i = cut; i < order.length; i++) omit.add(order[i]!.id)
  if (omit.size === 0) return board
  // A KEPT CHILD KEEPS ITS PARENT: an open child is drawn under the thread that started it, Done or not
  // (shared isChildThread), and a parent left out would leave it drawn nowhere. Up the chain, since a
  // parent kept this way may be a child itself.
  const threads = byId(board.threads)
  for (const t of board.threads) {
    if (omit.has(t.id)) continue
    let parent = t.parentSlug
    for (let hops = 0; parent && omit.has(parent) && hops < 32; hops++) {
      omit.delete(parent)
      children.delete(parent)
      parent = threads.get(parent)?.parentSlug
    }
  }
  if (omit.size === 0) return board
  const older = omit.size - children.size
  return {
    ...board,
    threads: board.threads.filter((t) => !omit.has(t.id)),
    ...(older > 0 ? { olderDone: { before: doneCursorOf(order[cut - 1]!), count: older } } : {}),
    ...(children.size > 0 ? { restingChildren: children.size } : {}),
  }
}

// The first position in `order` strictly after `before`. Binary search: the order is sorted by
// compareDone, and a cursor need not name a thread that is still there (it may have been reopened or
// deleted since the page read it).
function firstAfter(order: readonly ThreadView[], before: DoneCursor): number {
  let lo = 0
  let hi = order.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (compareDone(doneCursorOf(order[mid]!), before) <= 0) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** A page of the windowable threads strictly after `before` in the Done band's order (from the newest
 *  when absent), at most `limit` of them; `next` is where the following page starts. */
export function doneAfter(board: BoardSnapshot, before: DoneCursor | undefined, limit: number): BoardDonePage {
  const order = doneOrder(board.threads)
  const from = before ? firstAfter(order, before) : 0
  const threads = order.slice(from, from + limit)
  const more = from + limit < order.length
  return more && threads.length > 0 ? { threads, next: doneCursorOf(threads.at(-1)!) } : { threads }
}

/** The windowable threads whose title or slug contains `query` (case-insensitive, as the command
 *  palette matches), newest first, at most `limit`, strictly after `before` when given; `next` is where
 *  the following page of matches starts. The palette searches from its board's window edge: the matches
 *  newer than that are on the board already, and searching from the newest returned only those whenever
 *  a query had `limit` of them in the window (Pullfrog on #224). */
export function doneMatching(board: BoardSnapshot, query: string, limit: number, before?: DoneCursor): BoardDonePage {
  const order = doneOrder(board.threads)
  const threads: ThreadView[] = []
  for (let i = before ? firstAfter(order, before) : 0; i < order.length; i++) {
    const t = order[i]!
    if (!threadNameHolds(t, query)) continue
    if (threads.length === limit) return { threads, next: doneCursorOf(threads.at(-1)!) }
    threads.push(t)
  }
  return { threads }
}

/** The threads of `boards` whose name holds `query`, whatever band they are in, in the palette's order across
 *  all of them: `limit` of them after the first `offset`, and `next` where the following page starts. */
export function threadsNamed(boards: readonly { project: string; threads: readonly ThreadView[] }[], query: string, limit: number, offset = 0): ThreadSearchResult {
  const found = boards.flatMap(({ project, threads }) => threads.filter((t) => threadNameHolds(t, query)).map((thread) => ({ project, thread })))
  found.sort((a, b) => compareThreads(a.thread, b.thread) || a.project.localeCompare(b.project))
  const end = offset + limit
  return { threads: found.slice(offset, end), ...(end < found.length ? { next: end } : {}) }
}

/** The threads `slugs` names, each with the chain of threads it is a child of. Unknown slugs are left out. */
export function threadsBySlug(board: BoardSnapshot, slugs: readonly string[]): ThreadView[] {
  const threads = byId(board.threads)
  const out = new Map<string, ThreadView>()
  for (const slug of slugs) {
    let t = threads.get(slug)
    for (let hops = 0; t && !out.has(t.id) && hops < 32; hops++) {
      out.set(t.id, t)
      t = t.parentSlug ? threads.get(t.parentSlug) : undefined
    }
  }
  return [...out.values()]
}

/**
 * A delta as a patching socket sends it (app-socket.ts, `?patch=1`): each changed thread as the edits that
 * turn the view the page holds into the new one, when that is smaller, else whole. `heldView` is the
 * thread as the newest delta carried it, which is what a page holds of any thread it holds at all. A
 * thread whose held view is a windowable Done one goes whole: a page's board holds only the newest of them
 * (`windowBoard`), so the view a patch would edit may be one the page was never sent, and a patch it
 * cannot expand costs it a whole board read. So does a resting child's, which its board leaves out while the
 * parent is Done. Every other view is one the page holds: it was in the window
 * its board read, or a later delta carried it. Null when nothing is worth patching.
 */
export function patchedBoardDelta(event: BoardDelta, heldView: (id: string) => ThreadView | undefined): BoardDelta | null {
  const upserts: ThreadView[] = []
  const patches: { id: string; ops: unknown[][] }[] = []
  for (const thread of event.upserts) {
    const held = heldView(thread.id)
    const ops = held && !windowableDone(held) && !restingChild(held) ? diffJson(held, thread) : null
    if (!ops?.length || JSON.stringify(ops).length >= JSON.stringify(thread).length) upserts.push(thread)
    else patches.push({ id: thread.id, ops })
  }
  return patches.length ? { ...event, upserts, patches } : null
}
