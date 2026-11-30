// REAL GITHUB, REAL FETCHER: does `frizzctl watch-run`'s poll read workflow runs the way GitHub's REST
// API describes them? (2026-11-27)
//
// Drives the production batched fetcher (github-review.ts createGithubReviewFetcher, on Frizz's own
// GitHub credential) and the registration probe and lookups (github-run.ts) against real public runs —
// a completed success, a completed failure, a cancelled run, and a run in progress on a busy repository
// — and checks every parsed reading against REST's own answer for the same run: status, conclusion,
// attempt, run number, workflow name, head sha, the attempt's job count and its red jobs. Then the
// negative controls: a node id GitHub cannot resolve must come back `not-found`, a run that does not
// exist and a workflow that does not exist must be refused by the probe.
//
//   nub scripts/verify-run-watch-github.mjs                      # default runs, discovers an in-progress one
//   nub scripts/verify-run-watch-github.mjs --capture <dir>      # also writes each raw GraphQL response there
//
// Read-only: it only reads GitHub. Exits 1 on any failed check.
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createGithubReviewFetcher } from "../packages/server/src/github-review.ts"
import { failedJobStep, newestWorkflowRun, probeRunReadable, runAttemptStart } from "../packages/server/src/github-run.ts"
import { runFrizzGh } from "../packages/server/src/github-credential.ts"

const args = process.argv.slice(2)
const captureDir = args.includes("--capture") ? args[args.indexOf("--capture") + 1] : undefined
if (captureDir) mkdirSync(captureDir, { recursive: true })

let failures = 0
const check = (ok, what, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `  — ${detail}` : ""}`)
  if (!ok) failures++
}

const rest = async (path) => JSON.parse((await runFrizzGh(["api", path], { timeout: 30_000, maxBuffer: 8_000_000 })).stdout)

// Every raw GraphQL body the real fetcher receives, so a capture is GitHub's exact answer to the
// production query, never a hand-built one.
const bodies = []
const request = async (url, init) => {
  const res = await fetch(url, init)
  const text = await res.text()
  bodies.push({ query: JSON.parse(init.body).query, text })
  return new Response(text, { status: res.status, headers: res.headers })
}
const fetcher = createGithubReviewFetcher({ request })

async function inProgressRun() {
  const body = await rest("repos/nodejs/node/actions/runs?status=in_progress&per_page=20")
  const run = body.workflow_runs.find((r) => r.name === "Test Linux") ?? body.workflow_runs[0]
  if (!run) throw new Error("nodejs/node has no run in progress right now")
  return { owner: "nodejs", repo: "node", id: run.id, label: "in progress" }
}

const runs = [
  { owner: "reylosql", repo: "reylo", id: 45656829814, label: "completed success" },
  { owner: "nodejs", repo: "node", id: 46050870588, label: "completed failure" },
  { owner: "nodejs", repo: "node", id: 46049562796, label: "cancelled" },
  await inProgressRun(),
]

const RED = new Set(["failure", "cancelled", "timed_out", "startup_failure"])
const graphStatus = { queued: "QUEUED", in_progress: "IN_PROGRESS", completed: "COMPLETED", waiting: "WAITING", requested: "REQUESTED", pending: "PENDING" }

for (const r of runs) {
  console.log(`\n# ${r.label}: ${r.owner}/${r.repo}/actions/runs/${r.id}`)
  const probe = await probeRunReadable({ owner: r.owner, repo: r.repo, runId: r.id })
  check(probe.ok && probe.run?.id === r.id && typeof probe.run?.nodeId === "string", "registration probe reads the run and its node id", probe.ok ? probe.run?.nodeId : probe.reason)
  if (!probe.ok) continue
  const before = bodies.length
  const result = await fetcher({ owner: r.owner, repo: r.repo, number: r.id, kind: "run", nodeId: probe.run.nodeId })
  // REST AFTER the fetch, so an in-progress run can only have moved FORWARD between the two reads.
  const restRun = await rest(`repos/${r.owner}/${r.repo}/actions/runs/${r.id}`)
  const jobs = await rest(`repos/${r.owner}/${r.repo}/actions/runs/${r.id}/jobs?filter=latest&per_page=100`)
  if (captureDir && bodies.length > before) writeFileSync(join(captureDir, `run-${r.id}.json`), bodies[bodies.length - 1].text)
  check(result.status === "ok" && !!result.run, "the batched fetcher answers ok with a run snapshot", result.status === "error" ? result.failure.message : "")
  const snap = result.run
  if (!snap) continue
  const settled = restRun.status === "completed"
  check(settled ? snap.status === "COMPLETED" : snap.status === graphStatus[restRun.status] || snap.status === "COMPLETED", "status agrees with REST", `${snap.status} vs ${restRun.status}`)
  if (settled) check((snap.conclusion ?? "").toLowerCase() === restRun.conclusion, "conclusion agrees with REST", `${snap.conclusion} vs ${restRun.conclusion}`)
  check(snap.attempt === restRun.run_attempt, "attempt agrees", `${snap.attempt} vs ${restRun.run_attempt}`)
  check(snap.runNumber === restRun.run_number, "run number agrees", `${snap.runNumber} vs ${restRun.run_number}`)
  check(snap.runId === r.id, "run id agrees")
  check(snap.workflow === restRun.name, "workflow name agrees", `${snap.workflow} vs ${restRun.name}`)
  check(snap.head === restRun.head_sha, "head sha agrees")
  check(snap.url === restRun.html_url, "url agrees")
  check(snap.jobTotal === jobs.total_count, "this attempt's job count agrees with REST's latest-attempt jobs", `${snap.jobTotal} vs ${jobs.total_count}`)
  const restRed = jobs.jobs.filter((j) => j.status === "completed" && RED.has(j.conclusion)).map((j) => j.id).sort()
  const snapRed = snap.jobs.filter((j) => j.status === "COMPLETED" && RED.has((j.conclusion ?? "").toLowerCase())).map((j) => j.id).sort()
  if (settled) check(JSON.stringify(restRed) === JSON.stringify(snapRed), "red jobs (by job id) agree with REST", `${snapRed.length} vs ${restRed.length}`)
  else check(snapRed.every((id) => restRed.includes(id)), "every red job the poll saw is red in REST", `${snapRed.length} seen`)
  check(snap.jobs.every((j) => Number.isSafeInteger(j.id) && j.name && j.url?.includes(`/actions/runs/${r.id}/job/${j.id}`)), "every job carries its id and its log link", `${snap.jobs.length} jobs`)
  const restStarted = new Map(jobs.jobs.map((j) => [j.id, j.started_at]))
  check(snap.jobs.every((j) => j.status === "QUEUED" || j.status === "PENDING" || j.status === "WAITING" || (j.startedAt && Date.parse(j.startedAt) === Date.parse(restStarted.get(j.id) ?? ""))), "every started job carries REST's started_at", `${snap.jobs.filter((j) => j.startedAt).length} with startedAt`)
  console.log(`      reading: ${snap.workflow} #${snap.runNumber} attempt ${snap.attempt}, ${snap.status}${snap.conclusion ? `/${snap.conclusion}` : ""}, ${snap.jobs.filter((j) => j.status === "COMPLETED").length}/${snap.jobTotal} done, ${snapRed.length} red, ${snap.deployments.length} held`)
  // The failed step a wake names, read the way the wake reads it, against REST's own step list.
  const red = jobs.jobs.find((j) => j.conclusion === "failure")
  if (red) {
    const step = await failedJobStep(r.owner, r.repo, red.id)
    const expected = red.steps?.find((s) => s.conclusion === "failure")?.name
    check(step === expected, "failed step of a red job matches REST", `${step} vs ${expected}`)
  }
}

// RE-RUNS: the attempt's own start, and attempt 1's check runs still listed under LATEST (2026-11-27).
// denoland/deno 45975057189 is two attempts on one check suite; microsoft/vscode 46057412206 is a "re-run
// failed jobs" whose LATEST list carries attempt 1's passed jobs.
for (const [owner, repo, id] of [["denoland", "deno", 45975057189], ["microsoft", "vscode", 46057412206]]) {
  console.log(`\n# re-run: ${owner}/${repo}/actions/runs/${id}`)
  const restRun = await rest(`repos/${owner}/${repo}/actions/runs/${id}`)
  const start = await runAttemptStart(owner, repo, id)
  check(start?.attempt === restRun.run_attempt && start?.startedAtMs === Date.parse(restRun.run_started_at), "runAttemptStart is REST's run_attempt and run_started_at", start ? `${start.attempt} ${new Date(start.startedAtMs).toISOString()}` : "undefined")
  check((start?.attempt ?? 0) > 1, "the run is past its first attempt")
  const probe = await probeRunReadable({ owner, repo, runId: id })
  const result = probe.ok ? await fetcher({ owner, repo, number: id, kind: "run", nodeId: probe.run.nodeId }) : undefined
  const snap = result?.status === "ok" ? result.run : undefined
  check(!!snap, "the batched fetcher reads it")
  if (!snap || !start) continue
  const earlier = snap.jobs.filter((j) => j.startedAt && Date.parse(j.startedAt) < start.startedAtMs)
  const thisAttempt = await rest(`repos/${owner}/${repo}/actions/runs/${id}/attempts/${start.attempt}/jobs?per_page=100`)
  const thisIds = new Set(thisAttempt.jobs.map((j) => j.id))
  // A "re-run failed jobs" attempt keeps attempt 1's passed jobs: REST lists them under the new attempt with
  // their old ids and start times. They are green, since every red job is re-run, and the poll's filter
  // (scheduler.ts ofThisAttempt) drops only RED check runs that started before the attempt.
  check(earlier.every((j) => !["FAILURE", "CANCELLED", "TIMED_OUT", "STARTUP_FAILURE"].includes((j.conclusion ?? "").toUpperCase())), "every check run that started before the attempt is green: a carried-over pass, never a red job", `${earlier.length} earlier`)
  const own = snap.jobs.filter((j) => !(j.startedAt && Date.parse(j.startedAt) < start.startedAtMs))
  check(own.every((j) => thisIds.has(j.id)), "every check run from the attempt's start on is one of its own jobs", `${own.length} of ${snap.jobs.length}`)
}

console.log("\n# commit form")
{
  const r = runs[1]
  const restRun = await rest(`repos/${r.owner}/${r.repo}/actions/runs/${r.id}`)
  const short = restRun.head_sha.slice(0, 7)
  const byFile = await probeRunReadable({ owner: r.owner, repo: r.repo, sha: short }, "commit-queue.yml")
  check(byFile.ok && byFile.sha === restRun.head_sha && byFile.workflow === "commit-queue.yml", "a short sha resolves to the full one, the workflow to its file", byFile.ok ? `${byFile.sha} ${byFile.workflow}` : byFile.reason)
  check(byFile.ok && byFile.run?.id !== undefined, "and the commit's newest run of that workflow is found", byFile.ok ? String(byFile.run?.id) : "")
  const byName = await probeRunReadable({ owner: r.owner, repo: r.repo, sha: restRun.head_sha }, restRun.name)
  check(byName.ok && byName.workflow === "commit-queue.yml", "a workflow named by its name: resolves to the same file", byName.ok ? byName.workflow : byName.reason)
  const newest = await newestWorkflowRun(r.owner, r.repo, "commit-queue.yml", restRun.head_sha)
  check(newest?.nodeId?.startsWith("WFR_") === true, "the lookup a commit-form watch polls returns a node id", newest?.nodeId)
  const none = await newestWorkflowRun(r.owner, r.repo, "commit-queue.yml", "0".repeat(40))
  check(none === undefined, "NEGATIVE: no run on a commit that has none")
}

console.log("\n# negative controls")
{
  const missing = await fetcher({ owner: "reylosql", repo: "reylo", number: 1, kind: "run", nodeId: "WFR_kwLOVRjs888AAAAKoVvvdX" })
  check(missing.status === "error" && missing.failure.kind === "not-found", "a node id GitHub cannot resolve is not-found", missing.status === "error" ? missing.failure.message : missing.status)
  const noRun = await probeRunReadable({ owner: "nodejs", repo: "node", runId: 1 })
  check(!noRun.ok, "the probe refuses a run that does not exist", noRun.ok ? "" : noRun.reason)
  const noWorkflow = await probeRunReadable({ owner: "nodejs", repo: "node", sha: runs[1].id ? "7ed1ca0" : "" }, "no-such-workflow.yml")
  check(!noWorkflow.ok, "the probe refuses a workflow that does not exist", noWorkflow.ok ? "" : noWorkflow.reason)
  const noName = await probeRunReadable({ owner: "nodejs", repo: "node", sha: "7ed1ca0" }, "No Such Workflow")
  check(!noName.ok, "the probe refuses a workflow name that does not exist, listing the files", noName.ok ? "" : noName.reason)
}

console.log(`\n${failures === 0 ? "ALL PASS" : `${failures} FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
