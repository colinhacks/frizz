import assert from "node:assert/strict"
import test from "node:test"
import { cronFromPreset, cronMinGapMs, describeCron, nextCronRun, parseCron, presetFromCron, scheduleCronProblem, type CronSpec } from "./schedule-cron.ts"

/** Run `fn` with the process in `tz`, as snooze.test.ts does: Node re-reads TZ when it is assigned. */
function inZone<T>(tz: string, fn: () => T): T {
  const previous = process.env.TZ
  process.env.TZ = tz
  try {
    return fn()
  } finally {
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
  }
}

function spec(expr: string): CronSpec {
  const parsed = parseCron(expr)
  if (!parsed.ok) throw new Error(parsed.error)
  return parsed.spec
}

const iso = (ms: number | undefined) => (ms === undefined ? undefined : new Date(ms).toISOString())

test("parseCron reads every field form, with names in either case and 7 as Sunday", () => {
  const s = spec("*/20 9-17/4 1,15 jan,JUL mon-FRI")
  assert.deepEqual(s.minute, [0, 20, 40])
  assert.deepEqual(s.hour, [9, 13, 17])
  assert.deepEqual(s.dayOfMonth, [1, 15])
  assert.deepEqual(s.month, [1, 7])
  assert.deepEqual(s.dayOfWeek, [1, 2, 3, 4, 5])
  assert.equal(s.dayOfMonthAny, false)
  assert.equal(s.dayOfWeekAny, false)
  assert.deepEqual(spec("0 0 * * 5-7").dayOfWeek, [0, 5, 6])
  assert.deepEqual(spec("0 0 * * 7").dayOfWeek, [0])
  assert.deepEqual(spec("50/5 0 * * *").minute, [50, 55])
  // A field starting with `*` is unrestricted for the either-day rule even with a step.
  assert.equal(spec("0 0 */2 * 1").dayOfMonthAny, true)
})

test("parseCron refuses with one sentence naming the field and the fix", () => {
  const error = (expr: string) => {
    const parsed = parseCron(expr)
    assert.equal(parsed.ok, false, expr)
    return (parsed as { error: string }).error
  }
  assert.equal(error("0 24 * * *"), "The hour field takes 0–23; got 24.")
  assert.equal(error("60 * * * *"), "The minute field takes 0–59; got 60.")
  assert.equal(error("0 0 0 * *"), "The day-of-month field takes 1–31; got 0.")
  assert.equal(error("0 9 * *"), "A schedule takes five fields (minute, hour, day of month, month, day of week); got 4.")
  assert.equal(error(""), "A schedule takes five fields (minute, hour, day of month, month, day of week); got none.")
  assert.match(error("*/0 * * * *"), /^The minute field's step must be a whole number of at least 1; got "0"\.$/)
  assert.match(error("0 17-9 * * *"), /^The hour field's range 17-9 runs backward/)
  assert.match(error("0 9 * * FUNDAY"), /^The day-of-week field takes numbers or names like SUN, MON, TUE; got "FUNDAY"\.$/)
  assert.match(error("MON 9 * * *"), /^The minute field takes numbers; got "MON"\.$/)
  assert.match(error("0 9 1,,2 * *"), /empty item/)
})

test("nextCronRun is the first matching minute STRICTLY after the instant", () => {
  inZone("UTC", () => {
    const hourly = spec("15 * * * *")
    assert.equal(iso(nextCronRun(hourly, Date.parse("2026-12-05T10:20:00Z"))), "2026-12-05T11:15:00.000Z")
    assert.equal(iso(nextCronRun(hourly, Date.parse("2026-12-05T10:14:59.999Z"))), "2026-12-05T10:15:00.000Z")
    // Exactly on a run is not after it: the next one is an hour on.
    assert.equal(iso(nextCronRun(hourly, Date.parse("2026-12-05T10:15:00Z"))), "2026-12-05T11:15:00.000Z")
    // Across a month and a year.
    assert.equal(iso(nextCronRun(spec("0 9 1 * *"), Date.parse("2026-12-05T00:00:00Z"))), "2027-01-01T09:00:00.000Z")
    // 2026-12-05 is a Saturday: the next weekday 09:00 is Monday the 7th.
    assert.equal(iso(nextCronRun(spec("0 9 * * 1-5"), Date.parse("2026-12-05T12:00:00Z"))), "2026-12-07T09:00:00.000Z")
  })
})

test("both day fields restricted: a day matches if EITHER does; a `*`-led one ANDs", () => {
  inZone("UTC", () => {
    // The 13th of the month OR any Friday. 2026-12-11 is a Friday, the 13th a Sunday.
    const either = spec("0 9 13 * FRI")
    const first = nextCronRun(either, Date.parse("2026-12-05T12:00:00Z"))!
    assert.equal(iso(first), "2026-12-11T09:00:00.000Z")
    const second = nextCronRun(either, first)!
    assert.equal(iso(second), "2026-12-13T09:00:00.000Z")
    assert.equal(iso(nextCronRun(either, second)), "2026-12-18T09:00:00.000Z")
    // `*/2` starts with `*`, so it ANDs: odd days that are Fridays (the 11th, then the 25th).
    const both = spec("0 9 */2 * FRI")
    const odd = nextCronRun(both, Date.parse("2026-12-05T12:00:00Z"))!
    assert.equal(iso(odd), "2026-12-11T09:00:00.000Z")
    assert.equal(iso(nextCronRun(both, odd)), "2026-12-25T09:00:00.000Z")
  })
})

test("spring forward: a wall-clock minute that does not exist is skipped", () => {
  inZone("America/New_York", () => {
    // 2026-03-08 02:00 EST jumps to 03:00 EDT, so 02:30 does not exist that day.
    const daily = spec("30 2 * * *")
    assert.equal(iso(nextCronRun(daily, Date.parse("2026-03-07T12:00:00-05:00"))), "2026-03-09T06:30:00.000Z") // 02:30 EDT, Monday
    // Hourly runs straight from 01:00 EST to 03:00 EDT: one real hour apart, nothing invented between.
    const hourly = spec("0 * * * *")
    assert.equal(iso(nextCronRun(hourly, Date.parse("2026-03-08T01:30:00-05:00"))), "2026-03-08T07:00:00.000Z")
  })
})

test("fall back: the repeated hour fires once", () => {
  inZone("America/New_York", () => {
    // 2026-11-01 02:00 EDT falls back to 01:00 EST, so 01:30 happens twice that night.
    const daily = spec("30 1 * * *")
    const first = nextCronRun(daily, Date.parse("2026-11-01T00:00:00-04:00"))!
    assert.equal(iso(first), "2026-11-01T05:30:00.000Z") // 01:30 EDT
    // From the first 01:30, the next run is tomorrow's, not the repeat an hour later.
    assert.equal(iso(nextCronRun(daily, first)), "2026-11-02T06:30:00.000Z")
    const hourly = spec("0 * * * *")
    // From 01:00 EDT the next hour named is 02:00 EST, two real hours on: 01:00 EST is the repeat.
    assert.equal(iso(nextCronRun(hourly, Date.parse("2026-11-01T01:00:00-04:00"))), "2026-11-01T07:00:00.000Z")
  })
})

test("an expression that never matches answers undefined, and a rare one is found without a minute-by-minute scan", () => {
  inZone("UTC", () => {
    const started = performance.now()
    assert.equal(nextCronRun(spec("0 0 30 2 *"), Date.parse("2026-12-05T00:00:00Z")), undefined)
    assert.equal(iso(nextCronRun(spec("0 0 29 2 *"), Date.parse("2026-12-05T00:00:00Z"))), "2028-02-29T00:00:00.000Z")
    assert.ok(performance.now() - started < 200, "searching five years took too long")
  })
})

test("cronMinGapMs and scheduleCronProblem hold the 15-minute floor", () => {
  inZone("UTC", () => {
    const now = Date.parse("2026-12-05T00:00:00Z")
    assert.equal(cronMinGapMs(spec("*/15 * * * *"), now), 15 * 60_000)
    assert.equal(cronMinGapMs(spec("0 9 * * 1-5"), now), 24 * 3_600_000)
    // A short gap hiding inside a daily expression.
    assert.equal(cronMinGapMs(spec("0,5 9 * * *"), now), 5 * 60_000)
    assert.equal(scheduleCronProblem("*/15 * * * *", now), null)
    assert.equal(scheduleCronProblem("0 9 * * 1-5", now), null)
    assert.match(scheduleCronProblem("*/10 * * * *", now)!, /^A schedule can run at most every 15 minutes, because each run opens a new thread/)
    assert.match(scheduleCronProblem("0,5 9 * * *", now)!, /at most every 15 minutes/)
    assert.match(scheduleCronProblem("0 0 30 2 *", now)!, /never comes due/)
    assert.equal(scheduleCronProblem("0 25 * * *", now), "The hour field takes 0–23; got 25.")
  })
})

test("describeCron reads the form's shapes as sentence-case English, and anything else as itself", () => {
  assert.equal(describeCron("15 * * * *"), "Every hour at :15")
  assert.equal(describeCron("0 9 * * *"), "Every day at 09:00")
  assert.equal(describeCron("0 9 * * 1-5"), "Every weekday at 09:00")
  assert.equal(describeCron("30 8 * * mon-fri"), "Every weekday at 08:30")
  assert.equal(describeCron("0 9 * * 1"), "Every Monday at 09:00")
  assert.equal(describeCron("0 9 * * 7"), "Every Sunday at 09:00")
  assert.equal(describeCron("0 9 * * 1,3,5"), "Every Mon, Wed and Fri at 09:00")
  assert.equal(describeCron("0 10 * * 0,6"), "Every Sat and Sun at 10:00")
  assert.equal(describeCron("0 9 1 * *"), "On day 1 of every month at 09:00")
  assert.equal(describeCron("5 17 * * *"), "Every day at 17:05")
  for (const custom of ["*/15 * * * *", "0 9,17 * * *", "0 9 1 1 *", "0 9 13 * FRI", "15 * * * 1-5", "not a cron"]) {
    assert.equal(describeCron(custom), custom)
  }
})

test("cronFromPreset and presetFromCron are inverses for the four presets; anything else is Custom", () => {
  const presets = [
    { kind: "hourly", hour: 9, minute: 15, weekday: 1 },
    { kind: "daily", hour: 7, minute: 0, weekday: 1 },
    { kind: "weekdays", hour: 9, minute: 30, weekday: 1 },
    { kind: "weekly", hour: 18, minute: 45, weekday: 5 },
    { kind: "weekly", hour: 10, minute: 0, weekday: 0 },
  ] as const
  for (const preset of presets) assert.deepEqual(presetFromCron(cronFromPreset(preset)), preset)
  assert.equal(cronFromPreset({ kind: "weekdays", minute: 0, hour: 9 }), "0 9 * * 1-5")
  assert.equal(cronFromPreset({ kind: "hourly", minute: 5 }), "5 * * * *")
  assert.deepEqual(presetFromCron("0 9 * * MON-FRI"), { kind: "weekdays", hour: 9, minute: 0, weekday: 1 })
  assert.deepEqual(presetFromCron("0 9 * * 7"), { kind: "weekly", hour: 9, minute: 0, weekday: 0 })
  for (const custom of ["*/15 * * * *", "0 9 1 * *", "0 9 * * 1,3,5", "0 9,17 * * *", "0 9 * 1 *", "garbage"]) {
    assert.equal(presetFromCron(custom), undefined, custom)
  }
})
