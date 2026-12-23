// Wake a sleeping thread when someone starts writing to it (maintainer 2026-12-22).
//
// A resting thread's process goes after five minutes (thread-hibernation.ts), and the message that brings it
// back used to wait for that: 1.4 to 3.4s at an ordinary load on the maintainer's machine, 5 to 11s at its
// busiest. Nobody sends a message without writing it first, and writing takes longer than either. So the
// first keystroke starts the process, and the message finds it running or joins the same start.
//
// WHAT IT STARTS IS WHAT THE MESSAGE WOULD HAVE STARTED: the same options (dispatch.ts claudeResumeOptions,
// antigravityProfileOf) through the same single-flight start in the bridge. It says nothing to the agent, so
// it costs no tokens, opens no turn and moves nothing on the board. A draft nobody sends costs the process
// for the same five minutes, and each note keeps a thread awake that long, so one being written to for
// longer does not fall asleep under its writer.
//
// ONLY A THREAD FRIZZ PUT TO SLEEP. Each refusal below is a thread whose next message does more than start a
// process: it reopens a finished thread, reports a crash, or takes a new process over a usage limit.
import type { HibernationDeps, HibernatingBackend } from "./thread-hibernation.ts"
import { hibernatingBackendOf } from "./thread-hibernation.ts"
import type { SessionRow } from "./storage.ts"
import type { SessionTelemetry } from "./tailer.ts"

/** Why a keystroke starts nothing here. */
export type TypingHold =
  | "backend-cannot-hibernate" // nothing of this thread's was put down
  | "archived" // a message reopens it, and until then the sweep would never put it back to sleep
  | "stopped" // as archived
  | "permission-change"
  | "no-telemetry"
  | "turn-in-flight" // a turn its process died under: the message that resumes it reports that
  | "usage-limit" // the message may ask for a fresh process, which would end the one started here

export function typingHold(row: SessionRow, telemetry: SessionTelemetry | undefined): TypingHold | undefined {
  if (!hibernatingBackendOf(row)) return "backend-cannot-hibernate"
  if (row.state === "archived" || row.archived === 1) return "archived"
  if (row.exited === 1) return "stopped"
  if (row.permission_pending != null) return "permission-change"
  if (!telemetry || telemetry.noTranscript) return "no-telemetry"
  if (telemetry.turn !== "idle") return "turn-in-flight"
  if (telemetry.limitFault) return "usage-limit"
  return undefined
}

export interface ThreadTyping {
  /** Someone is writing to this thread. Resolves with whether that started its process, once it has. */
  note(slug: string, sessionId: string): Promise<boolean>
  /** When a session was last written to (HibernationDeps.typedAt). */
  typedAt(sessionId: string): number | undefined
}

export function createThreadTyping(deps: {
  backends: HibernationDeps["backends"]
  row: (slug: string) => SessionRow | undefined
  telemetry: (slug: string) => SessionTelemetry | undefined
  now?: () => number
  log?: (msg: string) => void
}): ThreadTyping {
  const typed = new Map<string, number>()
  const now = deps.now ?? Date.now
  return {
    typedAt: (sessionId) => typed.get(sessionId),
    async note(slug, sessionId) {
      const row = deps.row(slug)
      // A page still showing a session this thread has since replaced.
      if (!row || row.session_id !== sessionId) return false
      typed.set(sessionId, now())
      if (typingHold(row, deps.telemetry(slug))) return false
      const port = deps.backends[hibernatingBackendOf(row) as HibernatingBackend]
      if (!port?.asleep(row)) return false
      const startedAt = now()
      try {
        await port.wake(row)
      } catch (error) {
        // Nobody is waiting on this. The message starts its own, and reports what stopped it.
        deps.log?.(`${slug}: could not start its agent while its next message is written: ${error instanceof Error ? error.message : String(error)}`)
        return false
      }
      // Marked done or replaced while it started: what ended the session found no process to end.
      const after = deps.row(slug)
      if (!after || after.session_id !== sessionId || after.state === "archived" || after.archived === 1) {
        port.retire({ threadSlug: slug, sessionId, reason: "hibernate" })
        return false
      }
      deps.log?.(`${slug}: started its agent as its next message is written (${now() - startedAt}ms)`)
      return true
    },
  }
}
