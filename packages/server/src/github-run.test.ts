// `frizzctl watch-run`'s GitHub half (2026-11-27): the ref grammar a run is named by, and the batched
// fetcher reading a run by node id. The fixtures in github-run.fixtures/ are GitHub's exact answers to the
// production query, captured by scripts/verify-run-watch-github.mjs --capture against real public runs
// (reylosql/reylo 45656829814, nodejs/node 46050870588, 46049562796 and 46053604488). `held-on-npm.json`
// is the success capture with the shape GitHub returned on 2026-11-25 while that run was held on `npm`
// (checkSuite WAITING, one pending deployment request: npm / 24971536236 / true / colinhacks) written in,
// since a held run cannot be summoned on demand.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { createGithubReviewFetcher, parseGithubRunSnapshot } from "./github-review.ts"
import { parseRunRef, runCommitTarget, runTarget, workflowFileName } from "./github-run-ref.ts"
import { runEntryLive, runFenceKey, runWatchLiveKeys, unaccountedItems, liveActivityOf } from "./awaiting.ts"

const fixture = (name: string): string => readFileSync(join(import.meta.dirname, "github-run.fixtures", `${name}.json`), "utf8")
const node = (name: string): unknown => (JSON.parse(fixture(name)) as { data: { ref0: unknown } }).data.ref0

test("parseRunRef: a run by id, by URL (with an attempt or a job), and a commit; anything else is not a run", () => {
  assert.deepEqual(parseRunRef("reylosql/reylo/actions/runs/45656829814"), { owner: "reylosql", repo: "reylo", runId: 45656829814 })
  assert.deepEqual(parseRunRef("https://github.com/acme/app/actions/runs/900"), { owner: "acme", repo: "app", runId: 900 })
  assert.deepEqual(parseRunRef("https://github.com/acme/app/actions/runs/900/attempts/2"), { owner: "acme", repo: "app", runId: 900 })
  assert.deepEqual(parseRunRef("https://github.com/acme/app/actions/runs/900/job/12345"), { owner: "acme", repo: "app", runId: 900 })
  assert.deepEqual(parseRunRef("  acme/app@3F9E2C1  "), { owner: "acme", repo: "app", sha: "3f9e2c1" })
  assert.deepEqual(parseRunRef("acme/app@3f9e2c1aa0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5"), { owner: "acme", repo: "app", sha: "3f9e2c1aa0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5" })
  for (const bad of ["acme/app#391", "acme/app@3f9e2c", "acme/app@main", "https://github.com/acme/app/pull/391", "acme/app/actions/runs/0", "nonsense"]) {
    assert.equal(parseRunRef(bad), undefined, bad)
  }
  assert.equal(runTarget("acme", "app", 900), "acme/app/actions/runs/900")
  assert.equal(runCommitTarget("acme", "app", "3f9e2c1aa0b1"), "acme/app@3f9e2c1")
  assert.equal(workflowFileName(".github/workflows/test.yml"), "test.yml")
})

test("a runs: entry is live against its run, its run's URL, or its commit by any abbreviation; another run is not", () => {
  const keys = runWatchLiveKeys([
    { kind: "run", owner: "Acme", repo: "App", number: 900, run_sha: "3f9e2c1aa0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5" },
    { kind: "pull", owner: "acme", repo: "app", number: 391 },
  ])
  assert.equal(runFenceKey("https://github.com/acme/app/actions/runs/900/job/7"), "acme/app/actions/runs/900")
  for (const live of ["acme/app/actions/runs/900", "https://github.com/ACME/app/actions/runs/900", "acme/app@3f9e2c1", "acme/app@3F9E2C1AA0B1"]) {
    assert.equal(runEntryLive(live, keys), true, live)
  }
  for (const dead of ["acme/app/actions/runs/901", "acme/app@3f9e2c2", "other/app@3f9e2c1", "acme/app#391"]) {
    assert.equal(runEntryLive(dead, keys), false, dead)
  }
  // Through the park check itself: a `runs:` entry with no run watch behind it is unaccounted.
  const live = liveActivityOf(undefined, new Set(), new Set(), new Set(), new Set(), undefined, new Set(), keys)
  assert.deepEqual(unaccountedItems([{ kind: "run", value: "acme/app@3f9e2c1" }, { kind: "run", value: "acme/app/actions/runs/1" }], live).map((i) => i.value), ["acme/app/actions/runs/1"])
})

test("parseGithubRunSnapshot reads GitHub's real answers: a pass, a failure, a cancel, a run in progress", () => {
  const ok = parseGithubRunSnapshot(node("completed-success"))!
  assert.equal(ok.status, "COMPLETED")
  assert.equal(ok.conclusion, "SUCCESS")
  assert.equal(ok.workflow, "Release on npm")
  assert.equal(ok.runNumber, 20)
  assert.equal(ok.attempt, 2)
  assert.equal(ok.jobTotal, 48)
  assert.equal(ok.jobs.length, 48)
  assert.equal(ok.head, "dea59f32c42bd0e4f95ad1eefc9e93ec15b93881")
  assert.deepEqual(ok.deployments, [])

  const red = parseGithubRunSnapshot(node("completed-failure"))!
  assert.equal(red.conclusion, "FAILURE")
  assert.deepEqual(red.jobs.filter((j) => j.conclusion === "FAILURE").map((j) => [j.id, j.name]), [[140681593186, "commitQueue"]])
  assert.equal(red.jobs[1].url, "https://github.com/nodejs/node/actions/runs/46050870588/job/140681593186")

  assert.equal(parseGithubRunSnapshot(node("cancelled"))!.conclusion, "CANCELLED")
  const going = parseGithubRunSnapshot(node("in-progress"))!
  assert.equal(going.status, "IN_PROGRESS")
  assert.equal(going.conclusion, undefined, "a null conclusion is absent, never the string 'null'")
  assert.deepEqual(going.jobs.map((j) => j.status), ["IN_PROGRESS", "IN_PROGRESS"])

  const held = parseGithubRunSnapshot(node("held-on-npm"))!
  assert.equal(held.status, "WAITING")
  assert.deepEqual(held.deployments, [{ environment: "npm", environmentId: 24971536236, reviewers: ["colinhacks"], canApprove: true, waitTimer: 0 }])

  // UNREAD IS NOT APPROVED: pending requests (or a request's reviewers) that did not come back are absent,
  // so the run watcher keeps the holds it knew rather than announcing each again on the next real reading.
  const raw = node("held-on-npm") as Record<string, any>
  assert.equal(parseGithubRunSnapshot({ ...raw, pendingDeploymentRequests: null })!.deployments, undefined)
  const noReviewers = raw.pendingDeploymentRequests.nodes.map((d: Record<string, unknown>) => ({ ...d, reviewers: null }))
  assert.equal(parseGithubRunSnapshot({ ...raw, pendingDeploymentRequests: { nodes: noReviewers } })!.deployments, undefined)

  assert.equal(parseGithubRunSnapshot({ databaseId: 1 }), undefined, "no check suite status is indeterminate, not queued")
  assert.equal(parseGithubRunSnapshot(null), undefined)
})

test("the batched fetcher asks for a run by node id beside a PR in ONE request, without steps, LATEST jobs only", async () => {
  const sent: { query: string; variables: Record<string, unknown> }[] = []
  const failure = JSON.parse(fixture("completed-failure")) as { data: Record<string, unknown> }
  const fetcher = createGithubReviewFetcher({
    getToken: async () => "t",
    request: async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> }
      sent.push(body)
      // ref0 is the run (from the capture), ref1 a PR with nothing on it.
      return new Response(JSON.stringify({ data: {
        ref0: failure.data.ref0,
        ref1: { pullRequest: { state: "OPEN", mergedAt: null, reviews: { nodes: [] }, comments: { nodes: [] }, commits: { nodes: [] } } },
        rateLimit: { cost: 1, remaining: 4000, resetAt: new Date(Date.now() + 3600_000).toISOString(), limit: 5000 },
      } }), { status: 200 })
    },
  })
  const [run, pr] = await Promise.all([
    fetcher({ owner: "nodejs", repo: "node", number: 46050870588, kind: "run", nodeId: "WFR_kwLOAZ7xs88AAAAKuNiFPA" }),
    fetcher({ owner: "acme", repo: "app", number: 391 }),
  ])
  assert.equal(sent.length, 1, "one HTTP request for both")
  assert.match(sent[0].query, /ref0: node\(id: \$node0\)/)
  assert.match(sent[0].query, /checkRuns\(first: 100, filterBy: \{ checkType: LATEST \}\)/)
  assert.doesNotMatch(sent[0].query, /steps/, "no steps in the batched query")
  assert.match(sent[0].query, /detailsUrl startedAt/, "each job's start, which tells an earlier attempt's job from this one's")
  assert.equal(sent[0].variables.node0, "WFR_kwLOAZ7xs88AAAAKuNiFPA")
  assert.equal(run.status, "ok")
  assert.equal(run.status === "ok" && run.run?.conclusion, "FAILURE")
  assert.equal(pr.status, "ok")
  assert.equal(pr.status === "ok" && pr.run, undefined)
})

test("a node GitHub cannot resolve comes back not-found, which the gone rule counts", async () => {
  const fetcher = createGithubReviewFetcher({
    getToken: async () => "t",
    // GitHub's real answer for an unknown node id, measured 2026-11-27.
    request: async () => new Response(JSON.stringify({
      data: { ref0: null, rateLimit: { cost: 1, remaining: 4000, resetAt: new Date(Date.now() + 3600_000).toISOString(), limit: 5000 } },
      errors: [{ type: "NOT_FOUND", path: ["ref0"], message: "Could not resolve to a node with the global id of 'WFR_x'" }],
    }), { status: 200 }),
  })
  const result = await fetcher({ owner: "acme", repo: "app", number: 900, kind: "run", nodeId: "WFR_x" })
  assert.equal(result.status, "error")
  assert.equal(result.status === "error" && result.failure.kind, "not-found")
})
