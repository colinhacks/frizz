// A PROJECT'S SCHEDULES — prompts that open a NEW thread each time their cadence comes due ("every weekday
// at 9, triage new issues"). The server runs them (server/thread-schedules.ts); this is where a human sees,
// makes, edits, pauses, runs and deletes them. `frizzctl schedule` is the other door, a worker's.
//
// A PROJECT THING, SO IT IS A PROJECT ACTION: "Schedules…" in ProjectActions.tsx, which every door draws
// (the status row's project dropdown, a rail square's right-click, the phone's project sheet), and it opens
// this dialog from all of them. Not Settings, which holds the machine's preferences (ProjectActions header).
//
// ONE DIALOG ON SCREEN AT A TIME: the list, a schedule's form, or a deletion's confirmation. Each is its own
// ui/Dialog, swapped rather than stacked, so the scrims never double and each body is the one view its
// scroller declares (scrollViews.guard.test.ts). The form's and the confirmation's × go BACK to the list
// rather than closing everything, as a sheet's ‹ does, since that is where each was opened from.
//
// THE MODEL IS THE FORM'S OWN. It is chosen in the prompt box's picker (ProfileGridSelector, fed by
// useDispatchProfile as the prompt box is), but a pick here changes this schedule alone and never the
// project's saved new-thread profile: the picker's `onValueChange` lands in the form's state, resolved
// against a COPY of that saved record (lib/schedules.ts profileFromSelection). A new schedule starts on the
// profile new threads start on now, saved explicitly, because a schedule runs later with nobody watching
// and should not change model because someone picked Haiku in the prompt box for a quick question in
// between. A schedule with no profile (`frizzctl schedule add` without one) shows as following the
// new-thread profile and stays that way until a pick is made; an explicit one can be set back to it.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CalendarClock, Loader2, Pencil, Play } from "lucide-react"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { SCHEDULE_PROMPT_MAX_CHARS, SCHEDULE_TITLE_MAX_CHARS, type ProjectCard, type ScheduleView, type SchedulesListResult } from "@frizz/shared"
import { rpc, rpcFor } from "../api/rpc.ts"
import { useDispatchProfile } from "../hooks/useDispatchProfile.ts"
import { relativeAge, wallClock } from "../lib/activityTime.ts"
import { isConsolePath, projectHref, projectSlug } from "../lib/base-path.ts"
import { dispatchProfileGroups } from "../lib/dispatchPreferences.ts"
import { useNowMs } from "../lib/liveClock.ts"
import { OPAQUE_PORTAL_SURFACE_ABOVE_DIALOG_Z } from "../lib/overlaySurface.ts"
import { ProjectScope } from "../lib/projectScope.tsx"
import {
  CADENCE_OPTIONS,
  WEEKDAY_OPTIONS,
  cadenceReadout,
  formCron,
  newScheduleForm,
  nextRunReading,
  profileFromSelection,
  profileOfResolved,
  resolveScheduleProfile,
  scheduleCreateInput,
  scheduleErrorText,
  scheduleForm,
  scheduleProfile,
  scheduleProfileSelection,
  scheduleUpdateInput,
  updateChangesSomething,
  withKind,
  type CadenceKind,
  type ProfileCatalog,
  type ScheduleForm,
  type ScheduleProfile,
} from "../lib/schedules.ts"
import { threadKey } from "../lib/threadKey.ts"
import { showToast } from "../store.ts"
import { ProfileGridSelector } from "./ProfileGridSelector.tsx"
import { Dialog } from "./ui/Dialog.tsx"
import { Select } from "./ui/Select.tsx"
import { Switch } from "./ui/Switch.tsx"

/** The menu row's icon, here so the row and the dialog's empty state draw the same one. */
export const SCHEDULES_ICON = CalendarClock

/** The project's schedules. Keyed by project, since a rail square's menu asks about a project not in view. */
export const schedulesQueryKey = (project: string) => ["schedulesList", project] as const

export function useSchedules(project: string, { enabled = true, watching = false }: { enabled?: boolean; watching?: boolean } = {}) {
  return useQuery({
    queryKey: schedulesQueryKey(project),
    queryFn: () => rpcFor(project).schedulesList(),
    enabled,
    // The server pushes nothing about schedules, and the list moves on its own as runs come due (next run,
    // last thread). So the dialog re-reads it every minute while it is open, and on every open (a new
    // observer refetches a stale list). The menu row's count is read when its door mounts, and not polled.
    refetchInterval: watching ? 60_000 : false,
    retry: false,
  })
}

// Sized for a finger on a phone, as the project's other dialogs are (ProjectActions.tsx PHONE_DIALOG): hung
// from the top so the keyboard a field raises never covers the button, 14px text, 44px targets, 16px fields.
const DIALOG_CLASS =
  "w-[560px] max-w-[92vw] max-h-[82vh] phone:top-[calc(env(safe-area-inset-top)+12px)] phone:translate-y-0 phone:max-h-[calc(100dvh-24px-env(safe-area-inset-top)-env(safe-area-inset-bottom))]"
const BODY = "text-[12.5px] leading-relaxed text-muted phone:text-[14px]"
const PRIMARY_BUTTON =
  "flex items-center justify-center gap-1.5 rounded-md border border-accent-fill bg-accent-fill px-3 py-1.5 text-[12.5px] font-medium text-on-accent outline-none hover:brightness-110 focus-visible:ring-1 focus-visible:ring-focus-accent-60 disabled:opacity-50 phone:min-h-[44px] phone:flex-1 phone:text-[15px]"
const DANGER_BUTTON =
  "button-outline flex items-center justify-center gap-1.5 rounded-md bg-danger-button/90 px-3 py-1.5 text-[12.5px] font-medium text-white outline-none transition-opacity hover:opacity-90 disabled:opacity-60 phone:min-h-[44px] phone:flex-1 phone:text-[15px]"
const FIELD =
  "w-full rounded-md border bg-bg px-2.5 py-2 text-[12.5px] text-fg outline-none placeholder:text-muted-50 focus-visible:ring-1 focus-visible:ring-focus-accent-60 phone:text-[16px]"
const LABEL = "text-[11.5px] font-medium text-fg/80 phone:text-[13px]"
// A quiet square under the mouse, a 44px target under a finger, as the dialog's own × is (ui/Dialog). On a
// baseline row its baseline is the 14px glyph's bottom edge (a box with no text synthesizes one there), so
// lifting it by half the glyph less half a cap puts the glyph's middle on the cap band's.
const ICON_BUTTON =
  "relative inline-flex self-baseline translate-y-[calc(7px_-_0.5cap)] shrink-0 items-center justify-center rounded-md p-1 text-muted outline-none transition-colors hover:bg-hover-strong hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60 disabled:opacity-45 pointer-coarse:after:absolute pointer-coarse:after:-inset-[10px] pointer-coarse:after:content-['']"

const errorText = (error: unknown) => (error instanceof Error ? error.message : error ? String(error) : null)

/**
 * The thread a schedule opened, as this page can open it in place: its slug on its own project's board, its
 * key on the Console, or null where the page shows another project (a link then goes to that project).
 */
function threadTarget(project: string, slug: string): string | null {
  if (isConsolePath()) return threadKey(project, slug)
  return projectSlug() === project ? slug : null
}

type View = { kind: "list" } | { kind: "form"; schedule?: ScheduleView } | { kind: "delete"; schedule: ScheduleView }

/** The dialog, from "Schedules…" on any of the project's doors. */
export function SchedulesDialog({ project, onClose }: { project: ProjectCard; onClose: () => void }) {
  const [view, setView] = useState<View>({ kind: "list" })
  const toList = () => setView({ kind: "list" })
  // The project's scope, so the model picker reads the models and agents of THIS project's runtime, as the
  // Console's prompt box does for the project its chip names (lib/projectScope.tsx).
  return (
    <ProjectScope project={project.slug}>
      {view.kind === "list" ? (
        <ScheduleList project={project} onClose={onClose} onNew={() => setView({ kind: "form" })} onEdit={(schedule) => setView({ kind: "form", schedule })} />
      ) : view.kind === "form" ? (
        <ScheduleFormDialog key={view.schedule?.id ?? "new"} project={project} schedule={view.schedule} onDone={toList} onDelete={(schedule) => setView({ kind: "delete", schedule })} />
      ) : (
        <DeleteScheduleDialog project={project} schedule={view.schedule} onBack={() => setView({ kind: "form", schedule: view.schedule })} onDeleted={toList} />
      )}
    </ProjectScope>
  )
}

/** The cached list with one schedule replaced (or added), so a write shows before the next read. */
function putSchedule(list: SchedulesListResult | undefined, schedule: ScheduleView): SchedulesListResult | undefined {
  if (!list) return list
  const found = list.schedules.some((s) => s.id === schedule.id)
  return { schedules: found ? list.schedules.map((s) => (s.id === schedule.id ? schedule : s)) : [...list.schedules, schedule] }
}

function ScheduleList({ project, onClose, onNew, onEdit }: {
  project: ProjectCard
  onClose: () => void
  onNew: () => void
  onEdit: (schedule: ScheduleView) => void
}) {
  const list = useSchedules(project.slug, { watching: true })
  const schedules = list.data?.schedules
  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open) onClose() }}
      title={`Schedules for ${project.name}`}
      className={DIALOG_CLASS}
      footer={
        <button type="button" data-dialog-default data-schedule-new="" onClick={onNew} className={PRIMARY_BUTTON}>
          New schedule
        </button>
      }
    >
      <div className={`flex flex-col gap-3 p-4 ${BODY}`}>
        <p className="m-0">
          Each run opens a new thread with the schedule's prompt. Times are the local time of the computer Frizz runs on.
        </p>
        {list.isPending ? (
          <p className="m-0 flex items-center gap-2"><Loader2 size={13} className="animate-spin" /> Loading schedules…</p>
        ) : list.isError ? (
          <p className="m-0 text-danger">Couldn't load schedules: {errorText(list.error)}</p>
        ) : schedules && schedules.length > 0 ? (
          <ul data-schedule-list="" className="m-0 flex list-none flex-col gap-2 p-0">
            {schedules.map((schedule) => <ScheduleRow key={schedule.id} project={project} schedule={schedule} onEdit={() => onEdit(schedule)} onClose={onClose} />)}
          </ul>
        ) : (
          <div data-schedule-empty="" className="flex flex-col items-center gap-1.5 rounded-lg border border-dashed border-border px-4 py-6 text-center">
            <SCHEDULES_ICON size={18} className="text-muted-60" aria-hidden />
            <p className="m-0 text-fg/85">No schedules yet</p>
            <p className="m-0 text-[11.5px] text-muted-80 phone:text-[13px]">For work that should start on a clock, like triaging new issues every weekday at 9.</p>
          </div>
        )}
      </div>
    </Dialog>
  )
}

function ScheduleRow({ project, schedule, onEdit, onClose }: { project: ProjectCard; schedule: ScheduleView; onEdit: () => void; onClose: () => void }) {
  const queryClient = useQueryClient()
  const key = schedulesQueryKey(project.slug)
  const nowMs = useNowMs()
  const api = rpcFor(project.slug)
  // OPTIMISTIC, as every switch here is (ui/Switch): it moves at the click, and a refusal puts it back.
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api.scheduleUpdate({ id: schedule.id, enabled }),
    onMutate: (enabled) => {
      queryClient.setQueryData<SchedulesListResult>(key, (list) => putSchedule(list, { ...schedule, enabled, nextRunAt: enabled ? schedule.nextRunAt : null }))
    },
    // The server pushes nothing about schedules, so every write is followed by a read: resuming recomputes the
    // next run from now, and the answer carries it, but a read also picks up what frizzctl changed meanwhile.
    onSuccess: (saved) => {
      queryClient.setQueryData<SchedulesListResult>(key, (list) => putSchedule(list, saved))
      void queryClient.invalidateQueries({ queryKey: key })
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: key })
      showToast(`Couldn't ${schedule.enabled ? "pause" : "resume"} ${schedule.title}: ${errorText(error)}`)
    },
  })
  const runNow = useMutation({
    mutationFn: () => api.scheduleRunNow({ id: schedule.id }),
    onSuccess: ({ slug }) => {
      void queryClient.invalidateQueries({ queryKey: key })
      const target = threadTarget(project.slug, slug)
      showToast(`Started a run of ${schedule.title}`, target ? { link: { label: "Open thread", slug: target } } : undefined)
    },
    onError: (error) => {
      // The failed run is on the schedule now (its lastError), so the row is read again to show it.
      void queryClient.invalidateQueries({ queryKey: key })
      showToast(`Couldn't run ${schedule.title}: ${scheduleErrorText(errorText(error) ?? "")}`)
    },
  })
  const next = schedule.enabled ? nextRunReading(schedule.nextRunAt, nowMs) : null
  const lastRun = relativeAge(schedule.lastRunAt ?? undefined, nowMs)
  return (
    <li data-schedule-row={schedule.id} data-schedule-enabled={schedule.enabled ? "true" : "false"} className="flex flex-col gap-0.5 rounded-lg border border-border bg-bg/30 px-3 py-2.5">
      {/* ON THE TITLE'S CAP BAND, each control by its own box: the row is `items-baseline` and the font is the
          title's, so `1cap` below resolves to the title's cap height in whichever font renders it. Centered
          on the flex line they read 0.48px high beside the 13px title and 2.11px high beside the phone's
          15px one (sans, 2026-12-05). The switch does the same itself (ui/Switch, align "cap"). */}
      <div className="flex min-w-0 items-baseline gap-1 text-[13px] phone:text-[15px]">
        <span className={`min-w-0 flex-1 truncate font-medium leading-snug ${schedule.enabled ? "text-fg" : "text-fg/60"}`}>{schedule.title}</span>
        <button type="button" aria-label={`Run ${schedule.title} now`} title="Run now" data-schedule-run="" disabled={runNow.isPending} onClick={() => runNow.mutate()} className={ICON_BUTTON}>
          {runNow.isPending ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Play size={14} aria-hidden />}
        </button>
        <button type="button" aria-label={`Edit ${schedule.title}`} title="Edit" data-schedule-edit="" onClick={onEdit} className={ICON_BUTTON}>
          <Pencil size={14} aria-hidden />
        </button>
        <span className="ml-1.5 flex self-baseline">
          <Switch checked={schedule.enabled} onChange={(enabled) => toggle.mutate(enabled)} label={schedule.enabled ? `Pause ${schedule.title}` : `Resume ${schedule.title}`} size="md" testId="schedule-enabled" />
        </span>
      </div>
      <p className="m-0 min-w-0 truncate" data-schedule-cadence="">
        {schedule.description}
        <span className="text-muted-60"> · </span>
        {schedule.enabled
          ? next
            ? <span title={schedule.nextRunAt ? wallClock(Date.parse(schedule.nextRunAt), nowMs) : undefined}>Next run {next}</span>
            : "Next run not set"
          : <span data-schedule-paused="" className="text-fg/70">Paused</span>}
      </p>
      {lastRun || schedule.lastThread ? (
        <p className="m-0 min-w-0 truncate text-[11.5px] text-muted-80 phone:text-[13px]">
          {lastRun ? `Last run ${lastRun}` : "Last run"}
          {schedule.lastThread ? (
            <>
              <span className="text-muted-60"> · </span>
              {/* A thread link like any other (lib/thread-links.ts): a plain click opens the thread in place
                  when this page holds its project, and the dialog gets out of its way; another project's
                  thread, or a modified click, goes to its own page. */}
              <a
                href={`${projectHref(project.slug)}/thread/${encodeURIComponent(schedule.lastThread)}`}
                data-schedule-thread=""
                onClick={(event) => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) onClose() }}
                className="text-fg/80 underline decoration-border-strong underline-offset-2 hover:text-fg hover:decoration-fg/50"
              >
                Open latest thread
              </a>
            </>
          ) : null}
        </p>
      ) : null}
      {schedule.lastError ? (
        <p data-schedule-error="" className="m-0 text-[11.5px] text-danger phone:text-[13px]">Couldn't open a thread: {scheduleErrorText(schedule.lastError)}</p>
      ) : null}
    </li>
  )
}

function ScheduleFormDialog({ project, schedule, onDone, onDelete }: {
  project: ProjectCard
  schedule?: ScheduleView
  onDone: () => void
  onDelete: (schedule: ScheduleView) => void
}) {
  const [form, setForm] = useState<ScheduleForm>(() => (schedule ? scheduleForm(schedule) : newScheduleForm()))
  // undefined until a new schedule's picker has the new-thread profile to start from (ScheduleModelField).
  const [profile, setProfile] = useState<ScheduleProfile | null | undefined>(() => (schedule ? scheduleProfile(schedule) : undefined))
  const nameRef = useRef<HTMLInputElement>(null)
  const nowMs = useNowMs()
  const cron = formCron(form)
  const readout = cadenceReadout(cron, nowMs)
  const queryClient = useQueryClient()
  const key = schedulesQueryKey(project.slug)
  const api = rpcFor(project.slug)
  const save = useMutation({
    mutationFn: async () => {
      const chosen = profile ?? null
      if (!schedule) return api.scheduleCreate(scheduleCreateInput(form, chosen))
      const input = scheduleUpdateInput(schedule, form, chosen)
      return updateChangesSomething(input) ? api.scheduleUpdate(input) : schedule
    },
    onSuccess: (saved) => {
      queryClient.setQueryData<SchedulesListResult>(key, (list) => putSchedule(list, saved))
      void queryClient.invalidateQueries({ queryKey: key })
      showToast(schedule ? `Saved ${saved.title}` : `Scheduled ${saved.title}`)
      onDone()
    },
  })
  const title = form.title.trim()
  const prompt = form.prompt.trim()
  const ready = title.length > 0 && prompt.length > 0 && readout.problem === null && profile !== undefined
  const set = (patch: Partial<ScheduleForm>) => setForm((current) => ({ ...current, ...patch }))
  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open && !save.isPending) onDone() }}
      title={schedule ? `Edit ${schedule.title}` : "New schedule"}
      className={DIALOG_CLASS}
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        nameRef.current?.focus()
      }}
      footer={
        <>
          {schedule ? (
            <button type="button" data-schedule-delete="" onClick={() => onDelete(schedule)} disabled={save.isPending} className="mr-auto rounded-md px-2 py-1.5 text-[12.5px] text-danger outline-none hover:bg-hover-strong focus-visible:ring-1 focus-visible:ring-focus-ink-60 disabled:opacity-50 phone:min-h-[44px] phone:text-[15px]">
              Delete…
            </button>
          ) : null}
          <button type="submit" form="schedule-form" data-dialog-default data-schedule-save="" disabled={!ready || save.isPending} className={PRIMARY_BUTTON}>
            {save.isPending && <Loader2 size={12} className="animate-spin" />}
            {schedule ? "Save schedule" : "Create schedule"}
          </button>
        </>
      }
    >
      <form
        id="schedule-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (ready && !save.isPending) save.mutate()
        }}
        className={`flex flex-col gap-4 p-4 ${BODY}`}
      >
        <Field label="Name" htmlFor="schedule-title">
          <input
            id="schedule-title"
            ref={nameRef}
            value={form.title}
            maxLength={SCHEDULE_TITLE_MAX_CHARS}
            onChange={(event) => set({ title: event.target.value })}
            placeholder="Triage new issues"
            autoComplete="off"
            className={`${FIELD} border-border-strong`}
          />
          <Hint>Each thread it opens takes this name.</Hint>
        </Field>
        <Field label="Prompt" htmlFor="schedule-prompt">
          <textarea
            id="schedule-prompt"
            value={form.prompt}
            maxLength={SCHEDULE_PROMPT_MAX_CHARS}
            onChange={(event) => set({ prompt: event.target.value })}
            placeholder="Look through the issues opened since the last run and label each one."
            rows={5}
            className={`${FIELD} min-h-[96px] resize-y border-border-strong leading-relaxed`}
          />
        </Field>
        <Field label="Runs">
          <CadenceFields form={form} onChange={setForm} problem={readout.problem !== null} />
          <p data-schedule-readout="" className={`m-0 text-[11.5px] phone:text-[13px] ${readout.problem ? "text-danger" : "text-muted-80"}`}>
            {readout.problem ?? (
              <>
                {form.kind === "custom" && readout.description !== cron ? <>{readout.description}<span className="text-muted-60"> · </span></> : null}
                Next run {nextRunReading(readout.nextRunMs, nowMs)}
                {readout.nextRunMs - nowMs < 86_400_000 ? <span className="text-muted-60"> ({wallClock(readout.nextRunMs, nowMs)})</span> : null}
              </>
            )}
          </p>
        </Field>
        <Field label="Model">
          <ScheduleModelField profile={profile} onChange={setProfile} />
        </Field>
        {save.error ? <p className="m-0 text-[11.5px] text-danger phone:text-[13.5px]">{errorText(save.error)}</p> : null}
      </form>
    </Dialog>
  )
}

function Field({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      {htmlFor ? <label htmlFor={htmlFor} className={LABEL}>{label}</label> : <span className={LABEL}>{label}</span>}
      {children}
    </div>
  )
}

function Hint({ children }: { children: ReactNode }) {
  return <p className="m-0 text-[11.5px] text-muted-80 phone:text-[13px]">{children}</p>
}

const pad = (n: number) => String(n).padStart(2, "0")
const HOUR_OPTIONS = Array.from({ length: 24 }, (_, hour) => ({ value: String(hour), label: pad(hour) }))
/** Every five minutes, and the minute the schedule already has when it is between them. */
const minuteOptions = (current: number, prefix = "") =>
  [...new Set([...Array.from({ length: 12 }, (_, i) => i * 5), current])].sort((a, b) => a - b).map((minute) => ({ value: String(minute), label: `${prefix}${pad(minute)}` }))

// The bordered select fills its box (ui/Select), so each one's width is the box it sits in, sized for its
// longest option: the cadence names, a weekday, two digits.
const SELECT_CLASS = "py-[7px] text-[12.5px] phone:min-h-[40px] phone:text-[14px]"

/** One of the cadence's selects. Its menu opens over the dialog, so it takes the layer above it
 *  (lib/overlaySurface.ts). */
function FormSelect({ ariaLabel, value, onValueChange, options, width }: { ariaLabel: string; value: string; onValueChange: (value: string) => void; options: { value: string; label: string }[]; width: string }) {
  return (
    <span className={`flex shrink-0 ${width}`}>
      <Select variant="bordered" menuZClass={OPAQUE_PORTAL_SURFACE_ABOVE_DIALOG_Z} ariaLabel={ariaLabel} value={value} onValueChange={onValueChange} options={options} className={SELECT_CLASS} />
    </span>
  )
}

/** The cadence: a preset with its time, or Custom with a cron line. */
function CadenceFields({ form, onChange, problem }: { form: ScheduleForm; onChange: (form: ScheduleForm) => void; problem: boolean }) {
  const set = (patch: Partial<ScheduleForm>) => onChange({ ...form, ...patch })
  const at = <span className="px-0.5 text-muted">at</span>
  const time = (
    <span className="flex items-baseline gap-1">
      <FormSelect ariaLabel="Hour" value={String(form.hour)} onValueChange={(v) => set({ hour: Number(v) })} options={HOUR_OPTIONS} width="w-[4.25rem] phone:w-[4rem]" />
      {/* Centered between the two boxes by its ink, which read 5.25px from the hour and 4.43px from the minute; nudged, 5.04 and 4.89 (sans, dsf 4, 2026-12-05). Text snaps, so 0.4px overshot. */}
      <span className="-translate-x-[0.2px] text-muted">:</span>
      <FormSelect ariaLabel="Minute" value={String(form.minute)} onValueChange={(v) => set({ minute: Number(v) })} options={minuteOptions(form.minute)} width="w-[4.25rem] phone:w-[4rem]" />
    </span>
  )
  return (
    <div data-schedule-cadence-fields="" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-1.5">
        <FormSelect ariaLabel="How often" value={form.kind} onValueChange={(v) => onChange(withKind(form, v as CadenceKind))} options={[...CADENCE_OPTIONS]} width="w-[9.5rem] phone:w-full" />
        {form.kind === "hourly" ? (
          <>
            {at}
            <FormSelect ariaLabel="Minute past the hour" value={String(form.minute)} onValueChange={(v) => set({ minute: Number(v) })} options={minuteOptions(form.minute, ":")} width="w-[4.75rem] phone:w-[5.25rem]" />
          </>
        ) : form.kind === "weekly" ? (
          <>
            <span className="px-0.5 text-muted">on</span>
            <FormSelect ariaLabel="Day of the week" value={String(form.weekday)} onValueChange={(v) => set({ weekday: Number(v) })} options={WEEKDAY_OPTIONS.map((d) => ({ value: String(d.value), label: d.label }))} width="w-[7.75rem] phone:w-[7.5rem]" />
            {at}
            {time}
          </>
        ) : form.kind === "custom" ? null : (
          <>
            {at}
            {time}
          </>
        )}
      </div>
      {form.kind === "custom" ? (
        <input
          aria-label="Cron expression"
          data-schedule-cron=""
          value={form.custom}
          onChange={(event) => set({ custom: event.target.value })}
          placeholder="0 9 * * 1-5"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          className={`${FIELD} font-mono-keep ${problem ? "border-danger-fill/60" : "border-border-strong"}`}
        />
      ) : null}
      {form.kind === "custom" ? <Hint>Five fields: minute, hour, day of month, month, day of week.</Hint> : null}
    </div>
  )
}

/**
 * The model each run starts on, in the prompt box's own picker, held in the FORM (see the header): a pick
 * never reaches the project's saved new-thread profile.
 */
function ScheduleModelField({ profile, onChange }: { profile: ScheduleProfile | null | undefined; onChange: (profile: ScheduleProfile | null) => void }) {
  const { resolved, codexList, claudeList, acpList, firstGroup, signedOut, opencode, acp, antigravity, loadError } = useDispatchProfile()
  // The saved new-thread record, which useDispatchProfile has already read under this key: the base a pick
  // here is resolved against, the way the prompt box resolves its own.
  const preferences = useQuery({ queryKey: ["dispatchPreferencesGet"], queryFn: () => rpc.dispatchPreferencesGet() })
  const catalog = useMemo<ProfileCatalog | undefined>(
    () => (resolved && preferences.data ? { preferences: preferences.data, codexModels: codexList, acpAgents: acpList, antigravityInstalled: antigravity.installed } : undefined),
    [resolved, preferences.data, codexList, acpList, antigravity.installed],
  )
  const groups = useMemo(
    () => dispatchProfileGroups(codexList, acpList, claudeList, firstGroup, opencode, signedOut, acp, antigravity),
    [codexList, acpList, claudeList, firstGroup, opencode, signedOut, acp, antigravity],
  )
  // A NEW schedule starts on what new threads start on now, saved as its own. Where the catalog cannot load,
  // it follows the new-thread profile instead, so the form is never stuck waiting on it.
  useEffect(() => {
    if (profile !== undefined) return
    if (resolved) onChange(profileOfResolved(resolved))
    else if (loadError) onChange(null)
  }, [profile, resolved, loadError, onChange])
  const shown = catalog && profile !== undefined ? resolveScheduleProfile(profile, catalog) : undefined
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex min-w-0">
        <ProfileGridSelector
          groups={groups}
          value={catalog && profile !== undefined ? scheduleProfileSelection(profile, catalog) : undefined}
          onValueChange={(selection) => { if (catalog) onChange(profileFromSelection(selection, catalog)) }}
          placeholder={loadError ? "Models unavailable" : "Loading models…"}
          ariaLabel="Model and effort for this schedule"
          menuAriaLabel="Choose this schedule's model and effort"
          title="Model and reasoning effort for every thread this schedule opens"
          disabled={!catalog}
          menuZClass={OPAQUE_PORTAL_SURFACE_ABOVE_DIALOG_Z}
          className="max-w-full"
          field
        />
      </div>
      {shown && !shown.modelAvailable ? (
        <p className="m-0 text-[11.5px] text-danger phone:text-[13px]">This model isn't available on this computer. Choose another, or runs will fail.</p>
      ) : null}
      {profile === null ? (
        <Hint>Follows the model new threads start on, whichever it is when a run comes due.</Hint>
      ) : profile !== undefined ? (
        <Hint>
          Every run uses this model.{" "}
          <button type="button" data-schedule-follow-default="" onClick={() => onChange(null)} className="rounded-sm text-fg/80 underline decoration-border-strong underline-offset-2 outline-none hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60">
            Follow the new-thread model instead
          </button>
        </Hint>
      ) : null}
    </div>
  )
}

function DeleteScheduleDialog({ project, schedule, onBack, onDeleted }: {
  project: ProjectCard
  schedule: ScheduleView
  onBack: () => void
  onDeleted: () => void
}) {
  const queryClient = useQueryClient()
  const key = schedulesQueryKey(project.slug)
  const remove = useMutation({
    mutationFn: () => rpcFor(project.slug).scheduleDelete({ id: schedule.id }),
    onSuccess: () => {
      queryClient.setQueryData<SchedulesListResult>(key, (list) => (list ? { schedules: list.schedules.filter((s) => s.id !== schedule.id) } : list))
      void queryClient.invalidateQueries({ queryKey: key })
      showToast(`Deleted ${schedule.title}`)
      onDeleted()
    },
  })
  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open && !remove.isPending) onBack() }}
      title={`Delete ${schedule.title}?`}
      className={`w-[440px] max-w-[92vw] phone:top-[calc(env(safe-area-inset-top)+12px)] phone:translate-y-0`}
      footer={
        <button type="button" data-schedule-delete-confirm="" onClick={() => remove.mutate()} disabled={remove.isPending} className={DANGER_BUTTON}>
          {remove.isPending && <Loader2 size={12} className="animate-spin" />}
          Delete schedule
        </button>
      }
    >
      <div className={`flex flex-col gap-3 p-4 ${BODY}`}>
        <p className="m-0">It stops opening threads. The threads it already opened stay where they are.</p>
        {remove.error ? <p className="m-0 text-[11.5px] text-danger phone:text-[13.5px]">{errorText(remove.error)}</p> : null}
      </div>
    </Dialog>
  )
}
