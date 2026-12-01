// THE EMPTY QUEUE'S AURORA: what the phone's Queue tab draws when nothing needs the human.
//
// The queue empties and refills many times a day, so this is a resting state and not a celebration
// (2026-12-01, picked from five concepts): no burst and no drawn-in shape, just slow ribbons of light at
// the top of an otherwise empty screen. One value drives it. `level` is how settled the empty state is,
// 0 with an ask waiting and 1 at rest, and a critically damped spring pulls it toward its target. An ask
// that lands halfway through the entrance turns it around from wherever it is, keeping its velocity,
// so a queue that flips in and out quickly never restarts or snaps.

export interface Spring {
  level: number
  velocity: number
}

/** Rising is unhurried; falling is quicker, so a new ask gets the screen promptly. Within 4% of the target
 *  in about 1s rising and 0.6s falling. */
export const OMEGA_IN = 5.2
export const OMEGA_OUT = 8.5

/** One step of the critically damped spring toward `target`, `dt` in seconds. Snaps once it is within reach. */
export function stepSpring(s: Spring, target: number, dt: number): Spring {
  const w = target > s.level ? OMEGA_IN : OMEGA_OUT
  const velocity = s.velocity + (w * w * (target - s.level) - 2 * w * s.velocity) * dt
  const level = s.level + velocity * dt
  // The last 0.2% is invisible, and a critically damped tail would otherwise keep the loop awake for seconds.
  if (Math.abs(target - level) < 0.002 && Math.abs(velocity) < 0.01) return { level: target, velocity: 0 }
  return { level, velocity }
}

/** Hermite smoothstep of `x` between `a` and `b`. */
export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** The words come in last and leave first: they show only near the top of the curve. */
export function copyOpacity(level: number): number {
  return smoothstep(0.55, 0.95, level)
}

type Rgb = readonly [number, number, number]

// Three ribbons, back to front. Dark adds light onto the night ('lighter'); light lays tinted mist over the
// page, stronger and a shade deeper, because added light vanishes on a near-white canvas.
const RIBBONS: Record<"dark" | "light", { colors: readonly Rgb[]; alpha: number; blend: GlobalCompositeOperation }> = {
  dark: { colors: [[61, 220, 151], [54, 182, 201], [138, 108, 240]], alpha: 0.24, blend: "lighter" },
  light: { colors: [[34, 168, 122], [44, 136, 190], [122, 92, 224]], alpha: 0.2, blend: "source-over" },
}

/**
 * Draw the aurora at `level` (0–1) and time `t` (seconds) into a `width` × `height` box, in CSS pixels.
 * The ribbons drift down 30px as they come in; `still` (reduced motion) leaves them in place, fading only.
 * Each ribbon is a run of thin vertical strips that fade in just below its edge and out again, brighter in
 * slow-moving folds, which is what makes it read as curtains of light rather than stacked hills.
 */
export function drawAurora(g: CanvasRenderingContext2D, width: number, height: number, t: number, level: number, theme: "dark" | "light", still = false) {
  g.clearRect(0, 0, width, height)
  if (level < 0.002) return
  const { colors, alpha, blend } = RIBBONS[theme]
  g.globalCompositeOperation = blend
  const step = 3
  colors.forEach((c, b) => {
    const base = height * (0.1 + b * 0.075) - (still ? 0 : (1 - level) * 30)
    const a = alpha * level
    for (let x = 0; x <= width; x += step) {
      const top = base + Math.sin(x * 0.011 + t * 0.22 * (1 + b * 0.3) + b * 1.7) * 16 + Math.sin(x * 0.029 - t * 0.35 + b) * 6
      const tall = 70 + Math.sin(x * 0.017 + t * 0.27 + b * 2) * 28
      const fold = 0.45 + 0.55 * Math.max(0, Math.sin(x * 0.045 + t * 0.3 + b * 2.3)) ** 2 + 0.2 * Math.sin(x * 0.13 - t * 0.5)
      const grad = g.createLinearGradient(0, top, 0, top + tall)
      grad.addColorStop(0, `rgba(${c[0]},${c[1]},${c[2]},0)`)
      grad.addColorStop(0.22, `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, a * fold)})`)
      grad.addColorStop(1, `rgba(${c[0]},${c[1]},${c[2]},0)`)
      g.fillStyle = grad
      g.fillRect(x, top, step, tall)
    }
  })
  g.globalCompositeOperation = "source-over"
}
