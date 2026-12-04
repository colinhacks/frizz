// SCHEDULED THREADS, AS THE SCHEDULES DIALOG READS AND WRITES THEM (components/SchedulesDialog.tsx).
//
// A schedule is a project's prompt with a cadence: each time it comes due the server opens a FRESH thread
// with it (shared/src/schedule-cron.ts has the grammar, server/thread-schedules.ts the runner). Everything
// here is the dialog's logic without its JSX, so it is tested as plain functions: what the form starts from,
// the cron it stands for, what a row and the menu item read, and which fields a save sends.
import {
  applyDispatchPreferenceUpdate,
  dispatchProfileUpdate,
  dispatchProfileValue,
  resolveDispatchPreferences,
  type ResolvedDispatchPreferences,
} from "./dispatchPreferences.ts"
import type { ProfileGridSelection } from "./profileGrid.ts"
import { wallClock } from "./activityTime.ts"
import { formatRuntimeElapsed } from "./durationLabels.ts"
import {
  cronFromPreset,
  describeCron,
  localClock,
  nextCronRun,
  parseCron,
  presetFromCron,
  scheduleCronProblem,
  type AcpAgent,
  type Backend,
  type CodexModel,
  type DispatchPreferences,
  type ScheduleCreateInput,
  type SchedulePresetKind,
  type ScheduleUpdateInput,
  type ScheduleView,
} from "@frizz/shared"

export type CadenceKind = SchedulePresetKind | "custom"

/** The cadence select's rows, in the order a person reaches for them. */
export const CADENCE_OPTIONS: readonly { value: CadenceKind; label: string }[] = [
  { value: "hourly", label: "Every hour" },
  { value: "daily", label: "Every day" },
  { value: "weekdays", label: "Every weekday" },
  { value: "weekly", label: "Every week" },
  { value: "custom", label: "Custom" },
]

/** The week as the weekday select lists it: Monday first, as `describeCron` lists days. Sunday is 0. */
export const WEEKDAY_OPTIONS: readonly { value: number; label: string }[] = [
  { value: 1, label: "Monday" },
  { value: 2, label: "Tuesday" },
  { value: 3, label: "Wednesday" },
  { value: 4, label: "Thursday" },
  { value: 5, label: "Friday" },
  { value: 6, label: "Saturday" },
  { value: 0, label: "Sunday" },
]

/**
 * The profile a schedule's runs dispatch with: what the dispatch RPC takes. `model` is absent for a
 * backend whose default model the server picks. A schedule WITHOUT one (null) runs on the project's
 * new-thread profile as it stands at run time.
 */
export interface ScheduleProfile {
  backend: Backend
  model?: string
  effort?: ScheduleCreateInput["effort"]
}

/** What the form holds. The time fields are kept whichever kind is shown, so switching back and forth
 *  never loses a time the human set. */
export interface ScheduleForm {
  title: string
  prompt: string
  kind: CadenceKind
  hour: number
  minute: number
  weekday: number
  /** The Custom field's text. */
  custom: string
}

/** A new schedule starts on the shape the feature exists for: every weekday at 09:00. */
export function newScheduleForm(): ScheduleForm {
  return { title: "", prompt: "", kind: "weekdays", hour: 9, minute: 0, weekday: 1, custom: cronFromPreset({ kind: "weekdays", hour: 9, minute: 0 }) }
}

/** An existing schedule as the form edits it: its preset when it is one, else its expression as Custom. */
export function scheduleForm(schedule: ScheduleView): ScheduleForm {
  const preset = presetFromCron(schedule.cron)
  const base = { title: schedule.title, prompt: schedule.prompt, custom: schedule.cron }
  return preset
    ? { ...base, kind: preset.kind, hour: preset.hour, minute: preset.minute, weekday: preset.weekday }
    : { ...base, kind: "custom", hour: 9, minute: 0, weekday: 1 }
}

/** The expression the form stands for. */
export function formCron(form: ScheduleForm): string {
  return form.kind === "custom" ? form.custom.trim() : cronFromPreset({ kind: form.kind, hour: form.hour, minute: form.minute, weekday: form.weekday })
}

/**
 * The form on another cadence. Into Custom, the field opens on the expression the preset stood for, so the
 * human edits from what they had rather than from a blank; out of it, a Custom line that IS a preset's
 * shape lends that preset its time.
 */
export function withKind(form: ScheduleForm, kind: CadenceKind): ScheduleForm {
  if (kind === form.kind) return form
  if (kind === "custom") return { ...form, kind, custom: formCron(form) }
  const preset = form.kind === "custom" ? presetFromCron(form.custom) : undefined
  return preset ? { ...form, kind, hour: preset.hour, minute: preset.minute, ...(kind === "weekly" && preset.kind === "weekly" ? { weekday: preset.weekday } : {}) } : { ...form, kind }
}

/**
 * The line under the cadence: what it means and when it next runs, or why it cannot be a cadence. The
 * problem is `scheduleCronProblem`'s sentence, the one the server refuses a save with, so the form never
 * lets through what the server would turn back.
 */
export type CadenceReadout = { problem: string } | { problem: null; description: string; nextRunMs: number }

export function cadenceReadout(cron: string, nowMs: number): CadenceReadout {
  if (!cron.trim()) return { problem: "Enter a cron expression: minute, hour, day of month, month and day of week." }
  const problem = scheduleCronProblem(cron, nowMs)
  if (problem) return { problem }
  const parsed = parseCron(cron)
  // scheduleCronProblem has parsed it and found a next run, so neither fallback is reached.
  const nextRunMs = parsed.ok ? nextCronRun(parsed.spec, nowMs) ?? nowMs : nowMs
  return { problem: null, description: describeCron(cron, localClock), nextRunMs }
}

const DAY_MS = 86_400_000

/**
 * When a schedule runs next: `in 2h 35m` inside a day (the house duration grammar, lib/durationLabels.ts),
 * and the wall clock past one (`Mon 9:00 AM`), because "in 3d 4h" leaves the reader to work out which
 * morning — the reasoning `wakeReading` gives for a snoozed thread. `now` for a run already due, which the
 * server is about to take.
 */
export function nextRunReading(at: string | number | null, nowMs: number): string | null {
  if (at === null) return null
  const ms = typeof at === "number" ? at : Date.parse(at)
  if (!Number.isFinite(ms)) return null
  const until = ms - nowMs
  if (until < 60_000) return until <= 0 ? "now" : "in under 1m"
  return until < DAY_MS ? `in ${formatRuntimeElapsed(until)}` : wallClock(ms, nowMs)
}

/**
 * What the project menu's "Schedules…" row reads at its end, so whether any are running is read without
 * opening it: `2 on`, or `1 paused` when every one is paused. Undefined when there are none, while the
 * list loads, or when it cannot be read, and then the row reads its label alone.
 */
export function schedulesStatus(schedules: readonly ScheduleView[] | undefined): string | undefined {
  if (!schedules) return undefined
  if (schedules.length === 0) return undefined
  const on = schedules.filter((schedule) => schedule.enabled).length
  return on > 0 ? `${on} on` : `${schedules.length} paused`
}

/** A schedule's own profile, or null when it runs on the project's new-thread default. */
export function scheduleProfile(schedule: Pick<ScheduleView, "backend" | "model" | "effort">): ScheduleProfile | null {
  if (!schedule.backend) return null
  return { backend: schedule.backend, ...(schedule.model ? { model: schedule.model } : {}), ...(schedule.effort ? { effort: schedule.effort } : {}) }
}

/** What the model menu needs to resolve a profile the way the prompt box resolves its own. */
export interface ProfileCatalog {
  preferences: DispatchPreferences
  codexModels: readonly CodexModel[]
  acpAgents: readonly AcpAgent[]
  antigravityInstalled: boolean
}

/**
 * A profile resolved as the new-thread profile is: its model filled in where the backend's default stands
 * for it, and whether this machine can run it. The saved new-thread record is the base, so a backend's
 * other fields (a Codex model's catalog entry, an OpenCode slug) resolve exactly as a dispatch would; the
 * record itself is never written.
 */
export function resolveScheduleProfile(profile: ScheduleProfile | null, catalog: ProfileCatalog): ResolvedDispatchPreferences {
  const base = catalog.preferences
  const preferences: DispatchPreferences = profile
    ? { ...base, backend: profile.backend, [profile.backend]: { ...base[profile.backend], model: profile.model, effort: profile.effort } }
    : base
  return resolveDispatchPreferences(preferences, catalog.codexModels, catalog.acpAgents, catalog.antigravityInstalled)
}

/** The selection the model menu shows for a profile (null: the new-thread profile it would run on today). */
export function scheduleProfileSelection(profile: ScheduleProfile | null, catalog: ProfileCatalog): ProfileGridSelection {
  return dispatchProfileValue(resolveScheduleProfile(profile, catalog))
}

/**
 * A pick in the model menu as the profile the schedule will dispatch with: the same update the prompt box
 * would write to its saved record (dispatchProfileUpdate), applied to a COPY of that record and resolved,
 * so the backend, model and effort are the ones a dispatch from the prompt box would send.
 */
export function profileFromSelection(selection: ProfileGridSelection, catalog: ProfileCatalog): ScheduleProfile {
  const preferences = applyDispatchPreferenceUpdate(catalog.preferences, dispatchProfileUpdate(selection))
  return profileOfResolved(resolveDispatchPreferences(preferences, catalog.codexModels, catalog.acpAgents, catalog.antigravityInstalled))
}

/** A resolved profile as dispatch fields. An ACP or OpenCode profile resolves to effort "", which the RPC's
 *  enum takes as absent. */
export function profileOfResolved(resolved: ResolvedDispatchPreferences): ScheduleProfile {
  return { backend: resolved.backend, model: resolved.model, ...(resolved.effort ? { effort: resolved.effort as ScheduleProfile["effort"] } : {}) }
}

/** The create call for a filled-in form. */
export function scheduleCreateInput(form: ScheduleForm, profile: ScheduleProfile | null): ScheduleCreateInput {
  return {
    title: form.title.trim(),
    prompt: form.prompt.trim(),
    cron: formCron(form),
    ...(profile ? { backend: profile.backend, ...(profile.model ? { model: profile.model } : {}), ...(profile.effort ? { effort: profile.effort } : {}) } : {}),
  }
}

/**
 * The update call for an edited form: only what changed, so a save cannot overwrite a field the dialog did
 * not touch with a stale copy (`frizzctl schedule update` may have written it since). A profile cleared to
 * the project's default sends null on all three fields, which is how the RPC is told to clear them.
 */
export function scheduleUpdateInput(schedule: ScheduleView, form: ScheduleForm, profile: ScheduleProfile | null): ScheduleUpdateInput {
  const input: ScheduleUpdateInput = { id: schedule.id }
  const title = form.title.trim()
  const prompt = form.prompt.trim()
  const cron = formCron(form)
  if (title !== schedule.title) input.title = title
  if (prompt !== schedule.prompt) input.prompt = prompt
  if (cron !== schedule.cron) input.cron = cron
  const before = scheduleProfile(schedule)
  if (!sameProfile(before, profile)) {
    input.backend = profile?.backend ?? null
    input.model = profile?.model ?? null
    input.effort = profile?.effort ?? null
  }
  return input
}

export function sameProfile(a: ScheduleProfile | null, b: ScheduleProfile | null): boolean {
  if (a === null || b === null) return a === b
  return a.backend === b.backend && (a.model ?? "") === (b.model ?? "") && (a.effort ?? "") === (b.effort ?? "")
}

/** Whether an update input changes anything beyond naming its schedule. */
export function updateChangesSomething(input: ScheduleUpdateInput): boolean {
  return Object.keys(input).some((key) => key !== "id")
}

/**
 * Why a run could not open a thread, as the dialog says it. The server records the dispatcher's error as
 * it was thrown, and a signed-out runtime throws a code (`AUTH_REQUIRED:codex`) the prompt box turns into
 * its sign-in modal (NewThreadModal); here it is said in words, with where to fix it.
 */
export function scheduleErrorText(error: string): string {
  const auth = /^AUTH_REQUIRED:(claude|codex)$/.exec(error.trim())
  if (auth) return `${auth[1] === "claude" ? "Claude" : "Codex"} isn't signed in on this machine. Sign in from the prompt box; the next run will retry.`
  return error
}
