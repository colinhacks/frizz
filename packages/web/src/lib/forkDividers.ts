// FORKS IN A TRANSCRIPT (2026-12-04). A forked thread's session starts as a copy of another thread's
// conversation (router.ts forkThread), so its transcript opens with messages it never wrote. Two things
// make that legible, both drawn as transcript dividers (components/ForkDivider.tsx):
//
//   • in the FORK, the copied messages fold into one line, "Forked from «original»", that opens the
//     original. The copy is the original's history, which the original still shows in full, with its
//     questions and sign-offs live; here they would be cards that are not this thread's to answer.
//   • in the ORIGINAL, a line "Forked into «fork»" under the turn each fork was cut after.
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

export interface ForkDividerTarget {
  direction: "from" | "into"
  /** The other thread. Empty on a "from" line whose original no longer exists. */
  slug: string
}

/** The divider a synthetic message stands for, or undefined for an ordinary message. */
export function forkDividerOf(m: Pick<ChatMessage, "sourceId">): ForkDividerTarget | undefined {
  if (!m.sourceId?.startsWith(FORK_DIVIDER_PREFIX)) return undefined
  const [direction, ...slug] = m.sourceId.slice(FORK_DIVIDER_PREFIX.length).split(":")
  if (direction !== "from" && direction !== "into") return undefined
  return { direction, slug: slug.join(":") }
}

function divider(direction: "from" | "into", slug: string, at: string | undefined): ChatMessage {
  return { sourceId: `${FORK_DIVIDER_PREFIX}${direction}:${slug}`, role: "assistant", kind: "event", text: "", tools: [], parts: [], ...(at ? { at } : {}) }
}

/**
 * The transcript as a thread surface draws it: a fork's copied messages folded into one "from" line, and
 * an original's "into" line after each turn a fork was cut at. `threads` is the board's, for the forks.
 */
export function withForkDividers(messages: ChatMessage[], thread: ThreadView | undefined, threads: readonly ThreadView[]): ChatMessage[] {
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
  const forks = threads.filter((t) => t.forkedFrom?.slug === thread.id)
  if (forks.length) {
    const byRest = new Map<string, string[]>()
    for (const f of forks) byRest.set(f.forkedFrom!.at, [...(byRest.get(f.forkedFrom!.at) ?? []), f.id])
    out = out.flatMap((m) => {
      const into = m.sourceId ? byRest.get(m.sourceId) : undefined
      return into ? [m, ...into.map((slug) => divider("into", slug, m.at))] : [m]
    })
  }
  return out
}
