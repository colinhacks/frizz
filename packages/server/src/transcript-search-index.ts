import { Database } from "./sqlite.ts"
import type { TranscriptBackend } from "./transcript.ts"

// THE MESSAGE INDEX BEHIND TRANSCRIPT SEARCH (Settings.transcriptSearch, 2026-12-17): what the human and the
// agents wrote in every thread, in a SQLite full-text table, so the command palette and `frizzctl search`
// can find a thread by something said in it rather than by its title.
//
// WHY AN INDEX AND NOT A SCAN. This machine's transcripts were 21.8 GB in 3,567 files on 2026-12-17.
// ripgrep reads them all in about a second when they are cached, but what it finds is mostly not
// conversation: a phrase from the operator's global instructions matched 3,552 of them, because every
// transcript records the instructions it was sent, and most of the rest of the bytes are tool output.
// The words people and agents actually wrote were under 1% of it (165k messages, 199 MB). An FTS5 table
// over those answered a ranked query in 8-25 ms, against about 450 ms for a scan of the same 199 MB.
//
// ONLY THE CONVERSATION: a human message as the board draws it (its displayText, so a dispatch's
// preamble is left out), an agent's prose, never a wake, a queued send, a tool call or its result, or
// reasoning (searchableRows below). Words are matched by prefix in any order, case and accents ignored
// (ftsQuery). Text INSIDE a word (`eychain` in `keychain`) is not: a trigram index would find it, at about
// as much again in size and five times the build.
//
// A DERIVED CACHE in a file of its own beside Frizz's database, so it is never migrated: a schema change
// bumps SCHEMA_VERSION and the file is rebuilt from the transcripts, and turning the setting off deletes it.
// Only the indexing process writes it (transcript-search-daemon.ts); the server asks that process.

// 2 (2026-12-22): a message another agent sent in was indexed as the human's.
export const SCHEMA_VERSION = 2

/** One transcript the index covers: a thread of a project, or an outside session of one. */
export interface IndexSource {
  /** `<project id>\0<slug>`: unique across projects, since a slug is unique only within one. */
  key: string
  projectId: string
  /** The thread's id on its project's board (an outside session's is its session id). */
  slug: string
  kind: "thread" | "outside"
  backend: TranscriptBackend
  path: string
  /** The fold's identity prefix, `<backend>:<native id>`, which the projected messages' sourceIds carry. */
  prefix: string
}

export function sourceKey(projectId: string, slug: string): string {
  return `${projectId}\0${slug}`
}

/** One searchable message. */
export interface SearchRow {
  sourceId?: string
  role: "human" | "agent"
  at?: string
  text: string
}

/** What the index last read of a source's file, to tell whether it changed since. */
export interface IndexedFile {
  fileKey: string
  size: number
  mtimeMs: number
  indexedAtMs: number
}

/** A message longer than this is indexed by its start: a pasted log or a generated report, never a sentence. */
export const MESSAGE_TEXT_CAP = 64 * 1024
/** How many of the best-ranked messages a query reads before grouping them by thread. */
const QUERY_MESSAGE_CAP = 2_000
/** Query words past this many are dropped. */
const QUERY_WORD_CAP = 12
/** Marks the snippet() function puts around a matched word, in the private use area so no transcript carries them. */
const MARK_OPEN = "\uE000"
const MARK_CLOSE = "\uE001"

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS source (
    id INTEGER PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
    project TEXT NOT NULL,
    slug TEXT NOT NULL,
    kind TEXT NOT NULL,
    backend TEXT NOT NULL,
    path TEXT NOT NULL,
    file_key TEXT,
    size INTEGER,
    mtime_ms REAL,
    indexed_at_ms INTEGER
  );
  CREATE INDEX IF NOT EXISTS source_project ON source(project);
  CREATE TABLE IF NOT EXISTS message (
    id INTEGER PRIMARY KEY,
    source INTEGER NOT NULL,
    source_id TEXT,
    role TEXT NOT NULL,
    at TEXT,
    text TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS message_source ON message(source);
  CREATE VIRTUAL TABLE IF NOT EXISTS message_fts USING fts5(
    text, content='message', content_rowid='id', tokenize='unicode61 remove_diacritics 2'
  );
  CREATE TRIGGER IF NOT EXISTS message_fts_insert AFTER INSERT ON message BEGIN
    INSERT INTO message_fts(rowid, text) VALUES (new.id, new.text);
  END;
  CREATE TRIGGER IF NOT EXISTS message_fts_delete AFTER DELETE ON message BEGIN
    INSERT INTO message_fts(message_fts, rowid, text) VALUES ('delete', old.id, old.text);
  END;
`

export interface MessageHit {
  key: string
  projectId: string
  slug: string
  kind: "thread" | "outside"
  backend: TranscriptBackend
  /** The best-matching message. */
  sourceId?: string
  role: "human" | "agent"
  at?: string
  /** A window of that message around the match, on one line, and where the matched words sit in it. */
  snippet: string
  marks: Array<[number, number]>
  /** How many of the thread's messages matched. */
  matches: number
  /** The newest matching message's time. */
  lastAt?: string
}

export interface MessageSearch {
  hits: MessageHit[]
  /** Threads matched in all, past the page too. */
  total: number
}

export interface TranscriptIndex {
  /** Every source the index holds, with what it last read of each. */
  sources(): Map<string, IndexSource & Partial<IndexedFile>>
  /** Replace a source's messages with `rows`, recording what was read. */
  replace(source: IndexSource, rows: readonly SearchRow[], file: IndexedFile): void
  /**
   * Record `file` as read and keep the messages already held: for a file that could not be read, which
   * stays searchable by what it said before and is tried again once it changes.
   */
  stamp(source: IndexSource, file: IndexedFile): void
  /** Forget sources and their messages. */
  remove(keys: Iterable<string>): void
  search(query: string, opts: { projects: readonly string[]; limit: number; offset?: number; nowMs?: number }): MessageSearch
  stats(): { sources: number; messages: number }
  close(): void
}

/** Open (or create) the index at `path`. A file written under another schema is emptied first. */
export function openTranscriptIndex(path: string): TranscriptIndex {
  const db = new Database(path)
  db.exec("PRAGMA journal_mode = WAL")
  db.exec("PRAGMA synchronous = NORMAL")
  // The daemon and its reader share the file, and an old daemon may still be closing it as a new one opens.
  db.exec("PRAGMA busy_timeout = 5000")
  db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
  const version = db.prepare("SELECT value FROM meta WHERE key = 'schema'").get() as { value: string } | undefined
  if (version && version.value !== String(SCHEMA_VERSION)) {
    db.exec("DROP TABLE IF EXISTS message_fts; DROP TABLE IF EXISTS message; DROP TABLE IF EXISTS source")
  }
  db.exec(SCHEMA)
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)").run(String(SCHEMA_VERSION))

  const insertMessage = db.prepare("INSERT INTO message (source, source_id, role, at, text) VALUES (?, ?, ?, ?, ?)")
  const deleteMessages = db.prepare("DELETE FROM message WHERE source = ?")
  const upsertSource = db.prepare(`
    INSERT INTO source (key, project, slug, kind, backend, path, file_key, size, mtime_ms, indexed_at_ms)
    VALUES (@key, @project, @slug, @kind, @backend, @path, @file_key, @size, @mtime_ms, @indexed_at_ms)
    ON CONFLICT(key) DO UPDATE SET project = excluded.project, slug = excluded.slug, kind = excluded.kind,
      backend = excluded.backend, path = excluded.path, file_key = excluded.file_key, size = excluded.size,
      mtime_ms = excluded.mtime_ms, indexed_at_ms = excluded.indexed_at_ms
    RETURNING id`)
  const sourceIdOf = db.prepare("SELECT id FROM source WHERE key = ?")
  const deleteSource = db.prepare("DELETE FROM source WHERE id = ?")

  const upsert = (source: IndexSource, file: IndexedFile): number =>
    (upsertSource.get({
      key: source.key, project: source.projectId, slug: source.slug, kind: source.kind, backend: source.backend, path: source.path,
      file_key: file.fileKey, size: file.size, mtime_ms: file.mtimeMs, indexed_at_ms: file.indexedAtMs,
    }) as { id: number }).id
  const replace = db.transaction((source: IndexSource, rows: readonly SearchRow[], file: IndexedFile) => {
    const id = upsert(source, file)
    deleteMessages.run(id)
    for (const row of rows) insertMessage.run(id, row.sourceId ?? null, row.role, row.at ?? null, row.text.slice(0, MESSAGE_TEXT_CAP))
  })

  const remove = db.transaction((keys: Iterable<string>) => {
    for (const key of keys) {
      const row = sourceIdOf.get(key) as { id: number } | undefined
      if (!row) continue
      deleteMessages.run(row.id)
      deleteSource.run(row.id)
    }
  })

  return {
    sources() {
      const out = new Map<string, IndexSource & Partial<IndexedFile>>()
      const rows = db.prepare("SELECT key, project, slug, kind, backend, path, file_key, size, mtime_ms, indexed_at_ms FROM source").all() as Array<{
        key: string; project: string; slug: string; kind: "thread" | "outside"; backend: TranscriptBackend; path: string
        file_key: string | null; size: number | null; mtime_ms: number | null; indexed_at_ms: number | null
      }>
      for (const r of rows) {
        out.set(r.key, {
          key: r.key, projectId: r.project, slug: r.slug, kind: r.kind, backend: r.backend, path: r.path, prefix: "",
          ...(r.file_key !== null ? { fileKey: r.file_key } : {}),
          ...(r.size !== null ? { size: r.size } : {}),
          ...(r.mtime_ms !== null ? { mtimeMs: r.mtime_ms } : {}),
          ...(r.indexed_at_ms !== null ? { indexedAtMs: r.indexed_at_ms } : {}),
        })
      }
      return out
    },
    replace: (source, rows, file) => replace(source, rows, file),
    stamp: (source, file) => void upsert(source, file),
    remove: (keys) => remove(keys),
    search: (query, opts) => searchIndex(db, query, opts),
    stats() {
      const sources = (db.prepare("SELECT count(*) AS n FROM source").get() as { n: number }).n
      const messages = (db.prepare("SELECT count(*) AS n FROM message").get() as { n: number }).n
      return { sources, messages }
    },
    close: () => db.close(),
  }
}

/**
 * The FTS5 query for what someone typed: every word a prefix, all of them required, in any order. Each is
 * quoted, so nothing typed is read as FTS5 syntax (`AND`, `-`, `"`, `*`, a column filter).
 *
 * SHORT WORDS ARE CHEAP OR DROPPED, because what costs is ranking every message a word matches. A word of
 * two letters matches whole words only (`ci`, `pr`): as a prefix, `th` matched 100k of this machine's 137k
 * messages and took 140 ms to rank, against 11 ms for `ci green`. A single letter is dropped. Undefined
 * when no word is left.
 */
export function ftsQuery(query: string): string | undefined {
  const words = (query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => word.length > 1).slice(0, QUERY_WORD_CAP)
  if (words.length === 0) return undefined
  return words.map((word) => (word.length > 2 ? `"${word}"*` : `"${word}"`)).join(" ")
}

/**
 * How a thread ranks: its best message's bm25 (negative; more negative is better), raised a little for
 * each further message that matched, and lowered as the thread ages, so a thread from this week outranks
 * an equally good match from last year.
 */
export function threadScore(bestRank: number, matches: number, lastAtMs: number | undefined, nowMs: number): number {
  const ageDays = lastAtMs === undefined ? 365 : Math.max(0, (nowMs - lastAtMs) / 86_400_000)
  return (bestRank * (1 + 0.25 * Math.log1p(matches - 1))) / (1 + ageDays / 60)
}

function searchIndex(db: Database, query: string, opts: { projects: readonly string[]; limit: number; offset?: number; nowMs?: number }): MessageSearch {
  const match = ftsQuery(query)
  if (!match || opts.projects.length === 0) return { hits: [], total: 0 }
  const placeholders = opts.projects.map(() => "?").join(", ")
  const rows = db.prepare(`
    SELECT f.rowid AS id, f.rank AS rank, m.source AS source, m.at AS at
    FROM message_fts f
    JOIN message m ON m.id = f.rowid
    JOIN source s ON s.id = m.source
    WHERE message_fts MATCH ? AND s.project IN (${placeholders})
    ORDER BY f.rank
    LIMIT ${QUERY_MESSAGE_CAP}`).all(match, ...opts.projects) as Array<{ id: number; rank: number; source: number; at: string | null }>

  // The best message of each thread, how many matched, and the newest of them.
  const bySource = new Map<number, { best: number; bestRank: number; matches: number; lastAtMs?: number; lastAt?: string }>()
  for (const r of rows) {
    const atMs = r.at ? Date.parse(r.at) : NaN
    const seen = bySource.get(r.source)
    if (!seen) {
      bySource.set(r.source, { best: r.id, bestRank: r.rank, matches: 1, ...(Number.isFinite(atMs) ? { lastAtMs: atMs, lastAt: r.at! } : {}) })
      continue
    }
    seen.matches++
    if (Number.isFinite(atMs) && (seen.lastAtMs === undefined || atMs > seen.lastAtMs)) {
      seen.lastAtMs = atMs
      seen.lastAt = r.at!
    }
  }
  const nowMs = opts.nowMs ?? Date.now()
  const ranked = [...bySource.entries()]
    .map(([source, g]) => ({ source, ...g, score: threadScore(g.bestRank, g.matches, g.lastAtMs, nowMs) }))
    .sort((a, b) => a.score - b.score || (b.lastAtMs ?? 0) - (a.lastAtMs ?? 0))
  const offset = Math.max(0, opts.offset ?? 0)
  const page = ranked.slice(offset, offset + opts.limit)

  const sourceRow = db.prepare("SELECT key, project, slug, kind, backend FROM source WHERE id = ?")
  const messageRow = db.prepare("SELECT source_id, role, at FROM message WHERE id = ?")
  // CAST, because node:sqlite binds every JS number as a REAL, and FTS5 ignores a rowid constraint it is
  // handed as one: the lookup then answers with the first match in the table, for every hit (measured).
  const snippetOf = db.prepare(`SELECT snippet(message_fts, 0, '${MARK_OPEN}', '${MARK_CLOSE}', '…', 24) AS s FROM message_fts WHERE message_fts MATCH ? AND rowid = CAST(? AS INTEGER)`)
  const hits: MessageHit[] = []
  for (const g of page) {
    const s = sourceRow.get(g.source) as { key: string; project: string; slug: string; kind: "thread" | "outside"; backend: TranscriptBackend } | undefined
    const m = messageRow.get(g.best) as { source_id: string | null; role: "human" | "agent"; at: string | null } | undefined
    if (!s || !m) continue
    const raw = (snippetOf.get(match, g.best) as { s: string } | undefined)?.s ?? ""
    const { text, marks } = unmark(raw)
    hits.push({
      key: s.key,
      projectId: s.project,
      slug: s.slug,
      kind: s.kind,
      backend: s.backend,
      ...(m.source_id ? { sourceId: m.source_id } : {}),
      role: m.role,
      ...(m.at ? { at: m.at } : {}),
      snippet: text,
      marks,
      matches: g.matches,
      ...(g.lastAt ? { lastAt: g.lastAt } : {}),
    })
  }
  return { hits, total: ranked.length }
}

/**
 * A snippet on one line, with the marks snippet() put around each matched word taken out and their places kept.
 * Bold markers and code backticks go too: a snippet is a line of plain text, and `**Fixed**` read as noise there.
 */
export function unmark(raw: string): { text: string; marks: Array<[number, number]> } {
  const marks: Array<[number, number]> = []
  let text = ""
  let open = -1
  for (const ch of raw.replace(/\*\*|`/g, "").replace(/\s+/g, " ").trim()) {
    if (ch === MARK_OPEN) open = text.length
    else if (ch === MARK_CLOSE) {
      if (open >= 0 && text.length > open) marks.push([open, text.length])
      open = -1
    } else text += ch
  }
  return { text, marks }
}
