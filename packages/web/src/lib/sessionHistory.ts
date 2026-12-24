import { subscribe } from "valtio"
import type { OlderSession, OpenSessionInput, OpenSessionResult, SessionSearchCursor, SessionSearchInput, SessionSearchResult } from "@frizz/shared"
import { ELSEWHERE, searchScopes } from "./searchScopes.ts"
import { store, threadBySlug } from "../store.ts"

// THE OUTSIDE SESSIONS THE BOARD DOES NOT SHOW, searched from the command palette.
//
// The board shows the operator's own Claude and Codex terminal sessions for a day (server tailer.ts
// FOREIGN_FRESH_MS). Older ones are found by title on the server (`searchSessions`, server
// session-history.ts) and put on the board when one is picked (`openSession`), where it is a read-only
// outside thread like a fresh one, and a message adopts it as it adopts a fresh one.
//
// A SCOPE is one project's board, as in lib/doneHistory.ts: "" on a project's page, the project's slug on
// the Console. The transport that reads each board registers how to ask its server (`setSessionSource`);
// a search asks every board the page holds, and from a project's page every other open project
// (lib/searchScopes.ts), whose session is opened on that project's own page.

/** How many matches one read asks for. A screen of the palette and more. */
export const SESSION_SEARCH_PAGE = 30
/** How long a picked session may take to reach the page's board before it is opened anyway. */
const LAND_TIMEOUT_MS = 8_000

export interface SessionSource {
  searchSessions(input: SessionSearchInput): Promise<SessionSearchResult>
  /** Its `slug` is the board's id for the thread (keyed on the Console). */
  openSession(input: OpenSessionInput, project?: string): Promise<OpenSessionResult>
  /** The id a session is drawn under: the board's for one of this scope, or its project's key. */
  key(session: Pick<OlderSession, "id" | "project">): string
}

/** One older session the search found, with the board id it will be drawn under. */
export interface OlderSessionHit extends OlderSession {
  scope: string
  key: string
}

const sources = new Map<string, SessionSource>()

export function setSessionSource(scope: string, source: SessionSource): void {
  sources.set(scope, source)
}

export interface SessionSearch {
  /** Read the next page of every board that has one, unless a read of it is already out. */
  more(): void
  /** Whether a board has matches still unread, or a read on its way. */
  hasMore(): boolean
  /** Stop: the query was typed over, or the palette closed. */
  cancel(): void
}

/**
 * Search every board's older sessions for `query`, a page at a time. `onResults` is handed every match so
 * far, newest first, each time a page lands; on a project's page, its own before the other projects'.
 */
export function searchSessions(query: string, onResults: (hits: OlderSessionHit[]) => void, scopes: readonly string[] = searchScopes()): SessionSearch {
  const q = query.trim().slice(0, 200)
  let cancelled = false
  type Read = { cursor: SessionSearchCursor | null; started: boolean; reading: boolean }
  const reads = new Map<string, Read>()
  const hits = new Map<string, OlderSessionHit>()
  for (const scope of scopes) if (sources.has(scope)) reads.set(scope, { cursor: null, started: false, reading: false })
  const read = (scope: string, state: Read): void => {
    const source = sources.get(scope)
    if (cancelled || !q || state.reading || (state.started && !state.cursor) || !source) return
    state.reading = true
    source.searchSessions({ query: q, limit: SESSION_SEARCH_PAGE, ...(state.cursor ? { before: state.cursor } : {}) }).then(
      (page) => {
        state.reading = false
        if (cancelled) return
        state.started = true
        state.cursor = page.next ?? null
        for (const s of page.sessions) {
          const key = source.key(s)
          if (!hits.has(key)) hits.set(key, { ...s, scope, key })
        }
        onResults([...hits.values()].sort(ownFirst))
      },
      () => {
        // Left where it was, so the next `more()` asks again.
        state.reading = false
      },
    )
  }
  for (const [scope, state] of reads) read(scope, state)
  return {
    more: () => {
      for (const [scope, state] of reads) read(scope, state)
    },
    hasMore: () => !cancelled && [...reads.values()].some((r) => r.reading || !r.started || r.cursor !== null),
    cancel: () => {
      cancelled = true
    },
  }
}

function newestFirst(a: OlderSession, b: OlderSession): number {
  return Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

function ownFirst(a: OlderSessionHit, b: OlderSessionHit): number {
  return Number(a.scope === ELSEWHERE) - Number(b.scope === ELSEWHERE) || newestFirst(a, b)
}

/**
 * Put a found session on its board, and hand back the board id it is drawn under once the page's board
 * holds it. Throws what the server refused with (a session still running in its terminal is refused, and
 * stays in the search), and throws too when the board has not shown it within LAND_TIMEOUT_MS, rather than
 * opening a thread the page cannot draw. Another project's is answered by its key as soon as that project has
 * it: the page is on its way to that board, and reads it there.
 */
export async function openOlderSession(hit: Pick<OlderSessionHit, "id" | "scope" | "project">): Promise<string> {
  const source = sources.get(hit.scope)
  if (!source) throw new Error("This project's board is not open")
  const { slug } = await source.openSession({ id: hit.id }, hit.project)
  if (hit.scope === ELSEWHERE) return source.key({ id: slug, project: hit.project })
  if (!(await boardHolds(slug, LAND_TIMEOUT_MS))) throw new Error("Couldn't open that session. Try again.")
  return slug
}

/** Resolves true once the page's board holds `id`, false after `timeoutMs`. */
export function boardHolds(id: string, timeoutMs: number): Promise<boolean> {
  const holds = () => threadBySlug(store.board, id) !== undefined
  if (holds()) return Promise.resolve(true)
  return new Promise((resolve) => {
    const done = (held: boolean) => {
      clearTimeout(timer)
      unsubscribe()
      resolve(held)
    }
    const unsubscribe = subscribe(store, () => {
      if (holds()) done(true)
    })
    const timer = setTimeout(() => done(false), timeoutMs)
  })
}
