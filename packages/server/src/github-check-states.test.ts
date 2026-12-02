import { test } from "node:test"
import assert from "node:assert/strict"
import { githubWatchStatus } from "./scheduler.ts"
import { checksFrom } from "./github-hovercard.ts"

// THE PR WATCHER AND THE HOVERCARD READ ONE ROLLUP TWO WAYS: the watcher per entry (a CheckRun's status
// and conclusion, a StatusContext's state), the card from GitHub's per-state counts, which fold a run's
// status and conclusion into one word. Both must reach the same verdict on the same rollup, or a PR the
// watcher woke a thread for as green shows "1 failing" on its card. This runs both over every state
// GitHub's schema lists, alone and in every pair.

// CheckRunState and StatusState, as the GraphQL schema lists them (2026-12-02).
const RUN_STATES = ["ACTION_REQUIRED", "CANCELLED", "COMPLETED", "FAILURE", "IN_PROGRESS", "NEUTRAL", "PENDING", "QUEUED", "SKIPPED", "STALE", "STARTUP_FAILURE", "SUCCESS", "TIMED_OUT", "WAITING", "REQUESTED"]
const RUN_STATUSES = new Set(["QUEUED", "IN_PROGRESS", "PENDING", "WAITING", "REQUESTED"])
const CONTEXT_STATES = ["ERROR", "EXPECTED", "FAILURE", "PENDING", "SUCCESS"]

type Check = { kind: "run" | "context"; state: string }
const ALL: Check[] = [
  ...RUN_STATES.map((state) => ({ kind: "run" as const, state })),
  ...CONTEXT_STATES.map((state) => ({ kind: "context" as const, state })),
]

// The rollup entry the watcher would be handed for one check.
function entry(check: Check): Record<string, string> {
  if (check.kind === "context") return { state: check.state }
  if (RUN_STATUSES.has(check.state)) return { status: check.state }
  return check.state === "COMPLETED" ? { status: "COMPLETED" } : { status: "COMPLETED", conclusion: check.state }
}

function watcherVerdict(checks: Check[]): string {
  return githubWatchStatus({ state: "OPEN", mergedAt: null, mergeable: "MERGEABLE", rollup: checks.map(entry) }, "2026-12-02T00:00:00Z").checks
}

function cardVerdict(checks: Check[]): string {
  const counts = (kind: Check["kind"]) => checks.filter((c) => c.kind === kind).map((c) => ({ state: c.state, count: 1 }))
  const card = checksFrom({
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { checkRunCountsByState: counts("run"), statusContextCountsByState: counts("context") } } } }] },
  })
  if (!card) return "none"
  return card.failing > 0 ? "failing" : card.pending > 0 ? "running" : "passing"
}

test("the PR watcher and the hovercard reach the same verdict on every check state, alone and in pairs", () => {
  const cases: Check[][] = [[]]
  for (const a of ALL) {
    cases.push([a])
    for (const b of ALL) cases.push([a, b])
  }
  for (const checks of cases) {
    const label = checks.map((c) => `${c.kind}:${c.state}`).join(" + ") || "(empty)"
    assert.equal(cardVerdict(checks), watcherVerdict(checks), label)
  }
})

test("a rollup of nothing but skips is no CI to both readers, never a green", () => {
  const skips: Check[] = [{ kind: "run", state: "SKIPPED" }, { kind: "run", state: "STALE" }]
  assert.equal(watcherVerdict(skips), "none")
  assert.equal(cardVerdict(skips), "none")
})
