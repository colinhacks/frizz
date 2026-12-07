// FORKS IN A TRANSCRIPT (2026-12-04). A forked thread's session starts as a copy of another thread's
// conversation (router.ts forkThread), so its transcript opens with messages it never wrote. Two things
// make that legible, both drawn as transcript dividers (components/ForkDivider.tsx):
//
//   • in the FORK, the copied messages fold into one line, "Forked from «original»", that opens the
//     original. The copy is the original's history, which the original still shows in full, with its
//     questions and sign-offs live; here they would be cards that are not this thread's to answer.
//   • in the ORIGINAL, one line under each turn forks were cut after: "Forked into «fork»" for one, and
//     "Forked into N threads" for several, which opens a list of them. One line per fork stacked a
//     hundred of them under a turn forked a hundred times (stress test, 2026-12-04).
//
// The copied messages are the ones at or before `forkedFrom.cutAt`: the copy keeps every record's own
// timestamp, and the fork's first message is written after the cut by construction.
import type { ThreadView } from "@frizz/shared"
import type { ChatMessage } from "../hooks.ts"

/** A thread that can be forked or asked aside: a Claude session Frizz runs (not a terminal it only reads).
 *  Both are conversation forks of its Claude session (server router.ts forkThread, aside.ts). */
export function offersFork(thread: Pick<ThreadView, "kind" | "foreign" | "backend">): boolean {
  return thread.kind === "session" && !thread.foreign && (thread.backend ?? "claude") === "claude"
}

/** The sourceId prefix of a fork divider, which components/ChatView draws as a ForkDivider. */
export const FORK_DIVIDER_PREFIX = "frizz-fork:"

export type ForkDividerTarget =
  /** The original. Empty when it no longer exists. */
  | { direction: "from"; slug: string }
  /** The forks cut after this turn, oldest first. */
  | { direction: "into"; slugs: string[] }

/** The divider a synthetic message stands for, or undefined for an ordinary message. */
export function forkDividerOf(m: Pick<ChatMessage, "sourceId">): ForkDividerTarget | undefined {
  if (!m.sourceId?.startsWith(FORK_DIVIDER_PREFIX)) return undefined
  const [direction, ...rest] = m.sourceId.slice(FORK_DIVIDER_PREFIX.length).split(":")
  if (direction === "from") return { direction, slug: rest.join(":") }
  if (direction === "into") return { direction, slugs: rest.join(":").split(",").filter(Boolean) }
  return undefined
}

function divider(direction: "from" | "into", slugs: string, at: string | undefined): ChatMessage {
  return { sourceId: `${FORK_DIVIDER_PREFIX}${direction}:${slugs}`, role: "assistant", kind: "event", text: "", tools: [], parts: [], ...(at ? { at } : {}) }
}

/** What the original's lines need to know of a fork: which thread it is, where it was cut, and its age. */
export type ForkRef = Pick<ThreadView, "id" | "spawnedAt" | "forkedFrom">

/**
 * The forks cut from `slug`, as one string: what hooks.ts useForksOf compares, so a thread's surface
 * re-renders when a fork of it comes or goes rather than on every change to any thread on the board.
 */
export function forksKey(slug: string | null | undefined, threads: readonly ForkRef[]): string {
  if (!slug) return ""
  const forks = threads.filter((t) => t.forkedFrom?.slug === slug).map((t) => [t.id, t.forkedFrom!.at, t.spawnedAt ?? ""])
  return forks.length ? JSON.stringify(forks) : ""
}

/** The forks `forksKey` names. */
export function forksFromKey(key: string): ForkRef[] {
  if (!key) return []
  return (JSON.parse(key) as [string, string, string][]).map(([id, at, spawnedAt]) => ({ id, spawnedAt, forkedFrom: { at, cutAt: "" } }))
}

/**
 * The transcript as a thread surface draws it: a fork's copied messages folded into one "from" line, and
 * an original's "into" line after each turn forks were cut at. `forks` are the threads forked from this one.
 */
export function withForkDividers(messages: ChatMessage[], thread: ThreadView | undefined, forks: readonly ForkRef[]): ChatMessage[] {
  if (!thread) return messages
  let out = messages
  const from = thread.forkedFrom
  if (from) {
    const cut = Date.parse(from.cutAt)
    const kept = out.filter((m) => !(m.at && Date.parse(m.at) <= cut))
    // Only where the page reaches the copy: a long fork's latest page starts after it, and an earlier
    // page brings the copy, and this line with it, when the reader scrolls back.
    if (kept.length < out.length) out = [divider("from", from.slug ?? "", from.cutAt), ...kept]
  }
  if (forks.length) {
    const byRest = new Map<string, ForkRef[]>()
    for (const f of forks) byRest.set(f.forkedFrom!.at, [...(byRest.get(f.forkedFrom!.at) ?? []), f])
    out = out.flatMap((m) => {
      const into = m.sourceId ? byRest.get(m.sourceId) : undefined
      if (!into) return [m]
      const oldestFirst = into.sort((a, b) => (a.spawnedAt ?? "").localeCompare(b.spawnedAt ?? "")).map((f) => f.id)
      return [m, divider("into", oldestFirst.join(","), m.at)]
    })
  }
  return out
}
