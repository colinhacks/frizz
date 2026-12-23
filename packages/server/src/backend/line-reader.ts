// Bytes from a pipe or a socket, cut into lines.
//
// ONE COPY, because this runs in processes that serve many threads, and the obvious version (append to a string,
// look for a newline in all of it) reads a line of n chunks n times over: a 100 MB line held the agent host's one
// event loop for 16s, and every thread waited (2026-12-22). Here each chunk is read once. The obvious version
// also turned the bytes into text chunk by chunk, which breaks a character that falls across two of them.
import { StringDecoder } from "node:string_decoder"

/** `onLine` hears each line that is not blank, without the space around it. One longer than `maxBytes` is left
 *  out whole, never cut into half a message, and `onOverflow` hears of it once. */
export function lineReader(onLine: (line: string) => void, onOverflow: () => void = () => {}, maxBytes = Number.POSITIVE_INFINITY): (chunk: Buffer | string) => void {
  const decoder = new StringDecoder("utf8")
  let pieces: string[] = []
  let held = 0
  let skipping = false
  const hold = (piece: string): void => {
    if (skipping || !piece) return
    pieces.push(piece)
    held += Buffer.byteLength(piece)
    if (held <= maxBytes) return
    pieces = []
    skipping = true
    onOverflow()
  }
  return (chunk) => {
    const text = typeof chunk === "string" ? chunk : decoder.write(chunk)
    let from = 0
    for (let end = text.indexOf("\n"); end >= 0; end = text.indexOf("\n", from)) {
      hold(text.slice(from, end))
      from = end + 1
      const line = skipping ? "" : pieces.join("").trim()
      pieces = []
      held = 0
      skipping = false
      if (line) onLine(line)
    }
    hold(text.slice(from))
  }
}
