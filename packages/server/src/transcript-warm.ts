import { activeBandThread, queuedThread, type ThreadView } from "@frizz/shared"
import { log as frizzLog } from "./logging.ts"

// ── OPEN THREADS KEEP THEIR FOLD, SO A CLICK NEVER WAITS FOR ONE ───────────────────────────────────
//
// A thread's first open folds its whole transcript (transcript.ts catchUpTranscriptFold). On an idle
// machine that is under a second for 100 MB, but it is CPU, and the moment a person looks at a thread is
// often the moment its builds and tests have the machine: 51 MB took 5 seconds on a loaded one, just
// after a restart had emptied the cache (measured 2026-12-26). So the server folds the threads a person is
// likely to open next before they ask: the queue first, then the ones running.
//
// It is a pass repeated rather than one run at boot, because a restart is only one way to go cold. A fold
// unread for TRANSCRIPT_FOLD_IDLE_MS is dropped, a snoozed thread comes back to the queue, and a running
// one grows. A pass over threads already warm costs each one's lookup, a stat for most and a few
// milliseconds of directory reads for Codex, so the event loop comes round after every thread.

const WARM_PASS_EVERY_MS = 60_000
/** The pause after a fold is as long as the fold took, so a machine slow to fold is also asked less of. */
const WARM_MAX_GAP_MS = 5_000

export interface WarmBoard {
  board: { snapshot(): Promise<{ threads: readonly ThreadView[] }> }
  /** transcript.ts warmTranscriptFold, bound to this project. */
  warm: (slug: string) => Promise<boolean>
}

export interface TranscriptWarmDeps {
  /** Every open project, read afresh on each pass. */
  open: () => readonly WarmBoard[]
  /** Settles once the other projects are open (tenant-prime.ts); the first pass waits for it. */
  after?: Promise<unknown>
  delay?: (ms: number) => Promise<void>
  monotonicNow?: () => number
  log?: (message: string) => void
}

export interface TranscriptWarm {
  /** Resolves once stopped. Never rejects. */
  done: Promise<void>
  /** No thread is started on after this. A fold already under way finishes; it needs nothing a shutdown closes. */
  stop: () => void
}

export function startTranscriptWarm(deps: TranscriptWarmDeps): TranscriptWarm {
  const log = deps.log ?? ((message: string) => frizzLog.info("transcript", message))
  const now = deps.monotonicNow ?? (() => performance.now())
  let stopped = false
  let interrupt: (() => void) | undefined

  const delay = deps.delay ?? ((ms: number) => new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      interrupt = undefined
      resolve()
    }
    const timer = setTimeout(finish, ms)
    timer.unref?.()
    interrupt = finish
  }))

  const threadsToWarm = async (): Promise<Array<() => Promise<boolean>>> => {
    const queued: Array<() => Promise<boolean>> = []
    const running: Array<() => Promise<boolean>> = []
    for (const { board, warm } of deps.open()) {
      // A board that is stopping, because its project is closing, has nothing to warm this pass.
      const threads = await board.snapshot().then((snapshot) => snapshot.threads, () => [])
      for (const thread of threads) {
        if (queuedThread(thread)) queued.push(() => warm(thread.id))
        else if (activeBandThread(thread)) running.push(() => warm(thread.id))
      }
    }
    return [...queued, ...running]
  }

  const run = async (): Promise<void> => {
    await deps.after?.catch(() => undefined)
    for (let first = true; !stopped; first = false) {
      const began = now()
      let folded = 0
      for (const warm of await threadsToWarm()) {
        if (stopped) return
        const startedAt = now()
        const didFold = await warm().catch(() => false)
        if (didFold) folded++
        if (stopped) return
        await delay(didFold ? Math.min(WARM_MAX_GAP_MS, now() - startedAt) : 0)
      }
      if (first && folded > 0) log(`read ${folded} open thread(s) ahead of their first open in ${Math.round(now() - began)}ms`)
      if (stopped) return
      await delay(WARM_PASS_EVERY_MS)
    }
  }

  return {
    done: run().catch((error) => log(`reading open threads ahead stopped: ${error instanceof Error ? error.message : String(error)}`)),
    stop: () => {
      stopped = true
      interrupt?.()
    },
  }
}
