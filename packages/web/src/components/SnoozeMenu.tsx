import { createContext, memo, useCallback, useContext, useId, useMemo, useRef, useState, type ReactNode } from "react"
import { AlarmClock, AlarmClockOff, ChevronDown, Loader2 } from "lucide-react"
import { SNOOZE_PROMPT_MAX, standingSnooze, type ThreadSnooze, type ThreadView } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import {
  DEFAULT_SNOOZE_PRESET,
  SNOOZE_PRESETS,
  activitySnoozeRow,
  formatSnoozeWake,
  indefiniteSnoozeRow,
  localDateTimeInputValue,
  parseLocalSnooze,
  sameSnooze,
  shownSnooze,
  snoozePresetInstant,
  snoozeState,
  type ActivitySnoozeRow,
} from "../lib/snooze.ts"
import { HEADER_ICON_CLASS } from "../lib/headerIcon.ts"
import { SheetPresence } from "../lib/sheetMotion.tsx"
import { showToast } from "../store.ts"
import { boxKey, shouldSubmitStagedEnter } from "../lib/composerKeyboard.ts"
import { Dialog } from "./ui/Dialog.tsx"
import { Menu, MenuContent, MenuItem, MenuItemIcon, MenuSeparator, MenuTrigger } from "./ui/Menu.tsx"
import { Tooltip } from "./Tooltip.tsx"
import { sameFields, sameProps } from "../lib/sameWhileEqual.ts"

// THE SNOOZE VERB: an alarm clock in the thread header's action strip whose click opens every preset.
//
// It was a split button in the lifecycle footer until 2026-10-05 — "Snooze 1d" plus a chevron — whose
// one-click half relabelled itself to whatever was picked last (`prefs.snoozePreset`), so the same
// click parked a thread for a different span depending on what you did on some other card yesterday
// (maintainer). The menu has no default to drift: every click
// lists every preset, each with the moment it would bring the thread back. The phone's ⋯ sheet lists
// the same presets; swiping a phone board row further left scrubs hourly through 1w (lib/swipeSnooze.ts).
//
// The clock is AMBER while a snooze is armed — the goal mark's "something is set" tone — so the verb is
// also the presence marker the footer's grey alarm glyph used to be: a thread opened with a bump armed
// for Friday says so in its header, and the menu then leads with when it wakes and Wake now.
//
// Two rows are not a clock, and sit under the clock times. "Until activity" (2026-10-19) is the resting card's
// event-snooze offered on any rested thread — back at its next rest — greyed out, with the reason on hover,
// where nothing but a person could end it (lib/snooze.ts activitySnoozeRow). "Indefinitely" (2026-12-23) has no
// end of its own and is offered on every rested thread: it goes to the top of Snoozed until its human wakes it
// or something new needs them. Armed, each takes the same amber clock and the same Wake now, which clears
// whichever snooze stands.
//
// IT RENDERS ONLY WHEN WHAT IT DRAWS OR ACTS ON CHANGES (2026-12-18). A running thread gets several board
// deltas a second (its last line, its activity time), and the header re-renders for each; the menu took
// every one with it, about eleven Radix components a time, and was the most Radix the pane drew while
// nobody touched anything. It reads the thread's fields in SNOOZE_MENU_FIELDS alone, which is its prop's
// type, so a field it starts to read and the list leaves out is a type error, not a stale menu. Its
// `onSnoozed` is held by its header (lib/heldCallback.ts useHeldCallback).
//
// WHAT IT SAYS OF THE SNOOZE COMES IN AS PROPS (snoozeMenuState): the snooze still standing, and the words
// for it, which name when a clock wakes. A snooze whose time has passed is no snooze, with no field changing (a bump keeps
// its deadline on the board until its wake has run), so a comparison or a field list cannot see it; the
// parent works these out as it renders, and the memo compares the answers. The thread's `snooze` is not in
// SNOOZE_MENU_FIELDS, so the menu cannot read it any other way.
//
// THE SAME TIMES HANG OFF THE AWAITING CARD'S SNOOZE (SnoozeCaret, 2026-12-22): one list of rows
// (SnoozeRows), one set of calls (useSnoozeActions) and one custom dialog (CustomSnoozeProvider), so what the
// two menus offer and what a pick does cannot drift.
//
// …AND THE MENU READS THE CLOCK AGAIN EACH TIME IT RENDERS, from the snooze it was handed. The props are
// what the parent read at the last delta, and opening the menu is a render with no delta: a deadline that
// passed since, or a midnight that turned tomorrow's wake into today's, would otherwise open on the old
// answer, offering Wake now for a snooze that is over or naming the wrong day, until the next delta came.
// `snoozeWords` is the memo's alone: it tells the memo the words changed at a delta (2026-12-18).
export const SNOOZE_MENU_FIELDS = ["id", "sessionId", "runtime", "wakesOnItsOwn"] as const
type SnoozeMenuProps = {
  thread: Pick<ThreadView, (typeof SNOOZE_MENU_FIELDS)[number]>
  onSnoozed?: () => void
} & SnoozeMenuState

/** What the snooze menu says of the thread's snooze, worked out by its parent at every render (see above). */
export type SnoozeMenuState = { snooze: ThreadSnooze | undefined; snoozeWords: string | undefined }
export function snoozeMenuState(thread: Pick<ThreadView, "snooze" | "runtime" | "wakesOnItsOwn">): SnoozeMenuState {
  const snooze = shownSnooze(thread)
  return { snooze, snoozeWords: snooze && snoozeState(snooze) }
}

// ---- WHAT A PICK DOES ------------------------------------------------------------------------------

/** How the surface leaves a thread that was just snoozed. With `onSnoozeCancel` it leaves on the click and
 *  comes back if the server declines (the awaiting card, which moves the pane on at once); without it, it
 *  leaves when the snooze has landed (the header, the custom dialog). */
export interface SnoozeExit {
  onSnoozed?: () => void
  onSnoozeCancel?: () => void
}

/** The parks, with their toasts and the surface's exit. Each resolves to what went wrong, or null. */
export function useSnoozeActions(thread: Pick<ThreadView, "id" | "sessionId">, { onSnoozed, onSnoozeCancel }: SnoozeExit) {
  const [busy, setBusy] = useState(false)
  const at = { slug: thread.id, sessionId: thread.sessionId ?? "" }
  async function run(call: () => Promise<unknown>, done: string, leaves: boolean): Promise<string | null> {
    const early = leaves && onSnoozeCancel !== undefined
    setBusy(true)
    if (early) onSnoozed?.()
    try {
      await call()
      showToast(done)
      if (leaves && !early) onSnoozed?.()
      return null
    } catch (error) {
      if (early) onSnoozeCancel?.()
      const message = error instanceof Error ? error.message : "Snooze failed"
      showToast(message.slice(0, 100))
      return message
    } finally {
      setBusy(false)
    }
  }
  return {
    busy,
    // The event-snooze: hidden until the thread's next rest. The server refuses it where nothing can wake the
    // thread, and it replaces a clock snooze rather than stacking on one.
    untilActivity: () => run(() => rpc.snoozeAwaitingBackground(at), "Snoozed until activity", true),
    // The park with no end of its own, on any rested thread. It ends when its human wakes the thread, or when
    // something new needs them (server thread-snooze.ts).
    indefinitely: () => run(() => rpc.snoozeIndefinitely(at), "Snoozed indefinitely", true),
    // `bump` is what upgrades a park into a scheduled BUMP: the server arms a durable wake that resumes this
    // thread with exactly that text at `until`. null keeps the historical reminder behavior.
    until: (until: string, bump: string | null = null) =>
      run(() => rpc.setThreadSnooze({ ...at, until, prompt: bump }), `${bump ? "Bump scheduled" : "Snoozed"} · ${formatSnoozeWake(until)}`, true),
    // Clears whichever park stands, and leaves the reader where they are.
    wake: () => run(() => rpc.setThreadSnooze({ ...at, until: null, prompt: null }), "Snooze cleared", false),
  }
}

// ---- THE ROWS --------------------------------------------------------------------------------------

/** A row that is not a clock time, under the same alarm clock as the times. Greyed out where it is not offered,
 *  with the reason on HOVER only. The icon is drawn inside the hover target, not in MenuItem's own slot, and
 *  the target takes back the item's padding, so the whole row answers the pointer rather than the words alone. */
function ParkRow({ label, row, dataAttr, onSelect }: {
  label: string
  row: ActivitySnoozeRow
  dataAttr: "data-snooze-activity" | "data-snooze-indefinitely"
  onSelect: () => void
}) {
  return (
    <MenuItem onSelect={onSelect} disabled={!row.enabled}>
      <Tooltip label={row.enabled ? "" : row.reason} side="left" disabled={row.enabled}>
        <span {...{ [dataAttr]: "" }} className="-mx-2.5 -my-1.5 flex min-w-0 flex-1 items-center gap-2 px-2.5 py-1.5">
          <MenuItemIcon><AlarmClock size={12} /></MenuItemIcon>
          <span>{label}</span>
        </span>
      </Tooltip>
    </MenuItem>
  )
}

/** The rows of every snooze menu. Mounted by the menu opening, so each wake time, and whether "Until
 *  activity" is offered, is read at the moment the row is. */
function SnoozeRows({ thread, actions, onCustom }: {
  thread: Pick<ThreadView, "runtime" | "wakesOnItsOwn">
  actions: ReturnType<typeof useSnoozeActions>
  onCustom: () => void
}) {
  return (
    <>
      {SNOOZE_PRESETS.map((preset) => {
        const wake = formatSnoozeWake(snoozePresetInstant(preset.value))
        const tomorrow = preset.value === "tomorrow"
        return (
          <MenuItem key={preset.value} onSelect={() => void actions.until(snoozePresetInstant(preset.value))} icon={<AlarmClock size={12} />}>
            <span data-snooze-preset={preset.value} className="flex min-w-0 flex-1 items-center justify-between gap-6">
              <span>{tomorrow ? "Tomorrow" : preset.label}</span>
              <span className="text-[10.5px] text-muted-55">{tomorrow ? wake.replace(/^Tomorrow at /, "") : wake}</span>
            </span>
          </MenuItem>
        )
      })}
      {/* UNDER THE CLOCK TIMES (2026-10-19), and greyed out where nothing but a person could end it: a thread told
          to come back on activity that cannot happen would be lost lower down the band. "Indefinitely" makes no such
          promise, and keeps its threads at the top where they are found (2026-12-23). */}
      <ParkRow label="Until activity" row={activitySnoozeRow(thread)} dataAttr="data-snooze-activity" onSelect={() => void actions.untilActivity()} />
      <ParkRow label="Indefinitely" row={indefiniteSnoozeRow(thread)} dataAttr="data-snooze-indefinitely" onSelect={() => void actions.indefinitely()} />
      <MenuSeparator />
      <MenuItem onSelect={onCustom}><span data-snooze-custom>Custom time &amp; prompt…</span></MenuItem>
    </>
  )
}

// ---- THE HEADER'S ALARM CLOCK ----------------------------------------------------------------------

export const SnoozeMenu = memo(function SnoozeMenu({ thread, onSnoozed, snooze: handed }: SnoozeMenuProps) {
  const snooze = standingSnooze({ snooze: handed })
  const actions = useSnoozeActions(thread, { onSnoozed })
  const openCustom = useContext(CustomSnoozeContext)
  const [open, setOpen] = useState(false)
  // Closing the menu hands focus back to the clock, and the tooltip opens on focus — where it then takes
  // the next Escape for itself, so on /full one Escape closed the menu and the second only closed a
  // tooltip nobody asked for, instead of leaving fullscreen. It stays quiet until focus or the pointer
  // leaves the clock; focus itself still returns, which is the menu's keyboard contract.
  const [tooltipQuiet, setTooltipQuiet] = useState(false)
  const armed = snooze !== undefined
  // A clock comes in two shapes: a plain park only re-surfaces the card, while one with a prompt resumes the
  // agent with that text — so naming the follow-up IS the detail.
  const prompt = snooze?.kind === "until" ? snooze.prompt?.trim() : undefined
  const state = !snooze ? null
    : snooze.kind === "until" && prompt ? `Bumps ${formatSnoozeWake(snooze.until)}`
    : snoozeState(snooze)
  const label = state ? (prompt ? `${state}\n${prompt}` : state) : "Snooze"

  return (
    <Menu
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setTooltipQuiet(true)
      }}
    >
      {/* The tooltip stands down while the menu is open: the menu's own first line already says it. */}
      <Tooltip label={label} multiline={Boolean(prompt)} disabled={open || tooltipQuiet}>
        <MenuTrigger asChild>
          <button
            type="button"
            disabled={actions.busy}
            data-snooze-menu
            data-snoozed={armed ? "true" : "false"}
            aria-label={state ?? "Snooze"}
            // The armed follow-up is the tooltip's second line; a screen reader hears it here, since the
            // name stays the short state that the menu's own first line repeats.
            aria-description={prompt}
            // Focus must not leave the composer: same discipline as every other header verb.
            onMouseDown={(event) => event.preventDefault()}
            onBlur={() => setTooltipQuiet(false)}
            onPointerLeave={() => setTooltipQuiet(false)}
            className={`${armed ? HEADER_ICON_CLASS.replace(/(^| )text-muted( |$)/, "$1text-attention-90$2") : HEADER_ICON_CLASS} ${open ? "bg-panel-2" : ""}`}
          >
            {actions.busy ? <Loader2 size={14} strokeWidth={2} className="animate-spin" /> : <AlarmClock size={14} strokeWidth={2} />}
          </button>
        </MenuTrigger>
      </Tooltip>
      <MenuContent align="end">
        <div className="px-2.5 pb-1 pt-1.5 text-[11px] text-muted-60">{state ?? "Snooze"}</div>
        {armed && (
          <>
            <MenuItem onSelect={() => void actions.wake()} icon={<AlarmClockOff size={12} />}>Wake now</MenuItem>
            <MenuSeparator />
          </>
        )}
        <SnoozeRows thread={thread} actions={actions} onCustom={() => openCustom(thread.id, onSnoozed)} />
      </MenuContent>
    </Menu>
  )
}, sameProps<SnoozeMenuProps>({ thread: sameFields(SNOOZE_MENU_FIELDS), onSnoozed: Object.is, snooze: sameSnooze, snoozeWords: Object.is }))

// ---- THE AWAITING CARD'S CARET ---------------------------------------------------------------------

/** The right half of the awaiting card's Snooze (AwaitingBackgroundCard AwaitingSnooze): the header menu's
 *  rows, one click from the button they qualify (maintainer 2026-12-22). No first line and no Wake now: the
 *  button beside it says Snooze, and a thread already parked draws another card here. */
export function SnoozeCaret({ thread, actions, onSnoozed, className }: {
  thread: Pick<ThreadView, "id" | "runtime" | "wakesOnItsOwn">
  actions: ReturnType<typeof useSnoozeActions>
  onSnoozed?: () => void
  className: string
}) {
  const openCustom = useContext(CustomSnoozeContext)
  const caret = useRef<HTMLButtonElement>(null)
  const [inset, setInset] = useState(0)
  return (
    // The menu hangs from the whole button's left edge, not the caret's.
    <Menu onOpenChange={(open) => { if (open) setInset(caret.current?.offsetLeft ?? 0) }}>
      <MenuTrigger
        ref={caret}
        type="button"
        data-snooze-caret
        aria-label="More snooze options"
        disabled={actions.busy}
        onMouseDown={(event) => event.preventDefault()}
        className={className}
      >
        <ChevronDown aria-hidden size={12} strokeWidth={2.25} />
      </MenuTrigger>
      <MenuContent align="start" alignOffset={-inset}>
        <SnoozeRows thread={thread} actions={actions} onCustom={() => openCustom(thread.id, onSnoozed)} />
      </MenuContent>
    </Menu>
  )
}

// ---- THE CUSTOM TIME AND PROMPT --------------------------------------------------------------------

type OpenCustomSnooze = (slug: string, onSnoozed?: () => void) => void
const CustomSnoozeContext = createContext<OpenCustomSnooze>(() => {})

/** THE CUSTOM DIALOG BELONGS TO THE THREAD'S SURFACE (ThreadSurface), not to the menu that opens it. The
 *  awaiting card leaves the page when the work it waits on comes back, which is the moment a prompt is likely
 *  being typed for it, and a dialog the card held went with it, words and all. */
export function CustomSnoozeProvider({ thread, children }: { thread: ThreadView | undefined; children: ReactNode }) {
  const [asked, setAsked] = useState<{ slug: string; onSnoozed?: () => void } | null>(null)
  const open = useCallback<OpenCustomSnooze>((slug, onSnoozed) => setAsked({ slug, onSnoozed }), [])
  return (
    <CustomSnoozeContext.Provider value={open}>
      {children}
      <SheetPresence>
        {asked && thread?.id === asked.slug && <CustomSnoozeDialog thread={thread} onSnoozed={asked.onSnoozed} onClose={() => setAsked(null)} />}
      </SheetPresence>
    </CustomSnoozeContext.Provider>
  )
}

function CustomSnoozeDialog({ thread, onSnoozed, onClose }: { thread: ThreadView; onSnoozed?: () => void; onClose: () => void }) {
  const actions = useSnoozeActions(thread, { onSnoozed })
  // An existing clock re-opens as itself so editing the follow-up never silently moves the deadline;
  // otherwise the dialog starts a day out.
  const [clock] = useState(() => { const snooze = standingSnooze(thread); return snooze?.kind === "until" ? snooze : undefined })
  const [customValue, setCustomValue] = useState(() => localDateTimeInputValue(new Date(clock?.until ?? snoozePresetInstant(DEFAULT_SNOOZE_PRESET))))
  const [promptValue, setPromptValue] = useState(clock?.prompt ?? "")
  const [customError, setCustomError] = useState("")
  const customInputId = useId()
  const promptInputId = useId()
  const customFormId = useId()
  const minCustom = useMemo(() => localDateTimeInputValue(new Date(Date.now() + 60_000)), [])

  async function submitCustom() {
    const parsed = parseLocalSnooze(customValue)
    if (!parsed.ok) return setCustomError(parsed.message)
    const bump = promptValue.trim()
    if (bump.length > SNOOZE_PROMPT_MAX) return setCustomError(`Prompt is too long (${bump.length}/${SNOOZE_PROMPT_MAX})`)
    const failure = await actions.until(parsed.until, bump || null)
    if (failure) setCustomError(failure)
    else onClose()
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !actions.busy) onClose()
      }}
      title="Snooze thread"
      className="w-[360px] max-w-[92vw]"
      footer={
        <button
          type="submit"
          form={customFormId}
          data-dialog-default
          disabled={actions.busy}
          className="button-outline flex items-center gap-1.5 rounded-md bg-fg px-3 py-1.5 text-[12px] font-medium text-bg outline-none transition-opacity hover:opacity-90 disabled:opacity-45"
        >
          {actions.busy && <Loader2 size={12} className="animate-spin" />}
          {promptValue.trim() ? "Snooze & bump" : "Snooze"}
        </button>
      }
    >
      <form
        id={customFormId}
        className="flex flex-col gap-2.5 p-4"
        onSubmit={(event) => {
          event.preventDefault()
          void submitCustom()
        }}
      >
        <label htmlFor={customInputId} className="text-[11px] font-medium text-muted">
          Wake at this local time
        </label>
        <input
          id={customInputId}
          type="datetime-local"
          required
          min={minCustom}
          value={customValue}
          onChange={(event) => {
            setCustomValue(event.target.value)
            setCustomError("")
          }}
          className="w-full rounded-md border border-border bg-bg px-2.5 py-2 text-[13px] text-fg outline-none focus:border-accent"
        />
        <p className="text-[10.5px] text-muted-65">
          Stored as an exact instant; shown here in your browser’s local time zone.
        </p>
        <label htmlFor={promptInputId} className="mt-1 text-[11px] font-medium text-muted">
          Then send this prompt <span className="font-normal text-muted-55">(optional)</span>
        </label>
        {/* The prompt is the difference between a reminder and a scheduled bump, so the field is
            focused: the dialog exists to write one, and the time above already carries a sane default. */}
        <textarea
          id={promptInputId}
          data-1p-ignore
          autoFocus
          rows={3}
          maxLength={SNOOZE_PROMPT_MAX}
          placeholder="e.g. Check whether CI went green and land it if so."
          value={promptValue}
          onChange={(event) => {
            setPromptValue(event.target.value)
            setCustomError("")
          }}
          onKeyDown={(event) => {
            // Enter (or ⌘/Ctrl-Enter) submits from inside the textarea; Shift/Option-Enter make the
            // newline — the three Enter keys every box shares (2026-08-26).
            if (shouldSubmitStagedEnter(boxKey(event))) {
              event.preventDefault()
              void submitCustom()
            }
          }}
          className="w-full resize-y rounded-md border border-border bg-bg px-2.5 py-2 text-[13px] leading-5 text-fg outline-none placeholder:text-muted-40 focus:border-accent"
        />
        <p className="min-h-4 text-[10.5px] text-muted-65">
          {promptValue.trim()
            ? "Frizz will resume this thread with the prompt at the wake time."
            : "Leave empty to just bring the card back to your queue."}
        </p>
        {customError && <p role="alert" className="text-[11px] text-danger">{customError}</p>}
      </form>
    </Dialog>
  )
}
