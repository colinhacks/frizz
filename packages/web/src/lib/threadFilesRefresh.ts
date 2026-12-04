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
 * into, or when the groups are fresh. The groups are written into the transcript's cache entry with its
 * `dataUpdatedAt` kept: that stamp says when the SERVER last confirmed the messages (the transcript
 * watchdog and the revisit cache read it), and this read confirms none. Resolves true when it read.
 */
export async function refreshThreadFilesOnReturn(qc: QueryClient, key: string, deps: ThreadFilesRefreshDeps): Promise<boolean> {
  if (!deps.fedBySocket(key)) return false
  const queryKey = ["transcript", key]
  if (qc.getQueryData(queryKey) === undefined) return false
  const now = deps.now?.() ?? Date.now()
  if (now - (readAt.get(key) ?? Number.NEGATIVE_INFINITY) < FILES_RETURN_STALE_MS) return false
  readAt.set(key, now)
  let files: ThreadFiles
  try {
    files = await deps.read(key)
  } catch {
    readAt.delete(key) // a failed read leaves the next return free to try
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
