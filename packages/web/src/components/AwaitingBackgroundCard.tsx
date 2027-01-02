// THE resting card — one card, three surfaces. A thread whose top-level turn has come to rest while
// its OWN dispatched work (sub-agents / launched background shells) is still live is not stalled and is
// not waiting on the human: it is waiting on results it kicked off. Server-derived
// (board.deriveAwaitingBackground); this module only renders it.
//
// It renders on the DRAWER and the FULL-SCREEN page, because the rest is a fact about the thread. On the
// QUEUE it renders too — but only for the shape that queues, and the event-Snooze is passed in as
// `actions` there (parking a card is a queue verb, and the queue is where a card you don't want to look
// at costs you something). The drawer and standalone page pass none, since you opened the thread
// deliberately and have nothing to dismiss (maintainer 2026-07-25).
//
// WHICH SHAPE QUEUES has flipped twice, and the current split is the point of this card's two voices:
//   • rest on a live SUB-AGENT — excused from the queue (board.deriveNeedsYou, 2026-07-30). The child
//     returns and re-invokes the parent within seconds, so the thread is mid-flight in substance and
//     there is nothing for the human to do. The drawer and the full-screen page are then the ONLY places
//     this state is stated in words, which raises the stakes on the card rather than lowering them.
//   • rest on a background SHELL alone — QUEUED (maintainer 2026-08-04). A shell is detached;
//     the thread has finished its turn in every sense that matters to the operator, so it is a handoff.
//     Shells were briefly excused too (2026-08-01) and that is what this reverses.
//
// Without it those surfaces showed NOTHING at rest: the shimmer stops and the transcript just ends,
// which reads as "the agent died" for exactly the threads that are healthiest. (The shimmer coming back
// on afterwards is CORRECT, not a bug — a child's <task-notification> lands as a re-invoking user record
// and the parent genuinely resumes; measured 15/15 times on a live worker thread, with idle windows as
// short as 0.13s. This card is what makes that alternation legible.)
import { createContext, Fragment, memo, useContext, useEffect, useState, type ReactNode } from "react"
import { Bot, Check, ChevronRight, CircleAlert, CircleCheck, CircleDashed, CircleDot, CircleSlash, CircleX, Clock, GitMerge, GitPullRequestClosed, Hourglass, ListTodo, Radio, RefreshCw, TerminalSquare, X, type LucideIcon } from "lucide-react"
import { githubReadingStale, shortCommit, type AwaitingHint, type BgShellView, type GithubIssueStatus, type GithubWatchStatus, type ThreadView, type ThreadWatchView } from "@frizz/shared"
import { awaitingFenceTitle, awaitingStepItems, awaitingSteps, childHeldOnHuman, childThreadWaiting, commandRunClause, displayTitle, isDirectSubAgent } from "@frizz/shared"
import { githubRefUrl } from "../lib/githubRef.ts"
import { runCounterDanger, runCounterLabel, runRefUrl, runStatusLine, runVerdict, runWatchName } from "../lib/runWatch.ts"
import { localFileDragProps } from "../lib/localFileDrag.ts"
import { noteGithubRefs } from "../lib/githubHovercards.ts"
import { AWAITING_KIND, AWAITING_NO_PROSE, awaitingProseBlock, carriesOwedSteps, owesStepsAtRest, prWatchRefs, SHELLS_KIND, showsRestingCard, STEPS_CARRIED_KIND, STEPS_CLOSED_KIND, STEPS_COMPLETED_KIND, STEPS_KIND } from "../lib/awaitingPresentation.ts"
import { CHILD_DISMISS_NOUN, CHILD_DISMISS_TITLE, CHILD_DISMISS_VERB, CHILD_RESTED_DOT_CLASS, CHILD_STALE_DOT_CLASS, CHILD_STALE_SHELL_TITLE, CHILD_STALE_TITLE, CHILD_THREAD_LOADER_LABEL, CHILD_THREAD_NEEDS_YOU, CHILD_THREAD_RESTED_TITLE, CHILD_THREAD_STALE_TITLE, CHILD_THREAD_WAITING, CHILD_THREAD_WAITING_TITLE, checksCounterLabel, issueCounterLabel } from "../lib/childOps.ts"
import { childThreadStartedAt, childThreadState, heldChildState } from "../lib/childThreads.ts"
import { subAgentProfileCell } from "../lib/subAgentProfile.ts"
import { useChildThreads } from "../hooks.ts"
import { compactElapsedSince, formatRuntimeElapsed } from "../lib/durationLabels.ts"
import { useNowMs } from "../lib/liveClock.ts"
import { compactAge } from "../lib/activityTime.ts"
import { useMarkdownHtml } from "../lib/useMarkdown.ts"
import { restingOnSteps, type StepsReply } from "../lib/stepsAnswer.ts"
import { openThread, pushBackgroundShellDrawer, pushMonitorDrawer, pushSubAgentDrawer, pushTimerDrawer, showToast } from "../store.ts"
import { rpc } from "../api/rpc.ts"
import { useIsMobile } from "../lib/mobile.ts"
import { snoozeUntilActivityAndAdvance } from "../lib/mobileTriage.ts"
import { threadLifecycleAvailability } from "../lib/threadLifecycle.ts"
import { SHELL_WATCHED_NOTE } from "../lib/threadOps.ts"
import { RestSnoozeInBarContext } from "../lib/threadContexts.ts"
import { useRecommendedAction } from "../lib/sendScope.tsx"
import { restingCardWins, type RungThread } from "./runtimeStatusRung.ts"
import { ICON_LABEL_NUDGE } from "../lib/iconAlign.ts"
import { sameFields, sameProps } from "../lib/sameWhileEqual.ts"
import { heldCallback, heldKey } from "../lib/heldCallback.ts"
import { PRIMER, PRIMER_DANGER_LINK } from "../lib/primer.ts"
import { LinkedHtml } from "./LinkedHtml.tsx"
import { LineBone } from "./Skeleton.tsx"
import { LiveSteps, StepsList, useStepsList, type StepsListStatus } from "./AwaitingSteps.tsx"
import { SnoozeCaret, useSnoozeActions } from "./SnoozeMenu.tsx"
import { CARD_ACTION_EXPLAINER, CardActions, CARD_BODY, CARD_LINK, CARD_PRIMARY_ACTION, CARD_SPLIT, CARD_SPLIT_ACTION, CARD_SPLIT_CARET, CARD_SPLIT_SEAM, TranscriptCard, WRAP_ANYWHERE } from "./TranscriptCard.tsx"
import { AppLink, threadLinkHref } from "./AppLink.tsx"
import { ChildAttentionMark } from "./AttentionMark.tsx"

// Name what the thread is ACTUALLY waiting on. Three real cases, and the sentence has to be true in all
// of them: "sub-agents" is wrong for a shell-only thread (a launched dev server is not a child whose
// result you await), so shells get their own noun; and a thread with BOTH kinds live must name both
// rather than silently dropping the shells behind the agent count.
//
// The noun is "background shell", which is what the maintainer calls them and what the card's own title
// now says (it was the vaguer "background task" while the two shapes shared one title).
//
// The count is DIRECT children only. The sentence below says "it dispatched", and a descendant — a
// sub-agent's own sub-agent, which `subAgents` also carries now so the rows can nest — was dispatched by
// the child, not by this thread's worker. Counting them would make the sentence false.
// PR WATCHERS ARE THE THIRD KIND (2026-08-13), and they are listed exactly like the other two rather
// than getting a card of their own: the awaiting fence no longer offers a park action for a PR wait
// (lib/awaitingPresentation), so this card and its Snooze are the one place a parked watcher is
// stated in words and the one control for hiding it.
export function prWatcherCount(thread: Pick<ThreadView, "watches">): number {
  return (thread.watches ?? []).filter((w) => w.kind === "github" && w.state === "armed").length
}

// `watchers: false` is for the sentence that ends "…it dispatched": a PR watcher is not dispatched, it
// is PARKED ON, and naming it there makes the sentence false. That branch names it in its own clause.
export function awaitingBackgroundSubject(
  thread: Pick<ThreadView, "subAgents" | "bgShells" | "watches">,
  opts: { watchers?: boolean } = {},
): string {
  const agents = (thread.subAgents ?? []).filter((a) => isDirectSubAgent(a) && a.state === "running").length
  const shells = (thread.bgShells ?? []).filter((s) => s.state === "running").length
  const watchers = opts.watchers === false ? 0 : prWatcherCount(thread)
  // Each kind names itself and the list is comma-joined with a trailing "and" — a thread can genuinely
  // have all three out, and silently dropping one behind another's count is what this replaced.
  const parts = [
    agents > 0 ? `${agents} sub-agent${agents === 1 ? "" : "s"}` : null,
    shells > 0 ? `${shells} background shell${shells === 1 ? "" : "s"}` : null,
    watchers > 0 ? `${watchers} PR watcher${watchers === 1 ? "" : "s"}` : null,
  ].filter((p): p is string => p !== null)
  if (parts.length === 0) return "0 background shells" // unreachable via the card's own gate; never an empty sentence
  if (parts.length === 1) return parts[0]
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`
}

// Whether the thread is genuinely WAITING or merely still has something running — the distinction the
// rail now draws with two different marks (groups.sessionIndicatorKind: a live sub-agent spins, a
// shell-only rest pulses), and the card has to agree with it. A dispatched sub-agent returns and
// re-invokes its parent, so "awaiting the results" is exactly right. A launched dev server never returns
// anything; saying the thread awaits its results describes a wait that is not happening.
function awaitsResults(thread: Pick<ThreadView, "subAgents">): boolean {
  return (thread.subAgents ?? []).some((a) => isDirectSubAgent(a) && a.state === "running")
}

// "when one of them finishes" is false of a single thing, and a thread with exactly one is the common
// case — so the pronoun agrees with the count rather than assuming the plural. SHELLS ONLY: a watcher is
// never the subject of this sentence any more, because it has a row of its own further down.
function liveShellCount(thread: Pick<ThreadView, "bgShells">): number {
  return (thread.bgShells ?? []).filter((s) => s.state === "running").length
}

/** Is there any work the SENTENCE has to name — i.e. work with no row of its own? A watched PR gets a
 *  row, so a rest on watchers alone needs no prose at all: the heading says the thread is waiting and the
 *  rows say on what. Counting the same watchers in a sentence directly above the rows is the restatement
 *  the maintainer called busy (2026-08-14). */
function hasUnrowedWork(thread: Pick<ThreadView, "subAgents" | "bgShells">): boolean {
  return awaitsResults(thread) || liveShellCount(thread) > 0
}

// The KIND (TranscriptCard's KindLabel, the small line over the title), and it is CONDITIONAL for the same
// reason the body sentence is. Everything below was written about the card's TITLE, which is what these
// words were until 2026-10-13; they moved into the kind line unchanged when every block type took the kind
// head, and the title under it is now only ever the worker's own `title:`. "Background shells running"
// is the maintainer's own name for the shell-only rest (2026-08-04) and it is the shape that now carries
// a queue card, so that is the title the human meets in the queue. A rest on a live SUB-AGENT is a
// different state on a different surface — it is genuinely awaiting a result, and calling it "background
// shells" would name work it never launched — so it keeps the older title.
//
// THE AWAITING TITLE IS ONE WORD (maintainer 2026-08-24, off the round-5 mockups). "Awaiting background work" was carrying the specifics the card now states
// better below it — the worker's own prose and a row per thing — so the heading only has to name the
// STATE. The shell-only title survives because that shape is not awaiting anything and its name was
// ruled explicitly.
//
// The GLYPH follows the title. An hourglass is a WAIT, which is true of the sub-agent rest and false of
// the shell one: a queued handoff behind a detached shell is not waiting on anything, and stamping the
// wait mark on it would contradict the whole reason it is in the queue.
// NO KIND-SPECIFIC TITLE FOR A WATCHER. This briefly read "PR watcher armed" here, which quietly
// rebuilt the very card the consolidation removed — a bespoke PR-watcher card, just on a different
// surface (maintainer 2026-08-13).
//
// So the kind-naming title survives for EXACTLY the case the maintainer named it for — a rest on
// background shells and nothing else (2026-08-04) — and every other shape takes the generic one. That
// keeps it honest in both directions: "Background shells running" never names work the thread did not
// launch, and no new kind gets a heading of its own. The sentence beneath is where the specifics live.
//
// THE WORKER MAY NAME IT ITSELF (maintainer 2026-08-26), because only the worker knows what this particular wait IS is true
// of every park and specific to none. A `title:` in the fence frontmatter REPLACED the derived heading
// until 2026-10-13; it now rides UNDER the kind as the card's title (awaitingFenceTitle, read by the card
// itself), so the kind and the specifics are each said once. It WRAPS, and it is capped at parse time
// (AWAITING_TITLE_MAX) only so a worker cannot write a paragraph into a heading: the card already
// carries its full prose one line below.
//
// STEPS TAKE A THIRD KIND, "Awaiting human", and only because their wait is of a different kind: the
// reader is the one being waited on, so the card is a to-do rather than a status.
//
// THE HINTS ARE A PARAMETER, not `thread.lastFence`, and that is what lets ONE card state a fence the
// BOARD no longer holds: the tailer clears `lastFence` on the user record that bumps the thread, and
// this card is still the one drawn at that rest (see the `fence` prop below).
export function awaitingBackgroundKind(
  thread: Pick<ThreadView, "subAgents" | "bgShells" | "watches">,
  hints: readonly AwaitingHint[],
): string {
  return awaitingSteps(hints).length > 0 ? STEPS_KIND : shellsAlone(thread) ? SHELLS_KIND : AWAITING_KIND
}

/** Background shells and nothing else — the one shape with a title of its own. An armed timer
 *  disqualifies it the same way a PR watcher does: the card then holds a Timers group too, and a
 *  kind-naming title over a mixed table names only half the wait. */
function shellsAlone(thread: Pick<ThreadView, "subAgents" | "bgShells" | "watches">): boolean {
  const shells = (thread.bgShells ?? []).filter((s) => s.state === "running").length
  return shells > 0 && !awaitsResults(thread) && prWatcherCount(thread) === 0 && armedTimerWatches(thread).length === 0 &&
    // …and so does an armed command watch, for the same reason: its group shares the table.
    armedCommandWatches(thread).length === 0
}

/** The thread's armed timers, as the board's watch rows state them (kind "timer" since 2026-08-24 —
 *  before that a timer park reached this card nowhere at all). */
function armedTimerWatches(thread: Pick<ThreadView, "watches">): ThreadWatchView[] {
  return (thread.watches ?? []).filter((w) => w.kind === "timer" && w.state === "armed")
}

/** The thread's armed command watches, as the board's watch rows state them (kind "command" since
 *  2026-10-13 — before that a park on one reached this card nowhere, see CommandWatchRow). */
export function armedCommandWatches(thread: Pick<ThreadView, "watches">): ThreadWatchView[] {
  return (thread.watches ?? []).filter((w) => w.kind === "command" && w.state === "armed")
}

/** A card drawn with no owning thread — a fence in a SUB-AGENT's own transcript, which is a real
 *  surface with no board row behind it. It has no live work, so it has no rows and no shell-only
 *  heading; stating that once here beats an optional chain at every reader below. */
const NO_LIVE_WORK: Pick<ThreadView, "id" | "subAgents" | "bgShells" | "watches"> = { id: "", subAgents: [], bgShells: [], watches: [] }
const NO_HINTS: readonly AwaitingHint[] = []

// Whether the card may answer its steps — in lib/stepsAnswer since 2026-10-12, because the prompt box
// asks the same thing before it lets a ticked box ride its send.
export { restingOnSteps }

/** The watched PRs that get a CHIP: the `prs:` the fence names which the wait table does not already
 *  row. A registered PR is a github row below — verdict glyph, check counts, the same link — so a chip
 *  for it too would be one PR twice on a card that was trimmed for exactly that. What is left is a
 *  `prs:` entry nothing registered, whose ref then exists NOWHERE else on the card, and the card is
 *  about it (maintainer 2026-07-31). */
function unrowedWatchRefs(thread: Pick<ThreadView, "watches">, hints: readonly AwaitingHint[]) {
  const rowed = new Set((thread.watches ?? []).filter((w) => w.kind === "github" && w.state === "armed").map((w) => w.target))
  return prWatchRefs(hints).filter((w) => !rowed.has(w.ref))
}

/** One watched PR reference. A worker writes each `prs:` entry by hand, so a ref that isn't
 *  `owner/repo#N` still says WHAT is being watched — it degrades to muted text in the same position
 *  rather than to a dead link or to nothing at all.
 *
 *  A valid ref carries `data-gh-ref`, so the app-wide hovercard layer (GithubHovercards) opens the PR's
 *  card on it exactly as on a `#123` in prose — the fence line is the only place the ref exists, and
 *  the card is what tells the reader which PR that is without leaving. Pre-noted at render, as prose
 *  is, so the first hover is never blank. */
function WatchedRef({ watch }: { watch: { ref: string; url: string | null } }) {
  // Only an `owner/repo#N` has a hovercard. A run's ref links to the run and opens no card.
  const card = githubRefUrl(watch.ref) ? watch.ref : undefined
  useEffect(() => {
    if (card) noteGithubRefs([card])
  }, [card])
  if (!watch.url) return <span className="text-[12px] text-muted">{watch.ref}</span>
  return (
    <a href={watch.url} target="_blank" rel="noreferrer noopener" data-gh-ref={card} className={`${CARD_LINK} text-[12px]`}>
      {watch.ref}
    </a>
  )
}

// ---- ONE ROW PER WATCHED PR ----------------------------------------------------------------------
//
// So the row is GitHub's merge box on ONE line: its own state glyph, the ref, the check counts and the
// merge verdict. The count VOCABULARY is GitHub's, because the human has just come from there and a
// second set of words for one fact is a second thing to learn.
//
// IT WAS THREE LINES UNTIL 2026-08-14 — a prose verdict ("All checks have passed"), the same verdict as
// counts ("— 7 successful"), and a merge sentence under it ("This branch has no conflicts with the base
// branch") — and four PRs then filled eleven lines with three ways of saying green. Each fact now
// appears exactly once, in its shortest true form:
//   • the GLYPH carries the verdict, so the words carry only what the glyph cannot: the numbers.
//   • the counts drop the prose headline that restated them.
//   • the merge verdict joins the same line, and only when it is not already implied (below).
//
// AN UNPOLLED PR SAYS "Checking…", not "no checks". They are different facts — frizz has not looked yet
// versus this PR has no CI — and only the second of them means the wait is nearly over. The same
// distinction decides the queue rule server-side, where not-knowing never parks a thread.

// The merge verdict, appended to the counts. Two of GitHub's four states are SILENT here, for two
// different reasons:
//   • UNKNOWN — GitHub computes mergeability asynchronously and reports it while still thinking, so a
//     phrase for it would say "frizz has not heard back" in words that sound like a verdict.
//   • BLOCKED WHILE CI IS RED OR RUNNING — "blocked" is then just the checks restated, which is the
//     doubling this row exists to remove. It survives on a GREEN PR, where it is the one thing the
//     counts do not say: CI is done and something else (a review, a required branch) still holds it.
const MERGE_CLAUSE: Record<GithubWatchStatus["merge"], string | null> = {
  mergeable: "no conflicts",
  blocked: "merge blocked",
  conflicting: "has conflicts",
  unknown: null,
}

function mergeClause(status: GithubWatchStatus): string | null {
  if (status.state !== "open") return null
  if (status.merge === "blocked" && status.checks !== "passing" && status.checks !== "none") return null
  return MERGE_CLAUSE[status.merge]
}

// `1cap` is the RESOLVED font's cap height, so this puts a symmetric 1em glyph's ink on the cap band in
// system-ui at any size — nothing to re-measure when the type scale moves.
// It needs a shared baseline to align against, hence `items-baseline` on every row.
//
// NO INK TRIM ON THE MARK, and that is a MEASURED result rather than an omission. The usual
// glyph-beside-text problem is a bare glyph wearing dead box on both sides; a lucide CIRCLE at size 12
// paints ~11.5 of its 12 box px, so it behaves like a text run. Measured on this row
// (scripts/ink-gaps.mjs, dsf 4, sans): glyph→ref 6.50px against ref→headline 6.27px, both on one
// `gap-1.5`. A -1px trim "to be safe" made it WORSE (5.50 vs 6.27). 0.23px is inside the instrument's
// own noise floor — leave it.
export const ON_CAP = "shrink-0 self-baseline translate-y-[calc(0.5em_-_0.5cap)]"

/** RUNNING CHECKS SPIN (maintainer 2026-08-14). A static amber dot claimed "in progress" without showing it.
 *
 *  A RING, not lucide's Loader2: the row's other three marks are 12px circles, so a ring keeps ONE
 *  circular footprint down the mark column and the gutter does not jitter as a PR goes running → green.
 *  Same idiom as the inline ring ChatView already uses. `motion-safe:` because a continuous animation is
 *  exempt from the micro-interaction default only when the reader has not asked for stillness.
 *
 *  Since 2026-08-29 this is the SUB-AGENT row's spinner only; a running PR draws GitHub's own icon
 *  (ChecksInProgress below). */
function Spinner({ tone }: { tone: string }) {
  return <span aria-hidden className={`inline-block size-3 rounded-full border ${tone} border-t-transparent motion-safe:animate-spin ${ON_CAP}`} />
}

/** A RUNNING PR WEARS GITHUB'S OWN IN-PROGRESS CHECK ICON, traced from GitHub's DOM rather than evoked
 *  (maintainer 2026-08-29, with a screenshot of the merge box). The plain ring above read as a generic loader; the human has
 *  just come from GitHub, and the same mark for the same fact is one less thing to translate.
 *
 *  GitHub's icon is three parts on a 16-box (read off github.com/…/pull/N/checks on 2026-08-29): a filled
 *  dot `r=4`; a full ring track `r=7`, `stroke-width=2`, at reduced opacity; and a bright QUARTER arc
 *  (`M15 8A7 7 0 0 1 8 15`, butt caps) on the same ring, rotating once a second, linear. The track's
 *  opacity is the one number the two GitHub surfaces disagree on: the Checks tab's SVG says `.5`, while
 *  the merge box in the maintainer's screenshot measures rgb(53,42,19) over rgb(2,4,8) — the attention
 *  colour at 0.25 — and the merge box is the surface this row mirrors, so 0.25 wins. The colour is
 *  Primer's `fgColor-attention` (the screenshot's dot samples rgb(211,154,33)); Tailwind's `amber-400`
 *  that this mark wore before rendered `#ffb900`, brighter and pinker than the thing it evoked. It now
 *  comes from `lib/primer.ts` with the row's other three verdicts, which is where that reading lives.
 *  Drawn at 12 through the 16 viewBox so it scales with the column's other 12px circles:
 *  dot ⌀6, ring ⌀12 with a 1.5px pen.
 *
 *  Only the ring GROUP spins — the dot is concentric so spinning it would be invisible, but rotating the
 *  whole svg would also rotate the cap-band translate it sits on. `origin-center` on an SVG `<g>` resolves
 *  against the view-box (transform-box's SVG default), i.e. 8 8 — the ring's own centre. */
function ChecksInProgress() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" width={12} height={12} fill="none" stroke="currentColor" overflow="visible" className={ON_CAP} style={{ color: PRIMER.fgAttention }}>
      <circle cx="8" cy="8" r="4" fill="currentColor" stroke="none" />
      <g strokeWidth="2" className="origin-center motion-safe:animate-spin">
        <circle cx="8" cy="8" r="7" opacity="0.25" />
        <path d="M15 8A7 7 0 0 1 8 15" />
      </g>
    </svg>
  )
}

/** GITHUB'S STATE COLOURS, NOT TAILWIND'S NEAREST HUE (`lib/primer.ts` carries the readings). This row
 *  sits inches under the hovercard's `#238636` "Open" pill and its `#3fb950` "+316", and `emerald-500`
 *  renders `#00bc7d` — 32° of hue away, a teal beside a green (maintainer 2026-08-31). A bare 12px glyph takes the `fg*` family, never the `bg*Emphasis` fill.
 *
 *  The CircleDashed arms stay on the app's `muted`, deliberately: "frizz has not polled this PR yet" is
 *  not a GitHub state, so no Primer colour means it. */
function ChecksGlyph({ status, now }: { status: GithubWatchStatus | undefined; now: number }) {
  if (!status) return <CircleDashed size={12} className={`${ON_CAP} text-muted-60`} />
  if (status.state === "merged") return <GitMerge size={12} className={ON_CAP} style={{ color: PRIMER.fgDone }} />
  if (status.state === "closed") return <GitPullRequestClosed size={12} className={ON_CAP} style={{ color: PRIMER.fgDanger }} />
  // NO LIVE READING, THE SAME MARK AS NOT HAVING POLLED YET (2026-11-06). A red or green circle is the
  // loudest claim on the row, and past githubReadingStale nobody is renewing it. A commit CI has not
  // reported on takes the mark too, rather than the spinner: nothing has been seen moving, and the limit on
  // that wait exists because sometimes nothing will.
  if (githubReadingStale(status, now) || status.newHeadSince) return <CircleDashed size={12} className={`${ON_CAP} text-muted-60`} />
  if (status.checks === "failing") return <CircleX size={12} className={ON_CAP} style={{ color: PRIMER.fgDanger }} />
  if (status.checks === "passing") return <CircleCheck size={12} className={ON_CAP} style={{ color: PRIMER.fgSuccess }} />
  // GATED CI DOES NOT SPIN. `checks` reads `running` for it — correctly, since nothing has settled — but
  // the spinner promises motion that is not happening: those workflows are stopped until a maintainer
  // approves them. GitHub draws its own "action required" mark in the attention colour rather than the
  // in-progress arc, so this does too, and it stays a static 12px lucide circle like the two verdicts
  // above it, on the same cap-band correction.
  if (status.gated > 0 && status.running === 0) return <CircleAlert size={12} className={ON_CAP} style={{ color: PRIMER.fgAttention }} />
  if (status.checks === "running") return <ChecksInProgress />
  return <CircleDashed size={12} className={`${ON_CAP} text-muted-60`} />
}

/** "2 failing, 1 in progress, 9 successful" — GitHub's own count words, and only the counts that are
 *  nonzero: a row of zeroes reads as noise, and every count that is there is a count worth reading.
 *
 *  SEVERITY FIRST, and the order is fixed rather than per-state: the number that decides what the human
 *  does is the failing one, and a reader scanning four rows should find it in the same place on each.
 *  It is also what survives the row's `truncate` on a narrow queue card — measured at a 368px card, a
 *  red PR renders "2 failing, 1 in progress, 9 succ…", losing the count that matters least. */
export function checkCountLine(status: GithubWatchStatus): string {
  const parts = [
    status.failed > 0 ? `${status.failed} failing` : null,
    // AWAITING APPROVAL SITS WITH THE FAILURES, not with the successes, because it is the count that
    // decides what the human does: a gated workflow needs somebody to press a button, and no amount of
    // waiting produces one. It outranks "in progress" for the same reason failing does.
    status.gated > 0 ? `${status.gated} awaiting approval` : null,
    status.running > 0 ? `${status.running} in progress` : null,
    status.passed > 0 ? `${status.passed} successful` : null,
    // LAST, and only when there is something to qualify. A skip is not a result; it is here so a lone
    // "3 successful" beside 12 of them cannot read as a full green build.
    status.skipped > 0 ? `${status.skipped} skipped` : null,
  ].filter((p): p is string => p !== null)
  return parts.join(", ")
}

/** The whole right-hand side of a row: what the checks say, then the merge verdict, on one line.
 *
 *  Merged/closed outrank everything — a merged PR's CI is history. Otherwise the counts speak and the
 *  glyph beside them carries the verdict they used to spell out in prose. */
export function watchStatusLine(status: GithubWatchStatus | undefined, nowMs = Date.now()): string {
  if (!status) return "Checking…" // frizz has not polled yet — NOT "no checks"
  if (status.state === "merged") return "Merged"
  if (status.state === "closed") return "Closed"
  const commit = status.head ? shortCommit(status.head) : undefined
  const counts = checkCountLine(status)
  const merge = mergeClause(status)
  // "No checks" rather than an empty left half: a PR with no CI at all is a real state, and the wait
  // then hangs entirely on the merge verdict beside it. A commit CI has not reported on yet is not that.
  const lead = status.newHeadSince ? `Waiting for CI${commit ? ` on ${commit}` : ""}` : counts || "No checks"
  const line = [lead, merge].filter((p): p is string => p !== null).join(" · ")
  // WHICH COMMIT, AND WHEN (2026-11-06). The row has room for one fact, and this sentence is where the
  // rest goes: the commit the verdict belongs to, and for a stale reading what it last said and how long ago.
  const on = commit && !status.newHeadSince ? ` · on ${commit}` : ""
  return githubReadingStale(status, nowMs)
    ? `Last read ${compactAge(status.polledAt, nowMs)}: ${line}${on}`
    : `${line}${on}`
}

/** THE ROW'S READING: ONE fact, the one that decides what the reader does next — and the whole sentence
 *  above (watchStatusLine) rides the row's tooltip. The sentence was the status until 2026-10-08, and it
 *  was the widest thing in the table ("2 failing, 1 in progress, 9 successful · view failures"; maintainer).
 *
 *  The words are the ops strip's counter (checksCounterLabel — "1 failed", "9 held", "14 running", "29
 *  green", "merged"), so the strip and this table never count one PR in two vocabularies. Two merge facts
 *  outrank the counts it would otherwise lead with, each the one thing the glyph cannot say: a conflict
 *  (no amount of waiting fixes it), and a GREEN PR that still cannot merge ("blocked" — a review or a
 *  required branch holds it, by the same rule mergeClause keeps). Failures outrank both: they are red on
 *  the glyph already, and the count is the link to them. Unpolled says "Checking…", never nothing — an
 *  unpolled PR and one with no CI are different facts (the second is simply silent). */
export function watchCounterLine(status: GithubWatchStatus | undefined, nowMs = Date.now()): string | undefined {
  if (!status) return "Checking…"
  // A merge fact goes as stale as a count, so neither of the two below may outrank the age.
  if (status.state === "open" && status.failed === 0 && !githubReadingStale(status, nowMs)) {
    if (status.merge === "conflicting") return "conflicts"
    if (status.merge === "blocked" && status.checks === "passing") return "blocked"
  }
  return checksCounterLabel(status, nowMs)
}

// ---- ONE ROW SHAPE, EVERY KIND -------------------------------------------------------------------
// Maintainer 2026-08-15, choosing the shape off the mockup sheet
//
// So: mark · name · light-gray status right-justified · chevron. Every status ends against its chevron
// (or a chevron-wide spacer), so the statuses line up down ONE right edge across the group headings. The
// same right-justified light-gray reading the child-op rows already use under the prompt box (ChildOpRow,
// maintainer 2026-07-27) — one language, two surfaces.
//
// EACH ROW IS ITS OWN FLEX LINE, not a subgrid row (2026-10-08). The four tracks were shared by every
// row from 2026-08-15, and a shared status track is as wide as the WIDEST status in the table: one red
// PR's check summary took half the rail, and every sub-agent and saved file under it got the other half
// — 107px — for its title, wrapping each one onto three lines. On its own line a row's name gives up only
// its OWN status's width. Nothing visible was bought by the sharing: the statuses are right-justified, so
// their one edge is the chevron's, and every mark is a 12px box, so the names start on one column anyway.
//
// THE CHEVRON IS THE SAME GLYPH ON EVERY ROW even though the destinations differ (GitHub in a new tab,
// the shell's output drawer, the sub-agent's transcript). An earlier draft split it — an external arrow
// for a PR, a chevron for the rest — which is more literal and reads as two kinds of affordance on one
// list. The maintainer chose consistency, and it is the better call: the chevron means "this row opens",
// which is true of all three.
//
// A ROW WITH NOTHING TO OPEN RENDERS NON-INTERACTIVE — no chevron, no hover, no focus stop. Never a
// disabled control (which announces an affordance that is not there) and never a dropped row (which
// hides live work). That is ChildOpRow's settled policy for an id-less child, applied here.

// NO `gap-x` ON THE ROW, and that is the whole reason the margins below exist. One gap sets ONE
// distance, and this row's three boundaries want three: the mark belongs to the name (tight), the name
// and the status are opposite ends of the row (the flex-1 name owns that space), and the chevron is the
// status's handle (medium). A gap is also a BOX distance, and two of the four cells are mostly empty box
// — so the numbers here are INK, measured with the row's own probe at dsf 6, sans and mono.
//
// `px-2` INSETS every mark from the row's hover fill, and WaitGrid's `-mx-2` gives that inset back, so
// the ink stays on the content edge it always sat on while the fill reaches 8px past it on both sides.
// Without it the chevron's ink ran to 1.88px from the fill's right edge and the mark sat flush on its
// left (maintainer 2026-10-08). A row in a TREE (the
// rail's edited files) indents by setting its left padding inline: its `indent` plus the same 8px.
const ROW = "group relative flex items-baseline rounded-sm px-2 text-[12px] leading-5"
/** The inset every row keeps inside its hover fill, in px — ROW's `px-2`, for the tree rows that set
 *  their left padding inline. */
export const ROW_INSET = 8
// ml-1.5 → 6.5px of ink between the mark and the name, which is the figure the old single-row layout was
// measured and left at (a -1px "safety" trim made it worse). A lucide circle at 12 inks ~10 of its box,
// so it behaves like a text run and needs no trim of its own.
//
// THE NAME WRAPS rather than truncating (maintainer 2026-10-08, choosing it off a mockup sheet: every
// title on the /full rail had been cut to two or three words, a one-line name getting 107px of a 308px
// rail). Wrapped, it keeps its whole width and the row simply grows; `items-baseline` keeps the mark, the
// status and the chevron on its FIRST line. Two lines at most: a sub-agent or a saved file is named in a
// handful of words, and a third line read as a paragraph in a column of titles (maintainer 2026-10-08).
// A TIMER takes one (`oneLine`): its name is the prompt the worker armed it with, which runs to a
// paragraph and is an instruction rather than a title, so the row reads its opening and the tooltip
// carries the rest.
// A tree row (the edited files) still truncates: a basename is one token and wrapping it breaks a word.
// No `min-w-*` here: each use sets its own, and two in one class list resolve by stylesheet order.
const NAME = "ml-1.5 font-medium text-fg/90"
const NAME_WRAP = `${NAME} line-clamp-2 break-words`
const NAME_TREE = `${NAME} min-w-0 flex-1 truncate`
/** The light-gray status. It keeps its own width and the name's `flex-1` eats the slack, so the status
 *  lands against the chevron at the card's right edge; `text-right` matters only once it truncates.
 *  `ml-3` is only a floor — the distance the reader actually sees is whatever the name leaves.
 *
 *  THE NAME KEEPS HALF THE ROW (NAME_FLOOR), and a longer status is the one that truncates: one red
 *  PR's "2 failing, 1 in progress, 9 successful · view failures" would otherwise take the whole row (it
 *  took 271px of the 308px rail as a shared grid track, maintainer 2026-09-02). Truncated, it keeps its
 *  severity-first opening, which is what checkCountLine orders it for. The floor sits on the NAME rather
 *  than a 50% cap on the status because a cap left the name 112px on the rail, and `colinhacks/frizz#412`
 *  wrapped mid-token at `#4`. */
const STATUS = "ml-3 min-w-0 truncate text-right text-muted-70"
/** Half the row for the name — or for the name and its ×, which travel together. See STATUS. */
const NAME_FLOOR = "min-w-1/2 flex-1"

/** The whole row is the target, so the name's link stretches over it (`after:inset-0` against the row's
 *  `relative`). A real <a>/<button> rather than a click handler on the div: right-click, middle-click and
 *  the keyboard all keep working, and any OTHER link in the row — the failures link — sits above the
 *  overlay as a sibling rather than nesting inside it, which is invalid and would swallow its own click. */
const STRETCH = "outline-none after:absolute after:inset-0 after:rounded-sm focus-visible:after:ring-1 focus-visible:after:ring-fg/60"

function Chevron({ expanded, pending }: { expanded?: boolean; pending?: boolean }) {
  // A CHEVRON IS MOSTLY EMPTY BOX — lucide's paints ~4.3 of its 13 box px, ~4.9 of dead space on each
  // side — so both of its distances have to be set in INK, not in box. Measured on this row at dsf 6
  // (the probe reads an SVG child's getBoundingClientRect, which IS its ink box):
  //
  //   BEFORE, at `-mr-0.5` and the row's shared `gap-x-2.5`:
  //     ink to the card's content edge  3.88px   — while the mark on the left sits flush at 0
  //     status ink → chevron ink       14.88px   — wider than the 13.00px measured before the spacing fix
  //   AFTER, with these two:            1.88px and  7.88px — identical in BOTH fonts, which is the point
  //                                     of setting them in px against an ink measurement rather than in
  //                                     em against a cap height that moves.
  //
  // `ml-[3px]` sets the pair distance (3 + ~4.9px of dead box ≈ 8px of ink, so the chevron reads as the
  // status's handle rather than floating between it and the card edge); `-mr-[4px]` pulls the ink back
  // toward the content edge the mark column already sits on. A further -1px to close the last 1.88px was
  // drafted and rejected: 1.88px of optical inset at a card's edge reads as intentional, and dead flush
  // against a 12px rounded corner does not.
  //
  // `pointer-events-none`: the cap-band translate lifts the glyph over the name's stretched overlay, so a
  // press on the chevron, the row's own "this opens" mark, landed on the glyph and opened nothing
  // (measured 2026-11-19 on a phone, where the right end of a row is where a thumb goes).
  //
  // An open/close row turns it down while open, as a group heading's chevron does (GroupHeading).
  return <ChevronRight size={13} aria-hidden className={`${ON_CAP} pointer-events-none ml-[3px] -mr-[4px] text-muted-35 transition-[color,rotate] ${pending ? "" : "group-hover:text-muted-70"} ${expanded ? "rotate-90" : ""}`} />
}

/** THE SAME ROWS IN THE PHONE'S ⋯ SHEET (MobileThreadActionsSheet WorkListView). Provided, every WaitRow under
 *  it is drawn at the sheet's size, and what a row opens goes through `open`, which closes the sheet first.
 *  A context rather than a prop, so each kind's row (AgentRow, BgShellRow, GithubWatchRow, …) says what it is
 *  once, for the rail and the phone alike. */
export const PhoneWaitRowsContext = createContext<{ open: (then?: () => void) => void } | null>(null)

// The sheet's file row (MobileThreadActionsSheet LinkRow): a 56px target, a 19px mark column, the name over
// its status. A phone has no hover, so a settled row says "stale" or "rested" in words (`settled`), where the
// rail leaves them to the tooltip, and its × is a finger's size.
//
// The marks are the rail's own 12px ones, scaled, so a child's state is drawn by one piece of code. They are
// centered in a slot as tall as the name's line, which makes the cap-band lift they carry (ON_CAP) wrong here.
// The center is 4.5px down, and its half pixel is a translate: `items-center` put it in the layout, where Chrome
// snapped the scaled box a whole pixel and drew every mark 0.5px low (0.00px now, dark and light).
function PhoneWaitRow({ mark, name, status, onOpen, href, title, testKind, testId, dismiss, oneLine, settled, depth = 1, pending, open }: WaitRowProps & { open: (then?: () => void) => void }) {
  const nameClass = `block text-[15.5px] leading-[21px] text-fg ${oneLine ? "truncate" : "line-clamp-2 break-words"}`
  const stretch = "text-left outline-none after:absolute after:inset-0"
  const label = href && onOpen
    ? <AppLink href={href} data-wait-open onNavigate={() => open(onOpen)} className={`${nameClass} ${stretch}`}>{name}</AppLink>
    : href
    ? <a href={href} target="_blank" rel="noreferrer noopener" data-wait-open onClick={() => open()} className={`${nameClass} ${stretch}`}>{name}</a>
    : onOpen
    ? <button type="button" data-wait-open onClick={() => open(onOpen)} className={`w-full ${nameClass} ${stretch}`}>{name}</button>
    : <span className={nameClass}>{name}</span>
  return (
    <div
      data-wait-row={testId}
      data-wait-kind={testKind}
      title={title}
      className="relative flex min-h-[56px] items-start gap-[14px] px-[18px] py-[9px] has-[[data-wait-open]:active]:bg-hover has-[[data-wait-open]:focus-visible]:bg-hover"
      style={depth > 1 ? { paddingLeft: 18 + Math.min(depth - 1, 3) * 20 } : undefined}
    >
      <span className="flex h-[21px] w-[19px] shrink-0 items-start justify-center">
        <span className="mt-1 flex translate-y-[0.5px] scale-[1.4] [&>*]:!translate-y-0 [&>*]:!self-center">{mark}</span>
      </span>
      <span className="min-w-0 flex-1">
        {label}
        <span data-wait-status className="block truncate text-[12.5px] leading-[17px] text-muted">{settled && <span data-wait-settled>{settled} · </span>}{status}</span>
      </span>
      {dismiss && (
        <button
          type="button"
          onClick={dismiss.onDismiss}
          aria-label={dismiss.label}
          className="relative -my-[3px] -mr-3 flex size-11 shrink-0 self-center items-center justify-center rounded-full text-muted outline-none active:bg-hover focus-visible:bg-hover"
        >
          <X size={17} />
        </button>
      )}
      {(href || onOpen || pending) && <ChevronRight size={15} aria-hidden className="pointer-events-none shrink-0 self-center text-muted-70" />}
    </div>
  )
}

export function WaitRow(props: WaitRowProps) {
  const phone = useContext(PhoneWaitRowsContext)
  return phone ? <PhoneWaitRow {...props} open={phone.open} /> : <TableWaitRow {...props} />
}

type WaitRowProps = Parameters<typeof TableWaitRow>[0]

function TableWaitRow({ mark, name, status, onOpen, expanded, onPrewarm, href, ghRef, title, testKind, testId, indent, dismiss, oneLine, pending, dragPath }: {
  mark: ReactNode
  name: ReactNode
  status: ReactNode
  onOpen?: () => void
  /** A row that opens IN PLACE (the rail's asides) rather than somewhere else: whether it is open now. */
  expanded?: boolean
  /** The local file this row stands for, so the row drags out as that file (lib/localFileDrag.ts). */
  dragPath?: string
  /** The ops strip's stop/clear × (ChildOpRow), for the rows that REPLACE that strip: the /full rail's
   *  sub-agents and shells (maintainer 2026-07-30). Absent ⇒ no ×; the card leaves it to the strip beneath it. */
  dismiss?: { onDismiss: () => void; title: string; label: string }
  /** Truncate the name to one line instead of wrapping it (a timer's prompt — see NAME). */
  oneLine?: boolean
  /** What the row opens is still being read: its chevron stands where it will be, and nothing is pressable. */
  pending?: boolean
  /** Left inset in px for a row in a TREE (the rail's edited files), added to the row's own 8px. A tree
   *  row's name truncates rather than wraps (see NAME). */
  indent?: number
  /** Fired when a pointer rests on the row, or the row's control takes focus — the row's chance to
   *  fetch what the click is about to need. Must be idempotent and silent: it runs on a HOVER. */
  onPrewarm?: () => void
  /** Alone, a web page the row opens in a new tab. With `onOpen`, the in-app address `onOpen` takes the
   *  page to (a child thread): the row is then a link (AppLink), so ⌘-click opens it in a new tab. */
  href?: string
  /** The `owner/repo#N` key of a GitHub row, stamped as `data-gh-ref` so the app-wide hovercard layer
   *  (GithubHovercards, delegated off the document) opens the PR's card on it exactly as it does on a
   *  `#123` in prose. The anchor STRETCHES over the whole row, so the whole row summons the card — which
   *  is right, because the whole row is the link. */
  ghRef?: string
  title?: string
  testKind: "github" | "shell" | "agent" | "thread" | "timer" | "command" | "file" | "link" | "aside"
  testId: string
  /** What a settled row is, in a word, for the phone's row alone: the table leaves it to the mark and the tooltip. */
  settled?: string
  /** How far below the thread the row's sub-agent is, which the phone's row indents by. The table draws no tree. */
  depth?: number
}) {
  const tree = indent !== undefined
  // The name is the row's `flex-1` — unless a × follows it, when the pair is, so the × sits directly
  // after the name rather than at the far end of the slack.
  const wrap = oneLine ? `${NAME} truncate` : NAME_WRAP
  const nameClass = tree ? NAME_TREE : dismiss ? `${wrap} min-w-0` : `${wrap} ${NAME_FLOOR}`
  const open = href && onOpen
    ? (
      <AppLink
        href={href}
        onNavigate={onOpen}
        title={title}
        onMouseDown={(e) => e.stopPropagation()}
        className={`${nameClass} ${STRETCH} group-hover:underline group-hover:decoration-fg/40 group-hover:underline-offset-2`}
      >
        {name}
      </AppLink>
    )
    : href
    ? (
      <a
        href={href}
        target="_blank"
        rel="noreferrer noopener"
        title={title}
        data-gh-ref={ghRef}
        // The QUEUE card and the drawer both act on their own pointer-down; a row press must not reach
        // them, exactly as the ops strip's rows already stop it.
        onMouseDown={(e) => e.stopPropagation()}
        className={`${nameClass} ${STRETCH} group-hover:underline group-hover:decoration-fg/40 group-hover:underline-offset-2`}
      >
        {name}
      </a>
    )
    : onOpen
    ? (
      <button
        type="button"
        onClick={onOpen}
        aria-expanded={expanded}
        onMouseDown={(e) => e.stopPropagation()}
        {...(dragPath ? localFileDragProps(dragPath) : {})}
        title={title}
        className={`${nameClass} ${STRETCH} text-left group-hover:underline group-hover:decoration-fg/40 group-hover:underline-offset-2`}
      >
        {name}
      </button>
    )
    : <span className={nameClass} title={title}>{name}</span>
  const interactive = !!(href || onOpen)
  // DIRECTLY AFTER THE NAME and always visible, quietly — the strip's placement and tone (ChildOpRow:
  // at the far right it read as too subtle to find). `relative` lifts it over the name's stretched
  // overlay, as the PR row's failures link is lifted, so pressing it never opens the row.
  // `ml-0.5`, not the strip's 6px gap, and measured (ink-gaps.mjs, dsf 4, sans): 6.6–7.1px of ink after
  // an untruncated name, the row's tight mark-to-name figure, because the × is the name's handle. Its
  // ink centre is 0.23px under the cap band's: no nudge. (It rides only a SETTLED rail row since
  // 2026-10-08 — see railDismiss — and those names wrap rather than truncate.)
  const x = dismiss && (
    <button
      type="button"
      onClick={dismiss.onDismiss}
      onMouseDown={(e) => e.stopPropagation()}
      title={dismiss.title}
      aria-label={dismiss.label}
      className="relative ml-0.5 shrink-0 self-start mt-[2.5px] rounded-sm p-0.5 text-muted-45 outline-none transition-colors hover:text-fg focus-visible:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60"
    >
      <X size={11} />
    </button>
  )
  return (
    <div
      data-wait-row={testId}
      data-wait-kind={testKind}
      onMouseEnter={onPrewarm}
      onFocus={onPrewarm}
      style={tree ? { paddingLeft: ROW_INSET + indent } : undefined}
      className={`${ROW} ${interactive ? "cursor-pointer transition-colors hover:bg-fg/[0.045]" : ""}`}
    >
      <span className="flex shrink-0">{mark}</span>
      {x ? <span className={`flex items-baseline ${NAME_FLOOR}`}>{open}{x}</span> : open}
      <span data-wait-status className={STATUS}>{status}</span>
      {/* A row with nothing to open keeps the chevron's footprint (13px box, +3px, −4px = 12px), so its
          status still ends on the one right edge every other status ends on. */}
      {interactive || pending ? <Chevron expanded={expanded} pending={pending} /> : <span aria-hidden className="w-3 shrink-0" />}
    </div>
  )
}

/** GITHUB'S OWN ISSUE MARKS, in its own colours: the green open dot, the purple "completed" check, the
 *  grey "not planned" slash — the three states its issue list draws. Unpolled reads as the same dashed
 *  circle a PR row uses, for the same reason: "frizz has not looked yet" is not a GitHub state. */
function IssueGlyph({ status }: { status: GithubIssueStatus | undefined }) {
  if (!status) return <CircleDashed size={12} className={`${ON_CAP} text-muted-60`} />
  if (status.state === "closed") {
    return status.stateReason === "not_planned" || status.stateReason === "duplicate"
      ? <CircleSlash size={12} className={`${ON_CAP} text-muted`} />
      : <CircleCheck size={12} className={ON_CAP} style={{ color: PRIMER.fgDone }} />
  }
  return <CircleDot size={12} className={ON_CAP} style={{ color: PRIMER.fgSuccess }} />
}

/** The issue row's right-hand side: open with its conversation size, or closed and why. */
export function issueStatusLine(status: GithubIssueStatus | undefined): string {
  if (!status) return "Checking…"
  if (status.state === "closed") {
    const reason = status.stateReason === "not_planned" ? "not planned" : status.stateReason === "duplicate" ? "duplicate" : null
    return reason ? `Closed as ${reason}` : "Closed"
  }
  return `Open · ${status.comments} comment${status.comments === 1 ? "" : "s"}`
}

// EVERY ROW BELOW IS MEMOIZED, and renders when what it draws changes or its clock ticks (2026-12-18). The
// lists that draw them (the full page's rail, the awaiting card) render on every board delta to their
// thread, several a second while it runs, and drew every row again each time: on a phone's thread page,
// four background shell rows rendered 120 times in 15s. A row is handed the board's own item, which keeps
// its identity while it says the same (store.ts sharedUpserts), so a plain memo holds for most of them. A
// sub-agent's and a shell's carry their live progress besides (the tool a child is running, its count of
// calls), which these rows do not draw, so theirs compare the fields they draw (AGENT_ROW_FIELDS,
// SHELL_ROW_FIELDS, each the type of its row's prop). A callback a row is handed is held per item (lib/heldCallback.ts).
export const GithubWatchRow = memo(function GithubWatchRow({ watch }: { watch: ThreadWatchView }) {
  // AN ISSUE ROW is the same four cells with GitHub's issue marks in the first and no CI in the third:
  // its subject has no checks, and a "No checks" reading off it would be a PR fact stated about a thing
  // that has none.
  if (watch.subject === "issue") return <GithubIssueWatchRow watch={watch} />
  // A WORKFLOW RUN keeps the same four cells, with the run's own reading in them (lib/runWatch).
  if (watch.subject === "run") return <GithubRunWatchRow watch={watch} />
  const status = watch.github
  const url = githubRefUrl(watch.target)
  // The clock is what ages a reading: when polling stops, no board update will ever redraw this row.
  const now = useNowMs()
  // Queue the hovercard fetch at render time, the same contract prose keeps (useGithubHovercardRefs):
  // the delegated pointerover asks again just in time, but pre-noting means the first hover is never
  // blank. Only a ref that resolved to a URL — the card is keyed by the same `owner/repo#N`.
  useEffect(() => {
    if (url) noteGithubRefs([watch.target])
  }, [url, watch.target])
  return (
    <WaitRow
      testKind="github"
      testId={watch.target}
      mark={<ChecksGlyph status={status} now={now} />}
      name={watch.target}
      href={url ?? undefined}
      ghRef={url ? watch.target : undefined}
      title={url ? `Open ${watch.target} on GitHub — ${watchStatusLine(status, now)}` : watch.target}
      status={
        // THE FAILED COUNT IS THE LINK TO THE FAILURES (maintainer 2026-08-15). It was a separate "view
        // failures" link after the counts until 2026-10-08; the count itself now goes to the PR's own
        // CHECKS tab, which is where the failures are, so the button costs no words of its own.
        // `relative` lifts it over the stretched overlay so it keeps its own click.
        // A stale reading's age is not that count, so it links nowhere.
        status && status.state === "open" && status.failed > 0 && url && !githubReadingStale(status, now)
          ? (
            <a
              href={`${url}/checks`}
              target="_blank"
              rel="noreferrer noopener"
              title={`View the failing checks on ${watch.target}`}
              onMouseDown={(e) => e.stopPropagation()}
              className={`relative underline underline-offset-2 ${PRIMER_DANGER_LINK}`}
            >
              {watchCounterLine(status, now)}
            </a>
          )
          : watchCounterLine(status, now)
      }
    />
  )
})

/** A run's mark is the PR row's, by the run's verdict. Held and waiting both use the static attention
 *  circle: neither is moving, and GitHub draws "waiting" in that colour. */
function RunGlyph({ watch, now }: { watch: ThreadWatchView; now: number }) {
  const verdict = runVerdict(watch.run, now)
  if (verdict === "failed") return <CircleX size={12} className={ON_CAP} style={{ color: PRIMER.fgDanger }} />
  if (verdict === "passed") return <CircleCheck size={12} className={ON_CAP} style={{ color: PRIMER.fgSuccess }} />
  if (verdict === "held" || verdict === "waiting") return <CircleAlert size={12} className={ON_CAP} style={{ color: PRIMER.fgAttention }} />
  if (verdict === "running" || verdict === "queued") return <ChecksInProgress />
  return <CircleDashed size={12} className={`${ON_CAP} text-muted-60`} />
}

function GithubRunWatchRow({ watch }: { watch: ThreadWatchView }) {
  const now = useNowMs()
  const url = watch.run?.url ?? runRefUrl(watch.target)
  const counter = runCounterLabel(watch, now) ?? "Checking…"
  return (
    <WaitRow
      testKind="github"
      testId={`run:${watch.target}`}
      mark={<RunGlyph watch={watch} now={now} />}
      name={runWatchName(watch)}
      href={url ?? undefined}
      title={runStatusLine(watch, now)}
      status={runCounterDanger(watch.run, now) ? <span style={{ color: PRIMER.fgDanger }}>{counter}</span> : counter}
    />
  )
}

function GithubIssueWatchRow({ watch }: { watch: ThreadWatchView }) {
  const status = watch.issue
  const url = githubRefUrl(watch.target, "issue")
  useEffect(() => {
    if (url) noteGithubRefs([watch.target])
  }, [url, watch.target])
  return (
    <WaitRow
      testKind="github"
      testId={`issue:${watch.target}`}
      mark={<IssueGlyph status={status} />}
      name={status?.title ? `${watch.target} ${status.title}` : watch.target}
      href={url ?? undefined}
      ghRef={url ? watch.target : undefined}
      // The row says one fact — the comment count, or "closed" — in the strip's own words
      // (issueCounterLabel); the glyph already says open or closed, and the full line is the tooltip.
      title={url ? `Open ${watch.target} on GitHub — ${issueStatusLine(status)}` : watch.target}
      status={status ? issueCounterLabel(status) : "Checking…"}
    />
  )
}

// ---- THE DECLARED BACKGROUND SHELLS --------------------------------------------------------------
// A shell reaches this card only when the WORKER NAMED IT in the fence's `shells:` (a `watch:` line when
// this was written; that spelling was retired 2026-08-15 and the singular `shell:` on 2026-08-24), which
// is the same rule the
// server already applies to decide the card exists at all: "a background SHELL is the case that must be
// declared […] a dev server, a log tail and a test run are the same row here, and only the worker knows
// which of them it is actually resting behind" (board.hasDeclaredWait). So the list here is
// `watches[kind: "shell"]`, NOT `bgShells` — an undeclared dev server says nothing and gets no row.
//
// That watch was rendered NOWHERE until now (maintainer 2026-08-15). It was: the fence
// parsed, the server built the row, and this card filtered for `kind === "github"` and dropped it.
//
// The watch's `target` is whichever handle the worker wrote, and there are three legal ones — the launch
// tool_use id, the runtime's task id, and the label (board.liveWaitHandles). Resolving back to the shell
// is what gets a readable NAME and the id the output drawer needs; an unresolvable target still renders,
// naming itself, rather than vanishing.
function resolveShell(thread: Pick<ThreadView, "bgShells">, target: string) {
  return (thread.bgShells ?? []).find((s) => s.id === target || s.taskId === target || s.label === target)
}

function declaredShellWatches(thread: Pick<ThreadView, "watches">): ThreadWatchView[] {
  return (thread.watches ?? []).filter((w) => w.kind === "shell" && w.state === "armed")
}

// Handed the shell its target resolves to (resolveShell) rather than the thread, and the watch's two fields
// rather than the watch, which a fence's own `shells:` build afresh on every render (hintedShellWatches).
// Its shell compared as BgShellRow compares it, by what the row draws, so the shell's progress passes it by.
type ShellWatchRowProps = {
  target: string
  createdAt: string
  shell: BgShellView | undefined
  slug: string
  now: number
}
const ShellWatchRow = memo(function ShellWatchRow({ target, createdAt, shell, slug, now }: ShellWatchRowProps) {
  if (shell) return <BgShellRow shell={shell} slug={slug} now={now} testId={target} />
  const elapsed = compactElapsedSince(createdAt, now)
  return (
    <WaitRow
      testKind="shell"
      testId={target}
      mark={<TerminalSquare size={12} className={`${ON_CAP} text-shell`} />}
      name={target}
      title={target}
      status={elapsed}
    />
  )
}, sameProps<ShellWatchRowProps>({ target: Object.is, createdAt: Object.is, shell: (a, b) => a === b || (a !== undefined && b !== undefined && sameShellRow(a, b)), slug: Object.is, now: Object.is }))

/** The strip's × for a rail row, in ChildOpRow's words. Whether there is a × at all is the caller's
 *  `childOpDismisser`, as on the strip.
 *
 *  It CLEARS a settled row, which no drawer offers. A running row carries none: nothing on the board stops
 *  running work since 2026-12-04, and the reader tells the worker instead (`childOpDismisser`). */
function railDismiss(onDismiss: (() => void) | undefined, running: boolean, kind: "AGENT" | "SHELL", label: string) {
  if (!onDismiss || running) return undefined
  return { onDismiss, title: CHILD_DISMISS_TITLE, label: `${CHILD_DISMISS_VERB} ${CHILD_DISMISS_NOUN[kind]}: ${label}` }
}

/** A background shell as a row — the declared-watch row above once its target resolved, and the
 *  fullscreen rail's row for EVERY shell the thread tracks, declared or not (a dev server the worker
 *  walked away from is still what is going on in the thread).
 *
 *  A STALE shell is a process the OS has confirmed gone (CHILD_STALE_SHELL_TITLE), so it drops the
 *  shell blue and says "stale". It read "running · 3h" here until 2026-10-05: a declared watch keeps
 *  its row after the shell it names dies, and that row is the reason the thread is back in the queue. */
/** What BgShellRow draws of its shell, and so all its memo compares of it. Its `shell` is typed as these fields
 *  alone, so a field the row starts to read fails the typecheck until it is added here. */
const SHELL_ROW_FIELDS = ["id", "label", "startedAt", "state", "outputUnavailable", "monitor"] as const
type BgShellRowProps = {
  shell: Pick<ThreadView["bgShells"][number], (typeof SHELL_ROW_FIELDS)[number]>
  slug: string
  now: number
  testId?: string
  onDismiss?: () => void
  // An armed watch names this shell (lib/threadOps shellWatched): the tooltip ends on the line the ops
  // strip's row ends on, so the rail that replaces the strip on /full answers the same question.
  watched?: boolean
}
const sameShellRow = sameFields<BgShellRowProps["shell"]>(SHELL_ROW_FIELDS)
export const BgShellRow = memo(function BgShellRow({ shell, slug, now, testId, onDismiss, watched }: BgShellRowProps) {
  const elapsed = compactElapsedSince(shell.startedAt, now)
  const running = shell.state === "running"
  // A CODEX shell has an id (its processId) but no readable output — codex keeps that inside its own
  // session — so the row states its wait and declines the drill-in rather than opening a drawer that
  // could only report "unavailable". Same parting of the two affordances as the ops strip.
  const openable = shell.id && !shell.outputUnavailable
  const state = running ? `running for ${elapsed}` : CHILD_STALE_SHELL_TITLE
  return (
    <WaitRow
      testKind="shell"
      testId={testId ?? shell.id ?? shell.label}
      mark={<TerminalSquare size={12} className={`${ON_CAP} ${running ? "text-shell" : "text-muted-60"}`} />}
      name={shell.label}
      onOpen={openable ? () => pushBackgroundShellDrawer(slug, shell.id!, { label: shell.label, startedAt: shell.startedAt, monitor: shell.monitor }) : undefined}
      title={[openable ? `${shell.monitor ? "Read this monitor's events" : "Read this shell's output"} — ${state}` : running ? shell.label : `${shell.label} — ${state}`, watched ? SHELL_WATCHED_NOTE : null].filter(Boolean).join("\n")}
      // The elapsed time alone (maintainer 2026-10-08). The mark already says which: shell blue while it runs, grey once the OS
      // confirms it gone, and the tooltip spells it out.
      status={elapsed}
      dismiss={railDismiss(onDismiss, running, "SHELL", shell.label)}
      settled={running ? undefined : "stale"}
    />
  )
}, sameProps<BgShellRowProps>({ shell: sameShellRow, slug: Object.is, now: Object.is, testId: Object.is, onDismiss: Object.is, watched: Object.is }))

// ---- THE ARMED TIMERS ----------------------------------------------------------------------------
// The fourth kind (2026-08-24). Until then a
// timer park's one rendering was the fence card's machinery footer — "a timer   for 2h".
//
// The row's NAME is the worker's description of the timer (`frizzctl timer set --description`, 2026-11-12),
// else the first line of its prompt — the text the worker armed it with, written to its future self, and
// all a row could show before descriptions. The `tmr_…` id names nothing to a human and stays in data
// attributes. THE ROW OPENS THE TIMER'S DRAWER (TimerSheet: when it fires and its whole prompt), as a
// shell's opens its output; until 2026-11-12 it opened nothing and the prompt lived in a tooltip.
export const TimerRow = memo(function TimerRow({ watch, slug, now }: { watch: ThreadWatchView; slug: string; now: number }) {
  const name = timerWatchLabel(watch)
  return (
    <WaitRow
      testKind="timer"
      testId={watch.target}
      mark={<Clock size={12} className={`${ON_CAP} text-muted-60`} />}
      name={name}
      oneLine
      title={timerWatchTitle(watch)}
      status={timerWatchStatus(watch, now)}
      onOpen={() => pushTimerDrawer(slug, watch.target, { label: name })}
    />
  )
})

/** A timer row's name: its description, else its prompt's first line, else its id. */
export function timerWatchLabel(watch: ThreadWatchView): string {
  return watch.timer?.description || watch.timer?.prompt?.split("\n")[0]?.trim() || watch.target
}

/** A timer row's tooltip — what a click opens, and when it fires. Shared with the timers' panel over the
 *  prompt box (QueueOpsSummary). */
export function timerWatchTitle(watch: ThreadWatchView): string {
  return [`Read this timer's prompt — ${timerWatchLabel(watch)}`, watch.timer?.fireAt ? `One-off timer, set for ${watch.timer.fireAt}` : null].filter(Boolean).join("\n\n")
}

/** A timer row's status, counting down. Shared with the timers' panel over the prompt box. */
export function timerWatchStatus(watch: ThreadWatchView, now: number): string {
  const fireMs = Date.parse(watch.timer?.fireAt ?? "")
  // "in 34m", counting down live off the card's shared clock — under a "Timers" heading the verb is
  // implied, and "fires in 33m" was the widest status in the rail for it (maintainer 2026-10-08). The "in" stays: beside the sub-agents' elapsed "1h 1m", a bare "33m" would
  // read as time already spent rather than time left. A due-but-undelivered timer says
  // "firing…" rather than a 0s countdown or a negative one — the same present-progressive the PR row uses
  // for its own gap ("Checking…"). That gap is usually a scheduler tick, but it can run to minutes: a
  // timer wake is not exempt from the quiet window after a handoff (wake-store.ts), and the row settles
  // only once the delivery is confirmed.
  return !Number.isFinite(fireMs) ? "armed" : fireMs > now ? `in ${formatRuntimeElapsed(fireMs - now)}` : "firing…"
}

// ---- THE ARMED COMMAND WATCHES --------------------------------------------------------------------
// The fifth kind (2026-10-13): a check the SERVER re-runs on a cadence until it exits 0 (`frizzctl
// watch-command`). Until it had a row, a thread parked on one alone carded as "Waiting for an external
// update." over nothing — and the maintainer, reading the releaser's, had to ask what that even meant.
//
// The row's NAME is the command, because that is the honest answer to "what is this waiting on"; the
// `cmw_…` id names nothing to a human and stays in data attributes. Its long paths are cut
// (commandWatchName) and the full command opens the tooltip, followed by what the last check printed,
// which is the one place the human can read WHY it has not passed. The status is the cadence, the
// reading that does not go stale between board deltas. It opens the monitor's drawer, as a persistent
// monitor's row does (2026-11-12; until then a check had no drawer), and since then its NAME is the
// worker's description when it gave one — required of every `frizzctl monitor add` from that day.
/** A COMMAND WATCH'S ROW NAME — its command, with every long absolute path cut to its last segment.
 *
 *  A worker writes interpreter and script paths out in full, because the server runs the command from
 *  the project root with nothing on its PATH it can count on. The first one on the board was
 *  `/Users/…/node/26.11.1/bin/node /Users/…/.frizz/threads/<session>/others-idle.mjs`: 140 characters,
 *  every visible one spent on directories. `node others-idle.mjs` says what runs.
 *
 *  Only a path TWO directories deep or more is cut: `/dev/null` and `/tmp/x` are short already, and
 *  `> null` would read as a different command. A URL keeps its path — the `//` after its scheme is never
 *  at a word start, which is the only place a path is cut. */
export function commandWatchName(command: string): string {
  return command.trim().replace(/\s+/g, " ").replace(/(^|[\s'"=])\/(?:[^\s'"/]*\/){2,}(?=[^\s'"/])/g, "$1")
}

// A MONITOR (`frizzctl monitor add --persistent`, 2026-11-02) is a command watch row too — a script the server keeps
// RUNNING, every line it prints a wake — so it shares the section and the row, and differs in three
// readings: its NAME is the worker's description when it gave one (the script is the tooltip's first
// line), its STATUS is how many events it has printed (it has no cadence), and its MARK is a broadcast
// glyph rather than the re-run arrows, since nothing about it repeats.
/** A command watch row's name: its description, else the command with its paths cut. */
export function commandWatchLabel(watch: ThreadWatchView): string {
  return watch.command?.description || watch.command?.monitor?.description || commandWatchName(watch.command?.command ?? watch.target)
}

// EVERY MONITOR'S ROW OPENS its drawer (MonitorSheet), as a shell's opens its output: a persistent one's
// script and everything it printed, a check's command and what its last check printed.
export const CommandWatchRow = memo(function CommandWatchRow({ watch, slug, now }: { watch: ThreadWatchView; slug: string; now: number }) {
  const monitor = watch.command?.monitor
  const Mark = monitor ? Radio : RefreshCw
  const name = commandWatchLabel(watch)
  return (
    <WaitRow
      testKind="command"
      testId={watch.target}
      mark={<Mark size={12} className={`${ON_CAP} text-muted-60`} />}
      name={name}
      oneLine
      title={commandWatchTitle(watch, now)}
      status={commandWatchStatus(watch)}
      onOpen={() => pushMonitorDrawer(slug, watch.target, { label: name })}
    />
  )
})

/** A command watch row's tooltip — the full command, its cadence, and what the last check printed.
 *  Shared with the command watches' panel over the prompt box (QueueOpsSummary). */
export function commandWatchTitle(watch: ThreadWatchView, now: number): string {
  const spec = watch.command
  const monitor = spec?.monitor
  if (spec && monitor) {
    const latest = monitor.lastEvent
    return [
      spec.command,
      "Kept running by Frizz; every line it prints wakes the thread.",
      latest
        ? `${monitor.events} event${monitor.events === 1 ? "" : "s"} so far. The last, ${compactElapsedSince(latest.at, now)} ago:`
        : "No events yet.",
      latest?.text.trim() || null,
    ].filter(Boolean).join("\n\n")
  }
  const last = spec?.lastRun
  const lastLine = spec && last
    ? `${spec.runs} check${spec.runs === 1 ? "" : "s"} so far. The last, ${compactElapsedSince(last.at, now)} ago, ${commandRunClause(last)}.`
    : null
  return [
    spec?.command ?? watch.target,
    spec ? `Re-run every ${spec.every} until it exits 0.` : null,
    lastLine,
    last?.output.trim() || null,
  ].filter(Boolean).join("\n\n")
}

export function commandWatchStatus(watch: ThreadWatchView): string {
  const monitor = watch.command?.monitor
  if (monitor) return monitor.events === 0 ? "running" : `${monitor.events} event${monitor.events === 1 ? "" : "s"}`
  return watch.command ? `every ${watch.command.every}` : "armed"
}

// ---- THE LIVE SUB-AGENTS -------------------------------------------------------------------------
// DIRECT children only. A descendant rides `subAgents` so other surfaces can nest the tree, but it was
// dispatched by the child rather than by this thread's worker — and it has no retirement signal in this
// thread's transcript, so a stale grandchild would sit on this card indefinitely.
export function liveAgents(thread: Pick<ThreadView, "subAgents">) {
  return (thread.subAgents ?? []).filter((a) => isDirectSubAgent(a) && a.state === "running")
}

/** What AgentRow draws of its sub-agent, and so all its memo compares of it. Its `agent` is typed as these fields
 *  alone, so a field the row starts to read fails the typecheck until it is added here. */
const AGENT_ROW_FIELDS = ["id", "label", "subagentType", "startedAt", "state", "depth"] as const
type AgentRowProps = { agent: Pick<ThreadView["subAgents"][number], (typeof AGENT_ROW_FIELDS)[number]>; slug: string; now: number; onDismiss?: () => void }
export const AgentRow = memo(function AgentRow({ agent, slug, now, onDismiss }: AgentRowProps) {
  const elapsed = compactElapsedSince(agent.startedAt, now)
  // The profile in the words every other surface names a child's runtime with ("opus 5.5 › High", edition
  // and all — lib/subAgentProfile.ts). It lives in the TOOLTIP, not the status (maintainer 2026-10-08) — the status track is width the title needs,
  // and the elapsed time is the one reading on this row that changes.
  const profile = subAgentProfileCell(agent.subagentType)
  // STALE reaches the fullscreen rail only (this card's set is `liveAgents`): a child whose completion
  // never arrived and whose transcript has gone quiet past its window (tailer `quietPastWindow`). It does
  // not spin. It wears the flat dot every other surface gives a stale child, in a box the size of the
  // spinner so the column keeps one footprint. The dot is the whole signal and the tooltip the words: a
  // "stale ·" in the status said the same thing a third time (maintainer 2026-10-08).
  const stale = agent.state === "stale"
  return (
    <WaitRow
      testKind="agent"
      testId={agent.id ?? agent.label}
      // A running sub-agent is in motion — it returns and re-invokes its parent — so it is the spinner.
      // Accent-yellow rather than the checks' amber, matching the rail's one-hue-per-runtime-concern (a
      // sub-agent pulses accent, a shell pulses blue). A RESTED one (rail only) spins too: the rail rows
      // direct children alone, so it stands for the fan-out still running beneath it.
      mark={stale ? <span aria-hidden className={`inline-block size-3 p-[3px] ${ON_CAP}`}><span className={CHILD_STALE_DOT_CLASS} /></span> : <Spinner tone="border-accent" />}
      name={agent.label}
      onOpen={agent.id ? () => pushSubAgentDrawer(slug, agent.id!, { label: agent.label, subagentType: agent.subagentType, startedAt: agent.startedAt }) : undefined}
      title={agent.id ? `Open this sub-agent${profile ? ` (${profile})` : ""} — ${stale ? CHILD_STALE_TITLE : `working for ${elapsed}`}` : agent.label}
      status={elapsed}
      dismiss={railDismiss(onDismiss, agent.state === "running", "AGENT", agent.label)}
      settled={stale ? "stale" : agent.state === "rested" ? "rested" : undefined}
      depth={agent.depth}
    />
  )
}, sameProps<AgentRowProps>({ agent: sameFields(AGENT_ROW_FIELDS), slug: Object.is, now: Object.is, onDismiss: Object.is }))

// ---- THE CHILD THREADS -----------------------------------------------------------------------------
// A thread this one started with `frizzctl spawn-child` (lib/childThreads), on the full page's rail, in
// the sub-agent row's shape: the same spinner while it works, the flat dot of a stale child once its
// worker crashed, the HOLLOW dot every child-row surface gives a rested child (CHILD_RESTED_DOT_CLASS)
// at rest, and the "?" or "!" of a child held on the human (ChildAttentionMark) — in the spinner's 12px box, so
// the mark column keeps one footprint. The status says what the mark cannot: how long it has been
// working, "needs you" when it waits on the human, "waiting" while it rests
// quietly on a wait of its own (its PR's CI, its timer), else "rested".
// The row opens the child's drawer. No ×: a thread is stopped or archived from its own page,
// not from a row of its parent's.
/** What a child thread's row draws of the child, worked out by the list that draws it: the child is another
 *  row of the board, new whenever its last line or activity time moves, which the row does not draw. */
export function childThreadRowView(child: ThreadView) {
  return {
    id: child.id,
    title: displayTitle(child),
    state: childThreadState(child),
    startedAt: childThreadStartedAt(child),
    waiting: childThreadWaiting(child),
  }
}

/** A child the page knows is there, at rest, and has not read yet (hooks.ts useMissingChildThreads). Two lines,
 *  which is what four names in five wrap to on the rail (337 child threads, 2027-01-01: median 47 characters). */
export function MissingChildThreadRow({ index }: { index: number }) {
  return <WaitRow testKind="thread" testId={`missing-${index}`} mark={<RestedMark />} name={<LineBone label={CHILD_THREAD_LOADER_LABEL} index={index} wrapped />} status="rested" pending />
}

function RestedMark({ dot = CHILD_RESTED_DOT_CLASS }: { dot?: string }) {
  return <span aria-hidden className={`inline-block size-3 p-[3px] ${ON_CAP}`}><span className={dot} /></span>
}

export const ChildThreadRow = memo(function ChildThreadRow({ id, title, state, startedAt, waiting, now }: ReturnType<typeof childThreadRowView> & { now: number }) {
  const elapsed = compactElapsedSince(startedAt, now)
  const held = heldChildState([state])
  const mark = state === "running"
    ? <Spinner tone="border-accent" />
    : held
    // ABSOLUTELY centered in the slot, never a flex child of it: a flex slot takes its baseline from the
    // glyph, which ON_CAP then lifts a second time (1.81px low, measured 2026-12-19). An empty block takes
    // its baseline from its own bottom edge, as the spinner's does.
    ? <span className={`relative inline-block size-3 ${ON_CAP}`}><span className="absolute inset-0 flex items-center justify-center"><ChildAttentionMark state={held} /></span></span>
    : <RestedMark dot={state === "stale" ? CHILD_STALE_DOT_CLASS : undefined} />
  const status = held ? CHILD_THREAD_NEEDS_YOU : state === "running" ? elapsed : state === "stale" ? "stale" : waiting ? CHILD_THREAD_WAITING : "rested"
  return (
    <WaitRow
      testKind="thread"
      testId={id}
      mark={mark}
      name={title}
      href={threadLinkHref(id)}
      onOpen={heldCallback(heldKey("open-thread", id), () => openThread(id, { drillIn: true }))}
      title={`Open child thread — ${state === "running" ? `working for ${elapsed}` : state === "stale" ? CHILD_THREAD_STALE_TITLE : held ? CHILD_THREAD_NEEDS_YOU : waiting ? CHILD_THREAD_WAITING_TITLE : CHILD_THREAD_RESTED_TITLE}`}
      status={status}
    />
  )
})

// ---- THE TABLE, AS A PIECE -----------------------------------------------------------------------
// Every live wait the thread has out, grouped by kind — the resting card's real content, and since
// 2026-08-28 the AWAITING FENCE CARD's too (ChatView.FenceCard). The two draw the SAME fence: the
// resting card while the thread is at rest on it, the fence card whenever it is not — mid-turn on a
// follow-up the human typed while the worker was still working, or after a wake, until the worker rests
// again. The fence card used to print the fence's machinery there instead, one muted line of
// runtime ids ("shell b7w140a81   for 45m"), and the maintainer kept meeting it on SHELL waits precisely
// because a shell wait is the one that resumes mid-turn — a PR fence at least carried its ref as a link.
//
// THE FENCE'S OWN `shells:` ARE ROWED HERE, off `hints`, and not only off `thread.watches`. The board
// synthesizes a shell row from the fence only while that fence is the worker's last word
// (board.fenceWatchViews reads `tele.lastFence`, and the tailer clears it on the very user record that
// bumps the thread) — so the day this table moved onto the fence card it was written believing the rows
// survived the bump, and they did not. A registered PR and an armed timer are rows in their own
// registries and outlived it; a shell the worker had only DECLARED vanished from the card the moment the
// human replied, while the shell kept running. A
// hint is resolved against the thread's live shells exactly as the board resolves it — a name matching
// nothing running is not a wait and gets no row — so the fence card cannot claim a shell that finished.
// (A `notAfter` instant cut the rows to what was live at a rest the thread had run past, for the card
// the transcript drew at that rest from 2026-08-28; no awaiting card is drawn while a thread runs since
// 2026-09-24, so the option went with it.)
export interface AwaitingWaitOptions {
  hints?: readonly AwaitingHint[]
  /** The thread's CHILD THREADS (hooks.ts useChildThreads) — other rows of the board, so the component
   *  drawing the table reads them. The table rows the ones still WORKING, as it rows only the running
   *  sub-agents (liveAgents), and every one the fence names in `threads:` — a parent parked on a child
   *  that is itself resting on its PR's CI is still waiting on it, and the card must say on what. */
  childThreads?: readonly ThreadView[]
}

/** A fence's `shells:` hints as watch rows, for the shells the thread still has running. Skips any the
 *  board already rowed (the at-rest case, where `watches` carries the fence's shells too). */
function hintedShellWatches(thread: Pick<ThreadView, "id" | "bgShells">, hints: readonly AwaitingHint[], rowed: readonly ThreadWatchView[]): ThreadWatchView[] {
  const seen = new Set(rowed.map((w) => w.target))
  const out: ThreadWatchView[] = []
  for (const hint of hints) {
    if (hint.kind !== "shell") continue
    const target = hint.value.trim()
    if (!target || seen.has(target)) continue
    const shell = resolveShell(thread, target)
    if (!shell || shell.state !== "running") continue
    seen.add(target)
    out.push({ id: `shell:${thread.id}:${target}`, kind: "shell", target, state: "armed", createdAt: shell.startedAt })
  }
  return out
}

/** The rows themselves, before they are drawn — one list per kind, already filtered to what is live.
 *  Exported through hasAwaitingWaitRows so a caller can decide whether to spend a card on them without
 *  rendering one. */
function awaitingWaitItems(thread: Pick<ThreadView, "id" | "subAgents" | "bgShells" | "watches">, opts: AwaitingWaitOptions = {}) {
  const github = (thread.watches ?? []).filter((w) => w.kind === "github" && w.state === "armed")
  const prs = github.filter((w) => w.subject !== "issue" && w.subject !== "run")
  const issues = github.filter((w) => w.subject === "issue")
  const runs = github.filter((w) => w.subject === "run")
  const declared = declaredShellWatches(thread)
  const shells = [...declared, ...hintedShellWatches(thread, opts.hints ?? [], declared)]
  const agents = liveAgents(thread)
  const named = new Set((opts.hints ?? []).filter((h) => h.kind === "thread").map((h) => h.value))
  // …and every child held on the human, whether the fence names it or not: it is what this thread waits
  // on now, and the reason it is queued (ThreadView.queuedByChild).
  const children = (opts.childThreads ?? []).filter((c) => childThreadState(c) === "running" || childHeldOnHuman(c) || named.has(c.id))
  const timers = armedTimerWatches(thread)
  const commands = armedCommandWatches(thread)
  return { prs, issues, runs, shells, agents, children, timers, commands }
}

/** Would the wait table draw at least one row for this thread? A card with a heading and no rows says
 *  less than nothing, so a caller asks first. */
export function hasAwaitingWaitRows(thread: Pick<ThreadView, "id" | "subAgents" | "bgShells" | "watches">, opts: AwaitingWaitOptions = {}): boolean {
  const items = awaitingWaitItems(thread, opts)
  return items.prs.length + items.issues.length + items.runs.length + items.shells.length + items.agents.length + items.children.length + items.timers.length + items.commands.length > 0
}

function awaitingWaitGroups(thread: Pick<ThreadView, "id" | "subAgents" | "bgShells" | "watches">, now: number, opts: AwaitingWaitOptions = {}): WaitGroup[] {
  const { prs, issues, runs, shells, agents, children, timers, commands } = awaitingWaitItems(thread, opts)
  // GROUPED BY KIND (maintainer 2026-08-15), and the order is the one
  // the ops strip already settled, for the same reason: a sub-agent and a shell are running RIGHT NOW,
  // a watched PR is waiting on somebody else, and a timer is waiting on nothing but the clock. Read
  // most-alive first. An empty group renders nothing — never a heading over no rows.
  return [
    { head: "Sub-agents", rows: agents.map((a) => <AgentRow key={a.id ?? a.label} agent={a} slug={thread.id} now={now} />) },
    // Beside the sub-agents, as the full page's rail orders them: work this thread handed to a thread of its own.
    { head: "Child threads", rows: children.map((c) => <ChildThreadRow key={c.id} {...childThreadRowView(c)} now={now} />) },
    { head: "Background shells", rows: shells.map((w) => <ShellWatchRow key={w.id} target={w.target} createdAt={w.createdAt} shell={resolveShell(thread, w.target)} slug={thread.id} now={now} />) },
    { head: "Pull requests", rows: prs.map((w) => <GithubWatchRow key={w.id} watch={w} />) },
    // Its own group, under GitHub's own noun — an issue beside a PR under "Pull requests" would be the
    // one row on the card whose heading lied about it.
    { head: "Issues", rows: issues.map((w) => <GithubWatchRow key={w.id} watch={w} />) },
    { head: "Workflow runs", rows: runs.map((w) => <GithubWatchRow key={w.id} watch={w} />) },
    // Waiting on the world, as a PR is, so it reads after them — and ahead of the timers, which wait on
    // nothing but the clock.
    { head: "Monitors", rows: commands.map((w) => <CommandWatchRow key={w.id} watch={w} slug={thread.id} now={now} />) },
    { head: "Timers", rows: timers.map((w) => <TimerRow key={w.id} watch={w} slug={thread.id} now={now} />) },
  ].filter((g) => g.rows.length > 0)
}

/** One group of the table. A group with `onToggle` is COLLAPSIBLE: its heading becomes the toggle,
 *  wears the row count and a trailing caret, and hides its rows while `collapsed`. The fullscreen
 *  rail's edited-files list is the one group that takes it (maintainer 2026-09-03) — a wait row is
 *  never hidden, because a hidden live wait is the thing this table exists to stop. */
export interface WaitGroup {
  head: string
  /** What the group is, as its heading's `data-wait-group`: a hook that holds when the heading's words change. */
  id?: string
  /** The heading's tooltip, for what its few words cannot carry (a Changes group's checkout and base). */
  title?: string
  rows: ReactNode[]
  count?: number
  collapsed?: boolean
  onToggle?: () => void
  /** Draw the rows without the heading: the resting card's ONE group, whose rows already say what they
   *  are (a PR ref, a sub-agent's task), so "Pull requests" over a single PR labeled nothing. */
  headless?: boolean
}

// The heading's caret TRAILS the label rather than leading it, so a collapsible heading's label sits
// on the same left edge as every heading without one — the rail mixes both kinds in one grid, and the
// awaiting card never has a caret at all. A chevron is mostly empty box, so its distance is set in INK:
// the label→count gap reads wider than its `ml-1.5` because `tracking-wide` trails letter-space after
// the last cap, and `ml-[5px]` is what puts the caret the same distance from the count. Measured with
// scripts/ink-gaps.mjs at dsf 6 on the fullscreen rail — label→count / count→caret: sans 7.84 / 8.10px,
// mono 8.10 / 7.42px. `ml-[3px]` read 6.10px in sans, visibly tighter than the gap before it.
function GroupHeading({ group, first }: { group: WaitGroup; first: boolean }) {
  // `px-2`: the rows' inset (ROW), so a heading's first letter stays on the column of marks below it.
  // `mt-4` above every heading but the first — 16px against the rows' 1px. It was 10px while every row
  // was one line; once names wrap, a two-line row is 40px tall and 10px no longer read as a section
  // break (maintainer 2026-10-08).
  const cls = `px-2 text-[10.5px] uppercase tracking-wide text-muted-45 ${first ? "" : "mt-4"}`
  if (group.headless) return null
  if (!group.onToggle) return <div className={cls} title={group.title} data-wait-group={group.id}>{group.head}</div>
  // `self-start max-w-full`: WaitGrid is a `flex-col` whose children stretch full-width by default.
  // Stretched, hovering the empty dark space to the right of a heading still lit `hover:text-muted-80`
  // with no background fill, making one heading look like a different resting color than the one below
  // it (maintainer 2026-12-01). Hugging the label + count + caret limits hover to the control itself.
  return (
    <button
      type="button"
      title={group.title}
      data-wait-group={group.id}
      onClick={group.onToggle}
      aria-expanded={!group.collapsed}
      onMouseDown={(e) => e.stopPropagation()}
      className={`${cls} flex self-start max-w-full items-baseline rounded-sm text-left transition-colors hover:text-muted-80`}
    >
      <span>{group.head}</span>
      {group.count !== undefined && <span className="ml-1.5 shrink-0 tabular-nums">{group.count}</span>}
      <ChevronRight size={10} aria-hidden className={`${ON_CAP} ml-[5px] transition-transform ${group.collapsed ? "" : "rotate-90"}`} />
    </button>
  )
}

export function WaitGrid({ groups, divider }: { groups: ReadonlyArray<WaitGroup>; divider: boolean }) {
  if (groups.length === 0) return null
  return (
    <>
      {/* THE DIVIDER — the horizontal rule between the worker's message and the machinery, full bleed
          (maintainer 2026-08-24). It comes and goes with the prose: a card with rows alone (a bare
          sub-agent rest) needs no seam, and a seam over nothing reads as a scratch. */}
      {divider && <div aria-hidden className="-mx-4 mt-3 border-t border-border" />}
      {/* THE TABLE — the card's real content, not an appendix to a sentence. One column of rows for
          every group; each row is its own flex line (see ROW), and every status ends on the chevron's
          edge, so the statuses line up down one edge even across a heading.

          mt-3 UNCONDITIONALLY — 12px, and it is the WHOLE gap rather than an addition: CardContent's own
          mt-1 collapses into it, which is why an earlier mt-2 measured 8px and put the first row closer
          to the card title than to the row beneath it (measured, sans and mono, dsf 3).

          `-mx-2` hands back the rows' own `px-2` inset (ROW), so the ink keeps its edge and only the
          hover fill grows past it. */}
      <div className="-mx-2 mt-3 flex flex-col gap-y-px">
        {groups.map((g, i) => (
          <Fragment key={g.head}>
            {/* `mt-*` on every group's heading but the first: the gap between
                a group and the one above it has to beat the gap between two rows, or the heading reads
                as belonging to the rows above rather than the ones below. */}
            <GroupHeading group={g} first={i === 0} />
            {!g.collapsed && g.rows}
          </Fragment>
        ))}
      </div>
    </>
  )
}

/** The table on its own, for the awaiting fence card. Live-ticking exactly as the resting card is, and
 *  NOTHING when the thread has no rows: a fence whose shell has since finished (the worker woke on it
 *  and is working) draws its prose alone rather than a heading over an empty grid — and never the raw
 *  ids the fence was written in. `divider` says whether there is prose above for the rule to separate.
 *  `hints` are the fence's own, so its `shells:` row whether or not the board still lists them. */
export function AwaitingWaitTable({ thread, divider, hints }: {
  thread: Pick<ThreadView, "id" | "subAgents" | "bgShells" | "watches">
  divider: boolean
  hints?: readonly AwaitingHint[]
}) {
  const now = useNowMs()
  const childThreads = useChildThreads(thread.id)
  return <WaitGrid groups={awaitingWaitGroups(thread, now, { hints, childThreads })} divider={divider} />
}

// The resting card's own predicate lives in lib/awaitingPresentation, so the prompt box's counts can ask it
// too (queueOpsCounts): a to-do list the card carries is not counted a second time over the box.
export { showsRestingCard }

/** What the resting card's snooze slot holds for this rest: its Snooze ("until activity"), the readout of a park the worker already made (`watching`), or nothing. ONE rule, read by
 *  the card and by the phone's bottom bar, which carries the verb in the card's place (PhoneRestBar):
 *  the bar used to restate the card's conditions, which is how two doors drift. Read off the thread's
 *  `lastFence`, the fence the resting card states; the card's comment on `slot` gives each exclusion.
 *
 *  restingCardWins, not showsRestingCard: the resting card must be the rung that HOLDS the slot, not merely
 *  one that would draw if nothing outranked it. A snoozed thread draws the snooze card there
 *  instead, and the bar offered a second Snooze over it that would swap a dated park for "until activity"
 *  (colinhacks/frizz#165). The card itself only renders on that rung, so this changes nothing for it. */
type RestSnoozeThread = RungThread & Pick<ThreadView, "kind" | "state" | "archived" | "waitStatus" | "humanTodos" | "queuedByChild" | "signOffFile">

export function restSnoozeSlot(thread: RestSnoozeThread | undefined): "snooze" | "parked" | null {
  if (!thread) return null
  const hints = thread.lastFence?.kind === "awaiting" ? thread.lastFence.hints : NO_HINTS
  // A rest that names steps, or leaves an earlier list owed (owesStepsAtRest), waits on the
  // reader, so it takes no Snooze: parking it would hide what the thread is queued on.
  if (awaitingSteps(hints).length > 0 || owesStepsAtRest(thread) || !restingCardWins(thread, false) || !threadLifecycleAvailability(thread).snooze) return null
  // Nor a rest queued for a CHILD held on the human (ThreadView.queuedByChild), for the same reason: the
  // child's gate is what the thread is queued on, and its new activity is the reader's own answer to it.
  if (thread.queuedByChild) return null
  return thread.waitStatus === "watching" ? "parked" : "snooze"
}

export function offersRestSnooze(thread: RestSnoozeThread): boolean {
  return restSnoozeSlot(thread) === "snooze"
}

/** IT HAS TO FIT ON ONE LINE beside the button, and that is a hard constraint rather than a preference:
 *  the pair reads as one control with its caption, and a caption that wraps stops being one (maintainer
 *  2026-08-13).
 *  The wording is theirs, verbatim. */
export const BG_SNOOZE_EXPLAINER = "Hides card until new activity is detected"

/** THE CARD'S OWN SNOOZE, ON EVERY SURFACE IT DRAWS — the drawer and the full-screen page included as
 *  of 2026-08-31.
 *
 *  It was injected by the QUEUE alone until then, as an `actions` node: parking was reasoned about as a
 *  queue verb, so "you opened the thread deliberately and have nothing to dismiss" kept it off the other
 *  two surfaces (maintainer 2026-07-25). What that reasoning missed is WHICH THREADS REACH THE QUEUE. A
 *  worker that writes a good ```awaiting fence — every name still resolving to something live — is
 *  EXCUSED from the queue outright (server/board.deriveNeedsYou → hasDeclaredBackgroundPark), so the one
 *  surface carrying the control was the one surface that thread never appeared on. The better the fence,
 *  the more certainly the human lost the button, which is exactly backwards.
 *
 *  So the card carries its own verb instead of waiting to be handed one, and the fence can no longer
 *  take it away. The drawer does not blank on the click, which is what the original ruling was protecting
 *  (found 2026-07-29, "reads as if the agent died"): the snooze's own card takes the slot (SnoozeCard), and the
 *  awaiting FENCE card — suppressed only while this card shows — states the same wait compactly in its message.
 *
 *  `onSnooze`/`onSnoozeFailed` are the QUEUE's optimistic card exit and stay queue-only; off the queue
 *  there is no card to fade and the click just re-renders the slot.
 *
 *  ON A PHONE it is the triage loop's Snooze, the bar's own (lib/mobileTriage): the card draws this only
 *  where the bar carries none (a read-and-answer session, a bar taken by the open questions' Answer), and
 *  it moves on to the next thread as the bar's does. */
function AwaitingSnooze({ thread, onSnooze, onSnoozeFailed }: {
  thread: Parameters<typeof snoozeUntilActivityAndAdvance>[0] & Pick<ThreadView, "runtime">
  onSnooze?: () => void
  onSnoozeFailed?: () => void
}) {
  const [pending, setPending] = useState(false)
  const phone = useIsMobile()
  // The surface leaves on the click and comes back if the server declines, like every other queue dismissal.
  const actions = useSnoozeActions(thread, { onSnoozed: onSnooze, onSnoozeCancel: onSnoozeFailed })
  const snooze = () => {
    if (!phone) return void actions.untilActivity()
    setPending(true)
    void snoozeUntilActivityAndAdvance(thread).then((snoozed) => { if (!snoozed) setPending(false) })
  }
  const busy = pending || actions.busy
  // The rest's recommendation: Enter in the empty prompt box presses it (lib/sendScope).
  useRecommendedAction(snooze, !busy)
  // Measured, not guessed: the icon read 1.58px LOW here. See lib/iconAlign.ts for why box
  // centering leaves a descender-free label's ink high, and why leading-none is not the fix.
  const face = <><Hourglass size={12} className={ICON_LABEL_NUDGE} />Snooze</>
  return (
    // Button FIRST, explainer immediately to its right and centered against it (maintainer 2026-07-29):
    // the pair reads as one control with its caption. The explainer is not decoration — a snooze whose
    // wake condition is an EVENT rather than a clock is unguessable from the verb alone, and the
    // maintainer asked for it in as many words (2026-08-04).
    <>
      {/* A SPLIT BUTTON (maintainer 2026-12-22): the word parks the thread until activity, as it always has,
          and the caret opens the header alarm clock's own rows, for a time instead. NOT ON A PHONE, where a
          snooze's times are a sheet (PhoneBarMenu) and no menu floats over the thread. */}
      {phone ? (
        <button type="button" onClick={snooze} disabled={busy} onMouseDown={(e) => e.preventDefault()} title={BG_SNOOZE_EXPLAINER} className={`disabled:opacity-45 ${CARD_PRIMARY_ACTION}`}>
          {face}
        </button>
      ) : (
        <span data-snooze-split className={`${CARD_SPLIT} ${busy ? "opacity-45" : ""}`}>
          <button type="button" onClick={snooze} disabled={busy} onMouseDown={(e) => e.preventDefault()} title={BG_SNOOZE_EXPLAINER} className={CARD_SPLIT_ACTION}>
            {face}
          </button>
          <span aria-hidden className={CARD_SPLIT_SEAM} />
          <SnoozeCaret thread={thread} actions={actions} onSnoozed={onSnooze} className={CARD_SPLIT_CARET} />
        </span>
      )}
      <span className={CARD_ACTION_EXPLAINER}>{BG_SNOOZE_EXPLAINER}</span>
    </>
  )
}

/** One line beside the readout, under the same constraint as BG_SNOOZE_EXPLAINER. It says who parked the
 *  thread, so nobody looks for a park of their own to undo, and that it comes back by itself; the rows
 *  above say when, for each thing it waits on. Measured at a 360px viewport (sans, 2026-11-13): 173.6px
 *  of text in a 196.6px slot. "…until its wait ends" was 196.9px there and wrapped its last word. */
export const WORKER_PARK_EXPLAINER = "The agent parked it until it wakes"

/** What a `watching` rest says where the Snooze would be: the park it is already in. A STATEMENT, not a
 *  control, as a done thread's header says "Done" where its verbs were (ThreadLifecycle DoneReadout):
 *  same hourglass and label as the button, in the muted ink of text rather than its filled chrome, with
 *  the button's own vertical padding so the band keeps its height. No horizontal padding, so the glyph
 *  lines up with the card's content edge rather than floating inside a fill that is not there. */
function AwaitingParkedReadout() {
  return (
    <>
      <span className="flex shrink-0 items-center gap-1 py-1 text-[11px] font-medium text-muted">
        <Hourglass size={12} className={ICON_LABEL_NUDGE} />
        Snoozed
      </span>
      <span className={CARD_ACTION_EXPLAINER}>{WORKER_PARK_EXPLAINER}</span>
    </>
  )
}

/** How a card listing the human's steps is headed: what the list is doing now. */
export function stepsCardHead(state: StepsListStatus): { icon: LucideIcon; kind: string; dimmed: boolean } {
  if (state === "completed") return { icon: Check, kind: STEPS_COMPLETED_KIND, dimmed: false }
  if (state === "live") return { icon: ListTodo, kind: STEPS_KIND, dimmed: false }
  return { icon: ListTodo, kind: state === "carried" ? STEPS_CARRIED_KIND : STEPS_CLOSED_KIND, dimmed: true }
}

export function AwaitingBackgroundCard({ thread, fence, handoff, onSnooze, onSnoozeFailed, onReplied, onReplyFailed, stepsDone, owedOnly = false }: {
  // `id` joins the Pick because the rows OPEN things now: a shell's output drawer and a sub-agent's
  // transcript are both addressed by the parent thread's slug. `lastFence` joined on 2026-08-24: the
  // fence's prose is this card's opening stratum, so the card reads it directly off the thread.
  // `kind`/`foreign`/`state`/`archived`/`sessionId` joined the Pick on 2026-08-31, when the card took
  // ownership of its own Snooze: the control renders for an actionable owned thread and for nothing
  // else, on the SAME test the header's lifecycle verbs use (threadLifecycleAvailability).
  // `awaitingBackground`/`runtime`/`snooze` joined on 2026-09-04, when the card took ownership of
  // WHETHER to draw the Snooze at all rather than being drawn only where one applied (showsRestingCard).
  //
  // OPTIONAL since 2026-09-04: a fence card in a SUB-AGENT's own transcript has no owning thread, so it
  // has no rows and no verb — but it is still this card, at this heading, with this prose.
  thread?: RestSnoozeThread & Pick<ThreadView, "id" | "sessionId" | "subAgents" | "bgShells" | "watches">
  /** The fence this card STATES, when it is not the one the board is holding. Defaults to the thread's
   *  own `lastFence` — which is the at-rest case, and the only one until 2026-09-04.
   *
   *  ONE CARD, EVERY RUNTIME. An awaiting card used to render two entirely different ways depending on
   *  whether its thread was resting or running: this card at rest, and a second card in ChatView with
   *  its own heading rule, its own glyph rule, its own prose fallback and its own PR chips — so steering
   *  a worker with a follow-up re-drew the card in a different shape. The fence a bumped thread rested
   *  on is not on the board any more — the tailer clears `lastFence` on the very user record that
   *  bumps it — so the caller that parsed it out of the message hands it in here instead of a second
   *  renderer growing around it. */
  fence?: { body: string; hints: readonly AwaitingHint[] }
  /** THE HANDOFF A TITLE-ONLY RE-REST STANDS ON (2026-12-02, lib/restatedFences restingCardFence): the body of
   *  the kept sign-off whose title the resting fence repeats with no words of its own. The card opens on it
   *  when its own fence has no prose, and that sign-off draws nothing, so one wait is one card. */
  handoff?: string
  // The QUEUE's optimistic card exit, and queue-only: the drawer and the full-screen page have no card
  // to fade. Their absence no longer decides whether the Snooze RENDERS — see AwaitingSnooze.
  onSnooze?: () => void
  onSnoozeFailed?: () => void
  // The same optimistic exit for the STEPS verb: replying "Done" takes the thread out of the queue just as
  // a snooze does, and puts it back if the send fails. Queue-only, like the pair above.
  onReplied?: () => void
  onReplyFailed?: () => void
  /** A SETTLED steps card whose rest the human answered with a report (lib/stepsAnswer
   *  stepsDoneReplies): what that reply said was done, drawn ticked and inert as the record of it. */
  stepsDone?: StepsReply | null
  /** THE OWED TO-DO LIST ALONE (2026-12-14, ChatView RuntimeStatusSlot): drawn at a rest the resting card
   *  does not state (a sign-off in words or on ```done, a snooze), so it states no fence, lists no work and
   *  offers no snooze: the live list and its Send, and nothing else. */
  owedOnly?: boolean
}) {
  // The thread's live work, as the rows and the heading read it. A card with no owning thread has none
  // of it — no rows, no shell-only heading — rather than a branch at every use below.
  const work = thread ?? NO_LIVE_WORK
  const stated = owedOnly ? undefined : fence ?? (thread?.lastFence?.kind === "awaiting" ? thread.lastFence : undefined)
  const hints = stated?.hints ?? NO_HINTS
  // `steps:` — the fence is waiting on the HUMAN to perform these (2026-10-03). Drawn under the prose on
  // every surface; the whole list and its verbs while the thread rests on them (restingOnSteps), and after
  // that each step's box for as long as the list still owes it (StepsList).
  const steps = awaitingSteps(hints)
  const stepItems = awaitingStepItems(hints)
  const title = awaitingFenceTitle(hints)
  const stepsLive = thread !== undefined && restingOnSteps(thread, steps)
  const settledSteps = useStepsList(stepItems, stepsDone, steps.length > 0 && !stepsLive)
  // …AND THE LIST AN EARLIER REST HANDED OVER, while it is still owed and this rest names no steps of its
  // own (lib/awaitingPresentation carriesOwedSteps): the same live list, under the work this rest names.
  // Only on the card that states the rest, since a fence handed in is an earlier one.
  const carried = thread !== undefined && fence === undefined && steps.length === 0 && carriesOwedSteps(thread)
  // A SETTLED STEPS CARD WITH NO INTERACTIVE CONTROLS LEFT stops claiming "Awaiting human". Completed
  // steps take Check + "Completed" (as an answered question takes Check + "Answered"); retired or
  // moved-below unchecked steps step back to `opacity-60`, with dashed unfilled boxes.
  const stepsState = steps.length === 0 || stepsLive || carried ? "live" : settledSteps.status
  const stepsHead = steps.length > 0 || carried ? stepsCardHead(stepsState) : undefined
  const stepsDimmed = stepsHead?.dimmed === true
  const cardIcon = stepsHead?.icon ?? (shellsAlone(work) ? TerminalSquare : Hourglass)
  const cardKind = stepsHead && (carried || stepsState !== "live") ? stepsHead.kind : awaitingBackgroundKind(work, hints)
  const waiting = awaitsResults(work)
  // THE WORKER'S OWN HANDOFF, opening the card (maintainer 2026-08-24). Until
  // then the fence's body rendered as a SEPARATE message above this card (ChatView's FenceCard dropped
  // its chrome and left the prose free-standing), and the pair read as two objects about one wait —
  // FenceCard now renders THIS card rather than one of its own, so the prose lives here or nowhere.
  // Null for a rest with no awaiting fence (a bare sub-agent rest, a shell-only rest) or a fence with
  // no prose; the divider comes and goes with it.
  const prose = awaitingProseBlock(stated?.body) ?? awaitingProseBlock(handoff)
  const proseHtml = useMarkdownHtml(prose ?? "")
  // Live-ticking, so a shell's "running · 4m" keeps counting while the board sends nothing (a quiet
  // child pushes no delta). One clock read for the whole card rather than one per row.
  const now = useNowMs()
  // A STEPS CARD LISTS NO WORK — no rows, no PR refs, no sentence counting them — so nothing stands
  // between the reader and the checklist. The line of counts over the prompt box carries every kind these
  // rows did (lib/queueOpsCounts), and the full-screen rail lists them all; a question rest leaves its
  // work to the same places (awaitingDefersToQuestions).
  // Nor does the owed list drawn alone (`owedOnly`): the thread's work is wherever its rest left it.
  const listsWork = steps.length === 0 && !owedOnly
  // THE PHONE'S BOTTOM BAR, when it carries the Snooze instead (footer below). The bar says so itself
  // (RestSnoozeInBarContext), so every page whose bar does not — a desktop, /full at a phone's width, a
  // read-and-answer session, a bar answering questions — keeps the card's.
  const snoozeInBar = useContext(RestSnoozeInBarContext)?.carried === true
  // The fence's own `shells:` ride along at rest too. The board already rows them then, so this is
  // idle in that case — it is what keeps the card whole where the board has forgotten the fence (a
  // snoozed thread, see AwaitingWaitOptions).
  const childThreads = useChildThreads(work.id)
  const allGroups = listsWork ? awaitingWaitGroups(work, now, { hints, childThreads }) : []
  // ONE GROUP DRAWS NO HEADING (2026-12-02): its rows say what they are, a PR's ref, a sub-agent's task, a
  // timer's countdown, so "Pull requests" over the one PR the title also named labeled nothing. Two or more
  // keep theirs, since then the heading is what tells the kinds apart.
  const groups = allGroups.length === 1 ? [{ ...allGroups[0], headless: true }] : allGroups
  const unrowed = listsWork ? unrowedWatchRefs(work, hints) : []
  // THE SNOOZE IS THE ONE THING THAT VARIES WITH THE RUNTIME, and the maintainer ruled it the only
  // thing that may (2026-09-04).
  //
  // It renders exactly when the thread is PARKED ON THIS REST — the same predicate the queue and the
  // transcript tail already gate the card on, so nothing changes for them. What it excludes is the one
  // shape that still reaches this card through ChatView's fence block — a thread the human has already
  // snoozed. A thread running past its rest draws no awaiting card since 2026-09-24, except
  // the last rest's while the work it named still runs (lib/fenceBlocks liveRestIndex), which is no park.
  //
  // NOT ON A STEPS CARD. The thread is waiting on the reader, so the card ends on the steps' own box;
  // "until activity" would hide a card whose only new activity is the reader's own reply. The header's wall-clock snooze (the alarm clock) still parks it for anyone who means "not now".
  //
  // NOT ON A `watching` REST EITHER (2026-10-05): its worker already parked it in Snoozed until the watch
  // wakes it, which is the very park this button would make. The slot STATES that park instead
  // (AwaitingParkedReadout), because an empty one read as a missing control: nothing else in the thread
  // view says the thread is snoozed, since the header's clock lights only for a park the human made
  // (maintainer 2026-11-13, on a thread parked on two timers).
  //
  // AND ONLY ON THE CARD THAT STATES THE REST (`fence` absent). A fence handed in is an earlier one: a held
  // handoff drawn above the resting card would otherwise grow a second Snooze for the same rest.
  //
  // Every exclusion above is restSnoozeSlot's, which the phone's bottom bar reads too; only this last one
  // is the card's own.
  const slot = fence === undefined ? restSnoozeSlot(thread) : null
  const restVerbs = slot !== null
  const parkedByWorker = slot === "parked"
  const snoozable = slot === "snooze"
  // A CARD WHOSE `title:` IS ALL IT HAS DRAWS THAT HEADING ALONE, as a Done card with no body does: the
  // title already says what the rest is, so AWAITING_NO_PROSE under it said less, and wrongly for the
  // `needs_input` rest this usually is, which waits on the reader (maintainer 2026-11-29).
  if (title && !prose && steps.length === 0 && !carried && unrowed.length === 0 && groups.length === 0 && !hasUnrowedWork(work) && !restVerbs) {
    return <TranscriptCard data-awaiting-background icon={Hourglass} kind={awaitingBackgroundKind(work, hints)} label={<span className="[overflow-wrap:anywhere]">{title}</span>} ruled={false} />
  }
  return (
    // The SAME shell as every transcript card (TranscriptCard). This card stacks directly under an
    // awaiting fence card on a queue card, and it used to be a visibly different object there —
    // smaller radius, a washed-out fill, its own padding, no kind header — for the same job.
    <TranscriptCard
      data-awaiting-background
      data-steps-state={steps.length > 0 || carried ? stepsState : undefined}
      className={stepsDimmed ? "opacity-60" : ""}
      // THE GLYPH FOLLOWS THE KIND, and there are exactly three of each. The terminal square goes with
      // the one kind-naming shape ("Background shells running"); the steps' list goes with "Awaiting
      // human"; everything else takes the generic kind and the hourglass, which is honest for it — a
      // thread holding a sub-agent or a PR watcher genuinely IS waiting on something to come back. A
      // per-kind glyph would rebuild the per-kind card the consolidation removed, exactly as a per-kind
      // title did.
      //
      // EVERY SHAPE NAMES ITS KIND OVER ITS TITLE (TranscriptCard's KindLabel) — the steps card since
      // 2026-10-05, every other one since 2026-10-13, when every block type took the same head. The
      // worker's own `title:` goes under the kind, and is left out when the worker named none: the kind
      // already says what the card is for.
      icon={cardIcon}
      kind={cardKind}
      // WRAPPED AT ANY CHARACTER, because this heading is WORKER-AUTHORED. Every other card in the family
      // carries a code-authored label, so the header's wrap-don't-truncate rule never had to survive an
      // unbreakable token; a `title:` naming a branch, a URL or a base64 id is one. Measured at the queue
      // card's narrowest (368px content box, sans): a 40-character single token bled 135.64px PAST the
      // card's right edge without this, and wraps inside it with it.
      label={title ? <span className="[overflow-wrap:anywhere]">{title}</span> : null}

    >
      {/* THE WORKER'S PROSE — the fence's whole Markdown body, block-rendered, exactly as the old
          free-standing message drew it (md-body inside card-md; WRAP_ANYWHERE so a long unbreakable
          token wraps instead of bleeding past the edge).

          WRAP_ANYWHERE UNCONDITIONALLY, on every surface. The fence card used to apply it on the queue
          card alone, which is the transcript's ordinary rule (a roomy column scrolls on overflow) and the
          wrong one INSIDE a card: a card is a narrow column wherever it is drawn, and the same fence
          then wrapped in the queue and bled past the edge in the drawer. */}
      {prose
        ? <LinkedHtml className={`md-body ${WRAP_ANYWHERE}`} html={proseHtml} />
        // NEITHER SHAPE MAY CARD AS BLANK. A fence whose body is empty — or is nothing but machinery
        // lines, which never reach the reader — has no handoff to open on, and if it has no rows either
        // the card would be a bare heading. That is reachable only with nothing live to row — a
        // sub-agent's own transcript, or a park whose names have all just settled while their wake is on
        // its way (AWAITING_NO_PROSE) — and the sentence below is what it says instead. With a `title:` it
        // never reaches here: the heading alone is that card (above). Nor with a watched ref under it, which
        // already says what the wait is on (2026-11-30).
        : groups.length === 0 && unrowed.length === 0 && !hasUnrowedWork(work) && steps.length === 0 && !carried ? <p className={CARD_BODY}>{AWAITING_NO_PROSE}</p>
        : null}
      {steps.length > 0 && (stepsLive
        ? <LiveSteps thread={thread} onReplied={onReplied} onReplyFailed={onReplyFailed} />
        : <StepsList steps={stepItems} done={stepsDone} state={settledSteps} />)}
      {unrowed.length > 0 && (
        // A WATCHED PR THE TABLE DOES NOT ROW goes here, under the prose, whether there is one or several.
        // ONE used to ride the head's far right, in the slot the GitHub wake card's ref takes, and there it
        // read as a stray link nothing on the card explained (maintainer 2026-10-13). Under the worker's prose it reads as part
        // of the handoff that names it, and one PR and three take one shape.
        //
        // `gap-x-3` rather than a punctuation separator: the refs are a set of targets, not a sentence,
        // and a wrapped "·" stranded at a line end reads as a typo. They wrap onto as many lines as the
        // card's width needs — six refs take three rows on a phone-width queue card without overflowing
        // it. `mt-2` (against the prose's own 20px leading) is what makes the block read as its own
        // group rather than as one more line of the paragraph.
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-0.5">
          {unrowed.map((watch) => (
            <WatchedRef key={watch.ref} watch={watch} />
          ))}
        </div>
      )}
      {/* The sentence is BODY text (maintainer 2026-07-24): the self-return is a fact about the thread,
          not a caption for the button, so it reads as prose rather than as a label the Snooze control
          drags around with it — and it therefore stays on the surfaces that have no button.

          AND IT ONLY SURVIVES WHEN THERE ARE NO ROWS AT ALL, which since 2026-08-15 means almost never:
          every kind the card can be waiting on now has a row that names it, and a sentence counting the
          same things above them is one fact written twice. It stays as
          the honest fallback for the one reachable gap — a declared wait whose rows all failed to
          resolve — because a card with a heading and nothing under it says less than a sentence. */}
      {listsWork && groups.length === 0 && hasUnrowedWork(work) && (
        <p className={CARD_BODY}>
          {waiting ? (
            // The subject never counts a watcher: a watcher is PARKED ON rather than dispatched, and
            // folding it in made the sentence claim the thread had dispatched a pull request.
            //
            // "It’s awaiting", not "Awaiting": the heading one line above already opens on that word,
            // and two lines starting with it read as a stutter. The verb still has to be AWAIT, which is
            // the distinction this branch exists for — a dispatched sub-agent returns and re-invokes its
            // parent, while a launched shell returns nothing there is anything to await.
            <>
              It’s awaiting the results from {awaitingBackgroundSubject(work, { watchers: false })} it dispatched. It
              returns to the queue on its own when the work comes back.
            </>
          ) : (
            // NOT "it returns to the queue" — this card IS the queue card now, and telling the human it
            // will arrive somewhere they are already looking is the one sentence that cannot be true
            // here. What is true is the resumption: a finished shell notifies its worker, which picks
            // the thread back up on its own. Kept SHORT because the Snooze beside it says the longer
            // version — the body and its action's caption are two surfaces, not one sentence twice.
            <>
              {awaitingBackgroundSubject(work, { watchers: false })}{" "}
              {liveShellCount(work) === 1 ? "is" : "are"} still running. It resumes on its own when{" "}
              {liveShellCount(work) === 1 ? "it finishes" : "one of them finishes"}.
            </>
          )}
        </p>
      )}
      <WaitGrid groups={groups} divider={!!prose} />
      {/* THE LIST CARRIED FROM AN EARLIER REST goes LAST, under the work this rest names: on a phone it
          ends on its own Send, which is the card's footer band, and nothing may hang below that. */}
      {carried && <LiveSteps thread={thread} onReplied={onReplied} onReplyFailed={onReplyFailed} />}
      {/* THE FOOTER BAND — the card's snooze, in the family's shared action footer (CardActions), so
          the control reads as chrome under the content rather than as one more row of it. This card
          introduced the band on 2026-08-31; every card with a verb wears it since 2026-09-30. It draws
          on EVERY surface the card is live on; a thread with no snooze verb draws the card without it.
          A `watching` rest draws the band around a readout of the park it is already in instead.
          A STEPS card ends on its checklist instead, and draws its own Send where no prompt box sends it
          (AwaitingSteps).

          ON A PHONE THE CARD CARRIES NO SNOOZE, as its done card carries no Mark as done (ChatView): the
          bottom bar's Snooze is that control wherever the bar draws it (PhoneRestBar), with a caret for a time
          instead. In the card it sat mid-transcript and scrolled away, and the bar under it offered only Done. The worker's own park
          is a readout, not a verb, so it stays. */}
      {snoozable && thread && !snoozeInBar ? (
        <CardActions data-awaiting-snooze>
          <AwaitingSnooze thread={thread} onSnooze={onSnooze} onSnoozeFailed={onSnoozeFailed} />
        </CardActions>
      ) : parkedByWorker ? (
        <CardActions data-awaiting-parked>
          <AwaitingParkedReadout />
        </CardActions>
      ) : null}
    </TranscriptCard>
  )
}
