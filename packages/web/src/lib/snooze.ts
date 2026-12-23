import { standingSnooze, type ThreadSnooze, type ThreadView } from "@frizz/shared"

export type SnoozePreset = "1h" | "tomorrow" | "1d" | "3d" | "1w"
export const DEFAULT_SNOOZE_PRESET: SnoozePreset = "1d"

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

/** DURATION presets park for a span ("1d"); CALENDAR ones park until a named instant ("tomorrow").
 *  The split is already real in `snoozePresetInstant` — a calendar preset does calendar arithmetic and
 *  survives DST, a duration is an exact delta — and it governs the GRAMMAR of every label built from a
 *  preset: you snooze FOR a duration but UNTIL an instant. */
type SnoozePresetKind = "duration" | "calendar"

// The DURATION labels are the house duration grammar (`web/src/lib/durationLabels.ts`): `1h`, not
// "1 hour" — the maintainer collapsed every duration reading in the app onto one spelling on
// 2026-08-31. The detail beside each restates the same span one unit down, in the same grammar.
//
// The CALENDAR preset is untouched by that, because "tomorrow" and "9am" are not durations. It stays
// lowercase — sentence case, and it reads as a phrase mid-sentence (Settings' "Until tomorrow, 9am"),
// where a capital would look like a proper noun. The desktop SnoozeMenu and the phone's ⋯ sheet list
// every preset; swiping a phone board row further left scrubs hourly through 1w (lib/swipeSnooze.ts).
export const SNOOZE_PRESETS: readonly { value: SnoozePreset; label: string; detail: string; kind: SnoozePresetKind }[] = [
  { value: "1h", label: "1h", detail: "60m", kind: "duration" },
  { value: "tomorrow", label: "tomorrow", detail: "9am", kind: "calendar" },
  { value: "1d", label: "1d", detail: "24h", kind: "duration" },
  { value: "3d", label: "3d", detail: "72h", kind: "duration" },
  { value: "1w", label: "1w", detail: "7d", kind: "duration" },
]

const SNOOZE_PRESET_VALUES = new Set<SnoozePreset>(SNOOZE_PRESETS.map((preset) => preset.value))

export function isSnoozePreset(value: unknown): value is SnoozePreset {
  return typeof value === "string" && SNOOZE_PRESET_VALUES.has(value as SnoozePreset)
}

export function snoozePresetLabel(preset: SnoozePreset): string {
  return snoozePresetEntry(preset).label
}

function snoozePresetEntry(preset: SnoozePreset) {
  return SNOOZE_PRESETS.find((candidate) => candidate.value === preset) ?? SNOOZE_PRESETS[2]
}

export function snoozePresetInstant(preset: SnoozePreset, nowMs = Date.now()): string {
  if (preset === "tomorrow") {
    const now = new Date(nowMs)
    // Calendar arithmetic is intentional: tomorrow 09:00 remains 09:00 across a DST transition,
    // while 1d below means an exact 24-hour delay. The two useful semantics stay distinct.
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0)
    return tomorrow.toISOString()
  }
  const delta = preset === "1h" ? HOUR : preset === "1d" ? DAY : preset === "3d" ? 3 * DAY : 7 * DAY
  return new Date(nowMs + delta).toISOString()
}

function pad(value: number): string {
  return String(value).padStart(2, "0")
}

export function localDateTimeInputValue(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export type ParsedLocalSnooze = { ok: true; until: string } | { ok: false; message: string }

export function parseLocalSnooze(value: string, nowMs = Date.now()): ParsedLocalSnooze {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value)
  if (!match) return { ok: false, message: "Choose a local date and time" }
  const [, y, mo, d, h, mi] = match
  const parts = [y, mo, d, h, mi].map(Number)
  const local = new Date(parts[0], parts[1] - 1, parts[2], parts[3], parts[4], 0, 0)
  // Date normalizes impossible dates and daylight-saving gaps. Compare every local component so a
  // nonexistent 02:30 does not silently become 03:30 in time zones that spring forward.
  if (
    !Number.isFinite(local.getTime()) ||
    local.getFullYear() !== parts[0] ||
    local.getMonth() !== parts[1] - 1 ||
    local.getDate() !== parts[2] ||
    local.getHours() !== parts[3] ||
    local.getMinutes() !== parts[4]
  ) {
    return { ok: false, message: "That local time does not exist" }
  }
  if (local.getTime() <= nowMs) return { ok: false, message: "Choose a time in the future" }
  return { ok: true, until: local.toISOString() }
}

export function formatSnoozeWake(until: string, nowMs = Date.now()): string {
  const date = new Date(until)
  if (!Number.isFinite(date.getTime())) return ""
  const now = new Date(nowMs)
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startTarget = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const calendarDays = Math.round((startTarget - startToday) / DAY)
  // Leave both locale and time zone to the browser. A snooze is a local-calendar promise, so a
  // server-formatted UTC timestamp would be misleading as soon as the operator travels.
  const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date)
  if (calendarDays === 0) return `Today at ${time}`
  if (calendarDays === 1) return `Tomorrow at ${time}`
  if (calendarDays > 1 && calendarDays < 7) {
    return `${new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(date)} at ${time}`
  }
  const options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }
  if (date.getFullYear() !== now.getFullYear()) options.year = "numeric"
  return `${new Intl.DateTimeFormat(undefined, options).format(date)} at ${time}`
}

/** The lowercased wake phrase ("today at 11:09 PM") that folds into a full held-status sentence. Null
 *  when the instant is not a valid scheduler timer, so a malformed park has no display value. */
function wakePhrase(until: string, nowMs: number): string | null {
  // The fence-timer grammar is gone; a durable snooze instant is validated by Date.parse alone, which
  // is what every other reader of this value already relies on.
  if (!Number.isFinite(Date.parse(until))) return null
  const wake = formatSnoozeWake(until, nowMs)
  if (!wake) return null
  return wake.replace(/^(Today|Tomorrow)/, (day) => day.toLowerCase())
}

/** A complete HUMAN-snooze sentence — the operator deferred the card's presentation until this instant.
 *  The agent is NOT resumed at the deadline; the card merely re-surfaces in the queue. */
export function formatSnoozedUntil(until: string, nowMs = Date.now()): string | null {
  const wake = wakePhrase(until, nowMs)
  return wake ? `Snoozed until ${wake}` : null
}

/** How long a scheduled follow-up may run in a one-line tooltip before it stops being a hint. */
const PROMPT_PREVIEW_MAX = 120

/** A snooze prompt collapsed to one readable line. */
export function snoozePromptPreview(prompt: string, max = PROMPT_PREVIEW_MAX): string {
  const flat = prompt.trim().replace(/\s+/g, " ")
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** The held-row sentence for a USER snooze, which now comes in two shapes. A snooze carrying a prompt
 *  resolves itself by resuming the agent with that text, so it is an AUTO-snooze in the exact sense
 *  below — and naming the follow-up is the whole point of having armed one. A plain snooze is still
 *  the reminder it always was. */
export function formatUserSnooze(until: string, prompt: string | undefined, nowMs = Date.now()): string | null {
  const follow = prompt?.trim()
  if (!follow) return formatSnoozedUntil(until, nowMs)
  const auto = formatAutoSnoozedUntil(until, nowMs)
  return auto ? `${auto} — then: ${snoozePromptPreview(follow)}` : null
}

/** A complete AUTO-SNOOZE sentence. Same concept as a human snooze — park until a wall-clock instant —
 *  differing only in WHO resolves it at the deadline: a human snooze re-surfaces the card for you to act
 *  on, while this one (a worker `awaiting timer:` park or the canonical blocked+timer status) auto-
 *  resolves by resuming the agent. Hence "auto-snoozed": one concept with an `auto` variant, not a
 *  separate idea. */
export function formatAutoSnoozedUntil(until: string, nowMs = Date.now()): string | null {
  const wake = wakePhrase(until, nowMs)
  return wake ? `Auto-snoozed until ${wake}` : null
}


// ---- "UNTIL ACTIVITY" ------------------------------------------------------------------------------
// The snooze menu's one row that is not a clock (maintainer 2026-10-19, choosing it off a mockup sheet):
// it parks a rested thread until its next rest — the resting card's event-snooze, offered on any thread
// — and sits at the bottom of the clock times, under the same alarm clock. Where nothing but a person
// could end that park the row is GREYED OUT, and the reason is a hover, not a label (same maintainer,
// same day).

/** Whether a row of the menu that is not a clock time is offered, and why not. */
export type ActivitySnoozeRow = { enabled: true } | { enabled: false; reason: string }

export const NOTHING_CAN_WAKE_IT = "Nothing can wake it"

/** Whether the row is offered — the SERVER's reading of whether anything but a person can end the park
 *  (`wakesOnItsOwn`, board.wakesOnItsOwn), so the menu and the RPC that refuses it cannot disagree. */
export function activitySnoozeRow(t: Pick<ThreadView, "runtime" | "wakesOnItsOwn">): ActivitySnoozeRow {
  // A turn in flight ends in a rest by itself, so there is nothing to park until; the server would arm
  // the PREVIOUS rest, which that turn's own rest then clears.
  if (t.runtime === "running" || t.runtime === "spawning") return { enabled: false, reason: "Working now" }
  if (t.runtime !== "turn-idle" || t.wakesOnItsOwn !== true) return { enabled: false, reason: NOTHING_CAN_WAKE_IT }
  return { enabled: true }
}

// ---- "INDEFINITELY" --------------------------------------------------------------------------------
// The park with no date and nothing to wait for (2026-12-23): the thread goes to the top of Snoozed and
// stays until its human wakes it or something new needs them. So it is offered wherever a clock time is,
// a dead worker and a thread nothing can wake included, and only a turn in flight greys it out: that turn's
// rest is something the human has not seen yet.
export function indefiniteSnoozeRow(t: Pick<ThreadView, "runtime">): ActivitySnoozeRow {
  return t.runtime === "running" || t.runtime === "spawning" ? { enabled: false, reason: "Working now" } : { enabled: true }
}

// ---- THE SNOOZE A THREAD IS IN ---------------------------------------------------------------------
// Every surface that says so reads these, and each is a match over the kinds (shared ThreadSnooze), so a
// new kind does not compile until it has been given its words.

/** The snooze a thread's own menus and header state. "Until activity" counts only while it holds: the
 *  server keeps it armed through a running turn (it clears at that turn's rest) and stops honouring it once
 *  nothing can end it, so the header reads it the way the queue does. */
export function shownSnooze(t: Pick<ThreadView, "snooze" | "runtime" | "wakesOnItsOwn">, nowMs = Date.now()): ThreadSnooze | undefined {
  const snooze = standingSnooze(t, nowMs)
  if (snooze?.kind === "activity" && (t.runtime !== "turn-idle" || t.wakesOnItsOwn !== true)) return undefined
  return snooze
}

/** How long, beside a label that already says "Snooze". */
export function snoozeLength(snooze: ThreadSnooze, nowMs = Date.now()): string {
  switch (snooze.kind) {
    case "until": return formatSnoozeWake(snooze.until, nowMs)
    case "activity": return "Until activity"
    case "indefinite": return "Indefinitely"
  }
}

/** The state in full: "Snoozed until tomorrow at 9:00 AM". */
export function snoozeState(snooze: ThreadSnooze, nowMs = Date.now()): string {
  switch (snooze.kind) {
    case "until": return formatSnoozedUntil(snooze.until, nowMs) ?? "Snoozed until a scheduled check"
    case "activity": return "Snoozed until activity"
    case "indefinite": return "Snoozed indefinitely"
  }
}

/** The state with what happens at its end, where a clock carries a follow-up to send. */
export function snoozeSentence(snooze: ThreadSnooze, nowMs = Date.now()): string {
  const bump = snooze.kind === "until" ? formatUserSnooze(snooze.until, snooze.prompt, nowMs) : null
  return bump ?? snoozeState(snooze, nowMs)
}

/** Do two readings of a thread hold the same snooze? The board hands over a new object on every delta. */
export function sameSnooze(a: ThreadSnooze | undefined, b: ThreadSnooze | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  switch (a.kind) {
    case "until": return b.kind === "until" && a.until === b.until && a.prompt === b.prompt
    case "activity": return b.kind === "activity"
    case "indefinite": return b.kind === "indefinite" && a.since === b.since
  }
}
