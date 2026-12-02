// WHAT ONE CHECK STATE MEANS, for every reader of a PR's check rollup (2026-12-02).
//
// Two readers decide green, red and running from the same GitHub vocabulary: the PR watcher
// (`scheduler.ts`, per rollup entry — a CheckRun's conclusion or a StatusContext's state) and the
// hovercard (`github-hovercard.ts`, from `checkRunCountsByState` / `statusContextCountsByState`, which
// merge a run's status and conclusion into one word). They were written apart, and the hovercard's first
// draft counted SKIPPED as a pass, so a rollup of nothing but skips read "8/8 checks" on the card while
// the watcher, since 2026-09-04, calls it no CI at all. This table is the one answer both read, and
// `github-check-states.test.ts` runs both readers over the same rollups.
//
// • failed  — concluded badly. ACTION_REQUIRED and CANCELLED included, as github.com's merge box counts
//             them.
// • skipped — terminal without asserting anything (a path filter, an `if:`, superseded). Neither a pass
//             nor a failure, so it is evidence of nothing and counted as neither.
// • running — queued, in progress, or a status context still expected.
// • passed  — SUCCESS, NEUTRAL, and a run COMPLETED with no conclusion.
//
// A word outside the table returns undefined, and each reader says what it does with one.
export type CheckBucket = "failed" | "skipped" | "running" | "passed"

const BUCKETS: Record<string, CheckBucket> = {
  FAILURE: "failed",
  ERROR: "failed",
  TIMED_OUT: "failed",
  CANCELLED: "failed",
  ACTION_REQUIRED: "failed",
  STARTUP_FAILURE: "failed",
  SKIPPED: "skipped",
  STALE: "skipped",
  QUEUED: "running",
  IN_PROGRESS: "running",
  PENDING: "running",
  WAITING: "running",
  REQUESTED: "running",
  EXPECTED: "running",
  SUCCESS: "passed",
  NEUTRAL: "passed",
  COMPLETED: "passed",
}

export function checkBucket(state: string | undefined): CheckBucket | undefined {
  return state === undefined ? undefined : BUCKETS[state]
}
