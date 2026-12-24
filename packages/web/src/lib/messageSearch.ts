import type { MessageSearchHit, MessageSearchInput, MessageSearchResult, TranscriptSnippet } from "@frizz/shared"
import { searchScopes } from "./searchScopes.ts"

// THREADS FOUND BY WHAT WAS SAID IN THEM, searched from the command palette (server transcript-search.ts).
// Opt-in: Settings.transcriptSearch. The server keeps the index and answers `searchMessages`, best match
// first, a page at a time.
//
// A SCOPE is one project's board, as in lib/sessionHistory.ts: "" on a project's page, the project's slug on
// the Console. A project's page has one more, every other open project (lib/searchScopes.ts). The transport that reads each board registers how to ask its server (`setMessageSource`); a
// search asks every board the page holds, and lists each board's matches in the order its server ranked them.

/** How many characters of a snippet a row keeps before its first matched word. */
export const SNIPPET_LEAD = 20

/**
 * The snippet from a word or two before its first match. A snippet runs to the row's right edge and is cut
 * there, so a match that starts far in fell off a 390px phone's row (2026-12-17) and showed none of the words
 * that found it.
 */
export function leadToMatch(snippet: TranscriptSnippet, lead = SNIPPET_LEAD): TranscriptSnippet {
  const first = snippet.marks[0]?.[0]
  if (first === undefined || first <= lead) return snippet
  const space = snippet.text.indexOf(" ", first - lead)
  const cut = space >= 0 && space < first ? space + 1 : first
  const shift = 1 - cut
  return { text: `…${snippet.text.slice(cut)}`, marks: snippet.marks.map(([start, end]) => [start + shift, end + shift]) }
}

/** How many threads one read asks for. A screen of the palette and more. */
export const MESSAGE_SEARCH_PAGE = 20

export interface MessageSource {
  searchMessages(input: MessageSearchInput): Promise<MessageSearchResult>
  /** The id a hit is drawn under: the board's for a thread of this scope, or its project's key. */
  key(hit: Pick<MessageSearchHit, "slug" | "project">): string
}

/** One thread the search found, with the board id it is drawn under. */
export interface MessageHitRow extends MessageSearchHit {
  scope: string
  key: string
}

const sources = new Map<string, MessageSource>()

export function setMessageSource(scope: string, source: MessageSource): void {
  sources.set(scope, source)
}

export interface MessageSearch {
  /** Read the next page of every board that has one, unless a read of it is already out. */
  more(): void
  /** Whether a board has matches still unread, or a read on its way. */
  hasMore(): boolean
  /** Stop: the query was typed over, or the palette closed. */
  cancel(): void
}

/**
 * Search every board's messages for `query`, a page at a time. `onResults` is handed every match so far each
 * time a page lands, board by board in the page's order of boards, each board's best first.
 */
export function searchMessages(query: string, onResults: (hits: MessageHitRow[]) => void, scopes: readonly string[] = searchScopes()): MessageSearch {
  const q = query.trim().slice(0, 200)
  let cancelled = false
  type Read = { offset: number | null; started: boolean; reading: boolean; hits: MessageHitRow[] }
  const reads = new Map<string, Read>()
  for (const scope of scopes) if (sources.has(scope)) reads.set(scope, { offset: 0, started: false, reading: false, hits: [] })
  const read = (scope: string, state: Read): void => {
    const source = sources.get(scope)
    if (cancelled || !q || state.reading || state.offset === null || !source) return
    state.reading = true
    source.searchMessages({ query: q, limit: MESSAGE_SEARCH_PAGE, ...(state.offset ? { offset: state.offset } : {}) }).then(
      (page) => {
        state.reading = false
        if (cancelled) return
        state.started = true
        state.offset = page.next ?? null
        const seen = new Set(state.hits.map((h) => h.key))
        for (const hit of page.hits) {
          const key = source.key(hit)
          if (!seen.has(key)) state.hits.push({ ...hit, scope, key })
        }
        onResults([...reads.values()].flatMap((r) => r.hits))
      },
      () => {
        state.reading = false
        if (cancelled || state.started) return // a later page: left where it was, so the next `more()` asks again
        // A first page that failed ends this board's part, so the last query's rows are not left standing.
        state.started = true
        state.offset = null
        onResults([...reads.values()].flatMap((r) => r.hits))
      },
    )
  }
  for (const [scope, state] of reads) read(scope, state)
  // No board to ask: the answer is no rows, not the last query's.
  if (!reads.size || !q) queueMicrotask(() => cancelled || onResults([]))
  return {
    more: () => {
      for (const [scope, state] of reads) read(scope, state)
    },
    hasMore: () => !cancelled && [...reads.values()].some((r) => r.reading || !r.started || r.offset !== null),
    cancel: () => {
      cancelled = true
    },
  }
}
