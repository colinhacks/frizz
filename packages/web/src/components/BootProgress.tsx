import { useEffect, useMemo, useRef, useState, type Ref } from "react"
import { AlertTriangle, Check } from "lucide-react"
import { BOOT_FILL_CREEP_MS, BOOT_FILL_CREEP_SETTLED_MS, BOOT_FILL_FOLLOW_MS, bootNow, bootPhases, type BootPhase, type BootView, type BootViewStep } from "@frizz/shared"
import { LiveDot } from "./LiveDot.tsx"

// WHAT A RESTART OR AN UPDATE IS DOING, ON THE BOARD (2026-11-15). The launcher derives the view
// (server/src/boot-view.ts) and the recovery page draws it in its own inline script
// (server/src/supervisor-pages.ts); this is the same checklist for the board's restart overlay and its
// update button. Every word and number comes from the view, so the three agree: this file only lays
// them out, in the recovery page's rhythm (a 14px mark column, the label with a mono version, a short
// reading at the right, and under a download a bar and a line of bytes, speed and time left).
//
// ON A TOUCH SCREEN the card takes the phone shell's sizes, as the recovery page does (its
// `@media(pointer:coarse)` rules carry the same numbers, and the reason for each): 15px prose under a 17px
// title, the readings a step up, and "Open Frizz now" a thumb's height where it was 28px.

/** The recovery page's sentence under its heading (supervisor-pages.ts RECOVERY_PROGRESS_DETAIL). */
export const BOOT_PROGRESS_DETAIL = "Running threads keep working. The board opens when it is ready."

/** House grammar, two units at most: `24s`, `3m 12s`, `1h 05m` (boot-view.ts formatElapsed). */
export function formatBootElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`
}

// THE COUNTERS KEEP THEIR OWN CLOCK (2026-11-30). A counter used to take each poll's reading, or a new
// anchor from each poll ticked by a 1s interval. A poll lands about a second after the last one plus
// its own round trip, so the counter now and then went from 5s to 7s (seen on a phone during a
// frizz-dev build). Now the first reading fixes when the clock STARTED on this page's clock, later
// readings that agree leave that start alone, and the reading is redrawn every 250ms, which cannot
// step over a whole second however late a timer fires.
//
// A reading can reach the page late but never early, so the start it implies is never earlier than
// the true one. A LATER start is therefore a slow answer and never moves the clock: taking it made the
// count run backwards by however long the answer was held up. Only a reading whose elapsed time went
// DOWN starts the clock over, since within one run each reading is taken after the last.

/** An earlier start closer than this to the held one is poll jitter, and moving to it could skip a second. */
const SAME_START_TOLERANCE_MS = 1500
const TICK_MS = 250

/** When a running clock started on this page's clock, and the launcher's last reading of it. */
export interface ClockAnchor {
  start: number
  elapsedMs: number
}

/**
 * Where a clock that read `elapsedMs` when its answer arrived at `receivedAt` started, given the
 * anchor already held. Within one run the start only ever moves earlier, and only past the jitter.
 */
export function anchorStart(held: ClockAnchor | undefined, elapsedMs: number, receivedAt: number): ClockAnchor {
  const start = receivedAt - elapsedMs
  if (held === undefined || elapsedMs < held.elapsedMs) return { start, elapsedMs }
  return { start: start < held.start - SAME_START_TOLERANCE_MS ? start : held.start, elapsedMs }
}

/** Redraws every 250ms while `on`, and says what time it is. */
function useClock(on: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS)
    return () => window.clearInterval(timer)
  }, [on])
  return on ? Math.max(now, Date.now()) : now
}

/** The view's elapsed reading, counted on this page's clock between polls. */
export function useTickingElapsed(view: BootView | undefined): string | undefined {
  const anchor = useRef<ClockAnchor | undefined>(undefined)
  const base = view?.elapsedMs
  // Anchored per READING, not per render or per object: a view redrawn between polls (useTickingSteps
  // hands out a new one every tick) carries the same old reading, and taking it as new would hold the
  // clock still.
  useMemo(() => {
    anchor.current = base === undefined ? undefined : anchorStart(anchor.current, base, Date.now())
  }, [base])
  const now = useClock(base !== undefined)
  if (base === undefined || anchor.current === undefined) return undefined
  return formatBootElapsed(now - anchor.current.start)
}

/** Each running step's `note`, from the start `starts` holds for it: the pure half of useTickingSteps. */
export function tickSteps(steps: BootViewStep[], starts: ReadonlyMap<string, number>, now: number): BootViewStep[] {
  return steps.map((step) => {
    const start = step.state === "live" ? starts.get(step.key) : undefined
    return start === undefined ? step : { ...step, note: formatBootElapsed(now - start) }
  })
}

/**
 * The view with every running step that carries `elapsedMs` counted up on this page's clock. Steps the
 * launcher reads some other way (a download's percentage) are left as they came.
 */
export function useTickingSteps(view: BootView | undefined): BootView | undefined {
  const anchors = useRef(new Map<string, ClockAnchor>())
  const starts = useMemo(() => {
    const next = new Map<string, ClockAnchor>()
    const receivedAt = Date.now()
    for (const step of view?.steps ?? []) {
      if (step.state === "live" && step.elapsedMs !== undefined)
        next.set(step.key, anchorStart(anchors.current.get(step.key), step.elapsedMs, receivedAt))
    }
    anchors.current = next
    return new Map([...next].map(([key, anchor]) => [key, anchor.start]))
  }, [view])
  const now = useClock(starts.size > 0)
  if (!view || starts.size === 0) return view
  return { ...view, steps: tickSteps(view.steps, starts, now) }
}

/** The mark column's three marks and a hollow ring for what has not started. */
function StepMark({ state }: { state: BootViewStep["state"] }) {
  if (state === "done") return <Check aria-hidden="true" size={12} strokeWidth={3} className="block text-success" />
  if (state === "stalled") return <AlertTriangle aria-hidden="true" size={13} strokeWidth={2.25} className="block text-accent" />
  // The two rings are centred on the line box, whose centre sits below the label's cap band: both read
  // 0.75px low beside a 12.5px sans label (ink-align, 2026-11-30), where the check's own path lands it
  // at 0. `translate` is its own property, so it composes with animate-spin's `transform`.
  if (state === "live") return <span aria-hidden="true" className="block h-[11px] w-[11px] -translate-y-[0.06em] animate-spin rounded-full border-[1.5px] border-accent/25 border-t-accent" />
  return <span aria-hidden="true" className="block h-[7px] w-[7px] -translate-y-[0.06em] rounded-full border-[1.5px] border-muted/55" />
}

const STEP_STATE_WORD: Record<BootViewStep["state"], string> = { done: "done", live: "in progress", stalled: "stalled", todo: "not started" }

/** The checklist, one row per step, keyed so a spinner does not restart on every poll. */
export function BootSteps({ steps, className = "" }: { steps: BootViewStep[]; className?: string }) {
  if (steps.length === 0) return null
  return (
    <ol className={`flex list-none flex-col gap-2 ${className}`}>
      {steps.map((step) => (
        // `boot-step-in` fades a row in as it arrives (styles.css): the launcher adds steps as a boot goes on.
        <li key={step.key} data-step={step.key} data-state={step.state} className="boot-step-in grid grid-cols-[14px_minmax(0,1fr)] items-start gap-x-2.5">
          <span className="flex h-[1.55em] items-center justify-center"><StepMark state={step.state} /></span>
          <div className="min-w-0">
            <div className="flex items-baseline gap-2.5">
              <span className={`min-w-0 ${step.state === "done" ? "text-muted" : step.state === "todo" ? "text-muted/70" : "text-fg"}`}>
                {step.label}
                {step.version ? <> <span className="font-mono text-[11.5px] pointer-coarse:text-[13.5px]">{step.version}</span></> : null}
                <span className="sr-only">, {STEP_STATE_WORD[step.state]}</span>
              </span>
              {step.note ? <span className="ml-auto whitespace-nowrap font-mono text-[11px] tabular-nums text-muted pointer-coarse:text-[12.5px]">{step.note}</span> : null}
            </div>
            {typeof step.fraction === "number" ? (
              <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-fg/[0.09]">
                <b
                  className={`block h-full rounded-full transition-[width] duration-[400ms] ${step.state === "stalled" ? "bg-[color-mix(in_srgb,var(--color-accent)_45%,var(--color-muted))]" : "bg-accent"}`}
                  style={{ width: `${(Math.max(0, Math.min(1, step.fraction)) * 100).toFixed(1)}%` }}
                />
              </div>
            ) : null}
            {step.meta ? (
              <div className={`mt-[5px] font-mono text-[11px] tabular-nums pointer-coarse:text-[12px] ${step.state === "stalled" ? "text-[color-mix(in_srgb,var(--color-accent)_80%,var(--color-muted))]" : "text-muted"}`}>{step.meta}</div>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  )
}

// THE CARD HOLDS ONE HEIGHT (2026-12-05). It drew the checklist itself, and the checklist changed shape all
// through a restart: the page's two rows gave way to the launcher's, the runtimes arrived as rows, a bar and a
// line of bytes grew under a row, the supervisor's status line came and went, and a slow download added a
// callout panel. The card moved four or five times in every run. Now it draws a track of phases chosen on the
// first frame (@frizz/shared bootPhases), the running step in a slot of two fixed lines under it (bootNow),
// and a footer of fixed height that holds the versions or "Open Frizz now". Every step is still listed for a
// screen reader, in the order the launcher sends them.

/**
 * The fills' motion (@frizz/shared, which the recovery page's script takes too). The ready frame is held for
 * READY_BEAT_MS (500ms), in which the usual follow covers only two thirds of the way, so it fills at
 * READY_FOLLOW_MS and the board's last frame shows every phase full.
 */
const FOLLOW_MS = BOOT_FILL_FOLLOW_MS
const READY_FOLLOW_MS = 90
const CREEP_MS = BOOT_FILL_CREEP_MS
const CREEP_SETTLED_MS = BOOT_FILL_CREEP_SETTLED_MS

interface FillState {
  v: number
  base: number
  since: number
  exact?: number
  creep?: [number, number]
}

/**
 * Where a fill heads at `t`: the reading, or a slow approach to the end of the running step's slice, or,
 * with neither (a stalled step), where it already is.
 */
export function fillTarget(state: FillState, t: number): number {
  if (state.exact !== undefined) return state.exact
  if (!state.creep) return state.v
  return state.base + (state.creep[1] - state.base) * (1 - Math.exp(-(t - state.since) / CREEP_MS))
}

/** Whether a fill has stopped moving: at its reading, or held, or at the end of its creep. */
export function fillSettled(state: FillState, t: number): boolean {
  return Math.max(state.v, fillTarget(state, t)) - state.v < 0.0005 && (state.exact !== undefined || !state.creep || t - state.since > CREEP_SETTLED_MS)
}

/**
 * The track: one bar per phase, filled per animation frame so a reading glides in and a step with none
 * keeps moving. A fill never goes backwards within a run; a new set of phases is a new run. The frames
 * run only while a fill is moving, and every new reading (a render) starts them again.
 */
function PhaseTrack({ phases, ready }: { phases: BootPhase[]; ready: boolean }) {
  const fills = useRef<(HTMLElement | null)[]>([])
  const states = useRef<FillState[]>([])
  const follow = useRef(FOLLOW_MS)
  follow.current = ready ? READY_FOLLOW_MS : FOLLOW_MS
  const kick = useRef<() => void>(() => {})
  const run = phases.map((phase) => phase.key).join()
  const heldRun = useRef(run)
  if (heldRun.current !== run) {
    heldRun.current = run
    states.current = []
  }
  const now = typeof performance === "undefined" ? 0 : performance.now()
  phases.forEach((phase, i) => {
    const state = (states.current[i] ??= { v: phase.exact ?? phase.creep?.[0] ?? 0, base: phase.creep?.[0] ?? 0, since: now })
    // A new slice to creep through starts from wherever the fill already is.
    if (phase.exact === undefined && phase.creep && (state.exact !== undefined || state.creep?.[0] !== phase.creep[0] || state.creep?.[1] !== phase.creep[1])) {
      state.base = Math.max(state.v, phase.creep[0])
      state.since = now
    }
    state.exact = phase.exact
    state.creep = phase.creep
  })
  useEffect(() => {
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
    let frame = 0
    let last = 0
    const step = (t: number) => {
      const dt = Math.min(100, t - last)
      last = t
      let moving = false
      states.current.forEach((state, i) => {
        const target = Math.max(state.v, fillTarget(state, t))
        const v = still || target - state.v < 0.0005 ? target : state.v + (target - state.v) * (1 - Math.exp(-dt / follow.current))
        const fill = fills.current[i]
        if (fill && v !== state.v) fill.style.width = `${(v * 100).toFixed(2)}%`
        state.v = v
        if (!fillSettled(state, t)) moving = true
      })
      frame = moving ? requestAnimationFrame(step) : 0
    }
    kick.current = () => {
      if (frame !== 0) return
      last = performance.now()
      frame = requestAnimationFrame(step)
    }
    kick.current()
    return () => {
      cancelAnimationFrame(frame)
      kick.current = () => {}
    }
  }, [])
  // A new reading (a poll that moved a phase, the ready frame) runs the frames until it is reached. Keyed on
  // the reading, not the render: the 500ms poll and the clock's tick render the card with nothing new.
  const reading = `${ready}|${phases.map((phase) => `${phase.key}:${phase.state}:${phase.exact ?? ""}:${phase.creep?.join("-") ?? ""}`).join()}`
  useEffect(() => kick.current(), [reading])
  return (
    // The names switch to their short spelling where four phases share a phone's width.
    <div aria-hidden="true" className="@container mt-4 grid gap-1">
      <div className="grid auto-cols-fr grid-flow-col gap-1">
        {phases.map((phase, i) => (
          <i key={phase.key} data-phase={phase.key} data-state={phase.state} className="relative block h-1 overflow-hidden rounded-full bg-fg/[0.09]">
            <b
              ref={(el) => { fills.current[i] = el }}
              className={`absolute inset-y-0 left-0 overflow-hidden rounded-full transition-colors duration-300 ${ready ? "bg-success" : phase.state === "stalled" ? "bg-[color-mix(in_srgb,var(--color-accent)_45%,var(--color-muted))]" : "bg-accent"} ${phase.state === "live" ? "boot-phase-sheen" : ""}`}
              style={{ width: `${((states.current[i]?.v ?? 0) * 100).toFixed(2)}%` }}
            />
          </i>
        ))}
      </div>
      <div className="grid auto-cols-fr grid-flow-col gap-1 text-[11px] pointer-coarse:text-[12.5px]">
        {phases.map((phase) => (
          <span
            key={phase.key}
            className={`truncate transition-colors duration-200 ${phase.state === "live" || phase.state === "stalled" ? "font-semibold text-fg" : phase.state === "done" ? "text-muted" : "text-muted/65"}`}
          >
            <span className="@max-[22.5rem]:hidden">{phase.label}</span>
            <span className="hidden @max-[22.5rem]:inline">{phase.short}</span>
          </span>
        ))}
      </div>
    </div>
  )
}

/**
 * The running step's mark, set against the slot's label rather than a checklist row's. StepMark's rings carry
 * the checklist's 0.06em lift, which here put them 0.75-1px above the label's cap band (1.17px on a touch
 * screen), and the check sat 0.5px high (0.67px on touch); the warning glyph read 0 (sans, ink-align,
 * 2026-12-04, at 2x and 3x).
 */
const SLOT_MARK_NUDGE: Record<BootViewStep["state"], string> = {
  live: "translate-y-[0.06em]",
  todo: "translate-y-[0.06em]",
  done: "translate-y-[0.04em]",
  stalled: "",
}

/**
 * The running step's second line. A download's reads "212 of 348 MB · 480 KB/s · about 5m left", which a
 * phone's slot cannot hold whole (289px needed, 251px there at 375px), so where the slot is narrow its
 * middle readings drop and the first and last stay: what has arrived and how long is left.
 */
function NowLine({ line }: { line?: string }) {
  const parts = line ? line.split(" · ") : []
  return (
    <>
      {parts.map((part, i) => (
        <span key={i} className={i > 0 && i < parts.length - 1 ? "@max-[18rem]:hidden" : undefined}>
          {i > 0 ? " · " : ""}
          {part}
        </span>
      ))}
    </>
  )
}

/**
 * The restart overlay's card: the title with a live dot and the elapsed clock, the phase track, the running
 * step, and a footer with the versions or "Open Frizz now" when a download is slow or stalled.
 */
export function BootProgressCard({
  view: given,
  cardRef,
  ready = false,
  detail,
  versions,
  onOpenNow,
  openNowError,
  openNowSent = false,
}: {
  view: BootView
  cardRef?: Ref<HTMLDivElement>
  /** The restart is over: a steady dot, the clock stopped, every phase full, and the board on its way. */
  ready?: boolean
  /** A status line from the supervisor, read in the running step's slot while nothing else fills it. */
  detail?: string | null
  /** The version being left and the one coming, for the footer. */
  versions?: { from?: string; to?: string }
  onOpenNow: () => void
  /** The launcher refused the request, in its words. */
  openNowError?: string
  /** The request is on its way; the next poll reports `opening`. */
  openNowSent?: boolean
}) {
  // A build step's reading counts up on this page's clock between polls.
  const view = useTickingSteps(given) ?? given
  // The ready frame's clock is stopped at its last reading; every other frame counts on this page's clock.
  const ticking = useTickingElapsed(ready ? undefined : view)
  const elapsed = ready ? formatBootElapsed(view.elapsedMs) : ticking
  const stalled = view.steps.some((step) => step.state === "stalled")
  // A click waits for the launcher to report `opening`, and shows "Opening" meanwhile, but only while the
  // launcher still offers it: a view with no callout (a launcher gone silent, a download that finished)
  // has nothing to open (pullfrog on #229).
  const opening = view.opening === true || (openNowSent && !openNowError && view.callout !== undefined)
  const offered = view.openNow || opening
  const phases = bootPhases(view, ready)
  const now = bootNow(view, ready, detail)
  const callout = view.callout
  const footnote = callout ? (callout.short ?? callout.lead ?? callout.text) : null
  const from = versions?.from
  const to = versions?.to && versions.to !== from ? versions.to : undefined
  return (
    <div
      ref={cardRef}
      tabIndex={-1}
      // Where the overlay's ModalSurface puts the focus as it opens: on the card, never behind it.
      data-autofocus=""
      data-boot-progress={view.kind}
      data-boot-ready={ready || undefined}
      // `restart-card-in` lifts the card as the overlay fades in (styles.css).
      className="restart-card-in w-[min(28rem,calc(100vw-2rem))] rounded-2xl border border-border-strong bg-elevated p-5 text-left text-[12.5px] leading-[1.55] text-fg shadow-2xl shadow-shadow-ink/60 outline-none pointer-coarse:text-[15px]"
    >
      <h2 className="flex items-baseline gap-2.5 text-[15px] font-semibold tracking-[-0.01em] text-fg pointer-coarse:text-[17px]">
        {/* A baseline-aligned item with no text of its own contributes its border-box BOTTOM as its
            baseline, so the 6px dot's ink center sits 3px above the baseline; `0.5cap` is half the
            resolved font's cap height, which puts it on the cap band's center at any size (the
            recovery page's .dot carries the same correction). Ready turns it steady green in place. */}
        {ready || stalled ? (
          <span aria-hidden="true" className={`block h-1.5 w-1.5 shrink-0 translate-y-[calc(3px_-_0.5cap)] rounded-full ${ready ? "bg-success" : "bg-accent"}`} />
        ) : (
          <LiveDot hue="agent" aria-hidden="true" style={{ transform: "translateY(calc(3px - 0.5cap))" }} />
        )}
        {/* One line whatever the version's length, so a long dev commit label cannot add a row. */}
        <span className="min-w-0 truncate">{view.title}</span>
        {elapsed ? <span className="ml-auto whitespace-nowrap pl-2.5 font-mono text-[11px] font-normal tracking-normal tabular-nums text-muted pointer-coarse:text-[12.5px]">{elapsed}</span> : null}
      </h2>
      <p className="mt-1.5 text-muted">{BOOT_PROGRESS_DETAIL}</p>
      <PhaseTrack phases={phases} ready={ready} />
      {/* Two lines whatever they hold: the step and its reading, then the bytes, the runtimes or the step
          before it. A blank second line keeps its height. */}
      <div data-boot-now className="mt-3.5 grid h-14 grid-cols-[14px_minmax(0,1fr)] content-center gap-x-2.5 rounded-[10px] border border-border bg-panel px-3 pointer-coarse:h-[70px]">
        <span className="flex h-[1.55em] items-center justify-center"><span className={`block ${SLOT_MARK_NUDGE[now.state]}`}><StepMark state={now.state} /></span></span>
        <div className="flex min-w-0 items-baseline gap-2.5">
          <span key={now.label} className="boot-step-in min-w-0 truncate">
            {now.label}
            {now.version ? <> <span className="font-mono text-[11.5px] pointer-coarse:text-[13.5px]">{now.version}</span></> : null}
          </span>
          {now.note ? <span className="ml-auto whitespace-nowrap font-mono text-[11px] tabular-nums text-muted pointer-coarse:text-[12.5px]">{now.note}</span> : null}
        </div>
        <div className={`@container col-start-2 h-[1.5em] truncate font-mono text-[11px] tabular-nums pointer-coarse:text-[12px] ${now.state === "stalled" ? "text-[color-mix(in_srgb,var(--color-accent)_80%,var(--color-muted))]" : "text-muted"}`}>
          {/* A refused "Open Frizz now" reads here until the next click: the footer's line is a screen
              reader's alone on a touch screen, and this slot is always on screen. */}
          {openNowError ? <span aria-live="polite" title={openNowError} className="text-fg">{openNowError}</span> : <NowLine line={now.line} />}
        </div>
      </div>
      {/* Only the supervisor's changing status line is a live region, so a screen reader is not read the
          whole card again on every poll; the alertdialog announces the rest once on open. */}
      {detail?.trim() ? <p aria-live="polite" className="sr-only">{detail.trim()}</p> : null}
      <BootSteps steps={view.steps} className="sr-only" />
      <div className="mt-2.5 flex h-7 items-center gap-2.5 text-[11px] text-muted pointer-coarse:mt-3 pointer-coarse:h-[42px] pointer-coarse:text-[12.5px]">
        {footnote ? (
          // On a touch screen the button takes the row, and the line beside it is the screen reader's alone.
          <span data-boot-callout aria-live="polite" title={callout?.text} className={`min-w-0 truncate ${offered ? "pointer-coarse:sr-only" : ""}`}>
            {callout?.lead && !callout.short ? <b className="font-semibold text-fg">{callout.lead}</b> : footnote}
            {callout ? <span className="sr-only"> {callout.lead ? `${callout.lead} ` : ""}{callout.text}</span> : null}
          </span>
        ) : from ? (
          <span className="min-w-0 truncate font-mono">
            {from}
            {to ? <> <span aria-hidden="true" className="inline-block -translate-y-[0.08em]">→</span><span className="sr-only">to</span> <span className="text-fg">{to}</span></> : null}
          </span>
        ) : null}
        {offered ? (
          <button
            type="button"
            data-open-now
            disabled={opening}
            onClick={onOpenNow}
            className="button-outline ml-auto inline-flex shrink-0 items-center justify-center rounded-md bg-accent-fill px-2.5 py-[5px] text-[11.5px] font-semibold leading-[1.4] text-on-accent outline-none transition-[filter,opacity] hover:brightness-110 disabled:opacity-60 pointer-coarse:ml-0 pointer-coarse:h-[42px] pointer-coarse:flex-1 pointer-coarse:rounded-[9px] pointer-coarse:px-4 pointer-coarse:py-0 pointer-coarse:pb-px pointer-coarse:text-[15px]"
          >
            {opening ? "Opening" : "Open Frizz now"}
          </button>
        ) : null}
      </div>
    </div>
  )
}

/** The part of a download the update button's ring shows: the live step's bar, or none while it has no total. */
export function bootViewFraction(view: BootView): number | undefined {
  const live = view.steps.find((step) => step.state === "live" || step.state === "stalled")
  return live?.fraction
}
