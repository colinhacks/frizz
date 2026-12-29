import type { BoardSnapshot, RecentTranscript, TranscriptPage } from "@frizz/shared"
import { store, threadBySlug } from "../store.ts"
import { isMobileViewport } from "./mobile.ts"
import { rememberedTranscriptMessage } from "./transcriptScrollMemory.ts"

/**
 * The `recent` a page asks for a thread's messages with, over HTTP and over the socket: a phone opens on the
 * newest ones and reads back page by page, where a long thread's whole window is hundreds of KB that all had
 * to land before any of it was drawn. `held` is what the query cache has for the thread; with nothing there,
 * the answer reaches back to where the reader left it. A desktop asks for the whole window: it is usually on
 * the board's own machine, and it draws far more of the window at once.
 */
export function recentTranscript(slug: string, held: Partial<TranscriptPage> | undefined): RecentTranscript | undefined {
  if (!isMobileViewport()) return undefined
  if (held?.transcriptKey) return held.beforeCursor ?? undefined
  const through = rememberedTranscriptMessage(slug, threadBySlug(store.board as BoardSnapshot | null, slug))
  return through === undefined ? true : { through }
}
