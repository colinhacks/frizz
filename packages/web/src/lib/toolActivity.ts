import type { TranscriptMessage, TranscriptPart, TranscriptToolCall } from "@frizz/shared"
import type { ChatMessage } from "../hooks.ts"
import { activityText, type HidesAwaiting } from "./fenceBlocks.ts"
import { localPathBase } from "./localPathBase.ts"
import { inQueuedTail } from "./restReply.ts"
import { abbreviateHome, isRooted, pathPrefixPattern } from "./paths.ts"

export interface ToolActivityMessage {
  message: ChatMessage
  /** Index in the unmodified transcript array. */
  messageIndex: number
  /**
   * When this entry's tool run BEGAN — the first batch's `at`, held still as later batches fold in.
   *
   * `message.at` advances to the newest batch (a pending card has to time itself against the call it
   * represents), so once a run has grown the entry no longer remembers where it started. The bottom
   * runtime slot's clock needs exactly that instant, and nothing else records it.
   */
  runStartedAt?: string
}

// Calls that DISPATCH a child, address one, or block on one, recognized by NAME — the shapes that carry
// no structural signal of their own. See isToolActivityException for why they never fold into a run.
const SUB_AGENT_TOOL_NAMES = new Set([
  "agent",
  "follow up",
  "interrupt",
  "send message",
  "spawn agent",
  "wait for agents",
])

// Codex's two yielded-process poll cards — `wait` on a script cell, and the `write_stdin` exec wrapper
// on a PTY session. See orphanedPoll.
const POLL_TOOL_NAMES = new Set(["poll process", "wait"])

function readableToolName(name: string): string {
  const segment = name.split("__").pop() || name
  return segment.replaceAll("_", " ").trim()
}

export function normalizedToolName(name: string): string {
  return readableToolName(name).toLowerCase()
}

/**
 * Calls that keep their dedicated card instead of entering the minimal activity disclosure.
 *
 * Three families qualify. The first two qualify for the SAME reason: the call LAUNCHES something that
 * outlives it, so the card is not a record of work already done — it is the only handle the reader has on
 * work still running (or on a process that ran detached and finished while they were reading something
 * else).
 *
 *   • A DISPATCH — it starts, addresses or blocks on a child agent.
 *   • A LIVE BACKGROUND op — `run_in_background` Bash and Monitor (`backgroundState: "background"`)
 *     while still `pending`, plus the blocked `&` job the Bash parser flags `"unknown"`. These used to
 *     fold into the run like any other call, which meant a detached dev server, a CI watcher and a
 *     wait-for-agents poller were all invisible behind `Ran 7 tool calls` — the one class of call whose
 *     whole point is that it is still going after the batch that started it (maintainer 2026-08-01). ONLY WHILE IT IS GOING, though: once the shell's terminal <task-notification> has
 *     landed the call is `completed`/`failed`/`cancelled`, the completion wake divider is the visible
 *     record, and the card — which by then draws no mark and reads `done · 20s` exactly like a
 *     foreground Bash — was standing alone between two digests for a reason nothing on it stated
 *     (maintainer 2026-09-12; 2026-09-13). So a finished background op folds back into the run — see finishedBackgroundOp. The
 *     `"unknown"` job never gets a completion signal, so it keeps its card whatever its status.
 *     An ORPHANED POLL wears the same `"unknown"` and is deliberately NOT here — see orphanedPoll.
 *   • A SendUserFile delivery carrying images — the worker SENDING pictures to the human. The whole
 *     content of the card is something the human has to look at, and a digest reduces it to the one
 *     thing a picture cannot survive being reduced to — a word.
 *
 *     A picture a tool merely RETURNED — an image `Read`, a `take_screenshot`, codex's `view_image` — is
 *     deliberately NOT here. That is the worker looking, not the worker showing, and it folds into the
 *     run like any other call; the human sees a picture only where a worker chose to show it, in a
 *     ```lightbox fence (maintainer 2026-10-03). Until then every such call was lifted out of the digest
 *     and drawn open (2026-08-02),
 *     which put every shot a worker took to check its own work in front of the human, wanted or not.
 *
 *   • A SETTLED native ask (`AskUserQuestion` carrying its structured questions, with a result). The
 *     question was ON SCREEN as an answerable card until it settled; folding it into `Ran N tool calls`
 *     is how an unanswered question vanished from the transcript the moment the operator steered past
 *     it (maintainer 2026-08-30). A PENDING ask stays foldable: while it is live,
 *     the interaction stack owns the answerable copy, and history must not draw it twice.
 *
 * Deliberately NOT here: codex's `list_agents` ("Agents · list live agents"), which is a plain READ of
 * the roster — it starts nothing, addresses nobody, and its whole body is a one-line count, so a model
 * that polls it mid-burst was splitting one batch into `Ran 1 tool call` / a standalone Agents card /
 * `Ran 4 tool calls` (maintainer 2026-07-31). Nor a SendUserFile carrying only NON-image files: that renders as a
 * row of openable chips, which the digest's label already describes as well as the card would.
 */
export function isToolActivityException(tool: Pick<
  TranscriptToolCall,
  "name" | "prompt" | "agentId" | "sendTo" | "sendBody" | "backgroundState" | "sentImages" | "ask" | "status"
> & ListedLive): boolean {
  if (tool.listedLive) return false
  return tool.prompt !== undefined
    || tool.agentId !== undefined
    || tool.sendTo !== undefined
    || tool.sendBody !== undefined
    || (tool.backgroundState !== undefined && !orphanedPoll(tool) && !finishedBackgroundOp(tool))
    || isPictureTool(tool)
    || isSettledAsk(tool)
    || SUB_AGENT_TOOL_NAMES.has(normalizedToolName(tool.name))
}

/**
 * A detached op whose terminal signal has landed. The card was the reader's handle on something still
 * running; with the process gone that handle points at nothing, and the completion wake divider already
 * says what happened to it — so the call is history like any other and folds into the run.
 *
 * `"background"` only. The `"unknown"` state is a job frizz could not track, so no completion ever
 * arrives to settle it; a settled `"unknown"` call is the launch's own result, not the process ending, and
 * the card stays. A call the worker's hook REFUSED never arrives as `"unknown"`: nothing launched, so the
 * transcript parser clears the state and it folds like any failed call.
 */
function finishedBackgroundOp(tool: Pick<TranscriptToolCall, "backgroundState" | "status">): boolean {
  return tool.backgroundState === "background" && settledToolCall(tool)
}

/** A native AskUserQuestion that has SETTLED — its result landed, answered or not. This is the copy the
 *  transcript renders as a read-only question card; a pending one is drawn by the interaction stack
 *  (broker path) or the frozen-ask banner instead, never from history. */
export function isSettledAsk(tool: Pick<TranscriptToolCall, "ask" | "status">): boolean {
  return tool.ask !== undefined && tool.ask.length > 0 && tool.status !== undefined && tool.status !== "pending"
}

/**
 * A call whose card IS a picture: a SendUserFile delivery carrying images, drawn open as a gallery. A
 * tool that only RETURNED a picture folds into the digest (see isToolActivityException), so it is never
 * a card edge for the spacing below to see.
 *
 * Every other exception above renders as a single compact row, which is what lets the transcript sit
 * them on one rail (ChatView.ToolRailRows), and two rails at its tight run (ChatView.META_CARD_STEP). A
 * picture breaks that premise on both counts —
 * it is a tall block of arbitrary content, usually a dark screenshot whose own edges land near the
 * frame's, so at the run pitch the next row reads as glued to the bottom of the image rather than as
 * the next statement (maintainer 2026-08-11, on an image `Read` under the live shimmer). ChatView.PICTURE_STEP is the answer; this predicate
 * is who it applies to.
 */
export function isPictureTool(tool: Pick<TranscriptToolCall, "sentImages">): boolean {
  return tool.sentImages !== undefined && tool.sentImages.length > 0
}

/**
 * A codex `Wait` / `Poll process` the projector could not pair with the launch it belongs to.
 *
 * It reaches the client `pending` and `backgroundState: "unknown"` — honest about the fact that frizz
 * cannot say whether that process is alive (transcript.ts, the `orphanPoll` branch) — but that is the
 * one background shape which LAUNCHED NOTHING. It is a read of somebody else's process, so the card is
 * not a handle on anything: it names a cell id the reader cannot act on, and because the call never
 * settles it wears a duration that counts up forever. A codex model that long-polls a gate emits
 * hundreds of them, and every one was landing as its own card — 888 in one measured rollout, rendering
 * as `Wait · cell 29 · unknown` / `Poll process · session 98949 · unknown` all the way down the queue
 * card (maintainer 2026-08-09). So an orphaned poll is ordinary disposable chatter and folds into the
 * run like any other call. The genuinely detached shapes above are untouched.
 *
 * Keyed on the poll NAMES rather than on `"unknown"` alone: a Bash command with an escaping `&` job
 * wears the same state and DID launch something that outlives the call, so it keeps its card.
 */
function orphanedPoll(tool: Pick<TranscriptToolCall, "name" | "backgroundState">): boolean {
  return tool.backgroundState === "unknown" && POLL_TOOL_NAMES.has(normalizedToolName(tool.name))
}

// Group the parts the reader sees BEFORE finding the live tail. An ACP turn can put several batches
// in one message, separated only by waits that draw nothing. Joining them at render time is too late:
// history has already kept all but the last batch, and the live count only knows about that one.
function visibleActivityMessage(message: ChatMessage, index: number, hidesAwaiting?: HidesAwaiting): ChatMessage {
  if (message.role !== "assistant" || message.kind || message.queued || message.providerError) return message
  if (message.parts?.length === 1 && message.parts[0].kind === "tools") return message
  const visibility = hidesAwaiting?.(index) ?? [false, false]
  if (!message.parts?.length) {
    const text = activityText(message, message.text, visibility)
    return text === message.text ? message : { ...message, text }
  }

  const lastTool = message.parts.findLastIndex((p) => p.kind === "tools" && p.tools.length > 0)
  const parts: TranscriptPart[] = []
  let changed = false
  for (const [i, part] of message.parts.entries()) {
    if (part.kind === "text") {
      const text = activityText(message, part.text, visibility, i < lastTool)
      if (!text) continue
      if (text !== part.text) changed = true
      parts.push(text === part.text ? part : { kind: "text", text })
      continue
    }
    if (!part.tools.length) continue
    const previous = parts.at(-1)
    if (previous?.kind === "tools") {
      parts[parts.length - 1] = { kind: "tools", tools: [...previous.tools, ...part.tools] }
    } else parts.push(part)
  }
  if (!changed && parts.length === message.parts.length) return message
  // Once the live calls are withheld, an empty parts list falls back to flat text. A hidden wait
  // must not bring that row back. Keep the original text for question indexing wherever prose remains.
  return { ...message, parts, text: parts.some((p) => p.kind === "text") ? message.text : "" }
}

function pureToolMessage(message: ChatMessage): TranscriptToolCall[] | null {
  if (message.role !== "assistant" || message.kind || message.queued) return null
  if (message.parts && message.parts.length > 0) {
    const tools: TranscriptToolCall[] = []
    for (const part of message.parts) {
      if (part.kind === "text") {
        if (part.text.trim()) return null
      } else {
        tools.push(...part.tools)
      }
    }
    return tools.length > 0 && tools.every((tool) => !isToolActivityException(tool)) ? tools : null
  }
  if (message.text.trim() || message.tools.length === 0) return null
  return message.tools.every((tool) => !isToolActivityException(tool)) ? message.tools : null
}

// A provider can emit an assistant shell that contains no renderable content between two calls
// (Codex result/bracket records do this frequently). It is not a transcript boundary merely because
// it received a source id.
function transparentAssistantMessage(message: ChatMessage): boolean {
  if (message.role !== "assistant" || message.kind || message.queued) return false
  if (message.text.trim() || message.tools.length > 0) return false
  return !message.parts?.some((part) =>
    part.kind === "text" ? part.text.trim().length > 0 : part.tools.length > 0,
  )
}

// A prose-bearing message may END with tools: the prose closes the previous activity run and its tool
// tail starts the next one. Subsequent pure-tool provider messages belong to that tail until another
// visible block arrives. Dedicated tool cards are themselves visible blocks and therefore do not
// qualify as a mergeable tail — but calls batched AFTER one in the same part are the next run and do.
function messageToolTail(message: ChatMessage): TranscriptToolCall[] | null {
  if (message.role !== "assistant" || message.kind || message.queued) return null
  // Without parts the text renders ahead of the tools, so the trailing run is still the tail.
  if (!message.parts?.length) return trailingOrdinaryRun(message.tools)
  for (let i = message.parts.length - 1; i >= 0; i--) {
    const part = message.parts[i]
    if (part.kind === "text") {
      if (part.text.trim()) return null
      continue
    }
    if (part.tools.length === 0) continue
    return trailingOrdinaryRun(part.tools)
  }
  return null
}

// The ordinary calls at the END of a batch, stopping at the newest exception card. The server folds
// consecutive tool blocks into one part (appendToolPart), so a dispatch and the calls issued beside it
// share a part — all-or-nothing here left everything after the card unable to seed a run.
function trailingOrdinaryRun(tools: readonly TranscriptToolCall[]): TranscriptToolCall[] | null {
  const tail: TranscriptToolCall[] = []
  for (let i = tools.length - 1; i >= 0; i--) {
    if (isToolActivityException(tools[i])) break
    tail.unshift(tools[i])
  }
  return tail.length > 0 ? tail : null
}

// The mirror of messageToolTail: a message's LEADING ordinary calls, up to the first visible block —
// prose or a dedicated card. A provider can batch an ordinary call and a dispatch into ONE assistant
// message ([ToolSearch, Agent] between thinking blocks), and all-or-nothing folding left that leading
// call stranded as its own `Ran 1 tool call` digest directly under the previous run's — two successive
// one-call digests where the reader sees one unbroken run (maintainer 2026-08-26). Worse, LIVE it did merge — the batch's exception had not landed yet, so the
// message was still pure — and then split retroactively when the dispatch block arrived. Returns null
// when there is nothing to strip, or when no visible block bounds the prefix (that message is pure and
// the whole-message fold owns it).
function messageToolPrefix(message: ChatMessage): TranscriptToolCall[] | null {
  if (message.role !== "assistant" || message.kind || message.queued) return null
  const prefix: TranscriptToolCall[] = []
  // Returns true when it hits the bounding exception call.
  const scan = (tools: TranscriptToolCall[]): boolean => {
    for (const tool of tools) {
      if (isToolActivityException(tool)) return true
      prefix.push(tool)
    }
    return false
  }
  if (!message.parts?.length) {
    // Without parts the text renders ahead of the tools, so any prose disqualifies the whole prefix.
    if (message.text.trim()) return null
    return scan(message.tools) && prefix.length > 0 ? prefix : null
  }
  for (const part of message.parts) {
    if (part.kind === "text") {
      if (!part.text.trim()) continue
      return prefix.length > 0 ? prefix : null
    }
    if (scan(part.tools)) return prefix.length > 0 ? prefix : null
  }
  return null
}

function withoutToolPrefix(message: ChatMessage, prefix: readonly TranscriptToolCall[]): ChatMessage {
  return withoutToolCalls(message, new Set(prefix))
}

// Strip a set of calls from a message, by call IDENTITY — the only key a run has, since a call carries
// no id of its own on the client. Where the flat list comes from is the whole trick: a message off the
// wire carries every call TWICE, as two separate objects — once in the flat `tools` and once inside
// `parts` — and identity found in `parts` (where messageToolTail and messageToolPrefix look) never
// matches the flat copy. Filtering the flat list by that identity left the run's FIRST call behind in
// `tools` while `parts` emptied; the renderer, seeing no parts, fell back to the flat list and drew a
// settled `Ran 1 tool call` directly above a shimmer already counting the same call (maintainer
// 2026-08-27). Reproduced on a replayed
// transcript: every run that OPENS on a pure tool batch — right under the human's ask — paid it, because
// only a run opened by prose keeps a text part that hides the fallback. So when the message has parts,
// the flat list is DERIVED from what survives in them; a part-less legacy message filters it directly.
function withoutToolCalls(message: ChatMessage, drop: ReadonlySet<TranscriptToolCall>): ChatMessage {
  if (!message.parts?.length) return { ...message, tools: message.tools.filter((tool) => !drop.has(tool)) }
  const parts = message.parts
    .map((part) => (part.kind === "text" ? part : { kind: "tools" as const, tools: part.tools.filter((tool) => !drop.has(tool)) }))
    .filter((part) => part.kind === "text" || part.tools.length > 0)
  return { ...message, tools: parts.flatMap((part) => (part.kind === "tools" ? part.tools : [])), parts }
}

function appendToolTail(message: ChatMessage, tools: TranscriptToolCall[], at?: string): ChatMessage {
  const combinedTools = [...message.tools, ...tools]
  // Don't mint a parts list containing only the appended calls: it would mask the legacy flat batch.
  if (!message.parts?.length) return { ...message, at: at ?? message.at, tools: combinedTools }
  const parts = [...message.parts]
  let tailIndex = -1
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]
    if (part.kind === "text") {
      if (part.text.trim()) break
      continue
    }
    if (part.tools.length > 0) {
      tailIndex = i
      break
    }
  }
  const tailPart = parts[tailIndex]
  if (tailPart?.kind === "tools") {
    parts[tailIndex] = { kind: "tools", tools: [...tailPart.tools, ...tools] }
  } else {
    parts.push({ kind: "tools", tools })
  }
  return {
    ...message,
    at: at ?? message.at,
    tools: combinedTools,
    parts,
  }
}

/**
 * Coalesce a visible activity run into one presentation message.
 *
 * Providers split a long tool run into several assistant messages and sometimes insert empty assistant
 * records between calls. Neither is visible, so neither can mint another loader/digest. A prose-bearing
 * message's final tools part starts a fresh run after that prose. A dedicated block tool (sub-agent,
 * send, etc.) ends it — but ordinary calls batched AHEAD of it in the same message still belong to the
 * run above (messageToolPrefix). The first source id remains stable as the run grows, while `at` advances to the
 * latest batch so a pending card's clock still starts from the call it represents. `runStartedAt` keeps
 * the instant `at` is walking away from — the one the runtime slot's own clock counts from.
 */
export function coalesceToolActivityMessages(messages: readonly ChatMessage[], hidesAwaiting?: HidesAwaiting): ToolActivityMessage[] {
  const out: ToolActivityMessage[] = []
  let activityTail: ToolActivityMessage | null = null

  messages.forEach((raw, messageIndex) => {
    const message = visibleActivityMessage(raw, messageIndex, hidesAwaiting)
    if (transparentAssistantMessage(message)) return
    // A QUEUED bubble is pinned to the BOTTOM of the pane and never drawn inline (every row builder
    // skips it — all but the send that ends a rest, lib/restReply, which draws as its landed copy will
    // and so takes this path exactly as that copy does), so it is not a visible block between the
    // messages it happens to sit between — and it
    // must not end a run. It used to: a steer typed mid-turn split one live run in two, stranding the
    // calls above it as a settled `Ran N tool calls` digest for no cause the reader could see. It still
    // takes its slot in `out` — the callers that pin it read this list — it simply leaves `activityTail`
    // alone.
    if (inQueuedTail(message)) {
      out.push({ message, messageIndex })
      return
    }
    const tools = pureToolMessage(message)
    if (tools && activityTail) {
      activityTail.message = appendToolTail(activityTail.message, tools, message.at)
      return
    }
    // A message the whole-message fold rejected can still OPEN with ordinary calls — the reader sees
    // them as the run above continuing, so they move up into it and only the visible block that bounded
    // them (and whatever follows) keeps this row.
    const prefix = activityTail ? messageToolPrefix(message) : null
    const entryMessage = prefix ? withoutToolPrefix(message, prefix) : message
    if (prefix && activityTail) {
      activityTail.message = appendToolTail(activityTail.message, prefix, message.at)
    }
    const entry: ToolActivityMessage = { message: entryMessage, messageIndex }
    out.push(entry)
    if (messageToolTail(entryMessage)) {
      entry.runStartedAt = entryMessage.at
      activityTail = entry
    } else {
      activityTail = null
    }
  })

  return out
}

/** A call whose result has landed — it is no longer occupying the runtime, whatever its outcome. */
function settledToolCall(tool: Pick<TranscriptToolCall, "status">): boolean {
  return tool.status === "completed" || tool.status === "failed" || tool.status === "cancelled"
}

/**
 * The newest ordinary call in the landed assistant tail, while ANY call in that tail is STILL RUNNING.
 *
 * The gerund is a claim that a tool is executing right now, so it has to stop the moment the last result
 * lands: from there until the next call appears, the model is reading what came back and deciding what to
 * do with it, which is what the bottom slot's `Thinking…` says (returning undefined is how the caller
 * gets it). Without this the label pinned the last call's gerund across the whole inter-call gap, and a
 * model that spends thirty seconds reasoning over a returned file reads as `Reading foo.ts` that has hung
 * — the tool finished in 18ms (maintainer 2026-08-04).
 *
 * ANY, not the newest one specifically: a parallel batch returns out of order, and the newest call
 * settling first must not blank the label while its siblings are still executing. The newest call still
 * NAMES the activity in that case (3386b01) — one of several concurrent gerunds has to win, and the
 * newest is the stable pick, because an earlier call finishing cannot then shuffle the label.
 *
 * A call with NO status at all is a pre-restart transcript, where completion is simply not observable —
 * those keep the previous always-name-the-newest reading rather than falling to a permanent `Thinking…`.
 *
 * This is the LABEL half only. History still hides the whole run until a visible block or the turn's end
 * (see historicalToolActivityMessages): the digest must not flash in the same gap, which is the other
 * half of what 3386b01 fixed and stays fixed.
 */
export function liveToolActivityTail(entries: readonly ToolActivityMessage[]): TranscriptToolCall | undefined {
  const run = liveToolActivityRun(entries)
  if (!run) return undefined
  // A FINISHED detached op is not a step of the turn: it folds into the run now (finishedBackgroundOp),
  // and the server pins a below-the-window launch at the transcript's tail, so a shell killed days ago
  // can sit as the last call of a live run. Naming it handed exactly that to the shimmer once before
  // ("Restarting the census sweep · 11m 57s", maintainer 2026-08-01). It is dropped from the reading;
  // the newest of what remains still drives it, straggler or not (see the test of that name).
  const tools = run.tools.filter((tool) => !finishedBackgroundOp(tool))
  return tools.some((tool) => !settledToolCall(tool)) ? tools.at(-1) : undefined
}

/**
 * The WHOLE run the shimmer stands for — every call historicalToolActivityMessages is withholding —
 * with the emitting message's `at`, so an expanded pending card can time itself like any other. The instant
 * the run OPENED is a different question with a different reader — see liveRuntimeStartedAt.
 *
 * The shimmer names one call; expanding it has to show all of them, so this returns the run rather than
 * its newest member. Deliberately NOT status-gated, unlike liveToolActivityTail: history withholds the
 * tail for as long as the turn runs, settled or not, and an expanded panel that emptied itself in every
 * inter-call gap and refilled on the next call would be the same row-jumping flicker withoutLiveToolTail
 * exists to prevent. So the label falls to `Thinking…` in that gap while the calls stay put underneath.
 */
export function liveToolActivityRun(
  entries: readonly ToolActivityMessage[],
): { tools: TranscriptToolCall[]; at?: string } | undefined {
  const entry = newestLandedEntry(entries)
  if (!entry) return undefined
  const tools = messageToolTail(entry.message)
  return tools ? { tools, at: entry.message.at } : undefined
}

/** The newest entry the turn has actually landed — a queued bubble is pinned elsewhere and interrupts nothing. */
function newestLandedEntry(entries: readonly ToolActivityMessage[]): ToolActivityMessage | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (!inQueuedTail(entries[i].message)) return entries[i]
  }
  return undefined
}

/**
 * When the model's CURRENT stretch of work began — the instant the bottom runtime slot's clock counts from.
 *
 * The slot reports one live stretch: the run it names call by call, or the generating pause that follows the
 * last visible block. So the clock belongs to that stretch, not to the turn. It used to count from
 * `thread.lastUserAt`, which on an autonomously-driven thread is the last time a HUMAN spoke — hours back —
 * so a model three calls into a fresh burst was captioned `Ran 3 tool calls` beside `2h 14m` (maintainer
 * 2026-08-08). The count and the clock now describe the same run.
 *
 * The newest landed entry supplies it: a live run's own opening batch (`runStartedAt`, which survives the
 * coalescing that walks `at` forward), or otherwise that block's `at` — the prose the model is reasoning past,
 * the dispatch it just made, the turn's own opening message (or the rest above it, when that is later).
 * Undefined only for an empty transcript or a pre-restart record with no timestamp, where the caller falls
 * back to the turn.
 */
export function liveRuntimeStartedAt(entries: readonly ToolActivityMessage[]): string | undefined {
  const entry = newestLandedEntry(entries)
  if (!entry) return undefined
  if (messageToolTail(entry.message)) return entry.runStartedAt ?? entry.message.at
  // A MESSAGE THAT WAITED OUT A TURN OPENS ITS STRETCH AT THAT TURN'S REST, NOT WHEN IT WAS SENT. A steer
  // typed four seconds into a six-second answer carries the instant it was typed; drawn under the rest it
  // waited for (lib/restReply), it made the clock read `5s`, then `3s` for the 40-70ms until its delivery
  // re-stamped it, then `0s` (measured 2026-10-13, every text-turn steer recording). Nothing the worker does
  // for a message can begin before the rest that message sits under.
  const above = entries[entries.indexOf(entry) - 1]?.message
  const restAt = entry.message.role === "user" && above?.kind === "event" && above.boundary === "rest" ? above.at : undefined
  const at = Date.parse(entry.message.at ?? "")
  return restAt !== undefined && Number.isFinite(at) && Date.parse(restAt) > at ? restAt : entry.message.at
}

function withoutLiveToolTail(message: ChatMessage): ChatMessage {
  const tail = messageToolTail(message)
  if (!tail) return message

  // `message.tools` is the flattened provider view while `parts` preserves exact render order.
  // Remove the whole live run from both (withoutToolCalls), by call identity — the tail can be the
  // trailing slice of a part it shares with a dispatch card, so a whole-part match would miss it. A
  // settled run is still LIVE HISTORY while the turn is running: revealing its digest during the
  // inter-call gap makes the row jump to `Ran N` + a generic shimmer, only to disappear again when the
  // next call lands.
  // Deliberately NOT keyed on status, unlike the label (liveToolActivityTail) — the label switching to
  // `Thinking…` in that gap is a word changing inside one span, whereas revealing the digest here
  // moves rows.
  return withoutToolCalls(message, new Set(tail))
}

/**
 * Historical transcript rows exclude the live ordinary-tool tail.
 *
 * Its newest call supplies the bottom runtime gerund instead. Callers use this only while the turn
 * is running, so individual call completion cannot flash a digest between sequential calls. Once a
 * visible block ends the run—or the turn goes idle—the unmodified message renders `Ran N tool calls`.
 */
export function historicalToolActivityMessages(
  entries: readonly ToolActivityMessage[],
): ToolActivityMessage[] {
  let liveTailMessage: ChatMessage | undefined
  for (let i = entries.length - 1; i >= 0; i--) {
    const message = entries[i].message
    if (inQueuedTail(message)) continue
    if (messageToolTail(message)) liveTailMessage = message
    break
  }

  if (!liveTailMessage) return [...entries]
  const out: ToolActivityMessage[] = []
  for (const entry of entries) {
    const message = entry.message === liveTailMessage
      ? withoutLiveToolTail(entry.message)
      : entry.message
    if (transparentAssistantMessage(message)) continue
    out.push(message === entry.message ? entry : { ...entry, message })
  }
  return out
}

function target(tool: Pick<TranscriptToolCall, "detail">): string | undefined {
  const detail = tool.detail?.trim()
  return detail || undefined
}

/**
 * Imperative first words a provider still sends despite the worker prompt asking for a gerund, mapped
 * to the gerund the shimmer should show. Curated rather than derived: English spelling rules alone
 * cannot tell a verb from a noun, so a generic `+ing` would turn the noun phrase "Final workflow
 * validation" into "Finaling workflow validation". Words that are also common nouns (`test`, `check`,
 * `diff`, `patch`) are still safe here, because as a description's FIRST word they read as the verb.
 */
const IMPERATIVE_GERUNDS: Record<string, string> = {
  add: "Adding",
  analyze: "Analyzing",
  apply: "Applying",
  audit: "Auditing",
  benchmark: "Benchmarking",
  build: "Building",
  bump: "Bumping",
  capture: "Capturing",
  check: "Checking",
  clean: "Cleaning",
  collect: "Collecting",
  commit: "Committing",
  compare: "Comparing",
  confirm: "Confirming",
  copy: "Copying",
  count: "Counting",
  create: "Creating",
  debug: "Debugging",
  delete: "Deleting",
  diff: "Diffing",
  disable: "Disabling",
  dispatch: "Dispatching",
  drive: "Driving",
  dump: "Dumping",
  edit: "Editing",
  enable: "Enabling",
  extract: "Extracting",
  fetch: "Fetching",
  find: "Finding",
  fix: "Fixing",
  format: "Formatting",
  generate: "Generating",
  grep: "Grepping",
  inspect: "Inspecting",
  install: "Installing",
  kill: "Killing",
  launch: "Launching",
  lint: "Linting",
  list: "Listing",
  load: "Loading",
  measure: "Measuring",
  merge: "Merging",
  migrate: "Migrating",
  move: "Moving",
  open: "Opening",
  parse: "Parsing",
  patch: "Patching",
  poll: "Polling",
  print: "Printing",
  probe: "Probing",
  profile: "Profiling",
  publish: "Publishing",
  pull: "Pulling",
  push: "Pushing",
  query: "Querying",
  read: "Reading",
  rebase: "Rebasing",
  refactor: "Refactoring",
  regenerate: "Regenerating",
  remove: "Removing",
  rename: "Renaming",
  render: "Rendering",
  reproduce: "Reproducing",
  restart: "Restarting",
  revert: "Reverting",
  review: "Reviewing",
  run: "Running",
  save: "Saving",
  scan: "Scanning",
  search: "Searching",
  seed: "Seeding",
  spawn: "Spawning",
  start: "Starting",
  stop: "Stopping",
  summarize: "Summarizing",
  sync: "Syncing",
  tag: "Tagging",
  test: "Testing",
  trace: "Tracing",
  typecheck: "Typechecking",
  update: "Updating",
  validate: "Validating",
  verify: "Verifying",
  wait: "Waiting",
  watch: "Watching",
  write: "Writing",
}

function gerundDescription(description: string | undefined, fallback: string): string {
  const clean = description?.trim()
  if (!clean) return fallback
  const firstSpace = clean.indexOf(" ")
  const first = (firstSpace === -1 ? clean : clean.slice(0, firstSpace)).replace(/[.:]$/, "")
  if (/ing$/i.test(first)) return first.charAt(0).toUpperCase() + first.slice(1) + (firstSpace === -1 ? "" : clean.slice(firstSpace))
  const gerund = IMPERATIVE_GERUNDS[first.toLowerCase()]
  // An authored description is always a better activity label than the raw command in `fallback`, so
  // anything we cannot convert is shown AS WRITTEN (sentence-cased) rather than leaking
  // `Running <long command>`. It is never prefixed with `Running`: that word is a claim about what
  // the tool is doing, and pasted in front of a noun phrase or an unrecognized verb it produces
  // nonsense like "Running Final workflow validation".
  if (!gerund) return clean.charAt(0).toUpperCase() + clean.slice(1)
  return gerund + (firstSpace === -1 ? "" : clean.slice(firstSpace))
}

/**
 * Rewrite absolute in-project paths as project-relative ones for display.
 *
 * `detail` carries the provider's raw input, and every Claude/Codex file tool passes an ABSOLUTE path,
 * so the shimmer reads `Editing /Users/me/Documents/projects/frizz/packages/web/src/App.tsx` — one
 * short row whose only identifying part is pushed off the end by a home prefix that never varies.
 * Stripping the project root leaves `Editing packages/web/src/App.tsx`.
 *
 * The root is the board's `projectDir`, which is the git toplevel of the dir the server was launched in
 * — so when Frizz runs on a linked worktree that IS the worktree root, and no separate detection is
 * needed. A worktree a worker created underneath the project keeps its own directory in the relative
 * path (`wt-fix/ui/…`), which is exactly the disambiguation you want. Paths outside the project are left
 * absolute: there is no root that makes them both shorter and honest.
 *
 * Applied to the finished label rather than to `detail` alone so a Bash description's arguments shorten
 * too, and every occurrence is replaced because a command line can name several paths. The trailing
 * slash is part of the needle, so a sibling checkout (`…/frizz-old/a.ts`) never matches.
 *
 * A path outside the project still gets its home prefix collapsed to `~` — `~/.claude/CLAUDE.md` says
 * the same thing in a quarter of the width. The browser can't read $HOME, but the board snapshot
 * carries the server's own `homeDir` (board.ts), and that is `homeDir` here. Without one (a caller
 * that never had a board, a pre-2026-08 server) the guess stands: the project root's own leading
 * `/Users/<user>`, `/home/<user>` or `C:\Users\<user>`; any other shape (a repo under `/opt`, `/srv`,
 * a volume) yields no home and those paths stay absolute rather than being cut at a guess.
 *
 * The root and the paths may be Windows paths — `C:\Users\x\proj` is what the board's `projectDir`
 * IS when the server runs there — and until the Windows audit (2026-09-11, finding 12) a root that
 * did not start with `/` bailed, so every label read the full absolute path. pathPrefixPattern
 * matches the root in either separator and either drive-letter case, and abbreviateHome keeps the
 * separator that followed the home (`~\.claude\CLAUDE.md`).
 */
export function relativeToolPaths(label: string, projectDir: string | undefined, homeDir?: string): string {
  const root = projectDir?.trim().replace(/[\\/]+$/, "")
  if (!root || !isRooted(root)) return label
  const prefix = pathPrefixPattern(root)
  if (!prefix) return label // a degenerate root (`/`, `C:\`) would eat every leading separator
  const withinProject = label.replace(prefix, "")
  const home = homeDir?.trim().replace(/[\\/]+$/, "") || /^([A-Za-z]:[\\/]Users[\\/][^\\/]+|\/(?:Users|home)\/[^/]+)(?=[\\/]|$)/.exec(root)?.[1]
  return abbreviateHome(withinProject, home)
}

/**
 * A concise, sentence-case gerund for the latest visible activity. `homeDir` defaults to the board's
 * (localPathBase, set from the same snapshot that carries `projectDir`); a test passes its own.
 */
export function toolActivityLabel(
  tool: Pick<TranscriptToolCall, "name" | "detail" | "desc" | "command">,
  projectDir?: string,
  homeDir: string = localPathBase().home,
): string {
  return relativeToolPaths(rawToolActivityLabel(tool), projectDir, homeDir)
}

function rawToolActivityLabel(tool: Pick<TranscriptToolCall, "name" | "detail" | "desc" | "command">): string {
  const name = normalizedToolName(tool.name)
  const detail = target(tool)
  const suffix = detail ? ` ${detail}` : ""

  // A call that has a command is running one, whatever its agent calls the tool (ACP names are the
  // agent's own: opencode's `shell`, and its sub-agents' `<title>: shell`).
  if (name === "bash" || name === "exec" || name === "run command" || name === "shell" || tool.command) {
    return gerundDescription(tool.desc, detail ? `Running ${detail}` : "Running a command")
  }
  if (name === "read" || name === "view image") return `Reading${suffix || " a file"}`
  if (name === "grep" || name === "search" || name === "search query" || name === "find") {
    return detail ? `Searching for ${detail}` : "Searching"
  }
  if (name === "glob" || name === "find files") return detail ? `Finding ${detail}` : "Finding files"
  if (name === "edit" || name === "write" || name === "apply patch") return detail ? `Editing ${detail}` : "Editing files"
  if (name === "todos" || name === "update plan") return "Updating the plan"
  if (name === "screenshot" || name === "snapshot") return detail ? `Capturing ${detail}` : "Capturing the page"
  if (name === "navigate") return detail ? `Navigating to ${detail}` : "Navigating"
  if (name === "evaluate") return "Evaluating the page"
  if (name === "pages") return "Listing pages"
  if (name === "new page") return "Opening a new page"
  if (name === "close page") return "Closing the page"
  if (name === "select page") return "Selecting a page"
  if (name === "console" || name === "console message") return "Reading the console"
  if (name === "network" || name === "network request") return "Inspecting network traffic"
  if (name === "press key") return detail ? `Pressing ${detail}` : "Pressing a key"
  if (name === "fill form") return "Filling the form"
  if (name === "dialog") return "Handling a dialog"
  if (name === "upload") return detail ? `Uploading ${detail}` : "Uploading a file"
  if (name === "wait for" || name === "wait") return detail ? `Waiting for ${detail}` : "Waiting"
  if (name === "resize") return "Resizing the page"
  if (name === "ask") return "Preparing a question"
  if (name === "web" || name === "web search") return detail ? `Searching for ${detail}` : "Searching the web"
  return `Using ${readableToolName(tool.name) || "a tool"}`
}

/** Prefer the newest pending call; otherwise summarize the final call in the settled batch. */
export function currentToolActivity<T extends Pick<TranscriptToolCall, "status">>(tools: readonly T[]): {
  tool: T | undefined
  pending: boolean
} {
  for (let i = tools.length - 1; i >= 0; i--) {
    if (tools[i].status === "pending") return { tool: tools[i], pending: true }
  }
  return { tool: tools[tools.length - 1], pending: false }
}

/** Tools whose whole job is to write a file — the ones the digest reports as "edited". */
export const FILE_WRITING_TOOL_NAMES = new Set(["edit", "multiedit", "write", "apply patch"])

/** The collapsed render shape merges consecutive edits to one file, so `edits` is the plural of `edit`. */
export interface FileWritingTool {
  name: string
  detail?: string
  edit?: { file: string }
  edits?: { file: string }[]
  /** Every path a multi-file codex apply_patch named (the server's TranscriptToolCall.files). */
  files?: readonly string[]
  status?: string
}

/**
 * How many DISTINCT files a settled run wrote.
 *
 * Creation, deletion and modification all collapse to one "edited" reading — the digest is a one-line
 * recap, not a changelog, and splitting it three ways buys nothing (maintainer 2026-07-31). The path comes from the structured `edit` payload where there is one; a codex
 * apply_patch the server could not reconstruct (a `Delete File`, a multi-file hunk) still arrives named
 * Edit with the file as its `detail`, which is why the name check is the fallback rather than dead code.
 * A Bash `rm`/`mv` is deliberately not inspected — the digest counts file tools, not shell side effects.
 *
 * Nor is a call that FAILED or was CANCELLED: it wrote nothing, so "edited" would name a file the run never
 * changed. Until 2026-12-08 such a call counted (an Edit whose old string was not found, a Write the worker
 * was refused), which a turn's `Edited N files` row (lib/turnChanges) would have listed as changed.
 *
 * Nor is a Bash WRITE, which is where this parts company with the fullscreen rail's own list: that one
 * does read redirects and in-place editors out of the command text (server/edited-files.ts), because it
 * has the project dir to resolve a relative target against and the filesystem to reject one that was
 * never written. This runs in the browser with neither, and a per-turn count that swept in `/dev/null`
 * and every `/tmp` capture would be less true than one that counts file tools and says so.
 */
export function editedFileCount(tools: readonly FileWritingTool[]): number {
  const files = new Set<string>()
  for (const tool of tools) for (const file of editedFilesOf(tool)) files.add(file)
  return files.size
}

/** The files ONE call wrote, by editedFileCount's rule, each named as that count keys it. Its own function
 *  so a turn's list of changed files (lib/turnChanges) groups by the very key the count counts, and the
 *  number on its row is always the number of rows under it (2026-12-08).
 *
 *  A failed or cancelled call names no file (see editedFileCount); a call with no status (an older
 *  transcript) or a pending one keeps counting, as it did. A multi-file codex
 *  apply_patch the server could not rebuild as one diff names its paths in `files`; its `detail` is only the
 *  first of them, the card's header. */
export function editedFilesOf(tool: FileWritingTool): string[] {
  if (tool.status === "failed" || tool.status === "cancelled") return []
  const out: string[] = []
  const add = (raw: string) => {
    const file = raw.trim()
    if (file && !UNRESOLVED_PLACEHOLDER.test(file) && !out.includes(file)) out.push(file)
  }
  for (const edit of tool.edits ?? (tool.edit ? [tool.edit] : [])) add(edit.file)
  if (tool.edit || tool.edits?.length) return out
  if (!FILE_WRITING_TOOL_NAMES.has(normalizedToolName(tool.name))) return out
  if (tool.files?.length) tool.files.forEach(add)
  else if (tool.detail) add(tool.detail)
  return out
}

/**
 * A `${…}` left in a path is a codex exec-wrapper placeholder the server could not fill (a loop
 * variable, an expression), not a file the worker wrote. The rail (server/edited-files.ts) skips it by
 * the same test; the card keeps it, because the card shows what the script said.
 */
const UNRESOLVED_PLACEHOLDER = /\$\{/

export function settledToolActivityLabel(total: number, editedFiles = 0): string {
  const calls = `Ran ${total} tool ${total === 1 ? "call" : "calls"}`
  if (editedFiles === 0) return calls
  return `${calls}, edited ${editedFiles} file${editedFiles === 1 ? "" : "s"}`
}

/**
 * The bottom runtime slot's reading while the turn runs and NO call is executing — the INTER-CALL GAP.
 *
 * A bare `Thinking…` is true and says nothing about what the turn has already done, while the clock
 * beside it counts the whole TURN — so a model that has run twenty-three calls and paused to reason over
 * the last result reads as a thread that has sat there thinking for ten minutes (maintainer 2026-08-08). The run's own count carries that work across the gap, and because the slot alternates
 * `Ran 23 tool calls. Thinking…` → the next call's gerund → `Ran 24 tool calls. Thinking…`, the number
 * ticking up is itself the evidence the turn is moving.
 *
 * The count is the LIVE RUN's, i.e. exactly the calls history is withholding behind this row
 * (liveToolActivityRun) — the same number its digest will state once the run settles. So it resets when
 * prose or a dedicated card ends the run, which is correct: those calls are already stated by a digest the
 * reader can see, and restating them here would double-count the turn.
 *
 * Calls only — never the settled digest's `, edited N files` tail. This is a one-line status that
 * TRUNCATES, and the half that must survive a narrow pane is the one saying the model is still going.
 */
export function thinkingToolActivityLabel(ranCalls: number): string {
  return ranCalls > 0 ? `${settledToolActivityLabel(ranCalls)}. Thinking…` : "Thinking…"
}

export type ToolActivityTool = TranscriptMessage["tools"][number]

/** A dispatch whose child the awaiting card is listing as running (withDispatchesListedLive). */
export interface ListedLive {
  listedLive?: true
}

/**
 * A RUNNING CHILD IS DRAWN ONCE (2026-12-07). A dispatch keeps a card of its own outside the fold, and that
 * card reads the child's live state off the board, so while the awaiting card listed the same child the
 * thread drew it twice, one running row under the tool run and one on the card (user, of a phone thread with
 * four sub-agents in both: "we only ever want to see a task once. It's either finished or not, shouldn't be
 * both"). So while the card lists the child, its dispatch folds into the run like any other call, the way a
 * running background shell leaves the conversation for the live list (lib/transcriptShells); it is still
 * there, an AgentBlock, when the run is opened. Once the child finishes, the card drops its row and the
 * dispatch keeps its card again, as the record of what was dispatched. `listed` is the dispatch ids
 * (`SubAgentView.id`, the tool_use id an AgentBlock matches its child by) of the children a drawn card rows.
 */
export function withDispatchesListedLive(messages: readonly ChatMessage[], listed: ReadonlySet<string>): ChatMessage[] {
  if (listed.size === 0) return messages as ChatMessage[]
  const mark = (tool: TranscriptToolCall): TranscriptToolCall & ListedLive => (tool.agentId && listed.has(tool.agentId) ? { ...tool, listedLive: true } : tool)
  return messages.map((message) => {
    if (!message.tools.some((tool) => tool.agentId && listed.has(tool.agentId))) return message
    const parts = message.parts?.map((part) => (part.kind === "tools" ? { ...part, tools: part.tools.map(mark) } : part))
    return { ...message, tools: message.tools.map(mark), parts }
  })
}
