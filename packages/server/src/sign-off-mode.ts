// WHICH THREADS KEEP A `SIGNOFF.md` (plans/sign-off-file.md). The operator's "One living sign-off" experiment is
// read once, when a thread starts, and stamped on its row (SessionRow.sign_off_file). From then on the row is the
// answer everywhere: the contract a resume sends, the reminders the scheduler leaves out, how the chat is drawn. A
// thread that changed its way of signing off halfway would leave its human two places to look and its worker two
// sets of rules, so turning the experiment on or off reaches only threads that start after it.
//
// THE ROW COMES AFTER THE LAUNCH, and three backends ask for the contract during it. So a launch says here which
// kind of thread it is starting, for as long as it takes.
import type { Storage } from "./storage.ts"

const starting = new Map<string, boolean>()

/** Hold the stamp of a thread being launched, by session id, until its row carries it. Returns the release. */
export function startingWithSignOffFile(sessionId: string, keeps: boolean): () => void {
  starting.set(sessionId, keeps)
  return () => void starting.delete(sessionId)
}

export const keepsSignOffFile = (row: { sign_off_file?: number | null } | null | undefined): boolean => row?.sign_off_file === 1

/** Does Frizz stop this thread's turn at `frizzctl signoff`? Claude Code lets a hook do it (backend/claude-worker-hooks.ts).
 *  Every other harness answers the command's result with one more message, so there that message is the thread's reply to
 *  the human, and the command says nothing for it (workerPromptSignOff.ts). */
export const turnEndsAtSignOff = (backend: string | null | undefined): boolean => (backend ?? "claude") === "claude"

/** For a caller that has only the thread's names, as a bridge asking for its contract does. */
export function threadKeepsSignOffFile(storage: Pick<Storage, "getSession">, slug: string, sessionId: string): boolean {
  const row = storage.getSession(slug)
  return row?.session_id === sessionId ? keepsSignOffFile(row) : starting.get(sessionId) ?? false
}
