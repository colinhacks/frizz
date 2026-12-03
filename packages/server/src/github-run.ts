// THE WORKFLOW RUN WATCHER'S OWN GITHUB READS (`frizzctl watch-run`, 2026-11-27), and the ref grammar a
// run is named by.
//
// WHY A RUN WATCHER AT ALL. A worker waiting on a release run or main's CI had two ways to do it, and both
// were bad. `frizzctl monitor` is refused unless the thread runs in `bypassPermissions` (command-watch.ts),
// and `auto` has been the default since 2026-11-06; so threads waited with a background polling shell —
// about 250 MB, a process that keeps the Mac from hibernating, a loop each worker wrote afresh — and the
// one state that never resolves by itself, a run held on an environment's approval, was easy to sleep
// straight through. Measured 2026-11-25 against reylosql/reylo run 45656829814 while it was held on `npm`:
// ONE GraphQL request with Frizz's read-only App credential, `node(id:)` on the run's `node_id`, returned
// the run, every job (`checkSuite.checkRuns`) and `pendingDeploymentRequests` (`npm / 24971536236 / true /
// colinhacks`) at a cost of 1 point. So a run rides the PR watcher's batched poll (github-review.ts), and
// the few reads that are not that poll live here: registration's probe, the commit form's lookup of its
// run, and the failed step a wake names.
//
// EVERY READ IS FRIZZ'S OWN CREDENTIAL (runFrizzGh), never the operator's sign-in, for the reason the PR
// watcher gives: these run all night with the screen locked.
import { appInstallField } from "./github-app-install.ts"
import { runFrizzGh } from "./github-credential.ts"
import { conciseGhError } from "./scheduler.ts"
import { isRunIdRef, workflowFileName, type RunRef } from "./github-run-ref.ts"

export * from "./github-run-ref.ts"

/** What GitHub's REST run says at registration, enough to answer the worker and seed the watch. */
export interface RunProbeRun {
  id: number
  nodeId: string
  /** `queued`, `in_progress`, `waiting`, `completed`, … as REST spells it. */
  status: string
  conclusion?: string
  name?: string
  runNumber?: number
  attempt?: number
  url?: string
  head?: string
}

export type RunProbe =
  /** `appInstall`: as on PrProbe (scheduler.ts), the missing GitHub App install that explains a refusal. */
  | { ok: false; reason: string; appInstall?: string }
  /** `sha`/`workflow` are the commit form's, resolved: the full sha and the workflow's file name. `run` is
   *  the run the target names, or for the commit form the newest run of that workflow on that commit, if
   *  one has started. */
  | { ok: true; sha?: string; workflow?: string; run?: RunProbeRun }

const GH_TIMEOUT_MS = 15_000

async function ghApi(path: string): Promise<unknown> {
  const { stdout } = await runFrizzGh(["api", path], { timeout: GH_TIMEOUT_MS, maxBuffer: 4_000_000 })
  return JSON.parse(stdout)
}

function probeRunOf(raw: unknown): RunProbeRun | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const r = raw as Record<string, any>
  if (!Number.isSafeInteger(r.id) || typeof r.node_id !== "string" || !r.node_id || typeof r.status !== "string") return undefined
  return {
    id: r.id,
    nodeId: r.node_id,
    status: r.status,
    ...(typeof r.conclusion === "string" && r.conclusion ? { conclusion: r.conclusion } : {}),
    ...(typeof r.name === "string" && r.name ? { name: r.name } : {}),
    ...(Number.isSafeInteger(r.run_number) ? { runNumber: r.run_number } : {}),
    ...(Number.isSafeInteger(r.run_attempt) ? { attempt: r.run_attempt } : {}),
    ...(typeof r.html_url === "string" && r.html_url ? { url: r.html_url } : {}),
    ...(typeof r.head_sha === "string" && r.head_sha ? { head: r.head_sha } : {}),
  }
}

/** The newest run of `workflow` on `sha`, or undefined when none has started. `workflow` is a file name
 *  or a numeric id, both of which the REST path takes. */
export async function newestWorkflowRun(owner: string, repo: string, workflow: string, sha: string): Promise<RunProbeRun | undefined> {
  const body = await ghApi(`repos/${owner}/${repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?head_sha=${sha}&per_page=20`) as { workflow_runs?: unknown[] }
  const runs = (Array.isArray(body?.workflow_runs) ? body.workflow_runs : [])
    .map((r) => ({ run: probeRunOf(r), created: Date.parse(String((r as { created_at?: unknown })?.created_at ?? "")) }))
    .filter((r): r is { run: RunProbeRun; created: number } => r.run !== undefined)
  runs.sort((a, b) => (b.created || 0) - (a.created || 0) || b.run.id - a.run.id)
  return runs[0]?.run
}

/** CAN FRIZZ READ THIS RUN — asked at registration, for the reason probePrReadable is: a watcher that
 *  could never fire is refused on the spot rather than armed. The commit form asks three things instead:
 *  that the commit exists (and its full sha), that the workflow exists (and its file name, so the name a
 *  worker wrote and the file it lives in are one watch), and whether its run has started yet. */
export async function probeRunReadable(ref: RunRef, workflow?: string): Promise<RunProbe> {
  try {
    if (isRunIdRef(ref)) {
      const run = probeRunOf(await ghApi(`repos/${ref.owner}/${ref.repo}/actions/runs/${ref.runId}`))
      return run ? { ok: true, run } : { ok: false, reason: "GitHub's answer for that run was not one Frizz could read" }
    }
    if (!workflow) return { ok: false, reason: "a commit target needs `--workflow <file or name>`" }
    const commit = await ghApi(`repos/${ref.owner}/${ref.repo}/commits/${ref.sha}`) as { sha?: unknown }
    const sha = typeof commit?.sha === "string" && /^[0-9a-f]{40}$/.test(commit.sha) ? commit.sha : undefined
    if (!sha) return { ok: false, reason: `no commit \`${ref.sha}\` in ${ref.owner}/${ref.repo}` }
    const file = await resolveWorkflowFile(ref.owner, ref.repo, workflow)
    if (!file.ok) return file
    const run = await newestWorkflowRun(ref.owner, ref.repo, file.file, sha)
    return { ok: true, sha, workflow: file.file, ...(run ? { run } : {}) }
  } catch (err) {
    const reason = conciseGhError(err)
    return { ok: false, reason, ...await appInstallField(ref.owner, ref.repo, reason) }
  }
}

/** A workflow named by file (`test.yml`, `.github/workflows/test.yml`) or by its `name:` (`Test Linux`),
 *  as its file name. A file is asked for directly; a name is looked up in the repository's workflows. */
async function resolveWorkflowFile(owner: string, repo: string, workflow: string): Promise<{ ok: true; file: string } | { ok: false; reason: string }> {
  const asFile = workflowFileName(workflow)
  if (/\.ya?ml$/i.test(asFile)) {
    try {
      const body = await ghApi(`repos/${owner}/${repo}/actions/workflows/${encodeURIComponent(asFile)}`) as { path?: unknown }
      return { ok: true, file: typeof body?.path === "string" ? workflowFileName(body.path) : asFile }
    } catch (err) {
      return { ok: false, reason: `no workflow \`${asFile}\` in ${owner}/${repo} (${conciseGhError(err)})` }
    }
  }
  const body = await ghApi(`repos/${owner}/${repo}/actions/workflows?per_page=100`) as { workflows?: { name?: unknown; path?: unknown }[] }
  const all = Array.isArray(body?.workflows) ? body.workflows : []
  const hit = all.find((w) => typeof w.name === "string" && w.name.toLowerCase() === workflow.trim().toLowerCase())
  if (hit && typeof hit.path === "string") return { ok: true, file: workflowFileName(hit.path) }
  const names = all.flatMap((w) => typeof w.path === "string" && workflowFileName(w.path) ? [workflowFileName(w.path)] : []).slice(0, 12)
  return { ok: false, reason: `no workflow named \`${workflow}\` in ${owner}/${repo}${names.length ? ` (its workflow files: ${names.join(", ")})` : ""}` }
}

/** The step a red job failed at, read when a wake names it — never in the batched poll, where nesting
 *  `steps` under 100 jobs multiplies the query's cost. Undefined when GitHub names none or the read fails:
 *  a wake without the step still names the job and its log. */
export async function failedJobStep(owner: string, repo: string, jobId: number): Promise<string | undefined> {
  try {
    const body = await ghApi(`repos/${owner}/${repo}/actions/jobs/${jobId}`) as { steps?: { name?: unknown; conclusion?: unknown }[] }
    const steps = Array.isArray(body?.steps) ? body.steps : []
    const failed = steps.find((s) => s?.conclusion === "failure") ?? steps.find((s) => s?.conclusion === "timed_out" || s?.conclusion === "cancelled")
    return typeof failed?.name === "string" && failed.name ? failed.name : undefined
  } catch {
    return undefined
  }
}

/** WHEN THE RUN'S CURRENT ATTEMPT STARTED — REST's `run_started_at`, with the attempt it belongs to. GraphQL
 *  has no such field: `WorkflowRun.createdAt` is attempt 1's, and so is the check suite's. Measured
 *  2026-11-27 on denoland/deno run 45975057189 (attempt 2: `run_started_at` 12:28:11Z, `createdAt` 09:36:03Z)
 *  and microsoft/vscode run 46057412206 (attempt 2 of "re-run failed jobs": 92 check runs on the suite, 46
 *  under LATEST, 18 of those started before `run_started_at`: attempt 1's passed jobs, which REST lists
 *  under attempt 2 with their old ids, and all green, since every red job is re-run). Read once per
 *  attempt change, never in the batched poll. Undefined when the read fails. */
export async function runAttemptStart(owner: string, repo: string, runId: number): Promise<{ attempt: number; startedAtMs: number } | undefined> {
  try {
    const body = await ghApi(`repos/${owner}/${repo}/actions/runs/${runId}`) as { run_attempt?: unknown; run_started_at?: unknown }
    const startedAtMs = Date.parse(String(body?.run_started_at ?? ""))
    return Number.isSafeInteger(body?.run_attempt) && Number.isFinite(startedAtMs) ? { attempt: body.run_attempt as number, startedAtMs } : undefined
  } catch {
    return undefined
  }
}
