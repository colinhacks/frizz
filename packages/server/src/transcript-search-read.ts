import { closeSync, fstatSync, openSync, readFileSync, readSync } from "node:fs"
import { StringDecoder } from "node:string_decoder"
import { promptSpawner, sentByAnotherAgent, type TranscriptMessage } from "@frizz/shared"
import { fileKeyOf } from "./file-key.ts"
import { createBackendTranscriptFold, decompressCodexRollout, projectCodexTranscript } from "./transcript.ts"
import type { IndexedFile, IndexSource, SearchRow } from "./transcript-search-index.ts"

// READING A TRANSCRIPT FOR THE SEARCH INDEX (transcript-search-index.ts), through the same fold the thread's
// page is drawn from (createBackendTranscriptFold), so a message is searchable exactly when, and as, the
// board shows it: one reader for every harness, and no second reading of what counts as a human turn.

/** Bytes decoded and folded at once; between windows the reader hears a stop. */
const READ_WINDOW = 8 * 1024 * 1024

/** The messages of a projected transcript a search should find, as the board draws them. */
export function searchableRows(messages: readonly TranscriptMessage[]): SearchRow[] {
  const rows: SearchRow[] = []
  for (const m of messages) {
    // A divider (a wake, a rest, a compaction) and an agent's reasoning are not what anyone said.
    if (m.kind) continue
    if (m.role === "user") {
      // A wake is Frizz talking, and a queued send has not been delivered yet.
      if (m.wake || m.queued) continue
      const text = (m.displayText ?? m.text).trim()
      // What another agent sent in, a steer or the prompt it started the thread with, is an agent's words.
      const role = sentByAnotherAgent(m) || promptSpawner(m.text) ? "agent" : "human"
      if (text) rows.push({ ...(m.sourceId ? { sourceId: m.sourceId } : {}), role, ...(m.at ? { at: m.at } : {}), text })
      continue
    }
    const text = m.text.trim()
    if (text) rows.push({ ...(m.sourceId ? { sourceId: m.sourceId } : {}), role: "agent", ...(m.at ? { at: m.at } : {}), text })
  }
  return rows
}

/**
 * Read one source's file whole and project it to searchable rows. `pause` runs between windows, so the
 * caller can let other work in; a file that changes identity while it is read throws, and is read again
 * on the next pass.
 */
export async function readSearchableRows(source: Pick<IndexSource, "backend" | "path" | "prefix">, pause: () => Promise<void> = async () => {}): Promise<{ rows: SearchRow[]; file: Omit<IndexedFile, "indexedAtMs"> }> {
  const fd = openSync(source.path, "r")
  try {
    const st = fstatSync(fd)
    const file = { fileKey: fileKeyOf(st), size: st.size, mtimeMs: st.mtimeMs }
    // A cold Codex rollout is compressed and never grows: read whole, as the page reads it.
    if (source.backend === "codex" && source.path.endsWith(".zst")) {
      const raw = decompressCodexRollout(st.size, () => readFileSync(fd))
      return { rows: searchableRows(projectCodexTranscript(raw, source.prefix)), file }
    }
    const fold = createBackendTranscriptFold(source.backend, source.prefix)
    const decoder = new StringDecoder("utf8")
    const buf = Buffer.allocUnsafe(Math.min(READ_WINDOW, Math.max(1, st.size)))
    let at = 0
    while (at < st.size) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, st.size - at), at)
      if (n === 0) break
      at += n
      const chunk = decoder.write(buf.subarray(0, n))
      if (chunk) fold.ingest(chunk)
      if (at < st.size) await pause()
    }
    const rest = decoder.end()
    if (rest) fold.ingest(rest)
    fold.finalize()
    const after = fstatSync(fd)
    if (fileKeyOf(after) !== file.fileKey || after.size < st.size) {
      // Coded like a system error, so the reader leaves the file as it was and reads it again next pass.
      throw Object.assign(new Error("transcript changed while it was being indexed"), { code: "TRANSCRIPT_CHANGED" })
    }
    return { rows: searchableRows(fold.allMessages()), file }
  } finally {
    closeSync(fd)
  }
}
