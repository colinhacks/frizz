import { pbkdf2 } from "node:crypto"
import { availableParallelism } from "node:os"

/**
 * Keep libuv's thread pool from freezing on macOS: https://github.com/libuv/libuv/issues/5280.
 *
 * macOS loses every thread asleep on a condition variable once one of them has slept through 2^23 (8.4
 * million) waits of the others: no later signal wakes any of them. libuv's pool sleeps on one such variable,
 * and work that comes one job at a time can leave one of its threads asleep the whole while. The process then
 * looks alive, its event loop turning and its requests answered, while every signature, async file read and
 * DNS lookup waits forever. `process.exit()` waits on the same threads, so it cannot stop either.
 *
 * frizz-dev gets there within a day: its update probe reads the checkout in about 5,500 such jobs, as often
 * as every 5s while a tab is open. On 2026-12-31 a board lost its frizz.sh connection that way.
 *
 * So now and then every thread is handed a job at the same moment, which takes each of them out of that sleep.
 * On macOS 27.2 a pool of four stopped answering after 9 million waits, and one treated this way still
 * answered after 18 million. Once libuv limits the sleep itself, this file can go.
 */

/** 8.4 million jobs take a pool at full speed over a minute, so no sleep outlasts a few of these. */
const EVERY_MS = 20_000
/** A millisecond or two: long enough that no thread finishes its job in time to take another's. */
const ROUNDS = 5_000

export interface ThreadPoolOptions {
  /** Where the one line about a pool that stopped answering goes. */
  warn: (message: string) => void
  /** Test seams. */
  platform?: NodeJS.Platform
  everyMs?: number
  job?: (done: () => void) => void
}

export function keepThreadPoolAwake(options: ThreadPoolOptions): { stop(): void } {
  if ((options.platform ?? process.platform) !== "darwin") return { stop: () => {} }
  const everyMs = options.everyMs ?? EVERY_MS
  const job = options.job ?? ((done) => pbkdf2("", "", ROUNDS, 32, "sha256", done))
  // At least a job a thread. nub sizes the pool to the machine, and more jobs than threads costs nothing.
  const jobs = Math.max(availableParallelism(), Number(process.env.UV_THREADPOOL_SIZE) || 4)
  let waiting = 0
  let missed = 0
  const timer = setInterval(() => {
    if (waiting > 0) {
      if (++missed === 1) options.warn(`the thread pool has not answered for ${Math.round(everyMs / 1000)}s: file reads, signatures and DNS lookups are waiting. If this goes on, restart Frizz`)
      return
    }
    missed = 0
    waiting = jobs
    for (let i = 0; i < jobs; i++) job(() => { waiting-- })
  }, everyMs)
  timer.unref()
  return { stop: () => clearInterval(timer) }
}
