import { githubReadingStale, shortCommit, type GithubRunStatus, type ThreadWatchView } from "@frizz/shared"
import { staleReadingLabel } from "./childOps.ts"

// A WATCHED WORKFLOW RUN'S ROW (`frizzctl watch-run`, 2026-11-27). This is the PR chip with a run's
// reading in it. Every surface that lists a thread's waits draws it: the panel under the prompt box
// (BackgroundOpsStrip), the resting card's table and the full-screen rail (GithubWatchRow). So a run
// is described in one vocabulary, as checksCounterLabel does for a PR.
//
// The name is the workflow and its run number (`CI #41`), the way GitHub's run list heads a run. The
// counter is ONE fact, the one that decides what the reader does next: `41/46 jobs` while it runs,
// `held on npm` while an environment waits for a reviewer, `failed: crates` or `passed` once it ends.
// Every line of it is GitHub's own reading. The run's verdict is GitHub's `conclusion`, never one added
// up from the job list.

const RUN_ID = /^([A-Za-z0-9][\w.-]*)\/([A-Za-z0-9][\w.-]*)\/actions\/runs\/(\d+)$/
const RUN_COMMIT = /^([A-Za-z0-9][\w.-]*)\/([A-Za-z0-9][\w.-]*)@([0-9a-f]{7,40})$/i

/** The run's own page, or for a commit-form watch that has not found its run yet, the commit's. */
export function runRefUrl(target: string): string | null {
  const id = RUN_ID.exec(target.trim())
  if (id) return `https://github.com/${id[1]}/${id[2]}/actions/runs/${id[3]}`
  const commit = RUN_COMMIT.exec(target.trim())
  return commit ? `https://github.com/${commit[1]}/${commit[2]}/commit/${commit[3].toLowerCase()}` : null
}

/** GitHub's green conclusions, the ones that settle the watch (shared runConclusionGreen, server side). */
const GREEN = new Set(["success", "neutral", "skipped"])

export type RunVerdict = "unread" | "stale" | "queued" | "running" | "held" | "waiting" | "passed" | "failed"

/** Which of the row's states a reading is in. A reading nobody has renewed in a while is `stale`, as a
 *  PR's is (githubReadingStale), except once the run has ended, when nothing about it can change. */
export function runVerdict(run: GithubRunStatus | undefined, nowMs: number): RunVerdict {
  if (!run) return "unread"
  if (run.status === "completed") return run.conclusion && GREEN.has(run.conclusion) ? "passed" : "failed"
  if (githubReadingStale({ state: "open", polledAt: run.polledAt }, nowMs)) return "stale"
  if (run.failing.length > 0) return "failed"
  if (run.held.length > 0) return "held"
  if (run.status === "waiting") return "waiting"
  if (run.status === "queued" && run.done === 0) return "queued"
  return "running"
}

/** `CI #41`. Before the first reading, the workflow it waits for on the commit (`test.yml on 3f9e2c1`),
 *  or the target as the worker wrote it. */
export function runWatchName(watch: Pick<ThreadWatchView, "target" | "run" | "workflow">): string {
  const run = watch.run
  if (run?.workflow) return run.runNumber ? `${run.workflow} #${run.runNumber}` : run.workflow
  const commit = RUN_COMMIT.exec(watch.target.trim())
  if (commit && watch.workflow) return `${watch.workflow} on ${shortCommit(commit[3].toLowerCase())}`
  return watch.target
}

function redName(run: GithubRunStatus): string | undefined {
  if (run.failing.length === 0) return undefined
  return run.failing.length > 1 ? `${run.failing[0]} +${run.failing.length - 1}` : run.failing[0]
}

/** The counter: one fact, a few words. Undefined only for a run-id watch nothing has read yet, as a PR
 *  counter is. */
export function runCounterLabel(watch: Pick<ThreadWatchView, "target" | "run">, nowMs = Date.now()): string | undefined {
  const run = watch.run
  if (!run) return RUN_COMMIT.test(watch.target.trim()) ? "no run yet" : undefined
  const verdict = runVerdict(run, nowMs)
  if (verdict === "stale") return staleReadingLabel(run.polledAt, nowMs)
  if (verdict === "passed") return "passed"
  if (run.status === "completed") {
    const red = redName(run)
    return red ? `failed: ${red}` : (run.conclusion ?? "failed").replace(/_/g, " ")
  }
  if (verdict === "failed") return `failed: ${redName(run)}`
  if (verdict === "held") return `held on ${run.held.join(", ")}`
  if (verdict === "waiting") return "waiting"
  if (verdict === "queued") return "queued"
  return `${run.done}/${run.jobs} jobs`
}

/** Is the counter bad news? A red end, or a red job while the run goes on. */
export function runCounterDanger(run: GithubRunStatus | undefined, nowMs = Date.now()): boolean {
  return runVerdict(run, nowMs) === "failed"
}

/** The whole reading, for the row's tooltip: the repository, the attempt and the commit, which the row
 *  has no room for. */
export function runStatusLine(watch: Pick<ThreadWatchView, "target" | "run" | "workflow">, nowMs = Date.now()): string {
  const run = watch.run
  const repo = /^([^/]+\/[^/@]+)/.exec(watch.target)?.[1] ?? watch.target
  if (!run) {
    const commit = RUN_COMMIT.exec(watch.target.trim())
    return commit ? `${repo} — no ${watch.workflow ?? "workflow"} run on ${shortCommit(commit[3].toLowerCase())} yet` : `${repo} — checking…`
  }
  const where = [run.attempt && run.attempt > 1 ? `attempt ${run.attempt}` : null, run.head ? `on ${shortCommit(run.head)}` : null].filter(Boolean).join(", ")
  const verdict = runVerdict(run, nowMs)
  const jobs = `${run.done} of ${run.jobs} jobs done`
  const red = run.failing.length ? `red: ${run.failing.join(", ")}` : null
  const line = verdict === "passed" ? "Passed"
    : run.status === "completed" ? [`${(run.conclusion ?? "failed").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())}`, red].filter(Boolean).join(" — ")
    : run.held.length ? `Held on ${run.held.join(", ")} for a reviewer's approval`
    : run.status === "waiting" ? "Waiting"
    : [jobs, red].filter(Boolean).join(", ")
  const reading = verdict === "stale" ? `Last read ${staleReadingLabel(run.polledAt, nowMs).replace(/^as of /, "")}: ${line}` : line
  return `${repo} · ${runWatchName(watch)}${where ? ` (${where})` : ""} — ${reading}`
}
