import { test } from "node:test"
import assert from "node:assert/strict"
import { activityTimestamp, ageSpan, compactAge, formatLastActive, spanUntil, wakeReading, wallClock } from "./activityTime.ts"

const now = Date.parse("2026-07-13T12:00:00.000Z")
const at = (offsetMs: number) => new Date(now - offsetMs).toISOString()

test("formatLastActive uses the house duration grammar with the required label", () => {
  assert.equal(formatLastActive(at(0), now), "Last active just now")
  assert.equal(formatLastActive(at(1_000), now), "Last active 1s ago")
  assert.equal(formatLastActive(at(32_000), now), "Last active 32s ago")
  assert.equal(formatLastActive(at(60_000), now), "Last active 1m ago")
  assert.equal(formatLastActive(at(3 * 60 * 60 * 1_000), now), "Last active 3h ago")
  assert.equal(formatLastActive(at(2 * 24 * 60 * 60 * 1_000), now), "Last active 2d ago")
})

test("formatLastActive hides absent and invalid timestamps", () => {
  assert.equal(formatLastActive(undefined, now), null)
  assert.equal(formatLastActive("not-a-date", now), null)
})

// The rail's rest-time column prints the SPAN alone — the column position carries the "ago" that a
// standalone prose reading has to spell. Same vocabulary either way: relativeAge is this plus the word.
//
// It spelled its units out ("12 minutes", "3 hours") until 2026-08-31, when the maintainer collapsed
// every duration reading in the app onto one grammar: `"40 minutes" -> "40m"`.
test("ageSpan is relativeAge without the ago, and keeps just now intact", () => {
  assert.equal(ageSpan(at(0), now), "just now")
  assert.equal(ageSpan(at(1_000), now), "1s")
  assert.equal(ageSpan(at(12 * 60_000), now), "12m")
  assert.equal(ageSpan(at(40 * 60_000), now), "40m", "the maintainer's own example")
  assert.equal(ageSpan(at(3 * 60 * 60 * 1_000), now), "3h")
  assert.equal(ageSpan(at(9 * 24 * 60 * 60 * 1_000), now), "1w")
  assert.equal(ageSpan(at(60 * 24 * 60 * 60 * 1_000), now), "2mo")
  assert.equal(ageSpan(undefined, now), null)
  assert.equal(ageSpan("not-a-date", now), null)
})

// The phone's Snoozed column reads FORWARD ("wakes 3h") on the same ladder, and says nothing once the
// instant has passed rather than "wakes 0s".
test("spanUntil is the age ladder pointed at a future instant", () => {
  const ahead = (offsetMs: number) => new Date(now + offsetMs).toISOString()
  assert.equal(spanUntil(ahead(45_000), now), "45s")
  assert.equal(spanUntil(ahead(40 * 60_000), now), "40m")
  assert.equal(spanUntil(ahead(3 * 60 * 60 * 1_000 + 59_000), now), "3h")
  assert.equal(spanUntil(ahead(26 * 60 * 60 * 1_000), now), "1d")
  assert.equal(spanUntil(ahead(0), now), null)
  assert.equal(spanUntil(at(60_000), now), null)
  assert.equal(spanUntil(undefined, now), null)
  assert.equal(spanUntil("not-a-date", now), null)
})

// A wall clock names a day only when it is not today, and a date once a weekday could mean this week or
// the next. Built on LOCAL dates, so the ladder holds in whatever zone the suite runs.
test("wallClock is the time today, a weekday inside the week, and a date past it", () => {
  const friday = new Date(2026, 10, 27, 13, 0).getTime()
  const local = (day: number, hour: number) => new Date(2026, 10, day, hour, 0).getTime()
  const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  const weekday = (ms: number) => new Date(ms).toLocaleDateString([], { weekday: "short" })
  assert.equal(wallClock(local(27, 18), friday), time(local(27, 18)))
  assert.equal(wallClock(local(30, 8), friday), `${weekday(local(30, 8))} ${time(local(30, 8))}`)
  assert.equal(wallClock(local(28, 9), friday), `${weekday(local(28, 9))} ${time(local(28, 9))}`)
  // Seven days on is the same weekday as today, so it takes the date.
  const nextFriday = new Date(2026, 11, 4, 8, 0).getTime()
  assert.equal(wallClock(nextFriday, friday), `${new Date(nextFriday).toLocaleDateString([], { month: "short", day: "numeric" })} ${time(nextFriday)}`)
  const nextYear = new Date(2027, 10, 27, 13, 0)
  assert.equal(wallClock(nextYear.getTime(), friday), `${nextYear.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })} ${time(nextYear.getTime())}`)
})

// colinhacks/frizz#91: inside a day a wake is a span on the house grammar; past one it is the day and the
// time, which "wakes 3d" made the reader work out.
test("wakeReading is a span inside a day and a wall clock past one", () => {
  const ahead = (offsetMs: number) => new Date(now + offsetMs).toISOString()
  assert.equal(wakeReading(ahead(40 * 60_000), now), "wakes in 40m")
  assert.equal(wakeReading(ahead(23 * 60 * 60 * 1_000), now), "wakes in 23h")
  const later = now + 3 * 86_400_000
  assert.equal(wakeReading(new Date(later).toISOString(), now), `wakes ${wallClock(later, now)}`)
  assert.doesNotMatch(wakeReading(new Date(later).toISOString(), now)!, /\dd\b/, "no day count past a day")
  assert.equal(wakeReading(at(60_000), now), null)
  assert.equal(wakeReading(undefined, now), null)
})

test("activityTimestamp prefers tailer activity and falls back to a valid launch timestamp", () => {
  const activity = "2026-07-13T11:00:00.000Z"
  const spawned = "2026-07-13T10:00:00.000Z"
  assert.equal(activityTimestamp(activity, spawned), activity)
  assert.equal(activityTimestamp(undefined, spawned), spawned)
  assert.equal(activityTimestamp("not-a-date", spawned), spawned)
  assert.equal(activityTimestamp("not-a-date", "also-not-a-date"), undefined)
})

test("compactAge is a compact age, and refuses to invent one", () => {
  const then = Date.parse("2026-07-29T16:00:00Z")
  const ago = (ms: number) => compactAge(new Date(then - ms).toISOString(), then)
  assert.equal(ago(0), "just now")
  assert.equal(ago(59_000), "just now")
  assert.equal(ago(60_000), "1m ago")
  assert.equal(ago(59 * 60_000), "59m ago")
  assert.equal(ago(60 * 60_000), "1h ago")
  assert.equal(ago(23 * 3_600_000), "23h ago")
  assert.equal(ago(3 * 86_400_000), "3d ago")
  assert.equal(ago(14 * 86_400_000), "2w ago")
  assert.equal(ago(60 * 86_400_000), "2mo ago")
  assert.equal(ago(400 * 86_400_000), "1y ago")
  // The month bucket ends five days short of a year; a bare floor used to report those days as "0y".
  assert.equal(ago(362 * 86_400_000), "1y ago")
  // A future timestamp (clock skew between GitHub and this machine) reads as "just now", never as a
  // negative age.
  assert.equal(compactAge(new Date(then + 60_000).toISOString(), then), "just now")
  assert.equal(compactAge(undefined, then), null)
  assert.equal(compactAge("not a date", then), null)
})

