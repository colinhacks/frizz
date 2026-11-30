// A timer for a WALL-CLOCK instant: `fn` runs once `Date.now()` has reached `dueMs`, never before.
//
// `setTimeout(fn, dueMs - Date.now())` is not that. Node measures the delay on its own loop clock, which
// can run a millisecond or so ahead of the wall clock, so the timer can fire before `Date.now()` reaches
// the instant it was armed for. Anything the callback then compares against the wall clock, such as a
// store that calls a row due once `expires_at <= now`, finds nothing due and does nothing, and no timer is
// left to try again. That is how an approval card in the Claude bridge outlived its deadline: one CI run of
// claude-agent-broker-bridge.test.ts in several timed out waiting for the lapse (2026-11-30). Measured on a
// Mac the same day, 1 timer in 400 fired before its instant.
//
// So the callback checks the wall clock and re-arms for whatever is left until the instant has passed.

export interface TimeoutAt {
  cancel(): void
}

export interface TimeoutAtClock {
  now: () => number
  setTimer: (fn: () => void, ms: number) => { unref?(): unknown }
  clearTimer: (timer: never) => void
}

const realClock: TimeoutAtClock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (timer) => clearTimeout(timer),
}

/** Runs `fn` once the wall clock reaches `dueMs`. The timer is unref'd, like every deadline here. */
export function setTimeoutAt(dueMs: number, fn: () => void, clock: TimeoutAtClock = realClock): TimeoutAt {
  let timer: ReturnType<TimeoutAtClock["setTimer"]> | null = null
  let cancelled = false
  const arm = (): void => {
    timer = clock.setTimer(() => {
      if (cancelled) return
      if (clock.now() < dueMs) return arm()
      timer = null
      fn()
    }, Math.max(1, dueMs - clock.now()))
    timer.unref?.()
  }
  arm()
  return {
    cancel() {
      cancelled = true
      if (timer) clock.clearTimer(timer as never)
      timer = null
    },
  }
}
