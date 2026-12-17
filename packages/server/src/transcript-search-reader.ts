import { statSync } from "node:fs"
import { setPriority } from "node:os"
import { fileKeyOf } from "./file-key.ts"
import { openTranscriptIndex, type IndexSource } from "./transcript-search-index.ts"
import { readSearchableRows } from "./transcript-search-read.ts"

// THE PROCESS THAT READS TRANSCRIPTS INTO THE SEARCH INDEX, started by the search daemon
// (transcript-search-daemon.ts) for one batch of changed files and gone when the batch is read.
//
// Reading a transcript means folding all of it, and a fold of the biggest ones holds a few hundred MB while
// it runs. A process that had done that idled at about 420 MB however much was collected after (the first
// build of a machine with 17 GB of transcripts, 2026-12-17), against 30 MB for one that only answers
// queries. So the reading is done here, and the memory goes back to the system when this process exits.
//
// It writes each file's rows as it finishes it, so a batch cut short (a stop, a crash) keeps what it read.
// It never deletes a file's rows for failing to read it: what a thread said stays findable until the
// file reads again.

export type ReaderRequest =
  | { type: "read"; sources: IndexSource[] }
  /** Finish the file in hand and exit: the daemon has a newer list to start from. */
  | { type: "stop" }

export type ReaderReply =
  /** About to read this source: if the process dies now, this file is what killed it. */
  | { type: "reading"; key: string }
  | { type: "log"; message: string }

const send = (reply: ReaderReply): void => {
  if (process.connected) process.send?.(reply)
}

function main(): void {
  const dbPath = process.argv[2]
  // A throw, as the other daemons' guards do: the artifact test reads the stack to know node ran this file.
  if (!dbPath || !process.send) throw new Error("transcript search reader started without its index path and an IPC channel")
  try {
    setPriority(10)
  } catch {
    // inherited from the daemon already, or not permitted
  }
  const index = openTranscriptIndex(dbPath)
  let stopped = false
  // Between two windows of a file, so a stop or a disconnect is heard mid-file.
  const pause = () => new Promise<void>((resolve) => setImmediate(resolve))

  async function read(sources: IndexSource[]): Promise<void> {
    for (const source of sources) {
      if (stopped || !process.connected) break
      send({ type: "reading", key: source.key })
      const indexedAtMs = Date.now()
      try {
        const { rows, file } = await readSearchableRows(source, pause)
        index.replace(source, rows, { ...file, indexedAtMs })
      } catch (error) {
        const message = `could not index ${source.path}: ${error instanceof Error ? error.message : String(error)}`
        // A coded error is about this moment (no file descriptor to spare, the index locked, the file
        // rewritten as it was read): the file is left as it was, and read again on the next pass.
        if (typeof (error as { code?: unknown } | null)?.code === "string") {
          send({ type: "log", message: `${message}; trying again on the next pass` })
          continue
        }
        // The file itself does not read. Recorded as read, so it is not read again every minute, with what
        // it said before kept searchable; it is tried again when it changes.
        try {
          const st = statSync(source.path)
          index.stamp(source, { fileKey: fileKeyOf(st), size: st.size, mtimeMs: st.mtimeMs, indexedAtMs })
        } catch {
          // gone meanwhile
        }
        send({ type: "log", message })
      }
    }
  }

  const exit = (code: number) => {
    try {
      index.close()
    } finally {
      process.exit(code)
    }
  }
  process.on("message", (request: ReaderRequest) => {
    if (request.type === "stop") stopped = true
    else if (request.type === "read") {
      read(request.sources).then(
        () => exit(0),
        (error) => {
          send({ type: "log", message: `reading stopped: ${error instanceof Error ? error.stack ?? error.message : String(error)}` })
          exit(1)
        },
      )
    }
  })
  process.on("disconnect", () => exit(0))
  process.on("SIGTERM", () => exit(0))
}

main()
