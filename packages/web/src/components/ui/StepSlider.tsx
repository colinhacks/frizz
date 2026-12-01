import { useRef, type KeyboardEvent, type PointerEvent } from "react"

// A SLIDER OVER A FEW NAMED STEPS — the phone model sheet's effort (Low … Ultracode). One track, a dot per
// step, and a filled run up to the thumb, all in `fg`, the app's one "on" (ui/Switch's track). The thumb
// is `fg` too: an `elevated` one, the segmented control's finish, read as a hole punched in the track in
// the dark theme.
//
// HAND-ROLLED, as ui/Switch is: no slider package is a dependency here, and a native range input cannot be
// tapped to a step on iOS (only its thumb drags) or styled into tick dots.
//
// It sits inside a scrolling list, so a press does NOT move it at once. The value moves when the finger
// travels sideways past a slop (a drag), or when it lifts where it landed (a tap, which jumps to the
// nearest step). A vertical pan is the list's: `touch-action: pan-y` hands it to the browser, which cancels
// the pointer, and the value never moved.
//
// A value that is none of the steps (an Antigravity model left on its agent's own level, which agy did not
// name) selects no step: no thumb and no fill, rather than a thumb on the first step the value is not.
// Any tap, drag or key then picks a real step, the first one included.

const SLOP_PX = 6
// The thumb's radius: the track's ends are inset by it, so the thumb at either end stays inside the box.
const THUMB_PX = 26

export function StepSlider<V extends string>({
  steps,
  value,
  onChange,
  label,
  unsetLabel,
  data,
}: {
  steps: readonly { value: V; label: string }[]
  value: V
  onChange: (value: V) => void
  /** The accessible name. */
  label: string
  /** What a screen reader hears while the value is none of the steps. */
  unsetLabel?: string
  data?: Record<string, string | undefined>
}) {
  const trackRef = useRef<HTMLDivElement>(null)
  const gesture = useRef<{ x: number; dragging: boolean } | null>(null)
  // -1 when the value is none of the steps: then nothing is drawn as chosen, and every step is a change.
  const index = steps.findIndex((step) => step.value === value)
  const unset = index < 0
  const last = steps.length - 1
  const fraction = !unset && last > 0 ? index / last : 0

  const stepAt = (clientX: number) => {
    const box = trackRef.current!.getBoundingClientRect()
    const usable = box.width - THUMB_PX
    const ratio = usable > 0 ? (clientX - box.left - THUMB_PX / 2) / usable : 0
    return Math.min(last, Math.max(0, Math.round(ratio * last)))
  }
  const set = (next: number) => {
    if (next !== index) onChange(steps[next]!.value)
  }

  const press = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    gesture.current = { x: event.clientX, dragging: false }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current
    if (!g) return
    if (!g.dragging && Math.abs(event.clientX - g.x) < SLOP_PX) return
    g.dragging = true
    set(stepAt(event.clientX))
  }
  const release = (event: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current
    gesture.current = null
    if (g) set(stepAt(event.clientX))
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next =
      event.key === "ArrowRight" || event.key === "ArrowUp" ? Math.min(last, index + 1)
      : event.key === "ArrowLeft" || event.key === "ArrowDown" ? Math.max(0, index - 1)
      : event.key === "Home" ? 0
      : event.key === "End" ? last
      : -1
    if (next < 0) return
    event.preventDefault()
    set(next)
  }

  // Positions along the inset track: the thumb's center runs from THUMB_PX/2 to width − THUMB_PX/2.
  const at = (f: number) => `calc(${THUMB_PX / 2}px + (100% - ${THUMB_PX}px) * ${f})`
  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={last}
      aria-valuenow={unset ? undefined : index}
      aria-valuetext={unset ? unsetLabel : steps[index]?.label}
      {...data}
      onPointerDown={press}
      onPointerMove={drag}
      onPointerUp={release}
      // A touch iOS takes over for a scroll ends here, never in pointerup: the gesture ends with no step set.
      onPointerCancel={() => (gesture.current = null)}
      onKeyDown={onKeyDown}
      // The focus ring is the thumb's; with no thumb (no step chosen) the track wears it.
      className={`group relative h-[36px] w-full cursor-pointer touch-pan-y select-none rounded-full outline-none ${unset ? "focus-visible:ring-2 focus-visible:ring-focus" : ""}`}
    >
      <div aria-hidden className="absolute inset-x-[13px] top-1/2 h-[4px] -translate-y-1/2 rounded-full bg-border" />
      <div aria-hidden className="absolute left-[13px] top-1/2 h-[4px] -translate-y-1/2 rounded-full bg-fg transition-[width] duration-150 ease-out motion-reduce:transition-none" style={{ width: `calc((100% - ${THUMB_PX}px) * ${fraction})` }} />
      {steps.map((step, i) => (
        <span
          key={step.value}
          aria-hidden
          data-step={step.value}
          className={`absolute top-1/2 size-[6px] -translate-x-1/2 -translate-y-1/2 rounded-full ${i <= index ? "bg-fg" : "bg-muted/45"}`}
          style={{ left: at(last > 0 ? i / last : 0) }}
        />
      ))}
      {!unset && (
        <span
          aria-hidden
          data-step-slider-thumb=""
          className="absolute top-1/2 size-[26px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-fg shadow-[0_1px_4px_rgb(0_0_0/0.3)] transition-[left] duration-150 ease-out group-focus-visible:ring-2 group-focus-visible:ring-focus group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-panel motion-reduce:transition-none"
          style={{ left: at(fraction) }}
        />
      )}
    </div>
  )
}
