import type { RecentTranscript, TranscriptPage } from "@frizz/shared"
import { isMobileViewport } from "./mobile.ts"
import { leftAboveSteer } from "./transcriptScrollMemory.ts"

/**
 * The `recent` a page asks for a thread's messages with, over HTTP and over the socket: a phone opens on the
 * newest ones and reads back page by page, where a long thread's whole window is hundreds of KB that all had
 * to land before any of it was drawn. `held` is what the query cache has for the thread. A desktop asks for
 * the whole window: it is usually on the board's own machine, and it draws far more of the window at once.
 *
 * `slug` on a thread's first read: a reader who left it further back than the recent window reaches comes back to
 * that place, so that read is the whole window.
 */
export function recentTranscript(held: Partial<TranscriptPage> | undefined, slug?: string): RecentTranscript | undefined {
  if (!isMobileViewport()) return undefined
  if (!held?.transcriptKey) return slug !== undefined && leftAboveSteer(slug) ? undefined : true
  return held.beforeCursor ?? undefined
}
