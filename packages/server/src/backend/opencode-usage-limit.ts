import type { LimitWindow, ProviderError } from "@frizz/shared"
import type { LimitFault } from "./types.ts"

// OPENCODE GO'S USAGE LIMIT, read off the error a turn fails with (2026-12-06).
//
// OpenCode reports no quota Frizz can poll (opencode-usage.ts), so the error is the whole signal. Its
// subscription, OpenCode Go, meters a 5-hour and a weekly window, and a turn that runs into either fails
// with a `provider.quota` error whose text names the window and a RELATIVE reset. Verbatim from this
// machine's own OpenCode database:
//
//   OpenCode Go usage limit reached (5-hour, resets in 1h 6m). To keep going now, turn on Extra Usage at …
//   OpenCode Go usage limit reached (weekly, resets in 1d 5h). To keep going now, turn on Extra Usage at …
//
// `provider.quota` also carries "Insufficient balance. This request is pay-as-you-go …" for a model billed
// to credits, which no clock brings back, so a fault needs the reset as well as the code. Without one the
// error stays an ordinary provider error card.
//
// The reset is relative to the moment the error was written, so it is anchored on the error's `at`, never
// on now. The text shows two units at most and drops the rest, so "1d 5h" can be up to an hour short of the
// real reset. One more of the smallest unit it shows is added, so the resume lands after the wall comes
// down rather than in front of it: a resume that bounces costs a turn and a second error in the transcript.

const UNIT_MS: Record<string, number> = {
  d: 24 * 60 * 60_000,
  h: 60 * 60_000,
  m: 60_000,
  s: 1_000,
}

const LIMIT_RE = /\busage limit reached\s*\(([^)]*?)\bresets in\s+([^)]+)\)/i
const PART_RE = /(\d+)\s*(d|h|m|s)\b/gi

function windowOf(label: string): LimitWindow {
  if (/\bweek/i.test(label)) return "weekly"
  if (/\b5[- ]?hour\b/i.test(label)) return "session"
  return "unknown"
}

/** The milliseconds until reset that "1d 5h" names, rounded UP to the next whole smallest unit shown. */
export function opencodeResetInMs(text: string): number | undefined {
  let total = 0
  let smallest: number | undefined
  for (const m of text.matchAll(PART_RE)) {
    const unit = UNIT_MS[m[2]!.toLowerCase()]!
    total += parseInt(m[1]!, 10) * unit
    smallest = smallest === undefined ? unit : Math.min(smallest, unit)
  }
  return smallest === undefined ? undefined : total + smallest
}

export function opencodeLimitFault(error: ProviderError, at: string | undefined): LimitFault | undefined {
  if (error.retrying || !at) return undefined
  const atMs = Date.parse(at)
  if (!Number.isFinite(atMs)) return undefined
  if (error.code !== "provider.quota") return undefined
  const m = LIMIT_RE.exec(error.message)
  if (!m) return undefined
  const inMs = opencodeResetInMs(m[2]!)
  if (inMs === undefined) return undefined
  return { window: windowOf(m[1]!), at, resetAt: new Date(atMs + inMs).toISOString() }
}
