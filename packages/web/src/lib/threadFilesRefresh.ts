import type { QueryClient } from "@tanstack/react-query"
import type { ThreadFiles } from "@frizz/shared"

// THE RAIL'S FILE GROUPS ON A RETURN TO THE APP. The Focus Rail lists a thread's edited files, its
// registered checkouts' changes and its scratch folder, and all three ride only the HTTP page read, never
// the socket's push (editedFilesRefresh.ts has why). Until 2026-12-04 a window focus re-read the whole
// page once it was 15s old, which also picked up a file changed outside the transcript — an edit made in
// a terminal moves no message, so no other refresh sees it. The page's focus read is now skipped while
// the socket pushes the thread (hooks.ts useTranscript, transcriptFedBySocket), because on a phone it was
// the whole window a second time on every return. So the rail asks for the groups alone (`threadFiles`),
// on the same terms the page read had: on focus, and no more than once per FILES_RETURN_STALE_MS.

/** The page read's own staleness on focus (hooks.ts REVISIT_STALE_MS), so a return reads as often as before. */
export const FILES_RETURN_STALE_MS = 15_000

// When each transcript's file groups were last read, by the page read or by this one. Keyed as the query is.
const readAt = new Map<string, number>()

/** A page read just delivered the groups (hooks.ts fetchTranscript): nothing to refresh for a while. */
export function noteThreadFilesRead(key: string, at = Date.now()): void {
  readAt.set(key, at)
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
 * into, or when the groups are fresh. Resolves true when it read.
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
 * it), and this read confirms none. Does nothing when nothing is cached to merge into. Resolves true when
 * it read.
 */
export async function refreshThreadFiles(qc: QueryClient, key: string, read: (key: string) => Promise<ThreadFiles>, now = Date.now()): Promise<boolean> {
  const queryKey = ["transcript", key]
  if (qc.getQueryData(queryKey) === undefined) return false
  const before = readAt.get(key)
  readAt.set(key, now) // set before the read, so a second return while this one is in flight reads nothing
  let files: ThreadFiles
  try {
    files = await read(key)
  } catch {
    // A failed read leaves the next return free to try.
    if (before === undefined) readAt.delete(key)
    else readAt.set(key, before)
    return false
  }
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
// to 1400px keeps the rail mounted and pays its owed read, 29 bytes.) Cheaper than unmounting the rail below the split width, which would move the
// decision out of CSS and into a width listener on every surface that mounts it.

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
