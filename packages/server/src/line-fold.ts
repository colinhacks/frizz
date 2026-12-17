// ── A transcript projector fed a file a chunk at a time ─────────────────────────────────────────────
// The Codex, ACP, OpenCode and Antigravity projectors were written as one pass over `raw.split("\n")`,
// and so every read of one of those threads read its whole file and projected it again: a Buffer the
// size of the file, a string up to twice that, and the whole projection, on every push of a subscribed
// thread, about once a second while it worked. A Codex rollout reaches 270 MB here. Each read asks the
// allocator for a block a little bigger than the last one, and macOS keeps the freed blocks, dirty and
// counted against the process, about 64 of them: the live server's footprint ran to 115-211 GB on
// 2026-12-16, and a process that never held more than 170 MB live reached 10.5 GB this way in a test
// (plans/server-memory-2026-12.md).
//
// So a projector is now a handler for one line at a time, and this frames the lines. Fed the whole file
// at once it calls the handler exactly as the old loop did: every "\n"-separated segment, blank ones
// included, with the byte offset it starts at and its index. Fed the file in pieces as it grows, it makes
// the same calls in the same order, so a retained fold that has read the file in pieces holds what one
// pass over all of it would.
//
// The one piece a pass over a whole file sees that a fold cannot yet is the last line when its newline
// has not landed. A pass projects it as it stands. This projects it as soon as it is a complete record
// (it parses), the same rule the Claude fold uses (tryConsumePartial), and then counts its newline when
// it arrives. Should a line already projected turn out to go on (a writer that wrote a record in two
// pieces and the first parsed alone), the fold says so through `stale()`, and its owner folds the file
// again from the start.

import { detached } from "./detached-string.ts"

/** One complete line: its text, the byte offset it starts at, and its index among the file's lines. */
export type LineHandler = (line: string, byteOffset: number, index: number) => void

export interface LineFramer {
  /** The next decoded piece of the file, in order. */
  ingest(chunk: string): void
  /** The end of a one-shot pass: the last line is handled as it stands, as `split("\n")` would. */
  finalize(): void
  /** Bytes taken in so far: the start of the line still open plus what has arrived of it. */
  consumedBytes(): number
  /** True once a line handled before its newline arrived has since grown: what was handled was not it. */
  stale(): boolean
}

// A line that is still open is held as its pieces and joined once, when its newline arrives: joining it
// piece by piece would copy it again for every piece, in blocks of growing size.
export function createLineFramer(handle: LineHandler, isComplete: (line: string) => boolean): LineFramer {
  let parts: string[] = []
  let partsBytes = 0
  let offset = 0 // byte offset of the open line's first byte
  let index = 0 // index of the open line
  // The open line, when it was handled before its newline came: what was handled, to compare at the end.
  let handledEarly: string | undefined
  let diverged = false

  const finishOpenLine = (tail: string): void => {
    const line = parts.length === 0 ? tail : parts.join("") + tail
    parts = []
    partsBytes = 0
    if (handledEarly !== undefined) {
      if (line !== handledEarly) diverged = true
      handledEarly = undefined
    } else {
      handle(line, offset, index)
    }
    offset += Buffer.byteLength(line) + 1
    index++
  }

  const holdOpenLine = (piece: string): void => {
    if (piece === "") return
    // Detached, so the open line never keeps the whole decoded chunk it was cut from.
    parts.push(detached(piece))
    partsBytes += Buffer.byteLength(piece)
    if (handledEarly !== undefined || diverged) return
    // A complete record ends in a closing brace; only then is it worth joining the pieces to try it.
    if (!piece.trimEnd().endsWith("}")) return
    const line = parts.length === 1 ? parts[0]! : parts.join("")
    if (parts.length > 1) parts = [line]
    if (isComplete(line)) {
      handle(line, offset, index)
      handledEarly = line
    }
  }

  return {
    ingest(chunk: string): void {
      if (chunk === "") return
      let from = 0
      let nl = chunk.indexOf("\n")
      if (nl === -1) {
        if (handledEarly !== undefined) {
          // More bytes on a line already handled, before its newline: it was not the whole line after all.
          diverged = true
          handledEarly = undefined
        }
        holdOpenLine(chunk)
        return
      }
      finishOpenLine(chunk.slice(0, nl))
      from = nl + 1
      while ((nl = chunk.indexOf("\n", from)) !== -1) {
        const line = chunk.slice(from, nl)
        handle(line, offset, index)
        offset += Buffer.byteLength(line) + 1
        index++
        from = nl + 1
      }
      holdOpenLine(chunk.slice(from))
    },
    finalize(): void {
      if (handledEarly !== undefined) return
      const line = parts.join("")
      parts = []
      partsBytes = 0
      handle(line, offset, index)
      offset += Buffer.byteLength(line)
      index++
    },
    consumedBytes: () => offset + partsBytes,
    stale: () => diverged,
  }
}

/** Whether a line is one whole JSON value: the test for handling the last line before its newline. */
export function isWholeJsonLine(line: string): boolean {
  try {
    JSON.parse(line)
    return true
  } catch {
    return false
  }
}
