import { parseRunRef, isRunIdRef } from "./github-run-ref.ts"
import { AWAITING_FOR_MAX_MS, awaitingNeedsInput, COMMAND_WATCH_FOR_MAX_MS, awaitingQuestions, awaitingSteps, GithubIssueStatus, GithubRunStatus, GithubWatchStatus, isAwaitingItemKind, parseAwaitingDurationRaw, PR_WATCH_FOR_MAX_MS, TIMER_MAX_DELAY_SECONDS, type AwaitingHint, type AwaitingItemKind } from "@frizz/shared"

// The PR-reference vocabulary shared by the PR-watching scheduler and the board. It lives here rather
// than in scheduler.ts so a reader can resolve a ref without pulling in the whole waker; scheduler.ts
// re-exports parsePrRef/PrRef for its existing callers and tests.

export interface PrRef {
  owner: string
  repo: string
  number: number
}

// Parse a PR reference out of a hint value: `owner/repo#123` or a GitHub PR URL. Undefined when neither
// shape matches (e.g. an actions-run URL with no PR number) → that hint is simply not actionable.
// Deliberately NOT anchored (cf. the strict isValidGithubReviewTarget): a fence hint line legitimately
// carries trailing prose after the ref, and anchoring here would make those hints unparseable.
const PR_REF_RE = /(?:https?:\/\/github\.com\/)?([A-Za-z0-9][\w.-]*)\/([A-Za-z0-9][\w.-]*?)(?:\/pull\/|\/pulls\/|#)(\d+)/

export function parsePrRef(value: string): PrRef | undefined {
  const m = value.trim().match(PR_REF_RE)
  if (!m) return undefined
  const number = Number.parseInt(m[3], 10)
  if (!Number.isFinite(number) || number <= 0) return undefined
  return { owner: m[1], repo: m[2].replace(/\.git$/, ""), number }
}

// The ISSUE twin: `owner/repo#123` or a GitHub issue URL (`/issues/N`). Same owner/repo/number shape
// as a PR ref — GitHub numbers issues and pull requests from one sequence, so the ref alone cannot say
// which it is; only the URL's path segment can, and a `/pull/` URL is refused here exactly as an
// `/issues/` URL is refused by PR_REF_RE. The bare `#N` form is accepted by both, and the registration
// probe (`gh issue view` vs `gh pr view`) is what settles it.
const ISSUE_REF_RE = /(?:https?:\/\/github\.com\/)?([A-Za-z0-9][\w.-]*)\/([A-Za-z0-9][\w.-]*?)(?:\/issues\/|#)(\d+)/

export function parseIssueRef(value: string): PrRef | undefined {
  const m = value.trim().match(ISSUE_REF_RE)
  if (!m) return undefined
  const number = Number.parseInt(m[3], 10)
  if (!Number.isFinite(number) || number <= 0) return undefined
  return { owner: m[1], repo: m[2].replace(/\.git$/, ""), number }
}

// ---- THE PARK, READ OUT OF A FENCE AND CHECKED ----------------------------------------------------
// One reader for the 2026-08-15 grammar, used by BOTH the scheduler (which bumps) and the board (which
// decides Snoozed), so the two can never disagree about whether a thread is parked.

export interface AwaitingItem {
  kind: AwaitingItemKind
  /** The runtime handle or registry id as the worker wrote it. */
  value: string
}

export interface AwaitingPark {
  items: AwaitingItem[]
  /** `for:` in ms AS WRITTEN, uncapped, or null when it is missing or not a duration. NULL IS NOT A
   *  PARK. Uncapped here because the ceiling depends on what the park NAMES (parkForMaxMs), which this
   *  field alone cannot know — `parkExpiresAt` is the one place it is applied. */
  forMs: number | null
  /** `steps:` — what the HUMAN must perform. Non-empty means the park waits on them, which needs no
   *  item and no `for:`: their reply is the wake (see parkIsHonoured). */
  steps: string[]
  /** `questions:` — the worker's registered questions it is still waiting on, as lowercased ids (see
   *  awaitingQuestions). Like steps, a wait on the HUMAN: their answer is the wake. Whether every open
   *  question is named is checked against the question rows, which only the scheduler has (2026-10-05). */
  questions: string[]
}

/** Read the structural fence. Unknown keys are already dropped by the tailer's parse, so everything
 *  arriving here is an item kind or `for:`.
 *
 *  It used to collect a `reason` too, and nothing ever read it — the field outlived the one caller by
 *  long enough that `reason:` itself was retired underneath it (2026-08-24). Prose belongs to the fence
 *  BODY and is read there; a park is items and a duration. */
export function readAwaitingPark(hints: readonly AwaitingHint[]): AwaitingPark {
  const items: AwaitingItem[] = []
  let forMs: number | null = null
  for (const h of hints) {
    const value = h.value.trim()
    if (isAwaitingItemKind(h.kind)) {
      if (value) items.push({ kind: h.kind, value })
    } else if (h.kind === "for") {
      forMs = parseAwaitingDurationRaw(value)
    }
  }
  return { items, forMs, steps: awaitingSteps(hints), questions: awaitingQuestions(hints) }
}

/** What frizz can see running for one thread, in the shape the check needs. Every id a fence may name
 *  comes from one of these four sets, and each is authoritative for its own kind. */
export interface LiveActivity {
  /** Every handle a live background shell answers to — its runtime task id, its launch id, its label. */
  shells: ReadonlySet<string>
  /** Same, for live sub-agents. */
  agents: ReadonlySet<string>
  /** Armed timer ids on this thread. */
  timers: ReadonlySet<string>
  /** Registered PR watcher refs on this thread, normalized (`owner/repo#N`). */
  prs: ReadonlySet<string>
  /** Registered ISSUE watcher refs on this thread, normalized the same way. Optional only so a caller
   *  written before issues existed still type-checks; absent reads as "none registered", which makes
   *  an `issues:` entry unaccounted — the safe direction. */
  issues?: ReadonlySet<string>
  /** Armed COMMAND WATCH ids on this thread (`cmw_…`, 2026-10-11). Optional for the reason `issues` is:
   *  absent reads as "none armed", which makes a `commands:` entry unaccounted — the safe direction. */
  commands?: ReadonlySet<string>
  /** Watched PRs that wait on nothing but this side (prWaitsOnNoOne), normalized like `prs`. Optional the
   *  other way round from the two above: absent reads as "none known", so a caller holding no GitHub
   *  reading never refuses a park on a PR (parkWaitsOnThisSide). */
  idlePrs?: ReadonlySet<string>
  /** CHILD THREADS this thread may still be waiting on, by slug (child-threads.ts liveChildThreads).
   *  Optional like `issues`: absent reads as "none", which makes a `threads:` entry unaccounted. */
  threads?: ReadonlySet<string>
  /** Registered WORKFLOW RUN watchers on this thread, as `runWatchLiveKeys` spells them. Optional like
   *  `issues`: absent reads as "none registered", which makes a `runs:` entry unaccounted. */
  runs?: ReadonlySet<string>
  /** Armed BOARD WATCH ids on this thread (`bdw_…`, `frizzctl watch-board`). Optional like `issues`. */
  boards?: ReadonlySet<string>
}

const LIVE_SET: Record<AwaitingItemKind, keyof LiveActivity> = {
  shell: "shells", agent: "agents", timer: "timers", pr: "prs", issue: "issues", run: "runs", command: "commands", thread: "threads", board: "boards",
}

/** One shell or sub-agent as the fold reports it — the handles it answers to and whether it still runs. */
interface LiveHandleRow {
  state: string
  id?: string
  taskId?: string
  label?: string
}

/** What frizz can actually see running for this thread, in the shape `unaccountedItems` checks against.
 *  Here rather than in the scheduler since 2026-10-01, because the BOARD reads it too: a
 *  `status: working`/`watching` park keeps its thread out of the queue only while it is honoured, and the board
 *  and the scheduler's integrity pass must agree on what "honoured" means (needsInputParkHolds).
 *
 *  A shell and a sub-agent each answer to THREE handles, because the fence names whichever string the
 *  worker was shown: the runtime id it was handed ("Command running in background with ID: bzvtnt3ig";
 *  "agentId: a01b2d20b32feab11" in the Agent launch ack), the launch tool_use id, or the label it reads
 *  back in its own transcript. The runtime id is the one a worker actually has — the tool_use id never
 *  appears in its context — and until 2026-08-28 a sub-agent answered to only the latter two, so a
 *  worker that named the id it was handed was bumped "nothing by that name", then re-fenced with the id
 *  the correction printed and asked why there were two. Refusing a
 *  correct-but-label-shaped name would make the fence unusable for the case it exists for. */
export function liveActivityOf(
  tele: { bgShells?: readonly LiveHandleRow[]; subAgents?: readonly LiveHandleRow[] } | undefined,
  registeredPrWatches: ReadonlySet<string>,
  armedTimerIds: ReadonlySet<string>,
  registeredIssueWatches: ReadonlySet<string> = new Set(),
  armedCommandWatches: ReadonlySet<string> = new Set(),
  idlePrs?: ReadonlySet<string>,
  liveChildThreads: ReadonlySet<string> = new Set(),
  registeredRunWatches: ReadonlySet<string> = new Set(),
  armedBoardWatches: ReadonlySet<string> = new Set(),
): LiveActivity {
  const shells = new Set<string>()
  for (const sh of tele?.bgShells ?? []) {
    if (sh.state !== "running") continue
    for (const h of [sh.taskId, sh.id, sh.label]) if (h) shells.add(h)
  }
  const agents = new Set<string>()
  for (const a of tele?.subAgents ?? []) {
    if (a.state !== "running") continue
    for (const h of [a.taskId, a.id, a.label]) if (h) agents.add(h)
  }
  return { shells, agents, timers: armedTimerIds, prs: registeredPrWatches, issues: registeredIssueWatches, commands: armedCommandWatches, threads: liveChildThreads, runs: registeredRunWatches, boards: armedBoardWatches, ...(idlePrs ? { idlePrs } : {}) }
}

/** The items this fence names that frizz CANNOT account for — dead, unknown, or another thread's.
 *
 *  This is the whole safety property of the grammar. A park is honoured only when this comes back empty;
 *  anything in it means the worker declared a wait that cannot resolve, and gets bumped rather than
 *  parked. Three separate stalls in one day came from the old grammar having no equivalent (see the
 *  AwaitingHint doc block in @frizz/shared). */
export function unaccountedItems(items: readonly AwaitingItem[], live: LiveActivity): AwaitingItem[] {
  return items.filter((i) => !itemIsLive(i, live))
}

/** Does a `runs:` entry name one of these run keys (runWatchLiveKeys)? The board's own check, which holds
 *  its keys in the set it shares with PRs and issues. */
export function runEntryLive(value: string, keys: ReadonlySet<string>): boolean {
  return itemIsLive({ kind: "run", value: value.trim() }, { shells: new Set(), agents: new Set(), timers: new Set(), prs: new Set(), runs: keys })
}

function itemIsLive(i: AwaitingItem, live: LiveActivity): boolean {
  const set = live[LIVE_SET[i.kind]]
  const key = liveKey(i)
  if (set?.has(key)) return true
  // A COMMIT-FORM `runs:` entry names the commit however the worker abbreviated it, and the set holds the
  // full sha registration resolved (runWatchLiveKeys), so it matches by prefix. Seven characters at least,
  // which the ref grammar already demands.
  if (i.kind === "run" && key.includes("@")) return [...(set ?? [])].some((k) => k.includes("@") && k.startsWith(key))
  return false
}

/** The value to test against the live set. A PR is the one kind whose registry key is NORMALIZED
 *  (`owner/repo#N` — registeredPrWatchesOf) while the fence holds whatever the worker wrote, and
 *  `watch_pr` itself advertises "owner/repo#123 or a PR URL". A raw string match called a registered
 *  PR named by URL unaccounted, so the worker was bumped "NOT REGISTERED", re-registered (idempotent),
 *  re-fenced the same spelling, and went round again. Every other kind's id is minted by frizz and
 *  matches byte-for-byte or not at all. */
function liveKey(i: AwaitingItem): string {
  if (i.kind === "pr") {
    const ref = parsePrRef(i.value)
    return ref ? githubStatusKey(ref) : i.value
  }
  if (i.kind === "issue") {
    const ref = parseIssueRef(i.value)
    return ref ? githubStatusKey(ref) : i.value
  }
  if (i.kind === "run") return runFenceKey(i.value) ?? i.value
  if (i.kind === "thread") return threadFenceKey(i.value)
  return i.value
}

/** A `threads:` entry as the live set spells it: the bare slug. A worker steers a thread on another board
 *  by its link (`/project/<project>/thread/<slug>`) or as `<project>/<slug>`, and names it in the fence
 *  however it addressed it, so every one of those spellings answers to the slug (2026-12-01). */
export function threadFenceKey(value: string): string {
  const v = value.trim().replace(/[?#].*$/, "").replace(/\/+$/, "")
  const cut = v.lastIndexOf("/")
  return cut < 0 ? v : v.slice(cut + 1)
}

/** A `runs:` entry as the run live set spells it (runWatchLiveKeys): a run by id or URL as its canonical
 *  `owner/repo/actions/runs/N`, a commit-form entry as `owner/repo@<sha as written>`, lowercased because
 *  GitHub's names are case-blind. Undefined for an entry that is neither. */
export function runFenceKey(value: string): string | undefined {
  const ref = parseRunRef(value)
  if (!ref) return undefined
  return (isRunIdRef(ref) ? `${ref.owner}/${ref.repo}/actions/runs/${ref.runId}` : `${ref.owner}/${ref.repo}@${ref.sha}`).toLowerCase()
}

/** The keys a thread's armed run watchers answer to in a `runs:` entry, lowercased: a run watch answers
 *  to its run (`owner/repo/actions/runs/N`, the run book's key too), and a commit-form one ALSO to its
 *  commit as `owner/repo@<full sha>`, which a fence entry naming an abbreviation matches by prefix
 *  (itemIsLive). */
export function runWatchLiveKeys(rows: readonly { kind: string; owner: string; repo: string; number: number; run_sha?: string | null }[]): ReadonlySet<string> {
  const keys = new Set<string>()
  for (const w of rows) for (const k of runWatchKeys(w)) keys.add(k)
  return keys
}

/** One run watch's keys (see runWatchLiveKeys); none for any other row. */
export function runWatchKeys(w: { kind: string; owner: string; repo: string; number: number; run_sha?: string | null }): string[] {
  if (w.kind !== "run") return []
  const base = `${w.owner}/${w.repo}`.toLowerCase()
  return [
    ...(w.number > 0 ? [`${base}/actions/runs/${w.number}`] : []),
    ...(w.run_sha ? [`${base}@${w.run_sha.toLowerCase()}`] : []),
  ]
}

/** A run's key in the run status book: its canonical target, lowercased, as runWatchKeys spells it. */
export function runBookKey(owner: string, repo: string, runId: number): string {
  return `${owner}/${repo}/actions/runs/${runId}`.toLowerCase()
}

/** Is this a park frizz will honour — at least one item, every item live, and a usable `for:`?
 *
 *  AT LEAST ONE ITEM is not pedantry. An awaiting fence naming nothing is a worker claiming to wait with
 *  no way to be woken, which is precisely the silent stall the grammar exists to make impossible.
 *
 *  STEPS ARE THE ONE WAIT THAT NEEDS NEITHER (2026-10-03). A fence listing `steps:` waits on the HUMAN,
 *  and the human is the one party frizz never has to watch: the thread sits in their queue
 *  (awaitingNeedsInput reads steps as `true`), and their reply — the card's Done, or anything they
 *  type — is itself the wake. Any item named beside the steps must still be live, and a
 *  `for:` beside them still runs out (parkExpiresAt), as a re-check the worker asked for.
 *
 *  QUESTIONS ARE THE SAME WAIT (2026-10-05): `questions:` names registered questions the worker still
 *  needs answered, and the answer is the wake. That every open question is named is the scheduler's
 *  check (evalParkIntegrity), not this one's — it needs the question rows.
 *
 *  A PARK ON NOTHING BUT PRS THAT WAIT ON THIS SIDE IS NOT A WAIT EITHER (parkWaitsOnThisSide): every
 *  item is registered and its watcher armed, but no news is coming, so the park would sit out its whole
 *  `for:` (180 days, for a PR). */
export function parkIsHonoured(park: AwaitingPark, live: LiveActivity): boolean {
  const onHuman = parkOnHuman(park)
  if (park.items.length === 0 && !onHuman) return false
  if (park.forMs === null && !onHuman) return false
  if (!onHuman && parkWaitsOnThisSide(park, live)) return false
  return unaccountedItems(park.items, live).length === 0
}

/** Does this park name nothing but PRs that wait on this side (`live.idlePrs`)? One PR that someone else
 *  will move, or any other item, is a real wait, so the check is on the whole park, not item by item. And
 *  a park on the HUMAN is exempt in parkIsHonoured: `steps:` naming the merge beside the PR is exactly
 *  the handoff a park like this should have been.
 *
 *  A RUN OF QUIET PARKS IS NOT ONE OF THESE. A rule that queued three `watching` parks across a day, each
 *  answering the worker's own timer or an expired park, was proposed beside this one (colinhacks/frizz#70)
 *  for threads polling another thread for a grant. Replayed over this machine's 364 Claude transcripts
 *  (2026-10-28), it fired on four threads, every one a periodic job the maintainer runs on purpose and none
 *  of them stuck: two vulnerability-database watchers (a pass every 6h, then daily), a daily runtime-pin
 *  check, a to-do refresh every 7h. Each does real work on every wake and parks because nothing came of
 *  it, which is exactly what a poll that never pays off looks like from here. */
export function parkWaitsOnThisSide(park: AwaitingPark, live: LiveActivity): boolean {
  return park.items.length > 0 && park.items.every((i) => i.kind === "pr" && live.idlePrs?.has(liveKey(i)) === true)
}

/** Does the park wait on the HUMAN — steps to perform, or questions to answer? Either needs no item and
 *  no `for:`, because the human's reply is the wake and the thread sits in their queue meanwhile. */
export function parkOnHuman(park: AwaitingPark): boolean {
  return park.steps.length > 0 || park.questions.length > 0
}

/** Does this fence keep a NEW-CONTRACT thread out of the queue (see `needsInputRequired` in
 *  @frizz/shared)? The worker answered `status: working` or `status: watching` (or the older
 *  `needs_input: false`), and the park is one frizz can honour and has not run out. Anything less —
 *  `needs_input`, no answer, a dead name, an elapsed `for:` — and the thread queues, which is the safe
 *  direction: a wrong answer must never be a way to disappear. Which band it sits in once out of the
 *  queue is board.deriveWaitStatus's call, not this one's.
 *
 *  `fenceAtMs` is when the fence landed (the worker's last word). An unknown instant does NOT hold —
 *  without it there is no `for:` to run out, and a park that cannot run out is the stall this grammar
 *  was built to make impossible. */
export function needsInputParkHolds(hints: readonly AwaitingHint[], live: LiveActivity, fenceAtMs: number, nowMs: number): boolean {
  if (awaitingNeedsInput(hints) !== false) return false
  const park = readAwaitingPark(hints)
  if (!parkIsHonoured(park, live)) return false
  const expiresAt = parkExpiresAt(park, fenceAtMs)
  return expiresAt !== null && nowMs < expiresAt
}

/** SOURCE 12's cap on CORRECTIVE bumps (scheduler evalParkIntegrity): three corrected rests in a row, and
 *  the next one is not corrected. Here rather than in the scheduler since 2026-12-01, because the board
 *  reads it too: a refused quiet park stays out of the queue only while a correction is still owed
 *  (refusedParkInCorrection). The count comes back for an honoured park, a ```question fence that
 *  registers, and a message the human types (scheduler evalParkBumpRelease). */
export const PARK_BUMP_MAX = 3

/**
 * Is this thread's corrective allowance spent, as far as a correction for `restedAt` is concerned?
 *
 * ONE REST SPENDS ONE BUMP (2026-10-13). Every counted correction anchors its count on the REST it
 * corrects (storage countParkBump is a no-op for an anchor it has already counted), so a rest with two
 * things wrong costs what a rest with one does. Until then each correction counted for itself: a broken
 * ```question fence beside an ```awaiting fence naming a dead shell drew SOURCE 14's correction and
 * SOURCE 12's, spent two of the three bumps, and a second such rest silenced the thread.
 *
 * The rest that took the LAST bump is therefore not spent for its own second correction: the count says
 * three rests were corrected, and this is still the third. A rest draws at most one correction per cause
 * (the delivery id), so that is bounded by the handful of causes there are.
 */
export function parkCapSpent(row: { park_bumps?: number | null; park_bump_anchor?: string | null }, restedAt: string): boolean {
  return (row.park_bumps ?? 0) >= PARK_BUMP_MAX && row.park_bump_anchor !== restedAt
}

/** How long the board keeps a refused quiet park out of the queue while Frizz corrects the worker
 *  (refusedParkInCorrection). The scheduler ticks every 10s and waits up to 60s for a finished shell's or
 *  sub-agent's own completion notice before it says so itself (OWN_COMPLETION_NOTICE_GRACE_MS), and a
 *  delivered correction starts a turn within seconds, which takes the thread off the at-rest rules
 *  altogether. A rest still sitting there after this long was not corrected, and goes to the human. */
export const PARK_CORRECTION_HOLD_MS = 3 * 60_000

/**
 * A REFUSED QUIET PARK IS A CORRECTION FOR THE WORKER, NOT NEWS FOR THE HUMAN (2026-12-01).
 *
 * The worker said `status: working` or `status: watching`: this rest is not for the human. Frizz could
 * not honour the park (a name it cannot see, no `for:`, a `for:` that ran out, PRs that wait on this
 * side), and the scheduler is already telling the worker so (SOURCE 12) or waking it to re-check. Until
 * 2026-12-01 the board queued the thread the moment the park failed, so the human got a card with nothing
 * on it while Frizz and the worker sorted out a fence between themselves (reported from the Reylo board:
 * a worker named the Copywriter thread it had steered under `threads:`, was refused, and the human asked
 * "This is not actionable for a human").
 *
 * The thread is held out while a correction is still owed — the rest has not spent the corrective cap
 * (parkCapSpent) — and for PARK_CORRECTION_HOLD_MS after the park stopped holding. A worker that keeps
 * writing a park Frizz cannot honour spends the cap, and the next rest queues; a rest nothing corrects
 * queues once the window is out. So the worker's word cannot hide a thread nothing will wake, which is
 * the rule the quiet park was built on (needsInputParkHolds).
 *
 * `finished` is the fold's retired shells and sub-agents: a park whose named work finished under it
 * stopped holding when that work ended, not when the worker rested, and the runtime's own completion
 * notice is about to wake the worker.
 */
export function refusedParkInCorrection(input: {
  hints: readonly AwaitingHint[]
  live: LiveActivity
  row: { park_bumps?: number | null; park_bump_anchor?: string | null }
  restedAt: string | undefined
  nowMs: number
  finished?: readonly { id?: string; taskId?: string; label?: string; finishedAt?: string }[]
}): boolean {
  if (awaitingNeedsInput(input.hints) !== false || !input.restedAt) return false
  const restMs = Date.parse(input.restedAt)
  if (!Number.isFinite(restMs)) return false
  const park = readAwaitingPark(input.hints)
  if (parkOnHuman(park)) return false
  const honoured = parkIsHonoured(park, input.live)
  const expiresAt = parkExpiresAt(park, restMs)
  const expired = expiresAt !== null && input.nowMs >= expiresAt
  if (honoured && !expired) return false
  let refusedAt = honoured && expiresAt !== null ? expiresAt : restMs
  if (!honoured) {
    const named = new Set(park.items.map((i) => i.value))
    for (const done of input.finished ?? []) {
      const at = Date.parse(done.finishedAt ?? "")
      if (Number.isFinite(at) && at > refusedAt && [done.id, done.taskId, done.label].some((h) => h && named.has(h))) refusedAt = at
    }
  }
  if (input.nowMs - refusedAt >= PARK_CORRECTION_HOLD_MS) return false
  // An expiry is not a correction: the scheduler wakes the worker to re-check whatever the count says.
  return (honoured && expired) || !parkCapSpent(input.row, input.restedAt)
}

/** The ceiling this park's `for:` may reach, which depends on WHAT IT NAMES.
 *
 *  A park is one sentence about every item in it, so it can only be as long as its shortest-lived kind:
 *  a shell or a sub-agent dies with the session, and a day is already generous for one. A park naming
 *  nothing but PULL REQUESTS is a different object — an external PR sits unreviewed for as long as its
 *  maintainers take — and capping that one at a day is what woke a thread daily for four days against a
 *  PR nobody had touched. Mixed ⇒ the low ceiling, because the shell in the list is still a shell. */
export function parkForMaxMs(park: AwaitingPark): number {
  // Steps or questions alone move on the HUMAN's clock, which is no more a day's than a maintainer's
  // review is.
  if (park.items.length === 0) return parkOnHuman(park) ? PR_WATCH_FOR_MAX_MS : AWAITING_FOR_MAX_MS
  // A timer outlives the worker, too. Its own wake ends the wait; a day-long park would wake
  // the worker every day until then. Keep the shorter ceiling of anything waiting alongside it.
  if (park.items.some((i) => i.kind === "timer")) {
    const others = park.items.filter((i) => i.kind !== "timer")
    const timerMax = TIMER_MAX_DELAY_SECONDS * 1000
    return others.length ? Math.min(timerMax, parkForMaxMs({ ...park, items: others })) : timerMax
  }
  // An issue earns the PR's ceiling for the PR's reason: it sits on its maintainers' clock too.
  if (park.items.every((i) => i.kind === "pr" || i.kind === "issue")) return PR_WATCH_FOR_MAX_MS
  // A COMMAND WATCH earns its own registration's ceiling, a week (2026-10-11): it is a server-run check
  // with its own `for`, not a process of the session's, so the day a shell gets is the wrong clock for
  // it — a park on an npm version stuck in review would be bumped daily for a wait that is healthy. A
  // park mixing it with PRs or issues takes the week too, the shorter of the two.
  if (park.items.every((i) => i.kind === "command" || i.kind === "pr" || i.kind === "issue")) return COMMAND_WATCH_FOR_MAX_MS
  // A BOARD WATCH alone takes the PR's ceiling (2026-12-07): it waits on other threads coming to rest,
  // which is everything an orchestrator does, and a daily bump on a healthy watch is a wake for nothing.
  if (park.items.every((i) => i.kind === "board" || i.kind === "pr" || i.kind === "issue")) return PR_WATCH_FOR_MAX_MS
  return AWAITING_FOR_MAX_MS
}

/** When a park that landed at `fenceAtMs` runs out. Capped by `parkForMaxMs`, so this cannot return an
 *  instant beyond the ceiling the park's own items earn. */
export function parkExpiresAt(park: AwaitingPark, fenceAtMs: number): number | null {
  if (park.forMs === null || !Number.isFinite(fenceAtMs)) return null
  return fenceAtMs + Math.min(park.forMs, parkForMaxMs(park))
}

// ---- THE WATCHED-PR STATUS BOOK -------------------------------------------------------------------
// One reading per PR, published by the scheduler's poller and read by the board. It lives in a setting
// rather than a table because it is a pure CACHE of GitHub's own answer: every entry is replaceable,
// nothing reconciles against it, and an entry for a PR nobody watches any more is a few stale bytes.
//
// The KEY and the parser live here, beside `parsePrRef`, so the board can read the book without pulling
// in the whole waker — the same reason `parsePrRef` moved here in the first place.
export const GITHUB_STATUS_SETTING = "waker.github.status.v1"

export type GithubStatusBook = Record<string, GithubWatchStatus>

/** The book as stored, validated entry by entry. A malformed entry is DROPPED rather than failing the
 *  whole read: this decides a queue rule, and one bad row must not take a whole board's worth of PR
 *  status with it. An older frizz's book simply reads as fewer entries. */
export function readGithubStatusBook(raw: unknown): GithubStatusBook {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  const out: GithubStatusBook = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const parsed = GithubWatchStatus.safeParse(value)
    if (parsed.success) out[key] = parsed.data
  }
  return out
}

/** The book's key for a ref — the same `owner/repo#N` string the fence's watch row is targeted by, so
 *  the card, the queue rule and the poller all name one PR one way. */
export function githubStatusKey(ref: PrRef): string {
  return `${ref.owner}/${ref.repo}#${ref.number}`
}

/** A WATCHED PR THAT NOTHING WILL MOVE UNLESS THIS SIDE ACTS: open, CI settled (no job running, none held
 *  for a maintainer's approval), not in a merge queue or on auto-merge, opened by the signed-in account, and
 *  its next act ours. Red CI or a conflict needs our push; a green, mergeable PR with no review still
 *  requested, which that account may merge, needs our merge. Every field the call rests on must be KNOWN:
 *  an absent one (the `gh` fallback, a reading from before 2026-10-27) is never read as "nobody".
 *
 *  A PR waiting on someone else's review or merge stays a real wait, however long it takes. What this
 *  catches is the five "ready, unmerged" PRs that sat 180-day parks in Snoozed with green CI and only the
 *  maintainer's merge left (one project, 2026-10-25), and the two whose red CI their workers had
 *  decided not to fix. A park on nothing else is not honoured (parkWaitsOnThisSide). */
export function prWaitsOnNoOne(status: GithubWatchStatus | undefined): boolean {
  if (!status || status.state !== "open" || status.mergePath !== "none" || status.viewerAuthored !== true) return false
  if (status.checks === "running" || status.running > 0 || status.gated > 0) return false
  if (status.checks === "failing" || status.merge === "conflicting") return true
  return status.merge === "mergeable" && status.viewerCanMerge === true && status.reviewRequested === false
}

/** The book's PRs that wait on no one (prWaitsOnNoOne), as `LiveActivity.idlePrs`.
 *
 *  ONLY A READING TAKEN AFTER THE REST CAN JUDGE IT (2026-11-06). A worker's ordinary last move is to push
 *  the fix and park on the watcher, and the book then still holds the poll before the push: red CI, nobody
 *  else to fix it. That refused the park with "CI FAILED, and nobody else will push the fix" about the
 *  commit the worker had just replaced, and queued the thread for up to a poll. A reading older than the
 *  rest cannot know what the worker did on the way to it, so it is left for the next poll, at most a minute
 *  off, to decide. `restedAtMs` is NaN for a thread with no rest on record, which excludes nothing. */
export function idlePrsOf(book: GithubStatusBook, restedAtMs: number): ReadonlySet<string> {
  return new Set(Object.keys(book).filter((key) => prWaitsOnNoOne(book[key]) && !(Date.parse(book[key].polledAt) < restedAtMs)))
}

// ---- THE WATCHED-ISSUE STATUS BOOK ----------------------------------------------------------------
// The issue twin of the PR book above: its own setting, because the two entries have different shapes
// and `readGithubStatusBook` validates every entry against the PR one — an issue reading in that book
// would be dropped as malformed. Keyed by the same `owner/repo#N`; a PR and an issue never share a
// number in one repo, and even if a worker registered #7 both ways, each book only ever holds its own.
export const GITHUB_ISSUE_STATUS_SETTING = "waker.github.issue.status.v1"

export type GithubIssueStatusBook = Record<string, GithubIssueStatus>

export function readGithubIssueStatusBook(raw: unknown): GithubIssueStatusBook {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  const out: GithubIssueStatusBook = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const parsed = GithubIssueStatus.safeParse(value)
    if (parsed.success) out[key] = parsed.data
  }
  return out
}

// ---- THE WATCHED-RUN STATUS BOOK ------------------------------------------------------------------
// The workflow-run twin of the two books above (`frizzctl watch-run`, 2026-11-27): its own setting for
// the issue book's reason — a different shape, which the PR book's validator would drop. Keyed by the
// run's canonical `owner/repo/actions/runs/N` (github-run.ts runTarget). Read by the board's chip, the
// worker's `watch-run list`, and the queue rule that counts a queued or running run as moving
// (runReadingAsCi).
export const GITHUB_RUN_STATUS_SETTING = "waker.github.run.status.v1"

export type GithubRunStatusBook = Record<string, GithubRunStatus>

export function readGithubRunStatusBook(raw: unknown): GithubRunStatusBook {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  const out: GithubRunStatusBook = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const parsed = GithubRunStatus.safeParse(value)
    if (parsed.success) out[key] = parsed.data
  }
  return out
}

/** How many runs the book keeps, oldest dropped first — a cache, and a run nobody watches any more is
 *  a few stale bytes. */
const GITHUB_RUN_STATUS_CAP = 200

/** Write one run's reading into the book. Shared by the poller and by registration, which seeds the
 *  reading GitHub's REST run gave it so the worker's read-back and the board say something before the
 *  first poll. */
export function publishGithubRunStatus(storage: { getSetting(key: string): unknown; setSetting(key: string, value: unknown): void }, key: string, reading: GithubRunStatus): void {
  const raw = storage.getSetting(GITHUB_RUN_STATUS_SETTING)
  const book = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {}
  delete book[key]
  book[key] = reading
  const keys = Object.keys(book)
  for (const stale of keys.slice(0, Math.max(0, keys.length - GITHUB_RUN_STATUS_CAP))) delete book[stale]
  storage.setSetting(GITHUB_RUN_STATUS_SETTING, book)
}

/** A run's reading in the PR book's shape, for the queue and band rules that ask "is CI moving?" of every
 *  registered watch (board.ciInMotion): a queued or running run is `running`, exactly as a PR's CI is; a
 *  run held on an environment is the PR's approval gate (`running: 0`, `gated: 1`), which does not move by
 *  itself; a completed one is a verdict. `viewerAuthored` stays absent, so prWaitsOnNoOne never reads a
 *  run as a PR waiting on this side. */
export function runReadingAsCi(run: GithubRunStatus): GithubWatchStatus {
  const completed = run.status === "completed"
  const green = completed && (run.conclusion === "success" || run.conclusion === "neutral" || run.conclusion === "skipped")
  return {
    checks: completed ? (green ? "passing" : "failing") : "running",
    running: run.status === "queued" || run.status === "in_progress" ? Math.max(1, run.jobs - run.done) : 0,
    passed: 0,
    failed: run.failing.length,
    skipped: 0,
    gated: run.status === "waiting" ? Math.max(1, run.held.length) : 0,
    gating: run.held,
    failing: run.failing,
    merge: "unknown",
    state: "open",
    polledAt: run.polledAt,
    ...(run.head ? { head: run.head } : {}),
  }
}
