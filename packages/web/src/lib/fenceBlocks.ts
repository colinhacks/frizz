// Parse an assistant message's markdown for ```done / ```awaiting SIGNAL fences so the renderer can
// set each one off as a CARD in place of the raw block (mirrors questionBlocks.ts). Transcripts arrive
// as raw markdown, so the client parses fences itself — through the one rule the server's lastFence parser
// reads too (@frizz/shared signal-fence.ts), so a message draws a card exactly when the server acts on its
// fence. Pure string logic, no DOM — unit-testable.
//
// The signal fence LANGUAGE is the state: `done` = a presentation-only success card (thread lifecycle
// actions live in a stable footer), `awaiting` = a compact parked human/timer handoff. Distinct
// from ```question blocks (their own machinery in questionBlocks.ts) — those never match here.

import { awaitingStatus, awaitingSteps, fenceWaitsOnHuman, isDirectSubAgent, signalFenceBlocks, signalFenceOf, splitAwaitingFrontmatter, splitDoneFrontmatter, type AwaitingHint, type ThreadView, type ThreadWatchView, type TranscriptMessage } from "@frizz/shared"
import type { ChatMessage } from "../hooks.ts"
import { awaitingBareWithoutThread, awaitingDefersToQuestions, awaitingProseBlock, awaitingStatesNothing } from "./awaitingPresentation.ts"
import { childThreadState } from "./childThreads.ts"

export type FenceKind = "done" | "awaiting"

export type FenceSegment =
  | { kind: "prose"; text: string }
  | { kind: "fence"; fenceKind: FenceKind; body: string; hints: AwaitingHint[] }

// Split the body of a fence into its prose (hint lines removed) and its parsed hints. A `done` fence
// carries one hint at most — an optional leading `title:`, the card's heading (2026-10-13) — and the
// rest of it is prose.
//
// ONE PARSER, IN @frizz/shared, AND THIS IS WHY. This file used to carry its own copy of the grammar with
// a comment on it saying "THIS LIST MUST MATCH THE TAILER'S … keep them in step". The 2026-08-24 YAML
// cutover moved the tailer and not this, so a correct current-grammar fence parked correctly on the
// server and rendered `shells: [bzvtnt3ig]` as PROSE in the in-chat card — the raw frontmatter printed at
// the human, which is the exact bug class that comment was written to prevent. A comment cannot keep two
// implementations in step; having one implementation can.
//
// THIS CALL IS WHY THE `yaml` PACKAGE IS IN THE ENTRY CHUNK, and it is not the barrel's doing.
// Measured 2026-09-04 by building three ways: yaml stubbed out costs 97,450 bytes of the entry chunk;
// with this one call removed and the barrel's `import … from "yaml"` left exactly as it is, rolldown
// tree-shakes 66,095 of those away by itself. So a perf pass that moves the export out of @frizz/shared
// into its own module buys nothing while ChatView, RestedCard and registeredDone.ts still call
// splitFenceBlocks synchronously during render. The only way to get the bytes back is to stop needing
// the parse in the browser — and a LAZY parse is not it: the degraded return before the module lands
// prints the raw frontmatter at the human, which is the exact bug the paragraph above exists to end.
export function parseFenceBody(raw: string, kind: FenceKind): { body: string; hints: AwaitingHint[] } {
  if (kind === "done") return splitDoneFrontmatter(raw)
  return splitAwaitingFrontmatter(raw)
}

// Split an assistant message's markdown into prose runs and signal-fence blocks, in document order.
// Prose runs that are whitespace-only are dropped (a fence never leads/trails with an empty prose slot).
//
// ONLY THE FENCE THE MESSAGE SIGNALS WITH IS A CARD (@frizz/shared signalFenceOf), the one the server's
// fold acts on: the last fence not quoted inside a code block, and only when it closes the message. A
// card is a claim — the thread is finished, or parked on this — and drawing one the server never read put
// live tickable steps and a Mark as done on rests the board held as bare (2026-11-11). A message whose
// last fence does not close it draws its fences as the code blocks they are, which is what the worker is
// told it wrote.
//
// An earlier fence in a message that does signal is still the worker's words, so it stays as prose: the
// ledger without the card's claim, the awaiting prose without its machinery. On 2026-11-11 a rest carrying
// a ```done ledger and then an ```awaiting with steps drew a Done card back to back with an Awaiting human
// card, while the server had parked the thread on the steps and ignored the done (maintainer).
export function splitFenceBlocks(text: string): FenceSegment[] {
  const signal = signalFenceOf(text)
  if (!signal) return text.trim() ? [{ kind: "prose", text }] : []
  const segments: FenceSegment[] = []
  let prose = ""
  let lastIndex = 0
  for (const fence of signalFenceBlocks(text).filter((f) => f.start <= signal.start)) {
    prose += text.slice(lastIndex, fence.start)
    lastIndex = fence.end
    const { body, hints } = parseFenceBody(fence.raw, fence.kind)
    if (fence.start !== signal.start) {
      const words = fence.kind === "awaiting" ? awaitingProseBlock(body) ?? "" : body
      if (words.trim()) prose += `\n\n${words}\n\n`
      continue
    }
    if (prose.trim()) segments.push({ kind: "prose", text: prose })
    prose = ""
    segments.push({ kind: "fence", fenceKind: fence.kind, body, hints })
  }
  prose += text.slice(lastIndex)
  if (prose.trim()) segments.push({ kind: "prose", text: prose })
  return segments
}

/** Whether the wait at a transcript index is stale or stated by another card (ThreadSurface). */
type WaitVisibility = readonly [stale: boolean, stated: boolean]
export type HidesAwaiting = (index: number) => WaitVisibility

// One decision for the tool run and the card. A "hidden" wait spends neither a slot in the
// block list nor a break in the calls on either side of it. Only live waits draw live controls.
export function awaitingDisplay(
  m: ChatMessage,
  fence: { hints: readonly AwaitingHint[]; body: string },
  [stale, stated]: WaitVisibility,
): "hidden" | "live" | "steps" | "signOff" | "prose" {
  if (m.fenceRefused || stated) return "hidden"
  if (stale) {
    // A checklist is a record of what the human did. Other settled waits, including their bodies,
    // are gone unless the server kept the message as a sign-off (lib/signOffs).
    if (awaitingSteps(fence.hints).length) return "steps"
    if (!m.keptSignOff) return "hidden"
    // Earlier sign-offs, quiet parks, and waits whose questions or thread already say everything
    // keep only their words. The newest handoff keeps its card without the live thread.
    if (m.keptSignOff === "newest" && !awaitingDefersToQuestions(fence.hints) && !quietPark(fence.hints) && !awaitingBareWithoutThread(fence)) return "signOff"
  } else if (!awaitingDefersToQuestions(fence.hints)) {
    return awaitingStatesNothing(fence) ? "hidden" : "live"
  }
  return awaitingProseBlock(fence.body) ? "prose" : "hidden"
}

function quietPark(hints: readonly AwaitingHint[]): boolean {
  const status = awaitingStatus(hints)
  return status === "working" || status === "watching"
}

// Only a part with no visible content drops out. Leave mixed prose and card markup intact for
// the renderer, including its question numbering.
export function activityText(m: ChatMessage, text: string, visibility: WaitVisibility, continued = false): string {
  if (!text.includes("```awaiting")) return text.trim() ? text : ""
  const segments = splitFenceBlocks(text)
  const wait = segments.find((s) => s.kind === "fence")
  if (!wait || wait.fenceKind !== "awaiting") return text
  const display = awaitingDisplay(m, wait, visibility)
  if (display === "hidden") return segments.length === 1 ? "" : text

  // An ACP message can span multiple attempts to park. Once the agent calls another tool in the
  // SAME message, the earlier quiet wait cannot be its live rest, even if the message is the last
  // one. As with earlier signals in splitFenceBlocks, keep its words without reviving its card.
  if (continued && display === "live" && quietPark(wait.hints) && !awaitingSteps(wait.hints).length) {
    return segments.map((s) => s.kind === "prose" ? s.text.trimEnd() : awaitingProseBlock(s.body)).filter(Boolean).join("\n\n")
  }
  return text
}

// True when a message carries at least one signal fence — the cheap check ChatView uses to decide a
// message renders a fence card rather than the raw block. Goes through the splitter so a QUOTED fence
// (one nested in a code block) can never answer yes.
export function hasFence(text: string): boolean {
  return splitFenceBlocks(text).some((s) => s.kind === "fence")
}

// THE HANDOFF A QUIET PARK COULD NOT TAKE BACK (ThreadView.heldHandoff, server board handoffStands): the
// newest agent message before `before` whose ```awaiting fence handed the rest to the human. Every fence
// before the last agent message is otherwise drawn as settled (ThreadSurface hidesAwaiting), which hid the
// very handoff the board was holding the thread in the queue for: the card showed the later quiet park
// alone. `fenceWaitsOnHuman` (steps or questions) is the predicate the fold stamps `handoffAt` with, so
// this finds the same message; a plain `status: needs_input` report holds nothing. -1 when there is none
// in the page.
export function heldHandoffIndex(messages: readonly Pick<TranscriptMessage, "role" | "kind" | "text">[], before: number): number {
  for (let i = Math.min(before, messages.length) - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role !== "assistant" || m.kind === "event") continue
    if (splitFenceBlocks(m.text).some((seg) => seg.kind === "fence" && seg.fenceKind === "awaiting" && fenceWaitsOnHuman(seg.hints))) return i
  }
  return -1
}

// THE REST A RUNNING TURN HAS NOT ENDED (2026-12-07): the agent message that ended the last finished turn,
// while its ```awaiting fence names work that is still live, or -1. A turn starts on a reply, and on every
// wake: each sub-agent that returns re-invokes the parent while its siblings run on. Every fence settled the
// moment one did (ThreadSurface's cut sat past every message while running), so the card listing the work
// the worker stopped for went with it, and on a phone, which draws no ops over the prompt box, the work was
// then shown nowhere until the worker rested again.
//
// THE REST IS THE TRANSCRIPT'S OWN: the last `boundary: "rest"` marker (server transcript.ts restMessage),
// and the agent's last word before it. So a later rest on prose alone settles an older card, and a fence the
// running turn writes takes over only once that turn rests.
//
// ONLY THE WORK IT NAMED, BY ITS HANDLE: a shell or a sub-agent by its runtime id, tool_use id or label (the
// three the server's own check accepts, awaiting.ts liveActivityOf), a PR, issue or run by its ref however
// it was spelled, a timer or command watch by its id, and a child thread by its slug while it is still
// working. Another shell finishing or starting says nothing about this wait. A fence naming nothing to run
// (`steps:`, questions, a bare status) or refused by Frizz settles as before.
export function liveRestIndex(
  messages: readonly Pick<TranscriptMessage, "role" | "kind" | "text" | "fenceRefused" | "boundary">[],
  thread: LiveWorkThread | undefined,
  children: readonly ThreadView[] = [],
): number {
  if (!thread) return -1
  let rest = -1
  for (let i = messages.length - 1; i >= 0 && rest < 0; i--) if (messages[i].kind === "event" && messages[i].boundary === "rest") rest = i
  // AN ACP TRANSCRIPT MARKS NO REST (server backend/acp-transcript.ts closes the turn and writes nothing, and
  // OpenCode and Antigravity project through it), and nothing else in it tells a reply after a rest from a
  // steer into a running turn, so no rest is found and every fence settles as it did before 2026-12-07.
  for (let i = rest - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.kind === "event") continue
    if (m.role !== "assistant" || m.fenceRefused || !m.text.includes("```awaiting")) return -1
    const fences = splitFenceBlocks(m.text).flatMap((seg) => (seg.kind === "fence" && seg.fenceKind === "awaiting" ? [seg] : []))
    return fences.some((fence) => fence.hints.some((hint) => hintNamesLiveWork(hint, thread, children))) ? i : -1
  }
  return -1
}

type LiveWorkThread = Pick<ThreadView, "state" | "subAgents" | "bgShells" | "watches">

function hintNamesLiveWork(hint: AwaitingHint, thread: LiveWorkThread, children: readonly ThreadView[]): boolean {
  const value = hint.value.trim()
  if (!value) return false
  const handles = (row: { id?: string; taskId?: string; label: string }) => row.id === value || row.taskId === value || row.label === value
  const armed = thread.state === "archived" ? [] : (thread.watches ?? []).filter((watch) => watch.state === "armed")
  switch (hint.kind) {
    case "agent":
      return (thread.subAgents ?? []).some((agent) => isDirectSubAgent(agent) && agent.state === "running" && handles(agent))
    case "shell":
      return (thread.bgShells ?? []).some((shell) => shell.state === "running" && handles(shell))
    case "pr":
    case "issue": {
      const key = githubRefKey(value)
      const subject = hint.kind === "issue" ? "issue" : "pull"
      return !!key && armed.some((watch) => watch.kind === "github" && (watch.subject ?? "pull") === subject && githubRefKey(watch.target) === key)
    }
    case "run": {
      const key = runRefKey(value)
      return !!key && armed.some((watch) => watch.kind === "github" && watch.subject === "run" && runWatchKeys(watch).some((watchKey) => runMatches(watchKey, key)))
    }
    case "timer":
    case "command":
      return armed.some((watch) => (watch.kind === "timer" || watch.kind === "command") && watch.target === value)
    case "thread": {
      const slug = value.replace(/[?#].*$/, "").replace(/\/+$/, "").split("/").pop()
      return children.some((child) => child.id === slug && childThreadState(child) === "running")
    }
    default:
      return false
  }
}

// `owner/repo#N`, lowercased, from that or a pull/issue URL — how the server keys a registered watch
// (awaiting.ts liveKey), since the fence holds whatever spelling the worker wrote.
function githubRefKey(value: string): string | undefined {
  const m = /^(?:https?:\/\/github\.com\/)?([^/\s#]+)\/([^/\s#]+)(?:#|\/(?:pull|issues)\/)(\d+)/i.exec(value.trim())
  return m ? `${m[1]}/${m[2]}#${m[3]}`.toLowerCase() : undefined
}

// `owner/repo/actions/runs/N` from that or a run or job URL, or `owner/repo@<sha>` for a commit-form watch,
// lowercased (awaiting.ts runFenceKey).
function runRefKey(value: string): string | undefined {
  const v = value.trim().replace(/^https?:\/\/github\.com\//i, "")
  const run = /^([^/\s]+\/[^/\s]+\/actions\/runs\/\d+)/.exec(v)
  if (run) return run[1].toLowerCase()
  const commit = /^([^/\s@]+\/[^/\s@]+@[0-9a-f]{7,40})$/i.exec(v)
  return commit ? commit[1].toLowerCase() : undefined
}

// What a run watch answers to: its target, and for a watch registered by commit, that commit in full
// (ThreadWatchView.commit), which outlives the board's target turning from `owner/repo@<7 chars>` to the
// run's own once the watcher finds it — the two keys the server's live set holds (awaiting.ts
// runWatchLiveKeys). A watch registered by run id answers to that run alone, whatever commit it ran on.
// A watch that has its full commit answers to that alone on the commit side: the board's seven-character
// display target would also match another commit sharing those characters.
function runWatchKeys(watch: Pick<ThreadWatchView, "target" | "commit">): string[] {
  const target = runRefKey(watch.target)
  const commit = watch.commit ? runRefKey(watch.commit) : undefined
  if (!commit) return target ? [target] : []
  return target && !target.includes("@") ? [target, commit] : [commit]
}

// A commit is named however it was abbreviated, on either side: the fence may hold the full sha against the
// board's seven characters before binding, or an abbreviation against the run's full head after it
// (awaiting.ts itemIsLive matches by prefix).
function runMatches(watch: string, entry: string): boolean {
  return watch === entry || (entry.includes("@") && watch.includes("@") && (watch.startsWith(entry) || entry.startsWith(watch)))
}
