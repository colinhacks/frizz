import type { BoardDelta, BoardDonePage, BoardSnapshot, DoneCursor, ThreadSearchResult, ThreadView } from "@frizz/shared"
import { compareDone, compareThreads, diffJson, doneBandThread, doneCursorOf, threadNameHolds, windowableDone } from "@frizz/shared"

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

/** The board a page reads: `board` less its windowable threads past the newest `n` rows of the Done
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
  if (cut < 0 || cut >= order.length) return board
  const omit = new Set<string>()
  for (let i = cut; i < order.length; i++) omit.add(order[i]!.id)
  // A KEPT CHILD KEEPS ITS PARENT: an open child is drawn under the thread that started it, Done or not
  // (shared isChildThread), and a parent left out would leave it drawn nowhere. Up the chain, since a
  // parent kept this way may be a child itself.
  const byId = new Map(board.threads.map((t) => [t.id, t]))
  for (const t of board.threads) {
    if (omit.has(t.id)) continue
    let parent = t.parentSlug
    for (let hops = 0; parent && omit.has(parent) && hops < 32; hops++) {
      omit.delete(parent)
      parent = byId.get(parent)?.parentSlug
    }
  }
  if (omit.size === 0) return board
  return {
    ...board,
    threads: board.threads.filter((t) => !omit.has(t.id)),
    olderDone: { before: doneCursorOf(order[cut - 1]!), count: omit.size },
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
  const byId = new Map(board.threads.map((t) => [t.id, t]))
  const out = new Map<string, ThreadView>()
  for (const slug of slugs) {
    let t = byId.get(slug)
    for (let hops = 0; t && !out.has(t.id) && hops < 32; hops++) {
      out.set(t.id, t)
      t = t.parentSlug ? byId.get(t.parentSlug) : undefined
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
 * cannot expand costs it a whole board read. Every other view is one the page holds: it was in the window
 * its board read, or a later delta carried it. Null when nothing is worth patching.
 */
export function patchedBoardDelta(event: BoardDelta, heldView: (id: string) => ThreadView | undefined): BoardDelta | null {
  const upserts: ThreadView[] = []
  const patches: { id: string; ops: unknown[][] }[] = []
  for (const thread of event.upserts) {
    const held = heldView(thread.id)
    const ops = held && !windowableDone(held) ? diffJson(held, thread) : null
    if (!ops?.length || JSON.stringify(ops).length >= JSON.stringify(thread).length) upserts.push(thread)
    else patches.push({ id: thread.id, ops })
  }
  return patches.length ? { ...event, upserts, patches } : null
}
