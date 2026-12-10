import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react"
import { onRadioKey, radioTabIndex } from "../../lib/radioKeys.ts"
import { AppLink } from "../AppLink.tsx"

// THE APP'S ONE SEGMENTED CONTROL: a few choices side by side, all on screen at once, the chosen one
// lifted on a raised thumb that slides between them. Settings (Theme, Queue order) and the GitHub picker's
// Issues | PRs and sort draw this one component. Until 2026-12-01 they were two: Settings' inset track
// with a sliding thumb, and a bordered panel-2 box in the GitHub picker, each a different height, radius
// and fill.
//
// - `layout="equal"` gives every segment one column, so the thumb is one column wide whatever the labels.
//   `layout="fit"` sizes each segment to its label and shares out the spare width, for labels as uneven as
//   "Recent" and "Reactions". Either way the thumb is MEASURED from the chosen segment's box, so it lands
//   on it in any font and at any width, and follows it when the track resizes.
// - Keyboard: one Tab stop, the chosen segment; the arrows, Home and End move the choice, as a native radio
//   group does (lib/radioKeys.ts).
// - The frame is `inset-ring inset-ring-border`. Never `ring-1 ring-inset ring-border` here: this theme has
//   a color named `inset`, so `ring-inset` would also set the ring's COLOR to the track's own fill.
// - `size`: "sm" is the desktop's 24px segment at 12px, "md" the phone's 28px at 13px with a 44px target,
//   and "auto" is "sm" under a fine pointer and "md" under a touch one.
// - An option with an `href` is a view with an address of its own, so its segment is a link to it (AGENTS.md
//   § A control that changes the URL is a link): a plain tap picks it in place, a long-press opens it in a new
//   tab. A `count` is drawn muted after the label, as the phone's Threads | Questions switch counts each view.

export type SegmentedOption<V extends string> = { value: V; label: string; count?: number; href?: string; data?: Record<string, string | undefined> }

const SIZE = {
  sm: "h-6 text-[12px]",
  md: "h-7 text-[13px] after:absolute after:inset-x-0 after:-inset-y-2 after:content-['']",
  auto: "h-6 text-[12px] pointer-coarse:h-7 pointer-coarse:text-[13px] pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2 pointer-coarse:after:content-['']",
} as const
// A fitted segment's spare width is shared out on top of its padding, so the padding is only the floor.
const PAD = {
  equal: { sm: "px-2.5", md: "px-[11px]", auto: "px-2.5 pointer-coarse:px-[11px]" },
  fit: { sm: "px-2.5", md: "px-2", auto: "px-2.5" },
} as const

export function SegmentedControl<V extends string>({
  value,
  options,
  onChange,
  label,
  size = "sm",
  layout = "equal",
  className = "",
}: {
  value: V
  options: readonly SegmentedOption<V>[]
  onChange: (value: V) => void
  /** The group's accessible name. */
  label: string
  size?: keyof typeof SIZE
  layout?: "equal" | "fit"
  className?: string
}) {
  const trackRef = useRef<HTMLDivElement>(null)
  const index = options.findIndex((o) => o.value === value)
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null)

  useLayoutEffect(() => {
    const track = trackRef.current
    if (!track) return
    const measure = () => {
      const chosen = track.querySelector<HTMLElement>("[data-segment][data-on]")
      setThumb(chosen ? { left: chosen.offsetLeft, width: chosen.offsetWidth } : null)
    }
    measure()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(measure)
    observer.observe(track)
    for (const segment of track.querySelectorAll("[data-segment]")) observer.observe(segment)
    return () => observer.disconnect()
  }, [index, options.length, options.map((o) => `${o.label}${o.count ?? ""}`).join("\n")])

  return (
    <div
      ref={trackRef}
      role="radiogroup"
      aria-label={label}
      data-segmented-control=""
      className={`relative shrink-0 rounded-[9px] bg-inset p-0.5 inset-ring inset-ring-border ${layout === "equal" ? "grid" : "flex"} ${className}`}
      style={layout === "equal" ? { gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` } : undefined}
    >
      {thumb && (
        <span
          aria-hidden
          data-segment-thumb=""
          className="absolute bottom-0.5 left-0 top-0.5 rounded-[7px] bg-elevated shadow-[0_1px_3px_rgb(0_0_0/0.18)] ring-1 ring-border-strong/70 transition-[transform,width] duration-[250ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"
          style={{ width: thumb.width, transform: `translateX(${thumb.left}px)` }}
        />
      )}
      {options.map((o, i) => {
        const on = i === index
        const segment = {
          role: "radio",
          "aria-checked": on,
          "aria-label": o.count === undefined ? undefined : `${o.label}, ${o.count}`,
          tabIndex: radioTabIndex(i, index),
          "data-segment": "",
          "data-on": on ? "" : undefined,
          ...o.data,
          onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
            // Space picks a radio. A button does that by itself; a link does not.
            if (o.href && event.key === " ") {
              event.preventDefault()
              onChange(o.value)
              return
            }
            onRadioKey(event, i, {
              count: options.length,
              pick: (next) => onChange(options[next]!.value),
              focus: (next) => trackRef.current?.querySelectorAll<HTMLElement>("[data-segment]")[next]?.focus(),
            })
          },
          className: `relative ${o.count === undefined && !o.href ? "" : "flex items-center justify-center gap-1.5"} whitespace-nowrap rounded-[7px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus ${
            layout === "fit" ? "flex-auto" : ""
          } ${on ? "text-fg" : "text-muted hover:text-fg"} ${SIZE[size]} ${PAD[layout][size]}`,
        }
        const body = (
          <>
            {o.label}
            {o.count === undefined ? null : <span className="font-normal tabular-nums text-muted">{o.count}</span>}
          </>
        )
        return o.href ? (
          <AppLink key={o.value} {...segment} href={o.href} onNavigate={() => onChange(o.value)}>
            {body}
          </AppLink>
        ) : (
          <button key={o.value} type="button" {...segment} onClick={() => onChange(o.value)}>
            {body}
          </button>
        )
      })}
    </div>
  )
}
