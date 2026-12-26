import { spawn, type ChildProcess } from "node:child_process"
import { statSync, type Stats } from "node:fs"
import { setPriority } from "node:os"
import { resolveDetachedDaemonEntry } from "./detached-daemons.ts"
import { fileKeyOf } from "./file-key.ts"
import { openTranscriptIndex, type IndexSource, type MessageSearch } from "./transcript-search-index.ts"
import type { ReaderReply, ReaderRequest } from "./transcript-search-reader.ts"

// THE PROCESS THAT KEEPS THE TRANSCRIPT SEARCH INDEX (transcript-search.ts starts it while
// Settings.transcriptSearch is on). The server sends it the list of transcripts to cover (`sync`) about
// once a minute and asks it queries (`search`). It exits when the server's channel closes.
//
// It answers queries and works out which files changed, and leaves the reading to a process of its own
// (transcript-search-reader.ts) started for each batch and gone when the batch is read. Reading folds
// whole transcripts, some of a few hundred MB, and a process that had done it idled at about 420 MB
// however much was collected; this one never loads the fold, and idles at about 30 MB (2026-12-17).
// Only one of the two writes at a time: this one drops the rows of files that went away, and only while
// no reader runs.

export type DaemonRequest =
  /** `seq` numbers the list, so the server can tell which pass covered it. */
  | { type: "sync"; seq: number; projects: string[]; sources: IndexSource[] }
  | { type: "search"; id: number; query: string; projects: string[]; limit: number; offset?: number }

export type DaemonReply =
  | { type: "ready" }
  | { type: "result"; id: number; search?: MessageSearch; error?: string }
  /** After each pass: how many sources the index holds, how many it still has to read, and the `seq` of
   *  the list it covered (lists sent while it ran are covered by a later pass). */
  | { type: "progress"; seq: number; sources: number; messages: number; pending: number; indexed: number }
  | { type: "log"; message: string }

/** A file written within this long is still being written: it is read again only every BUSY_REINDEX_MS. */
export const BUSY_WINDOW_MS = 30_000
export const BUSY_REINDEX_MS = 5 * 60_000

const send = (reply: DaemonReply): void => {
  if (process.connected) process.send?.(reply)
}

function main(): void {
  const dbPath = process.argv[2]
  // A throw, as the other daemons' guards do: the artifact test reads the stack to know node ran this file.
  if (!dbPath || !process.send) throw new Error("transcript search daemon started without its index path and an IPC channel")
  // Background work: the first build reads every transcript on the machine, and the agents come first.
  // The reader inherits it.
  try {
    setPriority(10)
  } catch {
    // not permitted here; it runs at the server's priority
  }
  const index = openTranscriptIndex(dbPath)
  const readerEntry = resolveDetachedDaemonEntry(import.meta.url, "transcript-search-reader")
  // From source, the reader's imports reach .sql files, and nothing else it inherits is sure to load them
  // (dev-bootstrap.ts). In a bundle they are compiled in.
  const readerFlags = readerEntry.endsWith(".ts") ? [`--import=${new URL("../../../scripts/sql-imports.mjs", import.meta.url).href}`] : []
  let latest: Extract<DaemonRequest, { type: "sync" }> | undefined
  let working = false
  let reader: ChildProcess | undefined

  /**
   * Read `due` in a reader process, newest first. Resolves when it exits, with how many it finished. A
   * reader that dies in a file (out of memory on a huge one, say) leaves that file recorded as read, its
   * messages from before kept, so the next pass does not die in it again; it is tried again when it changes.
   */
  function readInChild(due: Array<{ source: IndexSource; st: Stats }>): Promise<number> {
    return new Promise((resolve) => {
      const byKey = new Map(due.map((d) => [d.source.key, d]))
      let inHand: string | undefined
      let started = 0
      const child = spawn(process.execPath, [...readerFlags, readerEntry, dbPath], { stdio: ["ignore", "ignore", "inherit", "ipc"] })
      reader = child
      child.on("message", (reply: ReaderReply) => {
        if (reply.type === "reading") {
          inHand = reply.key
          started++
        } else if (reply.type === "log") send({ type: "log", message: reply.message })
      })
      child.on("error", (error) => send({ type: "log", message: `could not start the transcript reader: ${error.message}` }))
      child.on("exit", (code, signal) => {
        reader = undefined
        const failed = code !== 0 && signal !== "SIGTERM"
        const dead = failed && inHand ? byKey.get(inHand) : undefined
        if (dead) {
          index.stamp(dead.source, { fileKey: fileKeyOf(dead.st), size: dead.st.size, mtimeMs: dead.st.mtimeMs, indexedAtMs: Date.now() })
          send({ type: "log", message: `the transcript reader died in ${dead.source.path} (${signal ?? `exit ${code}`}); left out until it changes` })
        }
        // The file in hand when it ended normally was finished; one it died in was not.
        resolve(failed ? Math.max(0, started - 1) : started)
      })
      child.send({ type: "read", sources: due.map((d) => d.source) } satisfies ReaderRequest)
    })
  }

  async function pass(sync: Extract<DaemonRequest, { type: "sync" }>): Promise<void> {
    const known = index.sources()
    const covered = new Set(sync.projects)
    const wanted = new Set(sync.sources.map((s) => s.key))
    // A thread or session its project no longer lists. A project the server did not send is left alone:
    // it is closed, not gone, and its rows are still good the next time it opens.
    index.remove([...known.values()].filter((s) => covered.has(s.projectId) && !wanted.has(s.key)).map((s) => s.key))

    const now = Date.now()
    const due: Array<{ source: IndexSource; st: Stats }> = []
    for (const source of sync.sources) {
      let st: Stats
      try {
        st = statSync(source.path)
      } catch {
        // No file yet, or not under this name any more: a Codex rollout is compressed to `.zst` in place,
        // and the server learns the new name a while later. Its rows stay until then, or until its project
        // stops listing it.
        continue
      }
      const had = known.get(source.key)
      const same = had && had.path === source.path && had.fileKey === fileKeyOf(st) && had.size === st.size && had.mtimeMs === st.mtimeMs
      if (same) continue
      if (had?.indexedAtMs !== undefined && now - st.mtimeMs < BUSY_WINDOW_MS && now - had.indexedAtMs < BUSY_REINDEX_MS) continue
      due.push({ source, st })
    }
    // Newest first, so what was said today is searchable before last year's backlog is read.
    due.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs)
    const indexed = due.length ? await readInChild(due) : 0
    send({ type: "progress", seq: sync.seq, ...index.stats(), pending: due.length - indexed, indexed })
  }

  async function work(): Promise<void> {
    if (working) return
    working = true
    try {
      while (latest) {
        const sync = latest
        latest = undefined
        await pass(sync)
      }
    } finally {
      working = false
    }
  }

  process.on("message", (request: DaemonRequest) => {
    if (request.type === "sync") {
      latest = request
      // A newer list: the reader finishes the file in hand, and the next pass starts over from this one.
      if (reader?.connected) reader.send({ type: "stop" } satisfies ReaderRequest)
      void work().catch((error) => send({ type: "log", message: `indexing stopped: ${error instanceof Error ? error.stack ?? error.message : String(error)}` }))
      return
    }
    if (request.type === "search") {
      try {
        send({ type: "result", id: request.id, search: index.search(request.query, { projects: request.projects, limit: request.limit, offset: request.offset }) })
      } catch (error) {
        send({ type: "result", id: request.id, error: error instanceof Error ? error.message : String(error) })
      }
    }
  })
  let exiting = false
  const exit = () => {
    if (exiting) return
    exiting = true
    const close = () => {
      try {
        index.close()
      } finally {
        process.exit(0)
      }
    }
    // The reader goes first, so nothing writes the index once this process is gone (the server deletes it
    // when search is switched off).
    const child = reader
    if (!child || child.exitCode !== null || child.signalCode !== null) return close()
    child.once("exit", close)
    child.kill("SIGTERM")
    setTimeout(() => child.kill("SIGKILL"), 2000).unref()
  }
  process.on("disconnect", exit)
  process.on("SIGTERM", exit)
  send({ type: "ready" })
}

main()
