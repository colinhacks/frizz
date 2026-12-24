import { open, readdir, stat } from "node:fs/promises"
import { join } from "node:path"
import { matchesEveryWord, type SessionSearchCursor } from "@frizz/shared"
import { allRolloutPaths, FOREIGN_ROLLOUT_HEAD_BYTES, isOperatorRollout, parseCodexLine, parseSessionMeta, readCodexThreadNames, rolloutIdOf } from "./backend/codex.ts"
import { fallbackTitle } from "./dispatch.ts"
import { headNamesOwnScratch, HEAD_BYTES } from "./discover.ts"
import { applyEvent, applyRecord, newTailState, parseLine, type TailState } from "./tailer.ts"

// EVERY OUTSIDE SESSION OF A PROJECT, WHATEVER ITS AGE.
//
// The tailer surfaces the operator's own terminal sessions as read-only threads, but only the ones
// touched in the last 24h, at most 20 (tailer.ts FOREIGN_FRESH_MS / FOREIGN_MAX): the board is for what
// is current, and tailing a year of transcripts would cost every tick. Everything older was simply
// unreachable. This lists all of them, so the command palette can search them and open one
// (`searchSessions` / `openSession` in router.ts, `keepForeign` in the tailer).
//
// SAME FILTERS AS THE SCANS, so a session counts as outside here exactly when the board would show it
// were it fresh: no registry row owns its id (the tailer's ownedIds), Frizz did not dispatch it (its head
// does not name its own scratch directory, discover.ts headNamesOwnScratch), and for Codex it is in this
// project and neither a sub-agent's child nor a rollout Frizz's own app-server wrote (codex.ts
// isOperatorRollout).
//
// SAME TITLE AS THE BOARD (board.ts foreignThreadView): the harness's own name, else the opening human
// turn through `fallbackTitle`, else `Session <8 chars>`. Claude writes its `ai-title` record again and
// again as a session goes on, and the last one is the name, so the TAIL is read for it and the head only
// stands in when the tail has none. The opening turn is folded through the tailer's own record fold
// (applyRecord / applyEvent), so what counts as a human turn cannot drift from the board's reading.
//
// ONLY HEADS AND TAILS ARE READ, and each file's reading is kept against its size and mtime. This
// machine's Frizz project holds ~150 Claude transcripts and 1.2GB; a search re-reads none of them unless
// it changed, and a changed one costs a few hundred KB.

/** How much of a transcript's end is read for its newest `ai-title` record. */
export const TITLE_TAIL_BYTES = 256 * 1024
/** How far into a transcript the opening human turn is looked for before giving up on it. */
const OPENING_MAX_BYTES = 2 * 1024 * 1024
/** How many files are read at once on a cold listing. */
const READ_CONCURRENCY = 8

export interface HistorySession {
  id: string
  backend: "claude" | "codex"
  path: string
  /** The transcript's mtime: when the session last moved. */
  modifiedMs: number
  title: string
  /** True when the title is not the harness's own name (an opening-turn chop or the short id). */
  titleAuto: boolean
}

export interface SessionHistorySources {
  /** The project's Claude transcript directory (tailer.ts defaultLogDir). */
  logDir: string
  /** The project's directory and its realpath; a Codex rollout recorded in either belongs here. Empty for none. */
  cwds: readonly string[]
  codexHome: string
}

export interface SessionHistoryDeps {
  sources: () => SessionHistorySources
  /** Every id a registry row owns, plus the forgotten ones (the tailer's ownedIds). */
  ownedIds: () => ReadonlySet<string>
}

export interface SessionHistory {
  /** Every outside session, newest first. */
  list(): Promise<HistorySession[]>
}

/** What one file's head and tail said, kept until the file changes. */
interface FileReading {
  size: number
  mtimeMs: number
  /** Frizz dispatched it (Claude), or it is not an operator's rollout in this project (Codex). */
  excluded: boolean
  /** Codex: line 1 was read whole, so `excluded` is final whatever the file goes on to hold. */
  metaRead?: boolean
  /** Claude's newest `ai-title`. */
  aiTitle?: string
  firstUserText?: string
}

export function createSessionHistory(deps: SessionHistoryDeps): SessionHistory {
  const readings = new Map<string, FileReading>()
  // Rollouts whose line 1 put them in another project, or made them a child or Frizz's own. Line 1 never
  // changes, so these are never stat'ed or read again: the machine's other projects cost one readdir.
  const elsewhere = new Set<string>()
  let elsewhereFor = ""
  let inFlight: Promise<HistorySession[]> | undefined

  async function reading(path: string, size: number, mtimeMs: number, read: () => Promise<Omit<FileReading, "size" | "mtimeMs">>): Promise<FileReading> {
    const known = readings.get(path)
    if (known && known.size === size && known.mtimeMs === mtimeMs) return known
    const fresh = { ...(await read()), size, mtimeMs }
    readings.set(path, fresh)
    return fresh
  }

  async function claudeSessions(logDir: string, owned: ReadonlySet<string>, seen: Set<string>): Promise<HistorySession[]> {
    let names: string[]
    try {
      names = await readdir(logDir)
    } catch {
      return []
    }
    const found: HistorySession[] = []
    await eachLimited(names, async (name) => {
      if (name.startsWith(".") || !name.endsWith(".jsonl")) return
      const id = name.slice(0, -".jsonl".length)
      if (!id || owned.has(id)) return
      const path = join(logDir, name)
      seen.add(path)
      let info: { size: number; mtimeMs: number }
      try {
        info = await stat(path)
      } catch {
        return
      }
      if (info.size === 0) return
      const r = await reading(path, info.size, info.mtimeMs, () => readClaudeTranscript(path, id, info.size))
      if (r.excluded) return
      found.push(sessionOf(id, "claude", path, info.mtimeMs, r.aiTitle, r.firstUserText))
    })
    return found
  }

  async function codexSessions(sources: SessionHistorySources, owned: ReadonlySet<string>, seen: Set<string>): Promise<HistorySession[]> {
    if (!sources.cwds.length) return []
    const cwds = new Set(sources.cwds)
    const key = [...cwds].sort().join("\0")
    if (key !== elsewhereFor) {
      elsewhere.clear()
      elsewhereFor = key
    }
    // THE WHOLE TREE, by name. The ranked walk the board's scan uses (codex.ts allRolloutsByMtime) stops at
    // ROLLOUT_SCAN_CAP files across every project on the machine, so other projects' newer rollouts could
    // hide this one's old sessions. Only a file not yet known to be elsewhere is stat'ed, and only a changed
    // one is read.
    const paths = rolloutPathsOf(sources.codexHome)
    const present = new Set(paths)
    for (const path of elsewhere) if (!present.has(path)) elsewhere.delete(path)
    const found: { id: string; path: string; modifiedMs: number; firstUserText?: string }[] = []
    await eachLimited(paths, async (path) => {
      if (elsewhere.has(path)) return
      const id = rolloutIdOf(path)
      if (!id || owned.has(id)) return
      seen.add(path)
      let info: { size: number; mtimeMs: number }
      try {
        info = await stat(path)
      } catch {
        return
      }
      const r = await reading(path, info.size, info.mtimeMs, () => readCodexRollout(path, info.size, cwds))
      if (r.excluded) {
        if (r.metaRead) {
          elsewhere.add(path)
          readings.delete(path)
        }
        return
      }
      found.push({ id, path, modifiedMs: info.mtimeMs, firstUserText: r.firstUserText })
    })
    // Codex's own names live in one sidecar, read once per listing and only when there is a session to name.
    const names = found.length ? readCodexThreadNames(sources.codexHome) : undefined
    return found.map((f) => sessionOf(f.id, "codex", f.path, f.modifiedMs, names?.get(f.id), f.firstUserText))
  }

  async function listNow(): Promise<HistorySession[]> {
    const sources = deps.sources()
    const owned = deps.ownedIds()
    const seen = new Set<string>()
    const [claude, codex] = await Promise.all([
      claudeSessions(sources.logDir, owned, seen),
      codexSessions(sources, owned, seen).catch(() => []),
    ])
    // A file that is gone, or now owned by a row, drops its reading, so the cache is bounded by what is on disk.
    for (const path of readings.keys()) if (!seen.has(path)) readings.delete(path)
    // Claude first on a tie, as the scan orders them; a uuid can only ever be one agent's.
    const byId = new Map<string, HistorySession>()
    for (const s of [...claude, ...codex]) if (!byId.has(s.id)) byId.set(s.id, s)
    return [...byId.values()].sort(newestFirst)
  }

  return {
    // Concurrent callers share one listing: a debounced search and the open that follows it ask together.
    list() {
      inFlight ??= listNow().finally(() => {
        inFlight = undefined
      })
      return inFlight
    },
  }
}

/** How long one walk of a Codex home serves every project's listing. */
const ROLLOUT_WALK_TTL_MS = 20_000
const rolloutWalks = new Map<string, { at: number; paths: string[] }>()

/**
 * Every rollout under `codexHome`, walked once for all projects. The tree is the machine's, not a project's,
 * and transcript search lists every open project's sessions each minute: a walk per project, on the main
 * thread, grows with both.
 */
function rolloutPathsOf(codexHome: string): string[] {
  const now = Date.now()
  const cached = rolloutWalks.get(codexHome)
  if (cached && now - cached.at < ROLLOUT_WALK_TTL_MS) return cached.paths
  const paths = allRolloutPaths(codexHome)
  rolloutWalks.set(codexHome, { at: now, paths })
  return paths
}

const historyByTailer = new WeakMap<object, SessionHistory>()

/**
 * A project's one listing, made on first use from its tailer's hooks and kept for the tailer's life, so its
 * file readings are shared by the palette's title search (router.ts) and transcript search
 * (transcript-search.ts). A tailer without the hooks has no history.
 */
export function sessionHistoryOf(tailer: { historySources?: () => SessionHistorySources; ownedIds?: () => ReadonlySet<string> }): SessionHistory | undefined {
  const { historySources, ownedIds } = tailer
  if (!historySources || !ownedIds) return undefined
  let history = historyByTailer.get(tailer)
  if (!history) {
    history = createSessionHistory({ sources: () => historySources.call(tailer), ownedIds: () => ownedIds.call(tailer) })
    historyByTailer.set(tailer, history)
  }
  return history
}

/** Newest first, then by id, so a page boundary is a total order. */
export function newestFirst(a: Pick<HistorySession, "modifiedMs" | "id">, b: Pick<HistorySession, "modifiedMs" | "id">): number {
  return b.modifiedMs - a.modifiedMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

/** The board's title rule (board.ts foreignThreadView), from what the head and tail said. */
export function sessionOf(id: string, backend: "claude" | "codex", path: string, modifiedMs: number, ownName: string | undefined, firstUserText: string | undefined): HistorySession {
  const name = ownName?.trim() || undefined
  return {
    id,
    backend,
    path,
    modifiedMs,
    title: name ?? (firstUserText ? fallbackTitle(firstUserText) : undefined) ?? `Session ${id.slice(0, 8)}`,
    titleAuto: name === undefined,
  }
}

/** The outside sessions of a project that its board does not show, which is what the palette searches. None
 *  for a tailer without a history, or one that cannot be read. */
export async function offBoardSessions(tailer: (Parameters<typeof sessionHistoryOf>[0] & { foreignIds(): string[] }) | undefined): Promise<HistorySession[]> {
  const history = tailer && sessionHistoryOf(tailer)
  if (!history) return []
  const sessions = await history.list()
  const shown = new Set(tailer.foreignIds())
  return sessions.filter((s) => !shown.has(s.id))
}

/**
 * The page of `sessions` (newest first) whose title holds every word of `query`, strictly after
 * `before`, at most `limit`; `next` is where the following page starts.
 */
export function searchHistory<S extends HistorySession>(
  sessions: readonly S[],
  query: string,
  limit: number,
  before: SessionSearchCursor | undefined,
): { sessions: S[]; next?: SessionSearchCursor } {
  const out: S[] = []
  for (const s of sessions) {
    if (before && newestFirst({ modifiedMs: before.at, id: before.id }, s) >= 0) continue
    if (!matchesEveryWord(s.title, query)) continue
    if (out.length === limit) {
      const last = out.at(-1)!
      return { sessions: out, next: { at: last.modifiedMs, id: last.id } }
    }
    out.push(s)
  }
  return { sessions: out }
}

// ── reading one file ───────────────────────────────────────────────────────────────────────────────

/** A Claude transcript's head (dispatch sentinel, opening turn) and tail (newest ai-title). */
export async function readClaudeTranscript(path: string, id: string, size: number): Promise<Omit<FileReading, "size" | "mtimeMs">> {
  const head = await readRange(path, 0, Math.min(size, HEAD_BYTES))
  // The same head the tailer's scan asks (tailer.ts frizzDispatched): a transcript naming its own scratch
  // directory is a Frizz thread whose row is gone, never the operator's terminal.
  if (headNamesOwnScratch(head.toString("utf8"), id)) return { excluded: true }
  const state = newTailState(id, id, path, true)
  await foldLines(path, size, head, (line) => {
    const rec = parseLine(line)
    if (rec) applyRecord(state, rec)
    return state.firstUserText !== undefined
  })
  // The tail is where the newest name is (the whole file, when it is small); the head stands in for a
  // session that stopped naming itself early, with the names the opening fold passed on the way.
  const tailStart = Math.max(0, size - TITLE_TAIL_BYTES)
  // The head is the tail only when it holds the whole file. A file a little past the head still has
  // records the head never read, and the newest name can be among them.
  const tail = head.length >= size ? head : await readRange(path, tailStart, size - tailStart)
  const aiTitle = lastAiTitle(tail.toString("utf8")) ?? lastAiTitle(head.toString("utf8")) ?? state.aiTitle
  return { excluded: false, aiTitle, firstUserText: state.firstUserText }
}

/** A Codex rollout's line 1 (whose project, whose child) and its opening turn. */
export async function readCodexRollout(path: string, size: number, cwds: ReadonlySet<string>): Promise<Omit<FileReading, "size" | "mtimeMs">> {
  const head = await readRange(path, 0, Math.min(size, FOREIGN_ROLLOUT_HEAD_BYTES))
  const nl = head.indexOf(10)
  const meta = parseSessionMeta(head.toString("utf8", 0, nl === -1 ? head.length : nl))
  if (!isOperatorRollout(meta, cwds)) return { excluded: true, metaRead: meta !== undefined }
  const state: TailState = newTailState("", "", path, true)
  await foldLines(path, size, head, (line) => {
    for (const ev of parseCodexLine(line)) applyEvent(state, ev)
    return state.firstUserText !== undefined
  })
  return { excluded: false, firstUserText: state.firstUserText }
}

/** The text of the last `ai-title` record among `text`'s whole lines, if any. */
export function lastAiTitle(text: string): string | undefined {
  let found: string | undefined
  for (const line of text.split("\n")) {
    if (!line.includes('"ai-title"')) continue
    try {
      const rec = JSON.parse(line) as { type?: unknown; aiTitle?: unknown }
      if (rec.type === "ai-title" && typeof rec.aiTitle === "string" && rec.aiTitle.trim()) found = rec.aiTitle.trim()
    } catch {
      // a torn first or last line of a window, or a malformed record
    }
  }
  return found
}

/**
 * Hand `visit` each whole line from the top of the file until it returns true, reading on past `head`
 * in HEAD_BYTES steps up to OPENING_MAX_BYTES. Lines are cut on the newline BYTE and decoded whole, so a
 * character split across two reads is never torn.
 */
async function foldLines(path: string, size: number, head: Buffer, visit: (line: string) => boolean): Promise<void> {
  let pending = head
  let readBytes = head.length
  for (;;) {
    const atEnd = readBytes >= size
    let from = 0
    for (let nl = pending.indexOf(10); nl !== -1; nl = pending.indexOf(10, from)) {
      const line = pending.toString("utf8", from, nl)
      from = nl + 1
      if (line.trim() && visit(line)) return
    }
    pending = pending.subarray(from)
    if (atEnd) {
      if (pending.length) visit(pending.toString("utf8"))
      return
    }
    if (readBytes >= OPENING_MAX_BYTES) return
    const more = await readRange(path, readBytes, Math.min(HEAD_BYTES, size - readBytes))
    if (!more.length) return
    readBytes += more.length
    pending = Buffer.concat([pending, more])
  }
}

async function readRange(path: string, start: number, length: number): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0)
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(path, "r")
    const buf = Buffer.allocUnsafe(length)
    const { bytesRead } = await handle.read(buf, 0, length, start)
    return buf.subarray(0, bytesRead)
  } catch {
    return Buffer.alloc(0)
  } finally {
    await handle?.close().catch(() => {})
  }
}

async function eachLimited<T>(items: readonly T[], run: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const worker = async () => {
    while (next < items.length) await run(items[next++]!)
  }
  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, items.length) }, worker))
}
