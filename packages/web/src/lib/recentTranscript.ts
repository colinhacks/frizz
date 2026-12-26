import type { RecentTranscript, TranscriptPage } from "@frizz/shared"
import { isMobileViewport } from "./mobile.ts"

/**
 * The `recent` a page asks for a thread's messages with, over HTTP and over the socket: a phone opens on the
 * newest ones and reads back page by page, where a long thread's whole window is hundreds of KB that all had
 * to land before any of it was drawn. `held` is what the query cache has for the thread. A desktop asks for
 * the whole window: it is usually on the board's own machine, and it draws far more of the window at once.
 */
export function recentTranscript(held: Partial<TranscriptPage> | undefined): RecentTranscript | undefined {
  if (!isMobileViewport()) return undefined
  if (!held?.transcriptKey) return true
  return held.beforeCursor ?? undefined
}
