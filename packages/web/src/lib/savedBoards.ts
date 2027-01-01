import type { BoardSnapshot, BoardState } from "@frizz/shared"
import { proxy, useSnapshot } from "valtio"
import { isMobileViewport } from "./mobile.ts"
import { keptProjectCard } from "./projectCardKept.ts"
import { runningEntry } from "./staleBundle.ts"

// THE LAST BOARD THIS PAGE OR THIS PHONE SAW, drawn at once while the live one is on its way.
//
// Each project's board is kept with the (boot, seq) it stood at, which makes it what a feed whose connection
// dropped holds (api/board-resume.ts): it goes onto the page through the same door, and the live read or the
// socket's catch-up carries it on from there. It is kept in two places.
//
// IN THE PAGE, on every device, for moving between projects and All projects. A move threw the board away and
// read it again, All projects waiting for every project's, so each one drew an empty board and, past 250ms, its
// placeholders. What a move leaves behind is now what the next one starts from, and only what changed since is
// asked for (api/board-resume.ts catchUp).
//
// ON DISK, on a phone alone, whose app is thrown away between visits: opening it drew placeholders until the
// board came back over the relay. A computer keeps its tab, so it has the copy in the page.
//
// UNTIL THE SERVER ANSWERS THE BOARD IS MARKED SAVED. The phone's board says so (SavedBoardNote.tsx), and a
// write to that project waits for the answer (api/rpc.ts), so nothing is sent off a board nobody vouched for.
// A Done or a snooze is then sent only if the thread is still at the rest its row showed.
//
// A board names threads and quotes their last words, so signing out forgets every one (api/signOut.ts). One
// saved by another build is never read, because its shape is that build's. A phone signed out from the computer
// runs none of this the next time it opens: the signed-out page empties the cache itself (server/supervisor-pages.ts).

const CACHE = "frizz-boards"
const KEEP_FOR_MS = 14 * 24 * 60 * 60_000
/** After a live board lands, so the save never competes with the first paint. */
const SAVE_AFTER_MS = 3_000
/** How long a write waits for the live board before it is handed back unsent. */
const HOLD_WRITE_MS = 20_000
const BUILD_HEADER = "x-frizz-build"
const SAVED_AT_HEADER = "x-frizz-saved-at"

const entryFor = (project: string) => `https://saved.invalid/${encodeURIComponent(project)}`

// ── which boards on the page are saved ones ────────────────────────────────────────────────────────

/** A scope is one project's board, as lib/doneHistory.ts has it: "" on a project's page, the slug on the Console. */
const marks = proxy({ savedAt: {} as Record<string, number> })
const waiting = new Map<string, Set<(answered: boolean) => void>>()
/** Whose board each mark is on (its project's id). */
const owners = new Map<string, string | undefined>()

export function markBoardSaved(scope: string, savedAt: number, projectId: string | undefined): void {
  marks.savedAt[scope] = savedAt
  owners.set(scope, projectId)
}

/**
 * The live board answered for this scope, and the writes that waited for it go out. They are handed back when the
 * address turned out to be another project's by now: a write names a thread by its slug alone.
 */
export function clearBoardSaved(scope: string, projectId: string | undefined): void {
  endSaved(scope, sameProject(owners.get(scope), projectId))
}

function endSaved(scope: string, answered: boolean): void {
  delete marks.savedAt[scope]
  owners.delete(scope)
  const held = waiting.get(scope)
  waiting.delete(scope)
  for (const settle of held ?? []) settle(answered)
}

export function boardIsSaved(scope: string): boolean {
  return Object.hasOwn(marks.savedAt, scope)
}

/** When the oldest saved board on the page was saved, or null when every board on it is live. */
export function useSavedBoardAt(): number | null {
  const times = Object.values(useSnapshot(marks).savedAt)
  return times.length ? Math.min(...times) : null
}

/** Which boards on the page are saved ones, as one string that changes as each is answered for. */
export function useSavedScopes(): string {
  return Object.keys(useSnapshot(marks).savedAt).sort().join(" ")
}

/** True once the scope's board is live, false when it took too long or the page let go of it first. */
export function boardAnswered(scope: string): Promise<boolean> {
  if (!boardIsSaved(scope)) return Promise.resolve(true)
  return new Promise((resolve) => {
    const waiters = waiting.get(scope) ?? new Set()
    waiting.set(scope, waiters)
    const done = (answered: boolean) => {
      clearTimeout(timer)
      resolve(answered)
    }
    const timer = setTimeout(() => {
      waiters.delete(done)
      resolve(false)
    }, HOLD_WRITE_MS)
    waiters.add(done)
  })
}

// ── keeping them ───────────────────────────────────────────────────────────────────────────────────

/** A live board as it stands. `board` is called after the page may have moved on, so it holds what it needs. */
export interface LiveBoard {
  bootId: string
  seq: number
  board(): BoardSnapshot
}

const live = new Map<string, () => LiveBoard | null>()
/** The boards the page has let go of, as they stood. */
const inPage = new Map<string, LiveBoard & { at: number }>()
const written = new Map<string, string>()
let signedOut = false
let watching = false
let pruned = false

/** Is a board written to disk here? */
const usable = () => !signedOut && typeof caches !== "undefined" && isMobileViewport()

/**
 * Keep `project`'s board from here on: in the page once it lets go of it and, on a phone, on disk shortly after
 * this and each time the app is put away.
 */
export function keepBoard(project: string, read: () => LiveBoard | null): void {
  if (signedOut) return
  const known = live.has(project)
  live.set(project, read)
  if (!usable()) return
  if (!watching) {
    watching = true
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) for (const each of live.keys()) save(each)
    })
  }
  if (!known) setTimeout(() => save(project), SAVE_AFTER_MS)
}

/** The page is about to drop the boards it shows (store.ts resetProjectState). What they hold now is kept. */
export function letGoOfBoards(): void {
  const leaving = [...live].map(([project, read]) => [project, read()] as const)
  live.clear()
  for (const [project, now] of leaving) if (now) inPage.set(project, { ...now, at: Date.now() })
  for (const scope of Object.keys(marks.savedAt)) endSaved(scope, false)
  // Written once the page has moved on: a large board takes a few milliseconds to spell out.
  setTimeout(() => {
    for (const [project, now] of leaving) if (now) write(project, now)
  })
}

/** One project left the Console (api/consoleFeed.ts). */
export function stopKeepingBoard(project: string): void {
  live.delete(project)
  endSaved(project, false)
}

function save(project: string): void {
  const now = live.get(project)?.()
  if (now) write(project, now)
}

function write(project: string, { bootId, seq, board }: LiveBoard): void {
  const at = `${bootId} ${seq}`
  if (!usable() || written.get(project) === at) return
  written.set(project, at)
  const body = JSON.stringify({ bootId, seq, board: board() } satisfies BoardState)
  void (async () => {
    const cache = await caches.open(CACHE)
    await cache.put(entryFor(project), new Response(body, { headers: { [BUILD_HEADER]: runningEntry() ?? "", [SAVED_AT_HEADER]: String(Date.now()) } }))
    // Signed out while it was being written.
    if (signedOut) await caches.delete(CACHE)
    else if (!pruned) {
      pruned = true
      await prune(cache)
    }
  })().catch(() => {
    // No room, or storage refused: the next open draws its placeholders.
    written.delete(project)
  })
}

/** A project that was removed is never read again, so nothing else would drop its board. */
async function prune(cache: Cache): Promise<void> {
  for (const key of await cache.keys()) {
    const entry = await cache.match(key)
    if (entry && !fresh(entry)) await cache.delete(key)
  }
}

const fresh = (entry: Response) => Date.now() - Number(entry.headers.get(SAVED_AT_HEADER)) < KEEP_FOR_MS

// ── reading one back ───────────────────────────────────────────────────────────────────────────────

/** A slug can pass to another project (one renamed, then another given its name), and a board is its project's. */
const sameProject = (one: string | undefined, other: string | undefined) => one === undefined || other === undefined || one === other

const stillOf = (project: string, board: BoardSnapshot) => sameProject(board.projectId, keptProjectCard(project)?.id)

/** The board this page last showed of `project`, or null when it has shown none since it loaded. */
export function boardInPage(project: string): { state: BoardState; savedAt: number } | null {
  const held = inPage.get(project)
  if (!held) return null
  // A copy of its own: a delta patches the board on the page in place.
  const board = { ...held.board() }
  return stillOf(project, board) ? { state: { bootId: held.bootId, seq: held.seq, board }, savedAt: held.at } : null
}

/** As a page that has just loaded. Exported for tests. */
export function forgetBoardsInPage(): void {
  inPage.clear()
}

export async function readSavedBoard(project: string): Promise<{ state: BoardState; savedAt: number } | null> {
  if (!usable()) return null
  try {
    const cache = await caches.open(CACHE)
    const found = await cache.match(entryFor(project))
    if (!found) return null
    if (found.headers.get(BUILD_HEADER) !== (runningEntry() ?? "") || !fresh(found)) return null
    const state = (await found.json()) as BoardState
    return stillOf(project, state.board) ? { state, savedAt: Number(found.headers.get(SAVED_AT_HEADER)) } : null
  } catch {
    return null
  }
}

/** Signing this device out: no board stays behind on it, and this page writes no more. */
export function forgetSavedBoards(): void {
  signedOut = true
  live.clear()
  inPage.clear()
  if (typeof caches !== "undefined") void caches.delete(CACHE).catch(() => {})
}
