// Compact a long thread before waking it cold.
//
// A prompt-cache entry lives an hour. A thread that has rested longer sends its whole conversation again
// on its next request, and Claude Code writes it back to the 1-hour cache at twice the input price: a
// 400K-token thread pays $3.20 on Opus 5.5 before it has done anything, forty times what the same turn
// costs warm. Measured over 21 days on the maintainer's machine (2026-12-16), those rewrites were 25% of
// all Claude spend, and wakes Frizz sent were 71% of them. 45% of cold wakes made six requests or fewer
// before resting again.
//
// A `/compact` sent first is cheaper at once, not only later. Its summary request goes out with no cache
// breakpoint on the conversation once Claude Code knows the cache has expired, so the context bills as
// plain input, at HALF the 1-hour write price (checked on the live API with 2.1.350: 60,124 input tokens,
// none written to cache). The wake then starts on the summary, and every later request reads less. Replayed
// over the same 21 days, compacting at 300K and up took 13% off top-level spend.
//
// Claude Code has an idle compaction of its own, on by default, and it does nothing here: it never fires in
// an SDK session (no compaction in 30 days of transcripts ran while a worker rested, and a worker left
// past its cache's life against a mock API sent nothing).
//
// WHOSE MESSAGE IT IS DECIDES. A wake Frizz sends (a timer, a watch, a monitor, a limit resume, another
// thread's message) compacts first. A person's own message or answer never does: they are back in the
// conversation, they are waiting on the reply, and they remember what was said.
import type { Settings } from "@frizz/shared"
import type { SessionTelemetry } from "./tailer.ts"

/** Below this a compaction saves too little to lose detail over: the context after one is itself around
 *  140K, once the system prompt, the tools and the kept tail are counted. */
export const COLD_WAKE_COMPACT_MIN_TOKENS = 300_000
const CACHE_LIFE_MS = { "5m": 5 * 60_000, "1h": 60 * 60_000 } as const

export interface ColdWake {
  telemetry: Pick<SessionTelemetry, "turn" | "permPrompt" | "pendingQuestion" | "pendingAsk" | "contextTokens" | "lastAssistantAt"> | undefined
  settings: Pick<Settings, "promptCacheTtl">
  /** When the bridge last took an input for this session (`lastInputAt`). */
  lastInputAt: number | undefined
  /** The wake moves the thread to another account or model, and a cache belongs to one of each. */
  cacheLeftBehind?: boolean
  nowMs: number
  env?: NodeJS.ProcessEnv
}

/** Should this wake be preceded by a `/compact`? Every unknown answers no: a wake sent as it always was
 *  costs money, and a compaction nobody needed costs the thread its detail. */
export function compactBeforeWake({ telemetry, settings, lastInputAt, cacheLeftBehind, nowMs, env = process.env }: ColdWake): boolean {
  if (env.FRIZZ_COLD_WAKE_COMPACT_OFF === "1") return false
  if (!telemetry || telemetry.turn !== "idle" || telemetry.permPrompt || telemetry.pendingQuestion || telemetry.pendingAsk) return false
  if ((telemetry.contextTokens ?? 0) < COLD_WAKE_COMPACT_MIN_TOKENS) return false
  const restedAt = Date.parse(telemetry.lastAssistantAt ?? "")
  if (!Number.isFinite(restedAt)) return false
  // Something has been handed to the worker since it rested: the transcript does not show it yet, and a
  // `/compact` queued behind a turn can be read in the middle of it, where it is no longer a command.
  if (lastInputAt !== undefined && lastInputAt > restedAt) return false
  return cacheLeftBehind === true || nowMs - restedAt > CACHE_LIFE_MS[settings.promptCacheTtl === "5m" ? "5m" : "1h"]
}
