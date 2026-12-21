import { useEffect, useRef, useState } from "react"
import { prefersReducedMotion } from "./sheet.ts"

// A NUMBER THAT GLIDES TO ITS NEW VALUE instead of jumping. The usage card's rows and the fuel gauge read a
// quota percentage through it (2026-12-01): the card opens on the reading this device kept, and when the fresh
// one landed the numbers, bars, tones and the dial all jumped in one frame. The four options are compared in
// the thread that chose "glide with a trail" (UsageCard.tsx WindowMeter has the trail).
//
// ONE tween drives the number, the bar and the dial, so they never disagree mid-flight, and the tone is read
// from the gliding value, so it turns amber the moment the number passes the threshold. It glides only when
// the value changes while mounted with the same `identity`: a first render shows the value at once (counting up
// from 0 would fake a refill, and a hover panel opening would replay the change), and so does a new identity (a
// different window or account is a different reading, not a change). Reduced motion shows every value at once.

/** The phone sheet's curve, at the length of its quicker moves (UsageCard.tsx FOLD_MOTION). */
export const GLIDE_MS = 500
export const GLIDE_CURVE = [0.32, 0.72, 0, 1] as const

/** A CSS cubic-bezier as a function of progress, solved for x by Newton's method (the curve is monotonic). */
export function cubicBezier(p1x: number, p1y: number, p2x: number, p2y: number): (x: number) => number {
  const cx = 3 * p1x, bx = 3 * (p2x - p1x) - cx, ax = 1 - cx - bx
  const cy = 3 * p1y, by = 3 * (p2y - p1y) - cy, ay = 1 - cy - by
  const x = (t: number) => ((ax * t + bx) * t + cx) * t
  const y = (t: number) => ((ay * t + by) * t + cy) * t
  const dx = (t: number) => (3 * ax * t + 2 * bx) * t + cx
  return (progress) => {
    if (progress <= 0) return 0
    if (progress >= 1) return 1
    let t = progress
    for (let i = 0; i < 8; i++) {
      const error = x(t) - progress
      const slope = dx(t)
      if (Math.abs(error) < 1e-6 || slope === 0) break
      t -= error / slope
    }
    return y(Math.max(0, Math.min(1, t)))
  }
}

const ease = cubicBezier(...GLIDE_CURVE)

/** Where a glide from `from` to `to` stands `elapsed` ms in. */
export function glideAt(from: number, to: number, elapsed: number, duration = GLIDE_MS): number {
  return from + (to - from) * ease(elapsed / duration)
}

/** `value`, gliding from wherever it stood when it changed. See the header for when it does not glide. */
export function useGlide(value: number, identity: string): number {
  const [shown, setShown] = useState(value)
  const at = useRef(value)
  const owner = useRef(identity)
  useEffect(() => {
    if (owner.current !== identity || prefersReducedMotion()) {
      owner.current = identity
      at.current = value
      setShown(value)
      return
    }
    const from = at.current
    if (from === value) return
    // Started on the first frame rather than now, so a tab in the background (no frames) lands the new value
    // the moment it is shown again instead of playing a glide that ended long ago.
    let start: number | undefined
    let frame = 0
    const step = (now: number) => {
      start ??= now
      const elapsed = now - start
      at.current = elapsed >= GLIDE_MS ? value : glideAt(from, value, elapsed)
      setShown(at.current)
      if (elapsed < GLIDE_MS) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [value, identity])
  // A new identity shows its own value in the render that brings it, not one frame of the last reading's.
  return owner.current === identity ? shown : value
}
