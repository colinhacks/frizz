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

// `gated` adds a workflow held for "Approve and run": a check suite concluding ACTION_REQUIRED, which
// the watcher reads from the same suites the card does.
function watcherVerdict(checks: Check[], gated = false): string {
  const checkSuites = gated ? [{ conclusion: "ACTION_REQUIRED", workflowName: "test" }] : []
  return githubWatchStatus({ state: "OPEN", mergedAt: null, mergeable: "MERGEABLE", rollup: checks.map(entry), checkSuites }, "2026-12-02T00:00:00Z").checks
}

function cardVerdict(checks: Check[], gated = false): string {
  const counts = (kind: Check["kind"]) => checks.filter((c) => c.kind === kind).map((c) => ({ state: c.state, count: 1 }))
  const card = checksFrom({
    commits: { nodes: [{ commit: {
      statusCheckRollup: { contexts: { checkRunCountsByState: counts("run"), statusContextCountsByState: counts("context") } },
      checkSuites: { nodes: gated ? [{ conclusion: "ACTION_REQUIRED" }, { conclusion: "SUCCESS" }] : [{ conclusion: "SUCCESS" }] },
    } }] },
  })
  if (!card) return "none"
  // The chip's precedence (GithubRefCardBody `statusChips`): failing, then running, then held for
  // approval, which is the watcher's "running".
  return card.failing > 0 ? "failing" : card.pending > 0 || card.gated ? "running" : "passing"
}

test("the PR watcher and the hovercard reach the same verdict on every check state, alone and in pairs, with and without a workflow held for approval", () => {
  const cases: Check[][] = [[]]
  for (const a of ALL) {
    cases.push([a])
    for (const b of ALL) cases.push([a, b])
  }
  for (const checks of cases) {
    for (const gated of [false, true]) {
      const label = (checks.map((c) => `${c.kind}:${c.state}`).join(" + ") || "(empty)") + (gated ? " + a workflow held for approval" : "")
      assert.equal(cardVerdict(checks, gated), watcherVerdict(checks, gated), label)
    }
  }
})

test("a rollup of nothing but skips is no CI to both readers, never a green", () => {
  const skips: Check[] = [{ kind: "run", state: "SKIPPED" }, { kind: "run", state: "STALE" }]
  assert.equal(watcherVerdict(skips), "none")
  assert.equal(cardVerdict(skips), "none")
})
