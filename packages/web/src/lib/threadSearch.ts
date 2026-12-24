import type { ThreadSearchInput, ThreadSearchResult, ThreadView } from "@frizz/shared"
import { ELSEWHERE, searchScopes } from "./searchScopes.ts"
import { threadKey } from "./threadKey.ts"

// THE OTHER PROJECTS' THREADS, BY NAME, for the command palette on a project's page (lib/searchScopes.ts). The
// page's own are on its board, or put there by searchDone (lib/doneHistory.ts); these belong to boards the
// page does not hold, so they are the palette's alone, as the server last saw them, and gone with the query.

/** How many one read asks for. A screen of the palette and more. */
export const THREAD_SEARCH_PAGE = 30

/** One thread of another project, under the key All projects names it by. */
export interface ElsewhereThread {
  key: string
  thread: ThreadView
}

export interface ThreadSearch {
  /** Read the next page, unless a read of it is already out. */
  more(): void
  /** Whether matches are still unread, or a read is on its way. */
  hasMore(): boolean
  /** Stop: the query was typed over, or the palette closed. */
  cancel(): void
}

/**
 * Search the other open projects' threads for `query`, a page at a time. `onResults` is handed every match so
 * far each time a page lands, and none when the first cannot be read, so the last query's rows are not left
 * standing. Null on a page that holds every project's board already.
 */
export function searchThreadsElsewhere(
  query: string,
  onResults: (hits: ElsewhereThread[]) => void,
  read: (input: ThreadSearchInput) => Promise<ThreadSearchResult>,
  scopes: readonly string[] = searchScopes(),
): ThreadSearch | null {
  const q = query.trim().slice(0, 200)
  if (!q || !scopes.includes(ELSEWHERE)) return null
  let cancelled = false
  let reading = false
  let started = false
  let offset: number | null = 0
  const hits = new Map<string, ElsewhereThread>()
  const more = (): void => {
    if (cancelled || reading || offset === null) return
    reading = true
    read({ query: q, limit: THREAD_SEARCH_PAGE, ...(offset ? { offset } : {}) }).then(
      (page) => {
        reading = false
        if (cancelled) return
        started = true
        offset = page.next ?? null
        for (const { project, thread } of page.threads) {
          const key = threadKey(project, thread.id)
          if (!hits.has(key)) hits.set(key, { key, thread })
        }
        onResults([...hits.values()])
      },
      () => {
        reading = false
        if (cancelled || started) return // a later page: left where it was, so the next `more()` asks again
        started = true
        offset = null
        onResults([])
      },
    )
  }
  more()
  return {
    more,
    hasMore: () => !cancelled && offset !== null,
    cancel: () => {
      cancelled = true
    },
  }
}
