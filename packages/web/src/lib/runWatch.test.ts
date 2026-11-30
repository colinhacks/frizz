// A watched workflow run's row (`frizzctl watch-run`, 2026-11-27): the name, the one-fact counter and the
// tooltip line every surface draws, and how a run is counted apart from PRs and issues.
import { test } from "node:test"
import assert from "node:assert/strict"
import type { GithubRunStatus, ThreadView, ThreadWatchView } from "@frizz/shared"
import { runCounterDanger, runCounterLabel, runRefUrl, runStatusLine, runWatchName } from "./runWatch.ts"
import { queueOpsCounts } from "./queueOpsCounts.ts"
import { prWatchRefs, hintGloss } from "./awaitingPresentation.ts"

const NOW = Date.parse("2026-11-27T12:00:00.000Z")
const polledAt = new Date(NOW - 30_000).toISOString()
const reading = (over: Partial<GithubRunStatus>): GithubRunStatus => ({
  status: "in_progress", workflow: "CI", runNumber: 41, attempt: 1, url: "https://github.com/acme/app/actions/runs/900",
  head: "3f9e2c1aa0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5", jobs: 46, done: 41, failing: [], held: [], polledAt, ...over,
})
const watch = (run?: GithubRunStatus, target = "acme/app/actions/runs/900", workflow?: string): ThreadWatchView => ({
  id: `github:t:run:${target}`, kind: "github", subject: "run", target, state: "armed", createdAt: polledAt,
  ...(run ? { run } : {}), ...(workflow ? { workflow } : {}),
})

test("the counter says one fact per state, in the spec's words", () => {
  assert.equal(runCounterLabel(watch(reading({})), NOW), "41/46 jobs")
  assert.equal(runCounterLabel(watch(reading({ status: "waiting", held: ["npm"] })), NOW), "held on npm")
  assert.equal(runCounterLabel(watch(reading({ status: "completed", conclusion: "failure", failing: ["crates"], done: 46 })), NOW), "failed: crates")
  assert.equal(runCounterLabel(watch(reading({ status: "completed", conclusion: "failure", failing: ["crates", "e2e", "lint"] })), NOW), "failed: crates +2")
  assert.equal(runCounterLabel(watch(reading({ status: "completed", conclusion: "success", done: 46 })), NOW), "passed")
  assert.equal(runCounterLabel(watch(reading({ status: "completed", conclusion: "skipped" })), NOW), "passed", "a green conclusion settles as a pass")
  assert.equal(runCounterLabel(watch(reading({ status: "completed", conclusion: "timed_out" })), NOW), "timed out", "a red end with no red job named says GitHub's verdict")
  assert.equal(runCounterLabel(watch(reading({ status: "queued", done: 0, jobs: 0 })), NOW), "queued")
  assert.equal(runCounterLabel(watch(reading({ status: "waiting" })), NOW), "waiting", "a wait timer holds no reviewer")
  assert.equal(runCounterLabel(watch(reading({ failing: ["crates"] })), NOW), "failed: crates", "a red job mid-run is the news")
  assert.equal(runCounterLabel(watch(), NOW), undefined, "unread is not a reading")
  assert.equal(runCounterLabel(watch(undefined, "acme/app@3f9e2c1", "test.yml"), NOW), "no run yet")
  assert.match(runCounterLabel(watch(reading({ polledAt: new Date(NOW - 3 * 3600_000).toISOString() })), NOW)!, /^as of /, "a stale reading says its age")
  assert.equal(runCounterLabel(watch(reading({ status: "completed", conclusion: "success", polledAt: new Date(NOW - 3 * 3600_000).toISOString() })), NOW), "passed", "an ended run cannot go stale")
})

test("danger is a red job or a red end, never a hold or a pass", () => {
  assert.equal(runCounterDanger(reading({ failing: ["crates"] }), NOW), true)
  assert.equal(runCounterDanger(reading({ status: "completed", conclusion: "cancelled" }), NOW), true)
  assert.equal(runCounterDanger(reading({ status: "waiting", held: ["npm"] }), NOW), false)
  assert.equal(runCounterDanger(reading({ status: "completed", conclusion: "success" }), NOW), false)
  assert.equal(runCounterDanger(undefined, NOW), false)
})

test("the name is the workflow and its run number; before a reading, the workflow on the commit", () => {
  assert.equal(runWatchName(watch(reading({}))), "CI #41")
  assert.equal(runWatchName(watch(undefined, "acme/app@3F9E2C1AA0", "test.yml")), "test.yml on 3f9e2c1")
  assert.equal(runWatchName(watch()), "acme/app/actions/runs/900")
})

test("the tooltip carries the repository, the attempt and the commit the row has no room for", () => {
  assert.equal(runStatusLine(watch(reading({ attempt: 2, failing: ["crates"] })), NOW), "acme/app · CI #41 (attempt 2, on 3f9e2c1) — 41 of 46 jobs done, red: crates")
  assert.equal(runStatusLine(watch(reading({ status: "waiting", held: ["npm"] })), NOW), "acme/app · CI #41 (on 3f9e2c1) — Held on npm for a reviewer's approval")
  assert.equal(runStatusLine(watch(undefined, "acme/app@3f9e2c1", "test.yml"), NOW), "acme/app — no test.yml run on 3f9e2c1 yet")
})

test("links: a run's page, a commit's page, nothing for anything else", () => {
  assert.equal(runRefUrl("acme/app/actions/runs/900"), "https://github.com/acme/app/actions/runs/900")
  assert.equal(runRefUrl("acme/app@3F9E2C1"), "https://github.com/acme/app/commit/3f9e2c1")
  assert.equal(runRefUrl("acme/app#391"), null)
})

test("a run is counted as a run, never as a PR, and its fence entry links to the run", () => {
  const thread = { id: "t", state: "active", runtime: "turn-idle", watches: [watch(reading({})), { ...watch(), id: "pr", subject: "pull", target: "acme/app#391" }] } as unknown as ThreadView
  assert.deepEqual(queueOpsCounts(thread).map((c) => [c.key, c.n]), [["pr", 1], ["run", 1]])
  assert.deepEqual(prWatchRefs([{ kind: "run", value: "https://github.com/acme/app/actions/runs/900/job/12" }, { kind: "run", value: "acme/app/actions/runs/900" }]), [
    { ref: "acme/app/actions/runs/900", url: "https://github.com/acme/app/actions/runs/900" },
  ])
  assert.equal(hintGloss([{ kind: "run", value: "acme/app/actions/runs/900" }]), "Run acme/app/actions/runs/900")
})
