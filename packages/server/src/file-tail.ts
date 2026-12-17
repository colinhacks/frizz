import { readSync } from "node:fs"

// THE NEWEST RECORD OF A GROWING FILE, read from its end a window at a time.
//
// A reader that wants the newest record of a transcript (how full a child's context is, the model it ran)
// read the whole file each time it was asked, and it is asked on every poll of a drawer: a block a little
// bigger than the last, every 2.5s, which macOS keeps counted against the process once freed
// (plans/server-memory-2026-12.md). The windows here come from one fixed ladder of sizes, so the allocator
// hands the same blocks back, and a read stops at the first window that holds the answer.
const TAIL_WINDOWS = [256 * 1024, 2 * 1024 * 1024, 16 * 1024 * 1024, 64 * 1024 * 1024]

/**
 * Scan the last bytes of `fd` (`size` long) for `scan`'s answer, newest window first: 256 KB, then 2 MB,
 * 16 MB and 64 MB, never further back than `max`. A window that does not reach the file's start drops its
 * first line, which it cut. An answer ends the scan when `final` accepts it (any answer, by default);
 * otherwise a wider window is tried, and the widest one's answer stands.
 */
export function scanFileTail<T>(
  fd: number,
  size: number,
  scan: (text: string) => T | undefined,
  opts: { max?: number; final?: (answer: T) => boolean } = {},
): T | undefined {
  const max = opts.max ?? TAIL_WINDOWS[TAIL_WINDOWS.length - 1]!
  const windows = [...TAIL_WINDOWS.filter((w) => w < max), max]
  let answer: T | undefined
  for (const window of windows) {
    const start = Math.max(0, size - window)
    const buf = Buffer.allocUnsafe(window)
    let filled = 0
    while (filled < size - start) {
      const n = readSync(fd, buf, filled, size - start - filled, start + filled)
      if (n === 0) break
      filled += n
    }
    let text = buf.toString("utf8", 0, filled)
    if (start > 0) text = text.slice(text.indexOf("\n") + 1)
    answer = scan(text)
    if (start === 0 || (answer !== undefined && (opts.final?.(answer) ?? true))) return answer
  }
  return answer
}
