// THE REF GRAMMAR A WORKFLOW RUN IS NAMED BY (`frizzctl watch-run`, 2026-11-27) — a target at registration
// and a `runs:` entry in a fence. Its own module with no imports, so awaiting.ts (which the board reads
// without the waker) can parse a fence entry without pulling in the GitHub reads beside it.

/** A run named by its id: `owner/repo/actions/runs/<id>` or its URL. */
export interface RunIdRef { owner: string; repo: string; runId: number }
/** A run named by the commit it is on and its workflow: `owner/repo@<sha>` with `--workflow`. */
export interface RunCommitRef { owner: string; repo: string; sha: string }
export type RunRef = RunIdRef | RunCommitRef

export function isRunIdRef(ref: RunRef): ref is RunIdRef {
  return "runId" in ref
}

// `owner/repo/actions/runs/<id>`, with or without `https://github.com/`, and with a trailing
// `/attempts/N` or `/job/J` (what a link copied from a job's page carries). Anchored at the end of the
// run segment only, so a fence entry may still carry the trailing path.
const RUN_ID_RE = /^(?:https?:\/\/github\.com\/)?([A-Za-z0-9][\w.-]*)\/([A-Za-z0-9][\w.-]*)\/actions\/runs\/(\d+)(?:\/(?:attempts\/\d+|job\/\d+))?\/?(?:[?#].*)?$/
// `owner/repo@<sha>`: a full or abbreviated (≥7) hex sha.
const RUN_COMMIT_RE = /^([A-Za-z0-9][\w.-]*)\/([A-Za-z0-9][\w.-]*)@([0-9a-fA-F]{7,40})$/

/** Parse a run target. Undefined for anything else: a ref the watcher cannot follow is refused at
 *  registration, and a fence entry that parses to nothing is unaccounted. */
export function parseRunRef(value: string): RunRef | undefined {
  const v = value.trim()
  const byId = RUN_ID_RE.exec(v)
  if (byId) {
    const runId = Number(byId[3])
    if (!Number.isSafeInteger(runId) || runId <= 0) return undefined
    return { owner: byId[1], repo: byId[2].replace(/\.git$/, ""), runId }
  }
  const byCommit = RUN_COMMIT_RE.exec(v)
  if (byCommit) return { owner: byCommit[1], repo: byCommit[2].replace(/\.git$/, ""), sha: byCommit[3].toLowerCase() }
  return undefined
}

/** A run's canonical target, the key its status book entry and its board row go by. */
export function runTarget(owner: string, repo: string, runId: number): string {
  return `${owner}/${repo}/actions/runs/${runId}`
}

/** A commit-form watch's target before its run is known: the seven characters a human compares. */
export function runCommitTarget(owner: string, repo: string, sha: string): string {
  return `${owner}/${repo}@${sha.slice(0, 7)}`
}

/** The name a workflow file goes by in a watch: its basename (`test.yml`), however it was written. */
export function workflowFileName(workflow: string): string {
  return workflow.trim().replace(/^.*\//, "")
}
