import {
  boardQueuedThread,
  childHeldOnHuman,
  humanTypedMessagesIn,
  isDirectSubAgent,
  promptSpawner,
  queuedThread,
  sentByAnotherAgent,
  splitSpawnFooter,
  type InteractionRecord,
  type ThreadReading,
  type ThreadReadingMessage,
  type ThreadView,
  type TranscriptMessage,
} from "@frizz/shared"
import { boardFamily, childListing, threadListing } from "./thread-listing.ts"

// `frizzctl thread` — ONE thread as another thread reads it (2026-12-07, for an orchestrator thread that
// reads threads as they come to rest and steers the ones whose question has a clear answer). Pure: the
// router hands it the board's view of the thread and the projected transcript, so the reading is the same
// for every backend and is pinned here without a server.
//
// WHO "THE HUMAN" IS is the transcript's own answer, never the `user` role: a Frizz wake, a steer from
// another thread, the prompt another thread spawned this one with and a sub-agent's report all arrive as
// user records. humanTypedMessagesIn is the rule the
// board's rest clock already reads (ThreadView.lastHumanAt), so "since the human last typed" here and on
// the board mean the same instant.

/** The longest one quoted message may be. A sign-off is a whole handoff, and an orchestrator judges a card
 *  by all of it, so this is generous; it bounds a runaway message, not an ordinary one. */
export const READING_TEXT_MAX = 24_000
/** The most sign-offs since the human last typed that a reading quotes, newest kept. A babysitting thread
 *  can rest dozens of times on one instruction; its newest sign-offs carry where it stands. */
export const READING_SIGNOFFS_MAX = 8

function quoted(text: string, at: string | undefined): ThreadReadingMessage {
  const trimmed = text.trim()
  const cut = trimmed.length - READING_TEXT_MAX
  return { ...(at ? { at } : {}), text: cut > 0 ? trimmed.slice(0, READING_TEXT_MAX) : trimmed, ...(cut > 0 ? { cut } : {}) }
}

/** Where the stretch a reading covers begins, by its index in the transcript: the last message the human
 *  typed, or, while they have typed none, the prompt another thread opened this one with. */
export type StretchStart = { index: number } & Pick<ThreadReading, "lastHuman" | "openedBy">

/** …or undefined when `messages` holds neither: a page that starts further on. The walk stops at a spawned
 *  prompt, because a forked thread carries its original's conversation above its own, and what the human
 *  typed there was typed to the original. */
export function stretchStart(messages: readonly TranscriptMessage[]): StretchStart | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role !== "user" || m.kind || m.queued || sentByAnotherAgent(m)) continue
    const spawner = promptSpawner(m.text)
    if (spawner) {
      const { prompt } = splitSpawnFooter(m.displayText ?? m.text)
      return { index: i, openedBy: { slug: spawner.slug, ...(spawner.project ? { project: spawner.project } : {}), ...quoted(prompt, m.at) } }
    }
    const typed = humanTypedMessagesIn(m.text)
    // A dispatch prompt Frizz wrapped in its orientation carries the human's own words as `displayText`,
    // the part the thread's first bubble shows.
    if (typed.length) return { index: i, lastHuman: quoted(m.displayText?.trim() || typed.join("\n\n"), m.at) }
  }
  return undefined
}

/** The thread's sign-offs after `from`, oldest first, the newest READING_SIGNOFFS_MAX of them. */
export function signOffsAfter(messages: readonly TranscriptMessage[], from: number): { signOffs: ThreadReadingMessage[]; omitted: number } {
  const all = messages.slice(from + 1).filter((m) => m.role === "assistant" && m.signOff === true && m.text.trim())
  const kept = all.slice(-READING_SIGNOFFS_MAX)
  return { signOffs: kept.map((m) => quoted(m.text, m.at)), omitted: all.length - kept.length }
}

/** A thread as `frizzctl thread` reads it. `board` is the rest of its board, for its open child threads;
 *  `messages` its projected transcript, or undefined with `unavailable` saying why. */
export function threadReading(
  view: ThreadView,
  project: ThreadReading["project"],
  opts: { nowMs: number; board: readonly ThreadView[]; messages?: readonly TranscriptMessage[]; unavailable?: string; interactions?: readonly InteractionRecord[] },
): ThreadReading | undefined {
  const family = boardFamily(opts.board)
  const children = family.childrenOf.get(view.id) ?? []
  const thread = threadListing(view, opts.nowMs, family)
  if (!thread) return undefined
  const start = opts.messages ? stretchStart(opts.messages) : undefined
  const since = opts.messages ? signOffsAfter(opts.messages, start?.index ?? -1) : { signOffs: [], omitted: 0 }
  const interactions = (opts.interactions ?? [])
    .filter((i) => i.lifecycle === "pending")
    .map((i) => ({
      id: i.id,
      kind: i.payload.kind,
      title: i.payload.title,
      ...(i.payload.message ? { message: i.payload.message } : {}),
      decisions: i.allowedDecisions.map((d) => ({ id: d.id, semantic: d.semantic, label: d.label })),
    }))
  return {
    project,
    thread,
    queue: {
      queued: queuedThread(view),
      card: boardQueuedThread(view),
      plainReport: view.plainReport === true,
      ...(view.waitStatus ? { waitStatus: view.waitStatus } : {}),
      ...(view.queuedByChild ? { byChild: true as const } : {}),
      ...(childHeldOnHuman(view) ? { heldOnHuman: true as const } : {}),
    },
    registrations: {
      subAgents: (view.subAgents ?? []).filter((a) => isDirectSubAgent(a) && a.state === "running")
        .map((a) => ({ ...(a.id ? { id: a.id } : {}), label: a.label, since: a.startedAt })),
      shells: (view.bgShells ?? []).filter((s) => s.state === "running")
        .map((s) => ({ ...(s.id ? { id: s.id } : {}), label: s.label, since: s.startedAt })),
      watches: (view.watches ?? []).filter((w) => w.state === "armed").map((w) => ({ id: w.id, kind: w.kind, target: w.target })),
      children: children.map(childListing),
      links: (view.links ?? []).map((l) => ({ id: l.id, label: l.label, target: l.target })),
    },
    questions: (view.questions ?? []).map((q) => ({
      id: q.id,
      ...(q.handle ? { handle: q.handle } : {}),
      spec: q.spec,
      askedAt: q.askedAt,
      standing: q.standing !== false,
    })),
    steps: (view.humanTodos ?? []).map((s) => ({ id: s.id, text: s.text, ...(s.body ? { body: s.body } : {}), done: s.done })),
    ...(view.effort ? { effort: view.effort } : {}),
    ...(view.permissionMode ? { permissionMode: view.permissionMode } : {}),
    ...(view.recurringPrompt ? { goal: view.recurringPrompt } : {}),
    ...(view.snoozePrompt ? { snoozePrompt: view.snoozePrompt } : {}),
    ...(interactions.length ? { interactions } : {}),
    ...(start?.lastHuman ? { lastHuman: start.lastHuman } : {}),
    ...(start?.openedBy ? { openedBy: start.openedBy } : {}),
    signOffs: since.signOffs,
    signOffsOmitted: since.omitted,
    ...(opts.unavailable ? { transcriptUnavailable: opts.unavailable } : {}),
  }
}
