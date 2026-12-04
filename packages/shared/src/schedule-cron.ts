// SCHEDULED THREADS (2026-12-05): the cadence grammar. A schedule is a prompt that opens a FRESH thread
// each time it comes due ("every weekday at 9, triage new issues"), and when is written as a standard
// five-field cron expression read in this machine's local time. One module, because the server runs it
// (when is the next run, is this cadence too frequent) and the web form reads it back (the sentence a
// schedule is shown by, which preset it is), and two parsers would disagree about some expression.
//
// THE GRAMMAR: `minute hour day-of-month month day-of-week`, each field `*`, a number, a range `a-b`, a
// list `a,b`, or a step `*/n`, `a-b/n` or `a/n` (from a to the field's end). Day-of-week takes 0–7, where
// 0 and 7 are both Sunday, and `MON`–`SUN`; month takes `JAN`–`DEC`; names are case-insensitive. No
// `@daily` macros and no `?`, `L`, `W` or `#`: the web form never writes them, and a worker that does is
// told which field it could not read.
//
// THE EITHER-DAY RULE is cron's own: when BOTH day fields are restricted, a day matches if EITHER does
// (`0 9 1 * MON` is the 1st of the month AND every Monday). A field counts as unrestricted when it starts
// with `*`, as Vixie cron decides it, so `*/2` in day-of-month still ANDs with a day-of-week.

/** The fewest minutes allowed between two runs of one schedule. Each run opens a thread and spends a
 *  model's turn, so a cadence tighter than this is a mistake far more often than a plan. */
export const SCHEDULE_MIN_GAP_MS = 15 * 60_000

/** A parsed expression: each field's allowed values, ascending. Day-of-week is 0–6 (Sunday is 0). */
export interface CronSpec {
  minute: readonly number[]
  hour: readonly number[]
  dayOfMonth: readonly number[]
  month: readonly number[]
  dayOfWeek: readonly number[]
  /** The field was written starting with `*`, so the either-day rule does not apply to it. */
  dayOfMonthAny: boolean
  dayOfWeekAny: boolean
}

export type CronParse = { ok: true; spec: CronSpec } | { ok: false; error: string }

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"]
const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

interface FieldShape {
  name: string
  min: number
  max: number
  /** Names a value may be written as, mapped to the number they stand for. */
  names?: Record<string, number>
}

const FIELDS: readonly FieldShape[] = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day-of-month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12, names: Object.fromEntries(MONTHS.map((m, i) => [m, i + 1])) },
  // 7 is accepted as Sunday and folded to 0 after expansion.
  { name: "day-of-week", min: 0, max: 7, names: Object.fromEntries(WEEKDAYS.map((d, i) => [d, i])) },
]

class FieldError extends Error {}

function valueOf(raw: string, field: FieldShape): number {
  const named = field.names?.[raw.toUpperCase()]
  if (named !== undefined) return named
  if (!/^\d+$/.test(raw)) {
    const takes = field.names ? `numbers or names like ${Object.keys(field.names).slice(0, 3).join(", ")}` : "numbers"
    throw new FieldError(`The ${field.name} field takes ${takes}; got "${raw}".`)
  }
  const n = Number(raw)
  if (n < field.min || n > field.max) throw new FieldError(`The ${field.name} field takes ${field.min}–${field.max}; got ${n}.`)
  return n
}

/** One field's values, ascending and de-duplicated, or a FieldError naming what is wrong with it. */
function expandField(text: string, field: FieldShape): number[] {
  const out = new Set<number>()
  for (const part of text.split(",")) {
    if (part === "") throw new FieldError(`The ${field.name} field has an empty item in its list ("${text}").`)
    const [body, stepText, extra] = part.split("/")
    if (extra !== undefined) throw new FieldError(`The ${field.name} field's "${part}" has more than one step.`)
    let step = 1
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText) || Number(stepText) < 1) throw new FieldError(`The ${field.name} field's step must be a whole number of at least 1; got "${stepText}".`)
      step = Number(stepText)
    }
    let lo: number
    let hi: number
    if (body === "*") {
      lo = field.min
      hi = field.max
    } else if (body !== undefined && body.includes("-")) {
      const [a, b, more] = body.split("-")
      if (more !== undefined || !a || !b) throw new FieldError(`The ${field.name} field's range "${body}" is not one start and one end.`)
      lo = valueOf(a, field)
      hi = valueOf(b, field)
      if (hi < lo) throw new FieldError(`The ${field.name} field's range ${body} runs backward; write ${b}-${a} the other way round, or as a list.`)
    } else {
      if (!body) throw new FieldError(`The ${field.name} field has an empty item.`)
      lo = valueOf(body, field)
      // `a/n` runs from a to the field's end, as most crons read it; a bare value is itself alone.
      hi = stepText !== undefined ? field.max : lo
    }
    for (let v = lo; v <= hi; v += step) out.add(v)
  }
  return [...out].sort((x, y) => x - y)
}

/** Read a five-field cron expression. The error is one sentence a person can act on. */
export function parseCron(expr: string): CronParse {
  const fields = expr.trim().split(/\s+/).filter(Boolean)
  if (fields.length !== 5) {
    return {
      ok: false,
      error: `A schedule takes five fields (minute, hour, day of month, month, day of week); got ${fields.length === 0 ? "none" : fields.length}.`,
    }
  }
  try {
    const [minute, hour, dayOfMonth, month, dayOfWeek] = fields.map((text, i) => expandField(text, FIELDS[i]!)) as [number[], number[], number[], number[], number[]]
    const weekdays = [...new Set(dayOfWeek.map((d) => (d === 7 ? 0 : d)))].sort((x, y) => x - y)
    return {
      ok: true,
      spec: { minute, hour, dayOfMonth, month, dayOfWeek: weekdays, dayOfMonthAny: fields[2]!.startsWith("*"), dayOfWeekAny: fields[4]!.startsWith("*") },
    }
  } catch (err) {
    if (err instanceof FieldError) return { ok: false, error: err.message }
    throw err
  }
}

/** Whether `date`'s local day matches the spec's two day fields, by the either-day rule. */
function dayMatches(spec: CronSpec, date: Date): boolean {
  const dom = spec.dayOfMonth.includes(date.getDate())
  const dow = spec.dayOfWeek.includes(date.getDay())
  if (spec.dayOfMonthAny || spec.dayOfWeekAny) return dom && dow
  return dom || dow
}

/** How far ahead `nextCronRun` looks before deciding an expression never fires (`0 0 30 2 *`). */
const SEARCH_YEARS = 5

/**
 * The first minute STRICTLY after `afterMs` that the spec matches, in this process's local time zone, as
 * epoch ms; undefined when nothing matches within five years.
 *
 * It walks the calendar, not the clock: a month, day or hour that cannot match is skipped whole, so a
 * yearly expression costs a few hundred steps, not a few hundred thousand.
 *
 * DAYLIGHT SAVING. Every step that leaves the current hour is taken in LOCAL fields (`new Date(y, m, d,
 * h + 1)`), and a step within an hour in milliseconds. So a minute the spring-forward gap removes is
 * never landed on (the engine moves `02:30` that does not exist to `03:30`, whose hour then fails to
 * match) and is skipped, and the hour the fall-back repeats is visited once: from its first pass, the
 * next hour named in local fields is the one after the repeat.
 */
export function nextCronRun(spec: CronSpec, afterMs: number): number | undefined {
  let t = Math.floor(afterMs / 60_000) * 60_000 + 60_000
  const lastYear = new Date(afterMs).getFullYear() + SEARCH_YEARS
  for (;;) {
    const d = new Date(t)
    if (d.getFullYear() > lastYear) return undefined
    if (!spec.month.includes(d.getMonth() + 1)) {
      t = forward(t, new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime())
      continue
    }
    if (!dayMatches(spec, d)) {
      t = forward(t, new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime())
      continue
    }
    if (!spec.hour.includes(d.getHours())) {
      t = forward(t, new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime())
      continue
    }
    const minute = d.getMinutes()
    if (spec.minute.includes(minute)) return t
    const later = spec.minute.find((m) => m > minute)
    t = later !== undefined
      ? t + (later - minute) * 60_000
      : forward(t, new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime())
  }
}

/** A step that must move forward. Local-field arithmetic across a fall-back can name an instant at or
 *  before `from`; an hour on is then the next distinct wall-clock hour. */
function forward(from: number, to: number): number {
  return to > from ? to : Math.floor(from / 3_600_000) * 3_600_000 + 3_600_000
}

/**
 * The smallest gap between consecutive runs among the next `runs` from `fromMs`, in ms; Infinity when the
 * expression fires fewer than twice in that span. What the server holds against SCHEDULE_MIN_GAP_MS.
 */
export function cronMinGapMs(spec: CronSpec, fromMs: number, runs = 100): number {
  let gap = Infinity
  let prev = nextCronRun(spec, fromMs)
  for (let i = 1; i < runs && prev !== undefined; i++) {
    const next = nextCronRun(spec, prev)
    if (next === undefined) break
    gap = Math.min(gap, next - prev)
    prev = next
  }
  return gap
}

/**
 * Why an expression cannot be a schedule's cadence, as one sentence, or null when it can: it does not
 * parse, never fires, or fires more often than every SCHEDULE_MIN_GAP_MS. The server's create and update
 * and the web form all ask this one question.
 */
export function scheduleCronProblem(expr: string, nowMs: number): string | null {
  const parsed = parseCron(expr)
  if (!parsed.ok) return parsed.error
  if (nextCronRun(parsed.spec, nowMs) === undefined) return "This cron expression matches no date in the next five years."
  if (cronMinGapMs(parsed.spec, nowMs) < SCHEDULE_MIN_GAP_MS) return `Schedules can run at most every ${SCHEDULE_MIN_GAP_MS / 60_000}m.`
  return null
}

const pad = (n: number) => String(n).padStart(2, "0")
const sameSet = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((v, i) => v === b[i])
const ALL_HOURS = Array.from({ length: 24 }, (_, i) => i)
const ALL_DAYS = Array.from({ length: 31 }, (_, i) => i + 1)
const ALL_MONTHS = Array.from({ length: 12 }, (_, i) => i + 1)
const ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6]
const WORKWEEK = [1, 2, 3, 4, 5]

/** Weekdays in the order a person reads a week: Monday first, Sunday last. */
const mondayFirst = (days: readonly number[]) => [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))

function listed(words: string[]): string {
  return words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`
}

/** A time of day in 24-hour form, `09:00`: how a worker reads a cadence beside its cron line. */
export const clock24 = (hour: number, minute: number): string => `${pad(hour)}:${pad(minute)}`

/** A time of day as this runtime's locale writes it (`9:00 AM` in en-US), the way the page writes every
 *  other wall clock (web lib/activityTime.ts wallClock), so a cadence and its next run read alike. */
export const localClock = (hour: number, minute: number): string =>
  new Date(2000, 0, 1, hour, minute).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })

/**
 * The expression as a sentence-case English phrase, for the shapes the web form offers and a few
 * neighbours (`Every hour at :15`, `Every day at 09:00`, `Every weekday at 09:00`, `Every Monday at
 * 09:00`, `Every Mon, Wed and Fri at 09:00`, `On day 1 of every month at 09:00`), its times written by
 * `clock` (24-hour unless told otherwise). Any other expression reads as itself: a wrong paraphrase of a
 * cron line is worse than the line.
 */
export function describeCron(expr: string, clock: (hour: number, minute: number) => string = clock24): string {
  const parsed = parseCron(expr)
  if (!parsed.ok) return expr.trim()
  const s = parsed.spec
  if (s.minute.length !== 1 || !sameSet(s.month, ALL_MONTHS)) return expr.trim()
  const minute = s.minute[0]!
  const anyDay = sameSet(s.dayOfMonth, ALL_DAYS) && sameSet(s.dayOfWeek, ALL_WEEKDAYS)
  if (sameSet(s.hour, ALL_HOURS)) return anyDay ? `Every hour at :${pad(minute)}` : expr.trim()
  if (s.hour.length !== 1) return expr.trim()
  const at = clock(s.hour[0]!, minute)
  if (anyDay) return `Every day at ${at}`
  if (s.dayOfMonthAny && sameSet(s.dayOfMonth, ALL_DAYS)) {
    if (sameSet(s.dayOfWeek, WORKWEEK)) return `Every weekday at ${at}`
    if (s.dayOfWeek.length === 1) return `Every ${WEEKDAY_NAMES[s.dayOfWeek[0]!]} at ${at}`
    return `Every ${listed(mondayFirst(s.dayOfWeek).map((d) => WEEKDAY_SHORT[d]!))} at ${at}`
  }
  if (s.dayOfWeekAny && sameSet(s.dayOfWeek, ALL_WEEKDAYS) && s.dayOfMonth.length === 1) {
    return `On day ${s.dayOfMonth[0]} of every month at ${at}`
  }
  return expr.trim()
}

/** The cadences the web form offers by name; anything else is its Custom field. */
export type SchedulePresetKind = "hourly" | "daily" | "weekdays" | "weekly"

/** One preset with every control the form shows filled in: `hour` is unused by `hourly`, and `weekday`
 *  (0–6, Sunday is 0) by all but `weekly`, but each always holds a value so switching kinds keeps a
 *  sensible time. */
export interface SchedulePreset {
  kind: SchedulePresetKind
  hour: number
  minute: number
  weekday: number
}

/** The expression a preset stands for. `hour` and `weekday` default to 9 and Monday where unused. */
export function cronFromPreset(preset: { kind: SchedulePresetKind; minute: number; hour?: number; weekday?: number }): string {
  const minute = preset.minute
  const hour = preset.hour ?? 9
  switch (preset.kind) {
    case "hourly": return `${minute} * * * *`
    case "daily": return `${minute} ${hour} * * *`
    case "weekdays": return `${minute} ${hour} * * 1-5`
    case "weekly": return `${minute} ${hour} * * ${(preset.weekday ?? 1) % 7}`
  }
}

/** The preset an expression is, or undefined for anything the form shows as Custom. Read from the parsed
 *  spec, so `0 9 * * MON-FRI` is the weekdays preset as surely as `0 9 * * 1-5` is. */
export function presetFromCron(expr: string): SchedulePreset | undefined {
  const parsed = parseCron(expr)
  if (!parsed.ok) return undefined
  const s = parsed.spec
  if (s.minute.length !== 1 || !sameSet(s.month, ALL_MONTHS) || !s.dayOfMonthAny || !sameSet(s.dayOfMonth, ALL_DAYS)) return undefined
  const minute = s.minute[0]!
  if (sameSet(s.hour, ALL_HOURS)) return sameSet(s.dayOfWeek, ALL_WEEKDAYS) ? { kind: "hourly", hour: 9, minute, weekday: 1 } : undefined
  if (s.hour.length !== 1) return undefined
  const hour = s.hour[0]!
  if (sameSet(s.dayOfWeek, ALL_WEEKDAYS)) return { kind: "daily", hour, minute, weekday: 1 }
  if (sameSet(s.dayOfWeek, WORKWEEK)) return { kind: "weekdays", hour, minute, weekday: 1 }
  if (s.dayOfWeek.length === 1) return { kind: "weekly", hour, minute, weekday: s.dayOfWeek[0]! }
  return undefined
}
