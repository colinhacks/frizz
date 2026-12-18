import { focusManager, onlineManager, type QueryClient } from "@tanstack/react-query"
import type { ThreadFiles } from "@frizz/shared"
import { shareTranscriptData } from "./transcript-sync.ts"

// THE RAIL'S FILE GROUPS ON A RETURN TO THE APP. The Focus Rail lists a thread's edited files, its
// registered checkouts' changes and its scratch folder, and all three ride only the HTTP page read, never
// the socket's push (editedFilesRefresh.ts has why). Until 2026-12-04 a window focus re-read the whole
// page once it was 15s old, which also picked up a file changed outside the transcript — an edit made in
// a terminal moves no message, so no other refresh sees it. The page's focus read is now skipped while
// the socket pushes the thread (hooks.ts useTranscript, transcriptFedBySocket), because on a phone it was
// the whole window a second time on every return. So the rail asks for the groups alone (`threadFiles`),
// on the same terms the page read had: on focus or the network coming back, and no more than once per
// FILES_RETURN_STALE_MS.

/** The page read's own staleness on focus (hooks.ts REVISIT_STALE_MS), so a return reads as often as before. */
export const FILES_RETURN_STALE_MS = 15_000

// When each transcript's file groups were last read, by the page read or by this one. Keyed as the query is.
const readAt = new Map<string, number>()

/** A page read just delivered the groups (hooks.ts fetchTranscript): nothing to refresh for a while. */
export function noteThreadFilesRead(key: string, at = Date.now()): void {
  readAt.set(key, at)
}

// THE NEWEST READ WINS, NOT THE LAST ONE TO LAND. A thread's groups come from three reads that can overlap:
// a return's, an edge's, and the page read (which carries them too). A return's read still in flight when
// the turn ends would land after the turn-end read and write the older groups over the newer ones, and
// nothing would correct them until the next refresh. So each read takes a ticket when it is SENT, and its
// groups are written only if no read sent after it has written its own already.
const ticketIssued = new Map<string, number>()
const ticketWritten = new Map<string, number>()

/** A read of `key`'s file groups is about to be sent: its place in the order they were asked for. */
export function threadFilesTicket(key: string): number {
  const ticket = (ticketIssued.get(key) ?? 0) + 1
  ticketIssued.set(key, ticket)
  return ticket
}

/**
 * The read holding `ticket` landed: may it write its groups? True, and recorded, unless a read sent
 * after it has already written. False means the cache holds newer groups than this read's.
 */
export function claimThreadFilesWrite(key: string, ticket: number): boolean {
  if ((ticketWritten.get(key) ?? 0) > ticket) return false
  ticketWritten.set(key, ticket)
  return true
}

// A PAGE READ CLAIMS ITS PLACE WHEN IT IS COMMITTED, NOT WHEN IT LANDS. React Query throws away a page read
// that a refetch replaced (`cancelRefetch`), but the read itself still runs to its end. When it claimed in
// the query function, a discarded page that never reached the cache still moved the order past a
// groups-only read sent before it, and that read's groups were dropped: the rail stayed stale until some
// later read succeeded (Pullfrog on #223, 3ed7270, reproduced with a refetch whose replacement failed). So
// the page read only takes its ticket in the query function and tags its result with it
// (`ticketTranscriptPage`). The claim is made in the query's `structuralSharing` (`commitTranscriptPage`),
// which React Query runs only when it writes a result into the cache.
const pageTickets = new WeakMap<object, { key: string; ticket: number }>()

/** Tag a page read's result with the ticket it took when sent, for `commitTranscriptPage` to claim. */
export function ticketTranscriptPage<T extends object>(page: T, key: string, ticket: number): T {
  pageTickets.set(page, { key, ticket })
  return page
}

type FileGroups = Partial<Pick<ThreadFiles, "editedFiles" | "worktreeChanges" | "scratch">>

/**
 * The transcript query's `structuralSharing`: React Query calls it when it writes data into the entry,
 * for a fetch that won and for every `setQueryData`. Only a ticketed page read claims anything; it keeps
 * the cache's groups when a groups-only read sent after it has written newer ones. Then the transcript's
 * sharing (lib/transcript-sync shareTranscriptData), so unchanged parts keep their identity: each message
 * by its sourceId, everything else as React Query shares it.
 */
export function commitTranscriptPage(prev: unknown, next: unknown): unknown {
  const tag = next && typeof next === "object" ? pageTickets.get(next) : undefined
  if (!tag) return shareTranscriptData(prev, next)
  pageTickets.delete(next as object)
  const before = prev as FileGroups | undefined
  let page = next as FileGroups
  if (claimThreadFilesWrite(tag.key, tag.ticket)) noteThreadFilesRead(tag.key)
  else if (before) page = { ...page, editedFiles: before.editedFiles, worktreeChanges: before.worktreeChanges, scratch: before.scratch }
  return shareTranscriptData(prev, page)
}

export interface ThreadFilesRefreshDeps {
  /** Whether the socket pushes this transcript, so its own focus read was skipped. */
  fedBySocket(key: string): boolean
  read(key: string): Promise<ThreadFiles>
  now?(): number
}

/**
 * Refresh the file groups of a transcript the page holds, on its coming back to the front. Does nothing
 * when the page read will run anyway (the transcript is not socket-fed), when nothing is cached to merge
 * into, or when the groups are fresh. Resolves true when it wrote.
 */
export async function refreshThreadFilesOnReturn(qc: QueryClient, key: string, deps: ThreadFilesRefreshDeps): Promise<boolean> {
  if (!deps.fedBySocket(key)) return false
  if (qc.getQueryData(["transcript", key]) === undefined) return false
  const now = deps.now?.() ?? Date.now()
  if (now - (readAt.get(key) ?? Number.NEGATIVE_INFINITY) < FILES_RETURN_STALE_MS) return false
  return refreshThreadFiles(qc, key, deps.read, now)
}

/**
 * Read a transcript's file groups alone and write them into its cache entry, now. The rail's edges (a
 * file-changing tool call landing, a turn ending: FocusRail useEditedFilesRefresh) call this directly;
 * until 2026-12-04 they re-read the whole transcript page for the three groups it carries, the full
 * window again on every edit. The groups are written with the entry's `dataUpdatedAt` kept: that stamp
 * says when the SERVER last confirmed the messages (the transcript watchdog and the revisit cache read
 * it), and this read confirms none. Does nothing when nothing is cached to merge into, and writes nothing
 * when a read sent after it has written first. Resolves true when it wrote.
 */
export async function refreshThreadFiles(qc: QueryClient, key: string, read: (key: string) => Promise<ThreadFiles>, now = Date.now()): Promise<boolean> {
  const queryKey = ["transcript", key]
  if (qc.getQueryData(queryKey) === undefined) return false
  const before = readAt.get(key)
  readAt.set(key, now) // set before the read, so a second return while this one is in flight reads nothing
  const ticket = threadFilesTicket(key)
  let files: ThreadFiles
  try {
    files = await read(key)
  } catch {
    // A failed read leaves the next return free to try.
    if (before === undefined) readAt.delete(key)
    else readAt.set(key, before)
    return false
  }
  if (qc.getQueryData(queryKey) === undefined) return false // the entry went meanwhile: nothing written, nothing claimed
  if (!claimThreadFilesWrite(key, ticket)) return false // a read sent after this one has written newer groups
  const updatedAt = qc.getQueryState(queryKey)?.dataUpdatedAt
  qc.setQueryData<Record<string, unknown>>(
    queryKey,
    (prev) => prev && { ...prev, editedFiles: files.editedFiles, worktreeChanges: files.worktreeChanges, scratch: files.scratch },
    updatedAt ? { updatedAt } : undefined,
  )
  return true
}

// A RAIL THAT IS MOUNTED BUT NOT DRAWN READS NOTHING. The full-screen thread page mounts the rail inside a
// side pane that is `hidden` below the split width (StandaloneThreadPage SidePane), so on a phone it
// lives, invisible, for as long as the page does. Nothing else reads the three groups (transcript-push.ts
// carries them over untouched), so a read for an undrawn rail is a read nobody sees. It is skipped and
// OWED instead, and an owed read is paid once, when the rail is next drawn (a rotation or a window
// widened past the split width): one read for however many edges and returns went by, and none at all
// on a phone that never draws it. (Measured 2026-12-04: a phone-width page widened past the split
// remounts the rail and re-reads the transcript page, which carries the groups; a 1000px window widened
// to 1400px keeps the rail mounted and pays its owed read, 29 bytes.) Since 2026-12-18 only the rail's box
// stays mounted under the hidden pane, which is what owes and pays: its rows and its read of the transcript
// mount only while the side pane is drawn (SidePane's split-width query), so a hidden rail owes the read for
// as long as it is hidden rather than on the edges it can no longer see (FocusRail).

/** Runs a rail refresh now while the rail is drawn, or once when it is next drawn. */
export class DrawnRefreshGate {
  private owed = false
  private readonly drawn: () => boolean

  constructor(drawn: () => boolean) {
    this.drawn = drawn
  }

  /** A refresh is due: run it if the rail is drawn, or owe it. */
  run(refresh: () => void): void {
    if (this.drawn()) refresh()
    else this.owed = true
  }

  /** The rail's box changed: if it is drawn now and a refresh is owed, pay it. */
  settle(refresh: () => void): void {
    if (!this.owed || !this.drawn()) return
    this.owed = false
    refresh()
  }

  /** Another thread: what the last one owed is not this one's (its page read brings fresh groups). */
  reset(): void {
    this.owed = false
  }
}

/**
 * Call `fn` on each return to the app: the window regaining focus, or the network coming back. Both are
 * edges the transcript's own read skips while the socket feeds it (hooks.ts useTranscript), and a checkout
 * can change across either. Returns the unsubscribe.
 */
export function onReturnToApp(fn: () => void): () => void {
  const offFocus = focusManager.subscribe((focused) => { if (focused) fn() })
  const offOnline = onlineManager.subscribe((online) => { if (online) fn() })
  return () => { offFocus(); offOnline() }
}
