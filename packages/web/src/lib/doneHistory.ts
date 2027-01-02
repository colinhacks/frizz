import { useEffect, useMemo } from "react"
import { proxy, subscribe, useSnapshot } from "valtio"
import type { BoardChildrenInput, BoardChildrenPage, BoardDelta, BoardDoneInput, BoardDonePage, BoardSnapshot, BoardThreadsInput, BoardThreadsResult, DoneCursor, ThreadView } from "@frizz/shared"
import { compareDone, doneBandThread, doneCursorOf, inFinishedFamily, isChildThread, listedChildThread } from "@frizz/shared"
import { childThreadsOf, missingChildThreads } from "./childThreads.ts"
import { createListeners, type Listeners } from "./listeners.ts"
import { boardIsSaved } from "./savedBoards.ts"
import { splitThreadKey } from "./threadKey.ts"

// THE DONE THREADS A BOARD DID NOT SEND, read as they are needed.
//
// A page's board holds every thread that can still move and only the newest Done ones (server
// board-window.ts, since 2026-12-04): at 472 threads the whole board was ~780 KB, nearly all of it Done
// rows a phone may never scroll to. So the store's board is no longer every thread the project has, and
// everything that assumed it was asks here instead:
//
//   · THE DONE LIST (the rail's band, the phone's tab, the Console's band) draws the Done rows down to
//     the oldest one it is sure of (`useDoneList`), and reads the next page when it is scrolled near
//     there (`loadMoreDone`). Rows past that point are drawn only once the pages reach them, so the list
//     is always the true order's first rows and never a row out of place.
//   · THE DONE COUNT is the server's (`doneCount`, counted on its whole board), moved by this page's own
//     optimistic overlays as the rows are (`useDoneTotal`).
//   · A THREAD NAMED BY ITS SLUG that the board was not sent — a `/thread/<slug>` link, a route, a
//     search hit — is read by slug (`requestThread`), and a surface showing it waits for that answer
//     (`threadLookupState`) before it calls the thread missing.
//   · A DONE THREAD'S RESTING CHILDREN are on no list but that thread's own page (shared restingChild), so
//     the board leaves them out and the page reads them as it shows their parent (`useRestingChildren`).
//     The parent says how many it has (ThreadView.openChildren), so their count and their places are drawn
//     before they land. A parent that is reopened has them on every list again, so they are read at once
//     (`readFamiliesOf`).
//     Their deltas name them instead of sending them, and the ones read are read again (`readResting`).
//
// What is read lands on the store's board like any other thread, so every lookup by slug finds it, and
// the board's deltas keep it current: they are the whole board's, Done threads included.
//
// A SCOPE is one project's board: "" on a project's page, the project's slug on the Console, which
// merges every project's board under keys (lib/threadKey.ts). Each says where its window stopped, and
// the transport that reads it registers how to ask its server and how to put what comes back on the
// board (`setDoneSource`).

/** How many older Done threads one read asks for: two phone screens and more, one desktop band's worth. */
export const DONE_PAGE = 100

export interface DoneSource {
  boardDone(input: BoardDoneInput): Promise<BoardDonePage>
  boardThreads(input: BoardThreadsInput): Promise<BoardThreadsResult>
  boardChildren(input: BoardChildrenInput): Promise<BoardChildrenPage>
  /** Put these threads, as the server names them, on the board, skipping any it already holds. */
  hold(threads: ThreadView[]): void
  /** The same, over the views the board holds. */
  put(threads: ThreadView[]): void
  /** The board's threads, as it names them. */
  threads(): readonly ThreadView[]
  /** The id the board holds a thread of this scope under (its key on the Console). */
  key(slug: string): string
}

interface Scope {
  /** Every Done thread up to this one is on the board; the next page starts after it. Null: none left out. */
  before: DoneCursor | null
  /** `before` as the board names it (keyed on the Console), which the board's rows are compared with. */
  boundary: DoneCursor | null
  /** The Done band's true size, the server's count; undefined from a server too old to send it. */
  doneCount: number | undefined
  /** Did this board leave anything out? Only then can a thread it lacks still be the server's. */
  windowed: boolean
  /** Did this board leave out the resting children of a Done thread, or a delta name one instead of sending it? */
  childless: boolean
  loading: boolean
  failed: boolean
  generation: number
}

export const doneHistory = proxy({
  scopes: {} as Record<string, Scope>,
  /** A thread asked for by slug: being read, or the server said it has none. Keyed by the board's id. */
  lookups: {} as Record<string, "pending" | "missing">,
})

const sources = new Map<string, DoneSource>()
// The lookups on their way, so a second asker waits on the same read — only one made of the board read
// the scope holds now: a read of an older one is discarded when it lands (Pullfrog on #224).
const inFlight = new Map<string, { generation: number; read: Promise<void> }>()
// WHICH NEWS OF A THREAD IS THE NEWER, a read's answer or a delta: the last delta about each thread since the
// scope's board was read, on a clock every delta moves. An answer may be from before any delta that came while
// it was out, so what such a delta sent or removed stands, and the parent of a child it only named
// (BoardDelta.resting) is read again. Against a delta older than the read, the answer is the newer.
//
// Only the clock tells the two apart. Without it every read of a child ever named asked again, a read per
// parent for each letter typed in the command palette; and comparing the board before and after took another
// read's answer for a delta's, and dropped the newer of two that were out together.
const lastDelta = new Map<string, Map<string, { at: number; named?: string }>>()
let clock = 0
let generation = 0

export function setDoneSource(scope: string, source: DoneSource): void {
  sources.set(scope, source)
}

/** The scope a board id belongs to: the page's own board, or on the Console the project its key names. */
function scopeOf(id: string): string {
  if (doneHistory.scopes[""]) return ""
  return splitThreadKey(id)?.project ?? ""
}

/**
 * A board was read: its window replaces whatever this scope had paged in. `saved` is a board this phone kept
 * (lib/savedBoards.ts), which lacks every thread started since, so what it does not hold is asked for too.
 */
export function noteBoardKeyframe(scope: string, board: BoardSnapshot, saved = false): void {
  const key = sources.get(scope)?.key ?? ((slug: string) => slug)
  const before = board.olderDone?.before ?? null
  doneHistory.scopes[scope] = {
    before,
    boundary: before ? { at: before.at, id: key(before.id) } : null,
    doneCount: board.doneCount,
    windowed: saved || board.olderDone !== undefined || board.restingChildren !== undefined,
    childless: board.restingChildren !== undefined,
    loading: false,
    failed: false,
    generation: ++generation,
  }
  lastDelta.set(scope, new Map())
  childReads.delete(scope)
  for (const id of Object.keys(doneHistory.lookups)) if (scopeOf(id) === scope) delete doneHistory.lookups[id]
  endRetryWaits(scope)
}

/** A delta applied to the scope's board, its threads as the server names them. */
export function noteBoardDelta(scope: string, delta: Pick<BoardDelta, "upserts" | "removed" | "meta">): void {
  const s = doneHistory.scopes[scope]
  if (!s) return
  const key = sources.get(scope)?.key ?? ((slug: string) => slug)
  const last = lastDelta.get(scope)
  const at = ++clock
  for (const t of delta.upserts) last?.set(key(t.id), { at })
  for (const slug of delta.removed) last?.set(key(slug), { at })
  if (delta.meta && "doneCount" in delta.meta) s.doneCount = delta.meta.doneCount
}

/**
 * Threads that just landed on the scope's board. An open child is drawn under its parent, and a parent
 * that is an older Done thread may be one the board read left out: the window keeps a parent only for the
 * children open when the board was read (server board-window.ts), and a child reopened or caught up since
 * arrives alone. Drawn under a parent the board lacks, it would be drawn nowhere, so the parent is read by
 * its slug. `holds` asks the scope's board, by the board's ids.
 *
 * And the other way down: the board may lack the children resting under a finished thread, and holds every
 * other one, so a thread reopened is missing them until they are read (shared inFinishedFamily).
 */
export function readFamiliesOf(scope: string, threads: readonly ThreadView[], holds: (id: string) => boolean): void {
  const source = sources.get(scope)
  if (!source || !doneHistory.scopes[scope]?.windowed) return
  for (const t of threads) {
    if (!t.parentSlug || !isChildThread(t) || !listedChildThread(t)) continue
    const key = source.key(t.parentSlug)
    if (!holds(key)) void requestThread(key)
  }
  // The parents among them, as the board names them.
  const parents = threads.flatMap((t) => (t.openChildren ? [source.key(t.id)] : []))
  if (parents.length === 0) return
  const board = source.threads()
  const byId = new Map(board.map((t) => [t.id, t]))
  const readMissing = (id: string, hops = 0): void => {
    const t = byId.get(id)
    if (!t?.openChildren || hops === 32 || inFinishedFamily(t, (parent) => byId.get(parent))) return
    if (missingChildThreads(board, t)) requestRestingChildren(id)
    for (const child of childThreadsOf(board, id)) readMissing(child.id, hops + 1)
  }
  for (const id of parents) readMissing(id)
}

/** Forget a scope (its project left the Console), or every scope (the page left its project). */
export function forgetDoneHistory(scope?: string): void {
  if (scope === undefined) {
    doneHistory.scopes = {}
    doneHistory.lookups = {}
    lastDelta.clear()
    childReads.clear()
    for (const waiting of [...retryWaits.keys()]) endRetryWaits(waiting)
    return
  }
  delete doneHistory.scopes[scope]
  lastDelta.delete(scope)
  childReads.delete(scope)
  for (const id of Object.keys(doneHistory.lookups)) if (scopeOf(id) === scope) delete doneHistory.lookups[id]
  endRetryWaits(scope)
}

/** What a read sent at `asked` may put on the board: its answer, less what a delta has sent or removed since. A
 *  child one has only named goes on where the board lacks it: the one it holds may be from a read sent later. */
function newerThanDeltas(scope: string, source: DoneSource, threads: ThreadView[], asked: number): ThreadView[] {
  const last = lastDelta.get(scope)
  const held = new Set(source.threads().map((t) => t.id))
  const stale = new Set<string>()
  const kept = threads.filter((t) => {
    const key = source.key(t.id)
    const delta = last?.get(key)
    if (!delta || delta.at <= asked) return true
    if (delta.named !== undefined) stale.add(delta.named)
    return delta.named !== undefined && !held.has(key)
  })
  for (const parent of stale) void readChildren(scope, parent)
  return kept
}

/** Put a read's threads on the scope's board, where it lacks them. `asked` is `clock` as the read was sent. */
function hold(scope: string, threads: ThreadView[], asked: number): void {
  const source = sources.get(scope)
  if (!source || threads.length === 0) return
  const kept = newerThanDeltas(scope, source, threads, asked)
  source.hold(kept)
  readFamiliesOf(scope, kept, holdsOn(source))
}

// ── a Done thread's resting children ───────────────────────────────────────────────────────────────

// The parents whose children this scope's board read has asked for, by the board's id. `again`: a delta named
// one of them while the read was out, so what it brings is already old.
const childReads = new Map<string, Map<string, { reading: boolean; again: boolean }>>()

/**
 * Is a read of resting children still out? The board may then hold one as it was before the delta that named it, at
 * a seq that says it is current, so a board kept now would never be told of it again (lib/savedBoards.ts).
 */
export function readingChildren(scope: string): boolean {
  return [...(childReads.get(scope)?.values() ?? [])].some((read) => read.reading)
}

/** What a board kept now says of the children it lacks, a delta's included. Only whether it is there is ever read. */
export function childrenLeftOut(scope: string): Pick<BoardSnapshot, "restingChildren"> {
  return doneHistory.scopes[scope]?.childless ? { restingChildren: 1 } : {}
}

/** Read a thread's resting children onto the board, once per board read, and have them kept current. */
export function requestRestingChildren(id: string): void {
  const scope = scopeOf(id)
  if (!childReads.get(scope)?.has(id)) void readChildren(scope, id)
}

/** The resting children of the thread a surface shows, asked for while the board lacks some: `missing` is how
 *  many (hooks.ts useMissingChildThreads). */
export function useRestingChildren(id: string, missing: number): void {
  const { scopes } = useSnapshot(doneHistory)
  const generation = scopes[scopeOf(id)]?.generation
  const lacking = missing > 0
  useEffect(() => {
    if (lacking) requestRestingChildren(id)
  }, [id, lacking, generation])
}

/** The children a delta named (BoardDelta.resting): read again where the board holds one, or was asked for
 *  its parent's. The rest stay on the server, and the board is known to lack them. */
export function readResting(scope: string, resting: BoardDelta["resting"]): void {
  const s = doneHistory.scopes[scope]
  const source = sources.get(scope)
  if (!resting || !s || !source) return
  s.windowed = true
  s.childless = true
  const last = lastDelta.get(scope)
  const held = new Set(source.threads().map((t) => t.id))
  for (const [slug, ids] of Object.entries(resting)) {
    const parent = source.key(slug)
    const keys = ids.map(source.key)
    for (const key of keys) last?.set(key, { at: clock, named: parent })
    if (childReads.get(scope)?.has(parent) || keys.some((key) => held.has(key))) void readChildren(scope, parent)
  }
}

async function readChildren(scope: string, parent: string): Promise<void> {
  const gen = doneHistory.scopes[scope]?.generation
  const source = sources.get(scope)
  if (gen === undefined || !source) return
  let reads = childReads.get(scope)
  if (!reads) childReads.set(scope, (reads = new Map()))
  let read = reads.get(parent)
  if (!read) reads.set(parent, (read = { reading: false, again: false }))
  if (read.reading) {
    read.again = true
    return
  }
  read.reading = true
  const slug = scope === "" ? parent : (splitThreadKey(parent)?.slug ?? parent)
  for (let wait = LOOKUP_RETRY_MS; ; ) {
    read.again = false
    const asked = clock
    let threads: ThreadView[] | undefined
    try {
      ;({ threads } = await source.boardChildren({ parents: [slug] }))
    } catch {
      if (doneHistory.scopes[scope]?.generation === gen) await retryWait(scope, wait)
      wait = Math.min(wait * 2, LOOKUP_RETRY_MAX_MS)
    }
    // A newer board read outdates this one, and whoever shows the parent asks it again.
    if (doneHistory.scopes[scope]?.generation !== gen) return
    if (!threads) continue
    const fresh = newerThanDeltas(scope, source, threads, asked)
    source.put(fresh)
    // Their parent, which the page may never have had (an older page of Done brought the child, since
    // reopened), and the children these have in turn.
    readFamiliesOf(scope, fresh, holdsOn(source))
    if (!read.again) break
  }
  read.reading = false
}

const holdsOn = (source: DoneSource) => (id: string): boolean => source.threads().some((t) => t.id === id)

// ── the Done list ──────────────────────────────────────────────────────────────────────────────────

type Scopes = Readonly<Record<string, Readonly<Scope>>>

/** The newest point any scope's window stopped at: below it the board's Done rows are not all there. */
function boundaryOf(scopes: Scopes): DoneCursor | null {
  let out: DoneCursor | null = null
  for (const s of Object.values(scopes)) if (s.boundary && (!out || compareDone(s.boundary, out) < 0)) out = s.boundary
  return out
}

/** `rows`, the Done band in its order (groups.ts orderDone), down to `boundary`. */
export function doneRowsShown(rows: readonly ThreadView[], boundary: DoneCursor | null): readonly ThreadView[] {
  if (!boundary) return rows
  let end = rows.length
  while (end > 0 && compareDone(doneCursorOf(rows[end - 1]!), boundary) > 0) end--
  return end === rows.length ? rows : rows.slice(0, end)
}

export interface DoneList {
  /** The Done rows to draw: the band down to the oldest row every older one is known behind. */
  rows: readonly ThreadView[]
  /** Older Done threads are still on the server. */
  more: boolean
  loading: boolean
  failed: boolean
}

/**
 * Whether a Done list has rows still to read: a window stopped short of its board's oldest thread, and
 * the list draws fewer rows than the servers count. The pages past a window can hold nothing but
 * finished children, which no Done list draws (they sit under their parent), so a list that already
 * draws every counted row stops there rather than reading every child behind it (Pullfrog on #224,
 * a58ef3a: one newest parent over 450 older children read 251 of them in three pages, for no row).
 * A server that sends no count is read to its end, as before.
 */
export function doneListMore(scopes: Scopes, drawnCounted: number): boolean {
  const all = Object.values(scopes)
  if (!all.some((s) => s.before !== null)) return false
  if (all.some((s) => s.doneCount === undefined)) return true
  return drawnCounted < all.reduce((sum, s) => sum + (s.doneCount ?? 0), 0)
}

/** How many of the drawn Done `rows` the servers count: the ones `held`, the board without this page's overlays, has in Done. */
export function doneRowsCounted(rows: readonly ThreadView[], held: readonly ThreadView[]): number {
  const counted = new Set<string>()
  for (const t of held) if (doneBandThread(t)) counted.add(t.id)
  let n = 0
  for (const t of rows) if (counted.has(t.id)) n++
  return n
}

/**
 * The Done band as a list can draw it (see the header). `rows` is the band in its order, overlays and
 * all; `held` the board's threads without them, as useDoneTotal takes them.
 */
export function useDoneList(rows: readonly ThreadView[], held: readonly ThreadView[]): DoneList {
  const { scopes } = useSnapshot(doneHistory)
  const boundary = boundaryOf(scopes)
  const shown = useMemo(() => doneRowsShown(rows, boundary), [rows, boundary?.at, boundary?.id])
  // Only the drawn rows the servers count: a row this page has just marked done is drawn before any
  // server counts it, and counted it would stop the list one row early (Pullfrog on #224, 9b0b6b2).
  const counted = useMemo(() => doneRowsCounted(shown, held), [shown, held])
  const all = Object.values(scopes)
  const more = doneListMore(scopes, counted)
  const loading = all.some((s) => s.loading)
  const failed = all.some((s) => s.failed && s.before !== null)
  // The same object until one of the four moves, so a memoized footer (MobileBoard DoneMore) skips a board
  // delta that changed nothing it draws.
  return useMemo(() => ({ rows: shown, more, loading, failed }), [shown, more, loading, failed])
}

/**
 * The Done band's true size: the server's count, moved by what this page's overlays have moved (a row
 * just marked done is Done here before the server says so). `bandRows` is the band as drawn, overlays
 * and all; `held` the board's threads without them. A server that sends no count is counted here.
 */
export function useDoneTotal(bandRows: number, held: readonly ThreadView[]): number {
  const { scopes } = useSnapshot(doneHistory)
  const heldDone = useMemo(() => held.filter(doneBandThread).length, [held])
  const all = Object.values(scopes)
  if (all.length === 0 || all.some((s) => s.doneCount === undefined)) return bandRows
  const server = all.reduce((sum, s) => sum + (s.doneCount ?? 0), 0)
  return Math.max(bandRows, server + bandRows - heldDone)
}

/** Read the next page of older Done threads, from the scope whose window hides the most. */
export function loadMoreDone(): void {
  let pick: string | null = null
  for (const [scope, s] of Object.entries(doneHistory.scopes)) {
    if (!s.before || !s.boundary || !sources.has(scope)) continue
    const current = pick === null ? null : doneHistory.scopes[pick]!.boundary!
    if (!current || compareDone(s.boundary, current) < 0) pick = scope
  }
  if (pick === null) return
  const scope = pick
  const s = doneHistory.scopes[scope]!
  if (s.loading) return
  const gen = s.generation
  const source = sources.get(scope)!
  s.loading = true
  s.failed = false
  const asked = clock
  source.boardDone({ before: s.before!, limit: DONE_PAGE }).then(
    (page) => {
      const now = doneHistory.scopes[scope]
      if (!now || now.generation !== gen) return
      hold(scope, page.threads, asked)
      now.before = page.next ?? null
      now.boundary = page.next ? { at: page.next.at, id: source.key(page.next.id) } : null
      now.loading = false
    },
    () => {
      const now = doneHistory.scopes[scope]
      if (!now || now.generation !== gen) return
      now.loading = false
      now.failed = true
    },
  )
}

const SEARCH_PAGE = 100

/** A palette query's reads of the Done threads its boards left out. */
export interface DoneSearch {
  /** Read the next page of matches of every board that has one, unless a read of it is already out. */
  more(): void
  /** Whether a board has matches still unread, or a read on its way. */
  hasMore(): boolean
  /** Stop: the query was typed over, or the palette closed. */
  cancel(): void
}

/**
 * The command palette's search, past the board's window: the Done threads the server finds for `query`
 * land on the board, where the palette's own filter then finds them. Read from each board's window edge,
 * since every match newer than that is on the board already (Pullfrog on #224: searched from the newest,
 * a query with 50 matches in the window read back only those).
 *
 * One page per board now, and each further page when the palette asks for it with `more()`, which it
 * does as its list reaches the end. A query that matches the whole archive reads only what is scrolled
 * to, so a phone pays for the matches it shows, and every match is still reachable. It read every page up
 * front until a cap of 500 matches instead, which left the rest of a broad query unreachable (Pullfrog on
 * #224 again: 551 matches loaded 550). `onChange` is told each time a page lands.
 */
export function searchDone(query: string, onChange?: () => void): DoneSearch {
  const q = query.trim().slice(0, 200)
  let cancelled = false
  type Read = { generation: number; cursor: DoneCursor | null; reading: boolean; children: { before?: DoneCursor; more: boolean; reading: boolean } }
  const reads = new Map<string, Read>()
  const read = (scope: string, state: Read): void => {
    const source = sources.get(scope)
    if (cancelled || state.reading || !state.cursor || !source || reads.get(scope) !== state) return
    state.reading = true
    const asked = clock
    source.boardDone({ query: q, before: state.cursor, limit: SEARCH_PAGE }).then(
      (page) => {
        state.reading = false
        // A new board read replaced this one meanwhile: its search started over from the new edge.
        if (cancelled || reads.get(scope) !== state) return
        hold(scope, page.threads, asked)
        state.cursor = page.next ?? null
        onChange?.()
      },
      () => {
        // Left where it was, so the next `more()` asks again: the next scroll, not at once, which
        // would ask a server that is down as fast as it refuses.
        state.reading = false
      },
    )
  }
  // The resting children a board left out match too, in pages of their own.
  const readNamed = (scope: string, { children }: Read): void => {
    const source = sources.get(scope)
    if (cancelled || children.reading || !children.more || !source || reads.get(scope)?.children !== children) return
    children.reading = true
    const asked = clock
    source.boardChildren({ query: q, ...(children.before ? { before: children.before } : {}) }).then(
      (page) => {
        children.reading = false
        if (cancelled || reads.get(scope)?.children !== children) return
        hold(scope, page.threads, asked)
        children.before = page.next
        children.more = page.next !== undefined
        onChange?.()
      },
      () => {
        children.reading = false
      },
    )
  }
  // Each board's search, from that board's own window edge. A board read again (a resync, a reconnect's
  // keyframe) is a new board: it drops the matches the last one was given, and its edge is its own, so the
  // query starts over there with a first page of its own. Kept to the old read, the search stopped, and
  // the palette fell back to the window's matches with no way to read on (Pullfrog on #224).
  const sync = (): void => {
    if (cancelled) return
    for (const scope of reads.keys()) if (!doneHistory.scopes[scope]) reads.delete(scope)
    for (const [scope, s] of Object.entries(doneHistory.scopes)) {
      if (reads.get(scope)?.generation === s.generation || !sources.has(scope)) continue
      // A kept board can't say what the server has left out since, until it answers.
      const more = s.childless || boardIsSaved(scope)
      const state: Read = { generation: s.generation, cursor: s.before, reading: false, children: { more, reading: false } }
      reads.set(scope, state)
      read(scope, state)
      readNamed(scope, state)
    }
  }
  const unsubscribe = q ? subscribe(doneHistory.scopes, sync) : () => {}
  if (q) sync()
  return {
    more: () => {
      for (const [scope, state] of reads) {
        read(scope, state)
        readNamed(scope, state)
      }
    },
    hasMore: () => !cancelled && [...reads.values()].some((r) => r.cursor !== null || r.children.more),
    cancel: () => {
      cancelled = true
      unsubscribe()
    },
  }
}

// ── a thread named by its slug ─────────────────────────────────────────────────────────────────────

/**
 * Where a lookup of a thread the board does not hold stands: `pending` while the server may still have it
 * (asked, or about to be: a surface asks with requestThread), `missing` once it said it has not, and
 * undefined when the board left nothing out, so its absence is already the answer.
 */
export function threadLookupState(id: string, lookups: Readonly<Record<string, "pending" | "missing">> = doneHistory.lookups, scopes: Scopes = doneHistory.scopes): "pending" | "missing" | undefined {
  const asked = lookups[id]
  if (asked) return asked
  const scope = scopes[""] ? "" : (splitThreadKey(id)?.project ?? "")
  return scopes[scope]?.windowed && sources.has(scope) ? "pending" : undefined
}

/** The lookup state of a thread a surface shows, tracked so it re-renders when the lookup settles; a
 *  thread the board does not hold is asked for. `held`: the board holds it. */
export function useThreadLookup(id: string | null | undefined, held: boolean): "pending" | "missing" | undefined {
  const { lookups, scopes } = useSnapshot(doneHistory)
  const state = !id || held ? undefined : threadLookupState(id, lookups, scopes)
  // The scope's board read is a dependency too: a new read forgets the lookups it outdated, and the same
  // id still pending under a new read has to be asked of it again.
  const generation = id ? scopes[scopeOf(id)]?.generation : undefined
  useEffect(() => {
    if (id && state === "pending") void requestThread(id)
  }, [id, state, generation])
  return state
}

// How long a lookup that failed in transit waits before it asks again, doubling up to the cap.
const LOOKUP_RETRY_MS = 2_000
const LOOKUP_RETRY_MAX_MS = 30_000
// The lookups waiting out a failed read, by scope. A new board read of the scope ends their wait at once:
// it outdates their question, and whoever waits on one has to ask the new read instead (requestThread).
const retryWaits = new Map<string, Listeners>()

function endRetryWaits(scope: string): void {
  const waiting = retryWaits.get(scope)
  retryWaits.delete(scope)
  waiting?.notify()
}

function retryWait(scope: string, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const waiting = retryWaits.get(scope) ?? createListeners()
    retryWaits.set(scope, waiting)
    const end = () => {
      clearTimeout(timer)
      off()
      resolve()
    }
    const timer = setTimeout(end, ms)
    const off = waiting.subscribe(end)
  })
}

/** Ask the server for a thread the board does not hold. Once per id until its board is read again.
 *  Resolves when the answer has landed, whatever it was, or when a new board read outdated the question. */
export function requestThread(id: string): Promise<void> {
  if (doneHistory.lookups[id] === "missing") return Promise.resolve()
  const scope = scopeOf(id)
  const s = doneHistory.scopes[scope]
  const source = sources.get(scope)
  if (!s?.windowed || !source) return Promise.resolve()
  const gen = s.generation
  const asked = inFlight.get(id)
  if (asked?.generation === gen) return asked.read
  doneHistory.lookups[id] = "pending"
  const read = lookUp(id, scope, gen, source).finally(() => {
    // Only its own entry: a read of a newer board may have taken the slot meanwhile.
    if (inFlight.get(id)?.read === read) inFlight.delete(id)
  })
  inFlight.set(id, { generation: gen, read })
  return read
}

// Asks until the server answers, or until a newer board read of the scope outdates the question. A read
// that fails in transit is no answer: the network dropped, or the server was restarting, and the thread
// may well exist. So the lookup stays pending, its surface keeps its loader, and it is never "missing",
// which would send the surface off to find the thread in another project (MissingThread) when it is right
// here. Whoever waits on the lookup waits through its retries too. Settled at the failure instead, a
// parked `?thread=` route asked again at once, back to back for the whole outage, and a Console link
// spent its rounds and left the Console with the answer still to come (Pullfrog on #224).
async function lookUp(id: string, scope: string, gen: number, source: DoneSource): Promise<void> {
  const current = () => doneHistory.scopes[scope]?.generation === gen
  const slug = scope === "" ? id : (splitThreadKey(id)?.slug ?? id)
  for (let wait = LOOKUP_RETRY_MS; ; wait = Math.min(wait * 2, LOOKUP_RETRY_MAX_MS)) {
    let threads: ThreadView[]
    const asked = clock
    try {
      ;({ threads } = await source.boardThreads({ slugs: [slug] }))
    } catch {
      if (!current()) return
      await retryWait(scope, wait)
      if (!current()) return
      continue
    }
    if (!current()) return
    // Settled either way: on the board now, or the server has none (a delta removed it meanwhile).
    hold(scope, threads, asked)
    if (holdsOn(source)(id)) delete doneHistory.lookups[id]
    else doneHistory.lookups[id] = "missing"
    return
  }
}
