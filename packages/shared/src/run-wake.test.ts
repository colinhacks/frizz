// The workflow run watcher's wake (`frizzctl watch-run`, 2026-11-27): what the worker is told, and the
// round trip through `parseRunWatchWake` that gives the chat its divider. A wording change on the producer
// that the parser does not follow fails here rather than dropping every run wake to the raw-text card.
import { test } from "node:test"
import assert from "node:assert/strict"
import { parseRunWatchWake, prWatchExpiredWakeMessage, prWatchGoneWakeMessage, parsePrWatchExpiredWake, parsePrWatchGoneWake, runWatchWakeMessage, stripWakeTrailer, RUN_WATCH_ARMED_TRAILER, RUN_WATCH_SPENT_TRAILER } from "./index.ts"

const base = { target: "acme/app/actions/runs/900", owner: "acme", repo: "app", runId: 900, watchId: "rnw_abc", workflow: "CI", runNumber: 41 }

test("a red job mid-run names the job, its step, its log and the gh command; the chat reads one failing part", () => {
  const msg = runWatchWakeMessage({ ...base, jobsFailed: { jobs: [{ id: 12, name: "crates", conclusion: "failure", step: "Run cargo test", url: "https://github.com/acme/app/actions/runs/900/job/12" }], running: 5, more: 2 } })
  assert.equal(msg.split("\n")[0], "❌ acme/app/actions/runs/900 — CI #41: 3 jobs red while the run continues (5 still running).")
  assert.match(msg, /^- `crates` failed at step "Run cargo test": https:\/\/github\.com\/acme\/app\/actions\/runs\/900\/job\/12$/m)
  assert.match(msg, /^ {2}`gh run view 900 -R acme\/app --log-failed --job 12`$/m)
  assert.match(msg, /^- and 2 more$/m)
  assert.ok(msg.endsWith(RUN_WATCH_ARMED_TRAILER))
  assert.deepEqual(parseRunWatchWake(msg), { ref: "acme/app/actions/runs/900", parts: [{ verdict: "failing", detail: "CI #41: 3 jobs red while the run continues (5 still running)" }] })
  assert.ok(!stripWakeTrailer(msg).includes("STILL ARMED"), "the trailer comes off for the human")
})

test("a hold names the reviewers and the approve command, or who to ask; held and failing parts are two dividers", () => {
  const msg = runWatchWakeMessage({
    ...base, workflow: "Release on npm", runNumber: 20,
    holds: [
      { environment: "npm", environmentId: 24971536236, reviewers: ["colinhacks"], canApprove: true },
      { environment: "prod", environmentId: 7, reviewers: ["alice", "acme/release"], canApprove: false },
    ],
    jobsFailed: { jobs: [{ id: 3, name: "smoke", conclusion: "cancelled" }], running: 0 },
  })
  assert.equal(msg.split("\n")[0], "⏸️ acme/app/actions/runs/900 — Release on npm #20 is WAITING on the npm, prod environments for a reviewer's approval.")
  assert.match(msg, /`gh api -X POST repos\/acme\/app\/actions\/runs\/900\/pending_deployments -F 'environment_ids\[\]=24971536236' -f state=approved -f comment='Approved'`/)
  assert.match(msg, /ask a reviewer \(alice, acme\/release\) to approve it\./)
  assert.match(msg, /needs a GitHub credential that can write; Frizz's own sign-in only reads\./)
  assert.deepEqual(parseRunWatchWake(msg)?.parts.map((p) => p.verdict), ["held", "failing"])
})

test("the end: a pass is spent, a red end names its jobs and says it stays armed with the drop command", () => {
  const pass = runWatchWakeMessage({ ...base, end: { conclusion: "success", jobs: [], total: 46 } })
  assert.equal(pass, `✅ acme/app/actions/runs/900 — CI #41 PASSED.\n\n${RUN_WATCH_SPENT_TRAILER}`)
  assert.deepEqual(parseRunWatchWake(pass)?.parts, [{ verdict: "passed", detail: "CI #41 PASSED" }])

  const red = runWatchWakeMessage({ ...base, end: { conclusion: "timed_out", jobs: [{ id: 9, name: "e2e", conclusion: "timed_out" }], total: 46, expiresAt: "2026-11-28T00:00:00.000Z" } })
  assert.equal(red.split("\n")[0], "❌ acme/app/actions/runs/900 — CI #41 TIMED OUT: 1 of 46 jobs red.")
  assert.match(red, /The watcher stays armed until 2026-11-28T00:00:00\.000Z, so a re-run of the failed jobs is followed with no new registration\. Drop it with `frizzctl watch-run drop rnw_abc`/)
  assert.equal(parseRunWatchWake(red)?.parts[0].verdict, "failing")
})

test("a commit-form watch with no run says so once, by its commit", () => {
  const msg = runWatchWakeMessage({ target: "acme/app@3f9e2c1", owner: "acme", repo: "app", runId: 0, watchId: "rnw_abc", noRun: { workflow: "test.yml", sha: "3f9e2c1aa0b1", minutes: 15 } })
  assert.equal(msg.split("\n")[0], "⏳ acme/app@3f9e2c1 — no test.yml run has started on 3f9e2c1 in 15m.")
  assert.deepEqual(parseRunWatchWake(msg), { ref: "acme/app@3f9e2c1", parts: [{ verdict: "no-run", detail: "no test.yml run has started on 3f9e2c1 in 15m" }] })
})

test("expiry and gone keep the heads the chat reads, naming the run and the run tool", () => {
  const expired = prWatchExpiredWakeMessage("acme/app/actions/runs/900", "run")
  assert.deepEqual(parsePrWatchExpiredWake(expired), { ref: "acme/app/actions/runs/900" })
  assert.match(expired, /nothing on that run will wake you now/)
  assert.match(expired, /`frizzctl watch-run add`/)
  const gone = prWatchGoneWakeMessage("acme/app/actions/runs/900", "run", 30)
  assert.deepEqual(parsePrWatchGoneWake(gone), { ref: "acme/app/actions/runs/900" })
  assert.match(gone, /`frizzctl watch-run add`/)
})

test("a PR wake is not read as a run wake", () => {
  assert.equal(parseRunWatchWake("❌ CI FAILED on acme/app#391: test."), null)
  assert.equal(parseRunWatchWake("✅ acme/app#391 — passed."), null)
})
