export function activityTimestamp(lastActivityAt: string | undefined, spawnedAt?: string): string | undefined {
  for (const at of [lastActivityAt, spawnedAt]) {
    if (at && Number.isFinite(Date.parse(at))) return at
  }
  return undefined
}

export function formatLastActive(at: string | undefined, nowMs = Date.now()): string | null {
  const age = relativeAge(at, nowMs)
  return age && `Last active ${age}`
}

/** `just now` / `3d ago` — the phrase without a label, so a caller can supply its own. */
export function relativeAge(at: string | undefined, nowMs = Date.now()): string | null {
  const span = ageSpan(at, nowMs)
  return span === null || span === JUST_NOW ? span : `${span} ago`
}

const JUST_NOW = "just now"

/**
 * THE AGE LADDER, in the house duration grammar (`lib/durationLabels.ts`): `12s` · `40m` · `3h` ·
 * `3d` · `1w` · `4mo` · `2y`. Shared by every reading below so the rail's rest column and a hairline's
 * tail cannot spell the same span two ways.
 *
 * It climbs past weeks where the duration formatters stop, because an AGE has no upper bound — a
 * project's `lastOpenedAt` is routinely months old — while a duration times a stretch of live work.
 */
function ageLadder(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  const weeks = Math.floor(days / 7)
  if (weeks < 5) return `${weeks}w`
  const months = Math.floor(days / 30)
  if (months < 12) return `${months}mo`
  // `Math.max(1, …)` because the month bucket ends at 360 days, five short of a year: a bare floor
  // reported those five days as `0y`.
  return `${Math.max(1, Math.floor(days / 365))}y`
}

/** Where `ageLadder` stops counting months and starts counting years. A reading that needs to bail out
 *  to an absolute date rather than say `1y` (the GitHub cards' `coarseAgo`) switches here. */
export const AGE_LADDER_YEARS_FROM_DAYS = 360

/**
 * The bare SPAN — `just now` / `12m` / `3d` — with no "ago" on the end.
 *
 * The rail's rest-time column is a COLUMN: every row in it carries one, right-justified, so the
 * position already says "ago" and repeating the word on every row spends the rail's scarcest axis
 * (its width) on three characters that add nothing. Everywhere a reading stands ALONE in prose, use
 * relativeAge above — which is this function plus that word, so the two vocabularies cannot drift.
 *
 * It spelled its units out (`12 minutes`, `3 hours`) until 2026-08-31, when the maintainer collapsed
 * every duration reading in the app onto one grammar: `"40 minutes" -> "40m"`.
 */
export function ageSpan(at: string | undefined, nowMs = Date.now()): string | null {
  const activityMs = at ? Date.parse(at) : NaN
  if (!Number.isFinite(activityMs) || !Number.isFinite(nowMs)) return null
  const seconds = Math.max(0, Math.floor((nowMs - activityMs) / 1_000))
  return seconds === 0 ? JUST_NOW : ageLadder(seconds)
}

/**
 * The same ladder pointed FORWARD — `3h` until an instant, for a reading like the phone's Snoozed
 * column (`wakes 3h`). Null for an invalid instant, and for one already reached: a wake that has
 * passed is the scheduler's to deliver, and `wakes 0s` would promise a moment that is already gone.
 */
export function spanUntil(at: string | undefined, nowMs = Date.now()): string | null {
  const targetMs = at ? Date.parse(at) : NaN
  if (!Number.isFinite(targetMs) || !Number.isFinite(nowMs)) return null
  const seconds = Math.floor((targetMs - nowMs) / 1_000)
  return seconds <= 0 ? null : ageLadder(seconds)
}

/**
 * The COMPACT age a hairline's tail carries: `just now` / `21m ago` / `3d ago`. It sits at the end of
 * a dense one-line petite-caps label, not on its own line, and at queue-rail width it is the one field
 * that must survive the label's truncation. Moved here from githubWakeCard.ts on 2026-08-29, when every
 * divider grew one (it was the GitHub review line's alone for a month) and the compact grammar stopped
 * being about GitHub.
 *
 * It differs from relativeAge in exactly one place — the sub-minute reading, which is "just now" here
 * and `12s ago` there. The rail's column is watched while a thread rests and the seconds are the point;
 * a hairline is scanned once, where they are noise.
 */
export function compactAge(at: string | undefined, nowMs = Date.now()): string | null {
  const ms = at ? Date.parse(at) : NaN
  if (!Number.isFinite(ms) || !Number.isFinite(nowMs)) return null
  const seconds = Math.max(0, Math.floor((nowMs - ms) / 1_000))
  return seconds < 60 ? JUST_NOW : `${ageLadder(seconds)} ago`
}

/** A timer can fall on today's month and day next year. Keep that date unambiguous on the phone and in its drawer. */
export function shortCalendarDate(at: Date, now: Date): string {
  return at.toLocaleDateString([], { month: "short", day: "numeric", year: at.getFullYear() === now.getFullYear() ? undefined : "numeric" })
}

/** Midnights between now and an instant, in local time: 1 is tomorrow, whatever the hour of either. */
export function calendarDaysUntil(ms: number, nowMs: number): number {
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  return Math.round((startOf(new Date(ms)) - startOf(new Date(nowMs))) / 86_400_000)
}

/**
 * An instant as a local WALL CLOCK: the bare time today ("5:50 PM"), the short weekday with it inside
 * the coming week ("Mon 8:00 AM"), and the date beyond that ("Dec 8 8:00 AM"), where a weekday alone
 * would name this week's day or next week's alike. Not a duration, so it is outside the house duration
 * grammar: the locale spells the time, and a 24-hour locale reads "Mon 08:00".
 */
export function wallClock(ms: number, nowMs = Date.now()): string {
  const when = new Date(ms)
  const now = new Date(nowMs)
  const time = when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  const days = calendarDaysUntil(ms, nowMs)
  if (days === 0) return time
  if (days > 0 && days < 7) return `${when.toLocaleDateString([], { weekday: "short" })} ${time}`
  return `${shortCalendarDate(when, now)} ${time}`
}

/** A limit's reset as a wall clock, so a limit that resets tomorrow afternoon cannot read as if it comes
 *  back this hour. Read through lib/stopReason by the drawer's LimitPauseCard, the rail's limit mark and
 *  the phone row, so all three name one instant alike. */
export function limitResumeClock(unixSeconds: number): string {
  return wallClock(unixSeconds * 1000)
}

const DAY_MS = 86_400_000

/**
 * When a parked thread wakes, as the phone's Snoozed rows read it on their second line: `wakes in 40m` or
 * `wakes in 15h` inside a day (the age ladder pointed forward, spanUntil), and `wakes Mon 8:00 AM` past one,
 * because "wakes in 3d" leaves the reader to work out which morning (colinhacks/frizz#91). Lowercase: the
 * row capitalizes it where it leads the line, and keeps it as is after another wait ("Waiting on a timer ·
 * wakes in 3h"). It was the right-hand column's `wakes 40m` until 2026-12-02, which cut the title to about
 * 20 characters. Null for an invalid instant or one already reached, as spanUntil.
 */
export function wakeReading(at: string | undefined, nowMs = Date.now()): string | null {
  const span = spanUntil(at, nowMs)
  if (span === null) return null
  const ms = Date.parse(at!)
  return ms - nowMs < DAY_MS ? `wakes in ${span}` : `wakes ${wallClock(ms, nowMs)}`
}
