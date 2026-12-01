// The one way to run something at a clock instant. A timer armed for `at - now()` can fire BEFORE the
// clock reads `at`: Node arms it on the event loop's cached time, which trails the real clock by however
// long the current synchronous stretch has run, and a browser's timer runs on a monotonic clock that
// `Date.now()` can drift from. Code that then asks the clock "is it due yet?" hears no, and unless
// something re-arms, the instant is missed until an unrelated sweep or re-render comes along, or for
// good. Each of these was found doing exactly that (2026-11-30, colinhacks/frizz#109 and its sweep):
//
// - the Claude broker bridge's approval deadline: the expiry sweep expired nothing, and the card sat
//   pending until the board's next reconcile (most CI runs of the lapse test timed out on it);
// - a question card held back while its message arrives (useArrivedQuestions): the re-render still
//   held it, and the effect's deps had not changed, so it stayed hidden on a quiet thread;
// - a running command's 2s mark (useForegroundRunning): it never lit for that command.
//
// `runAt` re-arms until the clock agrees, so `fn` only ever runs once `now() >= at`, and runs once.
// `run-at.guard.test.ts` fails on a timer whose delay is computed from a clock anywhere else.
//
// `now` is the same clock the caller's "is it due?" check reads: pass the injected one where there is
// one. A fake-timer test that mocks `setTimeout` without the clock re-arms here forever, so mock both.

/** The longest delay a timer takes: past it Node and browsers fire at once. A later instant re-arms. */
const MAX_TIMER_DELAY_MS = 2_147_483_647

/** Run `fn` once `now()` reads `at` or later. Returns a cancel that stops it, between re-arms too. The
 *  timer is unref'd where the runtime has that, so a pending instant never holds a process open. */
export function runAt(at: number, fn: () => void, now: () => number = Date.now): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let cancelled = false
  const arm = (): void => {
    timer = setTimeout(() => {
      if (cancelled) return
      if (now() < at) return arm()
      fn()
    }, Math.min(Math.max(0, at - now()), MAX_TIMER_DELAY_MS))
    ;(timer as { unref?: () => unknown }).unref?.()
  }
  arm()
  return () => {
    cancelled = true
    if (timer !== undefined) clearTimeout(timer)
  }
}
