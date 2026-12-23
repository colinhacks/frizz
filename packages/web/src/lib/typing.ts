// Says that someone is writing to a thread, so a sleeping one is awake by the time they send (the server's
// thread-typing.ts). Called from every place a message to a thread is written: the prompt box
// (ThreadComposerBox), the answers on its question cards (RegisteredQuestionCards) and the comments on its
// transcript (TranscriptComments), on every surface and the phone alike.
import { THREAD_TYPING_EVERY_MS } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { threadSnapshotBySlug } from "../store.ts"

const said = new Map<string, number>()

/** Call it on every edit: it says so at the first, then once every THREAD_TYPING_EVERY_MS while they go on. */
export function noteTyping(slug: string | null | undefined): void {
  const sessionId = threadSnapshotBySlug(slug)?.sessionId
  if (!slug || !sessionId) return
  const now = Date.now()
  const last = said.get(sessionId)
  if (last !== undefined && now - last < THREAD_TYPING_EVERY_MS) return
  said.set(sessionId, now)
  // A call that fails changes nothing they can see: the message starts the agent itself.
  rpc.threadTyping({ slug, sessionId }).catch(() => {})
}
