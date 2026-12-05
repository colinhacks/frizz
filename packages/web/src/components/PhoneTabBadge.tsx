import { useLayoutEffect, useRef, useState } from "react"
import { prefersReducedMotion } from "../lib/rowMotion.ts"

// A BAR TAB'S BADGE, AND HOW IT MOVES (2026-12-01). It was drawn only while its count was above 0, so it
// appeared and vanished between one frame and the next, the digit changed in place, and going from 9 to
// 10 widened a pill pinned by its right edge, so it grew leftward over the icon. Now:
//
//   · ARRIVING, it grows out of the icon's corner with a slight overshoot; LEAVING, it shrinks back into
//     it, kept on screen until the shrink is done.
//   · A NEW COUNT rolls in: up when the count rises, down when it falls, with the old number going the
//     same way. The pill's width eases between one digit and two.
//   · AN ASK BADGE (the accent: the header's ‹ to Projects, when Settings › Queue › Other projects' asks is
//     on) gives a small bump when its count goes UP, because a new ask somewhere else is the one change worth
//     catching the eye. A row count does not.
//
// The first paint draws the badge as it is, with no entrance: opening the board is not an arrival.
// Reduced motion keeps the fades and drops every transform.

const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)"
const EASE_IN = "cubic-bezier(0.4, 0, 1, 1)"
// Past 1, so the badge overshoots a little and settles: the arrival reads as a pop, not a fade.
const EASE_POP = "cubic-bezier(0.34, 1.56, 0.64, 1)"

/**
 * `left` places the pill by its LEFT edge over the icon, out of flow: a bar tab's, whose wider count has the
 * tab's own width to grow into. `overlap` puts it IN FLOW after the icon instead, pulled back over the
 * icon's corner by that many px, so its box widens its parent as it grows: the header's ‹, where a
 * two-digit pill drawn out of flow ran 4px into the project's mark beside it and the title button took
 * the taps on that edge (colinhacks/frizz#245). Its parent lines it up by the top (`items-start`).
 */
export function PhoneTabBadge({ count, ask = false, left = 17, overlap }: { count: number; ask?: boolean; left?: number; overlap?: number }) {
  // The badge stays mounted through its exit, showing the last count it had.
  const [shown, setShown] = useState(count > 0 ? count : 0)
  const [present, setPresent] = useState(count > 0)
  const [outgoing, setOutgoing] = useState<{ value: number; up: boolean; id: number } | null>(null)
  const pillRef = useRef<HTMLSpanElement>(null)
  const digitsRef = useRef<HTMLSpanElement>(null)
  const outRef = useRef<HTMLSpanElement>(null)
  const prevCount = useRef(count)
  const prevWidth = useRef(0)
  const leaving = useRef<Animation | null>(null)

  // Follow the count during render, so a new number is never drawn a frame late.
  if (count > 0 && count !== shown) {
    if (present && shown > 0) setOutgoing({ value: shown, up: count > shown, id: (outgoing?.id ?? 0) + 1 })
    setShown(count)
  }
  if (count > 0 && !present) setPresent(true)

  useLayoutEffect(() => {
    const prev = prevCount.current
    prevCount.current = count
    const pill = pillRef.current
    const still = prefersReducedMotion()
    if (count > 0 && prev === 0 && pill) {
      // Arriving, or coming back while it was still on its way out.
      leaving.current?.cancel()
      leaving.current = null
      pill.animate(
        still
          ? [{ opacity: 0 }, { opacity: 1 }]
          : [{ opacity: 0, transform: "scale(0.4)" }, { opacity: 1, offset: 0.5 }, { opacity: 1, transform: "scale(1)" }],
        { duration: still ? 160 : 320, easing: still ? "linear" : EASE_POP },
      )
    } else if (count === 0 && prev > 0 && pill) {
      const exit = pill.animate(
        still ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: "scale(1)" }, { opacity: 0, transform: "scale(0.4)" }],
        { duration: 180, easing: EASE_IN, fill: "forwards" },
      )
      leaving.current = exit
      exit.onfinish = () => {
        if (leaving.current !== exit) return
        leaving.current = null
        setPresent(false)
      }
    } else if (count > 0 && prev > 0 && count !== prev && pill) {
      // The width eases from what it was to what the new number needs. Layout widths (`offsetWidth`), not the
      // painted box, which an arrival's scale or a bump would shrink or swell.
      const width = pill.offsetWidth
      if (!still && prevWidth.current && Math.abs(prevWidth.current - width) > 0.5) {
        pill.animate([{ width: `${prevWidth.current}px` }, { width: `${width}px` }], { duration: 220, easing: EASE_OUT })
      }
      if (ask && count > prev && !still) {
        pill.animate([{ transform: "scale(1)" }, { transform: "scale(1.2)", offset: 0.35 }, { transform: "scale(1)" }], { duration: 300, easing: "ease-out" })
      }
    }
    if (pill) prevWidth.current = pill.offsetWidth
  }, [count, ask])

  // The roll: the new number comes in from below (or above) as the old one leaves the other way.
  useLayoutEffect(() => {
    if (!outgoing) return
    const still = prefersReducedMotion()
    const sign = outgoing.up ? 1 : -1
    const duration = still ? 120 : 240
    digitsRef.current?.animate(
      still ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: `translateY(${sign * 75}%)` }, { opacity: 1, transform: "none" }],
      { duration, easing: EASE_OUT },
    )
    const out = outRef.current?.animate(
      still ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: "none" }, { opacity: 0, transform: `translateY(${-sign * 75}%)` }],
      { duration, easing: EASE_OUT, fill: "forwards" },
    )
    if (!out) return
    const id = outgoing.id
    out.onfinish = () => setOutgoing((o) => (o?.id === id ? null : o))
  }, [outgoing])

  if (!present) return null
  return (
    <span
      ref={pillRef}
      data-mobile-tab-badge={ask ? "ask" : "count"}
      data-mobile-tab-badge-count={shown}
      aria-hidden
      // Placed by its LEFT edge, 17px into the icon's 23, where the one-digit pill always sat: a wider
      // count grows outward, away from the icon, rather than over it. A narrower glyph passes its own `left`,
      // and the ‹ its `overlap`, the same edge reached in flow. 5px above the icon's box either way.
      style={overlap === undefined ? { left } : { marginLeft: -overlap, marginTop: -5 }}
      className={`${overlap === undefined ? "absolute -top-[5px]" : "relative shrink-0"} flex h-[17px] min-w-[17px] items-center justify-center overflow-hidden rounded-full border-2 border-bg px-[4.5px] text-[10.5px] font-[650] leading-none tabular-nums ${
        ask ? "bg-accent-fill text-on-accent" : "bg-border-strong text-fg"
      }`}
    >
      <span ref={digitsRef} key={shown} className="block">{shown}</span>
      {outgoing ? (
        <span ref={outRef} key={`out-${outgoing.id}`} className="absolute inset-0 flex items-center justify-center">{outgoing.value}</span>
      ) : null}
    </span>
  )
}
