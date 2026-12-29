import type { QueryClient } from "@tanstack/react-query"
import type { BoardDelta, JsonPatchOp, SocketClientMsg, SocketServerMsg, ThreadView, TranscriptMessage, TranscriptPage } from "@frizz/shared"
import { applyJsonPatch, applyWindowSplice, SOCKET_HELD_CLAIM_MESSAGES, transcriptMessageDigest } from "@frizz/shared"
import { recentTranscript } from "../lib/recentTranscript.ts"
import { sameContent } from "../lib/transcript-sync.ts"

// THE CLIENT HALF OF THE SOCKET'S PATCHES (server: app-socket.ts, shared: wire-patch.ts).
//
// A socket opened with `?patch=1` is sent each change as the difference from what it already holds: a
// transcript as a `transcript-tail` frame, a board delta with `patches`. Both are rebuilt here into the
// whole values every other part of the app already handles, so nothing past the socket knows a patch
// was ever sent: a tail becomes a `transcript` frame, a patched delta becomes upserts.
//
// Measured on the maintainer's real boards (2026-11-09, the Console, three busy scripted workers and one
// thread open): 69 MB of transcript JSON in two minutes, every frame the whole 300-message window for a
// change of one or two messages at its tail, and board deltas of ~2 KB per thread for four changed
// fields. See the server's header for the numbers after.

/** The query a socket that takes patches opens with. A server from before patches ignores it. */
export const WS_PATCH_QUERY = "?patch=1"

type TranscriptTail = Extract<SocketServerMsg, { t: "transcript-tail" }>

// Each message's digest, by the object: the query cache keeps an unchanged message's object from one
// frame to the next (preserveMessageIdentity), so a window is serialized and hashed once, not on every
// subscription that names it.
const digests = new WeakMap<TranscriptMessage, string>()
function digestOf(message: TranscriptMessage): string {
  let digest = digests.get(message)
  if (digest === undefined) digests.set(message, (digest = transcriptMessageDigest(JSON.stringify(message))))
  return digest
}

/** What a server said it takes in its hello. One from before a field would close the socket on it. */
export interface ServerTakes {
  held: boolean
  recent: boolean
}

export function serverTakes(hello: Extract<SocketServerMsg, { t: "hello" }>): ServerTakes {
  return { held: hello.transcriptHeld === true, recent: hello.transcriptRecent === true }
}

/**
 * The last whole window each subscribed slug received on ONE socket — what its next tail is spliced
 * onto. Keyed by the slug as the socket names it. Forget a slug on unsubscribe and everything when the
 * socket goes: a new socket starts each subscription afresh, from the window the client names (`claim`)
 * or, when it names none, from a whole window.
 */
export class TranscriptTails {
  private readonly held = new Map<string, TranscriptMessage[]>()

  whole(slug: string, messages: TranscriptMessage[]): void {
    this.held.set(slug, messages)
  }

  /**
   * What a `sub` names as held: the digests of the window the query cache holds for the thread (from an
   * HTTP read, or what an earlier socket left there), and that window is what the server's answer — a
   * tail against it — is spliced onto. Undefined when the cache holds nothing to name, and the server
   * then sends the window whole. An optimistic bubble is left out: it is the page's own row, which the
   * server never sent, so naming it would only end the kept run. Everything else is named as the server
   * sent it, the window's prepended instructions and its pinned background cards included.
   */
  claim(slug: string, cached: readonly TranscriptMessage[] | undefined): string[] | undefined {
    if (!cached?.length) return undefined
    const window = cached
      .filter((message) => !(message as { queued?: boolean }).queued)
      .slice(-SOCKET_HELD_CLAIM_MESSAGES)
    if (!window.length) return undefined
    this.held.set(slug, window)
    return window.map(digestOf)
  }

  /**
   * A thread's `sub`. It names the window the cache already holds when the server takes that — an HTTP read as
   * the thread opened, or what the last socket left before the page slept — so the server answers with only the
   * tail it lacks (app-socket.ts `claimedTranscripts`), and on a phone it asks for the recent window
   * (lib/recentTranscript.ts). `held: false` asks for the window from nothing held. `key` is the thread's in the
   * query cache, which on the Console names its project too.
   */
  sub(slug: string, qc: QueryClient | null, key: string, takes: ServerTakes): SocketClientMsg {
    const cached = qc?.getQueryData<Partial<TranscriptPage>>(["transcript", key])
    const held = takes.held ? this.claim(slug, cached?.messages) : undefined
    const recent = takes.recent ? recentTranscript(key, cached) : undefined
    return { t: "sub", topic: "transcript", slug, ...(held ? { held } : {}), ...(recent === undefined ? {} : { recent }) }
  }

  /** The whole window a tail stands for, or null when it was not made against the window held. */
  tail(msg: TranscriptTail): TranscriptMessage[] | null {
    const base = this.held.get(msg.slug)
    if (!base || base.length !== msg.from || msg.drop < 0 || msg.keep < 0 || msg.drop + msg.keep > base.length) {
      this.held.delete(msg.slug)
      return null
    }
    const messages = applyWindowSplice(base, msg, msg.messages)
    this.held.set(msg.slug, messages)
    return messages
  }

  /**
   * Hold the CACHE's object for every message that says the same thing, once a frame has been written to
   * it (`cachedMessages`). The query cache keeps the previous object of each unchanged message
   * (lib/transcript-sync.ts preserveMessageIdentity), so a window held as received was a second copy of
   * the transcript the cache already held: 1.5–3 MB per live thread on the real boards (2026-11-09). The
   * window keeps its positions and length, which are all a splice reads; only which object fills a slot
   * changes, and only to one with the same content.
   */
  adopt(slug: string, cached: readonly TranscriptMessage[] | undefined): void {
    const held = this.held.get(slug)
    if (!held || !cached?.length) return
    const bySource = new Map<string, TranscriptMessage>()
    for (const message of cached) if (message.sourceId) bySource.set(message.sourceId, message)
    let out: TranscriptMessage[] | null = null
    for (let i = 0; i < held.length; i++) {
      const message = held[i]!
      const same = message.sourceId ? bySource.get(message.sourceId) : undefined
      if (!same || same === message || !sameContent(same, message)) continue
      ;(out ??= held.slice())[i] = same
    }
    if (out) this.held.set(slug, out)
  }

  forget(slug: string): void {
    this.held.delete(slug)
  }

  clear(): void {
    this.held.clear()
  }

  get size(): number {
    return this.held.size
  }
}

/** The messages the query cache holds for a transcript, as `TranscriptTails.adopt` takes them. */
export function cachedMessages(qc: QueryClient | null, key: string): readonly TranscriptMessage[] | undefined {
  return (qc?.getQueryData(["transcript", key]) as { messages?: TranscriptMessage[] } | undefined)?.messages
}

/**
 * A board delta with its `patches` turned back into upserts, each applied to the view of that thread
 * the caller holds (`viewOf`). Null when one cannot be: no such thread held, or a path that does not
 * lead through it — the delta was not made against this board, and the caller must read it again.
 * A delta without patches comes back as it is.
 */
export function expandBoardDelta(event: BoardDelta, viewOf: (id: string) => ThreadView | undefined): BoardDelta | null {
  if (!event.patches?.length) return event
  const upserts = event.upserts.slice()
  for (const patch of event.patches) {
    const base = viewOf(patch.id)
    if (!base) return null
    try {
      upserts.push(applyJsonPatch(base, patch.ops as JsonPatchOp[]))
    } catch {
      return null
    }
  }
  const { patches: _patches, ...rest } = event
  return { ...rest, upserts }
}
