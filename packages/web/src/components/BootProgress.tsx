import { useEffect, useMemo, useRef, useState, type Ref } from "react"
import { AlertTriangle, Check } from "lucide-react"
import type { BootView, BootViewStep } from "@frizz/shared"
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
/** The sentence once the restart is over, for the beat before the page reloads (PageFrame READY_BEAT_MS). */
export const BOOT_READY_DETAIL = "Opening the board…"

/**
 * The height of what `ref` holds, followed as it changes, so a wrapper can animate to it: a card whose
 * checklist grows a row slides to its new height rather than jumping. Undefined until first measured,
 * which leaves the wrapper at its natural height on the first frame.
 */
function useFollowedHeight(): [Ref<HTMLDivElement>, number | undefined] {
  const ref = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState<number | undefined>(undefined)
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => setHeight(el.offsetHeight))
    observer.observe(el)
    setHeight(el.offsetHeight)
    return () => observer.disconnect()
  }, [])
  return [ref, height]
}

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
  if (state === "stalled") return <AlertTriangle aria-hidden="true" size={13} strokeWidth={2.25} className="block text-attention" />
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
                  className={`block h-full rounded-full transition-[width] duration-[400ms] ${step.state === "stalled" ? "bg-[color-mix(in_srgb,var(--color-attention)_45%,var(--color-muted))]" : "bg-accent"}`}
                  style={{ width: `${(Math.max(0, Math.min(1, step.fraction)) * 100).toFixed(1)}%` }}
                />
              </div>
            ) : null}
            {step.meta ? (
              <div className={`mt-[5px] font-mono text-[11px] tabular-nums pointer-coarse:text-[12px] ${step.state === "stalled" ? "text-[color-mix(in_srgb,var(--color-attention)_80%,var(--color-muted))]" : "text-muted"}`}>{step.meta}</div>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  )
}

/**
 * The restart overlay's card while the launcher reports progress: the title with a live dot and the
 * elapsed clock, the checklist, and — when a download is slow or stalled — the callout that offers to
 * open the board without it.
 */
export function BootProgressCard({
  view,
  cardRef,
  ready = false,
  detail,
  onOpenNow,
  openNowError,
  openNowSent = false,
}: {
  view: BootView
  cardRef?: Ref<HTMLDivElement>
  /** The restart is over: a check instead of the live dot, the clock stopped, and the board on its way. */
  ready?: boolean
  /** A status line from the supervisor, under the sentence. */
  detail?: string | null
  onOpenNow: () => void
  /** The launcher refused the request, in its words. */
  openNowError?: string
  /** The request is on its way; the next poll reports `opening`. */
  openNowSent?: boolean
}) {
  // The ready frame's clock is stopped at its last reading; every other frame counts on this page's clock.
  const ticking = useTickingElapsed(ready ? undefined : view)
  const elapsed = ready ? formatBootElapsed(view.elapsedMs) : ticking
  const [contentRef, contentHeight] = useFollowedHeight()
  const stalled = view.steps.some((step) => step.state === "stalled")
  const opening = view.opening === true || (openNowSent && !openNowError)
  const callout = view.callout
  return (
    <div
      ref={cardRef}
      tabIndex={-1}
      // Where the overlay's ModalSurface puts the focus as it opens: on the card, never behind it.
      data-autofocus=""
      data-boot-progress={view.kind}
      // 28rem, two over the plain restart card: the sentence under the title fits one line, and a
      // download's line of bytes, speed and time left fits beside nothing.
      data-boot-ready={ready || undefined}
      // `restart-card-in` lifts the card as the overlay fades in (styles.css).
      className="restart-card-in w-[min(28rem,calc(100vw-2rem))] rounded-2xl border border-border-strong bg-elevated p-5 text-left text-[12.5px] leading-[1.55] text-fg shadow-2xl shadow-shadow-ink/60 outline-none pointer-coarse:text-[15px]"
    >
      {/* The card slides to its new height as rows arrive and leave, instead of jumping. The clip that
          hides a growing row until the height catches up stands 4px out to each side (`-mx-1 px-1`), so
          the title's live dot keeps the 2px halo it pulses at the content's left edge. */}
      <div style={contentHeight === undefined ? undefined : { height: contentHeight }} className="-mx-1 overflow-hidden px-1 transition-[height] duration-200 ease-out motion-reduce:transition-none">
      <div ref={contentRef}>
      <h2 className="flex items-baseline gap-2.5 text-[15px] font-semibold tracking-[-0.01em] text-fg pointer-coarse:text-[17px]">
        {/* A baseline-aligned item with no text of its own contributes its border-box BOTTOM as its
            baseline, so the 6px dot's ink centre sits 3px above the baseline; `0.5cap` is half the
            resolved font's cap height, which puts it on the cap band's centre at any size (the
            recovery page's .dot carries the same correction). */}
        {/* Ready turns the live dot steady green, in the same place, so the title does not move on the last
            frame (a check mark there was wider than the dot and pushed the title along). */}
        {ready || stalled ? (
          <span aria-hidden="true" className={`block h-1.5 w-1.5 shrink-0 translate-y-[calc(3px_-_0.5cap)] rounded-full ${ready ? "bg-success" : "bg-attention"}`} />
        ) : (
          <LiveDot hue="agent" aria-hidden="true" style={{ transform: "translateY(calc(3px - 0.5cap))" }} />
        )}
        <span className="min-w-0">{view.title}</span>
        {elapsed ? <span className="ml-auto whitespace-nowrap pl-2.5 font-mono text-[11px] font-normal tracking-normal tabular-nums text-muted pointer-coarse:text-[12.5px]">{elapsed}</span> : null}
      </h2>
      <p className="mt-1.5 text-muted">{ready ? BOOT_READY_DETAIL : BOOT_PROGRESS_DETAIL}</p>
      {/* Only the supervisor's changing status line is a live region, so a screen reader is not read the
          whole card again on every poll; the alertdialog announces the rest once on open. */}
      {detail ? <p aria-live="polite" className="mt-1 text-[11.5px] leading-relaxed text-muted-80 pointer-coarse:text-[13px]">{detail}</p> : null}
      <BootSteps steps={view.steps} className="mt-3 border-t border-border pt-[11px]" />
      {callout || openNowError ? (
        <div data-boot-callout className="mt-3.5 rounded-[9px] border border-[color-mix(in_srgb,var(--color-accent)_22%,var(--color-border))] bg-panel px-3 pb-3 pt-[11px]">
          <p aria-live="polite" className="text-[12px] leading-[1.55] text-muted pointer-coarse:text-[14px]">
            {openNowError ?? (
              <>
                {callout?.lead ? <b className="font-semibold text-fg">{callout.lead} </b> : null}
                {callout?.text}
              </>
            )}
          </p>
          {view.openNow || opening ? (
            <div className="mt-2.5 flex">
              <button
                type="button"
                data-open-now
                disabled={opening}
                onClick={onOpenNow}
                className="button-outline inline-flex items-center rounded-md bg-accent-fill px-2.5 py-[5px] text-[11.5px] font-semibold leading-[1.4] text-on-accent outline-none transition-[filter,opacity] hover:brightness-110 disabled:opacity-60 pointer-coarse:min-h-[42px] pointer-coarse:rounded-[9px] pointer-coarse:px-4 pointer-coarse:py-0 pointer-coarse:text-[15px]"
              >
                {opening ? "Opening" : "Open Frizz now"}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      </div>
      </div>
    </div>
  )
}

/** The part of a download the update button's ring shows: the live step's bar, or none while it has no total. */
export function bootViewFraction(view: BootView): number | undefined {
  const live = view.steps.find((step) => step.state === "live" || step.state === "stalled")
  return live?.fraction
}
