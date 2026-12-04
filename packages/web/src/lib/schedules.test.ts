import assert from "node:assert/strict"
import test from "node:test"
import type { CodexModel, DispatchPreferences, ScheduleView } from "@frizz/shared"
import {
  cadenceReadout,
  formCron,
  newScheduleForm,
  nextRunReading,
  profileFromSelection,
  scheduleCreateInput,
  scheduleErrorText,
  scheduleForm,
  scheduleProfile,
  scheduleProfileSelection,
  schedulesStatus,
  scheduleUpdateInput,
  updateChangesSomething,
  withKind,
  type ProfileCatalog,
} from "./schedules.ts"

// Local wall-clock instants, so the cron arithmetic (which reads the process's local time) agrees in any TZ.
const local = (month: number, day: number, hour: number, minute = 0) => new Date(2026, month - 1, day, hour, minute).getTime()
// Mon 2026-12-07 08:00 local.
const monday8 = local(12, 7, 8)

function schedule(overrides: Partial<ScheduleView> = {}): ScheduleView {
  return {
    id: "sch_0123456789ab",
    title: "Triage new issues",
    prompt: "Label every new issue.",
    cron: "0 9 * * 1-5",
    description: "Every weekday at 09:00",
    enabled: true,
    nextRunAt: new Date(local(12, 7, 9)).toISOString(),
    lastRunAt: null,
    lastThread: null,
    lastError: null,
    createdBy: null,
    createdAt: new Date(local(12, 1, 9)).toISOString(),
    ...overrides,
  }
}

const codexModels: CodexModel[] = [{ slug: "gpt-5.5", displayName: "GPT-5.5", defaultEffort: "medium", efforts: ["low", "medium", "high"] }]
const preferences: DispatchPreferences = { backend: "claude", claude: { model: "opus", effort: "high" }, codex: { model: "gpt-5.5", effort: "medium" } }
const catalog: ProfileCatalog = { preferences, codexModels, acpAgents: [], antigravityInstalled: false }

test("a new schedule starts on every weekday at 09:00, and its cron is the preset's", () => {
  const form = newScheduleForm()
  assert.equal(form.kind, "weekdays")
  assert.equal(formCron(form), "0 9 * * 1-5")
  assert.equal(formCron({ ...form, kind: "hourly", minute: 15 }), "15 * * * *")
  assert.equal(formCron({ ...form, kind: "daily", hour: 18, minute: 30 }), "30 18 * * *")
  assert.equal(formCron({ ...form, kind: "weekly", weekday: 0 }), "0 9 * * 0")
  assert.equal(formCron({ ...form, kind: "custom", custom: "  0 9 1 * *  " }), "0 9 1 * *")
})

test("an existing schedule opens on its preset, or as Custom when it is none", () => {
  const weekly = scheduleForm(schedule({ cron: "30 7 * * FRI" }))
  assert.deepEqual([weekly.kind, weekly.hour, weekly.minute, weekly.weekday], ["weekly", 7, 30, 5])
  const custom = scheduleForm(schedule({ cron: "0 9 1 * *" }))
  assert.equal(custom.kind, "custom")
  assert.equal(formCron(custom), "0 9 1 * *")
})

test("switching cadence keeps the time: into Custom with the preset's line, out of it with the line's time", () => {
  const daily = { ...newScheduleForm(), kind: "daily" as const, hour: 18, minute: 45 }
  const custom = withKind(daily, "custom")
  assert.equal(custom.custom, "45 18 * * *")
  const back = withKind({ ...custom, custom: "10 6 * * 3" }, "weekly")
  assert.deepEqual([back.kind, back.hour, back.minute, back.weekday], ["weekly", 6, 10, 3])
  // A line that is no preset leaves the fields as they were.
  const kept = withKind({ ...custom, custom: "0 9 1 * *" }, "daily")
  assert.deepEqual([kept.hour, kept.minute], [18, 45])
})

test("the readout is the server's own refusal, or the description and the next run", () => {
  const ok = cadenceReadout("0 9 * * 1-5", monday8)
  assert.equal(ok.problem, null)
  if (ok.problem === null) {
    assert.equal(ok.description, "Every weekday at 09:00")
    assert.equal(ok.nextRunMs, local(12, 7, 9))
  }
  assert.match(cadenceReadout("0 24 * * *", monday8).problem ?? "", /hour field takes 0–23/)
  assert.match(cadenceReadout("*/5 * * * *", monday8).problem ?? "", /at most every 15 minutes/)
  assert.match(cadenceReadout("0 9 * *", monday8).problem ?? "", /./)
  assert.match(cadenceReadout("   ", monday8).problem ?? "", /Enter a cron expression/)
})

test("the next run reads in the house grammar inside a day, and as a wall clock past one", () => {
  assert.equal(nextRunReading(monday8 + (2 * 60 + 35) * 60_000, monday8), "in 2h 35m")
  assert.equal(nextRunReading(monday8 + 40 * 60_000, monday8), "in 40m")
  assert.equal(nextRunReading(new Date(monday8 + 3 * 3_600_000).toISOString(), monday8), "in 3h")
  assert.equal(nextRunReading(monday8 + 30_000, monday8), "in under 1m")
  assert.equal(nextRunReading(monday8 - 1, monday8), "now")
  assert.equal(nextRunReading(null, monday8), null)
  // Past a day it names the morning, as a snoozed thread's wake does: never "in 1d 1h".
  const tuesday9 = nextRunReading(local(12, 8, 9), monday8)
  assert.ok(tuesday9 && !tuesday9.startsWith("in ") && /\d/.test(tuesday9), tuesday9 ?? "null")
  // The grammar's shape: no spelled-out units.
  assert.doesNotMatch(nextRunReading(monday8 + 90 * 60_000, monday8) ?? "", /min|hour|hr/)
})

test("the menu row reads how many are on, or that every one is paused, or none", () => {
  assert.equal(schedulesStatus(undefined), undefined)
  assert.equal(schedulesStatus([]), "None")
  assert.equal(schedulesStatus([schedule(), schedule({ id: "sch_0123456789ac" })]), "2 on")
  assert.equal(schedulesStatus([schedule(), schedule({ id: "sch_0123456789ac", enabled: false })]), "1 on")
  assert.equal(schedulesStatus([schedule({ enabled: false }), schedule({ id: "sch_0123456789ac", enabled: false })]), "2 paused")
})

test("a pick in the model menu becomes the schedule's profile and leaves the saved record alone", () => {
  const before = structuredClone(preferences)
  const profile = profileFromSelection({ provider: "codex", model: "gpt-5.5", effort: "high" }, catalog)
  assert.deepEqual(profile, { backend: "codex", model: "gpt-5.5", effort: "high" })
  // The record it resolved against is a copy: the prompt box's saved profile is what it was.
  assert.deepEqual(preferences, before)
  // And the menu shows the pick back.
  assert.deepEqual(scheduleProfileSelection(profile, catalog), { provider: "codex", model: "gpt-5.5", effort: "high" })
  // No profile shows what new threads start on now.
  assert.deepEqual(scheduleProfileSelection(null, catalog), { provider: "claude", model: "opus", effort: "high" })
})

test("a schedule without a backend follows the project's default", () => {
  assert.equal(scheduleProfile(schedule()), null)
  assert.deepEqual(scheduleProfile(schedule({ backend: "claude", model: "sonnet", effort: "low" })), { backend: "claude", model: "sonnet", effort: "low" })
})

test("create sends the form, trimmed, with the profile only when there is one; never `from`", () => {
  const form = { ...newScheduleForm(), title: "  Triage  ", prompt: " Go. " }
  assert.deepEqual(scheduleCreateInput(form, null), { title: "Triage", prompt: "Go.", cron: "0 9 * * 1-5" })
  const input = scheduleCreateInput(form, { backend: "claude", model: "opus", effort: "high" })
  assert.deepEqual(input, { title: "Triage", prompt: "Go.", cron: "0 9 * * 1-5", backend: "claude", model: "opus", effort: "high" })
  assert.ok(!("from" in input))
})

test("update sends only what changed, and clearing the profile sends null on all three fields", () => {
  const saved = schedule({ backend: "claude", model: "opus", effort: "high" })
  const form = scheduleForm(saved)
  const same = scheduleUpdateInput(saved, form, scheduleProfile(saved))
  assert.deepEqual(same, { id: saved.id })
  assert.equal(updateChangesSomething(same), false)

  const renamed = scheduleUpdateInput(saved, { ...form, title: "Triage", kind: "daily" }, scheduleProfile(saved))
  assert.deepEqual(renamed, { id: saved.id, title: "Triage", cron: "0 9 * * *" })

  const cleared = scheduleUpdateInput(saved, form, null)
  assert.deepEqual(cleared, { id: saved.id, backend: null, model: null, effort: null })

  const repicked = scheduleUpdateInput(saved, form, { backend: "codex", model: "gpt-5.5", effort: "medium" })
  assert.deepEqual(repicked, { id: saved.id, backend: "codex", model: "gpt-5.5", effort: "medium" })
})

test("a signed-out runtime's code reads as words, and any other error as the server wrote it", () => {
  assert.match(scheduleErrorText("AUTH_REQUIRED:codex"), /^Codex isn't signed in on this computer\./)
  assert.match(scheduleErrorText("AUTH_REQUIRED:claude"), /^Claude isn't signed in/)
  assert.equal(scheduleErrorText("spawn failed: ENOENT"), "spawn failed: ENOENT")
})
